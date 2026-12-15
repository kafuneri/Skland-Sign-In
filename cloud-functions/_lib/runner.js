/**
 * Sign-in execution engine with 120s-safe budget management,
 * daily idempotency, retry filtering, and Blob state/log persistence.
 */

import crypto from "node:crypto";
import {
  appendHistory,
  loadDailyState,
  loadEncryptedConfig,
  saveDailyState,
} from "./blobStore.js";
import { normalizeRuntimeSettings } from "./configSchema.js";
import { NotifierManager } from "./notifier.js";
import { SklandAPI } from "./sklandApi.js";

const LOCK_TTL_MS = 5 * 60 * 1000;
const SOFT_BUDGET_MS = 108 * 1000; // Leave 12s buffer before 120s maxDuration.

export function getShanghaiDateStr(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const map = {};
  for (const p of parts) {
    if (p.type !== "literal") map[p.type] = p.value;
  }
  return `${map.year}-${map.month}-${map.day}`;
}

export function getAccountKey(user, index) {
  if (user.token) {
    return crypto.createHash("sha256").update(user.token, "utf8").digest("hex").slice(0, 12);
  }
  return `missing:${index}:${user.nickname || "unknown"}`;
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildFreshDailyState(date) {
  return {
    date,
    running: false,
    startedAt: 0,
    completedAll: false,
    lastMode: null,
    lastRunAt: null,
    accounts: {},
  };
}

export async function executeSignIn({
  context,
  mode = "manual",
  targetNicknames = null,
  skipSleep = false,
  dryNotify = false,
  nowDate = new Date(),
  apiFactory = ({ deadlineMs } = {}) =>
    new SklandAPI({ maxRetries: 3, requestTimeoutMs: 15000, deadlineMs }),
  notifierFactory = (cfg) => new NotifierManager(cfg),
  sleepImpl = defaultSleep,
} = {}) {
  const startMs = Date.now();
  const deadlineMs = startMs + SOFT_BUDGET_MS;
  const today = getShanghaiDateStr(nowDate);
  const region = context?.server?.region || "local";

  const { exists, config } = await loadEncryptedConfig(context);
  const settings = normalizeRuntimeSettings(config);

  if (!exists || !settings.users.length) {
    return {
      ok: false,
      skipped: true,
      reason: "no_users",
      date: today,
      region,
      message: "未配置账号信息，请先在 WebUI 中添加森空岛账号",
    };
  }

  let dailyState = await loadDailyState(context);
  if (!dailyState || dailyState.date !== today) {
    dailyState = buildFreshDailyState(today);
  }

  if (mode !== "manual" && dailyState.running && startMs - (dailyState.startedAt || 0) < LOCK_TTL_MS) {
    return {
      ok: true,
      skipped: true,
      reason: "already_running",
      date: today,
      region,
      message: "已有签到任务正在执行中，跳过重复触发",
    };
  }

  const allIndexedUsers = settings.users.map((user, idx) => ({
    index: idx + 1,
    accountId: getAccountKey(user, idx + 1),
    user,
  }));

  let selectedUsers = allIndexedUsers;
  if (Array.isArray(targetNicknames) && targetNicknames.length > 0) {
    const wanted = new Set(targetNicknames);
    selectedUsers = allIndexedUsers.filter((item) => wanted.has(item.user.nickname));
  } else if (mode === "primary" || mode === "retry") {
    const pending = allIndexedUsers.filter(
      (item) => dailyState.accounts?.[item.accountId]?.success !== true
    );
    if (pending.length === 0) {
      dailyState.completedAll = true;
      dailyState.lastSkipped = {
        mode,
        reason: "already_completed",
        at: new Date().toISOString(),
        region,
      };
      await saveDailyState(context, dailyState);
      return {
        ok: true,
        skipped: true,
        reason: "already_completed",
        date: today,
        region,
        message: `${today} 全部账号已完成签到，跳过执行`,
      };
    }
    if (mode === "retry") {
      selectedUsers = pending;
    }
  }

  if (!selectedUsers.length) {
    return {
      ok: false,
      skipped: true,
      reason: "no_matching_users",
      date: today,
      region,
      message: "未匹配到指定账号",
    };
  }

  // Acquire soft execution lock for automated runs
  if (mode !== "manual") {
    dailyState.running = true;
    dailyState.startedAt = startMs;
    await saveDailyState(context, dailyState);
  }

  const notifyLines = ["📅 森空岛签到姬", ""];
  const accountSummaries = [];
  let sleptSecs = 0;
  let notifyResults = [];

  try {
    if (mode === "primary" && !skipSleep && settings.randomSleepRange > 0) {
      sleptSecs = 1 + Math.floor(Math.random() * settings.randomSleepRange);
      const remainingBeforeSleep = deadlineMs - Date.now();
      if (sleptSecs * 1000 < remainingBeforeSleep - 30000) {
        await sleepImpl(sleptSecs * 1000);
      } else {
        sleptSecs = 0;
      }
    }

    const api = apiFactory({ deadlineMs });
    let didOk = false;
    let lastDidError = "";

    for (let attempt = 1; attempt <= settings.didRetryCount; attempt++) {
      try {
        await api.getDeviceId();
        didOk = true;
        break;
      } catch (err) {
        lastDidError = err.message || String(err);
        if (attempt < settings.didRetryCount) {
          const waitMs = settings.didRetryIntervalSecs * 1000;
          if (Date.now() + waitMs > deadlineMs - 20000) {
            break;
          }
          await sleepImpl(waitMs);
        }
      }
    }

    if (!didOk) {
      const errMsg = `❌ 致命错误: 连续获取设备指纹失败 (${lastDidError || "可能触发风控"})，本次签到已中止。`;
      notifyLines.push(errMsg);
      for (const item of selectedUsers) {
        dailyState.accounts[item.accountId] = {
          nickname: item.user.nickname,
          success: false,
          error: errMsg,
          updatedAt: new Date().toISOString(),
        };
        accountSummaries.push({
          nickname: item.user.nickname,
          success: false,
          results: [],
          error: errMsg,
        });
      }
    } else {
      for (const item of selectedUsers) {
        const { index, accountId, user } = item;
        notifyLines.push(`🌈 No.${index}(${user.nickname}):`);

        if (!user.token) {
          const errMsg = "缺少 Token";
          notifyLines.push(`❌ 账号配置错误: ${errMsg}`);
          notifyLines.push("");
          dailyState.accounts[accountId] = {
            nickname: user.nickname,
            success: false,
            error: errMsg,
            updatedAt: new Date().toISOString(),
          };
          accountSummaries.push({
            nickname: user.nickname,
            success: false,
            results: [],
            error: errMsg,
          });
          continue;
        }

        if (Date.now() > deadlineMs) {
          const errMsg = "接近 120s 超时上限，已中止后续账号等待补签";
          notifyLines.push(`❌ 系统提示: ${errMsg}`);
          notifyLines.push("");
          dailyState.accounts[accountId] = {
            nickname: user.nickname,
            success: false,
            error: errMsg,
            updatedAt: new Date().toISOString(),
          };
          accountSummaries.push({
            nickname: user.nickname,
            success: false,
            results: [],
            error: errMsg,
          });
          continue;
        }

        try {
          const { results } = await api.doFullSignIn(user.token, user.game_type);
          if (!results.length) {
            notifyLines.push("❌ 未找到绑定角色");
            dailyState.accounts[accountId] = {
              nickname: user.nickname,
              success: false,
              error: "未找到绑定角色",
              updatedAt: new Date().toISOString(),
            };
            accountSummaries.push({
              nickname: user.nickname,
              success: false,
              results: [],
              error: "未找到绑定角色",
            });
          } else {
            let userAllOk = true;
            const formattedResults = [];

            for (const r of results) {
              const isAlready = !r.success && api.isSignedAlreadyError(r.error);
              let icon;
              let statusText;
              let detail;

              if (r.success) {
                icon = "✅";
                statusText = "成功";
                detail = r.awards?.length ? ` (${r.awards.join(", ")})` : "";
              } else if (isAlready) {
                icon = "✅";
                statusText = "已签";
                detail = "";
              } else {
                icon = "❌";
                statusText = "失败";
                detail = ` (${r.error})`;
                userAllOk = false;
              }

              const line = `${icon} ${r.game}: ${statusText}${detail}`;
              notifyLines.push(line);
              formattedResults.push({
                game: r.game,
                nickname: r.nickname,
                success: r.success || isAlready,
                alreadySigned: isAlready,
                awards: r.awards || [],
                error: r.error || "",
                line,
              });
            }

            dailyState.accounts[accountId] = {
              nickname: user.nickname,
              success: userAllOk,
              results: formattedResults,
              updatedAt: new Date().toISOString(),
            };
            accountSummaries.push({
              nickname: user.nickname,
              success: userAllOk,
              results: formattedResults,
              error: "",
            });
          }
        } catch (err) {
          const errMsg = err.message || String(err);
          notifyLines.push(`❌ 系统错误: ${errMsg}`);
          dailyState.accounts[accountId] = {
            nickname: user.nickname,
            success: false,
            error: errMsg,
            updatedAt: new Date().toISOString(),
          };
          accountSummaries.push({
            nickname: user.nickname,
            success: false,
            results: [],
            error: errMsg,
          });
        }
        notifyLines.push("");
      }
    }

    while (notifyLines.length && notifyLines[notifyLines.length - 1] === "") {
      notifyLines.pop();
    }
    const finalMessage = notifyLines.join("\n");

    if (!dryNotify) {
      const notifier = notifierFactory(config);
      notifyResults = await notifier.sendAll(finalMessage);
    }

    const completedAll = allIndexedUsers.every(
      (item) => dailyState.accounts?.[item.accountId]?.success === true
    );
    const runSuccess =
      accountSummaries.length > 0 && accountSummaries.every((item) => item.success === true);
    dailyState.running = false;
    dailyState.completedAll = completedAll;
    dailyState.lastMode = mode;
    dailyState.lastRunAt = new Date().toISOString();
    await saveDailyState(context, dailyState);

    const elapsedMs = Date.now() - startMs;
    const historyEntry = {
      id: `${startMs}-${crypto.randomBytes(3).toString("hex")}`,
      date: today,
      timestamp: new Date().toISOString(),
      mode,
      region,
      sleptSecs,
      elapsedMs,
      completedAll,
      runSuccess,
      accounts: accountSummaries,
      notifyResults,
      message: finalMessage,
    };
    await appendHistory(context, historyEntry);

    return {
      ok: true,
      skipped: false,
      ...historyEntry,
    };
  } catch (err) {
    dailyState.running = false;
    await saveDailyState(context, dailyState).catch(() => {});
    throw err;
  }
}

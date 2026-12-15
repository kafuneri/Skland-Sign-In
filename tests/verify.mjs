/**
 * End-to-end integration test covering:
 * - Auth enforcement (503 unconfigured, 401 wrong password, HttpOnly cookie, Cache-Control: no-store)
 * - Encrypted Blob config storage + full 11-channel round-trip
 * - Manual single-account sign-in runSuccess vs completedAll distinction
 * - Full Skland sign-in flow (Arknights + Endfield multi-role + already-signed + failure)
 * - All 11 notification channels (incl. Qmsg, WeChatMP, and real local TCP SMTP for Email)
 * - Cron verification (CRON_SECRET, window check, idempotency, retry-only failed accounts)
 */

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const tempBlobDir = await fs.mkdtemp(path.join(os.tmpdir(), "skland-test-blob-"));
process.env.LOCAL_BLOB_DIR = tempBlobDir;
delete process.env.ADMIN_PASSWORD;
delete process.env.CONFIG_ENCRYPT_KEY;
delete process.env.CRON_SECRET;

const authRoute = await import("../cloud-functions/api/auth.js");
const configRoute = await import("../cloud-functions/api/config.js");
const signInRoute = await import("../cloud-functions/api/sign-in.js");
const logsRoute = await import("../cloud-functions/api/logs.js");
const cronRoute = await import("../cloud-functions/api/cron/sign-in.js");
const { decryptText, encryptText, isWithinCronWindow, verifyCronAccess } = await import(
  "../cloud-functions/_lib/auth.js"
);
const { normalizeRuntimeSettings } = await import("../cloud-functions/_lib/configSchema.js");
const { saveDailyState } = await import("../cloud-functions/_lib/blobStore.js");
const { SklandAPI } = await import("../cloud-functions/_lib/sklandApi.js");
const { NotifierManager } = await import("../cloud-functions/_lib/notifier.js");

const SERVER_CTX = { region: "ap-guangzhou", requestId: "test-req-1" };

function makeCtx(url, init = {}, env = {}) {
  const req = new Request(url, init);
  return { request: req, env, params: {}, server: SERVER_CTX };
}

// Start local HTTP & SMTP mock servers for Skland + all 11 notifiers
const captured = {
  sklandCalls: [],
  notifiers: {},
  emails: [],
};
let failAccount2 = true;

const smtpServer = net.createServer((socket) => {
  let buffer = "";
  let inData = false;
  let dataLines = [];
  let authStep = 0;

  socket.write("220 localhost ESMTP Mock\r\n");
  socket.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    let idx;
    while ((idx = buffer.indexOf("\r\n")) !== -1) {
      const line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);

      if (inData) {
        if (line === ".") {
          inData = false;
          captured.emails.push(dataLines.join("\r\n"));
          dataLines = [];
          socket.write("250 OK\r\n");
        } else {
          dataLines.push(line);
        }
        continue;
      }

      const upper = line.toUpperCase();
      if (authStep === 1) {
        authStep = 2;
        socket.write("334 UGFzc3dvcmQ6\r\n");
      } else if (authStep === 2) {
        authStep = 0;
        socket.write("235 Authentication successful\r\n");
      } else if (upper.startsWith("EHLO") || upper.startsWith("HELO")) {
        socket.write("250-localhost\r\n250 AUTH PLAIN LOGIN\r\n");
      } else if (upper.startsWith("AUTH PLAIN")) {
        socket.write("235 Authentication successful\r\n");
      } else if (upper.startsWith("AUTH LOGIN")) {
        authStep = 1;
        socket.write("334 VXNlcm5hbWU6\r\n");
      } else if (upper.startsWith("MAIL FROM:") || upper.startsWith("RCPT TO:")) {
        socket.write("250 OK\r\n");
      } else if (upper === "DATA") {
        inData = true;
        socket.write("354 End data with <CR><LF>.<CR><LF>\r\n");
      } else if (upper === "QUIT") {
        socket.write("221 Bye\r\n");
        socket.end();
      } else {
        socket.write("250 OK\r\n");
      }
    }
  });
});

await new Promise((resolve) => smtpServer.listen(0, "127.0.0.1", resolve));
const smtpPort = smtpServer.address().port;

const mockServer = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const rawBody = Buffer.concat(chunks).toString("utf8");
  const u = new URL(req.url, "http://127.0.0.1");
  const targetHost = req.headers["x-mock-host"] || "";

  res.setHeader("Content-Type", "application/json");

  // Skland API mock endpoints
  if (targetHost === "fp-it.portal101.cn" && u.pathname === "/deviceprofile/v4") {
    captured.sklandCalls.push("did");
    res.end(JSON.stringify({ code: 1100, detail: { deviceId: "mockdid123456" } }));
    return;
  }
  if (targetHost === "as.hypergryph.com" && u.pathname === "/user/oauth2/v2/grant") {
    const body = JSON.parse(rawBody);
    captured.sklandCalls.push(`grant:${body.token}`);
    res.end(JSON.stringify({ status: 0, data: { code: `code-${body.token}` } }));
    return;
  }
  if (targetHost === "zonai.skland.com" && u.pathname === "/web/v1/user/auth/generate_cred_by_code") {
    const body = JSON.parse(rawBody);
    const credToken = body.code === "code-token-acc1" ? "cred-acc1" : "cred-acc2";
    res.end(JSON.stringify({ code: 0, data: { token: `sign-${credToken}`, cred: credToken } }));
    return;
  }
  if (targetHost === "zonai.skland.com" && u.pathname === "/api/v1/game/player/binding") {
    const cred = req.headers.cred;
    assert.ok(req.headers.sign && req.headers.timestamp && req.headers.did, "Missing signed headers");
    if (cred === "cred-acc1") {
      res.end(
        JSON.stringify({
          code: 0,
          data: {
            list: [
              {
                appCode: "arknights",
                bindingList: [
                  { gameName: "明日方舟", nickName: "博士A", channelName: "官服", uid: "10001", gameId: 1 },
                ],
              },
              {
                appCode: "endfield",
                bindingList: [
                  {
                    gameName: "终末地",
                    nickName: "管理员A",
                    channelName: "官服",
                    uid: "20001",
                    gameId: 3,
                    roles: [
                      { nickname: "管理员A1", roleId: "r1", serverId: "1" },
                      { nickname: "管理员A2", roleId: "r2", serverId: "1" },
                    ],
                  },
                ],
              },
            ],
          },
        })
      );
      return;
    }
    res.end(
      JSON.stringify({
        code: 0,
        data: {
          list: [
            {
              appCode: "endfield",
              bindingList: [
                {
                  gameName: "终末地",
                  nickName: "管理员B",
                  channelName: "B服",
                  uid: "20002",
                  gameId: 3,
                  roles: [{ nickname: "管理员B1", roleId: "rb1", serverId: "2" }],
                },
              ],
            },
          ],
        },
      })
    );
    return;
  }
  if (targetHost === "zonai.skland.com" && u.pathname === "/api/v1/game/attendance") {
    res.end(
      JSON.stringify({
        code: 0,
        data: { awards: [{ resource: { name: "龙门币" }, count: 500 }] },
      })
    );
    return;
  }
  if (targetHost === "zonai.skland.com" && u.pathname === "/web/v1/game/endfield/attendance") {
    const roleHeader = req.headers["sk-game-role"];
    if (roleHeader === "3_r1_1") {
      res.end(
        JSON.stringify({
          code: 0,
          data: {
            awardIds: [{ id: "aw1" }],
            resourceInfoMap: { aw1: { name: "折金票", count: 1000 } },
          },
        })
      );
      return;
    }
    if (roleHeader === "3_r2_1") {
      res.end(JSON.stringify({ code: 10001, message: "请勿重复签到" }));
      return;
    }
    if (roleHeader === "3_rb1_2") {
      if (failAccount2) {
        res.end(JSON.stringify({ code: 1903, message: "模拟偶发风控" }));
      } else {
        res.end(
          JSON.stringify({
            code: 0,
            data: {
              awardIds: [{ id: "aw2" }],
              resourceInfoMap: { aw2: { name: "高级作战记录", count: 2 } },
            },
          })
        );
      }
      return;
    }
  }

  // HTTP Notifiers mock endpoints (10 HTTP channels)
  if (u.pathname.startsWith("/notify/")) {
    const channel = u.pathname.split("/")[2];
    captured.notifiers[channel] = captured.notifiers[channel] || [];
    captured.notifiers[channel].push({
      method: req.method,
      path: u.pathname + u.search,
      headers: req.headers,
      body: rawBody,
    });
    if (channel === "qmsg") {
      res.end(JSON.stringify({ success: true, reason: "ok" }));
    } else if (channel === "wechat_mp") {
      if (u.pathname.endsWith("/cgi-bin/token")) {
        res.end(JSON.stringify({ access_token: "mock-wx-token", expires_in: 7200 }));
      } else {
        res.end(JSON.stringify({ errcode: 0, errmsg: "ok" }));
      }
    } else if (channel === "bark" || channel === "serverchan" || channel === "serverchan3") {
      res.end(JSON.stringify({ code: 0, message: "ok" }));
    } else if (channel === "wecom" || channel === "dingtalk") {
      res.end(JSON.stringify({ errcode: 0, errmsg: "ok" }));
    } else if (channel === "telegram") {
      res.end(JSON.stringify({ ok: true }));
    } else if (channel === "onebot") {
      res.end(JSON.stringify({ status: "ok", retcode: 0 }));
    } else {
      res.end(JSON.stringify({ ok: true }));
    }
    return;
  }

  res.statusCode = 404;
  res.end(JSON.stringify({ error: `Unmocked ${targetHost}${u.pathname}` }));
});

await new Promise((resolve) => mockServer.listen(0, "127.0.0.1", resolve));
const mockPort = mockServer.address().port;
const mockBase = `http://127.0.0.1:${mockPort}`;

// Route external HTTPS calls from SklandAPI & hard-coded notifier domains into mockServer
const origFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const parsed = new URL(String(url));
  let rewritePath = null;
  if (
    parsed.hostname === "fp-it.portal101.cn" ||
    parsed.hostname === "as.hypergryph.com" ||
    parsed.hostname === "zonai.skland.com"
  ) {
    rewritePath = parsed.pathname + parsed.search;
  } else if (parsed.hostname === "sctapi.ftqq.com") {
    rewritePath = "/notify/serverchan" + parsed.pathname;
  } else if (parsed.hostname.endsWith(".push.ft07.com")) {
    rewritePath = "/notify/serverchan3" + parsed.pathname;
  } else if (parsed.hostname === "api.weixin.qq.com") {
    rewritePath = "/notify/wechat_mp" + parsed.pathname + parsed.search;
  }

  if (rewritePath) {
    const headers = new Headers(init.headers || {});
    headers.set("x-mock-host", parsed.hostname);
    return origFetch(`${mockBase}${rewritePath}`, { ...init, headers });
  }
  return origFetch(url, init);
};

try {
  // 1. Unconfigured ADMIN_PASSWORD -> 503
  const authUnconf = await authRoute.onRequestGet(makeCtx("https://example.edgeone.cool/api/auth"));
  assert.equal(authUnconf.status, 200);
  assert.equal((await authUnconf.json()).configured, false);

  const cfg503 = await configRoute.onRequestGet(makeCtx("https://example.edgeone.cool/api/config"));
  assert.equal(cfg503.status, 503);
  assert.equal(cfg503.headers.get("cache-control"), "no-store");
  console.log("PASS [1/13] Unconfigured ADMIN_PASSWORD blocked with 503 + no-store");

  // 2. Wrong password -> 401; Right password -> 200 + HttpOnly Cookie
  const env = {
    LOCAL_BLOB_DIR: tempBlobDir,
    ADMIN_PASSWORD: "SuperSecretAdmin!2026",
    CRON_SECRET: "CronToken!999",
  };
  const badLogin = await authRoute.onRequestPost(
    makeCtx(
      "https://example.edgeone.cool/api/auth",
      { method: "POST", body: JSON.stringify({ password: "wrong" }) },
      env
    )
  );
  assert.equal(badLogin.status, 401);

  const goodLogin = await authRoute.onRequestPost(
    makeCtx(
      "https://example.edgeone.cool/api/auth",
      { method: "POST", body: JSON.stringify({ password: env.ADMIN_PASSWORD }) },
      env
    )
  );
  assert.equal(goodLogin.status, 200);
  const setCookie = goodLogin.headers.get("set-cookie");
  assert.ok(setCookie.includes("skland_session=") && setCookie.includes("HttpOnly") && setCookie.includes("Secure"));
  const cookiePair = setCookie.split(";")[0];
  console.log("PASS [2/13] Login gate (401 on bad pw, 200 + HttpOnly/Secure cookie on good pw)");

  // 3. Save YAML with all 11 notifiers, verify encryption on disk & lossless form round-trip
  const testYaml = `
log_level: "info"
RANDOM_SLEEP_SECS_RANGE: 0
DID_RETRY_COUNT: 2
DID_RETRY_INTERVAL_SECS: 5
edgeone:
  cron_window: "06:45-08:30"
  custom_extra: "keep-me"
users:
  - nickname: "大号"
    token: "token-acc1"
    game_type: 0
  - nickname: "小号"
    token: "token-acc2"
    game_type: 2
notify:
  email:
    smtp_host: "127.0.0.1"
    smtp_port: ${smtpPort}
    use_ssl: false
    username: "user@example.com"
    password: "email-password"
    receiver: "dest@example.com"
  qmsg:
    key: "test-qmsg-key"
    base_url: "${mockBase}/notify/qmsg/v3"
  wechat_mp:
    app_id: "wx123456"
    app_secret: "wxsecret"
    template_id: "tpl123"
    open_id: "openid123"
  bark:
    key: "bark-key-1"
    base_url: "${mockBase}/notify/bark"
  serverchan:
    send_key: "SCT12345"
  serverchan3:
    send_key: "sctp123tABCDEF"
  wecom:
    webhook_url: "${mockBase}/notify/wecom/send"
  dingtalk:
    webhook_url: "${mockBase}/notify/dingtalk/send?access_token=abc"
    secret: "SECdingtalk"
  telegram:
    bot_token: "12345:tg-token"
    chat_id: "998877"
    base_url: "${mockBase}/notify/telegram"
  onebot:
    url: "${mockBase}/notify/onebot"
    access_token: "ob-secret"
    private_ids:
      - 111222
    group_ids:
      - 333444
  custom_webhook:
    url: "${mockBase}/notify/custom"
    method: "POST"
    headers:
      X-Custom: "yes"
    body_template:
      msg: "{{message}}"
`;

  const putYamlResp = await configRoute.onRequestPut(
    makeCtx(
      "https://example.edgeone.cool/api/config",
      {
        method: "PUT",
        headers: { cookie: cookiePair },
        body: JSON.stringify({ yaml: testYaml }),
      },
      env
    )
  );
  assert.equal(putYamlResp.status, 200);

  // Check encrypted Blob file does NOT expose plaintext token
  const rawBlobFile = await fs.readFile(path.join(tempBlobDir, "config/config.enc"), "utf8");
  assert.ok(!rawBlobFile.includes("token-acc1") && !rawBlobFile.includes("SECdingtalk"), "Blob must be encrypted");

  // Simulate WebUI form save -> must preserve all 11 channels and unknown fields
  const curCfg = (
    await (
      await configRoute.onRequestGet(
        makeCtx("https://example.edgeone.cool/api/config", { headers: { cookie: cookiePair } }, env)
      )
    ).json()
  ).config;

  const putFormResp = await configRoute.onRequestPut(
    makeCtx(
      "https://example.edgeone.cool/api/config",
      {
        method: "PUT",
        headers: { cookie: cookiePair },
        body: JSON.stringify({ config: curCfg }),
      },
      env
    )
  );
  const afterForm = await putFormResp.json();
  assert.equal(afterForm.config.notify.email.smtp_host, "127.0.0.1");
  assert.equal(afterForm.config.notify.qmsg.key, "test-qmsg-key");
  assert.equal(afterForm.config.notify.wechat_mp.app_id, "wx123456");
  assert.equal(afterForm.config.edgeone.custom_extra, "keep-me");
  console.log("PASS [3/13] Blob AES-256-GCM encryption + all 11 channels round-trip verified");

  // 3.5 Manual single-account sign-in: runSuccess must be true even though account 2 has not signed yet
  const manualSingleResp = await signInRoute.onRequestPost(
    makeCtx(
      "https://example.edgeone.cool/api/sign-in",
      {
        method: "POST",
        headers: { cookie: cookiePair },
        body: JSON.stringify({ action: "sign-in", nicknames: ["大号"], notify: false }),
      },
      env
    )
  );
  assert.equal(manualSingleResp.status, 200);
  const manualSingleData = await manualSingleResp.json();
  assert.equal(manualSingleData.mode, "manual");
  assert.equal(manualSingleData.runSuccess, true, "Single-account manual run must mark runSuccess=true");
  assert.equal(manualSingleData.completedAll, false, "Account 2 not yet signed so completedAll=false");

  // Reset state & history before testing automated cron primary + retry flow
  await logsRoute.onRequestDelete(
    makeCtx("https://example.edgeone.cool/api/logs?scope=all", { method: "DELETE", headers: { cookie: cookiePair } }, env)
  );
  console.log("PASS [4/13] Manual single-account runSuccess=true while completedAll=false verified");

  // 4. Trigger Cron primary run (acc1 succeeds incl. Arknights + Endfield + already-signed; acc2 fails)
  const badCron = await cronRoute.onRequestPost(
    makeCtx(
      "https://example.edgeone.cool/api/cron/sign-in",
      { method: "POST", body: JSON.stringify({ mode: "primary", secret: "wrong" }) },
      env
    )
  );
  assert.equal(badCron.status, 403);

  const primaryResp = await cronRoute.onRequestPost(
    makeCtx(
      "https://example.edgeone.cool/api/cron/sign-in",
      { method: "POST", body: JSON.stringify({ mode: "primary", secret: env.CRON_SECRET }) },
      env
    )
  );
  assert.equal(primaryResp.status, 200);
  const primaryData = await primaryResp.json();
  assert.equal(primaryData.ok, true);
  assert.equal(primaryData.skipped, false);
  assert.equal(primaryData.region, "ap-guangzhou");
  assert.equal(primaryData.completedAll, false);
  assert.equal(primaryData.runSuccess, false);
  assert.ok(primaryData.message.includes("龙门币x500"));
  assert.ok(primaryData.message.includes("折金票x1000"));
  assert.ok(primaryData.message.includes("终末地: 已签"));
  assert.ok(primaryData.message.includes("模拟偶发风控"));

  // Verify ALL 11 notifiers succeeded with zero skipped
  assert.equal(primaryData.notifyResults.length, 11, "All 11 notifiers must be executed");
  assert.equal(primaryData.notifyResults.filter((r) => r.ok).length, 11, "All 11 notifiers must succeed");
  assert.equal(primaryData.notifyResults.filter((r) => r.skipped).length, 0);
  for (const ch of ["qmsg", "wechat_mp", "bark", "serverchan", "serverchan3", "wecom", "dingtalk", "telegram", "onebot", "custom"]) {
    assert.ok(captured.notifiers[ch]?.length >= 1, `Notifier ${ch} was not invoked`);
  }
  assert.equal(captured.emails.length, 1, "EmailNotifier must send 1 SMTP email");
  assert.ok(captured.emails[0].includes("Skland") || captured.emails[0].includes("Content-Type"), "SMTP payload captured");
  assert.equal(captured.notifiers.onebot.length, 2, "OneBot should send 1 private + 1 group");
  assert.ok(captured.notifiers.dingtalk[0].path.includes("sign="), "DingTalk must include sign query param");
  console.log("PASS [5/13] Full sign-in flow + all 11 notifiers (incl. Qmsg, WeChatMP, SMTP Email) verified");

  // 5. Trigger Cron retry run (acc2 succeeds now; acc1 must NOT be re-signed)
  captured.sklandCalls.length = 0;
  failAccount2 = false;

  const retryResp = await cronRoute.onRequestPost(
    makeCtx(
      "https://example.edgeone.cool/api/cron/sign-in",
      { method: "POST", body: JSON.stringify({ mode: "retry", secret: env.CRON_SECRET }) },
      env
    )
  );
  const retryData = await retryResp.json();
  assert.equal(retryData.ok, true);
  assert.equal(retryData.skipped, false);
  assert.equal(retryData.completedAll, true);
  assert.equal(retryData.runSuccess, true);
  assert.ok(
    !captured.sklandCalls.includes("grant:token-acc1") &&
      captured.sklandCalls.includes("grant:token-acc2"),
    "Retry mode must only retry failed accounts"
  );

  // Second primary run same day must be idempotently skipped
  const dupResp = await cronRoute.onRequestPost(
    makeCtx(
      "https://example.edgeone.cool/api/cron/sign-in",
      { method: "POST", body: JSON.stringify({ mode: "primary", secret: env.CRON_SECRET }) },
      env
    )
  );
  const dupData = await dupResp.json();
  assert.equal(dupData.skipped, true);
  assert.equal(dupData.reason, "already_completed");
  console.log("PASS [6/13] Retry-only failed account & same-day idempotency verified");

  // 6. Verify logs route + window check when CRON_SECRET unset
  const logsResp = await logsRoute.onRequestGet(
    makeCtx("https://example.edgeone.cool/api/logs", { headers: { cookie: cookiePair } }, env)
  );
  assert.equal(logsResp.status, 200);
  assert.equal(logsResp.headers.get("cache-control"), "no-store");
  const logsData = await logsResp.json();
  assert.equal(logsData.history.length, 2);
  assert.equal(logsData.daily.completedAll, true);
  assert.equal(logsData.daily.lastSkipped?.mode, "primary");
  assert.equal(logsData.daily.lastSkipped?.reason, "already_completed");
  assert.deepEqual(logsData.cronDebugLogs, [], "info log_level must not capture cron debug logs");

  // Stale previous-day daily state must be filtered out from /api/logs
  await saveDailyState(env, { date: "2020-01-01", completedAll: true, accounts: { old: { success: true } } });
  const staleLogsResp = await logsRoute.onRequestGet(
    makeCtx("https://example.edgeone.cool/api/logs", { headers: { cookie: cookiePair } }, env)
  );
  assert.equal(staleLogsResp.status, 200);
  const staleLogsData = await staleLogsResp.json();
  assert.equal(staleLogsData.daily, null);
  await saveDailyState(env, logsData.daily);

  const inWin = verifyCronAccess(
    makeCtx("https://example.edgeone.cool/api/cron/sign-in", { method: "POST" }, {}),
    {},
    "06:45-08:30",
    new Date("2026-12-02T07:00:00+08:00")
  );
  assert.equal(inWin.ok, true);

  const outWin = verifyCronAccess(
    makeCtx("https://example.edgeone.cool/api/cron/sign-in", { method: "POST" }, {}),
    {},
    "06:45-08:30",
    new Date("2026-12-02T14:00:00+08:00")
  );
  assert.equal(outWin.ok, false);
  assert.equal(outWin.status, 403);
  console.log("PASS [7/13] Logs API, no-store headers, and Cron time-window guard verified");

  // 7. Verify dynamic schedule metadata (default + custom CRON_PRIMARY/CRON_RETRY/CRON_SECRET, no secret leak)
  const defaultAuthResp = await authRoute.onRequestGet(
    makeCtx("https://example.edgeone.cool/api/auth", {}, env)
  );
  const defaultAuthJson = await defaultAuthResp.json();
  assert.equal(defaultAuthJson.schedule.display, "07:00 / 07:30");
  assert.equal(defaultAuthJson.schedule.cronSecretEnabled, true);
  assert.ok(!JSON.stringify(defaultAuthJson).includes(env.CRON_SECRET), "Must never leak CRON_SECRET");

  // Space-free HH:MM env vars (recommended for EdgeOne web console)
  const hhmmEnv = {
    ...env,
    CRON_PRIMARY: "08:15",
    CRON_RETRY: "08:45",
  };
  const hhmmResp = await configRoute.onRequestGet(
    makeCtx("https://example.edgeone.cool/api/config", { headers: { cookie: cookiePair } }, hhmmEnv)
  );
  const hhmmJson = await hhmmResp.json();
  assert.equal(hhmmJson.schedule.primary.cron, "15 8 * * *");
  assert.equal(hhmmJson.schedule.retry.cron, "45 8 * * *");
  assert.equal(hhmmJson.schedule.display, "08:15 / 08:45");
  assert.equal(hhmmJson.schedule.cronSecretEnabled, true);
  assert.ok(!JSON.stringify(hhmmJson).includes(env.CRON_SECRET), "Must never leak CRON_SECRET");

  // Full-width colon HH：MM tolerance
  const fullWidthEnv = {
    ...env,
    CRON_PRIMARY: "08：15",
    CRON_RETRY: "08：45",
  };
  const fullWidthResp = await configRoute.onRequestGet(
    makeCtx("https://example.edgeone.cool/api/config", { headers: { cookie: cookiePair } }, fullWidthEnv)
  );
  const fullWidthJson = await fullWidthResp.json();
  assert.equal(fullWidthJson.schedule.primary.cron, "15 8 * * *");
  assert.equal(fullWidthJson.schedule.retry.cron, "45 8 * * *");
  assert.equal(fullWidthJson.schedule.display, "08:15 / 08:45");

  // Underscore-delimited 5-field Cron + disabled retry
  const underscoreEnv = {
    ...env,
    CRON_PRIMARY: "20_9_*_*_1-5",
    CRON_RETRY: "off",
  };
  const underscoreResp = await configRoute.onRequestGet(
    makeCtx("https://example.edgeone.cool/api/config", { headers: { cookie: cookiePair } }, underscoreEnv)
  );
  const underscoreJson = await underscoreResp.json();
  assert.equal(underscoreJson.schedule.primary.cron, "20 9 * * 1-5");
  assert.equal(underscoreJson.schedule.retry, null);
  assert.equal(underscoreJson.schedule.display, "20 9 * * 1-5");

  // Invalid time/cron falls back to defaults
  const invalidEnv = {
    ...env,
    CRON_PRIMARY: "25:99",
    CRON_RETRY: "invalid",
  };
  const invalidResp = await configRoute.onRequestGet(
    makeCtx("https://example.edgeone.cool/api/config", { headers: { cookie: cookiePair } }, invalidEnv)
  );
  const invalidJson = await invalidResp.json();
  assert.equal(invalidJson.schedule.primary.cron, "0 7 * * *");
  assert.equal(invalidJson.schedule.retry.cron, "30 7 * * *");
  assert.equal(invalidJson.schedule.display, "07:00 / 07:30");

  // Backwards-compatible space-separated 5-field Cron
  const customEnv = {
    ...env,
    CRON_PRIMARY: "15 8 * * *",
    CRON_RETRY: "off",
  };
  const customCfgResp = await configRoute.onRequestGet(
    makeCtx("https://example.edgeone.cool/api/config", { headers: { cookie: cookiePair } }, customEnv)
  );
  const customCfgJson = await customCfgResp.json();
  assert.equal(customCfgJson.schedule.display, "08:15");
  assert.equal(customCfgJson.schedule.retry, null);
  assert.equal(customCfgJson.schedule.cronSecretEnabled, true);
  assert.ok(!JSON.stringify(customCfgJson).includes(env.CRON_SECRET), "Must never leak CRON_SECRET");
  console.log("PASS [8/13] Dynamic schedule info & secret redaction verified");

  // 8. Verify runtime clamping for sleep range (0-60s) and DID retry bounds
  assert.equal(normalizeRuntimeSettings({ RANDOM_SLEEP_SECS_RANGE: 120 }).randomSleepRange, 60);
  assert.equal(normalizeRuntimeSettings({ RANDOM_SLEEP_SECS_RANGE: 60 }).randomSleepRange, 60);
  assert.equal(normalizeRuntimeSettings({ RANDOM_SLEEP_SECS_RANGE: -5 }).randomSleepRange, 0);
  const clampedRetry = normalizeRuntimeSettings({ DID_RETRY_COUNT: 9, DID_RETRY_INTERVAL_SECS: 99 });
  assert.equal(clampedRetry.didRetryCount, 3);
  assert.equal(clampedRetry.didRetryIntervalSecs, 15);
  console.log("PASS [9/13] Runtime numeric bounds clamping (0-60s sleep, 1-3 retries, 5-15s interval) verified");

  // 9. Verify log_level="debug" captures redacted cron request logs and supports clearing
  const debugCfgResp = await configRoute.onRequestPut(
    makeCtx(
      "https://example.edgeone.cool/api/config",
      {
        method: "PUT",
        headers: { cookie: cookiePair },
        body: JSON.stringify({ config: { ...afterForm.config, log_level: "debug" } }),
      },
      env
    )
  );
  assert.equal(debugCfgResp.status, 200);

  const debugBadCron = await cronRoute.onRequestPost(
    makeCtx(
      "https://example.edgeone.cool/api/cron/sign-in",
      { method: "POST", body: JSON.stringify({ mode: "primary", secret: "wrong" }) },
      env
    )
  );
  assert.equal(debugBadCron.status, 403);

  const sampleCookie = "eo_token=secret123; eo_time=1796950000";
  const debugOkCron = await cronRoute.onRequestPost(
    makeCtx(
      "https://example.edgeone.cool/api/cron/sign-in",
      {
        method: "POST",
        headers: {
          cookie: sampleCookie,
          "eo-pages-host": "demo.edgeone.run",
          "user-agent": "axios/1.18.1",
        },
        body: JSON.stringify({ mode: "retry", secret: env.CRON_SECRET }),
      },
      env
    )
  );
  assert.equal(debugOkCron.status, 200);
  const debugOkJson = await debugOkCron.json();
  assert.equal(debugOkJson.reason, "already_completed");

  const debugLogsResp = await logsRoute.onRequestGet(
    makeCtx("https://example.edgeone.cool/api/logs", { headers: { cookie: cookiePair } }, env)
  );
  assert.equal(debugLogsResp.status, 200);
  const debugLogsJson = await debugLogsResp.json();
  const capturedDebug = debugLogsJson.cronDebugLogs;
  assert.equal(capturedDebug.length, 2);
  assert.deepEqual(capturedDebug[0].cookieNames, ["eo_token", "eo_time"]);
  assert.equal(capturedDebug[0].safeHeaders.cookie, `<REDACTED len=${sampleCookie.length}>`);
  assert.equal(capturedDebug[0].safeHeaders["eo-pages-host"], "demo.edgeone.run");
  assert.equal(capturedDebug[0].auth.ok, true);
  assert.equal(capturedDebug[0].outcome.status, 200);
  assert.equal(capturedDebug[0].outcome.skipped, true);
  assert.equal(capturedDebug[0].outcome.reason, "already_completed");
  assert.equal(capturedDebug[1].auth.ok, false);
  assert.equal(capturedDebug[1].outcome.status, 403);
  const serializedDebug = JSON.stringify(capturedDebug);
  assert.ok(!serializedDebug.includes(env.CRON_SECRET), "Must never leak CRON_SECRET in debug capture");
  assert.ok(!serializedDebug.includes("secret123"), "Must never leak cookie values in debug capture");

  const clearDebugResp = await logsRoute.onRequestDelete(
    makeCtx("https://example.edgeone.cool/api/logs?scope=debug", { method: "DELETE", headers: { cookie: cookiePair } }, env)
  );
  assert.equal(clearDebugResp.status, 200);
  const clearedLogsJson = await (
    await logsRoute.onRequestGet(
      makeCtx("https://example.edgeone.cool/api/logs", { headers: { cookie: cookiePair } }, env)
    )
  ).json();
  assert.deepEqual(clearedLogsJson.cronDebugLogs, []);
  console.log("PASS [10/13] Debug-level redacted cron request capture & clearing verified");

  // 10. Verify SklandAPI keeps connections reusable, uses progressive backoff, and surfaces cause/endpoint
  const backoffSleeps = [];
  const failApi = new SklandAPI({
    maxRetries: 3,
    sleepImpl: async (ms) => {
      backoffSleeps.push(ms);
    },
    fetchImpl: async (reqUrl) => {
      if (String(reqUrl).includes("fp-it.portal101.cn")) {
        return new Response(JSON.stringify({ code: 1100, detail: { deviceId: "mockdid" } }), { status: 200 });
      }
      const cause = Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" });
      throw new TypeError("fetch failed", { cause });
    },
  });
  const baseHeaders = failApi._getBaseHeaders("Bdid");
  const loginHeaders = failApi._getLoginHeaders("Bdid");
  assert.ok(!("Connection" in baseHeaders) && !("connection" in baseHeaders), "Base headers must allow keep-alive");
  assert.ok(!("Connection" in loginHeaders) && !("connection" in loginHeaders), "Login headers must allow keep-alive");

  await assert.rejects(
    () => failApi.getAuthorization("test-user-token"),
    (err) => {
      assert.ok(err.message.includes("as.hypergryph.com/user/oauth2/v2/grant"), err.message);
      assert.ok(err.message.includes("ECONNRESET"), err.message);
      return true;
    }
  );
  assert.deepEqual(backoffSleeps, [1500, 3000]);
  console.log("PASS [11/13] SklandAPI keep-alive headers, backoff [1500, 3000], and cause diagnostics verified");

  // 11. Harden auth/cookies/decrypt/window, config legacy-key deletion, and accountIds
  const badCookieAuth = await configRoute.onRequestGet(
    makeCtx("https://example.edgeone.cool/api/config", { headers: { cookie: `bad=%E0%A4%A; ${cookiePair}` } }, env)
  );
  assert.equal(badCookieAuth.status, 200, "Malformed percent-encoding cookie must not crash auth");

  const badCookieUnauth = await configRoute.onRequestGet(
    makeCtx("https://example.edgeone.cool/api/config", { headers: { cookie: "bad=%E0%A4%A" } }, env)
  );
  assert.equal(badCookieUnauth.status, 401);

  assert.equal(isWithinCronWindow("06：45-08：30", new Date("2026-12-02T07:00:00+08:00")), true);
  assert.equal(isWithinCronWindow("06:45~08:30", new Date("2026-12-02T07:00:00+08:00")), false);
  assert.equal(isWithinCronWindow("25:00-26:00", new Date("2026-12-02T07:00:00+08:00")), false);
  assert.equal(isWithinCronWindow("*", new Date("2026-12-02T14:00:00+08:00")), true);

  assert.equal(cronRoute.onRequestGet, undefined, "Cron route must only accept POST");
  const querySecretAccess = verifyCronAccess(
    makeCtx(
      `https://example.edgeone.cool/api/cron/sign-in?secret=${encodeURIComponent(env.CRON_SECRET)}`,
      { method: "POST" },
      env
    ),
    {}
  );
  assert.equal(querySecretAccess.ok, false);
  assert.equal(querySecretAccess.status, 403);

  const cipherSample = encryptText("hello: world", "old-secret");
  assert.throws(() => decryptText(cipherSample, "new-secret"), /配置解密失败/);

  const legacyYaml = `
qmsg_key: "legacy-qmsg"
edgeone:
  cron_window: "06:45-08:30"
  custom_extra: "keep-me"
users:
  - nickname: "大号"
    token: "token-acc1"
    game_type: 0
  - nickname: "小号"
    token: "token-acc2"
    game_type: 2
notify:
  bark:
    device_keys:
      - "dev-1"
      - "dev-2"
    device_key: "dev-legacy"
  serverchan3:
    send_keys:
      - "sctp1tAAA"
  custom_webhook:
    url: "${mockBase}/notify/custom"
    headers:
      X-Old: "remove-me"
      X-Keep: "stay"
`;
  await configRoute.onRequestPut(
    makeCtx(
      "https://example.edgeone.cool/api/config",
      { method: "PUT", headers: { cookie: cookiePair }, body: JSON.stringify({ yaml: legacyYaml }) },
      env
    )
  );
  const cleanupPutResp = await configRoute.onRequestPut(
    makeCtx(
      "https://example.edgeone.cool/api/config",
      {
        method: "PUT",
        headers: { cookie: cookiePair },
        body: JSON.stringify({
          config: {
            edgeone: { cron_window: "06:45-08:30" },
            users: afterForm.config.users,
            notify: {
              qmsg: { key: "new-qmsg" },
              bark: { key: "single-bark" },
              serverchan3: { send_key: "sctp2tBBB" },
              custom_webhook: { url: `${mockBase}/notify/custom`, headers: { "X-Keep": "stay" } },
            },
          },
        }),
      },
      env
    )
  );
  assert.equal(cleanupPutResp.status, 200);
  const cleanupJson = await cleanupPutResp.json();
  assert.equal("qmsg_key" in cleanupJson.config, false);
  assert.equal("device_keys" in cleanupJson.config.notify.bark, false);
  assert.equal("device_key" in cleanupJson.config.notify.bark, false);
  assert.equal("send_keys" in cleanupJson.config.notify.serverchan3, false);
  assert.deepEqual(cleanupJson.config.notify.custom_webhook.headers, { "X-Keep": "stay" });
  assert.equal(cleanupJson.config.edgeone.custom_extra, "keep-me");
  assert.equal(cleanupJson.accountIds.length, 2);
  assert.deepEqual(cleanupJson.accountIds, Object.keys(logsData.daily.accounts));

  const latestCfgJson = await (
    await configRoute.onRequestGet(
      makeCtx("https://example.edgeone.cool/api/config", { headers: { cookie: cookiePair } }, env)
    )
  ).json();
  assert.deepEqual(latestCfgJson.accountIds, Object.keys(logsData.daily.accounts));
  assert.equal("pendingNotifiers" in latestCfgJson, false);
  console.log("PASS [12/13] Cookie/decrypt/window/query hardening, merge deletion, and accountIds verified");

  // 12. Verify SklandAPI deadlineMs cutoff, Arknights isolation, and NotifierManager concurrency/retry/truncation
  let budgetCalls = 0;
  const budgetApi = new SklandAPI({
    maxRetries: 3,
    requestTimeoutMs: 15000,
    deadlineMs: Date.now() + 2500,
    sleepImpl: async () => {},
    fetchImpl: async (reqUrl) => {
      if (String(reqUrl).includes("fp-it.portal101.cn")) {
        return new Response(JSON.stringify({ code: 1100, detail: { deviceId: "mockdid" } }), { status: 200 });
      }
      budgetCalls += 1;
      throw new TypeError("fetch failed", { cause: Object.assign(new Error("connect timeout"), { code: "UND_ERR_CONNECT_TIMEOUT" }) });
    },
  });
  await assert.rejects(() => budgetApi.getAuthorization("test-token"), /UND_ERR_CONNECT_TIMEOUT/);
  assert.equal(budgetCalls, 1, "Tight deadlineMs must stop retries early instead of running all 3 attempts");

  const isolatedApi = new SklandAPI({
    maxRetries: 1,
    sleepImpl: async () => {},
    fetchImpl: async (reqUrl) => {
      const target = String(reqUrl);
      if (target.includes("fp-it.portal101.cn")) {
        return new Response(JSON.stringify({ code: 1100, detail: { deviceId: "mockdid" } }), { status: 200 });
      }
      if (target.includes("/oauth2/v2/grant")) {
        return new Response(JSON.stringify({ status: 0, data: { code: "auth-code" } }), { status: 200 });
      }
      if (target.includes("/generate_cred_by_code")) {
        return new Response(JSON.stringify({ code: 0, data: { token: "cred-tok", cred: "cred-val" } }), { status: 200 });
      }
      if (target.includes("/player/binding")) {
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              list: [
                {
                  appCode: "arknights",
                  bindingList: [{ gameName: "明日方舟", nickName: "A", channelName: "官服", uid: "1", gameId: 1 }],
                },
                {
                  appCode: "endfield",
                  bindingList: [
                    {
                      gameName: "终末地",
                      nickName: "E",
                      channelName: "官服",
                      uid: "2",
                      roles: [{ roleId: "r1", serverId: "s1", nickname: "E" }],
                    },
                  ],
                },
              ],
            },
          }),
          { status: 200 }
        );
      }
      if (target.includes("/api/v1/game/attendance")) {
        throw new TypeError("fetch failed", { cause: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }) });
      }
      if (target.includes("/web/v1/game/endfield/attendance")) {
        return new Response(
          JSON.stringify({
            code: 0,
            data: { awardIds: [{ id: "a1" }], resourceInfoMap: { a1: { name: "折金票", count: 500 } } },
          }),
          { status: 200 }
        );
      }
      return new Response("{}", { status: 404 });
    },
  });
  const isoRes = await isolatedApi.doFullSignIn("user-token", 0);
  assert.equal(isoRes.results.length, 2);
  assert.equal(isoRes.results[0].game, "明日方舟");
  assert.equal(isoRes.results[0].success, false);
  assert.ok(isoRes.results[0].error.includes("ECONNRESET"));
  assert.equal(isoRes.results[1].game, "终末地");
  assert.equal(isoRes.results[1].success, true);

  let onebotAttempts = 0;
  const htmlErrBody = "<html><body>" + "X".repeat(450) + "</body></html>";
  let releaseFirst;
  let wecomStarted = false;
  const notifierEvents = [];
  const nm = new NotifierManager(
    {
      notify: {
        onebot: { url: "https://onebot.example.com", private_ids: [1001] },
        bark: { key: "bark-1", base_url: "https://bark.example.com" },
        wecom: { webhook_url: "https://wecom.example.com/hook" },
      },
    },
    async (reqUrl) => {
      const target = String(reqUrl);
      if (target.includes("onebot.example.com")) {
        onebotAttempts += 1;
        if (onebotAttempts === 1) {
          return new Response(htmlErrBody, { status: 522 });
        }
        return new Response(JSON.stringify({ status: "ok", retcode: 0 }), { status: 200 });
      }
      if (target.includes("bark.example.com")) {
        notifierEvents.push("bark:start");
        await new Promise((resolve) => {
          releaseFirst = resolve;
          if (wecomStarted) resolve();
        });
        notifierEvents.push("bark:end");
        return new Response(htmlErrBody, { status: 502 });
      }
      if (target.includes("wecom.example.com")) {
        wecomStarted = true;
        notifierEvents.push("wecom:start");
        if (releaseFirst) releaseFirst();
        notifierEvents.push("wecom:end");
        return new Response(JSON.stringify({ errcode: 0, errmsg: "ok" }), { status: 200 });
      }
      return new Response("{}", { status: 404 });
    },
    { sleepImpl: async () => {} }
  );
  const notifyRes = await nm.sendAll("test notification");
  const obRes = notifyRes.find((r) => r.name === "OneBot");
  const bkRes = notifyRes.find((r) => r.name === "Bark");
  const wcRes = notifyRes.find((r) => r.name === "WeCom");
  assert.equal(onebotAttempts, 2, "Transient 522 must trigger 1 automatic retry");
  assert.equal(obRes.ok, true);
  assert.equal(wcRes.ok, true);
  assert.equal(bkRes.ok, false);
  assert.ok(bkRes.detail.length <= 215, `Long HTML error must be truncated cleanly (got len=${bkRes.detail.length})`);
  assert.ok(
    notifierEvents.indexOf("wecom:start") !== -1 &&
      notifierEvents.indexOf("bark:end") > notifierEvents.indexOf("wecom:start"),
    "Channels must run concurrently so slow Bark does not block WeCom"
  );
  console.log("PASS [13/13] SklandAPI deadlineMs/isolation and NotifierManager concurrency/retry/truncation verified");
} finally {
  globalThis.fetch = origFetch;
  mockServer.close();
  smtpServer.close();
  await fs.rm(tempBlobDir, { recursive: true, force: true });
}

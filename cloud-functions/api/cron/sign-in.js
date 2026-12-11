import { jsonResponse, verifyCronAccess } from "../../_lib/auth.js";
import { appendCronDebugLog, loadEncryptedConfig } from "../../_lib/blobStore.js";
import { normalizeRuntimeSettings } from "../../_lib/configSchema.js";
import { buildCronDebugEntry } from "../../_lib/cronDebug.js";
import { executeSignIn } from "../../_lib/runner.js";

async function handleCron(context) {
  let rawBody = "";
  let payload = {};
  let jsonError = false;

  if (context.request.method !== "GET" && context.request.method !== "HEAD") {
    try {
      rawBody = await context.request.text();
      if (rawBody.trim()) {
        const parsed = JSON.parse(rawBody);
        payload = parsed && typeof parsed === "object" ? parsed : {};
      }
    } catch {
      jsonError = true;
      payload = null;
    }
  }

  let config = {};
  try {
    const loaded = await loadEncryptedConfig(context);
    config = loaded.config;
  } catch (err) {
    return jsonResponse({ error: `读取配置失败: ${err.message}` }, 500);
  }

  const settings = normalizeRuntimeSettings(config);
  const debugEnabled = settings.logLevel === "debug";

  async function recordDebugIfEnabled({ mode = null, access = null, outcome = null } = {}) {
    if (!debugEnabled) return;
    try {
      const entry = buildCronDebugEntry({
        context,
        rawBody,
        payload,
        mode,
        access,
        outcome,
      });
      console.log("[cron-debug]", JSON.stringify(entry));
      await appendCronDebugLog(context, entry);
    } catch {
      // Debug capture must never block cron sign-in
    }
  }

  if (jsonError) {
    await recordDebugIfEnabled({
      outcome: { status: 400, ok: false, error: "Cron payload 必须是有效的 JSON" },
    });
    return jsonResponse({ error: "Cron payload 必须是有效的 JSON" }, 400);
  }

  const url = new URL(context.request.url);
  const modeParam = payload?.mode || url.searchParams.get("mode") || "primary";
  const mode = modeParam === "retry" ? "retry" : "primary";

  const access = verifyCronAccess(context, payload, settings.cronWindow);
  if (!access.ok) {
    await recordDebugIfEnabled({
      mode,
      access,
      outcome: { status: access.status || 403, ok: false, error: access.error },
    });
    return jsonResponse({ error: access.error }, access.status || 403);
  }

  try {
    const result = await executeSignIn({
      context,
      mode,
      skipSleep: false,
    });
    await recordDebugIfEnabled({
      mode,
      access,
      outcome: {
        status: 200,
        ok: Boolean(result.ok),
        skipped: Boolean(result.skipped),
        reason: result.reason || null,
        runSuccess: result.runSuccess ?? null,
        completedAll: result.completedAll ?? null,
        elapsedMs: result.elapsedMs ?? null,
      },
    });
    return jsonResponse({
      ...result,
      via: access.via,
    });
  } catch (err) {
    await recordDebugIfEnabled({
      mode,
      access,
      outcome: { status: 500, ok: false, error: err.message },
    });
    return jsonResponse({ error: `定时签到异常: ${err.message}` }, 500);
  }
}

export async function onRequestPost(context) {
  return handleCron(context);
}

export async function onRequestGet(context) {
  return handleCron(context);
}

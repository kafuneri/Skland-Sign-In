import { jsonResponse, verifyCronAccess } from "../../_lib/auth.js";
import { loadEncryptedConfig } from "../../_lib/blobStore.js";
import { normalizeRuntimeSettings } from "../../_lib/configSchema.js";
import { executeSignIn } from "../../_lib/runner.js";

async function handleCron(context) {
  let payload = {};
  if (context.request.method !== "GET" && context.request.method !== "HEAD") {
    try {
      const raw = await context.request.text();
      if (raw.trim()) payload = JSON.parse(raw);
    } catch {
      return jsonResponse({ error: "Cron payload 必须是有效的 JSON" }, 400);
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
  const access = verifyCronAccess(context, payload, settings.cronWindow);
  if (!access.ok) {
    return jsonResponse({ error: access.error }, access.status || 403);
  }

  const url = new URL(context.request.url);
  const modeParam = payload?.mode || url.searchParams.get("mode") || "primary";
  const mode = modeParam === "retry" ? "retry" : "primary";

  try {
    const result = await executeSignIn({
      context,
      mode,
      skipSleep: false,
    });
    return jsonResponse({
      ...result,
      via: access.via,
    });
  } catch (err) {
    return jsonResponse({ error: `定时签到异常: ${err.message}` }, 500);
  }
}

export async function onRequestPost(context) {
  return handleCron(context);
}

export async function onRequestGet(context) {
  return handleCron(context);
}

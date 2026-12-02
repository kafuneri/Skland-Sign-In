import { jsonResponse, requireAdmin } from "../_lib/auth.js";
import { loadEncryptedConfig, saveEncryptedConfig } from "../_lib/blobStore.js";
import {
  deepMergePreserve,
  dumpYamlConfig,
  isPlainObject,
  normalizeRuntimeSettings,
  parseYamlConfig,
} from "../_lib/configSchema.js";
import { PENDING_NOTIFIERS, SUPPORTED_NOTIFIERS } from "../_lib/notifier.js";
import { getEffectiveScheduleInfo } from "../_lib/scheduleInfo.js";

export async function onRequestGet(context) {
  const auth = requireAdmin(context);
  if (!auth.ok) return auth.response;

  try {
    const { exists, yaml, config } = await loadEncryptedConfig(context);
    const settings = normalizeRuntimeSettings(config);
    return jsonResponse({
      ok: true,
      exists,
      yaml,
      config,
      normalized: settings,
      region: context?.server?.region || "local",
      schedule: getEffectiveScheduleInfo(context),
      supportedNotifiers: SUPPORTED_NOTIFIERS,
      pendingNotifiers: PENDING_NOTIFIERS,
    });
  } catch (err) {
    return jsonResponse({ error: `读取配置失败: ${err.message}` }, 500);
  }
}

export async function onRequestPut(context) {
  const auth = requireAdmin(context);
  if (!auth.ok) return auth.response;

  let body;
  try {
    body = await context.request.json();
  } catch {
    return jsonResponse({ error: "请求体必须是有效的 JSON" }, 400);
  }

  try {
    let yamlToSave = "";

    if (typeof body?.yaml === "string") {
      parseYamlConfig(body.yaml);
      yamlToSave = body.yaml.endsWith("\n") ? body.yaml : `${body.yaml}\n`;
    } else if (isPlainObject(body?.config)) {
      const existing = await loadEncryptedConfig(context);
      const merged = deepMergePreserve(existing.config, body.config);
      yamlToSave = dumpYamlConfig(merged);
    } else {
      return jsonResponse({ error: "请提供 yaml 字符串或 config 对象" }, 400);
    }

    const parsed = await saveEncryptedConfig(context, yamlToSave);
    return jsonResponse({
      ok: true,
      yaml: yamlToSave,
      config: parsed,
      normalized: normalizeRuntimeSettings(parsed),
    });
  } catch (err) {
    return jsonResponse({ error: `保存配置失败: ${err.message}` }, 400);
  }
}

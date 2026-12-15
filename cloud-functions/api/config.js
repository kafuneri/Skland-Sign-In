import { jsonResponse, requireAdmin } from "../_lib/auth.js";
import { loadEncryptedConfig, saveEncryptedConfig } from "../_lib/blobStore.js";
import {
  dumpYamlConfig,
  isPlainObject,
  mergeFormConfig,
  normalizeRuntimeSettings,
  parseYamlConfig,
} from "../_lib/configSchema.js";
import { SUPPORTED_NOTIFIERS } from "../_lib/notifier.js";
import { getAccountKey } from "../_lib/runner.js";
import { getEffectiveScheduleInfo } from "../_lib/scheduleInfo.js";

function mapAccountIds(settings) {
  return settings.users.map((u, idx) => getAccountKey(u, idx + 1));
}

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
      accountIds: mapAccountIds(settings),
      region: context?.server?.region || "local",
      schedule: getEffectiveScheduleInfo(context),
      supportedNotifiers: SUPPORTED_NOTIFIERS,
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

  let yamlToSave = "";
  if (typeof body?.yaml === "string") {
    try {
      parseYamlConfig(body.yaml);
    } catch (err) {
      return jsonResponse({ error: `保存配置失败: ${err.message}` }, 400);
    }
    yamlToSave = body.yaml.endsWith("\n") ? body.yaml : `${body.yaml}\n`;
  } else if (isPlainObject(body?.config)) {
    try {
      const existing = await loadEncryptedConfig(context);
      const merged = mergeFormConfig(existing.config, body.config);
      yamlToSave = dumpYamlConfig(merged);
    } catch (err) {
      return jsonResponse({ error: `读取旧配置或生成 YAML 失败: ${err.message}` }, 500);
    }
  } else {
    return jsonResponse({ error: "请提供 yaml 字符串或 config 对象" }, 400);
  }

  try {
    const parsed = await saveEncryptedConfig(context, yamlToSave);
    const settings = normalizeRuntimeSettings(parsed);
    return jsonResponse({
      ok: true,
      yaml: yamlToSave,
      config: parsed,
      normalized: settings,
      accountIds: mapAccountIds(settings),
    });
  } catch (err) {
    return jsonResponse({ error: `保存配置失败: ${err.message}` }, 500);
  }
}

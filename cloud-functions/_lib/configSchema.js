/**
 * Configuration template, YAML parsing/serialization, runtime clamping,
 * and lossless deep-merge helpers (preserving Phase 2 channels & custom fields).
 */

import yaml from "js-yaml";

export const DEFAULT_CONFIG_YAML = `# ======================== 基础配置 (EdgeOne 版) ========================
log_level: "info"

# 随机睡眠秒数范围 (受 Cloud Functions 120s 上限约束，范围 0-60 秒)
RANDOM_SLEEP_SECS_RANGE: 20

# 设备指纹获取失败重试配置 (范围: 次数 1-3, 间隔 5-15 秒)
DID_RETRY_COUNT: 3
DID_RETRY_INTERVAL_SECS: 10

# EdgeOne 专属运行配置
edgeone:
  # 未设置 CRON_SECRET 时，仅允许在该北京时间窗口内触发 /api/cron/sign-in
  cron_window: "06:45-08:30"

# ======================== 账户配置 (Users) ========================
# game_type: 0=全部(默认), 1=仅明日方舟, 2=仅终末地
users: []
#  - nickname: "我的大号"
#    token: "这里填入从森空岛获取的Token"
#    game_type: 0

# ======================== 消息推送配置 (Notify) ========================
notify:
  qmsg:
    key: ""
    # Qmsg 3.0 请保留 /v3，旧版可改为 https://qmsg.zendee.cn
    base_url: "https://qmsg.zendee.cn/v3"

  onebot:
    url: ""
    access_token: ""
    private_ids: []
    group_ids: []

  email:
    smtp_host: ""
    smtp_port: 465
    use_ssl: true
    username: ""
    password: ""
    sender: ""
    receiver: ""

  wecom:
    webhook_url: ""

  wechat_mp:
    app_id: ""
    app_secret: ""
    template_id: ""
    open_id: ""

  serverchan:
    send_key: ""

  serverchan3:
    send_key: ""

  bark:
    key: ""
    base_url: "https://api.day.app"
    group: "Skland"
    sound: ""
    icon: ""
    url: ""
    level: ""

  telegram:
    bot_token: ""
    chat_id: ""
    base_url: "https://api.telegram.org"

  dingtalk:
    webhook_url: ""
    secret: ""

  custom_webhook:
    url: ""
    method: "POST"
    headers:
      Content-Type: "application/json"
    body_template:
      msgtype: "text"
      text:
        content: "{{message}}"
`;

function clampInt(raw, fallback, min, max) {
  const num = Number.parseInt(String(raw ?? fallback), 10);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, num));
}

export function isPlainObject(val) {
  return Boolean(val) && typeof val === "object" && !Array.isArray(val);
}

export function parseYamlConfig(yamlText) {
  const parsed = yaml.load(yamlText);
  if (parsed === undefined || parsed === null) {
    return {};
  }
  if (!isPlainObject(parsed)) {
    throw new Error("配置根节点必须是 YAML 对象（键值对映射）");
  }
  return parsed;
}

export function dumpYamlConfig(configObj) {
  return yaml.dump(configObj, {
    indent: 2,
    lineWidth: -1,
    noRefs: true,
    quotingType: '"',
  });
}

export function deepMergePreserve(baseObj, incomingObj) {
  if (!isPlainObject(baseObj)) {
    return incomingObj;
  }
  if (!isPlainObject(incomingObj)) {
    return incomingObj;
  }
  const out = { ...baseObj };
  for (const [key, val] of Object.entries(incomingObj)) {
    if (isPlainObject(val) && isPlainObject(baseObj[key])) {
      out[key] = deepMergePreserve(baseObj[key], val);
    } else {
      out[key] = val;
    }
  }
  return out;
}

/** Merge WebUI form config while letting explicitly deleted legacy/map fields stay removed. */
export function mergeFormConfig(existingConfig = {}, incomingConfig = {}) {
  const merged = deepMergePreserve(existingConfig, incomingConfig);
  if (!isPlainObject(merged) || !isPlainObject(incomingConfig)) {
    return merged;
  }

  if (!("qmsg_key" in incomingConfig)) {
    delete merged.qmsg_key;
  }

  const inBark = incomingConfig.notify?.bark;
  if (isPlainObject(inBark) && isPlainObject(merged.notify?.bark)) {
    if (!("device_keys" in inBark)) {
      delete merged.notify.bark.device_keys;
    }
    if (!("device_key" in inBark) && "key" in inBark) {
      delete merged.notify.bark.device_key;
    }
  }

  const inSc3 = incomingConfig.notify?.serverchan3;
  if (isPlainObject(inSc3) && isPlainObject(merged.notify?.serverchan3)) {
    if (!("send_keys" in inSc3)) {
      delete merged.notify.serverchan3.send_keys;
    }
  }

  const inWebhook = incomingConfig.notify?.custom_webhook;
  if (isPlainObject(inWebhook) && isPlainObject(merged.notify?.custom_webhook)) {
    if ("headers" in inWebhook) {
      merged.notify.custom_webhook.headers = inWebhook.headers;
    }
    if ("body_template" in inWebhook) {
      merged.notify.custom_webhook.body_template = inWebhook.body_template;
    }
  }

  return merged;
}

export function normalizeRuntimeSettings(config = {}) {
  const users = Array.isArray(config.users)
    ? config.users
        .filter((u) => isPlainObject(u))
        .map((u) => ({
          ...u,
          nickname: String(u.nickname || "未知用户"),
          token: String(u.token || "").trim(),
          game_type: clampInt(u.game_type, 0, 0, 2),
        }))
    : [];

  return {
    logLevel: String(config.log_level || "info").toLowerCase(),
    randomSleepRange: clampInt(config.RANDOM_SLEEP_SECS_RANGE, 20, 0, 60),
    didRetryCount: clampInt(config.DID_RETRY_COUNT, 3, 1, 3),
    didRetryIntervalSecs: clampInt(config.DID_RETRY_INTERVAL_SECS, 10, 5, 15),
    cronWindow: String(config?.edgeone?.cron_window || "06:45-08:30").trim(),
    users,
  };
}

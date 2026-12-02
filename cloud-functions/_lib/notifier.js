/**
 * Notification manager ported from Skland-Sign-In/notifier.py.
 * Phase 1 implements 8 pure-HTTP notifiers (Bark, ServerChan, ServerChan3, WeCom,
 * DingTalk, Telegram, OneBot V11, CustomWebhook) and records Phase 2 placeholders
 * cleanly without dropping their config fields.
 */

import crypto from "node:crypto";

const DEFAULT_HTTP_TIMEOUT_MS = 10000;

export const SUPPORTED_NOTIFIERS = [
  "bark",
  "serverchan",
  "serverchan3",
  "wecom",
  "dingtalk",
  "telegram",
  "onebot",
  "custom_webhook",
];

export const PENDING_NOTIFIERS = ["email", "qmsg", "wechat_mp"];

async function fetchJson(fetchImpl, url, init = {}) {
  const resp = await fetchImpl(url, {
    ...init,
    signal: AbortSignal.timeout(DEFAULT_HTTP_TIMEOUT_MS),
  });
  const text = await resp.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: resp.status, text, json };
}

function parseList(raw) {
  if (!raw) return [];
  if (typeof raw === "string") {
    return raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }
  if (Array.isArray(raw)) {
    return raw.map((v) => String(v).trim()).filter(Boolean);
  }
  return [String(raw).trim()].filter(Boolean);
}

export function buildDingTalkSignedUrl(webhookUrl, secret, timestampMsOverride = null) {
  const cleanUrl = (webhookUrl || "").trim();
  const cleanSecret = (secret || "").trim();
  if (!cleanSecret) return cleanUrl;

  const timestamp = String(timestampMsOverride ?? Date.now());
  const stringToSign = `${timestamp}\n${cleanSecret}`;
  const hmacCode = crypto
    .createHmac("sha256", Buffer.from(cleanSecret, "utf8"))
    .update(stringToSign, "utf8")
    .digest();
  const sign = hmacCode.toString("base64");

  const parsed = new URL(cleanUrl);
  const kept = [];
  for (const [k, v] of parsed.searchParams.entries()) {
    if (k !== "timestamp" && k !== "sign") {
      kept.push([k, v]);
    }
  }
  kept.push(["timestamp", timestamp], ["sign", sign]);
  parsed.search = new URLSearchParams(kept).toString();
  return parsed.toString();
}

export function buildServerChan3Url(sendKey) {
  const match = /^sctp(\d+)t/.exec(sendKey);
  if (match) {
    return `https://${match[1]}.push.ft07.com/send/${sendKey}.send`;
  }
  return `https://sctapi.ftqq.com/${sendKey}.send`;
}

function formatWebhookTemplate(template, message) {
  if (Array.isArray(template)) {
    return template.map((v) => formatWebhookTemplate(v, message));
  }
  if (template && typeof template === "object") {
    const out = {};
    for (const [k, v] of Object.entries(template)) {
      out[k] = formatWebhookTemplate(v, message);
    }
    return out;
  }
  if (typeof template === "string") {
    return template.replaceAll("{{message}}", message);
  }
  return template;
}

class BarkNotifier {
  constructor(cfg, fetchImpl) {
    this.name = "Bark";
    this.fetchImpl = fetchImpl;
    this.baseUrl = (cfg.base_url || "https://api.day.app").replace(/\/+$/, "");
    this.deviceKeys = parseList(cfg.device_keys || cfg.device_key || cfg.key);
    this.group = cfg.group || "Skland";
    this.sound = cfg.sound || "";
    this.icon = cfg.icon || "";
    this.url = cfg.url || "";
    this.level = cfg.level || "";
  }

  async send(message) {
    if (!this.deviceKeys.length) {
      return { name: this.name, ok: false, detail: "未配置 key 或 device_keys" };
    }
    const lines = message.split("\n");
    const title = lines[0] || "森空岛签到通知";
    const body = lines.slice(1).join("\n").trim() || message;

    const payload = { title, body };
    if (this.deviceKeys.length === 1) {
      payload.device_key = this.deviceKeys[0];
    } else {
      payload.device_keys = this.deviceKeys;
    }
    for (const [k, v] of Object.entries({
      group: this.group,
      sound: this.sound,
      icon: this.icon,
      url: this.url,
      level: this.level,
    })) {
      if (v) payload[k] = v;
    }

    const { status, json, text } = await fetchJson(this.fetchImpl, `${this.baseUrl}/push`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const ok = status === 200 && (json?.code === 0 || json?.code === 200 || json?.code === undefined);
    return {
      name: this.name,
      ok,
      detail: ok ? "推送成功" : json?.message || text || `HTTP ${status}`,
    };
  }
}

class ServerChanNotifier {
  constructor(cfg, fetchImpl) {
    this.name = "ServerChan";
    this.fetchImpl = fetchImpl;
    this.sendKey = cfg.send_key;
  }

  async send(message) {
    const lines = message.split("\n");
    const title = lines[0] || "森空岛签到通知";
    const form = new URLSearchParams({ title, desp: message });

    const { status, json, text } = await fetchJson(
      this.fetchImpl,
      `https://sctapi.ftqq.com/${this.sendKey}.send`,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: form.toString(),
      }
    );
    const ok = json?.code === 0;
    return {
      name: this.name,
      ok,
      detail: ok ? "推送成功" : json?.message || text || `HTTP ${status}`,
    };
  }
}

class ServerChan3Notifier {
  constructor(cfg, fetchImpl) {
    this.name = "ServerChan3";
    this.fetchImpl = fetchImpl;
    this.sendKeys = parseList(cfg.send_keys || cfg.send_key || "");
  }

  async send(message) {
    if (!this.sendKeys.length) {
      return { name: this.name, ok: false, detail: "未配置 send_key" };
    }
    const lines = message.split("\n");
    const title = lines[0] || "森空岛签到通知";
    const desp = lines.slice(1).join("\n").trim();
    const payload = JSON.stringify({ title, desp });

    let allOk = true;
    const errors = [];
    for (const key of this.sendKeys) {
      try {
        const url = buildServerChan3Url(key);
        const { status, json, text } = await fetchJson(this.fetchImpl, url, {
          method: "POST",
          headers: { "Content-Type": "application/json;charset=utf-8" },
          body: payload,
        });
        if (json?.code !== 0) {
          allOk = false;
          errors.push(`${key.slice(0, 8)}...: ${json?.message || text || `HTTP ${status}`}`);
        }
      } catch (err) {
        allOk = false;
        errors.push(`${key.slice(0, 8)}...: ${err.message}`);
      }
    }
    return {
      name: this.name,
      ok: allOk,
      detail: allOk ? "推送成功" : errors.join("; "),
    };
  }
}

class WeComNotifier {
  constructor(cfg, fetchImpl) {
    this.name = "WeCom";
    this.fetchImpl = fetchImpl;
    this.webhookUrl = cfg.webhook_url;
  }

  async send(message) {
    const { status, json, text } = await fetchJson(this.fetchImpl, this.webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ msgtype: "text", text: { content: message } }),
    });
    const ok = json?.errcode === 0;
    return {
      name: this.name,
      ok,
      detail: ok ? "推送成功" : json?.errmsg || text || `HTTP ${status}`,
    };
  }
}

class DingTalkNotifier {
  constructor(cfg, fetchImpl) {
    this.name = "DingTalk";
    this.fetchImpl = fetchImpl;
    this.webhookUrl = (cfg.webhook_url || "").trim();
    this.secret = (cfg.secret || "").trim();
  }

  async send(message) {
    if (!this.webhookUrl) {
      return { name: this.name, ok: false, detail: "未配置 webhook_url" };
    }
    const url = buildDingTalkSignedUrl(this.webhookUrl, this.secret);
    const { status, json, text } = await fetchJson(this.fetchImpl, url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ msgtype: "text", text: { content: message } }),
    });
    if (!json) {
      return { name: this.name, ok: false, detail: `HTTP ${status} 非 JSON 响应: ${text}` };
    }
    const ok = status === 200 && json.errcode === 0;
    return {
      name: this.name,
      ok,
      detail: ok ? "推送成功" : `errcode=${json.errcode}, errmsg=${json.errmsg}`,
    };
  }
}

class TelegramNotifier {
  constructor(cfg, fetchImpl) {
    this.name = "Telegram";
    this.fetchImpl = fetchImpl;
    this.botToken = cfg.bot_token || "";
    this.chatId = cfg.chat_id || "";
    this.baseUrl = (cfg.base_url || "https://api.telegram.org").replace(/\/+$/, "");
  }

  async send(message) {
    if (!this.botToken || !this.chatId) {
      return { name: this.name, ok: false, detail: "未配置 bot_token 或 chat_id" };
    }
    const url = `${this.baseUrl}/bot${this.botToken}/sendMessage`;
    const { status, json, text } = await fetchJson(this.fetchImpl, url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: this.chatId, text: message }),
    });
    const ok = Boolean(json?.ok);
    return {
      name: this.name,
      ok,
      detail: ok ? "推送成功" : json?.description || text || `HTTP ${status}`,
    };
  }
}

class OneBotNotifier {
  constructor(cfg, fetchImpl) {
    this.name = "OneBot";
    this.fetchImpl = fetchImpl;
    this.url = (cfg.url || "").replace(/\/+$/, "");
    this.accessToken = cfg.access_token || "";
    this.privateIds = this._parseIds(cfg.private_ids);
    this.groupIds = this._parseIds(cfg.group_ids);
  }

  _parseIds(raw) {
    return parseList(raw)
      .map((val) => Number(val))
      .filter((num) => Number.isFinite(num));
  }

  async send(message) {
    if (!this.privateIds.length && !this.groupIds.length) {
      return { name: this.name, ok: false, detail: "未配置 private_ids 或 group_ids" };
    }
    const headers = { "Content-Type": "application/json" };
    if (this.accessToken) {
      headers.Authorization = `Bearer ${this.accessToken}`;
    }

    let allOk = true;
    const errors = [];

    for (const userId of this.privateIds) {
      try {
        const { json, status, text } = await fetchJson(
          this.fetchImpl,
          `${this.url}/send_private_msg`,
          {
            method: "POST",
            headers,
            body: JSON.stringify({ user_id: userId, message }),
          }
        );
        if (json?.status !== "ok" && json?.retcode !== 0) {
          allOk = false;
          errors.push(`私聊 ${userId}: ${json ? JSON.stringify(json) : text || status}`);
        }
      } catch (err) {
        allOk = false;
        errors.push(`私聊 ${userId}: ${err.message}`);
      }
    }

    for (const groupId of this.groupIds) {
      try {
        const { json, status, text } = await fetchJson(
          this.fetchImpl,
          `${this.url}/send_group_msg`,
          {
            method: "POST",
            headers,
            body: JSON.stringify({ group_id: groupId, message }),
          }
        );
        if (json?.status !== "ok" && json?.retcode !== 0) {
          allOk = false;
          errors.push(`群聊 ${groupId}: ${json ? JSON.stringify(json) : text || status}`);
        }
      } catch (err) {
        allOk = false;
        errors.push(`群聊 ${groupId}: ${err.message}`);
      }
    }

    return {
      name: this.name,
      ok: allOk,
      detail: allOk ? "推送成功" : errors.join("; "),
    };
  }
}

class CustomWebhookNotifier {
  constructor(cfg, fetchImpl) {
    this.name = "CustomWebhook";
    this.fetchImpl = fetchImpl;
    this.url = cfg.url || "";
    this.method = (cfg.method || "POST").toUpperCase();
    this.headers = { ...(cfg.headers || {}) };
    this.bodyTemplate = cfg.body_template ?? { content: "{{message}}" };
  }

  async send(message) {
    if (!this.url) {
      return { name: this.name, ok: false, detail: "未配置 URL" };
    }
    const payload = formatWebhookTemplate(this.bodyTemplate, message);

    let targetUrl = this.url;
    const headers = { ...this.headers };
    let body;

    if (this.method === "GET") {
      if (payload && typeof payload === "object" && !Array.isArray(payload)) {
        const parsed = new URL(targetUrl);
        for (const [k, v] of Object.entries(payload)) {
          parsed.searchParams.set(k, String(v));
        }
        targetUrl = parsed.toString();
      }
    } else if (typeof payload === "string") {
      body = payload;
    } else {
      body = JSON.stringify(payload);
      if (!headers["Content-Type"] && !headers["content-type"]) {
        headers["Content-Type"] = "application/json";
      }
    }

    const resp = await this.fetchImpl(targetUrl, {
      method: this.method,
      headers,
      body,
      signal: AbortSignal.timeout(DEFAULT_HTTP_TIMEOUT_MS),
    });
    const ok = [200, 201, 202, 204].includes(resp.status);
    const respText = ok ? "" : await resp.text();
    return {
      name: this.name,
      ok,
      detail: ok ? `HTTP ${resp.status} 推送成功` : `HTTP ${resp.status}: ${respText.slice(0, 200)}`,
    };
  }
}

export class NotifierManager {
  constructor(config = {}, fetchImpl = fetch) {
    this.notifiers = [];
    this.pendingChannels = [];
    const notifyCfg = config.notify || {};

    const onebotCfg = notifyCfg.onebot || {};
    if (onebotCfg.url) {
      this.notifiers.push(new OneBotNotifier(onebotCfg, fetchImpl));
    }

    const wecomCfg = notifyCfg.wecom || {};
    if (wecomCfg.webhook_url) {
      this.notifiers.push(new WeComNotifier(wecomCfg, fetchImpl));
    }

    const scCfg = notifyCfg.serverchan || {};
    if (scCfg.send_key) {
      this.notifiers.push(new ServerChanNotifier(scCfg, fetchImpl));
    }

    const sc3Cfg = notifyCfg.serverchan3 || {};
    if (sc3Cfg.send_key || (Array.isArray(sc3Cfg.send_keys) && sc3Cfg.send_keys.length)) {
      this.notifiers.push(new ServerChan3Notifier(sc3Cfg, fetchImpl));
    }

    const barkCfg = notifyCfg.bark || {};
    if (
      barkCfg.key ||
      barkCfg.device_key ||
      (Array.isArray(barkCfg.device_keys) && barkCfg.device_keys.length)
    ) {
      this.notifiers.push(new BarkNotifier(barkCfg, fetchImpl));
    }

    const tgCfg = notifyCfg.telegram || {};
    if (tgCfg.bot_token && tgCfg.chat_id) {
      this.notifiers.push(new TelegramNotifier(tgCfg, fetchImpl));
    }

    const dtCfg = notifyCfg.dingtalk || {};
    if (dtCfg.webhook_url) {
      this.notifiers.push(new DingTalkNotifier(dtCfg, fetchImpl));
    }

    const cwCfg = notifyCfg.custom_webhook || {};
    if (cwCfg.url) {
      this.notifiers.push(new CustomWebhookNotifier(cwCfg, fetchImpl));
    }

    // Track configured Phase 2 channels without throwing errors.
    const qmsgKey = (notifyCfg.qmsg || {}).key || config.qmsg_key;
    if (qmsgKey) this.pendingChannels.push("qmsg");
    if ((notifyCfg.email || {}).smtp_host) this.pendingChannels.push("email");
    if ((notifyCfg.wechat_mp || {}).app_id) this.pendingChannels.push("wechat_mp");
  }

  async sendAll(message) {
    const results = [];
    for (const notifier of this.notifiers) {
      try {
        results.push(await notifier.send(message));
      } catch (err) {
        results.push({
          name: notifier.name,
          ok: false,
          detail: err.message || String(err),
        });
      }
    }
    for (const ch of this.pendingChannels) {
      results.push({
        name: ch,
        ok: false,
        skipped: true,
        detail: "Phase 2 待补齐",
      });
    }
    return results;
  }
}

/**
 * Notification manager ported 1:1 from Skland-Sign-In/notifier.py.
 * Supports all 11 channels: Qmsg, OneBot V11, Email (SMTP), WeCom, WeChatMP,
 * ServerChan, ServerChan3, Bark, Telegram, DingTalk, and CustomWebhook.
 */

import crypto from "node:crypto";
import nodemailer from "nodemailer";

const DEFAULT_HTTP_TIMEOUT_MS = 10000;

export const SUPPORTED_NOTIFIERS = [
  "qmsg",
  "onebot",
  "email",
  "wecom",
  "wechat_mp",
  "serverchan",
  "serverchan3",
  "bark",
  "telegram",
  "dingtalk",
  "custom_webhook",
];

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function truncateText(str, maxLen = 200) {
  const clean = String(str ?? "").trim();
  if (!clean) return "";
  return clean.length > maxLen ? `${clean.slice(0, maxLen)}...` : clean;
}

function formatNotifierError(err) {
  if (!err) return "Unknown error";
  const baseMsg = err.message || String(err);
  const causeParts = [];
  let cur = err.cause;
  for (let depth = 0; depth < 2 && cur; depth++) {
    const part = [cur.code, cur.message].filter(Boolean).join(": ");
    if (part && !causeParts.includes(part)) {
      causeParts.push(part);
    }
    cur = cur.cause;
  }
  const combined = causeParts.length ? `${baseMsg} (${causeParts.join(" | ")})` : baseMsg;
  return truncateText(combined, 200);
}

async function fetchWithRetry(
  fetchImpl,
  url,
  init = {},
  { maxRetries = 2, retryDelayMs = 800, sleepImpl = defaultSleep } = {}
) {
  let lastError = null;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      const resp = await fetchImpl(url, {
        ...init,
        signal: AbortSignal.timeout(DEFAULT_HTTP_TIMEOUT_MS),
      });
      if (resp.status >= 500 && attempt < maxRetries) {
        await sleepImpl(retryDelayMs);
        continue;
      }
      return resp;
    } catch (err) {
      lastError = err;
      if (attempt < maxRetries) {
        await sleepImpl(retryDelayMs);
      }
    }
  }
  throw lastError;
}

async function fetchJson(fetchImpl, url, init = {}, sleepImpl = defaultSleep) {
  const resp = await fetchWithRetry(fetchImpl, url, init, { sleepImpl });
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
  constructor(cfg, fetchImpl, sleepImpl = defaultSleep) {
    this.name = "Bark";
    this.fetchImpl = fetchImpl;
    this.sleepImpl = sleepImpl;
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

    const { status, json, text } = await fetchJson(
      this.fetchImpl,
      `${this.baseUrl}/push`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      },
      this.sleepImpl
    );
    const ok = status === 200 && (json?.code === 0 || json?.code === 200 || json?.code === undefined);
    return {
      name: this.name,
      ok,
      detail: ok ? "推送成功" : truncateText(json?.message || text, 200) || `HTTP ${status}`,
    };
  }
}

class ServerChanNotifier {
  constructor(cfg, fetchImpl, sleepImpl = defaultSleep) {
    this.name = "ServerChan";
    this.fetchImpl = fetchImpl;
    this.sleepImpl = sleepImpl;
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
      },
      this.sleepImpl
    );
    const ok = json?.code === 0;
    return {
      name: this.name,
      ok,
      detail: ok ? "推送成功" : truncateText(json?.message || text, 200) || `HTTP ${status}`,
    };
  }
}

class ServerChan3Notifier {
  constructor(cfg, fetchImpl, sleepImpl = defaultSleep) {
    this.name = "ServerChan3";
    this.fetchImpl = fetchImpl;
    this.sleepImpl = sleepImpl;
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
        const { status, json, text } = await fetchJson(
          this.fetchImpl,
          url,
          {
            method: "POST",
            headers: { "Content-Type": "application/json;charset=utf-8" },
            body: payload,
          },
          this.sleepImpl
        );
        if (json?.code !== 0) {
          allOk = false;
          errors.push(`${key.slice(0, 8)}...: ${truncateText(json?.message || text, 200) || `HTTP ${status}`}`);
        }
      } catch (err) {
        allOk = false;
        errors.push(`${key.slice(0, 8)}...: ${formatNotifierError(err)}`);
      }
    }
    return {
      name: this.name,
      ok: allOk,
      detail: allOk ? "推送成功" : truncateText(errors.join("; "), 200),
    };
  }
}

class WeComNotifier {
  constructor(cfg, fetchImpl, sleepImpl = defaultSleep) {
    this.name = "WeCom";
    this.fetchImpl = fetchImpl;
    this.sleepImpl = sleepImpl;
    this.webhookUrl = cfg.webhook_url;
  }

  async send(message) {
    const { status, json, text } = await fetchJson(
      this.fetchImpl,
      this.webhookUrl,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ msgtype: "text", text: { content: message } }),
      },
      this.sleepImpl
    );
    const ok = json?.errcode === 0;
    return {
      name: this.name,
      ok,
      detail: ok ? "推送成功" : truncateText(json?.errmsg || text, 200) || `HTTP ${status}`,
    };
  }
}

class DingTalkNotifier {
  constructor(cfg, fetchImpl, sleepImpl = defaultSleep) {
    this.name = "DingTalk";
    this.fetchImpl = fetchImpl;
    this.sleepImpl = sleepImpl;
    this.webhookUrl = (cfg.webhook_url || "").trim();
    this.secret = (cfg.secret || "").trim();
  }

  async send(message) {
    if (!this.webhookUrl) {
      return { name: this.name, ok: false, detail: "未配置 webhook_url" };
    }
    const url = buildDingTalkSignedUrl(this.webhookUrl, this.secret);
    const { status, json, text } = await fetchJson(
      this.fetchImpl,
      url,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ msgtype: "text", text: { content: message } }),
      },
      this.sleepImpl
    );
    if (!json) {
      return { name: this.name, ok: false, detail: `HTTP ${status} 非 JSON 响应: ${truncateText(text, 200)}` };
    }
    const ok = status === 200 && json.errcode === 0;
    return {
      name: this.name,
      ok,
      detail: ok ? "推送成功" : truncateText(`errcode=${json.errcode}, errmsg=${json.errmsg}`, 200),
    };
  }
}

class TelegramNotifier {
  constructor(cfg, fetchImpl, sleepImpl = defaultSleep) {
    this.name = "Telegram";
    this.fetchImpl = fetchImpl;
    this.sleepImpl = sleepImpl;
    this.botToken = cfg.bot_token || "";
    this.chatId = cfg.chat_id || "";
    this.baseUrl = (cfg.base_url || "https://api.telegram.org").replace(/\/+$/, "");
  }

  async send(message) {
    if (!this.botToken || !this.chatId) {
      return { name: this.name, ok: false, detail: "未配置 bot_token 或 chat_id" };
    }
    const url = `${this.baseUrl}/bot${this.botToken}/sendMessage`;
    const { status, json, text } = await fetchJson(
      this.fetchImpl,
      url,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: this.chatId, text: message }),
      },
      this.sleepImpl
    );
    const ok = Boolean(json?.ok);
    return {
      name: this.name,
      ok,
      detail: ok ? "推送成功" : truncateText(json?.description || text, 200) || `HTTP ${status}`,
    };
  }
}

class OneBotNotifier {
  constructor(cfg, fetchImpl, sleepImpl = defaultSleep) {
    this.name = "OneBot";
    this.fetchImpl = fetchImpl;
    this.sleepImpl = sleepImpl;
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
          },
          this.sleepImpl
        );
        if (json?.status !== "ok" && json?.retcode !== 0) {
          allOk = false;
          errors.push(`私聊 ${userId}: ${truncateText(json ? JSON.stringify(json) : text || status, 200)}`);
        }
      } catch (err) {
        allOk = false;
        errors.push(`私聊 ${userId}: ${formatNotifierError(err)}`);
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
          },
          this.sleepImpl
        );
        if (json?.status !== "ok" && json?.retcode !== 0) {
          allOk = false;
          errors.push(`群聊 ${groupId}: ${truncateText(json ? JSON.stringify(json) : text || status, 200)}`);
        }
      } catch (err) {
        allOk = false;
        errors.push(`群聊 ${groupId}: ${formatNotifierError(err)}`);
      }
    }

    return {
      name: this.name,
      ok: allOk,
      detail: allOk ? "推送成功" : truncateText(errors.join("; "), 200),
    };
  }
}

class CustomWebhookNotifier {
  constructor(cfg, fetchImpl, sleepImpl = defaultSleep) {
    this.name = "CustomWebhook";
    this.fetchImpl = fetchImpl;
    this.sleepImpl = sleepImpl;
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

    const resp = await fetchWithRetry(
      this.fetchImpl,
      targetUrl,
      {
        method: this.method,
        headers,
        body,
      },
      { sleepImpl: this.sleepImpl }
    );
    const ok = [200, 201, 202, 204].includes(resp.status);
    const respText = ok ? "" : await resp.text();
    return {
      name: this.name,
      ok,
      detail: ok ? `HTTP ${resp.status} 推送成功` : `HTTP ${resp.status}: ${truncateText(respText, 200)}`,
    };
  }
}

class QmsgNotifier {
  constructor(cfg, fetchImpl, sleepImpl = defaultSleep) {
    this.name = "Qmsg";
    this.fetchImpl = fetchImpl;
    this.sleepImpl = sleepImpl;
    this.key = String(cfg.key || "").trim();
    this.baseUrl = String(cfg.base_url || "https://qmsg.zendee.cn")
      .trim()
      .replace(/\/+$/, "");
  }

  async send(message) {
    if (!this.key) {
      return { name: this.name, ok: false, detail: "未配置 key" };
    }
    const url = `${this.baseUrl}/send/${encodeURIComponent(this.key)}`;
    const form = new URLSearchParams({ msg: message });
    const { status, json, text } = await fetchJson(
      this.fetchImpl,
      url,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: form.toString(),
      },
      this.sleepImpl
    );
    const ok = Boolean(json?.success);
    return {
      name: this.name,
      ok,
      detail: ok ? "推送成功" : truncateText(json?.reason || text, 200) || `HTTP ${status}`,
    };
  }
}

function escapeHtml(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

class EmailNotifier {
  constructor(cfg) {
    this.name = "Email";
    this.smtpHost = String(cfg.smtp_host || "").trim();
    const parsedPort = Number.parseInt(String(cfg.smtp_port ?? 465), 10);
    this.smtpPort = Number.isFinite(parsedPort) ? parsedPort : 465;
    this.useSsl =
      typeof cfg.use_ssl === "string"
        ? cfg.use_ssl.trim().toLowerCase() !== "false"
        : cfg.use_ssl !== false;
    this.username = String(cfg.username || "").trim();
    this.password = cfg.password === undefined || cfg.password === null ? "" : String(cfg.password);
    this.sender = String(cfg.sender || "").trim() || this.username;
    this.receiver = String(cfg.receiver || "").trim();
  }

  async send(message) {
    if (!this.smtpHost || !this.username || !this.password || !this.receiver) {
      return {
        name: this.name,
        ok: false,
        detail: "邮件配置不完整（需填写 smtp_host / username / password / receiver）",
      };
    }

    const transporter = nodemailer.createTransport({
      host: this.smtpHost,
      port: this.smtpPort,
      secure: this.useSsl,
      auth: {
        user: this.username,
        pass: this.password,
      },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
    });

    try {
      const htmlBody = escapeHtml(message).replaceAll("\n", "<br>");
      await transporter.sendMail({
        from: this.sender,
        to: this.receiver,
        subject: "森空岛签到通知",
        text: message,
        html: htmlBody,
      });
      return { name: this.name, ok: true, detail: "推送成功" };
    } catch (err) {
      return { name: this.name, ok: false, detail: formatNotifierError(err) };
    } finally {
      transporter.close();
    }
  }
}

class WeChatMPNotifier {
  constructor(cfg, fetchImpl, sleepImpl = defaultSleep) {
    this.name = "WeChatMP";
    this.fetchImpl = fetchImpl;
    this.sleepImpl = sleepImpl;
    this.appId = String(cfg.app_id || "").trim();
    this.appSecret = String(cfg.app_secret || "").trim();
    this.templateId = String(cfg.template_id || "").trim();
    this.openId = String(cfg.open_id || "").trim();
    this.apiBase = String(cfg.api_base || "https://api.weixin.qq.com")
      .trim()
      .replace(/\/+$/, "");
  }

  async send(message) {
    if (!this.appId || !this.appSecret || !this.templateId || !this.openId) {
      return {
        name: this.name,
        ok: false,
        detail: "微信服务号配置不完整（需填写 app_id / app_secret / template_id / open_id）",
      };
    }

    const tokenUrl =
      `${this.apiBase}/cgi-bin/token?grant_type=client_credential` +
      `&appid=${encodeURIComponent(this.appId)}` +
      `&secret=${encodeURIComponent(this.appSecret)}`;

    const tokenResp = await fetchJson(this.fetchImpl, tokenUrl, { method: "GET" }, this.sleepImpl);
    const accessToken = tokenResp.json?.access_token;
    if (!accessToken) {
      const errcode = tokenResp.json?.errcode;
      const hint =
        errcode === 40164
          ? "（微信公众平台 IP 白名单限制：EdgeOne 无固定公网出口 IP）"
          : "";
      const errDetail = truncateText(
        tokenResp.json ? JSON.stringify(tokenResp.json) : tokenResp.text || `HTTP ${tokenResp.status}`,
        200
      );
      return {
        name: this.name,
        ok: false,
        detail: `获取 access_token 失败${hint}: ${errDetail}`,
      };
    }

    const lines = message.split("\n");
    const title = lines[0] || "签到通知";
    const content = lines.slice(1).join("\n");
    const payload = {
      touser: this.openId,
      template_id: this.templateId,
      data: {
        first: { value: title, color: "#173177" },
        keyword1: { value: content.slice(0, 200), color: "#173177" },
        remark: {
          value: content.length > 200 ? content.slice(200) : "签到完成",
          color: "#999999",
        },
      },
    };

    const sendUrl = `${this.apiBase}/cgi-bin/message/template/send?access_token=${encodeURIComponent(accessToken)}`;
    const { status, json, text } = await fetchJson(
      this.fetchImpl,
      sendUrl,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      },
      this.sleepImpl
    );
    const ok = json?.errcode === 0;
    return {
      name: this.name,
      ok,
      detail: ok ? "推送成功" : truncateText(json?.errmsg || text, 200) || `HTTP ${status}`,
    };
  }
}

export class NotifierManager {
  constructor(config = {}, fetchImpl = fetch, { sleepImpl = defaultSleep } = {}) {
    this.notifiers = [];
    const notifyCfg = config.notify || {};

    // 兼容老版本顶层 qmsg_key
    const qmsgCfg = { ...(notifyCfg.qmsg || {}) };
    const qmsgKey = qmsgCfg.key || config.qmsg_key;
    if (qmsgKey) {
      qmsgCfg.key = qmsgKey;
      this.notifiers.push(new QmsgNotifier(qmsgCfg, fetchImpl, sleepImpl));
    }

    const onebotCfg = notifyCfg.onebot || {};
    if (onebotCfg.url) {
      this.notifiers.push(new OneBotNotifier(onebotCfg, fetchImpl, sleepImpl));
    }

    const emailCfg = notifyCfg.email || {};
    if (emailCfg.smtp_host) {
      this.notifiers.push(new EmailNotifier(emailCfg));
    }

    const wecomCfg = notifyCfg.wecom || {};
    if (wecomCfg.webhook_url) {
      this.notifiers.push(new WeComNotifier(wecomCfg, fetchImpl, sleepImpl));
    }

    const wechatMpCfg = notifyCfg.wechat_mp || {};
    if (wechatMpCfg.app_id) {
      this.notifiers.push(new WeChatMPNotifier(wechatMpCfg, fetchImpl, sleepImpl));
    }

    const scCfg = notifyCfg.serverchan || {};
    if (scCfg.send_key) {
      this.notifiers.push(new ServerChanNotifier(scCfg, fetchImpl, sleepImpl));
    }

    const sc3Cfg = notifyCfg.serverchan3 || {};
    if (sc3Cfg.send_key || (Array.isArray(sc3Cfg.send_keys) && sc3Cfg.send_keys.length)) {
      this.notifiers.push(new ServerChan3Notifier(sc3Cfg, fetchImpl, sleepImpl));
    }

    const barkCfg = notifyCfg.bark || {};
    if (
      barkCfg.key ||
      barkCfg.device_key ||
      (Array.isArray(barkCfg.device_keys) && barkCfg.device_keys.length)
    ) {
      this.notifiers.push(new BarkNotifier(barkCfg, fetchImpl, sleepImpl));
    }

    const tgCfg = notifyCfg.telegram || {};
    if (tgCfg.bot_token && tgCfg.chat_id) {
      this.notifiers.push(new TelegramNotifier(tgCfg, fetchImpl, sleepImpl));
    }

    const dtCfg = notifyCfg.dingtalk || {};
    if (dtCfg.webhook_url) {
      this.notifiers.push(new DingTalkNotifier(dtCfg, fetchImpl, sleepImpl));
    }

    const cwCfg = notifyCfg.custom_webhook || {};
    if (cwCfg.url) {
      this.notifiers.push(new CustomWebhookNotifier(cwCfg, fetchImpl, sleepImpl));
    }
  }

  async sendAll(message) {
    return Promise.all(
      this.notifiers.map(async (notifier) => {
        try {
          return await notifier.send(message);
        } catch (err) {
          return {
            name: notifier.name,
            ok: false,
            detail: formatNotifierError(err),
          };
        }
      })
    );
  }
}

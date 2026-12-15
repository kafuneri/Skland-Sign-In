/**
 * Authentication, signed HttpOnly session cookies, AES-256-GCM config encryption,
 * and Cron access verification for EdgeOne Makers Node Functions.
 */

import crypto from "node:crypto";

const SESSION_COOKIE_NAME = "skland_session";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const KEY_CACHE = new Map();

export function getEnvValue(contextOrEnv, key) {
  if (!contextOrEnv) return process.env[key];
  if (contextOrEnv.env && contextOrEnv.env[key] !== undefined) {
    return contextOrEnv.env[key];
  }
  if (contextOrEnv[key] !== undefined) {
    return contextOrEnv[key];
  }
  return process.env[key];
}

export function getAdminPassword(contextOrEnv) {
  const val = getEnvValue(contextOrEnv, "ADMIN_PASSWORD");
  return val ? String(val) : "";
}

export function getEncryptSecret(contextOrEnv) {
  const dedicated = getEnvValue(contextOrEnv, "CONFIG_ENCRYPT_KEY");
  if (dedicated && String(dedicated).trim()) {
    return String(dedicated);
  }
  return getAdminPassword(contextOrEnv);
}

export function jsonResponse(data, status = 200, extraHeaders = {}) {
  const headers = new Headers(extraHeaders);
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  return new Response(JSON.stringify(data), { status, headers });
}

export function constantTimeEqual(a, b) {
  const hashA = crypto.createHash("sha256").update(String(a || ""), "utf8").digest();
  const hashB = crypto.createHash("sha256").update(String(b || ""), "utf8").digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function deriveAesKey(secret) {
  const cacheKey = crypto.createHash("sha256").update(secret, "utf8").digest("hex");
  if (KEY_CACHE.has(cacheKey)) {
    return KEY_CACHE.get(cacheKey);
  }
  const key = crypto.scryptSync(secret, "skland-edgeone-blob-v1", 32);
  KEY_CACHE.set(cacheKey, key);
  return key;
}

export function encryptText(plainText, secret) {
  if (!secret) {
    throw new Error("缺少加密密钥（请配置 ADMIN_PASSWORD 或 CONFIG_ENCRYPT_KEY）");
  }
  const key = deriveAesKey(secret);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plainText, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return JSON.stringify({
    v: 1,
    alg: "aes-256-gcm",
    iv: iv.toString("base64"),
    tag: tag.toString("base64"),
    data: ciphertext.toString("base64"),
  });
}

export function decryptText(payloadJson, secret) {
  if (!secret) {
    throw new Error("缺少解密密钥（请配置 ADMIN_PASSWORD 或 CONFIG_ENCRYPT_KEY）");
  }
  const parsed = typeof payloadJson === "string" ? JSON.parse(payloadJson) : payloadJson;
  if (!parsed || parsed.v !== 1 || parsed.alg !== "aes-256-gcm") {
    throw new Error("不支持的加密配置格式");
  }
  const key = deriveAesKey(secret);
  const iv = Buffer.from(parsed.iv, "base64");
  const tag = Buffer.from(parsed.tag, "base64");
  const ciphertext = Buffer.from(parsed.data, "base64");

  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  try {
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return plain.toString("utf8");
  } catch {
    throw new Error(
      "配置解密失败（请确认 ADMIN_PASSWORD 或 CONFIG_ENCRYPT_KEY 未变更；若已修改登录密码，请将旧密码配置到 CONFIG_ENCRYPT_KEY 或重新保存配置）"
    );
  }
}

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

function isHttpsRequest(request) {
  const proto = request.headers.get("x-forwarded-proto");
  if (proto) return proto.toLowerCase().includes("https");
  try {
    return new URL(request.url).protocol === "https:";
  } catch {
    return false;
  }
}

export function buildSessionCookie(request, adminPassword) {
  const now = Date.now();
  const payload = Buffer.from(
    JSON.stringify({ iat: now, exp: now + SESSION_TTL_MS }),
    "utf8"
  ).toString("base64url");
  const sig = crypto
    .createHmac("sha256", Buffer.from(`session:${adminPassword}`, "utf8"))
    .update(payload, "utf8")
    .digest("base64url");
  const token = `${payload}.${sig}`;

  const attrs = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    "HttpOnly",
    "Path=/",
    "SameSite=Lax",
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
  ];
  if (isHttpsRequest(request)) {
    attrs.push("Secure");
  }
  return attrs.join("; ");
}

export function buildClearSessionCookie(request) {
  const attrs = [
    `${SESSION_COOKIE_NAME}=`,
    "HttpOnly",
    "Path=/",
    "SameSite=Lax",
    "Max-Age=0",
  ];
  if (isHttpsRequest(request)) {
    attrs.push("Secure");
  }
  return attrs.join("; ");
}

export function verifySessionCookie(request, adminPassword) {
  if (!adminPassword || !request) return false;
  const cookies = parseCookies(request.headers.get("cookie") || "");
  const token = cookies[SESSION_COOKIE_NAME];
  if (!token) return false;

  const dotIdx = token.indexOf(".");
  if (dotIdx <= 0) return false;
  const payload = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);

  const expectedSig = crypto
    .createHmac("sha256", Buffer.from(`session:${adminPassword}`, "utf8"))
    .update(payload, "utf8")
    .digest("base64url");
  if (!constantTimeEqual(sig, expectedSig)) {
    return false;
  }

  try {
    const decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return typeof decoded.exp === "number" && decoded.exp > Date.now();
  } catch {
    return false;
  }
}

export function requireAdmin(context) {
  const adminPassword = getAdminPassword(context);
  if (!adminPassword) {
    return {
      ok: false,
      response: jsonResponse(
        {
          error: "未配置 ADMIN_PASSWORD 环境变量，请在 EdgeOne 控制台设置并重新部署。",
          code: "ADMIN_NOT_CONFIGURED",
        },
        503
      ),
    };
  }
  if (!verifySessionCookie(context.request, adminPassword)) {
    return {
      ok: false,
      response: jsonResponse(
        {
          error: "未登录或会话已过期，请先登录。",
          code: "UNAUTHORIZED",
        },
        401
      ),
    };
  }
  return {
    ok: true,
    adminPassword,
    encryptSecret: getEncryptSecret(context),
  };
}

export function getShanghaiTimeMinutes(nowDate = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(nowDate);
  const map = {};
  for (const p of parts) {
    if (p.type !== "literal") map[p.type] = p.value;
  }
  return Number(map.hour) * 60 + Number(map.minute);
}

export function isWithinCronWindow(windowExpr, nowDate = new Date()) {
  const expr = String(windowExpr || "06:45-08:30").trim();
  if (expr === "*") return true;
  if (!expr) return false;

  const match = /^(\d{1,2})[:：](\d{2})\s*-\s*(\d{1,2})[:：](\d{2})$/.exec(expr);
  if (!match) return false;

  const sh = Number(match[1]);
  const sm = Number(match[2]);
  const eh = Number(match[3]);
  const em = Number(match[4]);
  if (sh < 0 || sh > 23 || eh < 0 || eh > 23 || sm < 0 || sm > 59 || em < 0 || em > 59) {
    return false;
  }

  const startMin = sh * 60 + sm;
  const endMin = eh * 60 + em;
  const curMin = getShanghaiTimeMinutes(nowDate);

  if (startMin <= endMin) {
    return curMin >= startMin && curMin <= endMin;
  }
  // Handle overnight wrap (e.g. "23:30-02:00")
  return curMin >= startMin || curMin <= endMin;
}

export function verifyCronAccess(context, payload = {}, cronWindow = "06:45-08:30", nowDate = new Date()) {
  const adminPassword = getAdminPassword(context);
  if (adminPassword && verifySessionCookie(context.request, adminPassword)) {
    return { ok: true, via: "session" };
  }

  const cronSecret = getEnvValue(context, "CRON_SECRET");
  if (cronSecret && String(cronSecret).trim()) {
    const provided =
      payload?.secret ||
      context.request.headers.get("x-cron-secret") ||
      "";
    if (!provided || !constantTimeEqual(provided, String(cronSecret).trim())) {
      return { ok: false, status: 403, error: "CRON_SECRET 校验失败" };
    }
    return { ok: true, via: "secret" };
  }

  if (!isWithinCronWindow(cronWindow, nowDate)) {
    return {
      ok: false,
      status: 403,
      error: `未设置 CRON_SECRET，且当前北京时间不在允许窗口 (${cronWindow}) 内`,
    };
  }
  return { ok: true, via: "window" };
}

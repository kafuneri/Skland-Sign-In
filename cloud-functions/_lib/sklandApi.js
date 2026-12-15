/**
 * Skland API client ported 1:1 from Skland-Sign-In/skland_api.py.
 * Handles Shumei device ID generation, Hypergryph OAuth2, credential exchange,
 * HMAC/MD5 request signing, and Arknights / Endfield daily attendance.
 */

import crypto from "node:crypto";
import { gzipSync } from "node:zlib";
import { desEncryptEcbNullPad } from "./desEcb.js";

export const USER_AGENT =
  "Mozilla/5.0 (Linux; Android 12; SM-A5560 Build/V417IR; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/101.0.4951.61 Safari/537.36; SKLand/1.52.1";
export const LOGIN_USER_AGENT =
  "Skland/1.0.1 (com.hypergryph.skland; build:100001014; Android 31; ) Okhttp/4.11.0";

export const DES_RULE = {
  appId: { cipher: "DES", is_encrypt: 1, key: "uy7mzc4h", obfuscated_name: "xx" },
  box: { is_encrypt: 0, obfuscated_name: "jf" },
  canvas: { cipher: "DES", is_encrypt: 1, key: "snrn887t", obfuscated_name: "yk" },
  clientSize: { cipher: "DES", is_encrypt: 1, key: "cpmjjgsu", obfuscated_name: "zx" },
  organization: { cipher: "DES", is_encrypt: 1, key: "78moqjfc", obfuscated_name: "dp" },
  os: { cipher: "DES", is_encrypt: 1, key: "je6vk6t4", obfuscated_name: "pj" },
  platform: { cipher: "DES", is_encrypt: 1, key: "pakxhcd2", obfuscated_name: "gm" },
  plugins: { cipher: "DES", is_encrypt: 1, key: "v51m3pzl", obfuscated_name: "kq" },
  pmf: { cipher: "DES", is_encrypt: 1, key: "2mdeslu3", obfuscated_name: "vw" },
  protocol: { is_encrypt: 0, obfuscated_name: "protocol" },
  referer: { cipher: "DES", is_encrypt: 1, key: "y7bmrjlc", obfuscated_name: "ab" },
  res: { cipher: "DES", is_encrypt: 1, key: "whxqm2a7", obfuscated_name: "hf" },
  rtype: { cipher: "DES", is_encrypt: 1, key: "x8o2h2bl", obfuscated_name: "lo" },
  sdkver: { cipher: "DES", is_encrypt: 1, key: "9q3dcxp2", obfuscated_name: "sc" },
  status: { cipher: "DES", is_encrypt: 1, key: "2jbrxxw4", obfuscated_name: "an" },
  subVersion: { cipher: "DES", is_encrypt: 1, key: "eo3i2puh", obfuscated_name: "ns" },
  svm: { cipher: "DES", is_encrypt: 1, key: "fzj3kaeh", obfuscated_name: "qr" },
  time: { cipher: "DES", is_encrypt: 1, key: "q2t3odsk", obfuscated_name: "nb" },
  timezone: { cipher: "DES", is_encrypt: 1, key: "1uv05lj5", obfuscated_name: "as" },
  tn: { cipher: "DES", is_encrypt: 1, key: "x9nzj1bp", obfuscated_name: "py" },
  trees: { cipher: "DES", is_encrypt: 1, key: "acfs0xo4", obfuscated_name: "pi" },
  ua: { cipher: "DES", is_encrypt: 1, key: "k92crp1t", obfuscated_name: "bj" },
  url: { cipher: "DES", is_encrypt: 1, key: "y95hjkoo", obfuscated_name: "cf" },
  version: { is_encrypt: 0, obfuscated_name: "version" },
  vpw: { cipher: "DES", is_encrypt: 1, key: "r9924ab5", obfuscated_name: "ca" },
};

export const DES_TARGET = {
  protocol: 102,
  organization: "UWXspnCCJN4sfYlNfqps",
  appId: "default",
  os: "web",
  version: "3.0.0",
  sdkver: "3.0.0",
  box: "",
  rtype: "all",
  subVersion: "1.0.0",
  time: 0,
};

export const BROWSER_ENV = {
  plugins:
    "MicrosoftEdgePDFPluginPortableDocumentFormatinternal-pdf-viewer1,MicrosoftEdgePDFViewermhjfbmdgcfjbbpaeojofohoefgiehjai1",
  ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36 Edg/129.0.0.0",
  canvas: "259ffe69",
  timezone: -480,
  platform: "Win32",
  url: "https://www.skland.com/",
  referer: "",
  res: "1920_1080_24_1.25",
  clientSize: "0_0_1080_1920_1920_1080_1920_1080",
  status: "0011",
};

export const RSA_PUBLIC_KEY =
  "MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQCmxMNr7n8ZeT0tE1R9j/mPixoinPkeM+k4VGIn/s0k7N5rJAfnZ0eMER+QhwFvshzo0LNmeUkpR8uIlU/GEVr8mN28sKmwd2gpygqj0ePnBmOW4v0ZVwbSYK+izkhVFk2V/doLoMbWy6b+UnA8mkjvg0iYWRByfRsK2gdl7llqCwIDAQAB";

const SIGNED_ALREADY_KEYWORDS = [
  "已签到",
  "请勿重复",
  "重复签到",
  "already",
  "签到过",
  "今日已",
];

function md5Hex(input) {
  return crypto.createHash("md5").update(input).digest("hex");
}

function md5Buf(input) {
  return crypto.createHash("md5").update(input).digest();
}

export function formatShanghaiTimestamp(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);

  const map = {};
  for (const part of parts) {
    if (part.type !== "literal") map[part.type] = part.value;
  }
  return `${map.year}${map.month}${map.day}${map.hour}${map.minute}${map.second}`;
}

export function applyDesRules(data) {
  const result = {};
  for (const [key, value] of Object.entries(data)) {
    const strValue = typeof value === "string" ? value : String(value);
    const rule = DES_RULE[key];

    if (rule) {
      if (rule.is_encrypt === 1) {
        const desKey = Buffer.from(rule.key, "utf8");
        const encrypted = desEncryptEcbNullPad(desKey, Buffer.from(strValue, "utf8"));
        result[rule.obfuscated_name] = encrypted.toString("base64");
      } else {
        result[rule.obfuscated_name] = value;
      }
    } else {
      result[key] = value;
    }
  }
  return result;
}

export function getTn(data) {
  const sortedKeys = Object.keys(data).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  let result = "";
  for (const key of sortedKeys) {
    const value = data[key];
    if (typeof value === "bigint") {
      result += (value * 10000n).toString();
    } else if (typeof value === "number" && Number.isInteger(value)) {
      // Use BigInt so 2026+ ms timestamps * 10000 never exceed Number.MAX_SAFE_INTEGER.
      result += (BigInt(value) * 10000n).toString();
    } else if (value && typeof value === "object" && !Array.isArray(value)) {
      result += getTn(value);
    } else {
      result += value ? String(value) : "";
    }
  }
  return result;
}

export function aesEncrypt(dataBuf, keyBuf) {
  const rawBuf = Buffer.isBuffer(dataBuf) ? dataBuf : Buffer.from(dataBuf);
  const key = Buffer.isBuffer(keyBuf) ? keyBuf : Buffer.from(keyBuf);

  let encodedB64 = Buffer.from(rawBuf.toString("base64"), "utf8");
  const padLen = 16 - (encodedB64.length % 16);
  if (padLen < 16) {
    encodedB64 = Buffer.concat([encodedB64, Buffer.alloc(padLen, 0)]);
  }

  const iv = Buffer.from("0102030405060708", "utf8");
  const cipher = crypto.createCipheriv("aes-128-cbc", key, iv);
  cipher.setAutoPadding(true);
  const encrypted = Buffer.concat([cipher.update(encodedB64), cipher.final()]);
  return encrypted.toString("hex");
}

export function getSmid(nowDate = new Date(), uid = crypto.randomUUID()) {
  const timeStr = formatShanghaiTimestamp(nowDate);
  const v = `${timeStr}${md5Hex(Buffer.from(uid, "utf8"))}00`;
  const smskWeb = md5Buf(Buffer.from(`smsk_web_${v}`, "utf8"));
  const suffix = smskWeb.subarray(0, 7).toString("hex");
  return `${v}${suffix}0`;
}

export function rsaEncryptUid(uid) {
  const publicKeyDer = Buffer.from(RSA_PUBLIC_KEY, "base64");
  const keyObj = crypto.createPublicKey({ key: publicKeyDer, format: "der", type: "spki" });
  const encrypted = crypto.publicEncrypt(
    { key: keyObj, padding: crypto.constants.RSA_PKCS1_PADDING },
    Buffer.from(uid, "utf8")
  );
  return encrypted.toString("base64");
}

export function generateSignature(token, path, bodyOrQuery, did, timestampOverride = null) {
  const timestamp = timestampOverride ?? Math.floor(Date.now() / 1000) - 2;
  const headerCa = {
    platform: "3",
    timestamp: String(timestamp),
    dId: did,
    vName: "1.0.0",
  };
  const headerCaStr = JSON.stringify(headerCa);
  const s = `${path}${bodyOrQuery}${timestamp}${headerCaStr}`;
  const hmacResult = crypto
    .createHmac("sha256", Buffer.from(token, "utf8"))
    .update(s, "utf8")
    .digest("hex");
  const sign = md5Hex(Buffer.from(hmacResult, "utf8"));
  return { sign, headerCa };
}

export function isSignedAlreadyError(error) {
  const errorLower = (error || "").toLowerCase();
  return SIGNED_ALREADY_KEYWORDS.some((kw) => errorLower.includes(kw));
}

function formatRequestError(url, err) {
  if (!err) return new Error("Request failed");
  const baseMsg = err.message || String(err);
  if (baseMsg.startsWith("Invalid JSON response")) {
    return err;
  }

  let endpoint = "";
  try {
    const parsed = new URL(String(url));
    endpoint = `${parsed.host}${parsed.pathname}`;
  } catch {
    endpoint = String(url || "");
  }

  const causeParts = [];
  let cur = err.cause;
  for (let depth = 0; depth < 3 && cur; depth++) {
    const part = [cur.code, cur.message].filter(Boolean).join(": ");
    if (part && !causeParts.includes(part)) {
      causeParts.push(part);
    }
    cur = cur.cause;
  }

  const detail = [endpoint, ...causeParts].filter(Boolean).join(" | ");
  return new Error(detail ? `${baseMsg} (${detail})` : baseMsg, { cause: err });
}

export class SklandAPI {
  constructor({ maxRetries = 3, requestTimeoutMs = 15000, deadlineMs = null, fetchImpl = fetch, sleepImpl } = {}) {
    this.maxRetries = maxRetries;
    this.requestTimeoutMs = requestTimeoutMs;
    this.deadlineMs = Number.isFinite(deadlineMs) ? deadlineMs : null;
    this.fetchImpl = fetchImpl;
    this.sleepImpl = sleepImpl || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this._did = null;
  }

  isSignedAlreadyError(error) {
    return isSignedAlreadyError(error);
  }

  async _request(method, url, { headers = {}, jsonData = undefined, rawBody = undefined } = {}) {
    let lastError = null;

    for (let attempt = 1; attempt <= this.maxRetries; attempt++) {
      let timeoutMs = this.requestTimeoutMs;
      if (this.deadlineMs !== null) {
        const remainingMs = this.deadlineMs - Date.now();
        if (remainingMs <= 1500) {
          throw formatRequestError(url, lastError || new Error("已达单次执行时间上限"));
        }
        timeoutMs = Math.max(1000, Math.min(this.requestTimeoutMs, remainingMs - 500));
      }

      try {
        const reqHeaders = { ...headers };
        let body;
        if (rawBody !== undefined) {
          body = rawBody;
          if (!reqHeaders["Content-Type"] && !reqHeaders["content-type"]) {
            reqHeaders["Content-Type"] = "application/json";
          }
        } else if (jsonData !== undefined) {
          body = JSON.stringify(jsonData);
          if (!reqHeaders["Content-Type"] && !reqHeaders["content-type"]) {
            reqHeaders["Content-Type"] = "application/json";
          }
        }

        const resp = await this.fetchImpl(url, {
          method,
          headers: reqHeaders,
          body,
          signal: AbortSignal.timeout(timeoutMs),
        });
        const text = await resp.text();
        try {
          return JSON.parse(text);
        } catch {
          throw new Error(`Invalid JSON response (HTTP ${resp.status}): ${text.slice(0, 200)}`);
        }
      } catch (err) {
        lastError = err;
        if (attempt < this.maxRetries) {
          const backoffMs = 1500 * attempt;
          if (this.deadlineMs !== null && Date.now() + backoffMs + 2000 > this.deadlineMs) {
            break;
          }
          await this.sleepImpl(backoffMs);
        }
      }
    }

    throw lastError
      ? formatRequestError(url, lastError)
      : new Error(`Request failed after ${this.maxRetries} attempts`);
  }

  async getDeviceId() {
    if (this._did) {
      return this._did;
    }

    const uid = crypto.randomUUID();
    const priIdHash = md5Buf(Buffer.from(uid, "utf8")).subarray(0, 8);
    const priIdHex = priIdHash.toString("hex");
    const epBase64 = rsaEncryptUid(uid);

    const inMs = Date.now();
    const browser = {
      ...BROWSER_ENV,
      vpw: crypto.randomUUID(),
      trees: crypto.randomUUID(),
      svm: inMs,
      pmf: inMs,
    };

    const desTarget = {
      ...DES_TARGET,
      smid: getSmid(new Date(inMs)),
      ...browser,
    };

    const tnInput = getTn(desTarget);
    desTarget.tn = md5Hex(Buffer.from(tnInput, "utf8"));

    const desResult = applyDesRules(desTarget);
    const jsonStr = JSON.stringify(desResult);
    const compressed = gzipSync(Buffer.from(jsonStr, "utf8"), { level: 2 });
    const encrypted = aesEncrypt(compressed, Buffer.from(priIdHex, "utf8"));

    const response = await this._request("POST", "https://fp-it.portal101.cn/deviceprofile/v4", {
      jsonData: {
        appId: "default",
        compress: 2,
        data: encrypted,
        encode: 5,
        ep: epBase64,
        organization: "UWXspnCCJN4sfYlNfqps",
        os: "web",
      },
    });

    if (response?.code !== 1100) {
      throw new Error(`Device ID generation failed: ${JSON.stringify(response)}`);
    }

    this._did = `B${response.detail.deviceId}`;
    return this._did;
  }

  _getBaseHeaders(did) {
    return {
      "User-Agent": USER_AGENT,
      "Accept-Encoding": "gzip",
      "X-Requested-With": "com.hypergryph.skland",
      dId: did,
    };
  }

  _getLoginHeaders(did) {
    return {
      "User-Agent": LOGIN_USER_AGENT,
      "Accept-Encoding": "gzip",
      dId: did,
    };
  }

  _getSignedHeaders(url, method, body, cred, did) {
    const parsed = new URL(url);
    const path = parsed.pathname;
    const query = parsed.search ? parsed.search.slice(1) : "";

    const bodyOrQuery = method.toUpperCase() === "GET" ? query : body || "";
    const { sign, headerCa } = generateSignature(cred.token, path, bodyOrQuery, did);

    const headers = this._getBaseHeaders(did);
    headers.cred = cred.cred;
    headers.sign = sign;
    for (const [k, v] of Object.entries(headerCa)) {
      headers[k] = String(v);
    }
    return headers;
  }

  async getAuthorization(userToken) {
    const did = await this.getDeviceId();
    const headers = this._getLoginHeaders(did);

    const response = await this._request("POST", "https://as.hypergryph.com/user/oauth2/v2/grant", {
      headers,
      jsonData: { appCode: "4ca99fa6b56cc2ba", token: userToken, type: 0 },
    });

    if (response?.status !== 0) {
      throw new Error(`Authorization failed: ${response?.message || "Unknown error"}`);
    }
    return response.data.code;
  }

  async getCredential(authorization) {
    const did = await this.getDeviceId();
    const headers = this._getLoginHeaders(did);

    const response = await this._request(
      "POST",
      "https://zonai.skland.com/web/v1/user/auth/generate_cred_by_code",
      {
        headers,
        jsonData: { code: authorization, kind: 1 },
      }
    );

    if (response?.code !== 0) {
      throw new Error(`Credential failed: ${response?.message || "Unknown error"}`);
    }

    return {
      token: response.data.token,
      cred: response.data.cred,
    };
  }

  async getBindingList(cred) {
    const did = await this.getDeviceId();
    const url = "https://zonai.skland.com/api/v1/game/player/binding";
    const headers = this._getSignedHeaders(url, "GET", null, cred, did);

    const response = await this._request("GET", url, { headers });

    if (response?.code !== 0) {
      const msg = response?.message || "Unknown error";
      if (msg === "用户未登录") {
        throw new Error("用户登录已过期，请重新登录");
      }
      throw new Error(`获取绑定列表失败: ${msg}`);
    }

    const bindings = [];
    for (const item of response?.data?.list || []) {
      const appCode = item.appCode || "";
      if (appCode !== "arknights" && appCode !== "endfield") {
        continue;
      }

      for (const binding of item.bindingList || []) {
        bindings.push({
          appCode,
          gameName: binding.gameName || "Unknown",
          nickname: binding.nickName || "Unknown",
          channelName: binding.channelName || "Unknown",
          uid: binding.uid || "",
          gameId: binding.gameId ?? 1,
          roles: binding.roles || [],
        });
      }
    }
    return bindings;
  }

  async signArknights(cred, binding) {
    const did = await this.getDeviceId();
    const url = "https://zonai.skland.com/api/v1/game/attendance";
    const bodyStr = JSON.stringify({ gameId: binding.gameId, uid: binding.uid });
    const headers = this._getSignedHeaders(url, "POST", bodyStr, cred, did);

    let response;
    try {
      response = await this._request("POST", url, {
        headers,
        rawBody: bodyStr,
      });
    } catch (err) {
      return {
        success: false,
        game: "明日方舟",
        nickname: binding.nickname,
        channel: binding.channelName,
        awards: [],
        error: err.message || String(err),
      };
    }

    if (response?.code !== 0) {
      return {
        success: false,
        game: "明日方舟",
        nickname: binding.nickname,
        channel: binding.channelName,
        awards: [],
        error: response?.message || "Unknown error",
      };
    }

    const awards = [];
    for (const award of response?.data?.awards || []) {
      const name = award?.resource?.name || "Unknown";
      const count = award?.count ?? 1;
      awards.push(`${name}x${count}`);
    }

    return {
      success: true,
      game: "明日方舟",
      nickname: binding.nickname,
      channel: binding.channelName,
      awards,
      error: "",
    };
  }

  async signEndfield(cred, binding) {
    const results = [];
    const roles = binding.roles || [];

    if (!roles.length) {
      return [
        {
          success: false,
          game: "终末地",
          nickname: binding.nickname,
          channel: binding.channelName,
          awards: [],
          error: "没有角色数据",
        },
      ];
    }

    const did = await this.getDeviceId();
    const url = "https://zonai.skland.com/web/v1/game/endfield/attendance";

    for (const role of roles) {
      const roleNickname = role.nickname || binding.nickname;
      const roleId = role.roleId || "";
      const serverId = role.serverId || "";

      const headers = this._getSignedHeaders(url, "POST", "", cred, did);
      headers["Content-Type"] = "application/json";
      headers["sk-game-role"] = `3_${roleId}_${serverId}`;
      headers.referer = "https://game.skland.com/";
      headers.origin = "https://game.skland.com/";

      let response;
      try {
        response = await this._request("POST", url, { headers });
      } catch (err) {
        results.push({
          success: false,
          game: "终末地",
          nickname: roleNickname,
          channel: binding.channelName,
          awards: [],
          error: err.message || String(err),
        });
        continue;
      }

      if (response?.code !== 0) {
        results.push({
          success: false,
          game: "终末地",
          nickname: roleNickname,
          channel: binding.channelName,
          awards: [],
          error: response?.message || "Unknown error",
        });
        continue;
      }

      const awards = [];
      const awardIds = response?.data?.awardIds || [];
      const resourceMap = response?.data?.resourceInfoMap || {};
      for (const award of awardIds) {
        const aid = award.id || "";
        if (aid && resourceMap[aid]) {
          const info = resourceMap[aid];
          const name = info.name || "Unknown";
          const count = info.count ?? 1;
          awards.push(`${name}x${count}`);
        }
      }

      results.push({
        success: true,
        game: "终末地",
        nickname: roleNickname,
        channel: binding.channelName,
        awards,
        error: "",
      });
    }

    return results;
  }

  async doFullSignIn(userToken, gameType = 0) {
    const authCode = await this.getAuthorization(userToken);
    const cred = await this.getCredential(authCode);
    const bindings = await this.getBindingList(cred);

    if (!bindings.length) {
      return { results: [], nickname: "" };
    }

    const nickname = bindings[0]?.nickname || "";
    const results = [];

    for (const binding of bindings) {
      if (binding.appCode === "arknights" && (gameType === 0 || gameType === 1)) {
        const result = await this.signArknights(cred, binding);
        results.push(result);
      } else if (binding.appCode === "endfield" && (gameType === 0 || gameType === 2)) {
        const endfieldResults = await this.signEndfield(cred, binding);
        results.push(...endfieldResults);
      }
    }

    return { results, nickname };
  }
}

/**
 * Strong-consistency Blob storage wrapper using @edgeone/pages-blob,
 * with a local filesystem fallback strictly gated behind LOCAL_BLOB_DIR for tests.
 */

import { getStore } from "@edgeone/pages-blob";
import fs from "node:fs/promises";
import path from "node:path";
import { decryptText, encryptText, getEncryptSecret, getEnvValue } from "./auth.js";
import { DEFAULT_CONFIG_YAML, parseYamlConfig } from "./configSchema.js";

const STORE_NAME = "skland-sign-in";
const CONFIG_KEY = "config/config.enc";
const DAILY_STATE_KEY = "state/daily.json";
const HISTORY_KEY = "logs/history.json";
const CRON_DEBUG_KEY = "logs/cron-debug.json";

function createLocalFileStore(rootDir) {
  const base = path.resolve(rootDir);

  function resolveKeyPath(key) {
    const cleaned = String(key).replace(/^\/+/, "");
    const full = path.resolve(base, cleaned);
    if (!full.startsWith(base + path.sep) && full !== base) {
      throw new Error(`Invalid local blob key: ${key}`);
    }
    return full;
  }

  return {
    async get(key, options = {}) {
      try {
        const buf = await fs.readFile(resolveKeyPath(key));
        const type = options.type || "text";
        if (type === "json") return JSON.parse(buf.toString("utf8"));
        if (type === "arrayBuffer") {
          return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
        }
        return buf.toString("utf8");
      } catch (err) {
        if (err.code === "ENOENT") return null;
        throw err;
      }
    },
    async set(key, value) {
      const target = resolveKeyPath(key);
      await fs.mkdir(path.dirname(target), { recursive: true });
      const data = typeof value === "string" ? value : Buffer.from(value);
      await fs.writeFile(target, data);
    },
    async setJSON(key, value) {
      await this.set(key, JSON.stringify(value));
    },
    async delete(key) {
      try {
        await fs.unlink(resolveKeyPath(key));
      } catch (err) {
        if (err.code !== "ENOENT") throw err;
      }
    },
  };
}

let cachedCloudStore = null;

export function getBlobStore(contextOrEnv) {
  const localDir = getEnvValue(contextOrEnv, "LOCAL_BLOB_DIR");
  if (localDir && String(localDir).trim()) {
    return createLocalFileStore(String(localDir).trim());
  }
  if (!cachedCloudStore) {
    cachedCloudStore = getStore({ name: STORE_NAME, consistency: "strong" });
  }
  return cachedCloudStore;
}

export async function loadEncryptedConfig(contextOrEnv) {
  const store = getBlobStore(contextOrEnv);
  const cipherText = await store.get(CONFIG_KEY, { type: "text", consistency: "strong" });
  if (!cipherText) {
    return {
      exists: false,
      yaml: DEFAULT_CONFIG_YAML,
      config: parseYamlConfig(DEFAULT_CONFIG_YAML),
    };
  }
  const secret = getEncryptSecret(contextOrEnv);
  const yamlText = decryptText(cipherText, secret);
  return {
    exists: true,
    yaml: yamlText,
    config: parseYamlConfig(yamlText),
  };
}

export async function saveEncryptedConfig(contextOrEnv, yamlText) {
  const parsed = parseYamlConfig(yamlText);
  const secret = getEncryptSecret(contextOrEnv);
  const cipherText = encryptText(yamlText, secret);
  const store = getBlobStore(contextOrEnv);
  await store.set(CONFIG_KEY, cipherText);
  return parsed;
}

export async function loadDailyState(contextOrEnv) {
  const store = getBlobStore(contextOrEnv);
  const state = await store.get(DAILY_STATE_KEY, { type: "json", consistency: "strong" });
  return state || null;
}

export async function saveDailyState(contextOrEnv, state) {
  const store = getBlobStore(contextOrEnv);
  await store.setJSON(DAILY_STATE_KEY, state);
}

export async function clearDailyState(contextOrEnv) {
  const store = getBlobStore(contextOrEnv);
  await store.delete(DAILY_STATE_KEY);
}

async function loadJsonList(contextOrEnv, key) {
  const store = getBlobStore(contextOrEnv);
  const list = await store.get(key, { type: "json", consistency: "strong" });
  return Array.isArray(list) ? list : [];
}

async function appendJsonListItem(contextOrEnv, key, entry, maxItems) {
  const store = getBlobStore(contextOrEnv);
  const existing = await loadJsonList(contextOrEnv, key);
  const next = [entry, ...existing].slice(0, maxItems);
  await store.setJSON(key, next);
  return next;
}

export async function loadHistory(contextOrEnv) {
  return loadJsonList(contextOrEnv, HISTORY_KEY);
}

export async function appendHistory(contextOrEnv, entry, maxItems = 50) {
  return appendJsonListItem(contextOrEnv, HISTORY_KEY, entry, maxItems);
}

export async function clearHistory(contextOrEnv) {
  const store = getBlobStore(contextOrEnv);
  await store.delete(HISTORY_KEY);
}

export async function loadCronDebugLogs(contextOrEnv) {
  return loadJsonList(contextOrEnv, CRON_DEBUG_KEY);
}

export async function appendCronDebugLog(contextOrEnv, entry, maxItems = 20) {
  return appendJsonListItem(contextOrEnv, CRON_DEBUG_KEY, entry, maxItems);
}

export async function clearCronDebugLogs(contextOrEnv) {
  const store = getBlobStore(contextOrEnv);
  await store.delete(CRON_DEBUG_KEY);
}

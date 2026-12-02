#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_CRON_PRIMARY = "0 7 * * *";
const DEFAULT_CRON_RETRY = "30 7 * * *";
const DEFAULT_CRON_TIMEZONE = "Asia/Shanghai";
const DISABLE_RETRY_VALUES = new Set(["off", "none", "false", "disabled", "0"]);

function normalizeCron(raw, fallback) {
  const cleaned = String(raw || "").trim().replace(/\s+/g, " ");
  if (!cleaned) return fallback;
  return cleaned.split(" ").length === 5 ? cleaned : fallback;
}

function resolveRetryCron(raw) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return DEFAULT_CRON_RETRY;
  if (DISABLE_RETRY_VALUES.has(trimmed.toLowerCase())) return null;
  return normalizeCron(trimmed, DEFAULT_CRON_RETRY);
}

function parseOutPath(argv, defaultPath) {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--out" && argv[i + 1]) {
      return path.resolve(argv[i + 1]);
    }
    if (arg.startsWith("--out=")) {
      const value = arg.slice("--out=".length);
      if (value) return path.resolve(value);
    }
  }
  return defaultPath;
}

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(scriptDir, "..");
const sourceConfigPath = path.join(rootDir, "edgeone.json");
const outputPath = parseOutPath(process.argv.slice(2), sourceConfigPath);

const rawConfig = fs.readFileSync(sourceConfigPath, "utf8");
const config = JSON.parse(rawConfig);

const primaryCron = normalizeCron(process.env.CRON_PRIMARY, DEFAULT_CRON_PRIMARY);
const retryCron = resolveRetryCron(process.env.CRON_RETRY);
const cronSecret = String(process.env.CRON_SECRET || "").trim();

function buildPayload(mode) {
  return cronSecret ? { mode, secret: cronSecret } : { mode };
}

const schedules = [
  {
    name: "skland-daily-primary",
    cron: primaryCron,
    path: "/api/cron/sign-in",
    method: "POST",
    payload: buildPayload("primary"),
    timezone: DEFAULT_CRON_TIMEZONE,
  },
];

if (retryCron) {
  schedules.push({
    name: "skland-daily-retry",
    cron: retryCron,
    path: "/api/cron/sign-in",
    method: "POST",
    payload: buildPayload("retry"),
    timezone: DEFAULT_CRON_TIMEZONE,
  });
}

config.schedules = schedules;

fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");

const secretStatus = cronSecret ? `enabled(len=${cronSecret.length})` : "disabled";
console.log(
  `[build-config] schedules updated: primary="${primaryCron}", retry="${retryCron || "disabled"}", cronSecret=${secretStatus}`,
);

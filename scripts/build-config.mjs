#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_CRON_PRIMARY = "0 7 * * *";
const DEFAULT_CRON_RETRY = "30 7 * * *";
const DEFAULT_CRON_TIMEZONE = "Asia/Shanghai";
const DISABLE_RETRY_VALUES = new Set(["off", "none", "false", "disabled", "0"]);

function normalizeCron(raw, fallback) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return fallback;

  // 1. Recommended EdgeOne-console-safe HH:MM (or H:MM, tolerating full-width ：) daily time -> "M H * * *"
  const timeMatch = trimmed.match(/^(\d{1,2})[:：](\d{2})$/);
  if (timeMatch) {
    const hour = Number(timeMatch[1]);
    const minute = Number(timeMatch[2]);
    if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
      return `${minute} ${hour} * * *`;
    }
    return fallback;
  }

  // 2. Space-free 5-field Cron joined by underscores (e.g. "0_7_*_*_1-5")
  if (!/\s/.test(trimmed) && trimmed.includes("_")) {
    const underscoreParts = trimmed.split(/_+/).filter(Boolean);
    if (underscoreParts.length === 5) {
      return underscoreParts.join(" ");
    }
  }

  // 3. Backwards-compatible standard space-separated 5-field Cron
  const cleaned = trimmed.replace(/\s+/g, " ");
  const parts = cleaned.split(" ");
  if (parts.length === 5) return cleaned;
  return fallback;
}

function resolveOptionalCron(raw, fallback = null) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return fallback;
  if (DISABLE_RETRY_VALUES.has(trimmed.toLowerCase())) return null;
  return normalizeCron(trimmed, fallback);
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
const retryCron = resolveOptionalCron(process.env.CRON_RETRY, DEFAULT_CRON_RETRY);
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

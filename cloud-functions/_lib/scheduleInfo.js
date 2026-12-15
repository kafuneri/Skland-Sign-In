/**
 * Shared runtime schedule metadata resolver matching scripts/build-config.mjs fallback rules.
 * Never exposes CRON_SECRET plaintext — only indicates whether protection is enabled.
 */

import { getEnvValue } from "./auth.js";

export const DEFAULT_CRON_PRIMARY = "0 7 * * *";
export const DEFAULT_CRON_RETRY = "30 7 * * *";
export const DEFAULT_CRON_TIMEZONE = "Asia/Shanghai";

const DISABLE_RETRY_VALUES = new Set(["off", "none", "false", "disabled", "0"]);

export function normalizeCron(raw, fallback) {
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

export function resolveOptionalCron(raw, fallback = null) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return fallback;
  if (DISABLE_RETRY_VALUES.has(trimmed.toLowerCase())) return null;
  return normalizeCron(trimmed, fallback);
}

function resolveRetryCron(raw) {
  return resolveOptionalCron(raw, DEFAULT_CRON_RETRY);
}

export function formatCronShort(cronExpr) {
  const cleaned = String(cronExpr || "").trim().replace(/\s+/g, " ");
  const parts = cleaned.split(" ");
  if (parts.length !== 5) return cleaned;

  const [minStr, hourStr, day, month, weekday] = parts;
  if (
    day === "*" &&
    month === "*" &&
    weekday === "*" &&
    /^\d{1,2}$/.test(minStr) &&
    /^\d{1,2}$/.test(hourStr)
  ) {
    const minute = Number(minStr);
    const hour = Number(hourStr);
    if (minute >= 0 && minute <= 59 && hour >= 0 && hour <= 23) {
      return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
    }
  }
  return cleaned;
}

export function getEffectiveScheduleInfo(contextOrEnv) {
  const primaryCron = normalizeCron(getEnvValue(contextOrEnv, "CRON_PRIMARY"), DEFAULT_CRON_PRIMARY);
  const retryCron = resolveRetryCron(getEnvValue(contextOrEnv, "CRON_RETRY"));
  const cronSecret = String(getEnvValue(contextOrEnv, "CRON_SECRET") || "").trim();

  const primaryLabel = formatCronShort(primaryCron);
  const retryLabel = retryCron ? formatCronShort(retryCron) : null;

  return {
    timezone: DEFAULT_CRON_TIMEZONE,
    primary: { cron: primaryCron, label: primaryLabel },
    retry: retryCron ? { cron: retryCron, label: retryLabel } : null,
    display: retryLabel ? `${primaryLabel} / ${retryLabel}` : primaryLabel,
    cronSecretEnabled: Boolean(cronSecret),
  };
}

/**
 * Shared runtime schedule metadata resolver matching edgeone.config.ts fallback rules.
 * Never exposes CRON_SECRET plaintext — only indicates whether protection is enabled.
 */

import { getEnvValue } from "./auth.js";

export const DEFAULT_CRON_PRIMARY = "0 7 * * *";
export const DEFAULT_CRON_RETRY = "30 7 * * *";
export const DEFAULT_CRON_TIMEZONE = "Asia/Shanghai";

const DISABLE_RETRY_VALUES = new Set(["off", "none", "false", "disabled", "0"]);

function normalizeCron(raw, fallback) {
  const cleaned = String(raw || "").trim().replace(/\s+/g, " ");
  if (!cleaned) return fallback;
  const parts = cleaned.split(" ");
  if (parts.length !== 5) return fallback;
  return cleaned;
}

function resolveRetryCron(raw) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return DEFAULT_CRON_RETRY;
  if (DISABLE_RETRY_VALUES.has(trimmed.toLowerCase())) return null;
  return normalizeCron(trimmed, DEFAULT_CRON_RETRY);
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

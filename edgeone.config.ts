const DEFAULT_CRON_PRIMARY = "0 7 * * *";
const DEFAULT_CRON_RETRY = "30 7 * * *";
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

const primaryCron = normalizeCron(process.env.CRON_PRIMARY, DEFAULT_CRON_PRIMARY);
const retryCron = resolveRetryCron(process.env.CRON_RETRY);
const cronSecret = String(process.env.CRON_SECRET || "").trim();

const schedules = [
  {
    name: "skland-daily-primary",
    cron: primaryCron,
    path: "/api/cron/sign-in",
    method: "POST",
    payload: cronSecret ? { mode: "primary", secret: cronSecret } : { mode: "primary" },
    timezone: "Asia/Shanghai",
  },
];

if (retryCron) {
  schedules.push({
    name: "skland-daily-retry",
    cron: retryCron,
    path: "/api/cron/sign-in",
    method: "POST",
    payload: cronSecret ? { mode: "retry", secret: cronSecret } : { mode: "retry" },
    timezone: "Asia/Shanghai",
  });
}

export default {
  nodeVersion: "22.11.0",
  installCommand: "npm install",
  buildCommand: "",
  outputDirectory: "public",
  headers: [
    {
      source: "/api/*",
      headers: [
        {
          key: "Cache-Control",
          value: "no-store",
        },
      ],
    },
  ],
  cloudFunctions: {
    maxDuration: 120,
  },
  schedules,
};

/**
 * Redacted request debug capture helper for /api/cron/sign-in.
 * Invoked only when runtime config log_level === "debug".
 */

const SENSITIVE_HEADER_RE = /cookie|auth|secret|token|key|pass/i;
const SAFE_HEADER_RE =
  /^(host|user-agent|content-type|content-length|accept|via|x-forwarded-.*|x-real-ip|x-eo-.*|eo-.*|x-nws-.*|cdn-.*|x-tc-.*|x-edgeone-.*|x-makers-.*|x-schedule-.*|x-request-id|traceparent|referer|origin)$/i;

function summarizeHeaders(headers) {
  const headerNames = [];
  const safeHeaders = {};
  let cookieNames = [];

  if (!headers || typeof headers.entries !== "function") {
    return { headerNames, safeHeaders, cookieNames };
  }

  for (const [rawKey, rawVal] of headers.entries()) {
    const key = String(rawKey).toLowerCase();
    const val = String(rawVal || "");
    headerNames.push(key);

    if (SENSITIVE_HEADER_RE.test(key)) {
      safeHeaders[key] = `<REDACTED len=${val.length}>`;
      if (key === "cookie") {
        cookieNames = val
          .split(";")
          .map((part) => part.split("=")[0].trim())
          .filter(Boolean);
      }
    } else if (SAFE_HEADER_RE.test(key)) {
      safeHeaders[key] = val.slice(0, 200);
    }
  }

  headerNames.sort();
  return { headerNames, safeHeaders, cookieNames };
}

/** Build a redacted debug entry capturing cron request origin, headers, and execution outcome. */
export function buildCronDebugEntry({
  context,
  rawBody = "",
  payload = null,
  mode = null,
  access = null,
  outcome = null,
} = {}) {
  const url = new URL(context.request.url);
  const { headerNames, safeHeaders, cookieNames } = summarizeHeaders(context.request.headers);
  const bodyText = typeof rawBody === "string" ? rawBody : "";
  const bodyKeys =
    payload && typeof payload === "object" && !Array.isArray(payload)
      ? Object.keys(payload)
      : [];

  return {
    at: new Date().toISOString(),
    method: String(context.request.method || "GET").toUpperCase(),
    origin: url.origin,
    pathname: url.pathname,
    queryKeys: [...url.searchParams.keys()],
    clientIp: context.clientIp || null,
    geo: context.geo || null,
    server: context.server || null,
    uuid: context.uuid || null,
    headerNames,
    safeHeaders,
    cookieNames,
    bodyLength: Buffer.byteLength(bodyText, "utf8"),
    bodyKeys,
    mode,
    auth: access
      ? {
          ok: Boolean(access.ok),
          via: access.via || null,
          status: access.status || (access.ok ? 200 : 403),
          error: access.error || null,
        }
      : null,
    outcome: outcome || null,
  };
}

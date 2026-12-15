import {
  buildClearSessionCookie,
  buildSessionCookie,
  constantTimeEqual,
  getAdminPassword,
  jsonResponse,
  verifySessionCookie,
} from "../_lib/auth.js";
import { getEffectiveScheduleInfo } from "../_lib/scheduleInfo.js";

export async function onRequestGet(context) {
  const adminPassword = getAdminPassword(context);
  const configured = Boolean(adminPassword);
  const authenticated = configured && verifySessionCookie(context.request, adminPassword);
  return jsonResponse({
    configured,
    authenticated,
    region: context?.server?.region || "local",
    schedule: getEffectiveScheduleInfo(context),
  });
}

export async function onRequestPost(context) {
  const adminPassword = getAdminPassword(context);
  if (!adminPassword) {
    return jsonResponse(
      {
        error: "未配置 ADMIN_PASSWORD 环境变量，请在 EdgeOne 控制台设置并重新部署。",
        code: "ADMIN_NOT_CONFIGURED",
      },
      503
    );
  }

  let body;
  try {
    body = await context.request.json();
  } catch {
    return jsonResponse({ error: "请求体必须是有效的 JSON" }, 400);
  }

  const password = String(body?.password || "");
  if (!password || !constantTimeEqual(password, adminPassword)) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    return jsonResponse({ error: "管理员密码错误" }, 401);
  }

  return jsonResponse(
    {
      ok: true,
      authenticated: true,
      region: context?.server?.region || "local",
      schedule: getEffectiveScheduleInfo(context),
    },
    200,
    { "Set-Cookie": buildSessionCookie(context.request, adminPassword) }
  );
}

export async function onRequestDelete(context) {
  return jsonResponse(
    { ok: true, authenticated: false },
    200,
    { "Set-Cookie": buildClearSessionCookie(context.request) }
  );
}

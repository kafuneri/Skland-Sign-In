import { jsonResponse, requireAdmin } from "../_lib/auth.js";
import { loadEncryptedConfig } from "../_lib/blobStore.js";
import { NotifierManager } from "../_lib/notifier.js";
import { executeSignIn } from "../_lib/runner.js";

export async function onRequestPost(context) {
  const auth = requireAdmin(context);
  if (!auth.ok) return auth.response;

  let body = {};
  try {
    const raw = await context.request.text();
    if (raw.trim()) body = JSON.parse(raw);
  } catch {
    return jsonResponse({ error: "请求体必须是有效的 JSON" }, 400);
  }

  const action = body?.action || "sign-in";

  if (action === "test-notify") {
    try {
      const { config } = await loadEncryptedConfig(context);
      const notifier = new NotifierManager(config);
      const region = context?.server?.region || "local";
      const customMsg =
        body?.message ||
        `📅 森空岛签到姬 · 测试通知\n✅ EdgeOne Node Functions 通知通道测试成功\n📍 执行地域: ${region}\n🕒 时间: ${new Date().toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}`;

      if (!notifier.notifiers.length && !notifier.pendingChannels.length) {
        return jsonResponse(
          {
            ok: false,
            error: "尚未配置任何通知渠道，请先填写至少一个通知渠道参数并保存配置。",
          },
          400
        );
      }

      const results = await notifier.sendAll(customMsg);
      return jsonResponse({
        ok: results.some((r) => r.ok),
        region,
        results,
      });
    } catch (err) {
      return jsonResponse({ error: `发送测试通知失败: ${err.message}` }, 500);
    }
  }

  try {
    const nicknames = Array.isArray(body?.nicknames) ? body.nicknames : null;
    const dryNotify = body?.notify === false;
    const result = await executeSignIn({
      context,
      mode: "manual",
      targetNicknames: nicknames,
      skipSleep: true,
      dryNotify,
    });
    return jsonResponse(result, result.ok ? 200 : 400);
  } catch (err) {
    return jsonResponse({ error: `执行签到异常: ${err.message}` }, 500);
  }
}

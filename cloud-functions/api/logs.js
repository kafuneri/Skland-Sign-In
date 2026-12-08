import { jsonResponse, requireAdmin } from "../_lib/auth.js";
import {
  clearDailyState,
  clearHistory,
  loadDailyState,
  loadHistory,
} from "../_lib/blobStore.js";
import { getShanghaiDateStr } from "../_lib/runner.js";
import { getEffectiveScheduleInfo } from "../_lib/scheduleInfo.js";

export async function onRequestGet(context) {
  const auth = requireAdmin(context);
  if (!auth.ok) return auth.response;

  try {
    const today = getShanghaiDateStr();
    const [rawDaily, history] = await Promise.all([
      loadDailyState(context),
      loadHistory(context),
    ]);
    const daily = rawDaily && rawDaily.date === today ? rawDaily : null;
    return jsonResponse({
      ok: true,
      today,
      region: context?.server?.region || "local",
      schedule: getEffectiveScheduleInfo(context),
      daily,
      history,
    });
  } catch (err) {
    return jsonResponse({ error: `读取日志失败: ${err.message}` }, 500);
  }
}

export async function onRequestDelete(context) {
  const auth = requireAdmin(context);
  if (!auth.ok) return auth.response;

  const url = new URL(context.request.url);
  const scope = url.searchParams.get("scope") || "state";

  try {
    if (scope === "history") {
      await clearHistory(context);
    } else if (scope === "all") {
      await Promise.all([clearDailyState(context), clearHistory(context)]);
    } else {
      await clearDailyState(context);
    }
    return jsonResponse({ ok: true, scope });
  } catch (err) {
    return jsonResponse({ error: `清理失败: ${err.message}` }, 500);
  }
}

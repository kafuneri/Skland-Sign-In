const state = {
  region: "unknown",
  schedule: null,
  configExists: false,
  configObj: null,
  yamlText: "",
  activeSubtab: "form",
  daily: null,
  history: [],
  cronDebugLogs: [],
  accountIds: [],
};

const NOTIFIER_SPECS = [
  {
    key: "qmsg",
    label: "Qmsg 酱",
    note: "使用 Qmsg 3.0 时接口地址需包含 /v3 路径。",
    fields: [
      { name: "key", label: "Qmsg Key", type: "password" },
      { name: "base_url", label: "接口地址", placeholder: "https://qmsg.zendee.cn/v3" },
    ],
  },
  {
    key: "onebot",
    label: "OneBot V11",
    note: "兼容 NapCat、go-cqhttp、SnowLuma 等实现，多个 QQ 号用英文逗号分隔。",
    fields: [
      { name: "url", label: "HTTP 接口地址", placeholder: "http://127.0.0.1:3000" },
      { name: "access_token", label: "Access Token", type: "password", placeholder: "可选" },
      { name: "private_ids", label: "私聊 QQ 号", isArray: true, placeholder: "多个用逗号分隔" },
      { name: "group_ids", label: "群聊 QQ 号", isArray: true, placeholder: "多个用逗号分隔" },
    ],
  },
  {
    key: "email",
    label: "电子邮件 (SMTP)",
    note: "建议使用 465 端口（启用 SSL）或 587 端口（关闭 SSL，使用 STARTTLS）。",
    fields: [
      { name: "smtp_host", label: "SMTP 服务器", placeholder: "如 smtp.qq.com" },
      { name: "smtp_port", label: "端口", type: "number", placeholder: "465", defaultValue: 465 },
      { name: "use_ssl", label: "启用 SSL", isBoolean: true },
      { name: "username", label: "邮箱账号" },
      { name: "password", label: "密码 / 授权码", type: "password" },
      { name: "sender", label: "发件人地址", placeholder: "可选，默认同邮箱账号" },
      { name: "receiver", label: "收件人地址" },
    ],
  },
  {
    key: "wecom",
    label: "企业微信群机器人",
    fields: [{ name: "webhook_url", label: "Webhook URL", type: "password" }],
  },
  {
    key: "wechat_mp",
    label: "微信服务号",
    note: "通过模板消息推送；EdgeOne 免费版无固定出口 IP，使用前需确认公众号接口 IP 白名单设置。",
    fields: [
      { name: "app_id", label: "AppID" },
      { name: "app_secret", label: "AppSecret", type: "password" },
      { name: "template_id", label: "模板消息 ID" },
      { name: "open_id", label: "接收人 OpenID" },
    ],
  },
  {
    key: "serverchan",
    label: "Server 酱 Turbo",
    fields: [{ name: "send_key", label: "SendKey", type: "password" }],
  },
  {
    key: "serverchan3",
    label: "Server 酱³",
    fields: [
      { name: "send_key", label: "SendKey", type: "password", placeholder: "多个可用逗号分隔" },
    ],
  },
  {
    key: "bark",
    label: "Bark",
    note: "支持官方服务与自建 Bark Server，多个设备 Key 可用英文逗号分隔。",
    fields: [
      { name: "key", label: "设备 Key", type: "password", placeholder: "多设备用逗号分隔" },
      { name: "base_url", label: "服务地址", placeholder: "https://api.day.app" },
      { name: "group", label: "通知分组", placeholder: "Skland" },
      { name: "sound", label: "铃声", placeholder: "可选" },
      { name: "icon", label: "图标 URL", placeholder: "可选" },
      { name: "url", label: "跳转 URL", placeholder: "可选" },
      { name: "level", label: "通知级别", placeholder: "active / timeSensitive / passive / critical" },
    ],
  },
  {
    key: "telegram",
    label: "Telegram Bot",
    fields: [
      { name: "bot_token", label: "Bot Token", type: "password" },
      { name: "chat_id", label: "Chat ID", type: "text" },
      { name: "base_url", label: "API 反代地址", placeholder: "https://api.telegram.org" },
    ],
  },
  {
    key: "dingtalk",
    label: "钉钉群机器人",
    fields: [
      { name: "webhook_url", label: "Webhook URL", type: "password" },
      { name: "secret", label: "加签密钥", type: "password", placeholder: "SEC 开头，可选" },
    ],
  },
  {
    key: "custom_webhook",
    label: "自定义 Webhook",
    note: "Body 模板支持 JSON 对象或纯文本，可使用 {{message}} 占位符插入签到结果。",
    fields: [
      { name: "url", label: "Webhook URL" },
      { name: "method", label: "HTTP 方法", placeholder: "POST / GET / PUT / PATCH" },
      { name: "headers", label: "Headers", isJson: true, placeholder: "JSON 对象，可选" },
      { name: "body_template", label: "Body 模板", isJsonOrText: true, placeholder: "含 {{message}}" },
    ],
  },
];

const NUMERIC_FIELD_LIMITS = [
  { id: "cfgSleepRange", key: "RANDOM_SLEEP_SECS_RANGE", label: "随机延时上限", min: 0, max: 60, fallback: 20, unit: "秒" },
  { id: "cfgDidCount", key: "DID_RETRY_COUNT", label: "设备指纹重试次数", min: 1, max: 3, fallback: 3, unit: "次" },
  { id: "cfgDidInterval", key: "DID_RETRY_INTERVAL_SECS", label: "指纹重试间隔", min: 5, max: 15, fallback: 10, unit: "秒" },
];

const $ = (id) => document.getElementById(id);

let toastTimer = null;
function showToast(msg, isError = false, durationMs = 3200) {
  const el = $("toast");
  el.textContent = msg;
  el.style.background = isError ? "var(--danger)" : "var(--text)";
  el.style.color = isError ? "#fff" : "var(--surface)";
  el.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), durationMs);
}

function clampNumericField(spec, { notify = true } = {}) {
  const input = $(spec.id);
  if (!input) return { value: spec.fallback, corrected: false, message: "" };
  const raw = input.value.trim();
  if (!raw) {
    input.value = String(spec.fallback);
    return { value: spec.fallback, corrected: false, message: "" };
  }

  const num = Number(raw);
  let clamped;
  let corrected = false;
  if (!Number.isFinite(num)) {
    clamped = spec.fallback;
    corrected = true;
  } else {
    const intVal = Math.trunc(num);
    clamped = Math.max(spec.min, Math.min(spec.max, intVal));
    corrected = clamped !== num;
  }

  input.value = String(clamped);
  const message = corrected
    ? `${spec.label}范围为 ${spec.min}–${spec.max} ${spec.unit}，已自动修正为 ${clamped}`
    : "";
  if (corrected && notify) {
    showToast(message, false, 4000);
  }
  return { value: clamped, corrected, message };
}

async function apiFetch(url, options = {}) {
  const resp = await fetch(url, {
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  const data = await resp.json().catch(() => ({}));
  if (resp.status === 401 && url !== "/api/auth") {
    showAuthView("login");
  }
  if (!resp.ok) {
    throw new Error(data.error || `请求失败 (HTTP ${resp.status})`);
  }
  return data;
}

function updateRegionUI(region) {
  state.region = region || "unknown";
  const badge = $("regionBadge");
  badge.textContent = `节点: ${state.region}`;
  badge.className =
    state.region === "ap-guangzhou"
      ? "badge badge-ok"
      : state.region === "local"
      ? "badge badge-warn"
      : "badge badge-neutral";
  if ($("statRegion")) {
    $("statRegion").textContent = state.region;
  }
  const regionHint = $("statRegionHint");
  if (regionHint) {
    if (state.region === "ap-guangzhou") {
      regionHint.textContent = "中国大陆广州节点（国内直连）";
    } else if (state.region === "ap-singapore") {
      regionHint.textContent = "海外新加坡节点（跨境访问森空岛）";
    } else if (state.region === "local") {
      regionHint.textContent = "本地开发运行环境";
    } else {
      regionHint.textContent = region ? `当前执行节点: ${region}` : "正在检测执行节点";
    }
  }
}

function updateScheduleUI(schedule) {
  if (!schedule) return;
  state.schedule = schedule;

  const valEl = $("statSchedule");
  const hintEl = $("statScheduleHint");
  if (valEl) {
    valEl.textContent = schedule.display || "-";
    valEl.title = `主任务: ${schedule.primary?.cron || "-"}${
      schedule.retry ? ` | 补签: ${schedule.retry.cron}` : " | 已关闭补签"
    }`;
  }
  if (hintEl) {
    const modeDesc = schedule.retry ? "主任务与自动补签" : "仅主任务";
    hintEl.textContent = `${schedule.timezone || "Asia/Shanghai"} · ${modeDesc}`;
  }
  const winInput = $("cfgCronWindow");
  if (winInput) {
    winInput.placeholder = schedule.cronSecretEnabled
      ? "已启用 CRON_SECRET，此项不生效"
      : "06:45-08:30";
  }
}

function showAuthView(mode) {
  $("setupView").classList.toggle("hidden", mode !== "setup");
  $("loginView").classList.toggle("hidden", mode !== "login");
  $("mainView").classList.toggle("hidden", mode !== "main");
  $("logoutBtn").classList.toggle("hidden", mode !== "main");
}

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "className") node.className = v;
    else if (k === "textContent") node.textContent = v;
    else if (k.startsWith("on") && typeof v === "function") {
      node.addEventListener(k.slice(2).toLowerCase(), v);
    } else if (v !== undefined && v !== null) {
      node.setAttribute(k, String(v));
    }
  }
  for (const child of Array.isArray(children) ? children : [children]) {
    if (child !== null && child !== undefined) {
      node.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
    }
  }
  return node;
}

function renderOverview() {
  const users = state.configObj?.users || [];
  const today = state.today || "-";
  const daily = state.daily && state.daily.date === today ? state.daily : null;
  $("statDate").textContent = `日期: ${today}`;

  let okCount = 0;
  const list = $("accountStatusList");
  list.replaceChildren();

  if (!users.length) {
    $("statProgress").textContent = "未配置账号";
    list.appendChild(
      el("p", { className: "muted", textContent: "尚未配置森空岛账号，请前往「配置管理」添加。" })
    );
    return;
  }

  users.forEach((user, idx) => {
    const nickname = user.nickname || `账号${idx + 1}`;
    const gameLabel =
      Number(user.game_type) === 1
        ? "仅明日方舟"
        : Number(user.game_type) === 2
        ? "仅终末地"
        : "明日方舟 + 终末地";

    // Match account state by accountId first, fallback to nickname
    const accountId = state.accountIds?.[idx];
    const entry = daily?.accounts
      ? (accountId && daily.accounts[accountId]) ||
        Object.values(daily.accounts).find((a) => a.nickname === nickname)
      : null;

    if (entry?.success) okCount += 1;

    const statusBadge = entry
      ? el("span", {
          className: entry.success ? "badge badge-ok" : "badge badge-err",
          textContent: entry.success ? "今日已签" : `失败: ${entry.error || "查看日志"}`,
        })
      : el("span", { className: "badge badge-neutral", textContent: "待执行" });

    const signOneBtn = el("button", {
      className: "btn btn-secondary btn-sm",
      type: "button",
      textContent: "立即签到",
      onClick: () => runSignIn([nickname], signOneBtn),
    });

    const row = el("div", { className: "account-status-row" }, [
      el("div", {}, [
        el("strong", { textContent: nickname }),
        el("span", { className: "muted", textContent: ` · ${gameLabel}` }),
      ]),
      el("div", { className: "btn-group" }, [statusBadge, signOneBtn]),
    ]);
    list.appendChild(row);
  });

  $("statProgress").textContent = `${okCount} / ${users.length} 完成`;
}

function renderUsersEditor(users = []) {
  const container = $("usersEditor");
  container.replaceChildren();

  if (!users.length) {
    container.appendChild(
      el("p", { className: "muted", textContent: "暂无账号，点击右上角「+ 添加账号」。" })
    );
    return;
  }

  users.forEach((u, idx) => {
    const nickInput = el("input", {
      type: "text",
      value: u.nickname || "",
      placeholder: "账号备注名",
    });
    nickInput.addEventListener("input", () => {
      state.configObj.users[idx].nickname = nickInput.value;
    });

    const tokenInput = el("input", {
      type: "password",
      value: u.token || "",
      placeholder: "粘贴森空岛 content Token",
    });
    tokenInput.addEventListener("input", () => {
      state.configObj.users[idx].token = tokenInput.value;
    });

    const toggleBtn = el("button", {
      className: "btn btn-ghost btn-sm",
      type: "button",
      textContent: "显示",
      onClick: () => {
        const show = tokenInput.type === "password";
        tokenInput.type = show ? "text" : "password";
        toggleBtn.textContent = show ? "隐藏" : "显示";
      },
    });

    const gameSelect = el("select", {}, [
      el("option", { value: "0", textContent: "全部游戏 (0)" }),
      el("option", { value: "1", textContent: "仅明日方舟 (1)" }),
      el("option", { value: "2", textContent: "仅终末地 (2)" }),
    ]);
    gameSelect.value = String(u.game_type ?? 0);
    gameSelect.addEventListener("change", () => {
      state.configObj.users[idx].game_type = Number(gameSelect.value);
    });

    const delBtn = el("button", {
      className: "btn btn-danger-ghost btn-sm",
      type: "button",
      textContent: "删除",
      onClick: () => {
        state.configObj.users.splice(idx, 1);
        renderUsersEditor(state.configObj.users);
      },
    });

    const row = el("div", { className: "user-row" }, [
      el("label", { className: "field" }, [el("span", { textContent: "昵称" }), nickInput]),
      el("label", { className: "field" }, [
        el("span", { textContent: "Token" }),
        el("div", { className: "token-wrap" }, [tokenInput, toggleBtn]),
      ]),
      el("label", { className: "field" }, [el("span", { textContent: "签到游戏" }), gameSelect]),
      delBtn,
    ]);
    container.appendChild(row);
  });
}

function isChannelConfigured(spec, cfg, fullConfig = {}) {
  if (!cfg) return false;
  if (spec.key === "qmsg") return Boolean(cfg.key || fullConfig.qmsg_key);
  if (spec.key === "email") return Boolean(cfg.smtp_host);
  if (spec.key === "wechat_mp") return Boolean(cfg.app_id);
  if (spec.key === "bark") return Boolean(cfg.key || cfg.device_key || cfg.device_keys?.length);
  if (spec.key === "serverchan") return Boolean(cfg.send_key);
  if (spec.key === "serverchan3") return Boolean(cfg.send_key || cfg.send_keys?.length);
  if (spec.key === "wecom") return Boolean(cfg.webhook_url);
  if (spec.key === "dingtalk") return Boolean(cfg.webhook_url);
  if (spec.key === "telegram") return Boolean(cfg.bot_token && cfg.chat_id);
  if (spec.key === "onebot") return Boolean(cfg.url);
  if (spec.key === "custom_webhook") return Boolean(cfg.url);
  return false;
}

function renderNotifiersEditor(notifyCfg = {}, fullConfig = {}) {
  const container = $("notifiersEditor");
  container.replaceChildren();

  for (const spec of NOTIFIER_SPECS) {
    const cfg = notifyCfg[spec.key] || {};
    const enabled = isChannelConfigured(spec, cfg, fullConfig);

    const statusBadge = el("span", {
      className: enabled ? "badge badge-ok" : "badge badge-neutral",
      textContent: enabled ? "已启用" : "未配置",
    });

    const bodyGrid = el("div", { className: "form-grid" });

    for (const f of spec.fields) {
      let currentVal = cfg[f.name];
      if (spec.key === "qmsg" && f.name === "key" && !currentVal && fullConfig.qmsg_key) {
        currentVal = fullConfig.qmsg_key;
      }
      if (f.name === "key" && !currentVal && cfg.device_keys) {
        currentVal = Array.isArray(cfg.device_keys) ? cfg.device_keys.join(",") : cfg.device_keys;
      }
      if (f.name === "send_key" && !currentVal && cfg.send_keys) {
        currentVal = Array.isArray(cfg.send_keys) ? cfg.send_keys.join(",") : cfg.send_keys;
      }

      let control;
      if (f.isBoolean) {
        control = el("select", {}, [
          el("option", { value: "true", textContent: "true (SSL)" }),
          el("option", { value: "false", textContent: "false (STARTTLS / 明文)" }),
        ]);
        const boolStr =
          currentVal === false || String(currentVal).toLowerCase() === "false" ? "false" : "true";
        control.value = boolStr;
        control.dataset.channel = spec.key;
        control.dataset.field = f.name;
        control.dataset.kind = "boolean";
      } else if (f.isJson || f.isJsonOrText) {
        const textVal =
          currentVal === undefined || currentVal === null
            ? ""
            : typeof currentVal === "string"
            ? currentVal
            : JSON.stringify(currentVal, null, 2);
        control = el("textarea", { rows: "3", placeholder: f.placeholder || "JSON 格式" });
        control.value = textVal;
        control.dataset.channel = spec.key;
        control.dataset.field = f.name;
        control.dataset.kind = f.isJson ? "json" : "jsonOrText";
      } else {
        const strVal = Array.isArray(currentVal)
          ? currentVal.join(",")
          : currentVal === undefined || currentVal === null
          ? ""
          : String(currentVal);
        control = el("input", {
          type: f.type || "text",
          value: strVal,
          placeholder: f.placeholder || "",
        });
        control.dataset.channel = spec.key;
        control.dataset.field = f.name;
        control.dataset.kind = f.isArray ? "array" : f.type === "number" ? "number" : "string";
        if (f.defaultValue !== undefined) {
          control.dataset.defaultValue = String(f.defaultValue);
        }
      }

      bodyGrid.appendChild(
        el("label", { className: "field" }, [el("span", { textContent: f.label }), control])
      );
    }

    const bodyChildren = [];
    if (spec.note) {
      bodyChildren.push(el("p", { className: "notifier-note", textContent: spec.note }));
    }
    bodyChildren.push(bodyGrid);

    const details = el("details", { className: "notifier-item", ...(enabled ? { open: "" } : {}) }, [
      el("summary", {}, [el("span", { textContent: spec.label }), statusBadge]),
      el("div", { className: "notifier-body" }, bodyChildren),
    ]);
    container.appendChild(details);
  }
}

function renderConfigForm() {
  const cfg = state.configObj || {};
  $("cfgSleepRange").value = cfg.RANDOM_SLEEP_SECS_RANGE ?? 20;
  $("cfgDidCount").value = cfg.DID_RETRY_COUNT ?? 3;
  $("cfgDidInterval").value = cfg.DID_RETRY_INTERVAL_SECS ?? 10;
  $("cfgLogLevel").value = String(cfg.log_level || "info").toLowerCase();
  $("cfgCronWindow").value = cfg.edgeone?.cron_window || "06:45-08:30";

  if (!Array.isArray(cfg.users)) cfg.users = [];
  renderUsersEditor(cfg.users);
  renderNotifiersEditor(cfg.notify || {}, cfg);
}

function collectFormToConfig() {
  const cfg = structuredClone(state.configObj || {});
  const adjustments = [];
  for (const spec of NUMERIC_FIELD_LIMITS) {
    const res = clampNumericField(spec, { notify: false });
    cfg[spec.key] = res.value;
    if (res.corrected && res.message) {
      adjustments.push(res.message);
    }
  }
  cfg.log_level = $("cfgLogLevel").value || "info";
  cfg.edgeone = { ...(cfg.edgeone || {}), cron_window: $("cfgCronWindow").value.trim() || "06:45-08:30" };

  if (!cfg.notify || typeof cfg.notify !== "object") cfg.notify = {};

  const inputs = $("notifiersEditor").querySelectorAll("[data-channel][data-field]");
  for (const input of inputs) {
    const ch = input.dataset.channel;
    const field = input.dataset.field;
    const kind = input.dataset.kind;
    if (!cfg.notify[ch] || typeof cfg.notify[ch] !== "object") cfg.notify[ch] = {};

    const raw = input.value.trim();
    if (kind === "boolean") {
      cfg.notify[ch][field] = raw !== "false";
    } else if (kind === "number") {
      const fallbackNum = Number.parseInt(input.dataset.defaultValue || "0", 10);
      const parsedNum = Number.parseInt(raw || String(fallbackNum), 10);
      cfg.notify[ch][field] = Number.isFinite(parsedNum) ? parsedNum : fallbackNum;
    } else if (kind === "array") {
      cfg.notify[ch][field] = raw
        ? raw.split(",").map((s) => s.trim()).filter(Boolean)
        : [];
    } else if (kind === "json") {
      if (!raw) {
        cfg.notify[ch][field] = {};
      } else {
        try {
          cfg.notify[ch][field] = JSON.parse(raw);
        } catch {
          throw new Error(`${ch}.${field} 不是有效的 JSON 格式`);
        }
      }
    } else if (kind === "jsonOrText") {
      if (!raw) {
        cfg.notify[ch][field] = "";
      } else if (raw.startsWith("{") || raw.startsWith("[")) {
        try {
          cfg.notify[ch][field] = JSON.parse(raw);
        } catch {
          throw new Error(`${ch}.${field} 不是有效的 JSON 格式`);
        }
      } else {
        cfg.notify[ch][field] = input.value;
      }
    } else {
      cfg.notify[ch][field] = raw;
      if (ch === "qmsg" && field === "key" && "qmsg_key" in cfg) {
        delete cfg.qmsg_key;
      }
      if (ch === "bark" && field === "key" && raw.includes(",")) {
        cfg.notify[ch].device_keys = raw.split(",").map((s) => s.trim()).filter(Boolean);
        delete cfg.notify[ch].key;
      } else if (ch === "bark" && field === "key") {
        delete cfg.notify[ch].device_keys;
        delete cfg.notify[ch].device_key;
      }
      if (ch === "serverchan3" && field === "send_key" && raw.includes(",")) {
        cfg.notify[ch].send_keys = raw.split(",").map((s) => s.trim()).filter(Boolean);
        delete cfg.notify[ch].send_key;
      } else if (ch === "serverchan3" && field === "send_key") {
        delete cfg.notify[ch].send_keys;
      }
    }
  }
  return { config: cfg, adjustments };
}

function renderHistory() {
  const container = $("historyList");
  container.replaceChildren();
  const list = state.history || [];

  if (!list.length) {
    container.appendChild(el("p", { className: "muted", textContent: "暂无历史执行记录。" }));
    return;
  }

  for (const item of list) {
    const modeMap = { primary: "定时主任务", retry: "自动补签", manual: "手动触发" };
    const modeLabel = modeMap[item.mode] || item.mode;
    const isManual = item.mode === "manual";
    const runOk =
      typeof item.runSuccess === "boolean"
        ? item.runSuccess
        : Array.isArray(item.accounts) && item.accounts.length > 0
        ? item.accounts.every((a) => a.success === true)
        : Boolean(item.completedAll);
    const ok = isManual ? runOk : Boolean(item.completedAll);
    const statusLabel = isManual
      ? ok
        ? "本次成功"
        : "本次失败"
      : ok
      ? "全部成功"
      : "部分未成功";
    const statusBadge = el("span", {
      className: ok ? "badge badge-ok" : isManual ? "badge badge-err" : "badge badge-warn",
      textContent: statusLabel,
    });

    const notifyChips = el("div", { className: "notify-chips" });
    for (const nr of item.notifyResults || []) {
      notifyChips.appendChild(
        el("span", {
          className: nr.ok ? "badge badge-ok" : nr.skipped ? "badge badge-neutral" : "badge badge-err",
          textContent: `${nr.name}: ${nr.detail}`,
        })
      );
    }

    const card = el("div", { className: "history-item" }, [
      el("div", { className: "history-meta" }, [
        el("div", { className: "btn-group" }, [
          el("strong", { textContent: new Date(item.timestamp).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" }) }),
          el("span", { className: "badge badge-neutral", textContent: modeLabel }),
          el("span", { className: "badge badge-neutral", textContent: `节点 ${item.region || "-"}` }),
          statusBadge,
        ]),
        el("span", {
          className: "muted",
          textContent: `耗时 ${(item.elapsedMs / 1000).toFixed(2)}s${item.sleptSecs ? ` (含延迟 ${item.sleptSecs}s)` : ""}`,
        }),
      ]),
      el("pre", { className: "code-output", textContent: item.message || "" }),
      notifyChips,
    ]);
    container.appendChild(card);
  }
}

function getDebugOutcomeBadge(item) {
  const outcome = item?.outcome || {};
  const status = outcome.status || item?.auth?.status || 200;
  if (item?.auth && !item.auth.ok) {
    return { cls: "badge-err", text: `鉴权拦截 (${status})` };
  }
  if (!outcome.ok || status >= 400) {
    return { cls: "badge-err", text: `请求异常 (${status})` };
  }
  if (outcome.skipped) {
    return { cls: "badge-warn", text: `幂等跳过 (${status})` };
  }
  return { cls: "badge-ok", text: `执行完成 (${status})` };
}

function renderCronDebugLogs() {
  const card = $("cronDebugCard");
  const container = $("cronDebugList");
  if (!card || !container) return;

  const list = state.cronDebugLogs || [];
  const isDebug = String(state.configObj?.log_level || "info").toLowerCase() === "debug";
  card.classList.toggle("hidden", !isDebug && list.length === 0);

  container.replaceChildren();
  if (!list.length) {
    container.appendChild(el("p", { className: "muted", textContent: "暂无定时请求调试记录。" }));
    return;
  }

  for (const item of list) {
    const badgeInfo = getDebugOutcomeBadge(item);
    const geoParts = [item.geo?.regionCode || item.geo?.countryName, item.geo?.cisp].filter(Boolean);
    const ipLabel = item.clientIp
      ? `${item.clientIp}${geoParts.length ? ` (${geoParts.join(" · ")})` : ""}`
      : "-";
    const hostLabel = item.safeHeaders?.["eo-pages-host"] || "-";
    const summaryText = `来源 IP: ${ipLabel} · 目标域名: ${hostLabel}`;

    const entryCard = el("div", { className: "history-item" }, [
      el("div", { className: "history-meta" }, [
        el("div", { className: "btn-group" }, [
          el("strong", {
            textContent: new Date(item.at).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" }),
          }),
          el("span", {
            className: "badge badge-neutral",
            textContent: `${item.method || "POST"} ${item.pathname || "/api/cron/sign-in"}`,
          }),
          el("span", {
            className: "badge badge-neutral",
            textContent: `节点 ${item.server?.region || "-"}`,
          }),
          el("span", {
            className: `badge ${badgeInfo.cls}`,
            textContent: badgeInfo.text,
          }),
        ]),
        el("span", { className: "muted", textContent: summaryText }),
      ]),
      el("details", { className: "debug-details" }, [
        el("summary", { textContent: "查看脱敏请求详情" }),
        el("pre", { className: "code-output", textContent: JSON.stringify(item, null, 2) }),
      ]),
    ]);
    container.appendChild(entryCard);
  }
}

async function loadAllData() {
  const [cfgRes, logsRes] = await Promise.all([
    apiFetch("/api/config"),
    apiFetch("/api/logs"),
  ]);
  updateRegionUI(cfgRes.region || logsRes.region);
  updateScheduleUI(cfgRes.schedule || logsRes.schedule);
  state.configExists = cfgRes.exists;
  state.configObj = cfgRes.config;
  state.yamlText = cfgRes.yaml;
  state.accountIds = cfgRes.accountIds || [];
  state.today = logsRes.today;
  state.daily = logsRes.daily;
  state.history = logsRes.history || [];
  state.cronDebugLogs = logsRes.cronDebugLogs || [];

  $("yamlTextarea").value = state.yamlText;
  renderOverview();
  renderConfigForm();
  renderHistory();
  renderCronDebugLogs();
}

async function runSignIn(nicknames = null, triggerBtn = null) {
  const btn = triggerBtn || $("runAllBtn");
  const prevText = btn.textContent;
  btn.disabled = true;
  btn.textContent = "执行中...";

  try {
    const res = await apiFetch("/api/sign-in", {
      method: "POST",
      body: JSON.stringify({ action: "sign-in", nicknames }),
    });
    $("lastResultCard").classList.remove("hidden");
    $("lastResultMeta").textContent = `节点 ${res.region} · 耗时 ${(res.elapsedMs / 1000).toFixed(2)}s`;
    $("lastResultMessage").textContent = res.message || JSON.stringify(res, null, 2);

    const chips = $("lastNotifyResults");
    chips.replaceChildren();
    for (const nr of res.notifyResults || []) {
      chips.appendChild(
        el("span", {
          className: nr.ok ? "badge badge-ok" : nr.skipped ? "badge badge-neutral" : "badge badge-err",
          textContent: `${nr.name}: ${nr.detail}`,
        })
      );
    }
    showToast("签到执行完成");
    await loadAllData();
  } catch (err) {
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = prevText;
  }
}

async function bootstrap() {
  try {
    const auth = await apiFetch("/api/auth");
    updateRegionUI(auth.region);
    updateScheduleUI(auth.schedule);
    if (!auth.configured) {
      showAuthView("setup");
      return;
    }
    if (!auth.authenticated) {
      showAuthView("login");
      return;
    }
    showAuthView("main");
    await loadAllData();
  } catch (err) {
    showToast(err.message, true);
  }
}

$("recheckAuthBtn").addEventListener("click", bootstrap);

$("loginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    await apiFetch("/api/auth", {
      method: "POST",
      body: JSON.stringify({ password: $("loginPassword").value }),
    });
    $("loginPassword").value = "";
    showAuthView("main");
    await loadAllData();
    showToast("登录成功");
  } catch (err) {
    showToast(err.message, true);
  }
});

$("logoutBtn").addEventListener("click", async () => {
  await apiFetch("/api/auth", { method: "DELETE" });
  showAuthView("login");
});

document.querySelectorAll(".tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.add("hidden"));
    btn.classList.add("active");
    $(`tab-${btn.dataset.tab}`).classList.remove("hidden");
  });
});

document.querySelectorAll(".subtab").forEach((btn) => {
  btn.addEventListener("click", () => {
    state.activeSubtab = btn.dataset.subtab;
    document.querySelectorAll(".subtab").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".subtab-panel").forEach((p) => p.classList.add("hidden"));
    btn.classList.add("active");
    $(`subtab-${btn.dataset.subtab}`).classList.remove("hidden");
  });
});

$("addUserBtn").addEventListener("click", () => {
  if (!Array.isArray(state.configObj.users)) state.configObj.users = [];
  state.configObj.users.push({ nickname: `账号${state.configObj.users.length + 1}`, token: "", game_type: 0 });
  renderUsersEditor(state.configObj.users);
});

$("reloadConfigBtn").addEventListener("click", async () => {
  try {
    await loadAllData();
    showToast("已刷新配置");
  } catch (err) {
    showToast(err.message, true);
  }
});

$("saveConfigBtn").addEventListener("click", async () => {
  const btn = $("saveConfigBtn");
  btn.disabled = true;
  try {
    let adjustments = [];
    let payload;
    if (state.activeSubtab === "yaml") {
      payload = { yaml: $("yamlTextarea").value };
    } else {
      const collected = collectFormToConfig();
      payload = { config: collected.config };
      adjustments = collected.adjustments;
    }
    const res = await apiFetch("/api/config", {
      method: "PUT",
      body: JSON.stringify(payload),
    });
    state.configObj = res.config;
    state.yamlText = res.yaml;
    if (Array.isArray(res.accountIds)) {
      state.accountIds = res.accountIds;
    }
    $("yamlTextarea").value = res.yaml;
    renderOverview();
    renderConfigForm();
    renderCronDebugLogs();
    if (adjustments.length > 0) {
      showToast(`配置已保存（${adjustments.join("；")}）`, false, 4500);
    } else {
      showToast("配置已保存");
    }
  } catch (err) {
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
});

$("importYamlFile").addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  $("yamlTextarea").value = await file.text();
  showToast("已载入文件到编辑器，请点击「保存配置」生效");
  e.target.value = "";
});

$("exportYamlBtn").addEventListener("click", () => {
  const blob = new Blob([$("yamlTextarea").value], { type: "text/yaml;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "config.yaml";
  a.click();
  URL.revokeObjectURL(a.href);
});

$("runAllBtn").addEventListener("click", () => runSignIn(null, $("runAllBtn")));

$("testNotifyBtn").addEventListener("click", async () => {
  const btn = $("testNotifyBtn");
  btn.disabled = true;
  try {
    const res = await apiFetch("/api/sign-in", {
      method: "POST",
      body: JSON.stringify({ action: "test-notify" }),
    });
    const summary = (res.results || []).map((r) => `${r.name}: ${r.detail}`).join(" | ");
    showToast(summary || "测试通知已发送", !res.ok);
  } catch (err) {
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
});

$("resetStateBtn").addEventListener("click", async () => {
  try {
    await apiFetch("/api/logs?scope=state", { method: "DELETE" });
    await loadAllData();
    showToast("已重置今日状态锁");
  } catch (err) {
    showToast(err.message, true);
  }
});

$("refreshLogsBtn").addEventListener("click", async () => {
  try {
    await loadAllData();
    showToast("历史记录已刷新");
  } catch (err) {
    showToast(err.message, true);
  }
});

$("clearLogsBtn").addEventListener("click", async () => {
  try {
    await apiFetch("/api/logs?scope=history", { method: "DELETE" });
    await loadAllData();
    showToast("历史记录已清空");
  } catch (err) {
    showToast(err.message, true);
  }
});

$("clearDebugLogsBtn").addEventListener("click", async () => {
  try {
    await apiFetch("/api/logs?scope=debug", { method: "DELETE" });
    await loadAllData();
    showToast("调试抓包记录已清空");
  } catch (err) {
    showToast(err.message, true);
  }
});

for (const spec of NUMERIC_FIELD_LIMITS) {
  $(spec.id)?.addEventListener("blur", () => clampNumericField(spec, { notify: true }));
}

bootstrap();

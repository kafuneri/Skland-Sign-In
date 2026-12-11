# Skland-Sign-In (EdgeOne Makers 版)

> 本分支（`edgeone`）专为腾讯云 EdgeOne Makers 免费版设计：通过国内节点（`ap-guangzhou` 广州）运行 Node Functions 执行森空岛签到以规避海外 IP 风控，配合加密强一致 Blob 存储与 WebUI 控制台，无需绑定备案域名即可在浏览器中管理 `config.yaml` 与查看签到历史。

## 主要特性

* **广州国内节点执行**：部署时选择「中国大陆可用区」即固定在 `ap-guangzhou` 节点运行，降低海外 IP 触发数美风控的概率。
* **免备案临时域名可用**：通过 EdgeOne 控制台点击「预览」即可打开 WebUI 配置与调试；所有管理及配置接口均通过 `ADMIN_PASSWORD` + `HttpOnly` Cookie 强制鉴权（防止非中国大陆网络直接访问默认域名）。
* **加密动态配置与原版兼容**：使用 `@edgeone/pages-blob`（`consistency: "strong"`）存储并通过 AES-256-GCM 加密保存整份 `config.yaml`，不受环境变量 1000 字节上限限制；支持可视化表单，也支持直接粘贴导入/导出原仓库的 `config.yaml`。
* **环境变量驱动定时与自动补签**：[edgeone.json](./edgeone.json) 声明 `cloudFunctions.maxDuration: 120`，并在构建期通过 [scripts/build-config.mjs](./scripts/build-config.mjs)（`npm run build`）读取环境变量生成每日主任务与自动补签任务（默认 `07:00` / `07:30`）；公开仓库可安全启用 `CRON_SECRET`，构建阶段自动注入请求载荷，代码中零密钥。
* **按需脱敏抓包诊断**：配置 `log_level` 默认为 `info`（零额外开销）；在 WebUI 或 `config.yaml` 中改为 `debug` 后，`/api/cron/sign-in` 会自动将请求来源 IP、地域、脱敏请求头、Cookie 键名与执行结果写入 Blob，可在「历史记录」页查看与清空，方便排查定时触发异常。
* **全量通知渠道支持**：支持 Qmsg 酱（兼容 3.0）、OneBot V11、电子邮件（SMTP）、企业微信群机器人、微信服务号、Server 酱 Turbo、Server 酱³、Bark、Telegram Bot、钉钉群机器人（含加签密钥）、自定义 Webhook 共 11 种通知渠道。

---

## 部署步骤（腾讯云 EdgeOne Makers 免费版）

> 注意：[edgeone.json](./edgeone.json) 中的 `schedules`（定时任务）与 `cloudFunctions.maxDuration` **仅在 Git 集成部署模式下生效**，请勿使用“直接上传”创建项目。

1. 将本分支 `edgeone` 推送到你的 GitHub / Gitee / GitLab 仓库（公开或私有仓库均可，敏感变量均存放在 EdgeOne 控制台与加密 Blob 中）。
2. 登录 **腾讯云 EdgeOne 控制台 → Makers → 创建项目 → 导入 Git 仓库**，选择 `edgeone` 分支。
3. **云函数地域建议选择中国大陆 `ap-guangzhou`**：免费版创建项目时推荐选择「中国大陆可用区」，或在使用「全球可用区（含中国大陆）」时保留中国大陆 `ap-guangzhou`（若不需要海外节点可在控制台函数管理中关闭中国大陆以外节点），避免海外 IP 触发数美风控。
4. 构建配置保持默认（已通过 [edgeone.json](./edgeone.json) 声明 `nodeVersion: 22.11.0`、`buildCommand: npm run build`、`outputDirectory: public`）。
5. 进入 **项目设置 → 环境管理**，按需配置下列环境变量并保存。
6. 触发一次**重新部署**，部署完成后点击控制台「预览」按钮打开 WebUI 登录并配置账号与通知渠道即可。

---

## 环境变量说明

| 变量名 | 必填 | 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `ADMIN_PASSWORD` | **是** | — | WebUI 登录密码；未设置 `CONFIG_ENCRYPT_KEY` 时同时用于派生 Blob 加密密钥 |
| `CONFIG_ENCRYPT_KEY` | 否 | 同 `ADMIN_PASSWORD` | 独立的配置加密密钥，设置后修改登录密码无需重新加密配置 |
| `CRON_SECRET` | 否 | 不启用 | 保护 `/api/cron/sign-in` 接口；设置后在构建时由 `npm run build` 自动注入 `edgeone.json` 的定时任务载荷中，未设置时回退为 `edgeone.cron_window` 时间窗口 + 当日幂等锁校验 |
| `CRON_PRIMARY` | 否 | `07:00` (`0 7 * * *`) | 每日主任务执行时间，时区 `Asia/Shanghai` |
| `CRON_RETRY` | 否 | `07:30` (`30 7 * * *`) | 每日自动补签时间（若主任务已全员成功则幂等跳过，仅补签失败账号）；设为 `off` 可关闭补签 |

* **定时格式限制**：由于 EdgeOne 控制台环境变量值禁止包含空格，请使用无空格的 `HH:MM` 格式（如 `07:00`、`07:30`）或下划线分隔的 5 段式 Cron（如 `0_7_*_*_1-5`）；标准空格 Cron 仅作兼容解析保留。
* **生效时机**：新增或修改任何环境变量后，均需在 EdgeOne 控制台触发一次**重新部署**才会生效。
* **本地防误提交提醒**：若在本地设置 `CRON_SECRET` 后直接运行 `npm run build`，会原地改写 [edgeone.json](./edgeone.json)，切勿将含密钥的 `edgeone.json` 提交到 Git；本地测试构建脚本请务必附加 `--out /tmp/edgeone.json`。

---

## 账号与通知配置

### 获取森空岛 Token

1. 登录 [森空岛官网](https://www.skland.com/)。
2. 登录成功后访问：[https://web-api.skland.com/account/info/hg](https://web-api.skland.com/account/info/hg)。
3. 复制返回 JSON 中 `data.content` 字段的长字符串，在 WebUI「配置管理 → 森空岛账号列表」中填入即可。

### 通知渠道注意事项

* 11 种通知渠道均可在 WebUI 表单或 `YAML 源码` 中配置；表单保存会自动保留配置文件中已有的其他字段。
* **电子邮件 (SMTP)**：建议使用 `465`（启用 SSL）或 `587`（关闭 SSL，走 STARTTLS）端口。
* **微信服务号 (`wechat_mp`)**：受微信公众平台接口 IP 白名单限制，而 EdgeOne 免费版云函数无固定出口 IP，使用前需确认公众号接口白名单配置。

---

## 定时任务与平台限制

> **平台定时调度说明**：经实测，在当前版本的 EdgeOne Makers 中，内置 `schedules` 在 `ap-guangzhou`（广州）与 `ap-singapore`（新加坡）节点均已可正常触发并完成签到；但托管型免费定时调度在平台侧变更或波动期间仍可能出现偶发漏发、短暂延迟生效或边缘拦截（曾观测到连续数日边缘层返回 `3XX/4XX` 且未进云函数的情况）。排查漏签时可在 WebUI「配置管理 → 日志等级」临时切换为 `debug`，即可在「历史记录 → 定时请求调试抓包」中查看最近 20 次 `/api/cron/sign-in` 的脱敏请求详情；若希望进一步提高稳定性，也可搭配下方的「外部请求触发」作为高可靠兜底。

* EdgeOne Makers 的 `schedules` 最小精度为 **1 分钟**，且相同任务名（`skland-daily-primary` / `skland-daily-retry`）的**最小触发间隔为 1 天（按自然天计，非强制满 24 小时）**；例如前晚运行后次日清晨可正常触发，但同一自然天内多次修改相同任务名测试仍可能被跳过，实际触发时间也可能较设定提前约 1 分钟。
* 单次云函数最大执行时长配置为 `120` 秒，内部对账号随机延时上限（0–60 秒）与多账号循环预留了安全时间预算。
* 为防止未配置 `ADMIN_PASSWORD` 时被公网扫描，未设置管理员密码前 `/api/*` 管理及配置接口全部返回 `503`。

### 外部请求触发签到（推荐作为主力触发）

如果已配置 `CRON_SECRET`，推荐由外部定时入口（如 GitHub Actions 定时工作流仅发一次 `curl`、本地设备或 VPS 的 crontab 搭配任意随机延时 `sleep`、或第三方 Cron 服务）直接向 EdgeOne 发起 `POST /api/cron/sign-in` 触发签到。该方式不会暴露森空岛 Token 或触发海外 IP 风控（实际请求森空岛仍由广州国内节点发出），也不受平台 `schedules` 故障与重新部署限制：

* **已绑定自定义公网域名**：全球任意网络（国内或境外）均可直接请求 `https://<你的域名>/api/cron/sign-in`。
* **使用默认预览域名（免备案）**：EdgeOne 目前仅对来自中国大陆的请求校验 `eo_token`，因此**境外服务器或 GitHub Actions 可直接裸连默认预览域名**（`https://<项目默认域名>/api/cron/sign-in`，无需 `eo_token`）；若未来平台调整策略不再允许境外直连预览域名，改用自定义域名即可。

请求示例：

```bash
curl -fsS -X POST "https://<你的域名或项目默认域名>/api/cron/sign-in" \
  -H "Content-Type: application/json" \
  -H "x-cron-secret: <你的CRON_SECRET>" \
  -d '{"mode":"primary"}'
```

`mode` 支持 `primary`（主任务）或 `retry`（仅补签当天尚未成功的账号）；与内置 `schedules` 共用当日幂等锁，同一天全部账号完成后再次调用会自动跳过（`already_completed`），不会重复签到或重复推送。

---

## 本地开发与验证

```bash
npm install

# 1. 运行 Python 原版与 Node 移植版加密逻辑一致性校验
npm run test:crypto

# 2. 运行全链路 API / Blob 加密 / 定时幂等 / 11 种推送集成测试
npm test

# 3. 校验 EdgeOne 配置文件与路由生成
npx edgeone validate
npx edgeone makers generate-routes
```

# Skland-Sign-In (EdgeOne Makers 版)

> 本分支（`edgeone`）专为腾讯云 **EdgeOne Makers** 免费版设计：通过 **广州（`ap-guangzhou`）Node Functions** 执行森空岛签到以规避海外 IP 风控，配合 **加密强一致 Blob 存储** 与 **静态 WebUI**，无需绑定备案域名即可在浏览器动态管理 `config.yaml` 与查看签到日志。

## 核心特性

* **广州国内节点执行**：部署时选择「中国大陆可用区」即固定在 `ap-guangzhou`（广州）节点运行，免去海外 IP 触发数美风控的烦恼。
* **免备案临时域名可用**：仅需从 EdgeOne 控制台点击「预览」即可打开 WebUI 配置与调试；同时对所有接口实施 `ADMIN_PASSWORD` + `HttpOnly` Cookie 强制鉴权（防止非中国大陆网络直接访问默认域名）。
* **Blob 加密动态配置**：原生使用 `@edgeone/pages-blob`（`consistency: "strong"`），整份 `config.yaml` 使用 **AES-256-GCM** 加密保存，告别环境变量 1000 字节上限。
* **100% 兼容原版 `config.yaml`**：支持可视化表单编辑，也支持直接粘贴导入/导出原仓库的 `config.yaml`（表单保存自动保留未启用或后续扩展的渠道字段）。
* **120 秒安全超时预算 + 定时自动补签**：[edgeone.json](./edgeone.json) 配置 `cloudFunctions.maxDuration: 120` 及两条每日定时任务：
  * `07:00`（`Asia/Shanghai`）主任务签到（支持 0–45 秒随机延时）
  * `07:30`（`Asia/Shanghai`）自动补签（若主任务已全员成功则幂等跳过，仅补签失败账号）
* **全量 11 种通知渠道**：完整支持 Qmsg 酱（兼容 3.0）、OneBot V11、电子邮件（SMTP）、企业微信、微信服务号、Server 酱 Turbo、Server 酱³、Bark、Telegram Bot、钉钉（含 SEC 加签）、自定义 Webhook。
  * 注：`email` 建议使用 `465`（SSL）或 `587`（STARTTLS）端口；`wechat_mp` 受微信公众平台 IP 白名单限制，EdgeOne 免费版无固定出口 IP，使用前需确认公众号接口白名单策略。

---

## 部署步骤（腾讯云 EdgeOne Makers 免费版）

> **注意**：`edgeone.json` 中的 `schedules`（定时任务）与 `cloudFunctions.maxDuration` **仅在 Git 集成部署模式下生效**，请勿使用“直接上传”创建项目。

1. 将本分支 `edgeone` 推送到你的 GitHub / Gitee / GitLab 仓库（个人长期部署且需启用 `CRON_SECRET` 时建议用**私有仓库**；使用公开仓库请勿填写 `CRON_SECRET`）。
2. 登录 **腾讯云 EdgeOne 控制台 → Makers → 创建项目 → 导入 Git 仓库**，选择 `edgeone` 分支。
3. **加速区域务必选择「中国大陆可用区」**（免费版固定广州 `ap-guangzhou`，请勿选全球可用区，否则海外请求可能路由到新加坡节点）。
4. 构建配置保持默认（已通过 [edgeone.json](./edgeone.json) 声明 `nodeVersion: 22.11.0`、`outputDirectory: public`）。
5. 进入 **项目设置 → 环境管理**，配置环境变量并保存：
   * `ADMIN_PASSWORD`（**必填**）：WebUI 登录密码；若未设置 `CONFIG_ENCRYPT_KEY`，同时用于派生 Blob 配置的 AES-256-GCM 加密密钥。
   * `CONFIG_ENCRYPT_KEY`（可选，推荐）：独立的配置加密密钥，设置后修改登录密码无需重新加密配置。
   * `CRON_SECRET`（可选）：保护 `/api/cron/sign-in` 接口。
     * 若使用**私有仓库**，可在 [edgeone.json](./edgeone.json) 的 `schedules[].payload` 中填入 `"secret": "你的CRON_SECRET"`；
     * 若使用**公开仓库**，请勿把密钥提交到 `edgeone.json`，不设 `CRON_SECRET` 时接口会自动按 `edgeone.cron_window`（默认北京时间 `06:45-08:30`）与当日幂等锁拦截非定时段调用。
6. 触发一次**重新部署**，部署完成后点击控制台「预览」按钮打开 WebUI 登录并添加账号、通知渠道即可。

---

## 本地开发与验证

```bash
npm install

# 1. 运行 Python 原版 vs Node 移植版逐字节加密对齐验证
npm run test:crypto

# 2. 运行全链路 API / 加密 Blob / 定时幂等 / 11 种推送集成测试
npm test

# 3. 验证 EdgeOne 路由生成（需先全局安装 edgeone CLI）
npx edgeone makers generate-routes
```

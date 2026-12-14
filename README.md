# douyin-daily-emoji

基于 macOS 原生 `launchd` + 本机持久化 Chrome（`puppeteer-core`）的抖音网页版每日定时自动私信工具：每天定时打开抖音网页版，在私信中精确匹配指定好友并发送一个随机 Unicode Emoji，同时校验聊天气泡送达。

## 核心特性

- **持久化登录态**：使用独立的 Chrome Profile（默认 `~/.cache/chrome-devtools-mcp/chrome-profile`），扫码登录一次后关闭或重启 Chrome 仍保留登录态；同时通过固定本地调试端口 `9333`，可与 `chrome-devtools-mcp` 无锁共用同一个浏览器实例。
- **浏览器智能复用且不关闭**：
  - 未启动调试 Chrome 时，自动以独立进程拉起有界面 Chrome；
  - 若端口 `9333` 已有 Chrome 运行，直接接入当前浏览器操作；
  - 发送并校验完成后仅断开脚本连接（`browser.disconnect()`），**不会关闭你的 Chrome 窗口**。
- **确定性固定执行 + 气泡送达校验**：日常以纯 Node.js 代码 0 Token 稳定运行，自动从 Emoji 池中随机抽取表情发送，并等待校验己方最新聊天气泡文本匹配且无发送失败标识。
- **当日防重锁 + 休眠唤醒补跑**：通过 `data/state.json` 按 `Asia/Shanghai` 日期记录当日状态；若设定时间（如 `09:00`）Mac 处于合盖休眠状态，开盖唤醒后由 `launchd` 自动补触发一次，同时避免同日重复发送。
- **成功静默 + 异常重试 + 飞书机器人告警**：
  - 默认成功时不打扰（仅写入本地日志与 `state.json`）；
  - 遇到页面加载较慢或瞬时 DOM 异常时自动原地重试，无需保持 Antigravity 客户端开启；
  - 若在 Antigravity 托管环境中开启 `ENABLE_AI_FALLBACK=true`，可选调用 `agentapi` 唤醒 AI 兜底；
  - 遇到登录态过期、安全验证弹窗或最终未送达时，自动通过飞书自定义机器人 Webhook（支持 HMAC-SHA256 签名校验）推送告警。

---

## 环境要求

- **操作系统**：macOS（定时安装脚本使用原生 `launchd`）
- **Node.js**：`>= 20`（脚本内置轻量 `.env` 解析与原生 `fetch`）
- **浏览器**：Google Chrome（默认路径 `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`）

---

## 快速开始

### 1. 安装依赖

```bash
npm install
```

### 2. 配置环境变量

复制 `.env.example` 为 `.env`，填入你的好友名称和飞书机器人信息：

```bash
cp .env.example .env
```

主要配置项说明：

| 变量名 | 说明 | 默认值 |
| --- | --- | --- |
| `TARGET_FRIEND_NAME` | 抖音私信中好友的精确昵称或备注 | 无（必填） |
| `FEISHU_WEBHOOK_URL` | 飞书自定义机器人 Webhook 地址 | 无（告警必填） |
| `FEISHU_SECRET` | 飞书机器人安全设置中的签名密钥（未开启签名可留空） | 空 |
| `CHROME_USER_DATA_DIR` | 持久化 Chrome Profile 目录 | `~/.cache/chrome-devtools-mcp/chrome-profile` |
| `CHROME_DEBUG_PORT` | 共享本地远程调试端口 | `9333` |
| `NOTIFY_ON_SUCCESS` | 成功时是否也发飞书通知 | `false` |
| `ENABLE_AI_FALLBACK` | 是否在 Antigravity 托管环境（存在 `ANTIGRAVITY_LS_ADDRESS`）下调用 `agentapi` 兜底；`launchd` 模式默认关闭并改用内置重试 + 飞书告警 | `false` |
| `SCHEDULE_HOUR` / `SCHEDULE_MINUTE` | `launchd` 每日定时触发的小时/分钟（24 小时制） | `9` / `0` |
| `LAUNCHD_LABEL` | macOS `launchd` 服务标识 | `com.douyin.daily-emoji` |

### 3. 首次扫码登录抖音

运行以下命令拉起持久化 Chrome 并打开抖音首页，在弹出的窗口中扫码登录一次：

```bash
npm run open:douyin
```

### 4. 测试飞书告警与实测发送

```bash
# 1) 验证飞书机器人连通性与签名校验
npm run test:feishu

# 2) 强制实测一次发送并校验聊天气泡（忽略当日防重锁）
npm run send:force

# 3) 验证当日防重锁（同一天内再次运行应提示已发送并跳过）
npm run send
```

### 5. 注册 macOS 每日定时任务（`launchd`）

确认上述测试均通过后，一键生成并加载系统级 `LaunchAgent`：

```bash
npm run launchd:install
```

如需查看或卸载定时任务：

```bash
# 查看已加载的定时任务详情
launchctl print gui/$(id -u)/com.douyin.daily-emoji

# 卸载定时任务并删除 plist
npm run launchd:uninstall
```

---

## 与 `chrome-devtools-mcp` 共用浏览器

如果你同时在 AI 客户端中使用 `chrome-devtools-mcp`，请确保 MCP 配置中**不要**使用 `--isolated`，并加上 `--chrome-arg=--remote-debugging-port=9333` 以及 macOS 防遮挡降速参数（`--disable-features=MacWebContentsOcclusion` 等，完整示例见 [mcp_config.example.json](./mcp_config.example.json)），这样两边会无缝复用同一个持久化登录窗口，避免 Profile 目录锁冲突或后台窗口被系统冻结。

---

## 注意事项

- 本工具不会自动绕过或破解任何验证码、滑块或登录校验；当遇到登录失效或安全验证弹窗时，脚本会立即安全中止并推送飞书通知提醒你手动处理。
- 建议保持低频使用（如每天 1 次），避免频繁请求触发平台风控。
- 请勿将包含个人 Webhook 和密钥的 `.env` 提交到公共仓库（已在 `.gitignore` 中默认忽略）。

## License

[MIT](./LICENSE)

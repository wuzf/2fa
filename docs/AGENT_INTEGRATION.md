# AI Agent 集成指南

本指南说明如何安全、稳定地让命令行 Agent（Claude Code、Codex、agy、自动化脚本）与浏览器 Agent（CDP / Playwright / 扩展助手）从 2FA Manager 获取实时验证码。

## 信任边界与安全模型

2FA Manager 明确区分两类使用场景：

1. **受限 Agent 令牌模式（推荐，服务端强制最小权限）**
   - 在管理后台 **设置 → Agent / API** 创建可随时吊销的 `2fa_at_*` Token。
   - 服务端在 `SecretsStore` Durable Object 中校验令牌哈希（SHA-256）、有效期与账户白名单指纹，**仅返回实时验证码，永不暴露原始 Base32 种子或 `otpauth://` URI**。
   - 支持两种接入方式：
     - **原生 MCP Streamable HTTP（`POST /mcp`，协议版本 `2025-03-26`）**
     - **REST API（`/api/agent/accounts`、`/api/agent/otp`、`/api/agent/otp/hotp`）**
   - 浏览器 Agent 如需按白名单隔离，请在**独立浏览器配置**（不登录 2FA 管理端网页）中安装扩展并切换到 **Agent Token 模式**。

2. **已登录管理员网页便捷投影（非低权限沙箱）**
   - 当浏览器页面已持有管理员会话且完成在线 `GET /api/secrets` `200` 校验（`onlineSessionVerified`）后：
     - 支持 `/?q=<关键词>` URL 搜索直达。
     - 卡片 DOM 提供机器可读属性：`data-account-id`、`data-service-name`、`data-account-name`、`data-otp-type`、`data-otp-code`、`data-otp-next-code`（含下一周期码）、`data-otp-valid-until`、`data-otp-period`。
     - 跨主题提供只读全局桥 `window.__2FA_AGENT__`（`getStatus()`、`listAccounts(filter)`、`getOtp(options)`）与幂等 WebMCP 注册（`navigator.modelContext`）。
   - 收到 `401`/`403`、断网、锁定或退出登录时，立即清空所有 `data-otp-*` 属性并中止等待中的取码请求。

---

## 1. 创建与管理 Agent Token

在管理页打开 **设置 → Agent / API**：

- **授权范围**：
  - **全部账户**：动态包含当前与后续新增的有效账户。
  - **指定账户白名单**：按账户 ID + 密钥材料指纹绑定；账户删除或更换密钥后自动失效，清空为空白名单 `[]` 时严格保持零权限，绝不回退为全部账户。
- **HOTP 推进开关**：默认关闭；仅开启后允许调用 `POST /api/agent/otp/hotp`（及 MCP `advance_hotp`）。
- **修改主密码联动**：在 **设置 → 账户安全 → 修改密码** 中可勾选「同时吊销所有 Agent Token」。
- **依赖要求**：服务端必须绑定 `SECRETS_STORE` Durable Object；未绑定或 DO 不可用时所有 Agent 端点一律失败关闭返回 `503`。

---

## 2. 接入原生 MCP Server（`POST /mcp`）

```json
{
	"mcpServers": {
		"2fa-manager": {
			"url": "https://your-2fa.example.com/mcp",
			"headers": {
				"Authorization": "Bearer YOUR_2FA_AGENT_TOKEN"
			}
		}
	}
}
```

- 协议版本：`2025-03-26`（无状态 JSON-RPC 2.0 Streamable HTTP，支持单请求与 `1..10` 条有界批处理）。
- 请求头要求：
  - `Authorization: Bearer 2fa_at_...`
  - `Content-Type: application/json`（否则 `415`）
  - `Accept` 必须包含允许 `application/json`（`q > 0`，否则 `406`）
  - 无 `Origin` 头的非浏览器客户端直接放行；携带 `Origin` 头时必须与服务自身精确同源，否则返回 `403`。
- 暴露工具：
  - `list_accounts`（只读元数据，不返回验证码）
  - `get_otp`（仅 TOTP / STEAM，支持 `minRemaining` 自动等换窗与 `includeNext`）
  - `get_server_time`（服务端校准时间）
  - `advance_hotp`（仅令牌显式授予 `allowHotpAdvance: true` 时暴露，强制携带 `idempotencyKey`）

---

## 3. REST API 快速示例

建议将令牌保存在环境变量 `TWOFA_AGENT_TOKEN`，不要硬编码到提示词或仓库中：

```bash
# 1. 查询授权账户列表（不含密钥与验证码）
curl -sS -H "Authorization: Bearer $TWOFA_AGENT_TOKEN" \
  "https://your-2fa.example.com/api/agent/accounts"

# 2. 按服务 + 账户精准取码（剩余不足 5 秒时自动在 Worker 外层等待换窗）
curl -sS -H "Authorization: Bearer $TWOFA_AGENT_TOKEN" \
  "https://your-2fa.example.com/api/agent/otp?service=GitHub&account=alice@example.com&minRemaining=5"

# 3. 显式推进 HOTP 计数器（需令牌授权 allowHotpAdvance=true + 幂等键）
curl -sS -X POST \
  -H "Authorization: Bearer $TWOFA_AGENT_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"id":"<account-id>","advance":true,"idempotencyKey":"unique-request-id-16plus"}' \
  "https://your-2fa.example.com/api/agent/otp/hotp"
```

> 命中多个账户时返回 `409 Conflict` 与候选元数据列表，绝不猜测返回错误账户的验证码；命中 `HOTP` 时 `GET/POST /api/agent/otp` 均返回 `409 Conflict` 并提示调用 `POST /api/agent/otp/hotp`。

---

## 4. 浏览器扩展 Agent 模式与本地无人值守构建

### 4.1 正式商店版（Chrome / Edge / Firefox）

- 在扩展设置页可手动勾选 **使用 Agent Token 连接** 并粘贴 `2fa_at_...`。
- Token 仅保存在扩展自身同源的 IndexedDB（`2fa-agent-token-vault`），不写入 `chrome.storage.local`，绝不传递给目标网页 Content Script。
- 支持 `popup.html?q=<关键词>&accountId=<id>` 定位与卡片 `data-otp-*` 语义属性；正式商店版在编译期彻底剔除 `#autoconfig`、`?autofill=1`、`host_permissions` 与固定 `key`。

### 4.2 本地无人值守 Agent 扩展包（Chrome / Edge）

仅用于本地独立浏览器配置（如 Playwright / CDP / 专用自动化 Profile）：

```bash
npm ci
npm run build:extension:agent
```

产物输出至 `dist/extension-agent/chrome` 与 `dist/extension-agent/edge`（不包含在任何正式 Release ZIP 中）：

- 具备确定性公开 RSA `key`（固定扩展 ID：`gbgloaomknccnjhkmbbefclamigochmk`）与 `host_permissions`（不含 `web_accessible_resources` 与 `externally_connectable`）。
- **一次性配对确认流**：在管理页 **设置 → Agent / API** 生成 120 秒一次性配对码并复制配对地址，在独立浏览器中导航至该 `options.html#autoconfig=...` 页面；`<head>` 首位脚本立即将 URL 中的配对码擦除，随后须在确认面板中显式点击「确认配对并连接」完成兑换，建议的自动填充网站需再次显式勾选点击确认才会生效。
- **受控填码**：打开 `chrome-extension://gbgloaomknccnjhkmbbefclamigochmk/popup.html?q=GitHub&tabId=<目标TabID>&autofill=1`，后台强绑定发起文档身份并核验目标站点授权、账户站点匹配及登录邮箱作用域（如 Google 缺失可验证邮箱时硬拒填并降级为 `data-agent-status="view_only"`）。

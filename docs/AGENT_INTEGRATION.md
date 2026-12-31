# AI Agent 集成指南（MCP / REST / Web / 浏览器扩展）

本指南说明如何安全、稳定地让命令行与桌面 AI Agent（Claude Code、Codex、Gemini / Antigravity `agy`、Grok、自动化脚本）以及浏览器 Agent（CDP / Playwright / 扩展助手）接入 2FA Manager，实现自动取码与受控管理。

---

## 信任边界与安全模型

2FA Manager 明确区分两类使用场景：

1. **受限 Agent Token 模式（推荐，服务端强制最小权限）**
   - 在管理后台 **设置 → Agent / API** 创建可随时吊销的 `2fa_at_*` Token。
   - 服务端在 `SecretsStore` Durable Object 中校验令牌哈希（SHA-256）、有效期、账户白名单指纹与 5 项独立权限开关。
   - **默认最小权限**：新建 Token 默认关闭全部 5 项写/敏感开关，仅可读取授权账户元数据与实时 TOTP / Steam 验证码，**不暴露原始 Base32 种子、不暴露 `otpauth://` URI、不可修改账户或 Token**。
   - 如需让 Agent 管理 2FA 账户、触发备份、读取原始密钥/导出或代管子 Token，可按需逐项开启对应的独立权限开关。
   - 支持两种协议接入：
     - **原生远程 MCP Server（`POST /mcp`，Streamable HTTP `2025-03-26`）**
     - **REST API（`/api/agent/*`）**
   - 浏览器 Agent 如需按白名单隔离，请在**独立浏览器配置**（不登录 2FA 管理端网页）中安装扩展并切换到 **Agent Token 模式**。

2. **已登录管理员网页便捷投影（非低权限沙箱）**
   - 当浏览器页面已持有管理员会话且完成在线 `GET /api/secrets` `200` 校验（`onlineSessionVerified`）后：
     - 支持 `/?q=<关键词>` / `/?search=<关键词>` URL 搜索直达。
     - 卡片 DOM 提供机器可读属性：`data-account-id`、`data-service-name`、`data-account-name`、`data-otp-type`、`data-otp-code`、`data-otp-next-code`（含下一周期码）、`data-otp-valid-until`、`data-otp-period`。
     - 跨主题提供只读全局桥 `window.__2FA_AGENT__`（`getStatus()`、`listAccounts(filter)`、`getOtp(options)`）与幂等 WebMCP 注册（`navigator.modelContext`）。
   - 收到 `401`/`403`、断网、锁定或退出登录时，立即清空所有 `data-otp-*` 属性并中止等待中的取码请求。

---

## 1. 创建与管理 Agent Token

在管理页打开 **设置 → Agent / API**：

- **授权范围**：
  - **全部账户（动态）**：动态包含当前与后续新增的有效账户。
  - **指定账户白名单**：按账户 ID + 密钥材料指纹绑定；账户删除或更换密钥后自动失效，清空为空白名单 `[]` 时严格保持零权限，绝不回退为全部账户。
- **有效期**：支持永不过期或指定天数（1~3650 天）；编辑已有 Token 时默认「保持原有效期」，不会静默覆盖。
- **5 项独立权限开关（全部默认关闭，按需勾选）**：

| 权限开关                   | 默认值  | 允许范围     | 开放能力与安全边界                                                                                                                                                                  |
| -------------------------- | ------- | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `allowHotpAdvance`         | `false` | 全部或白名单 | 允许显式推进 HOTP 计数器并取码（强制 `idempotencyKey` + 跨通道冲突检测）。                                                                                                          |
| `allowAccountWrite`        | `false` | 全部或白名单 | 允许新增/修改/删除 2FA 账户。**新增账户仅限全部账户范围 Token**；修改/删除受白名单约束且不会泄露白名单外冲突账户名。                                                                |
| `allowAccountImportBackup` | `false` | **仅全部**   | 允许批量导入账户、列出备份与触发手动备份（含 WebDAV/S3/OneDrive/Google Drive 远端推送）。                                                                                           |
| `allowSecretRead`          | `false` | 全部或白名单 | **高危**：允许读取授权账户的原始 Base32 密钥、`otpauth://` URI 及导出（JSON/TXT/CSV/HTML），严格限制在 Token 授权范围内。                                                           |
| `allowTokenManage`         | `false` | 全部或白名单 | **高危**：允许通过 Bearer Token 列出/创建/修改/吊销 Token 与生成配对码；**防提权约束**：不可授予/修改/吊销超出自身权限或范围的 Token，且不可执行「全部吊销」（仅限管理员 Cookie）。 |

- **修改主密码联动**：在 **设置 → 账户安全 → 修改密码** 中可勾选「同时吊销所有 Agent Token」。
- **依赖要求**：服务端必须绑定 `SECRETS_STORE` Durable Object；未绑定或 DO 不可用时所有 Agent 端点一律失败关闭返回 `503`。
- **混合凭证拦截**：任何接口只要同时携带管理员 Cookie 与 `Authorization: Bearer 2fa_at_...`，一律直接拒绝返回 `401`。

---

## 2. 接入原生 MCP Server（`POST /mcp`）

服务端原生实现无状态 **MCP `2025-03-26` Streamable HTTP**，无需运行任何本地中间进程（stdio bridge）。

### 2.1 常见客户端配置示例

请将 `https://your-2fa.example.com/mcp` 替换为你的实例地址，将 `YOUR_2FA_AGENT_TOKEN` 替换为以 `2fa_at_` 开头的令牌：

#### Claude Code（`~/.claude.json`）

```json
{
	"mcpServers": {
		"2fa-manager": {
			"type": "http",
			"url": "https://your-2fa.example.com/mcp",
			"headers": {
				"Authorization": "Bearer YOUR_2FA_AGENT_TOKEN"
			}
		}
	}
}
```

#### OpenAI Codex（`~/.codex/config.toml`）

```toml
[mcp_servers.2fa-manager]
url = "https://your-2fa.example.com/mcp"

[mcp_servers.2fa-manager.http_headers]
Authorization = "Bearer YOUR_2FA_AGENT_TOKEN"
```

#### Gemini CLI / Antigravity CLI（`~/.gemini/config/mcp_config.json`）

```json
{
	"mcpServers": {
		"2fa-manager": {
			"serverUrl": "https://your-2fa.example.com/mcp",
			"headers": {
				"Authorization": "Bearer YOUR_2FA_AGENT_TOKEN"
			}
		}
	}
}
```

#### Grok CLI（`~/.grok/config.toml`）

```toml
[mcp_servers.2fa-manager]
url = "https://your-2fa.example.com/mcp"
headers = { "Authorization" = "Bearer YOUR_2FA_AGENT_TOKEN" }
```

#### 通用 MCP Streamable HTTP JSON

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

### 2.2 协议与请求头要求

- 协议版本：`2025-03-26`（无状态 JSON-RPC 2.0，支持单请求与 `1..10` 条有界批处理；通知返回 `202` 空响应体，不触发工具副作用）。
- 请求头校验：
  - `Authorization: Bearer 2fa_at_...`（忽略 Cookie）
  - `Content-Type: application/json`（否则 `415`）
  - `Accept` 必须允许 `application/json`（`q > 0`，否则 `406`）
  - 无 `Origin` 头的非浏览器客户端直接放行；携带 `Origin` 头时必须与服务自身精确同源，否则返回 `403`（绝不发送 `Access-Control-Allow-Origin: *`）。
  - 请求体大小上限 `16 KB`（否则 `413`）；所有工具严格校验 `additionalProperties: false`（传入未声明参数返回 `-32602`）。

### 2.3 暴露工具清单（按 Token 权限条件暴露，最多 17 个）

`tools/list` 仅返回当前 Token 有权调用的工具，未授权的高危工具不会暴露给模型：

| 所需权限                   | 工具名称             | 说明                                                                                                 |
| -------------------------- | -------------------- | ---------------------------------------------------------------------------------------------------- |
| 基础只读（默认开启）       | `list_accounts`      | 列出授权账户元数据（支持 `id`/`url`/`domain`/`service`/`account`/`query`/`type` 过滤，不含密钥与码） |
| 基础只读（默认开启）       | `get_otp`            | 计算实时 TOTP/Steam 码（支持 `ids`、`batch`、`minRemaining` 0~10s 自动等换窗、`includeNext`）        |
| 基础只读（默认开启）       | `get_server_time`    | 获取 Worker 权威服务器时间戳（`serverTimeMs` 与 ISO 时间）                                           |
| `allowHotpAdvance`         | `advance_hotp`       | 显式推进 HOTP 计数器并取码（必填 `id`、`idempotencyKey`，可选 `expectedCounter`）                    |
| `allowAccountWrite`        | `add_account`        | 新增 2FA 账户（需全部账户范围；必填 `name`、`secret`，可选 `account`/`type`/`digits`/`period` 等）   |
| `allowAccountWrite`        | `update_account`     | 按精确 `id` 更新已授权账户的名称、账号、密钥或 OTP 参数                                              |
| `allowAccountWrite`        | `delete_account`     | 按精确 `id` 删除已授权账户（同步清理 HOTP 计数器状态）                                               |
| `allowAccountImportBackup` | `batch_add_accounts` | 批量导入多个账户（需全部账户范围；参数 `secrets` 数组、可选 `immediateBackup`）                      |
| `allowAccountImportBackup` | `list_backups`       | 列出历史备份快照列表（需全部账户范围）                                                               |
| `allowAccountImportBackup` | `trigger_backup`     | 立即触发一次手动备份并执行已配置的远端网盘推送（需全部账户范围）                                     |
| `allowSecretRead`          | `get_account_secret` | 按精确 `id` 读取已授权账户的原始 Base32 `secret` 与 `otpauthUri`                                     |
| `allowSecretRead`          | `export_accounts`    | 按 `json` / `txt` / `csv` / `html` 格式导出授权账户（可选 `service`/`account`/`query` 过滤）         |
| `allowTokenManage`         | `list_tokens`        | 列出所有 Agent Token 元数据（不含明文 Token 与哈希）                                                 |
| `allowTokenManage`         | `create_token`       | 创建子 Token（权限开关与白名单不得超出调用方自身权限）                                               |
| `allowTokenManage`         | `update_token`       | 修改已有 Token（目标原有权限与修改后权限均不得超出调用方自身权限）                                   |
| `allowTokenManage`         | `revoke_token`       | 吊销指定 `id` 的 Token（目标权限不得超出调用方自身权限）                                             |
| `allowTokenManage`         | `create_pairing`     | 签发 120 秒一次性扩展配对码（权限与范围不得超出调用方自身权限）                                      |

---

## 3. REST API 快速示例

建议将令牌保存在环境变量 `TWOFA_AGENT_TOKEN`，不要硬编码到提示词、脚本或 Git 仓库中：

```bash
# 1. 查询授权账户列表（不含密钥与验证码）
curl -sS -H "Authorization: Bearer $TWOFA_AGENT_TOKEN" \
  "https://your-2fa.example.com/api/agent/accounts"

# 2. 按服务 + 账户精准取码（剩余不足 5 秒时自动在 Worker 外层等待换窗）
curl -sS -H "Authorization: Bearer $TWOFA_AGENT_TOKEN" \
  "https://your-2fa.example.com/api/agent/otp?service=GitHub&account=alice@example.com&minRemaining=5"

# 3. 按多个 ID 一次取码（POST，最多 32 个）
curl -sS -X POST \
  -H "Authorization: Bearer $TWOFA_AGENT_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"ids":["acc-1","acc-2"],"minRemaining":5,"includeNext":true}' \
  "https://your-2fa.example.com/api/agent/otp"

# 4. 显式推进 HOTP 计数器（需 allowHotpAdvance=true + 16~128 位幂等键）
curl -sS -X POST \
  -H "Authorization: Bearer $TWOFA_AGENT_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"id":"<account-id>","advance":true,"idempotencyKey":"unique-request-id-16plus"}' \
  "https://your-2fa.example.com/api/agent/otp/hotp"

# 5. 新增账户（需 allowAccountWrite=true 且为全部账户范围）
curl -sS -X POST \
  -H "Authorization: Bearer $TWOFA_AGENT_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"GitHub","account":"alice@example.com","secret":"JBSWY3DPEHPK3PXP"}' \
  "https://your-2fa.example.com/api/agent/accounts"

# 6. 修改 / 删除账户（需 allowAccountWrite=true）
curl -sS -X PUT \
  -H "Authorization: Bearer $TWOFA_AGENT_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"GitHub Work"}' \
  "https://your-2fa.example.com/api/agent/accounts/<account-id>"

curl -sS -X DELETE \
  -H "Authorization: Bearer $TWOFA_AGENT_TOKEN" \
  "https://your-2fa.example.com/api/agent/accounts/<account-id>"

# 7. 批量导入与手动备份（需 allowAccountImportBackup=true 且为全部账户范围）
curl -sS -X POST \
  -H "Authorization: Bearer $TWOFA_AGENT_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"secrets":[{"name":"Cloudflare","account":"ops","secret":"MFRGGZDFMZTWQ2LK"}]}' \
  "https://your-2fa.example.com/api/agent/accounts/batch"

curl -sS -X POST \
  -H "Authorization: Bearer $TWOFA_AGENT_TOKEN" \
  "https://your-2fa.example.com/api/agent/backups"

# 8. 读取原始密钥 / 导出（需 allowSecretRead=true）
curl -sS -H "Authorization: Bearer $TWOFA_AGENT_TOKEN" \
  "https://your-2fa.example.com/api/agent/accounts/<account-id>/secret"

curl -sS -X POST \
  -H "Authorization: Bearer $TWOFA_AGENT_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"format":"json"}' \
  "https://your-2fa.example.com/api/agent/export"

# 9. 委派 Token 管理（需 allowTokenManage=true，且不能混用管理员 Cookie）
curl -sS -H "Authorization: Bearer $TWOFA_AGENT_TOKEN" \
  "https://your-2fa.example.com/api/agent/tokens"
```

> 命中多个账户时 `GET/POST /api/agent/otp` 返回 `409 Conflict` 与候选元数据列表，绝不猜测返回错误账户的验证码；命中 `HOTP` 时返回 `409 Conflict` 并提示调用 `POST /api/agent/otp/hotp`。所有端点清单见 [API 参考](API_REFERENCE.md#agent-api-与原生-mcp-server)。

---

## 4. 网页端机读桥接（`window.__2FA_AGENT__` 与 WebMCP）

当浏览器标签页已登录管理端且完成在线 `GET /api/secrets` `200` 校验后：

- **URL 直达搜索**：`https://your-2fa.example.com/?q=GitHub`（兼容 `?search=`），Service Worker 会自动对壳缓存键做归一化，不影响离线缓存命中。
- **全局只读桥**：
  - `window.__2FA_AGENT__.getStatus()` → 返回 `{ version, ready, onlineSessionVerified, sessionState, accountCount, clockStatus, serverTimeMs }`
  - `window.__2FA_AGENT__.listAccounts(filter)` → 返回授权账户元数据（不含种子与验证码）
  - `await window.__2FA_AGENT__.getOtp({ service, account, minRemaining: 5, includeNext: true })` → 返回实时 TOTP/Steam 码（自动等换窗，不支持推进 HOTP）
- **WebMCP**：在支持 `navigator.modelContext` 的浏览器环境中，页面自动幂等注册 `list_2fa_accounts` 与 `get_2fa_otp`。
- **卡片语义属性**：`.secret-card[data-account-id]` 同步维护 `data-service-name`、`data-account-name`、`data-otp-type`、`data-otp-code`、`data-otp-next-code`、`data-otp-valid-until`、`data-otp-period`；断网、退出登录或收到 `401`/`403` 时立即清除。

---

## 5. 浏览器扩展 Agent 模式与本地无人值守构建

### 5.1 正式商店版（Chrome / Edge / Firefox）

- 在扩展设置页可手动勾选 **使用 Agent Token 连接** 并粘贴 `2fa_at_...`（与网页登录模式、离线缓存模式三选一互斥）。
- Token 仅保存在扩展自身同源的 IndexedDB（`2fa-agent-token-vault`），不写入 `chrome.storage.local`，绝不传递给目标网页 Content Script；切换实例或退出 Token 模式时自动清理旧实例 Token。
- 支持 `popup.html?q=<关键词>&accountId=<id>` 定位与卡片 `data-otp-*` 语义属性；正式商店版在编译期通过 `__AGENT_BUILD__=false` 彻底剔除 `#autoconfig`、`?autofill=1`、`host_permissions` 与固定 `key`。

### 5.2 本地无人值守 Agent 扩展包（Chrome / Edge）

仅用于本地独立浏览器配置（如 Playwright / CDP / 专用自动化 Profile）：

```bash
npm ci
npm run build:extension:agent
```

产物输出至 `dist/extension-agent/chrome` 与 `dist/extension-agent/edge`（不包含在任何正式 Release ZIP 中）：

- 具备确定性公开 RSA `key`（固定扩展 ID：`gbgloaomknccnjhkmbbefclamigochmk`）与 `host_permissions`（不含 `web_accessible_resources` 与 `externally_connectable`）。
- **一次性配对确认流**：在管理页 **设置 → Agent / API** 生成 120 秒一次性配对码并复制配对地址（管理页不渲染可点击 `chrome-extension://` 超链接），在独立浏览器中打开该 `options.html#autoconfig=...` 页面；`<head>` 首位脚本立即擦除 URL 中的配对码，随后须在确认面板中显式点击「确认配对并连接」完成兑换；建议的自动填充网站默认不勾选，需再次显式勾选确认才会生效。
- **受控填码**：打开 `chrome-extension://gbgloaomknccnjhkmbbefclamigochmk/popup.html?q=GitHub&tabId=<目标TabID>&autofill=1`，后台强绑定发起文档身份并核验目标站点授权、权威账户匹配及登录邮箱作用域（如 Google 缺失可验证邮箱时硬拒填并降级为 `data-agent-status="view_only"`）。

### 5.3 安全边界与威胁模型说明

- **防提权与生命周期上限**：委派 `allowTokenManage` Token 不可授予超出自身的权限开关或白名单范围，不可延长自身或目标 Token 的有效期，也不可签发/修改/吊销有效期晚于自身（含永不过期）的 Token 或配对码；创建 Token / 配对码必须显式指定 `allowedAccounts`（`null` 或账户 ID 数组），修改主密码默认同时吊销所有 Agent Token（`revokeAgentTokens: true`）。
- **CORS 与批处理预算**：所有高危写操作（含 HOTP 推进）、密钥读取、导出、备份、配对兑换与 Token 管理接口均不返回通配 `Access-Control-Allow-Origin: *`（仅精确同源或无 `Origin` 的 CLI/扩展可访问）；MCP 批处理数组（1..10 项）仅限只读查询（所有写操作与一次性凭据签发必须作为单个 JSON-RPC 对象请求，防止写回执被批处理预算截断），单批最多 1 个高成本只读操作（导出/备份列表）、累计等待 ≤ 10 秒且总响应 ≤ 512 KB；`GET /api/agent/backups` 禁用 `limit=all`。
- **扩展静态存储与权限边界**：`2fa-agent-token-vault`（IndexedDB）依靠浏览器扩展同源隔离阻断网页与其他扩展访问，但不提供独立于浏览器配置目录的静态加密；本地 Agent 扩展构建（`dist/extension-agent/`）因无人值守自动化需求声明了广域 `host_permissions`，仅限专用本机自动化 Profile 使用，切勿作为普通商店扩展分发。

# 浏览器扩展 1.5.0

Chrome、Edge、Firefox 扩展统一升级至 `1.5.0`，扩展与 2FA 主程序独立编号。本次为商店版与 Release 安装包新增 Agent Token 连接模式、弹窗 URL 定位搜索，并保持商店包与本地 Agent 专版严格隔离。

## Agent Token 连接模式

- 在扩展设置页新增 `token`（Agent Token）连接模式，使用服务端签发的受限 Agent Token 连接实例，无需在浏览器保持主站管理登录 Cookie。
- Token 存储在扩展自身 origin 隔离的 IndexedDB（`2fa-agent-token-vault`），不混入普通设置同步；保存连接失败时原子回滚至旧 Token 与连接状态。
- 请求严格采用无 Cookie 凭据与拒绝重定向策略（`credentials: omit`、`redirect: error`），并支持弹窗通过 `popup.html?q=<关键词>&accountId=<ID>` 定位筛选账户。
- 同步补齐 15 种界面语言的 Agent Token 连接与状态文案。

## 商店包与本地 Agent 专版隔离

- 商店提交包与 GitHub Release 默认安装包仅包含 `session`、`offline` 与 `token` 连接模式，不包含本地自动化专用的受控自动填充、配对自动配置（`#autoconfig`）及固定扩展 `key`。
- 如需在受控自动化环境中使用扩展受控填充，可从源码执行 `npm run build:extension:agent` 单独构建本地专版，详见 [AI Agent 集成指南](../AGENT_INTEGRATION.md)。

## 安装包

- Chrome：`2fa-extension-chrome-1.5.0.zip`
- Edge：`2fa-extension-edge-1.5.0.zip`
- Firefox：`2fa-extension-firefox-1.5.0.zip`

本地加载的扩展更新后需要重新加载。Firefox 正式版临时加载未签名安装包后，重启浏览器需重新载入；Android 普通安装需要兼容 Android 的签名版本。商店版本以各商店实际提供的版本为准，安装步骤和平台限制见[浏览器扩展指南](../BROWSER_EXTENSION.md)。

# 📚 2FA 项目文档

> 完整的项目文档、部署指南和开发文档。

## 🚀 快速导航

### 新用户

- **[在线体验主题](https://2fa-themes.pages.dev/)** - 用模拟账号体验社区主题，支持切换桌面、平板与手机视图
- **[部署指南](DEPLOYMENT.md)** - 一键部署到 Cloudflare Workers
- **[PWA 安装指南](PWA_GUIDE.md)** - 安装 PWA 到手机和桌面
- **[浏览器扩展指南](BROWSER_EXTENSION.md)** - Chrome / Edge / Firefox 商店安装、验证码辅助填充与故障排查
- **[AI Agent 与 MCP 集成指南](AGENT_INTEGRATION.md)** - 原生远程 MCP Server、最小权限 Agent Token、REST API 与扩展 Agent 模式
- **[网盘备份配置指南](CLOUD_DRIVE_SETUP.md)** - 配置 OneDrive / Google Drive 远程备份

### 开发者

- **[主题展示页构建与发布](../tools/theme-gallery/README.md)** - 生成离线预览页和配置 Cloudflare Pages 自动发布
- **[开发文档](DEVELOPMENT.md)** - 本地开发、测试、部署流程
- **[架构文档](ARCHITECTURE.md)** - 系统设计和技术架构
- **[API 参考](API_REFERENCE.md)** - API 端点和集成文档

## 📦 文档列表

| 文档                                                | 说明                           | 适用对象        |
| --------------------------------------------------- | ------------------------------ | --------------- |
| [DEPLOYMENT.md](DEPLOYMENT.md)                      | 部署指南                       | 所有用户        |
| [CLOUD_DRIVE_SETUP.md](CLOUD_DRIVE_SETUP.md)        | 网盘备份配置                   | 部署者 / 管理员 |
| [DEVELOPMENT.md](DEVELOPMENT.md)                    | 开发文档                       | 开发者          |
| [ARCHITECTURE.md](ARCHITECTURE.md)                  | 架构文档                       | 开发者          |
| [API_REFERENCE.md](API_REFERENCE.md)                | API 参考                       | 集成开发者      |
| [AGENT_INTEGRATION.md](AGENT_INTEGRATION.md)        | AI Agent 与 MCP 集成指南       | 用户 / 开发者   |
| [BROWSER_EXTENSION.md](BROWSER_EXTENSION.md)        | 浏览器扩展安装、使用与权限     | 用户 / 开发者   |
| [Chrome / Edge 隐私说明](../extension/PRIVACY.md)   | 扩展数据处理与权限边界         | 用户 / 审核者   |
| [Firefox 隐私说明](../extension/PRIVACY_FIREFOX.md) | Firefox 扩展数据处理与权限边界 | 用户 / 审核者   |
| [PWA_GUIDE.md](PWA_GUIDE.md)                        | PWA 指南                       | 终端用户        |

## 📌 我想...

- **部署应用** → [DEPLOYMENT.md](DEPLOYMENT.md)
- **配置 OneDrive / Google Drive 备份** → [CLOUD_DRIVE_SETUP.md](CLOUD_DRIVE_SETUP.md)
- **本地开发** → [DEVELOPMENT.md](DEVELOPMENT.md#️-开发环境)
- **了解架构** → [ARCHITECTURE.md](ARCHITECTURE.md)
- **调用 API** → [API_REFERENCE.md](API_REFERENCE.md)
- **接入 AI Agent / MCP Server** → [AGENT_INTEGRATION.md](AGENT_INTEGRATION.md)
- **安装 PWA** → [PWA_GUIDE.md](PWA_GUIDE.md)
- **安装 Chrome / Edge / Firefox 扩展** → [BROWSER_EXTENSION.md](BROWSER_EXTENSION.md)
- **运行测试** → [DEVELOPMENT.md](DEVELOPMENT.md#-测试指南)
- **故障排查** → [DEVELOPMENT.md](DEVELOPMENT.md#-故障排查)

## 🔗 其他资源

- [简体中文使用指南](zh-CN/README.md) · [中文 Wiki](https://github.com/wuzf/2fa/wiki) · [English README](../README.md)
- [GitHub Issues](https://github.com/wuzf/2fa/issues) - 问题反馈

---

**维护者**: wuzf
**许可证**: MIT

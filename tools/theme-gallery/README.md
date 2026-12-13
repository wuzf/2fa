# 2FA 主题展示页

[在线体验](https://2fa-themes.pages.dev/) · [直接打开 Cupertino](https://2fa-themes.pages.dev/#cupertino-for-2fa)

## 本地构建

从本地的[社区主题目录](https://github.com/wuzf/2fa-theme-mytheme)生成独立 HTML。可切换桌面、平板、手机、深浅色以及中英文。展示页使用主程序的模拟 SDK 和虚构账户，复制、编辑等操作仅作演示。不要在展示页粘贴真实密钥。

在主仓根目录安装项目依赖后运行以下命令。默认读取主仓同级目录 `../2fa-theme-mytheme`，也可在命令末尾传入其他经过审核的本地目录路径。

```sh
node tools/theme-gallery/build.js
```

用浏览器打开 `dist/theme-gallery/index.html`。分享单个主题时可在地址末尾加上主题 ID，例如 `#cupertino-for-2fa`。预览本身支持离线使用，访问 GitHub 或 Cloudflare 部署页面需要联网。

生成器读取 `catalog.json`、主题 ZIP 和许可文件，检查目录格式、文件大小、SHA-256、主题标识和版本，再通过宿主导入校验。仅收录完整前端主题（v2）。预览在隔离的 iframe 内运行，主题代码不会加入 Worker 构建。仅使用可信目录，发布前核对主题版本与许可。

## Cloudflare Pages

[Theme gallery 工作流](../../.github/workflows/theme-gallery.yml) 在主仓 main 的相关代码更新时发布，也可以在 Actions 手动运行。每小时第 23 分钟检查社区目录 main，内容未变化时跳过发布。GitHub 可能延迟调度。发布前会校验主题包并运行回归测试。

在线版运行 `node tools/theme-gallery/build.js ../2fa-theme-mytheme --site`，将首页和按需加载的主题资源写入 `dist/theme-site`。使用空的输出目录，仅发布该目录。Cloudflare Pages 项目名为 `2fa-themes`，生产分支为 `main`。部署任务使用仓库的 `CLOUDFLARE_ACCOUNT_ID` 和 `CLOUDFLARE_API_TOKEN`，令牌需要对应账户的 Pages 编辑权限。构建任务无法访问部署凭据。

直接分享某个主题时在站点地址后添加 `#` 和目录中的主题 ID。展示页使用独立站点和模拟数据，不需要连接 2FA 实例。

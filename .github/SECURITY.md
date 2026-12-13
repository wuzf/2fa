# Security Policy / 安全政策

## Supported Versions / 支持的版本

| Version | Supported          |
| ------- | ------------------ |
| 2.x.x   | :white_check_mark: |
| 1.x.x   | :white_check_mark: |

## Reporting a Vulnerability / 报告漏洞

### English

We take the security of 2FA Manager seriously. If you discover a security vulnerability, please report it responsibly.

**How to Report:**

1. **Do NOT** open a public GitHub issue for security vulnerabilities
2. Create a private security advisory at: [GitHub Security Advisory](https://github.com/wuzf/2fa/security/advisories/new)
3. Or email security concerns to the maintainer (see profile)

**Please include:**

- Description of the vulnerability
- Steps to reproduce
- Potential impact assessment
- Suggested fix (if any)

**What to Expect:**

- **Acknowledgment**: Within 48 hours
- **Initial Assessment**: Within 7 days
- **Resolution Timeline**: Depends on severity
  - Critical: 24-72 hours
  - High: 7 days
  - Medium: 30 days
  - Low: 90 days

### 中文

我们非常重视 2FA Manager 的安全性。如果您发现安全漏洞，请负责任地报告。

**如何报告：**

1. **不要** 在公开的 GitHub issue 中报告安全漏洞
2. 在此创建私密安全公告: [GitHub Security Advisory](https://github.com/wuzf/2fa/security/advisories/new)
3. 或发送邮件给维护者（见个人资料）

**请包含：**

- 漏洞描述
- 复现步骤
- 潜在影响评估
- 建议的修复方案（如有）

**预期响应时间：**

- **确认收到**: 48 小时内
- **初步评估**: 7 天内
- **解决时间线**: 取决于严重程度
  - 严重: 24-72 小时
  - 高危: 7 天
  - 中等: 30 天
  - 低危: 90 天

---

<a name="storage-en"></a>

## Where your data goes

```mermaid
flowchart LR
    B["Browser / PWA"] <-->|HTTPS| W["Your Cloudflare Worker"]
    E["Browser extension"] <-->|HTTPS| W
    W <--> K["Workers KV"]
    W <--> D["Durable Objects"]
    W -->|Optional backups| R["WebDAV / S3 / OneDrive / Google Drive"]
```

- **Your instance.** The Worker can read account secrets. It stores data in KV and uses Durable Objects to coordinate writes and manage themes. Limit access to the Cloudflare account, deployment credentials and code. Use only sample accounts on a shared demo.
- **Encryption at rest.** Set `ENCRYPTION_KEY` before adding accounts. Without it, the app stores secrets in plaintext. With it, the Worker encrypts stored secrets, backup credentials and new backups with AES-256-GCM. The Worker can decrypt them. This protection does not extend to ordinary exports or previously created plaintext files.
- **Devices.** Protect your browser profile and device. The web app supports offline use. The extension can read secrets to generate codes and optionally keeps a separate offline cache without a separate password. Authorize autofill only on sites you trust. See [extension privacy](../extension/PRIVACY.md).
- **Themes and custom code.** An active v2 theme or custom script runs with the page’s permissions. It can read account data and send network requests. Review the source and version before applying. Open `/?safeMode=1` on your instance to bypass a broken theme temporarily. See [theme permissions](../docs/THEMES.md).
- **Sharing.** Anyone with a URL containing an OTP secret can generate future codes. Keep such links, QR codes, exports and logs out of public posts and issue reports.

### Recovering or moving accounts

1. Save the original `ENCRYPTION_KEY` separately from the Worker and keep a backup outside that Cloudflare account. The login password cannot recover an encrypted backup if you lose the key.
2. On a trusted destination, configure the same key before restoring an encrypted backup. Preview the file in the restore dialog, verify the account list and test sign-in before retiring the old instance. Keep service recovery codes separately.
3. Account backups exclude themes. Save appearance settings separately. For a normal upgrade, use [Sync Upstream](../docs/DEPLOYMENT.md) on the existing instance.

<a name="storage-zh"></a>

## 数据如何存储与恢复

- **自己的实例**　浏览器、PWA 和扩展通过 HTTPS 访问你部署的 Worker。Worker 能读取账户密钥，使用 KV 存储数据，通过 Durable Objects 协调写入和管理主题。限制 Cloudflare 账户、部署凭据和代码的访问权限。共享演示站只使用虚构数据。
- **存储加密**　建议在添加账户前设置 `ENCRYPTION_KEY`。未设置时，应用以明文存储密钥。设置后，Worker 用 AES-256-GCM 加密存储的密钥、远程备份凭据和新建备份，读取时可解密。普通导出文件和以前生成的明文备份需要单独保护。
- **设备**　网页支持离线使用。浏览器扩展可读取密钥来生成验证码，开启离线缓存后会在本机单独保存密钥，缓存没有独立密码保护。请保护设备与浏览器配置，只向可信网站授权自动填充。详见[扩展隐私政策](../extension/PRIVACY.md)。
- **主题与自定义代码**　启用的 v2 主题或自定义脚本拥有页面权限，能读取账户数据并发起网络请求。启用前请核对来源和版本。主题异常时，可访问实例的 `/?safeMode=1` 临时停用主题。详见[主题指南](../docs/THEMES.md)。
- **分享**　拿到含有密钥的网址就能生成后续验证码。请勿在公开帖子或问题报告中附上这些链接、二维码、导出文件或含有密钥的日志。

### 迁移和恢复账户

1. 在 Worker 之外单独保存 `ENCRYPTION_KEY` 原值，并在该 Cloudflare 账户以外保留一份备份。丢失原密钥后，登录密码无法解密已有备份。
2. 恢复加密备份前，在可信的目标实例配置同一密钥。通过「还原配置」预览文件、核对账户，再执行恢复。验证登录成功后再停用旧实例。各服务的恢复码也要单独保管。
3. 账户自动备份不含主题，请单独备份外观。日常升级请在原实例使用 [Sync Upstream](../docs/DEPLOYMENT.md)。

---

## Security Best Practices for Users / 用户安全最佳实践

### English

1. **Encryption Key**: Always set `ENCRYPTION_KEY` in production environments
2. **Strong Password**: Use a strong password (12+ characters, mixed case, numbers, symbols)
3. **HTTPS Only**: Always access via HTTPS (enforced by Cloudflare)
4. **Regular Backups**: Enable automatic backups and test restoration periodically
5. **Access Control**: Limit who has access to the Cloudflare Worker and KV namespace
6. **Monitor Access**: Check Cloudflare analytics for unusual access patterns
7. **Update Regularly**: Keep dependencies updated by running `npm audit` periodically

### 中文

1. **加密密钥**: 生产环境必须设置 `ENCRYPTION_KEY`
2. **强密码**: 使用强密码（12+ 字符，混合大小写、数字、符号）
3. **仅 HTTPS**: 始终通过 HTTPS 访问（由 Cloudflare 强制）
4. **定期备份**: 启用自动备份并定期测试恢复
5. **访问控制**: 限制对 Cloudflare Worker 和 KV 命名空间的访问
6. **监控访问**: 检查 Cloudflare 分析以发现异常访问模式
7. **定期更新**: 定期运行 `npm audit` 保持依赖更新

---

## Security Features / 安全特性

| Feature              | Description                                                                      |
| -------------------- | -------------------------------------------------------------------------------- |
| **AES-GCM 256-bit**  | Stored secrets and new backups are encrypted when `ENCRYPTION_KEY` is configured |
| **PBKDF2**           | Password hashing with 100,000 iterations and SHA-256                             |
| **HttpOnly Cookies** | JWT tokens stored in HttpOnly, Secure, SameSite=Strict cookies                   |
| **Rate Limiting**    | Limits repeated attempts on protected endpoints                                  |
| **CSP Headers**      | Content Security Policy headers reduce exposure to XSS                           |
| **Input Validation** | Comprehensive input validation and sanitization                                  |

---

## Acknowledgments / 致谢

We thank the security researchers who have helped improve this project.

| Researcher | Vulnerability | Date |
| ---------- | ------------- | ---- |
| -          | -             | -    |

---

## Security Audit History / 安全审计历史

| Date | Auditor    | Scope         | Result  |
| ---- | ---------- | ------------- | ------- |
| -    | Self-audit | Full codebase | Ongoing |

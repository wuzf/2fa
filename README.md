# 🔐 2FA

Self-host an open-source, full-stack TOTP and HOTP authenticator on Cloudflare Workers without managing a server — featuring a Web UI, browser extension autofill, offline mobile access, and a built-in remote Streamable HTTP MCP Server & REST API so AI agents can fetch live codes with least-privilege revocable tokens without exposing raw secrets by default. [MIT licensed](LICENSE).

<!-- README_LANGUAGE_NAV_START -->

**[English](README.md)** · **[简体中文](docs/zh-CN/README.md)** · [繁體中文](docs/zh-TW/README.md) · [日本語](docs/ja/README.md) · [한국어](docs/ko/README.md) ·
[Deutsch](docs/de/README.md) · [Français](docs/fr/README.md) · [Español](docs/es/README.md) · [Português (Brasil)](docs/pt-BR/README.md) · [Italiano](docs/it/README.md) ·
[Русский](docs/ru/README.md) · [Türkçe](docs/tr/README.md) · [Bahasa Indonesia](docs/id/README.md) · [Tiếng Việt](docs/vi/README.md) · [ไทย](docs/th/README.md)

<!-- README_LANGUAGE_NAV_END -->

**[Deploy in one click](https://deploy.workers.cloudflare.com/?url=https://github.com/wuzf/2fa) · [Live demo](https://2fa-dev.wzf.workers.dev) · [Explore themes](https://2fa-themes.pages.dev/) · [User guide](#guide)**

Demo password `2fa-Demo.` · Never enter real secrets on the demo site.

![Default desktop view and the dark Cupertino theme on mobile](docs/images/overview.webp)

![Version](https://img.shields.io/badge/version-2.2.0-blue)
![License](https://img.shields.io/badge/license-MIT-green)
![Platform](https://img.shields.io/badge/platform-Cloudflare%20Workers-orange)

<a name="community-themes"></a>

## Theme gallery

|                                           [Cupertino](https://github.com/wuzf/2fa-theme-cupertino)                                            |                                          [Linear Slate](https://github.com/wuzf/2fa-theme-linear)                                          |                                             [Glassmorphism](https://github.com/wuzf/2fa-theme-glassmorphism)                                              |
| :-------------------------------------------------------------------------------------------------------------------------------------------: | :----------------------------------------------------------------------------------------------------------------------------------------: | :-------------------------------------------------------------------------------------------------------------------------------------------------------: |
| [![Cupertino](https://raw.githubusercontent.com/wuzf/2fa-theme-cupertino/main/preview.webp)](https://2fa-themes.pages.dev/#cupertino-for-2fa) | [![Linear Slate](https://raw.githubusercontent.com/wuzf/2fa-theme-linear/main/preview.webp)](https://2fa-themes.pages.dev/#linear-for-2fa) | [![Glassmorphism](https://raw.githubusercontent.com/wuzf/2fa-theme-glassmorphism/main/preview.webp)](https://2fa-themes.pages.dev/#glassmorphism-for-2fa) |

|                                         [Pixel](https://github.com/wuzf/2fa-theme-pixel)                                          |                                           [Neon Vault](https://github.com/wuzf/2fa-theme-cyberpunk)                                            |                                          [Sketch](https://github.com/wuzf/2fa-theme-sketch)                                          |
| :-------------------------------------------------------------------------------------------------------------------------------: | :--------------------------------------------------------------------------------------------------------------------------------------------: | :----------------------------------------------------------------------------------------------------------------------------------: |
| [![Pixel](https://raw.githubusercontent.com/wuzf/2fa-theme-pixel/main/preview.webp)](https://2fa-themes.pages.dev/#pixel-for-2fa) | [![Neon Vault](https://raw.githubusercontent.com/wuzf/2fa-theme-cyberpunk/main/preview.webp)](https://2fa-themes.pages.dev/#cyberpunk-for-2fa) | [![Sketch](https://raw.githubusercontent.com/wuzf/2fa-theme-sketch/main/preview.webp)](https://2fa-themes.pages.dev/#sketch-for-2fa) |

Explore the [full community catalog](https://github.com/wuzf/2fa-theme-mytheme). Install themes from **Settings → Appearance and themes → Themes → Community themes**.

## Key features

- **Add accounts** by scanning a QR code, pasting a screenshot or dropping an image.
- **Steam Guard** tokens (5 characters, 30-second period, SHA1) can be added directly or imported in bulk from Watt Toolkit (Steam++) `.mpo` files (password-protected or older unprotected exports) and `.mafile` files.
- **Autofill TOTP codes** in Chrome, Edge or Firefox on sites you approve.
- **Use codes offline** on your phone after opening the installed web app once while online.
- **Move your accounts** between 2FA and other authenticators, including Google Authenticator, Aegis, Ente Auth and Bitwarden. You can also import from 2FAS and export to TXT, JSON, CSV or HTML.
- **Back up automatically** to WebDAV, S3, OneDrive or Google Drive. Set `ENCRYPTION_KEY` to encrypt new backups with AES-256-GCM.
- **Native AI Agent & MCP Server** — Connect Claude Code, Codex, Gemini/Antigravity, Grok, or scripts via stateless MCP (`POST /mcp`, protocol `2025-03-26`) or REST (`/api/agent/*`) using revocable least-privilege Agent Tokens with optional per-token write/backup/export/token-admin switches.

The web app and extensions support 15 languages. CSV and HTML backups work across languages.

## 🧩 Browser Extension

Install **2FA Authenticator Assistant** from the **[Chrome Web Store](https://chromewebstore.google.com/detail/2fa-%E9%AA%8C%E8%AF%81%E5%8A%A9%E6%89%8B/lifeiloiefdlbohelpjajdbopeocalhl)** · **[Microsoft Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/kmchncmoddhdlbpfoejeahdjhieghklm)** · **[Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/2fa-%E9%AA%8C%E8%AF%81%E5%8A%A9%E6%89%8B/)**.

Open the installation link in the corresponding browser. After installation, enter your self-hosted 2FA instance URL in the extension settings and sign in to that instance in the same browser to view, copy, and fill TOTP codes. Automatic filling requires permission for each website, which you can grant the first time you fill a code there. Steam accounts appear under "All accounts", where their 5-character Steam Guard codes can be viewed and copied. The extension requires a deployed instance of this project, and its interface supports the 15 languages listed above. Firefox desktop and Android require version 153 or later and normal tabs; desktop container tabs and private tabs on either platform are not supported. Firefox for Android is supported from version 1.2.0 in the add-on store, but has not yet been tested on a physical device. Firefox for Android does not provide extension keyboard shortcuts. A user has confirmed that the extension works in Edge for Android.

Read the [installation guide](docs/BROWSER_EXTENSION.md) and privacy policies for [Chrome and Edge](extension/PRIVACY.md) and [Firefox](extension/PRIVACY_FIREFOX.md) in Simplified Chinese.

If the extension saves you time, a short rating or review on the [Chrome Web Store](https://chromewebstore.google.com/detail/lifeiloiefdlbohelpjajdbopeocalhl/reviews), [Microsoft Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/kmchncmoddhdlbpfoejeahdjhieghklm), or [Firefox Add-ons](https://addons.mozilla.org/firefox/addon/2fa-%E9%AA%8C%E8%AF%81%E5%8A%A9%E6%89%8B/reviews/) helps others find it.

## 📸 Screenshots

|                    Desktop                     |                    Tablet                    |                    Mobile                    |
| :--------------------------------------------: | :------------------------------------------: | :------------------------------------------: |
| ![Desktop](docs/images/screenshot-desktop.png) | ![Tablet](docs/images/screenshot-tablet.png) | ![Mobile](docs/images/screenshot-mobile.png) |

<a name="quick-deployment"></a>

## 🚀 Quick Deployment

### One-Click Deploy (Recommended)

[![Deploy to Cloudflare Workers](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/wuzf/2fa)

> Already deployed? [Update your existing Worker](#version-updates) in place using **Sync Upstream**. Keep your Worker and repository.

1. Click **Deploy to Cloudflare** above, sign in to GitHub and authorize Cloudflare.
2. Sign in to Cloudflare and click **Deploy**. Cloudflare creates the KV namespace automatically.
3. Open the Worker URL and **set your admin password**. Configure encryption before adding accounts.

> Git auto-build uses the `wrangler.toml` from the repository directly. The current config explicitly declares `SECRETS_KV`, and Wrangler will automatically create the required KV on first deploy and continue reusing the resource bound to the current Worker on subsequent deploys.
> If you connect the repository to Workers Builds yourself, change the deploy command from `npx wrangler deploy` to **`npm run deploy`** so the build includes the app version.

#### Recommended: Enable Data Encryption

Generate a key locally with either command below. **Save the key in a password manager** before adding it to Cloudflare.

```bash
# Generate encryption key (choose one)
openssl rand -base64 32
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

In the Cloudflare dashboard, open your Worker and go to **Settings → Variables and Secrets**. Add `ENCRYPTION_KEY` as a **Secret** and deploy the change.

The Worker encrypts stored account secrets, remote backup credentials and new backups. Ordinary exports and existing plaintext files remain unencrypted.

> Cloudflare hides the key after you save it. If you lose the key, you cannot recover encrypted data. When the Worker detects encrypted data but the key is missing, it blocks reads and writes to prevent accidental overwrites.

#### Version Updates

One-click deployment creates a separate GitHub repository. Use its **Sync Upstream** workflow to upgrade your existing Worker in place.

> **Back up your data before upgrading.** Use **Batch Export** or **Backup & Restore → Export Backup** and store the file securely.

1. Open the 2fa repository generated on your GitHub account during one-click deploy
2. Go to **Actions** → **Sync Upstream**
3. Click **Run workflow**, keep the upstream branch set to the default `main`, and start a new run
4. Wait for synchronization and Cloudflare's automatic deployment to finish, then refresh the app

The workflow automatically preserves your repository's Worker name, KV bindings, and common deployment settings, and redeploys **the same Worker**. Existing workflow files in your repository are also preserved.

> **If Sync Upstream is missing**: One-click deploy does not copy `.github/workflows` when it imports the repository, so a new repository has no workflows and needs this entry before the first upgrade. Replace `OWNER/REPO` in the link below with your repository (for example `alice/2fa`) and open it in your browser. GitHub fills in the file name and contents; click **Commit changes**:
>
> ```text
> https://github.com/OWNER/REPO/new/main?filename=.github/workflows/sync-upstream.yml&value=%23%20Save%20as%20.github%2Fworkflows%2Fsync-upstream.yml%20in%20your%20repository.%0A%23%20The%20upgrade%20steps%20come%20from%20wuzf%2F2fa%2C%20so%20this%20file%20never%20needs%20updating.%0Aname%3A%20Sync%20Upstream%0A%0Aon%3A%0A%20%20workflow_dispatch%3A%0A%20%20%20%20inputs%3A%0A%20%20%20%20%20%20upstream_ref%3A%0A%20%20%20%20%20%20%20%20description%3A%20Upstream%20branch%20or%20tag%20to%20sync%0A%20%20%20%20%20%20%20%20required%3A%20false%0A%20%20%20%20%20%20%20%20default%3A%20main%0A%0Apermissions%3A%0A%20%20contents%3A%20write%0A%0Ajobs%3A%0A%20%20sync%3A%0A%20%20%20%20uses%3A%20wuzf%2F2fa%2F.github%2Fworkflows%2Fsync-upstream.yml%40main%0A%20%20%20%20with%3A%0A%20%20%20%20%20%20upstream_ref%3A%20%24%7B%7B%20inputs.upstream_ref%20%7D%7D%0A
> ```
>
> You can also create `.github/workflows/sync-upstream.yml` yourself and copy its contents from <https://github.com/wuzf/2fa/blob/main/.github/sync-upstream-entry.yml>. The entry is only a few lines; the upgrade steps come from upstream, so it never needs updating. Then follow the upgrade steps above.

> If a previous upgrade failed with `without workflows permission`, start a new **Sync Upstream** run using `main`. Older release tags lack the fix. See [upgrade troubleshooting](docs/DEPLOYMENT.md#升级故障排查) (Simplified Chinese).

Upgrading in place preserves Worker secrets, including `ENCRYPTION_KEY`. Keep your original key safe.

> **Rolling back** to a version before 1.11.0 requires a [command-line deployment](docs/DEPLOYMENT.md#回滚到-1110-之前的版本) because of a Durable Object migration. If you use HOTP and need a version before 1.8.0, [save your current counters](docs/DEPLOYMENT.md#回滚到-180-之前的版本) first. Both guides are in Simplified Chinese.

#### Checking the Merge Result

The `Sync Upstream` workflow is designed to always complete upgrades on **the same repository and the same Worker**. The workflow now automatically merges `wrangler.toml` and shows the diff with upstream in the summary, so you can confirm which values come from your local deployment config:

1. Check the `wrangler.toml` diff in the GitHub Actions run summary
2. Open `wrangler.toml` in your repository
3. Confirm that the Worker name, KV bindings, routes, and existing deployment settings are still correct
4. If you maintain very specific `wrangler.toml` configurations, make additional commits as needed

> If Cloudflare doesn't automatically start redeployment, go to the **Deployments** page and redeploy the latest commit of your current repository — do not delete and reinstall.

<a name="guide"></a>

## 📖 User Guide

### Adding Keys

Click the **+** button in the bottom right to add an account.

- **Scan QR Code** — Use your camera, upload a QR code image, paste a screenshot or drag an image into the dialog.
- **Add Manually** — Enter the service name and Base32 secret. Open the advanced settings to choose TOTP, HOTP, or Steam Guard and adjust the number of digits, period or algorithm.

### Daily Use

- Click a code to copy it.
- Open the **⋮** menu on a card to choose **QR Code**, **Copy URI**, **Copy Link**, **Edit** or **Delete**.
- Search by service or account name.
- Use **View & Sort** to group related accounts, switch to a flat list or sort by date or name. You can save the default view in **Preferences**.
- Choose light, dark or system mode under **Settings → Preferences → Theme**.

<a name="bulk-import"></a>

### Batch Import

Choose **+ → Batch Import** and upload a file or paste the exported text.

**Compatible Formats:**

| Source                 | Format                                                                         |
| ---------------------- | ------------------------------------------------------------------------------ |
| Universal              | `otpauth://` URI text (TXT), JSON, CSV, HTML (plaintext or password-encrypted) |
| Google Authenticator   | Migration QR code (`otpauth-migration://`)                                     |
| Aegis                  | JSON export file                                                               |
| 2FAS                   | `.2fas` export file                                                            |
| Bitwarden              | JSON or Authenticator CSV export                                               |
| LastPass Authenticator | JSON export file                                                               |
| andOTP                 | JSON export file                                                               |
| Ente Auth              | Export file                                                                    |
| Watt Toolkit (Steam++) | `.mpo` (password-protected or older unprotected), `.mafile`                    |

<a name="bulk-export"></a>

### Batch Export

Choose **+ → Batch Export** to save a TXT, JSON, CSV, HTML or third-party authenticator file, or generate a migration QR code that Google Authenticator can scan. Exports stay plaintext by default for easy migration; enable the optional password encryption checkbox (`AES-256-GCM + PBKDF2-SHA256`) to protect any exported file (including backup exports) and decrypt or download the original file on import.
Standard TXT / JSON / CSV / HTML exports prefer the unified backend format while online, and automatically fall back to a compatible local export when offline or when the request body is too large.

### Backup & Restore

The app backs up your accounts when data changes and checks daily for updates. It keeps the latest 100 backups by default. **Default Export & Backup Format** determines the file extension for new local and remote backups.

Open **+ → Backup & Restore** to preview, restore or export a backup. You can also upload a backup file downloaded from WebDAV, S3, OneDrive or Google Drive.

#### Remote Backup

Supports syncing backups to remote storage, automatically pushing on data changes, with multiple backup targets configurable:

- **WebDAV** — Supports standard WebDAV protocol cloud drives or self-hosted services (⚠️ Does not support Cloudflare-proxied services like Nutstore/jianguoyun, which trigger 520 loop errors)
- **S3-Compatible Storage** — Supports AWS S3, Cloudflare R2, MinIO, Alibaba Cloud OSS, and other S3-compatible services
- **OneDrive** — After Microsoft OAuth authorization, backups are written into a subfolder inside the app-specific OneDrive folder
- **Google Drive** — After Google OAuth authorization, backups are written into the configured Google Drive folder

Add and manage remote backup targets in **Settings → Sync**.

Remote backups store the same backup content generated by the app. If `ENCRYPTION_KEY` was configured when the backup was created, the remote file is encrypted ciphertext too; restoring it requires keeping the same `ENCRYPTION_KEY` in the Worker.

See the [Cloud Drive Setup guide](docs/CLOUD_DRIVE_SETUP.md) (Simplified Chinese).

### Settings

Open **+ → Settings** to manage your account and preferences.

- **Change Password** — Update the admin password.
- **Theme** — Choose light, dark or system mode.
- **OTP Transition Animation** — Choose a transition or disable animation.
- **Session Expiry** — Choose how long you stay signed in.
- **Default Export & Backup Format** — Set the default format for exports and new backups.
- **Max Backup Retention** — Set how many backups to keep.
- **Sync** — Configure remote backup destinations.
- **Log Out** — Clear the local cache and end your session. If the server is unreachable, the app signs you out locally.

### Themes

Click the floating button → **⚙️ Settings → Appearance and themes**:

- **Change theme** — Choose the official default theme or a community theme, preview it on the right, and click **Apply appearance** to use it
- **Import theme** — Install a theme ZIP you built, or add your own theme catalog
- **Make a theme** — Use v1 to change only colors and layout without JavaScript. Use v2 to design the whole interface, starting from the [theme template](https://github.com/wuzf/2fa-theme-template). See [Custom Themes](docs/THEMES.md) (Simplified Chinese)

If a theme makes the page unusable, open `https://your-domain/?safeMode=1` to turn themes off temporarily.

### Install as Mobile App (PWA)

- **iOS**: Open in Safari → Share button → Add to Home Screen
- **Android**: Open in Chrome → Menu (⋮) → Add to Home Screen

Open the installed app once while online so it can prepare your offline data.

### Chrome / Edge / Firefox TOTP Filling

Click the extension to select an account. For a previously bound account, press `Ctrl+Shift+U` (`Command+Shift+U` on macOS). On sites you approve, the extension can fill a single field or six or eight separate digit fields. If several accounts match, you can choose one. The form stays open for you to submit. Steam Guard codes are 5 characters and can be viewed and copied in the extension, but are not autofilled.

After signing in to the 2FA instance in the same browser profile and granting instance access, you can close the instance tab. By default, the extension reads secrets through the valid session and computes codes in background memory for each task; sign in again when the session expires. Explicitly enabling offline use saves an independent local secret cache so codes remain available without a network connection or an open instance tab. The cache has no additional password encryption. Authorized extension code can read the entire secret list, but seeds are never sent to the popup or target site. Open Shadow DOM and same-origin iframe fields are supported; HOTP, cross-origin iframes, closed Shadow DOM, and private browsing are not supported.

The [installation guide](docs/BROWSER_EXTENSION.md) and privacy policies for [Chrome and Edge](extension/PRIVACY.md) and [Firefox](extension/PRIVACY_FIREFOX.md) are available in Simplified Chinese.

### 🤖 AI Agent & Native MCP Server

Create revocable least-privilege Agent Tokens (`2fa_at_*`) under **Settings → Agent / API**. By default, tokens are read-only for TOTP / Steam codes and never expose raw Base32 seeds. Five opt-in switches (`allowHotpAdvance`, `allowAccountWrite`, `allowAccountImportBackup`, `allowSecretRead`, `allowTokenManage`) can be enabled per token to unlock up to 17 MCP tools and REST management endpoints.

**Claude Code (`~/.claude.json`):**

```json
{
	"mcpServers": {
		"2fa-manager": {
			"type": "http",
			"url": "https://your-2fa.example.com/mcp",
			"headers": { "Authorization": "Bearer YOUR_2FA_AGENT_TOKEN" }
		}
	}
}
```

**Codex (`~/.codex/config.toml`):**

```toml
[mcp_servers.2fa-manager]
url = "https://your-2fa.example.com/mcp"

[mcp_servers.2fa-manager.http_headers]
Authorization = "Bearer YOUR_2FA_AGENT_TOKEN"
```

**Gemini / Antigravity (`~/.gemini/config/mcp_config.json`):**

```json
{
	"mcpServers": {
		"2fa-manager": {
			"serverUrl": "https://your-2fa.example.com/mcp",
			"headers": { "Authorization": "Bearer YOUR_2FA_AGENT_TOKEN" }
		}
	}
}
```

**Grok (`~/.grok/config.toml`):**

```toml
[mcp_servers.2fa-manager]
url = "https://your-2fa.example.com/mcp"
headers = { "Authorization" = "Bearer YOUR_2FA_AGENT_TOKEN" }
```

The web UI also exposes `/?q=` URL search, machine-readable `data-otp-*` attributes, read-only `window.__2FA_AGENT__`, and WebMCP while signed in online; the browser extension supports **Agent Token mode** (IndexedDB-isolated) and a local unattended Agent build (`npm run build:extension:agent`). See the full [AI Agent Integration Guide](docs/AGENT_INTEGRATION.md) (Simplified Chinese).

<a name="security"></a>

## 🔒 Security

[**Data storage and recovery**](.github/SECURITY.md#storage-en)

- **Password** — The Worker stores a salted PBKDF2-SHA256 hash with 100,000 iterations. Session tokens use HttpOnly, Secure, SameSite=Strict cookies.
- **Encryption at rest** — With `ENCRYPTION_KEY` set, the Worker encrypts stored account secrets, remote backup credentials and new backups with AES-256-GCM. Ordinary exports and existing plaintext files remain unencrypted. Without a key, account secrets are stored in plaintext.
- **Transport** — Use HTTPS for your deployment.
- **Privacy** — The web app generates codes on your device. The public OTP API receives the secret in the request URL.
- **Session Expiry** — Sessions last 30 days by default. You can change this in settings. Active sessions renew automatically when fewer than seven days remain.

## 🔗 Public OTP API

Anyone with an OTP URL can generate codes from its secret. Use sample data when testing and keep real URLs out of logs, screenshots and public posts.

These URLs work without signing in.

```
https://your-worker.workers.dev/otp/YOUR_SECRET_KEY
https://your-worker.workers.dev/otp/YOUR_SECRET_KEY?digits=8&period=60
https://your-worker.workers.dev/otp/YOUR_SECRET_KEY?type=hotp&counter=5
```

Parameters: `type` (totp/hotp/steam), `digits` (6/8; fixed at 5 for Steam), `period` (30/60/120; fixed at 30 for Steam), `algorithm` (sha1/sha256/sha512; fixed at sha1 for Steam), `counter` (for HOTP)

TOTP pages show both the current and next codes, each available to copy, and update in place when the period ends. HOTP pages use the counter specified in the link; copying does not advance it.

## 📚 More Documentation

The detailed guides below are in Simplified Chinese. For instructions in English, see [Quick Deployment](#quick-deployment), the [User Guide](#guide) and [Data storage and recovery](.github/SECURITY.md#storage-en).

| Document                                          | Description                                                  |
| ------------------------------------------------- | ------------------------------------------------------------ |
| [Deployment Guide](docs/DEPLOYMENT.md)            | Manual deployment, KV config, Secrets                        |
| [Cloud Drive Setup](docs/CLOUD_DRIVE_SETUP.md)    | OneDrive / Google Drive setup steps                          |
| [API Reference](docs/API_REFERENCE.md)            | Complete API endpoint documentation                          |
| [AI Agent & MCP Guide](docs/AGENT_INTEGRATION.md) | Native MCP Server, Agent Tokens, REST API & extension mode   |
| [Architecture](docs/ARCHITECTURE.md)              | System architecture & technical design                       |
| [Development Guide](docs/DEVELOPMENT.md)          | Local development, testing, code style                       |
| [PWA Guide](docs/PWA_GUIDE.md)                    | PWA installation & offline features                          |
| [Browser Extension](docs/BROWSER_EXTENSION.md)    | Chrome / Edge / Firefox installation, usage, and permissions |
| [Custom Themes](docs/THEMES.md)                   | Installing, switching and making themes                      |
| [Theme SDK](docs/THEME_APP_SDK.md)                | Interfaces, packaging and checks for full frontend themes    |

## 🤝 Contributing

[Report an issue](https://github.com/wuzf/2fa/issues) or [open a pull request](https://github.com/wuzf/2fa/pulls). The [development guide](docs/DEVELOPMENT.md) covers local setup and testing.

## 📄 License

[MIT License](LICENSE)

## 🌟 Star History

<p align="center">
  <a href="https://github.com/wuzf/2fa/tree/star-history">
    <img alt="Star History Chart" src="https://raw.githubusercontent.com/wuzf/2fa/refs/heads/star-history/star-history.svg" />
  </a>
</p>

---

<div align="center">

**If 2FA helps you, give the project a star on [GitHub](https://github.com/wuzf/2fa).**

Made with ❤️ by [wuzf](https://github.com/wuzf)

</div>

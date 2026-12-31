# 🔐 2FA

在自己的 Cloudflare Workers 上架設開源全端兩步驟驗證器（Web 端 + 瀏覽器擴充功能 + AI Agent）。電腦上用擴充功能自動填入驗證碼，手機離線也能查看，並原生內建遠端 Streamable HTTP MCP Server 與 REST API，讓 AI Agent 透過可撤銷的最小權限 Token 按需取碼且預設不暴露原始金鑰。

**[一鍵部署](https://deploy.workers.cloudflare.com/?url=https://github.com/wuzf/2fa) · [線上體驗](https://2fa-dev.wzf.workers.dev) · [使用指南](#guide) · [線上體驗主題](https://2fa-themes.pages.dev/)**

示範密碼 `2fa-Demo.` · 請勿在示範網站輸入真實金鑰。

![桌面版預設主題與手機版 Cupertino 深色主題](../images/overview.webp)

![Version](https://img.shields.io/github/package-json/v/wuzf/2fa?label=version)
![License](https://img.shields.io/badge/license-MIT-green)
![Platform](https://img.shields.io/badge/platform-Cloudflare%20Workers-orange)

<!-- README_LANGUAGE_NAV_START -->

[English](../../README.md) · [简体中文](../zh-CN/README.md) · **[繁體中文](README.md)** · [日本語](../ja/README.md) · [한국어](../ko/README.md) ·
[Deutsch](../de/README.md) · [Français](../fr/README.md) · [Español](../es/README.md) · [Português (Brasil)](../pt-BR/README.md) · [Italiano](../it/README.md) ·
[Русский](../ru/README.md) · [Türkçe](../tr/README.md) · [Bahasa Indonesia](../id/README.md) · [Tiếng Việt](../vi/README.md) · [ไทย](../th/README.md)

<!-- README_LANGUAGE_NAV_END -->

<a name="community-themes"></a>

## 主題預覽

|                                           [Cupertino](https://github.com/wuzf/2fa-theme-cupertino)                                            |                                          [Linear Slate](https://github.com/wuzf/2fa-theme-linear)                                          |                                             [Glassmorphism](https://github.com/wuzf/2fa-theme-glassmorphism)                                              |
| :-------------------------------------------------------------------------------------------------------------------------------------------: | :----------------------------------------------------------------------------------------------------------------------------------------: | :-------------------------------------------------------------------------------------------------------------------------------------------------------: |
| [![Cupertino](https://raw.githubusercontent.com/wuzf/2fa-theme-cupertino/main/preview.webp)](https://2fa-themes.pages.dev/#cupertino-for-2fa) | [![Linear Slate](https://raw.githubusercontent.com/wuzf/2fa-theme-linear/main/preview.webp)](https://2fa-themes.pages.dev/#linear-for-2fa) | [![Glassmorphism](https://raw.githubusercontent.com/wuzf/2fa-theme-glassmorphism/main/preview.webp)](https://2fa-themes.pages.dev/#glassmorphism-for-2fa) |

|                                         [Pixel](https://github.com/wuzf/2fa-theme-pixel)                                          |                                           [Neon Vault](https://github.com/wuzf/2fa-theme-cyberpunk)                                            |                                          [Sketch](https://github.com/wuzf/2fa-theme-sketch)                                          |
| :-------------------------------------------------------------------------------------------------------------------------------: | :--------------------------------------------------------------------------------------------------------------------------------------------: | :----------------------------------------------------------------------------------------------------------------------------------: |
| [![Pixel](https://raw.githubusercontent.com/wuzf/2fa-theme-pixel/main/preview.webp)](https://2fa-themes.pages.dev/#pixel-for-2fa) | [![Neon Vault](https://raw.githubusercontent.com/wuzf/2fa-theme-cyberpunk/main/preview.webp)](https://2fa-themes.pages.dev/#cyberpunk-for-2fa) | [![Sketch](https://raw.githubusercontent.com/wuzf/2fa-theme-sketch/main/preview.webp)](https://2fa-themes.pages.dev/#sketch-for-2fa) |

以上是部分社群主題，全部主題見 [社群主題目錄](https://github.com/wuzf/2fa-theme-mytheme)。

## 主要特色

- TOTP/HOTP 驗證碼自動產生 · QR Code 掃描/圖片識別/貼上截圖/拖曳圖片新增金鑰
- 從 Google Authenticator、Aegis、2FAS、Bitwarden 等應用程式批次匯入 · 多格式匯出（TXT/JSON/CSV/HTML/Google 轉移 QR Code）
- 自動備份與還原 · WebDAV/S3/OneDrive/Google Drive 遠端備份同步
- 原生 AI Agent 與 MCP Server（`POST /mcp`，協議 `2025-03-26`）· 最小權限可撤銷 Agent Token（5 項選配權限開關）、REST API 與擴充功能 Agent Token 模式

網頁、瀏覽器擴充功能、初始設定、公開 OTP 頁面、API 提示與備份文件統一支援：簡體中文、繁體中文、English、日本語、한국어、Deutsch、Français、Español、Português (Brasil)、Italiano、Русский、Türkçe、Bahasa Indonesia、Tiếng Việt、ไทย。介面可依瀏覽器自動判定或手動選擇，未支援的瀏覽器語言使用英文；不同語言匯出的 CSV/HTML 備份可互相匯入。

## 🧩 瀏覽器擴充功能

安裝 2FA 驗證助手：**[Chrome Web Store](https://chromewebstore.google.com/detail/2fa-%E9%AA%8C%E8%AF%81%E5%8A%A9%E6%89%8B/lifeiloiefdlbohelpjajdbopeocalhl)** · **[Microsoft Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/kmchncmoddhdlbpfoejeahdjhieghklm)** · **[Firefox Add-ons](https://addons.mozilla.org/zh-CN/firefox/addon/2fa-%E9%AA%8C%E8%AF%81%E5%8A%A9%E6%89%8B/)**。

請使用對應瀏覽器開啟安裝連結。安裝後，在擴充功能設定中填寫自己的 2FA 實例網址，並在同一瀏覽器中登入實例，即可查看、複製及填入 TOTP 驗證碼；自動填入按網站授權，可在首次填入時一併啟用。擴充功能需搭配已部署的本專案使用，介面支援上述 15 種語言。Firefox 桌面版與 Android 版均要求 153 及以上版本，並使用一般分頁；不支援桌面容器分頁及兩端的隱私分頁。Firefox 附加元件商店自 1.2.0 版起支援 Android，尚未完成 Firefox Android 實機驗證。Firefox Android 不提供擴充功能快捷鍵。Edge Android 已有使用者實測可用。

[安裝與使用指南](../BROWSER_EXTENSION.md) · [Chrome / Edge 隱私權政策](../../extension/PRIVACY.md) · [Firefox 隱私權政策](../../extension/PRIVACY_FIREFOX.md)（簡體中文）

## 📸 截圖預覽

|                   桌面端                    |                   平板端                   |                   手機端                   |
| :-----------------------------------------: | :----------------------------------------: | :----------------------------------------: |
| ![桌面端](../images/screenshot-desktop.png) | ![平板端](../images/screenshot-tablet.png) | ![手機端](../images/screenshot-mobile.png) |

## 🚀 快速部署

### 一鍵部署（推薦）

[![Deploy to Cloudflare Workers](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/wuzf/2fa)

> 推薦一鍵部署；所有使用者統一透過 **Sync Upstream** 原地升級，請勿透過刪除 Worker、刪除儲存庫或重新安裝的方式升級。

1. 點選上方按鈕，使用 GitHub 登入並授權
2. 登入 Cloudflare 帳戶，點選 **Deploy** 等待部署完成（KV 儲存自動建立）
3. 開啟 Cloudflare 提供的 Workers 連結，**設定管理密碼**即可開始使用

> Git 自動建置會直接使用儲存庫中的 `wrangler.toml` 部署；目前設定已顯式宣告 `SECRETS_KV`，Wrangler 會在首次部署時自動建立所需 KV，並在後續部署中繼續沿用目前 Worker 已綁定的資源。
> 若你在 Cloudflare Dashboard 中手動設定 Git 建置指令，**部署指令請使用 `npm run deploy`，請勿直接輸入 `npx wrangler deploy`**，以保留專案中的版本注入流程，並與儲存庫預設部署入口維持一致。

#### 推薦：啟用資料加密

部署後，在 **Cloudflare Dashboard → Worker → Settings → Variables** 中新增 Secret `ENCRYPTION_KEY`：

```bash
# 產生加密金鑰（任選一種）
openssl rand -base64 32
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

> `ENCRYPTION_KEY` 是解密現有資料的主金鑰。**強烈建議設定**，前提是請務必將原始數值立即儲存至密碼管理器、離線備份或其他安全位置。
>
> 若你無法確保妥善保管原始數值，**寧可暫時不設定，也切勿在設定後遺失**：
>
> - 設定後：金鑰列表、自動備份、WebDAV/S3/OneDrive/Google Drive 憑證皆會加密儲存
> - 遺失後：Cloudflare 不會再次顯示原值，已有的加密資料與加密備份將無法讀取或復原
> - 目前程式行為：偵測到已有加密資料但缺少 `ENCRYPTION_KEY` 時，會直接鎖定讀取與修改，避免意外覆蓋舊資料

#### 版本更新

一鍵部署產生的是獨立儲存庫（非 Fork），升級統一使用 **Sync Upstream** 工作流程原地完成。

> ⚠️ **升級前務必先備份資料**：在執行版本更新前，請先透過 **批次匯出** 或 **還原配置 → 匯出備份** 將目前資料匯出至本機，以防操作失敗導致資料遺失。

1. 開啟一鍵部署時在你 GitHub 上產生的 2fa 儲存庫
2. 進入 **Actions** → **Sync Upstream**
3. 點選 **Run workflow**，上游分支維持預設的 `main`，發起一次新執行
4. 等待同步完成及 Cloudflare 自動部署，完成後重新整理應用程式即可

工作流程會自動保留你目前儲存庫裡的 Worker 名稱、KV 綁定與常見部署設定，並重新部署**同一個 Worker**。儲存庫中已有的工作流程檔案也會一併保留。

> **沒有 Sync Upstream 入口時**：一鍵部署匯入儲存庫時不會複製 `.github/workflows`，所以新建立的儲存庫裡沒有這個工作流程，第一次升級前要先補上。把下面連結裡的 `OWNER/REPO` 換成你的儲存庫（例如 `alice/2fa`）後在瀏覽器開啟，GitHub 會填好檔名和內容，點選 **Commit changes** 即可：
>
> ```text
> https://github.com/OWNER/REPO/new/main?filename=.github/workflows/sync-upstream.yml&value=%23%20Save%20as%20.github%2Fworkflows%2Fsync-upstream.yml%20in%20your%20repository.%0A%23%20The%20upgrade%20steps%20come%20from%20wuzf%2F2fa%2C%20so%20this%20file%20never%20needs%20updating.%0Aname%3A%20Sync%20Upstream%0A%0Aon%3A%0A%20%20workflow_dispatch%3A%0A%20%20%20%20inputs%3A%0A%20%20%20%20%20%20upstream_ref%3A%0A%20%20%20%20%20%20%20%20description%3A%20Upstream%20branch%20or%20tag%20to%20sync%0A%20%20%20%20%20%20%20%20required%3A%20false%0A%20%20%20%20%20%20%20%20default%3A%20main%0A%0Apermissions%3A%0A%20%20contents%3A%20write%0A%0Ajobs%3A%0A%20%20sync%3A%0A%20%20%20%20uses%3A%20wuzf%2F2fa%2F.github%2Fworkflows%2Fsync-upstream.yml%40main%0A%20%20%20%20with%3A%0A%20%20%20%20%20%20upstream_ref%3A%20%24%7B%7B%20inputs.upstream_ref%20%7D%7D%0A
> ```
>
> 也可以手動新增 `.github/workflows/sync-upstream.yml`，內容複製自 <https://github.com/wuzf/2fa/blob/main/.github/sync-upstream-entry.yml>。這個入口只有十幾行，升級步驟由上游提供，以後不必再更新它。之後依照上面步驟升級。

---

<a name="guide"></a>

## 📖 使用指南

### 新增金鑰

點選右下角 **➕** 懸浮按鈕：

- **掃描 QR Code** — 相機掃描 2FA QR Code，自動填入
- **選擇圖片** — 上傳 QR Code 截圖，自動識別
- **貼上截圖** — Ctrl+V 貼上剪貼簿中的 QR Code 截圖（適合無相機的 PC 使用者）
- **拖曳圖片** — 直接將 QR Code 圖片拖入彈出視窗，自動識別
- **手動新增** — 輸入服務名稱與 Base32 金鑰（可展開進階設定調整位數/週期/演算法）

### 日常使用

- **複製驗證碼**：直接點選驗證碼數字
- **管理金鑰**：點選卡片右上角 **⋯** → 檢視 QR Code / 複製 URI / 複製網頁連結 / 編輯 / 刪除
- **搜尋**：頂部搜尋框依服務名稱或帳號即時搜尋
- **智慧聚合**：預設依服務系列自動分組，同一服務的多個帳號彙整在一起，亦可切換為全平鋪；重新整理後的預設顯示方式可在偏好設定中固定
- **排序**：依新增時間或名稱排序
- **多國語言**：懸浮按鈕 → **設定 → 偏好設定 → 顯示語言**，支援上述 15 種語言或跟隨瀏覽器
- **主題**：懸浮按鈕 → **設定 → 偏好設定 → 主題模式**，選擇淺色、深色或跟隨系統

### 批次匯入

點選懸浮按鈕 → **📥 批次匯入**，支援檔案匯入或文字貼上。

**相容格式：**

| 來源                   | 格式                                    |
| ---------------------- | --------------------------------------- |
| 通用                   | `otpauth://` URI 文字（TXT）、CSV、HTML |
| Google Authenticator   | 轉移 QR Code（`otpauth-migration://`）  |
| Aegis                  | JSON 匯出檔案                           |
| 2FAS                   | `.2fas` 匯出檔案                        |
| Bitwarden              | JSON、Authenticator CSV 匯出檔案        |
| LastPass Authenticator | JSON 匯出檔案                           |
| andOTP                 | JSON 匯出檔案                           |
| Ente Auth              | 匯出檔案                                |

### 批次匯出

點選懸浮按鈕 → **📤 批次匯出**，支援 TXT、JSON、CSV、HTML 格式，以及產生 **Google Authenticator 轉移 QR Code**（可直接掃碼匯入）。
標準 TXT / JSON / CSV / HTML 匯出在連線時優先使用統一後端格式；離線或請求內容過大時會自動降級至本機相容匯出，持續保證 PWA 可用性。

### 備份與還原

系統自動備份（資料異動後自動觸發 + 每日定時檢查），保留最近 100 份備份（可在設定中調整）。
新建立的備份檔案格式會跟隨 **設定 → 預設匯出格式**；遠端自動備份亦會使用相同的副檔名（`txt` / `json` / `csv` / `html`）。

點選懸浮按鈕 → **🔄 還原配置** 檢視備份清單、預覽內容、還原或匯出；亦可上傳從 WebDAV/S3/OneDrive/Google Drive 下載的 `backup_*.(txt|json|csv|html)` 檔案進行預覽與復原。

#### 遠端備份

支援將備份同步至遠端儲存空間，資料異動時自動推送，可設定多個備份目標：

- **WebDAV** — 支援標準 WebDAV 協定的雲端硬碟或自建服務
- **S3 相容儲存** — 支援 AWS S3、Cloudflare R2、MinIO、阿里雲 OSS 等 S3 相容服務
- **OneDrive** — 透過 Microsoft OAuth 授權後，將備份寫入 OneDrive 應用程式專用目錄下的子路徑
- **Google Drive** — 透過 Google OAuth 授權後，將備份寫入 Google Drive 指定目錄

在 **設定 → 同步設定** 中新增與管理遠端備份目標。

### 主題

點選懸浮按鈕 → **⚙️ 設定 → 外觀與主題**：

- **更換主題** — 選擇官方預設主題或社群主題，在右側預覽，點選 **套用外觀** 後生效
- **匯入主題** — 安裝自己做好的主題 ZIP，或新增自己的主題目錄
- **製作主題** — 只換配色和版面用 v1（不寫 JavaScript）；自行設計整個介面用 v2，從 [主題範本](https://github.com/wuzf/2fa-theme-template) 開始。詳見 [自訂主題](../THEMES.md) 與 [主題 SDK](../THEME_APP_SDK.md)（簡體中文）

主題導致頁面無法操作時，造訪 `https://你的網域/?safeMode=1` 暫時停用主題。

### 🤖 AI Agent 與原生 MCP Server

在管理頁面 **設定 → Agent / API** 建立可隨時撤銷的最小權限 Agent Token（`2fa_at_*`）。預設僅可唯讀取得 TOTP / Steam 驗證碼、不暴露原始金鑰種子；可依權杖獨立勾選 5 項選配開關（`allowHotpAdvance`、`allowAccountWrite`、`allowAccountImportBackup`、`allowSecretRead`、`allowTokenManage`），條件開放 3~17 個 MCP 工具與對應 REST 端點。

**Claude Code（`~/.claude.json`）：**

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

**Codex（`~/.codex/config.toml`）：**

```toml
[mcp_servers.2fa-manager]
url = "https://your-2fa.example.com/mcp"

[mcp_servers.2fa-manager.http_headers]
Authorization = "Bearer YOUR_2FA_AGENT_TOKEN"
```

**Gemini / Antigravity（`~/.gemini/config/mcp_config.json`）：**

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

**Grok（`~/.grok/config.toml`）：**

```toml
[mcp_servers.2fa-manager]
url = "https://your-2fa.example.com/mcp"
headers = { "Authorization" = "Bearer YOUR_2FA_AGENT_TOKEN" }
```

已登入網頁同時提供 `/?q=` 搜尋直達、`data-otp-*` 語意屬性、唯讀 `window.__2FA_AGENT__` 與 WebMCP；瀏覽器擴充功能支援商店版 **Agent Token 模式**與本機無人值守建置（`npm run build:extension:agent`）。完整說明見 [AI Agent 整合指南](../AGENT_INTEGRATION.md)（簡體中文）。

---

## 🔒 安全性

[**資料儲存與還原**](../../.github/SECURITY.md#storage-zh)

- **密碼**：PBKDF2-SHA256（100,000 次反覆運算）加鹽雜湊，JWT 儲存於 HttpOnly + Secure + SameSite=Strict Cookie 中
- **資料加密**：設定 `ENCRYPTION_KEY` 後所有金鑰、備份以及 WebDAV/S3/OneDrive/Google Drive 憑證皆使用 AES-GCM 256 位元加密；請務必妥善儲存原始金鑰，遺失後無法解密既有資料
- **傳輸**：全程 HTTPS，TLS 1.2+
- **隱私**：OTP 於用戶端本地運算產生，不蒐集使用資料，完全開源
- **登入有效期限**：預設 30 天，可在設定中自訂，活躍使用自動續期（剩餘 < 7 天時自動延長）

---

## 🔗 公開 OTP API

無需登入，透過 URL 直接產生驗證碼：

```
https://your-worker.workers.dev/otp/YOUR_SECRET_KEY
https://your-worker.workers.dev/otp/YOUR_SECRET_KEY?digits=8&period=60
https://your-worker.workers.dev/otp/YOUR_SECRET_KEY?type=hotp&counter=5
```

參數：`type`（totp/hotp）、`digits`（6/8）、`period`（30/60/120）、`algorithm`（sha1/sha256/sha512）、`counter`（HOTP 專用）

TOTP 網頁同時顯示目前與下一期驗證碼，均可點選複製，到期後原地更新。HOTP 網頁顯示連結中指定計數器的驗證碼，複製不會推進計數器。

---

## 📄 授權條款

本專案採用 [MIT License](../../LICENSE) 開源授權。

如果 2FA 對你有幫助，歡迎在 [GitHub](https://github.com/wuzf/2fa) 上給顆星。

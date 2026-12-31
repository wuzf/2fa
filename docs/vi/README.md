# 🔐 2FA

Tự lưu trữ ứng dụng xác thực mã nguồn mở toàn diện (Web + tiện ích mở rộng trình duyệt + AI Agent) không cần máy chủ trên Cloudflare Workers. Tự động điền mã trong trình duyệt, xem mã ngoại tuyến trên điện thoại và kết nối AI Agent qua máy chủ MCP từ xa Streamable HTTP cùng REST API tích hợp sẵn với token đặc quyền tối thiểu có thể thu hồi, mặc định không lộ khóa bí mật gốc.

**[Triển khai một lần nhấp](https://deploy.workers.cloudflare.com/?url=https://github.com/wuzf/2fa) · [Dùng thử](https://2fa-dev.wzf.workers.dev) · [Hướng dẫn](#guide) · [Trải nghiệm giao diện trực tuyến](https://2fa-themes.pages.dev/)**

Mật khẩu dùng thử `2fa-Demo.` · Không nhập khóa bí mật thật trên trang dùng thử.

![Giao diện mặc định trên máy tính và giao diện Cupertino tối trên điện thoại](../images/overview.webp)

![Phiên bản](https://img.shields.io/github/package-json/v/wuzf/2fa?label=version)
![Giấy phép](https://img.shields.io/badge/license-MIT-green)
![Nền tảng](https://img.shields.io/badge/platform-Cloudflare%20Workers-orange)

<!-- README_LANGUAGE_NAV_START -->

[English](../../README.md) · [简体中文](../zh-CN/README.md) · [繁體中文](../zh-TW/README.md) · [日本語](../ja/README.md) · [한국어](../ko/README.md) ·
[Deutsch](../de/README.md) · [Français](../fr/README.md) · [Español](../es/README.md) · [Português (Brasil)](../pt-BR/README.md) · [Italiano](../it/README.md) ·
[Русский](../ru/README.md) · [Türkçe](../tr/README.md) · [Bahasa Indonesia](../id/README.md) · **[Tiếng Việt](README.md)** · [ไทย](../th/README.md)

<!-- README_LANGUAGE_NAV_END -->

<a name="community-themes"></a>

## Giao diện

|                                           [Cupertino](https://github.com/wuzf/2fa-theme-cupertino)                                            |                                          [Linear Slate](https://github.com/wuzf/2fa-theme-linear)                                          |                                             [Glassmorphism](https://github.com/wuzf/2fa-theme-glassmorphism)                                              |
| :-------------------------------------------------------------------------------------------------------------------------------------------: | :----------------------------------------------------------------------------------------------------------------------------------------: | :-------------------------------------------------------------------------------------------------------------------------------------------------------: |
| [![Cupertino](https://raw.githubusercontent.com/wuzf/2fa-theme-cupertino/main/preview.webp)](https://2fa-themes.pages.dev/#cupertino-for-2fa) | [![Linear Slate](https://raw.githubusercontent.com/wuzf/2fa-theme-linear/main/preview.webp)](https://2fa-themes.pages.dev/#linear-for-2fa) | [![Glassmorphism](https://raw.githubusercontent.com/wuzf/2fa-theme-glassmorphism/main/preview.webp)](https://2fa-themes.pages.dev/#glassmorphism-for-2fa) |

|                                         [Pixel](https://github.com/wuzf/2fa-theme-pixel)                                          |                                           [Neon Vault](https://github.com/wuzf/2fa-theme-cyberpunk)                                            |                                          [Sketch](https://github.com/wuzf/2fa-theme-sketch)                                          |
| :-------------------------------------------------------------------------------------------------------------------------------: | :--------------------------------------------------------------------------------------------------------------------------------------------: | :----------------------------------------------------------------------------------------------------------------------------------: |
| [![Pixel](https://raw.githubusercontent.com/wuzf/2fa-theme-pixel/main/preview.webp)](https://2fa-themes.pages.dev/#pixel-for-2fa) | [![Neon Vault](https://raw.githubusercontent.com/wuzf/2fa-theme-cyberpunk/main/preview.webp)](https://2fa-themes.pages.dev/#cyberpunk-for-2fa) | [![Sketch](https://raw.githubusercontent.com/wuzf/2fa-theme-sketch/main/preview.webp)](https://2fa-themes.pages.dev/#sketch-for-2fa) |

Đây chỉ là một vài chủ đề cộng đồng; xem tất cả trong [danh mục chủ đề cộng đồng](https://github.com/wuzf/2fa-theme-mytheme).

## Tính năng chính

- Tự động tạo mã TOTP/HOTP · Thêm khóa bằng cách quét mã QR, nhận diện hình ảnh, dán ảnh chụp màn hình hoặc kéo thả ảnh
- Nhập hàng loạt từ Google Authenticator, Aegis, 2FAS, Bitwarden và các ứng dụng khác · Xuất nhiều định dạng (TXT/JSON/CSV/HTML/mã QR di chuyển của Google)
- Tự động sao lưu và khôi phục · Đồng bộ bản sao lưu từ xa qua WebDAV/S3/OneDrive/Google Drive
- Máy chủ MCP tích hợp & hỗ trợ AI Agent (`POST /mcp`, giao thức `2025-03-26`) · Agent Token quyền tối thiểu có thể thu hồi (5 công tắc quyền tùy chọn), REST API và chế độ Agent Token trên tiện ích mở rộng

Ứng dụng web, tiện ích trình duyệt, thiết lập ban đầu, trang OTP công khai, thông báo API và tài liệu sao lưu hỗ trợ tiếng Trung giản thể, tiếng Trung phồn thể, tiếng Anh, tiếng Nhật, tiếng Hàn, tiếng Đức, tiếng Pháp, tiếng Tây Ban Nha, tiếng Bồ Đào Nha (Brazil), tiếng Ý, tiếng Nga, tiếng Thổ Nhĩ Kỳ, tiếng Indonesia, tiếng Việt và tiếng Thái. Giao diện dùng ngôn ngữ của trình duyệt hoặc lựa chọn thủ công; nếu ngôn ngữ trình duyệt không được hỗ trợ thì dùng tiếng Anh. Có thể nhập bản sao lưu CSV/HTML giữa các ngôn ngữ giao diện khác nhau.

## 🧩 Tiện ích trình duyệt

Cài đặt 2FA Verification Assistant: **[Chrome Web Store](https://chromewebstore.google.com/detail/2fa-%E9%AA%8C%E8%AF%81%E5%8A%A9%E6%89%8B/lifeiloiefdlbohelpjajdbopeocalhl)** · **[Microsoft Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/kmchncmoddhdlbpfoejeahdjhieghklm)** · **[Firefox Add-ons](https://addons.mozilla.org/zh-CN/firefox/addon/2fa-%E9%AA%8C%E8%AF%81%E5%8A%A9%E6%89%8B/)**.

Mở liên kết cài đặt trong trình duyệt tương ứng. Sau khi cài đặt, nhập URL của hệ thống 2FA do bạn tự triển khai vào phần cài đặt tiện ích và đăng nhập vào hệ thống đó trong cùng trình duyệt để xem, sao chép và điền mã TOTP. Tự động điền yêu cầu cấp quyền cho từng trang web; bạn có thể cấp quyền ngay lần đầu điền mã trên trang web đó. Tiện ích cần một hệ thống đã triển khai từ dự án này và giao diện hỗ trợ 15 ngôn ngữ nêu trên. Firefox trên máy tính và Android đều yêu cầu phiên bản 153 trở lên và tab thông thường; không hỗ trợ tab vùng chứa trên máy tính hoặc tab riêng tư trên cả hai nền tảng. Firefox cho Android được hỗ trợ từ phiên bản 1.2.0 trên cửa hàng tiện ích, nhưng chưa được kiểm chứng trên thiết bị thật. Firefox cho Android không cung cấp phím tắt cho tiện ích mở rộng.

[Hướng dẫn cài đặt và sử dụng](../BROWSER_EXTENSION.md) · [Chính sách quyền riêng tư Chrome / Edge](../../extension/PRIVACY.md) · [Chính sách quyền riêng tư Firefox](../../extension/PRIVACY_FIREFOX.md) (tiếng Trung)

## 📸 Ảnh chụp màn hình

|                   Máy tính                    |                   Máy tính bảng                   |                   Điện thoại                   |
| :-------------------------------------------: | :-----------------------------------------------: | :--------------------------------------------: |
| ![Máy tính](../images/screenshot-desktop.png) | ![Máy tính bảng](../images/screenshot-tablet.png) | ![Điện thoại](../images/screenshot-mobile.png) |

## 🚀 Triển khai nhanh

### Triển khai bằng một lần nhấp (khuyến nghị)

[![Triển khai lên Cloudflare Workers](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/wuzf/2fa)

> Khuyến nghị triển khai bằng một lần nhấp. Tất cả người dùng nên nâng cấp tại chỗ bằng quy trình **Sync Upstream**. Không nâng cấp bằng cách xóa Worker, xóa kho mã hoặc cài đặt lại.

1. Nhấp vào nút bên trên, đăng nhập bằng GitHub và cấp quyền
2. Đăng nhập tài khoản Cloudflare, nhấp **Deploy** và chờ triển khai hoàn tất (bộ lưu trữ KV được tạo tự động)
3. Mở URL Workers do Cloudflare cung cấp, **đặt mật khẩu quản trị** và bắt đầu sử dụng

> Quá trình dựng tự động từ Git sử dụng trực tiếp `wrangler.toml` trong kho mã. Cấu hình hiện tại khai báo rõ `SECRETS_KV`; Wrangler sẽ tự động tạo KV cần thiết trong lần triển khai đầu tiên và tiếp tục dùng tài nguyên đã liên kết với Worker hiện tại trong những lần triển khai tiếp theo.
> Nếu bạn tự cấu hình lệnh dựng Git trong Cloudflare Dashboard, **hãy dùng `npm run deploy` làm lệnh triển khai thay vì chạy trực tiếp `npx wrangler deploy`**, để giữ nguyên quy trình chèn thông tin phiên bản và nhất quán với điểm vào triển khai mặc định của kho mã.

#### Khuyến nghị: Bật mã hóa dữ liệu

Sau khi triển khai, thêm Secret `ENCRYPTION_KEY` trong **Cloudflare Dashboard → Worker → Settings → Variables**:

```bash
# Tạo khóa mã hóa (chọn một cách)
openssl rand -base64 32
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

> `ENCRYPTION_KEY` là khóa chính để giải mã dữ liệu hiện có. **Khuyến nghị thiết lập**, với điều kiện bạn lưu ngay giá trị gốc vào trình quản lý mật khẩu, bản sao lưu ngoại tuyến hoặc một nơi an toàn khác.
>
> Nếu không thể bảo đảm đã lưu giá trị gốc, **thà không thiết lập còn hơn thiết lập rồi làm mất khóa**:
>
> - Sau khi thiết lập: Danh sách khóa bí mật, bản sao lưu tự động và thông tin xác thực WebDAV/S3/OneDrive/Google Drive đều được mã hóa
> - Nếu bị mất: Cloudflare sẽ không hiển thị lại giá trị gốc; không thể đọc hoặc khôi phục dữ liệu mã hóa và bản sao lưu mã hóa hiện có
> - Hành vi hiện tại: Khi phát hiện dữ liệu mã hóa nhưng thiếu `ENCRYPTION_KEY`, hệ thống khóa thao tác đọc và ghi để tránh vô tình ghi đè dữ liệu cũ

#### Cập nhật phiên bản

Triển khai bằng một lần nhấp tạo ra một kho mã độc lập (không phải Fork). Việc nâng cấp được thực hiện tại chỗ bằng quy trình **Sync Upstream**.

> ⚠️ **Luôn sao lưu dữ liệu trước khi nâng cấp**: Trước khi cập nhật phiên bản, hãy xuất dữ liệu hiện tại qua **Xuất hàng loạt** hoặc **Khôi phục cấu hình → Xuất bản sao lưu** để tránh mất dữ liệu nếu xảy ra lỗi.

1. Mở kho mã 2fa được tạo trong tài khoản GitHub của bạn khi triển khai bằng một lần nhấp
2. Vào **Actions** → **Sync Upstream**
3. Nhấp **Run workflow**, giữ nhánh nguồn ở giá trị mặc định `main` và bắt đầu một lượt chạy mới
4. Chờ đồng bộ và triển khai tự động của Cloudflare hoàn tất, sau đó tải lại ứng dụng

Quy trình tự động giữ nguyên tên Worker, liên kết KV và các cài đặt triển khai phổ biến trong kho mã của bạn, rồi triển khai lại **chính Worker đó**. Các tệp quy trình hiện có trong kho mã cũng được giữ nguyên.

> **Nếu không có Sync Upstream**: Triển khai một lần nhấp không sao chép `.github/workflows` khi nhập kho mã, nên kho mã mới tạo không có quy trình nào và cần thêm tệp khởi chạy này trước lần nâng cấp đầu tiên. Thay `OWNER/REPO` trong liên kết dưới đây bằng kho mã của bạn (ví dụ `alice/2fa`) rồi mở trong trình duyệt. GitHub sẽ điền sẵn tên và nội dung tệp; nhấn **Commit changes**:
>
> ```text
> https://github.com/OWNER/REPO/new/main?filename=.github/workflows/sync-upstream.yml&value=%23%20Save%20as%20.github%2Fworkflows%2Fsync-upstream.yml%20in%20your%20repository.%0A%23%20The%20upgrade%20steps%20come%20from%20wuzf%2F2fa%2C%20so%20this%20file%20never%20needs%20updating.%0Aname%3A%20Sync%20Upstream%0A%0Aon%3A%0A%20%20workflow_dispatch%3A%0A%20%20%20%20inputs%3A%0A%20%20%20%20%20%20upstream_ref%3A%0A%20%20%20%20%20%20%20%20description%3A%20Upstream%20branch%20or%20tag%20to%20sync%0A%20%20%20%20%20%20%20%20required%3A%20false%0A%20%20%20%20%20%20%20%20default%3A%20main%0A%0Apermissions%3A%0A%20%20contents%3A%20write%0A%0Ajobs%3A%0A%20%20sync%3A%0A%20%20%20%20uses%3A%20wuzf%2F2fa%2F.github%2Fworkflows%2Fsync-upstream.yml%40main%0A%20%20%20%20with%3A%0A%20%20%20%20%20%20upstream_ref%3A%20%24%7B%7B%20inputs.upstream_ref%20%7D%7D%0A
> ```
>
> Bạn cũng có thể tự tạo `.github/workflows/sync-upstream.yml` và sao chép nội dung từ <https://github.com/wuzf/2fa/blob/main/.github/sync-upstream-entry.yml>. Tệp này chỉ vài dòng; các bước nâng cấp lấy từ kho gốc nên không bao giờ cần cập nhật. Sau đó làm theo các bước nâng cấp bên trên.

> **Nếu lần nâng cấp trước thất bại với lỗi `without workflows permission`**: Sau khi bản sửa được đưa lên nhánh `main` của kho nguồn, các quy trình **Sync Upstream** hiện có bước tự động hợp nhất cấu hình triển khai có thể nâng cấp theo các bước bên trên mà không cần sửa YAML hoặc cấu hình PAT. Bắt đầu lượt chạy mới với `main`; các thẻ phát hành cũ không chứa bản sửa. Với trường hợp khác, xem [khắc phục sự cố nâng cấp](../DEPLOYMENT.md#升级故障排查) (tiếng Trung).

Cách này không ảnh hưởng đến Workers, liên kết KV hoặc Secrets hiện có. **Nếu đã thiết lập `ENCRYPTION_KEY`, bạn không cần nhập lại khi nâng cấp; nếu chưa thiết lập, bạn vẫn có thể dùng quy trình nâng cấp này.**

> ⚠️ `ENCRYPTION_KEY` là khóa chính để giải mã dữ liệu hiện có. Hãy lưu vào trình quản lý mật khẩu ngay khi tạo lần đầu. Không thể xem Cloudflare Secrets sau khi lưu; nâng cấp thông thường không cần nhập lại, nhưng nếu xóa khóa mà chưa lưu giá trị gốc, dữ liệu mã hóa hiện có sẽ không thể khôi phục.

> ⚠️ **Quay về phiên bản trước 1.8.0**: Từ 1.8.0, các lần tăng bộ đếm HOTP được lưu riêng với dữ liệu chính. Trước khi quay về phiên bản cũ, gọi điểm cuối hợp nhất dữ liệu một lần để ghi các bộ đếm trở lại dữ liệu chính; nếu không, bộ đếm HOTP sẽ trở về giá trị tại thời điểm nâng cấp. Xem [các bước quay về phiên bản cũ](../DEPLOYMENT.md#回滚到-180-之前的版本) (tiếng Trung). Các hệ thống chỉ dùng TOTP không bị ảnh hưởng.

#### Kiểm tra kết quả hợp nhất

Quy trình `Sync Upstream` được thiết kế để luôn hoàn tất nâng cấp trên **cùng một kho mã và cùng một Worker**. Quy trình hiện tự động hợp nhất `wrangler.toml` và hiển thị phần khác biệt với kho nguồn trong bản tóm tắt, để bạn xác nhận những giá trị nào đến từ cấu hình triển khai cục bộ:

1. Kiểm tra phần khác biệt của `wrangler.toml` trong bản tóm tắt lượt chạy GitHub Actions
2. Mở `wrangler.toml` trong kho mã của bạn
3. Xác nhận tên Worker, liên kết KV, tuyến đường và các cài đặt triển khai hiện có vẫn chính xác
4. Nếu duy trì các cấu hình `wrangler.toml` rất đặc thù, hãy tạo thêm commit khi cần

> Nếu Cloudflare không tự động bắt đầu triển khai lại, vào trang **Deployments** và triển khai lại commit mới nhất của kho mã hiện tại — không xóa rồi cài đặt lại.

<a name="guide"></a>

## 📖 Hướng dẫn sử dụng

### Thêm khóa

Nhấp vào nút nổi **➕** ở góc dưới bên phải:

- **Quét mã QR** — Quét mã QR 2FA bằng camera để tự động điền thông tin
- **Chọn ảnh** — Tải lên ảnh chụp mã QR để tự động nhận diện
- **Dán ảnh chụp màn hình** — Dùng Ctrl+V để dán ảnh chụp mã QR từ bộ nhớ tạm (phù hợp với người dùng máy tính không có camera)
- **Kéo thả ảnh** — Kéo ảnh mã QR trực tiếp vào hộp thoại để tự động nhận diện
- **Thêm thủ công** — Nhập tên dịch vụ và khóa bí mật Base32 (mở cài đặt nâng cao để điều chỉnh số chữ số, chu kỳ và thuật toán)

### Sử dụng hằng ngày

- **Sao chép mã**: Nhấp trực tiếp vào các chữ số của mã
- **Quản lý khóa**: Nhấp **⋯** ở góc trên bên phải thẻ → Xem mã QR / Sao chép URI / Sao chép liên kết trang / Sửa / Xóa
- **Tìm kiếm**: Tìm theo tên dịch vụ hoặc tên tài khoản theo thời gian thực trên thanh tìm kiếm phía trên
- **Nhóm thông minh**: Tự động nhóm các dịch vụ liên quan và nhiều tài khoản, có tùy chọn chuyển về danh sách không phân nhóm; chế độ hiển thị sau khi làm mới có thể được cố định trong Tùy chọn
- **Sắp xếp**: Sắp xếp theo thời gian thêm hoặc tên
- **Giao diện**: Nút thao tác nổi → **Cài đặt → Tùy chọn → Chế độ giao diện**, sau đó chọn sáng, tối hoặc theo hệ thống

### Nhập hàng loạt

Nhấp nút nổi → **📥 Nhập hàng loạt**; hỗ trợ nhập tệp hoặc dán văn bản.

**Định dạng tương thích:**

| Nguồn                  | Định dạng                                 |
| ---------------------- | ----------------------------------------- |
| Chung                  | Văn bản URI `otpauth://` (TXT), CSV, HTML |
| Google Authenticator   | Mã QR di chuyển (`otpauth-migration://`)  |
| Aegis                  | Tệp xuất JSON                             |
| 2FAS                   | Tệp xuất `.2fas`                          |
| Bitwarden              | Bản xuất JSON hoặc CSV của Authenticator  |
| LastPass Authenticator | Tệp xuất JSON                             |
| andOTP                 | Tệp xuất JSON                             |
| Ente Auth              | Tệp xuất                                  |

### Xuất hàng loạt

Nhấp nút nổi → **📤 Xuất hàng loạt**; hỗ trợ các định dạng TXT, JSON, CSV, HTML và tạo **mã QR di chuyển Google Authenticator** (có thể quét để nhập trực tiếp).
Xuất TXT / JSON / CSV / HTML tiêu chuẩn ưu tiên định dạng thống nhất từ máy chủ khi trực tuyến, và tự động chuyển sang xuất cục bộ tương thích khi ngoại tuyến hoặc khi phần thân yêu cầu quá lớn.

### Sao lưu và khôi phục

Hệ thống tự động sao lưu (kích hoạt khi dữ liệu thay đổi và qua kiểm tra theo lịch hằng ngày), giữ lại 100 bản sao lưu mới nhất (có thể điều chỉnh trong cài đặt).
Tệp sao lưu mới tuân theo **Cài đặt → Định dạng xuất mặc định**. Bản sao lưu tự động từ xa dùng cùng phần mở rộng (`txt`, `json`, `csv` hoặc `html`).

Nhấp nút nổi → **🔄 Khôi phục cấu hình** để xem danh sách bản sao lưu, xem trước nội dung, khôi phục hoặc xuất; bạn cũng có thể tải lên tệp `backup_*.(txt|json|csv|html)` đã tải xuống từ WebDAV/S3/OneDrive/Google Drive để xem trước và khôi phục.

#### Sao lưu từ xa

Hỗ trợ đồng bộ bản sao lưu lên bộ lưu trữ từ xa, tự động gửi khi dữ liệu thay đổi và cho phép cấu hình nhiều đích sao lưu:

- **WebDAV** — Hỗ trợ ổ đĩa đám mây hoặc dịch vụ tự triển khai sử dụng giao thức WebDAV tiêu chuẩn (⚠️ Không hỗ trợ dịch vụ qua proxy Cloudflare như Nutstore/jianguoyun vì gây lỗi vòng lặp 520)
- **Bộ lưu trữ tương thích S3** — Hỗ trợ AWS S3, Cloudflare R2, MinIO, Alibaba Cloud OSS và các dịch vụ tương thích S3 khác
- **OneDrive** — Sau khi cấp quyền Microsoft OAuth, bản sao lưu được ghi vào một thư mục con bên trong thư mục OneDrive dành riêng cho ứng dụng
- **Google Drive** — Sau khi cấp quyền Google OAuth, bản sao lưu được ghi vào thư mục Google Drive đã cấu hình

Thêm và quản lý các đích sao lưu từ xa trong **Cài đặt → Cài đặt đồng bộ**.

Bản sao lưu từ xa lưu cùng nội dung sao lưu mà ứng dụng tạo ra. Nếu `ENCRYPTION_KEY` đã được cấu hình khi tạo bản sao lưu, tệp từ xa cũng là dữ liệu mã hóa; để khôi phục, Worker phải giữ cùng giá trị `ENCRYPTION_KEY`.

Các bước thiết lập chi tiết: [Thiết lập ổ đĩa đám mây](../CLOUD_DRIVE_SETUP.md) (hiện bằng tiếng Trung).

### Cài đặt

Nhấp nút nổi → **⚙️ Cài đặt**:

- **Đổi mật khẩu** — Thay đổi mật khẩu quản trị
- **Chế độ giao diện** — Chọn sáng, tối hoặc theo hệ thống
- **Hiệu ứng chuyển mã** — Tắt hiệu ứng hoặc chọn trôi, lật hoặc chiếu sáng
- **Thời hạn đăng nhập** — Tùy chỉnh thời gian hết hạn JWT
- **Định dạng xuất mặc định** — Quy định lựa chọn xuất mặc định và phần mở rộng cho bản sao lưu mới cũng như bản sao lưu tự động từ xa
- **Số bản sao lưu được giữ lại** — Điều chỉnh số lượng bản sao lưu tự động được lưu giữ
- **Sao lưu từ xa** — Cấu hình đích sao lưu WebDAV/S3/OneDrive/Google Drive
- **Đăng xuất** — Xóa cookie phiên hiện tại và bộ nhớ đệm cục bộ bằng một lần nhấp; vẫn hoạt động cục bộ khi không thể kết nối máy chủ

### Chủ đề

Nhấp nút nổi → **⚙️ Cài đặt → Giao diện và chủ đề**:

- **Đổi chủ đề** — Chọn chủ đề mặc định chính thức hoặc chủ đề cộng đồng, xem trước ở bên phải, rồi nhấp **Áp dụng giao diện** để sử dụng
- **Nhập chủ đề** — Cài tệp ZIP chủ đề do bạn tự làm, hoặc thêm danh mục chủ đề của riêng bạn
- **Tạo chủ đề** — Dùng v1 để chỉ thay đổi màu sắc và bố cục (không cần JavaScript); dùng v2 để tự thiết kế toàn bộ giao diện, bắt đầu từ [mẫu chủ đề](https://github.com/wuzf/2fa-theme-template). Xem [Chủ đề tùy chỉnh](../THEMES.md) (hiện bằng tiếng Trung)

Nếu chủ đề khiến trang không thể sử dụng được, hãy mở `https://tên-miền-của-bạn/?safeMode=1` để tạm thời tắt chủ đề.

### Cài đặt như ứng dụng di động (PWA)

- **iOS**: Mở bằng Safari → Nút Chia sẻ → Thêm vào Màn hình chính
- **Android**: Mở bằng Chrome → Menu (⋮) → Thêm vào màn hình chính

Sau khi cài đặt, có thể dùng toàn màn hình như ứng dụng gốc, với hỗ trợ truy cập ngoại tuyến.

### Điền TOTP trên Chrome / Edge / Firefox

Nhấp vào tiện ích để chọn tài khoản hoặc nhấn `Ctrl+Shift+U` để điền TOTP hiện tại cho tài khoản đã liên kết trước đó. Khi một trang web đã được cấp quyền, tiện ích có thể tự động phát hiện và điền các ô xác minh của trang đó; nếu có nhiều kết quả phù hợp, bộ chọn tài khoản sẽ xuất hiện. Hỗ trợ một ô nhập hoặc 6/8 ô chữ số riêng biệt và không gửi biểu mẫu.

Sau khi đăng nhập vào hệ thống 2FA trong cùng hồ sơ trình duyệt và cấp quyền truy cập hệ thống, bạn có thể đóng tab hệ thống. Theo mặc định, tiện ích đọc khóa bí mật thông qua phiên hợp lệ và tính mã trong bộ nhớ nền cho từng tác vụ; hãy đăng nhập lại khi phiên hết hạn. Chủ động bật sử dụng ngoại tuyến sẽ lưu một bộ nhớ đệm khóa bí mật cục bộ độc lập, giúp mã vẫn khả dụng khi không có kết nối mạng hoặc không mở tab hệ thống. Bộ nhớ đệm không được mã hóa thêm bằng mật khẩu. Mã của tiện ích được cấp quyền có thể đọc toàn bộ danh sách khóa bí mật, nhưng khóa bí mật không bao giờ được gửi đến cửa sổ bật lên của tiện ích hoặc trang đích. Hỗ trợ các ô trong Shadow DOM mở và iframe cùng nguồn; không hỗ trợ HOTP, iframe khác nguồn, Shadow DOM đóng và duyệt web riêng tư.

Xem [hướng dẫn cài đặt và sử dụng](../BROWSER_EXTENSION.md), [thông báo quyền riêng tư Chrome / Edge](../../extension/PRIVACY.md) và [thông báo quyền riêng tư Firefox](../../extension/PRIVACY_FIREFOX.md) (hiện bằng tiếng Trung).

### 🤖 AI Agent & Máy chủ MCP tích hợp

Tạo Agent Token (`2fa_at_*`) quyền tối thiểu có thể thu hồi tại **Cài đặt → Agent / API**. Mặc định token chỉ đọc mã TOTP/Steam và không bao giờ tiết lộ khóa Base32 gốc. Năm công tắc tùy chọn (`allowHotpAdvance`, `allowAccountWrite`, `allowAccountImportBackup`, `allowSecretRead`, `allowTokenManage`) có thể bật theo từng token để mở từ 3 đến 17 công cụ MCP cùng các endpoint REST tương ứng.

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

Giao diện web đã đăng nhập cũng cung cấp tìm kiếm `/?q=`, thuộc tính `data-otp-*`, `window.__2FA_AGENT__` chỉ đọc và WebMCP; tiện ích trình duyệt hỗ trợ **chế độ Agent Token** (cô lập bằng IndexedDB) và bản build tự động cục bộ (`npm run build:extension:agent`). Xem thêm [Hướng dẫn tích hợp AI Agent](../AGENT_INTEGRATION.md) (Tiếng Trung giản thể).

## 🔒 Bảo mật

[**Lưu trữ và khôi phục dữ liệu**](../../.github/SECURITY.md#storage-en)

- **Mật khẩu**: Băm có salt bằng PBKDF2-SHA256 (100.000 vòng lặp); JWT được lưu trong cookie HttpOnly + Secure + SameSite=Strict
- **Mã hóa dữ liệu**: Khi cấu hình `ENCRYPTION_KEY`, mọi khóa bí mật, bản sao lưu và thông tin xác thực WebDAV/S3/OneDrive/Google Drive được mã hóa bằng AES-GCM 256 bit; hãy giữ giá trị khóa gốc — không thể giải mã dữ liệu nếu mất khóa
- **Truyền tải**: HTTPS trên toàn bộ kết nối, TLS 1.2+
- **Quyền riêng tư**: OTP được tạo phía máy khách, không thu thập dữ liệu sử dụng, mã nguồn mở hoàn toàn
- **Thời hạn đăng nhập**: Mặc định 30 ngày, có thể tùy chỉnh trong cài đặt, tự động gia hạn khi đang sử dụng (tự động gia hạn khi còn dưới 7 ngày)

## 🔗 API OTP công khai

Tạo mã xác minh trực tiếp qua URL mà không cần đăng nhập:

```
https://your-worker.workers.dev/otp/YOUR_SECRET_KEY
https://your-worker.workers.dev/otp/YOUR_SECRET_KEY?digits=8&period=60
https://your-worker.workers.dev/otp/YOUR_SECRET_KEY?type=hotp&counter=5
```

Tham số: `type` (totp/hotp), `digits` (6/8), `period` (30/60/120), `algorithm` (sha1/sha256/sha512), `counter` (cho HOTP)

Trang TOTP hiển thị cả mã hiện tại và mã kế tiếp, mỗi mã đều có thể sao chép, và cập nhật ngay trên trang khi chu kỳ kết thúc. Trang HOTP dùng bộ đếm được chỉ định trong liên kết; việc sao chép không làm tăng bộ đếm.

## 📚 Tài liệu khác

| Tài liệu                                            | Mô tả                                                                        |
| --------------------------------------------------- | ---------------------------------------------------------------------------- |
| [Hướng dẫn triển khai](../DEPLOYMENT.md)            | Triển khai thủ công, cấu hình KV, Secrets                                    |
| [Thiết lập ổ đĩa đám mây](../CLOUD_DRIVE_SETUP.md)  | Các bước thiết lập OneDrive / Google Drive (tiếng Trung)                     |
| [Tài liệu tham khảo API](../API_REFERENCE.md)       | Tài liệu đầy đủ về các điểm cuối API                                         |
| [Hướng dẫn AI Agent & MCP](../AGENT_INTEGRATION.md) | Máy chủ MCP tích hợp, Agent Token, REST API và chế độ tiện ích (Tiếng Trung) |
| [Kiến trúc](../ARCHITECTURE.md)                     | Kiến trúc hệ thống và thiết kế kỹ thuật                                      |
| [Hướng dẫn phát triển](../DEVELOPMENT.md)           | Phát triển cục bộ, kiểm thử, quy cách mã nguồn                               |
| [Hướng dẫn PWA](../PWA_GUIDE.md)                    | Cài đặt PWA và các tính năng ngoại tuyến                                     |
| [Tiện ích trình duyệt](../BROWSER_EXTENSION.md)     | Cài đặt, sử dụng và quyền của Chrome / Edge / Firefox (tiếng Trung)          |
| [Chủ đề tùy chỉnh](../THEMES.md)                    | Cài đặt, chuyển đổi và tạo chủ đề (tiếng Trung)                              |
| [SDK chủ đề](../THEME_APP_SDK.md)                   | API, đóng gói và kiểm tra cho chủ đề frontend hoàn chỉnh (tiếng Trung)       |

## 🤝 Đóng góp

Hoan nghênh bạn gửi [Issue](https://github.com/wuzf/2fa/issues) và [Pull Request](https://github.com/wuzf/2fa/pulls). Để biết chi tiết về phát triển, xem [Hướng dẫn phát triển](../DEVELOPMENT.md).

## 📄 Giấy phép

[Giấy phép MIT](../../LICENSE)

## 🌟 Lịch sử sao

<p align="center">
  <a href="https://github.com/wuzf/2fa/tree/star-history">
    <img alt="Biểu đồ lịch sử sao" src="https://raw.githubusercontent.com/wuzf/2fa/refs/heads/star-history/star-history.svg" />
  </a>
</p>

---

<div align="center">

**Nếu 2FA hữu ích với bạn, hãy tặng dự án một sao trên [GitHub](https://github.com/wuzf/2fa).**

Được tạo bằng ❤️ bởi [wuzf](https://github.com/wuzf)

</div>

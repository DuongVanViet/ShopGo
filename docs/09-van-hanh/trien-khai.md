# Hướng dẫn triển khai ShopGo

## Đưa ShopGo lên một VPS

[compose.deploy.yml](../../compose.deploy.yml) chạy frontend Next.js, API NestJS, worker và PostgreSQL. Caddy phục vụ giao diện và `/api/v1` cùng tên miền, tự cấp và gia hạn chứng chỉ TLS. Trỏ DNS tới VPS và cho phép TCP 80, 443 trên VPS để Caddy xác minh tên miền. [Điều kiện cấp chứng chỉ của Caddy](https://caddyserver.com/docs/automatic-https)

Trên VPS có Docker và Docker Compose, đặt mã nguồn ShopGo vào thư mục riêng. Tạo `deploy/.env.deploy` từ [deploy/.env.example](../../deploy/.env.example). Đặt `SHOPGO_SITE_ADDRESS` thành tên miền, `SHOPGO_PUBLIC_ORIGIN` thành URL HTTPS tương ứng. Tạo hai giá trị riêng bằng `openssl rand -hex 32` cho `SHOPGO_DB_PASSWORD` và `AUTH_SECRET`, rồi giới hạn quyền đọc tệp cấu hình trên VPS.

```sh
chmod 600 deploy/.env.deploy
docker compose --env-file deploy/.env.deploy -f compose.deploy.yml build backend frontend gateway
docker compose --env-file deploy/.env.deploy -f compose.deploy.yml up -d
docker compose --env-file deploy/.env.deploy -f compose.deploy.yml ps -a
```

API và worker chờ migration hoàn tất trước khi chạy. Kiểm tra trang chủ và `https://<tên-miền>/api/v1/health/ready`. Dữ liệu PostgreSQL, ảnh tải lên và chứng chỉ nằm trong các volume riêng. Bản VPS khởi tạo database mới, tách khỏi dữ liệu đang dùng trên máy phát triển. Sao lưu volume database và ảnh trước mỗi lần nâng cấp.

Bản triển khai mặc định tắt thanh toán online. Để thu cọc 15% hoặc thu toàn bộ qua ZaloPay, cấu hình tài khoản merchant trong `deploy/.env.deploy` theo [hướng dẫn thanh toán ZaloPay](../11-deploy). Có thể thêm cấu hình Gemini và nhà cung cấp email/SMS vào file này.

## Trạng thái tài liệu

Backend MVP hiện đã có package manifest, Dockerfile, Compose PostgreSQL, migration SQL, seed và script PowerShell. Các lệnh local thực tế cùng giới hạn tích hợp nằm ở [Backend README](../../backend/README.md). Phần còn lại dưới đây là kế hoạch môi trường đầy đủ; Redis, provider thật, AI và các thành phần production chưa mặc định được triển khai.

## Chạy các chức năng nhận hàng ở local

Từ thư mục gốc ShopGo, chạy `.\scripts\backend.cmd migrate` để áp dụng migration 016 cho báo khách đến quầy, thay món, mua lại và nhắc có hàng. Khởi động API bằng `.\scripts\backend.cmd dev` và frontend bằng `.\scripts\frontend.cmd dev` trong hai terminal riêng.

Chạy `.\scripts\backend.cmd worker` trong terminal thứ ba để chuyển sự kiện có hàng và đề xuất thay món vào hộp **Thông báo** của khách. Nếu worker đang chạy phiên bản cũ, khởi động lại tiến trình này sau khi cập nhật mã.

Các màn hình ưu tiên soạn, vị trí kệ, lô hàng, kiểm đếm và bàn giao ca sử dụng migration `017_store_operations.sql`. Lệnh migrate của backend áp dụng các phiên bản còn thiếu theo thứ tự. Quản lý mở **Tồn kho → Vị trí kệ và lô** để nhập lô hoặc tách số lượng đang có. Khi bắt đầu theo dõi ca trên cơ sở dữ liệu cũ, hệ thống tính các khoản tiền mặt từ đầu ngày triển khai theo múi giờ của từng cửa hàng.

Chạy `.\scripts\backend.cmd migrate` trước khi khởi động API và worker của phiên bản dùng migration `018_store_lot_recovery.sql`. Migration này khôi phục các lô còn hạn bị ẩn theo sản phẩm gốc dựa trên lịch sử thao tác, gộp đăng ký báo có hàng theo sản phẩm trong từng cửa hàng và tách phiên bản giá khỏi thay đổi vị trí kệ.

Hộp thông báo ba mục sử dụng migration `019_notification_announcements.sql`. Trong **Quản trị → Thông báo**, admin có thể đăng chương trình ưu đãi, thông báo phiên bản hoặc bản tin. Bài viết hiển thị ngay cho khách. Worker chuyển các thay đổi trạng thái đơn vào mục **Theo dõi** và thông báo có hàng lại vào mục **Cập nhật**.

## Môi trường

| Môi trường | Mục đích | Cách ly bắt buộc |
| --- | --- | --- |
| Local/dev | Phát triển với seed và dịch vụ giả/sandbox | DB, Redis, storage và API key riêng |
| Staging | E2E, UAT, kiểm tra migration/restore | Gần production về topology; không dùng dữ liệu khách thật mặc định |
| Production | Pilot rồi mở rộng | Secret riêng, TLS, giới hạn mạng, backup và phân quyền vận hành |

Topology ban đầu: reverse proxy/TLS, frontend, backend, worker, AI service, PostgreSQL, Redis. Worker có thể dùng cùng image backend nhưng tiến trình riêng. Storage ảnh/sản phẩm và bằng chứng giao hàng cần ACL, loại file/kích thước cho phép và URL hết hạn cho nội dung riêng tư.

## Danh mục cấu hình cần tạo

Tên dưới đây là quy ước đề xuất để viết `.env.example`; chưa phải biến đang được mã đọc.

| Nhóm | Cấu hình ví dụ | Yêu cầu |
| --- | --- | --- |
| Ứng dụng | APP_ENV, PUBLIC_APP_URL, API_BASE_URL, ALLOWED_ORIGINS | HTTPS production, allowlist origin cụ thể |
| DB/queue | DATABASE_URL, REDIS_URL, DB_POOL_SIZE | Không public DB/Redis ra Internet; tài khoản quyền tối thiểu |
| Auth | SESSION_SECRET, OTP_PROVIDER_KEY, OTP_TTL_SECONDS | Secret không có giá trị mẫu thật; TTL/rate limit theo quyết định D02 |
| Checkout | RESERVATION_TTL_SECONDS, QUOTE_TTL_SECONDS, PICKUP_TOKEN_TTL_SECONDS | Giá trị có kiểm tra hợp lệ, ghi trong release config |
| Payment | PAYMENT_PROVIDER, PAYMENT_MERCHANT_ID, PAYMENT_SECRET, PAYMENT_WEBHOOK_URL | Tách sandbox/live; verify theo adapter provider |
| AI | AI_SERVICE_URL, AI_SERVICE_TOKEN, MODEL_PROVIDER_KEY, MODEL_ID, AI_TIMEOUT_MS, AI_DAILY_BUDGET | Tắt được từng năng lực; không đưa key vào frontend |
| Giám sát | LOG_LEVEL, METRICS_ENDPOINT, ERROR_REPORTING_DSN | Che PII, auth cho metrics và retention |
| Storage/thông báo | STORAGE_BUCKET, NOTIFICATION_PROVIDER_KEY | Tách bucket/môi trường, hạn chế quyền |

## Trình tự local sau khi có mã

1. Pin runtime và package manager trong repo; frontend/backend dùng workspace, AI dùng môi trường Python độc lập.
2. Tạo env từ mẫu và điền secret sandbox ngoài Git. Kiểm tra không có endpoint production.
3. Khởi động DB/Redis; chạy migration từ nguồn duy nhất `backend/src/database`; seed dữ liệu giả có guard môi trường.
4. Khởi động backend, worker, AI và frontend; readiness phân biệt phụ thuộc cốt lõi với AI tùy chọn.
5. Smoke test danh mục, login test, đặt trả tại quầy, soạn, thu và bàn giao; sau đó test payment sandbox.

Các script `scripts/setup.ps1`, `dev.ps1`, `seed.ps1` sẽ hiện thực hóa trình tự này; không ghi script rỗng như đã hoàn tất chức năng.

## Pipeline và phát hành

CI đề xuất: cài phụ thuộc theo lockfile → lint/typecheck → test → build → kiểm tra migration/hợp đồng → tạo artifact theo commit. Không xuất secret ra log. Trước deploy staging phải có backup thử, bản migration và chiến lược rollback; production chỉ phát hành sau UAT và các quyết định P0 được chốt.

Migration dùng expand/contract khi có đổi cấu trúc phá tương thích: thêm cột/bảng → deploy mã tương thích hai phiên bản → backfill kiểm chứng → chuyển đọc/ghi → xóa cấu trúc cũ ở release sau. Không rollback ứng dụng về version không hiểu schema hiện tại. Destructive migration cần backup/restore đã thử và kế hoạch bảo toàn dữ liệu mới.

Sau deploy: kiểm tra readiness, tỷ lệ lỗi, outbox/queue lag, đặt test có kiểm soát theo chính sách môi trường và xác minh webhook. Canary trước mở toàn lưu lượng khi hạ tầng hỗ trợ. Nếu rollback, dừng tính năng mới, giữ xử lý callback/đối soát an toàn và xác định rõ các tác vụ nền vẫn phải chạy.

## Checklist trước pilot

- Chốt policy hủy/no-show/hoàn, secret live và webhook URL, quyền thu/hoàn và nhân sự chịu trách nhiệm.
- Kiểm kê tồn và capacity slot; nhập danh mục, giá, giờ hoạt động; đào tạo picker/counter.
- Backup có mã hóa và quyền truy cập; restore drill đạt mục tiêu; dashboard/cảnh báo có người nhận.
- Retention/dữ liệu cá nhân, hỗ trợ khách, đối soát và quy trình sự cố được duyệt.
- Không còn lỗi blocker, regression tiền/tồn/quyền đạt; có phương án tạm dừng nhận đơn tại từng store.

## Bổ sung khi chuyển sang kiến trúc đích

Thiết kế cloud/broker/gateway theo [ma trận công nghệ](../02-kien-truc/cong-nghe-de-xuat.md), chưa mặc định Kubernetes hay ArgoCD cho pilot. Khi có broker: cấu hình TLS, danh tính producer/consumer riêng, quyền topic/queue, retention, retry/DLQ, dashboard lag và backup/rebuild phù hợp. Khi có Kubernetes/GitOps: manifest, resource requests/limits, probes, secret integration và rollback cần được kiểm thử trước sử dụng production.

Mỗi service tách ra có owner, cấu hình, migration pipeline và rollout riêng. Trước cutover có snapshot/backfill, đối soát, shadow-read nếu phù hợp và một đường ghi chuẩn; không cho cả monolith và service mới ghi độc lập cùng nghiệp vụ. Chỉ bật route gateway sau gate hợp đồng/saga/failure test. Search/vector/warehouse cần đường rebuild từ nguồn có kiểm soát và không cấp quyền truy cập công khai mặc định.

## Khôi phục mật khẩu

Chạy `.\scripts\backend.cmd migrate` để áp dụng `020_password_recovery.sql`. API tiếp nhận yêu cầu và worker gửi mã, vì vậy cả hai tiến trình cần cùng database, `AUTH_SECRET` và cấu hình gửi. Yêu cầu mã mới sẽ thay mã cũ của tài khoản.

- Để thử bằng tệp trên máy, dùng `OTP_MODE=local` và để trống cấu hình Resend. Mở **Đăng nhập → Quên mật khẩu?**, nhập thông tin của tài khoản có mật khẩu, sau đó đọc mã từ tệp `<UPLOAD_DIR>/password-reset-local/<challengeId>.txt` trên máy chạy worker. Tên tệp hiển thị trên trang. Thư mục này chỉ dành cho người vận hành local và không được phục vụ qua HTTP.
- Để gửi email, đặt `RESEND_API_KEY` và `RESET_EMAIL_FROM` trong `backend/.env` hoặc tệp cấu hình triển khai `deploy/.env.deploy`. `RESET_EMAIL_FROM` là địa chỉ gửi thuộc miền đã xác minh với Resend, ví dụ `otp@example.com`. Khởi động lại API và worker sau khi cập nhật cấu hình. Điền đủ hai biến sẽ bật Resend cho email kể cả khi API chạy với `OTP_MODE=local`. [Xác minh miền gửi trên Resend](https://resend.com/docs/dashboard/domains/introduction)
- Khi chưa có miền gửi, có thể thử với `RESET_EMAIL_FROM=onboarding@resend.dev` và dùng tài khoản ShopGo có cùng email với tài khoản Resend. [Giới hạn địa chỉ nhận khi gửi thử](https://resend.com/docs/api-reference/errors)
- Gửi SMS thật bằng `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` và số gửi `RESET_SMS_FROM` có quyền gửi đến thị trường đích. [Hướng dẫn gửi SMS của Twilio](https://www.twilio.com/docs/messaging/quickstart)

Đặt `OTP_MODE=disabled` ở production và khi thử gửi SMS thật. Worker thử lại việc gửi trong thời hạn còn hiệu lực của mã. API không trả mã qua HTTP. Khi xác nhận thành công, các phiên của tài khoản đó bị thu hồi và khách đăng nhập lại bằng mật khẩu mới.

## Xác minh đăng ký và đăng nhập qua email

Áp dụng migration `023_email_auth_otp.sql` trước khi chạy API và worker. Hai luồng dùng cùng `RESEND_API_KEY` và `RESET_EMAIL_FROM` với khôi phục mật khẩu. Đăng ký bằng email ở production phải xác minh mã trước khi tạo tài khoản, bao gồm đăng ký chủ cửa hàng. Trang **Đăng nhập** có lựa chọn **Đăng nhập bằng mã email** cho tài khoản đang hoạt động.

Khi phát triển mà chưa dùng Resend, đặt `EMAIL_OTP_LOCAL=true` trên API và worker để thử xác minh đăng ký và đăng nhập. Worker ghi mã vào `<UPLOAD_DIR>/email-otp-local/<challengeId>.txt`. Khóa và thư mục chứa mã chỉ dùng phía backend. Khi cấu hình Resend đầy đủ, OTP qua email được gửi bằng Resend.

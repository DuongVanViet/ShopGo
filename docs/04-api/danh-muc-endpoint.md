# Danh mục endpoint đề xuất

Tất cả đường dẫn dưới đây theo prefix `/api/v1`. Public chỉ đọc catalog; checkout và mọi thao tác ghi giỏ yêu cầu phiên. Các route seller catalog bên dưới đã được hiện thực; phần mở rộng sau MVP được tách ở cuối tài liệu.

## Tài khoản và mua hàng

| Method / path | Quyền | Input chính | Kết quả/điều kiện |
| --- | --- | --- | --- |
| POST /auth/register | Public, rate limit | accountType USER/SELLER, thông tin liên hệ, password; seller kèm address/location confirmed | Tạo tài khoản/session; seller thêm store và MANAGER nguyên tử; không chấp nhận STAFF |
| POST /auth/login | Public, rate limit | identifier, password | 404 ACCOUNT_NOT_REGISTERED nếu email/SĐT chưa đăng ký. Sai mật khẩu trả 401 INVALID_CREDENTIALS |
| POST /auth/email-otp/request | Public, giới hạn theo IP và email | email, purpose | Với LOGIN, email chưa đăng ký trả 404 ACCOUNT_NOT_REGISTERED. Với REGISTER, email mới có thể nhận mã |
| POST /auth/password-reset/request | Public, giới hạn theo IP và liên hệ | identifier (email hoặc SĐT) | 404 ACCOUNT_NOT_REGISTERED nếu chưa đăng ký. Trả 202 và challengeId khi yêu cầu gửi mã được tiếp nhận |
| POST /auth/password-reset/confirm | Public, giới hạn theo IP và mã | challengeId, code, password | Mã 6 số có hiệu lực 10 phút, tối đa 5 lần thử cho mỗi mã. Thành công thu hồi mọi phiên của tài khoản và yêu cầu đăng nhập lại |
| GET /seller/store | Chủ sở hữu | — | Thông tin/ghim riêng của cửa hàng mình |
| PATCH /seller/store/location | Chủ sở hữu | address, location, expectedVersion | Idempotency-Key, không cho sửa cửa hàng khác |
| POST /auth/otp/request | Public, rate limit | phone | 404 ACCOUNT_NOT_REGISTERED nếu số chưa đăng ký. Ở chế độ OTP local, trả 202 cho tài khoản đang hoạt động |
| POST /auth/otp/verify | Public, rate limit | challengeId, code | Phiên mới; mã một lần, hết hạn/sai giới hạn bị từ chối |
| POST /auth/refresh | Có phiên Bearer còn hạn | Bearer token | Thu hồi phiên hiện tại và trả về một Bearer token mới |
| POST /auth/logout | Có phiên | Bearer token | Thu hồi đúng phiên gửi yêu cầu |
| GET /me | Có phiên | — | Hồ sơ và membership được phép |
| GET /stores | Public | query, lat/lng tùy chọn, cursor | Cửa hàng hoạt động và giờ mở |
| GET /categories | Public | — | Danh mục chung và danh mục riêng có sản phẩm đang trưng bày trên toàn ShopGo |
| GET /products | Public | q, categoryId, inStock, cursor | Tìm offer từ mọi cửa hàng; trả kèm store, giá và tồn riêng của từng nơi; `q` tìm theo tên, SKU, barcode, mô tả, danh mục và tên cửa hàng |
| GET /stores/{storeId}/products | Public | q, categoryId, inStock, discountedOnly, cursor | Tìm sản phẩm theo cửa hàng. Với `discountedOnly=true`, chỉ trả sản phẩm đang giảm giá, kèm `originalPrice` và `price` |
| GET /stores/{storeId}/categories | Public | — | Chỉ danh mục có SKU active tại store |
| GET /stores/{storeId}/products/{skuId} | Public | — | Chi tiết SKU và available |
| GET /stores/{storeId}/slots | Public | date, method=PICKUP | Slot còn nhận đơn, sức chứa khả dụng |
| GET /cart | Khách | storeId | Giỏ và version. Mỗi dòng trả `unit`, `imageUrl`, số lượng khả dụng và `unavailableReason` (`DISCONTINUED`, `EXPIRED` hoặc `null`) |
| PUT /cart/items/{skuId} | Khách | storeId, quantity, expectedVersion | Upsert số lượng; không giữ tồn |
| GET /cart/vouchers | Có phiên | storeId, code bắt buộc, cartVersion tùy chọn | Kiểm tra đúng mã đã nhập với giỏ của khách. Trả điều kiện và số tiền giảm của mã khớp |
| DELETE /cart/items/{skuId} | Khách | storeId, expectedVersion | Xóa dòng và tăng version |
| POST /cart/switch-store | Khách | targetStoreId, expectedVersion, confirm | Preview chênh lệch khi confirm=false; chỉ đổi khi xác nhận |
| POST /checkout/quotes | Khách | cartId, cartVersion, slotId, voucherCode? | Báo giá kiểm tra hạn sử dụng cho toàn bộ khung nhận theo múi giờ cửa hàng |
| POST /orders | Khách | quoteId, paymentMethod, expectedCartVersion, expectedStoreId? | Tạo đơn idempotent và giữ tồn, suất nhận, voucher trong một giao dịch. Nếu gửi `expectedStoreId`, báo giá khác cửa hàng trả về 409 |
| GET /orders | Khách | cursor, status? | Chỉ đơn của mình |
| GET /orders/{id} | Chủ đơn hoặc nhân sự có scope | — | Trạng thái, timeline, tọa độ cửa hàng nếu có và số dư thực tế `amountRemaining`. Số này tính sau các khoản đã hoàn hoặc đang chờ hoàn. `remainingAmount` là số dự kiến trong phương án thanh toán ban đầu |
| POST /orders/{id}/cancel | Chủ đơn/manager có quyền | reason, expectedVersion | Hủy hợp lệ, giải phóng giữ chỗ, tạo yêu cầu hoàn nếu cần |
| POST /orders/{id}/payment-attempts | Chủ đơn | expectedVersion | Payment session cho đơn chưa trả còn hạn; có idempotency |
| POST /payments/zalopay/callback | ZaloPay ký HMAC-SHA256 bằng Key2 | type, data, mac | Trả trực tiếp return_code và return_message. Đối chiếu merchant, mã giao dịch và số VND trước khi ghi nhận |
| GET /orders/{id}/pickup-token | Chủ đơn | — | QR hiện hành nếu READY; Cache-Control no-store |
| POST /orders/{id}/pickup-token/rotate | Chủ đơn/manager có quyền | expectedVersion, reason? | Thu hồi token cũ, cấp mới, audit |
| POST /support/cases | Khách | orderId?, category, message | Ticket hỗ trợ/đổi trả, không tự duyệt hoàn |

## Vận hành cửa hàng

Các path có storeId đều kiểm tra membership; orderId phải thực sự thuộc store đó. Admin hệ thống được truy cập nghiệp vụ của store đang chọn; MANAGER kế thừa quyền màn hình Picker/Counter. Tài khoản STAFF chỉ đăng nhập bằng thông tin do MANAGER/Admin cấp và không được gọi API cấp tài khoản.

| Method / path | Quyền | Input/kết quả chính |
| --- | --- | --- |
| GET /stores/{storeId}/orders | Picker/Counter/Manager | Lọc theo trạng thái và quyền của nhân viên. Đơn mới nhất đứng đầu. Dùng `limit` và truyền `nextCursor` vào `cursor` để lấy trang tiếp theo. |
| POST /stores/{storeId}/orders/{id}/claim | Picker | expectedVersion; nhận soạn duy nhất và chuyển PICKING |
| PUT /stores/{storeId}/orders/{id}/picking-items/{itemId} | Picker được phân công | barcode, pickedQuantity, expectedVersion; chống sai SKU |
| POST /stores/{storeId}/orders/{id}/issues | Picker/Manager | missing/damaged, itemId, quantity, note; tạo sự cố |
| POST /stores/{storeId}/orders/{id}/ready | Picker được phân công | expectedVersion; chỉ READY khi đủ dòng |
| POST /stores/{storeId}/pickup/lookup | Counter | token trong body; xem trước đơn, không tiêu thụ QR |
| POST /stores/{storeId}/orders/{id}/collections | Counter | amount, method, expectedVersion; thu tại quầy, idempotent |
| POST /stores/{storeId}/orders/{id}/handover | Counter | token, expectedVersion; hoàn tất và trừ tồn nguyên tử |
| POST /stores/{storeId}/orders/{id}/reassign | Manager | pickerId, reason, expectedVersion; audit |
| POST /stores/{storeId}/orders/{id}/cancel | Manager | reason, restockConfirmed khi đã soạn, expectedVersion |
| GET /stores/{storeId}/inventory | Manager | q, lowStock, cursor; số dư và version |
| GET /stores/{storeId}/catalog/categories | Manager | Danh mục chung và danh mục thuộc store |
| POST /stores/{storeId}/catalog/categories | Manager | name, slug?; tạo danh mục riêng, idempotent |
| GET /stores/{storeId}/catalog/products | Manager | Chi tiết product/SKU/category/giá/tồn theo store |
| POST /stores/{storeId}/catalog/products | Manager | categoryId, tên/mô tả, SKU/barcode/unit, giá, tồn ban đầu, hạn gần nhất tùy chọn; nguyên tử và idempotent |
| PATCH /stores/{storeId}/catalog/products/{skuId} | Manager | Sửa tên, mô tả, danh mục, SKU/barcode/unit, giá, trạng thái bán, `expiresOn`; dùng `expectedVersion`, idempotency và audit |
| POST /stores/{storeId}/catalog/products/{productId}/image | Manager | multipart field `image`; JPEG/PNG/WebP tối đa 5 MB; tải mới hoặc thay ảnh chính |
| GET /stores/{storeId}/staff | Manager/Admin | Danh sách tài khoản nhân viên và vai trò của đúng cửa hàng; không trả password/hash |
| POST /stores/{storeId}/staff | Manager/Admin | displayName, phone/email, password ban đầu, role; MANAGER chỉ cấp PICKER/COUNTER, admin hệ thống được cấp thêm MANAGER; idempotent |
| POST /stores/{storeId}/inventory/adjustments | Manager | skuId, delta, reason, expectedVersion; không dưới reserved |
| POST /stores/{storeId}/inventory/{skuId}/write-offs | Manager | Loại một phần hàng khỏi tồn bằng `quantity`, lý do `EXPIRED`/`DAMAGED` và ghi chú tùy chọn; idempotent, audit đầy đủ, không được trừ vào lượng đang giữ cho đơn |
| PUT /stores/{storeId}/products/{skuId} | Manager | price, active, expectedVersion; thay giá chỉ tác động quote mới |
| POST /stores/{storeId}/slots | Manager | startsAt, endsAt, capacity; không trùng policy slot |
| PATCH /stores/{storeId}/slots/{id} | Manager | capacity, expectedVersion; không thấp hơn allocatedCount |
| GET /stores/{storeId}/reports/summary | Manager | from, to; doanh thu hoàn tất, tiền thu/hoàn riêng |
| POST /stores/{storeId}/refunds | Manager có hạn mức | paymentId, amount, reason; idempotent, không hoàn vượt thu |

## Quản trị, tích hợp và AI

| Method / path | Quyền | Mục đích |
| --- | --- | --- |
| POST /admin/stores | Admin | Tạo cửa hàng; code duy nhất |
| POST /admin/announcements | Admin | Đăng bài cho khách hàng với `kind` (`promotion`, `release` hoặc `news`), `title`, `body` và header `Idempotency-Key`. |
| GET /notifications | Khách | Truyền `category=updates\|news\|tracking`, `unread=true` để chỉ xem tin chưa đọc, cùng `limit` và `cursor` để chuyển trang. Bỏ `category` để lấy các thông báo cá nhân theo hợp đồng cũ. |
| PUT /notifications/{id}/read | Khách | Ghi nhận lần đọc đầu tiên của tài khoản với một bài công bố hoặc thông báo cá nhân. |
| POST /admin/memberships | Admin/Manager giới hạn | Cấp vai trò theo store, cấm tự nâng quyền |
| POST /admin/products | Admin có quyền catalog | Tạo product/SKU, kiểm tra mã |
| POST /admin/vouchers | Admin/Manager theo scope | Tạo policy voucher và quota |
| GET /admin/reports/summary | Admin có quyền báo cáo | Tổng hợp theo phạm vi được cấp |
| POST /webhooks/payments/{provider} | Chữ ký provider | Inbox, xác minh tiền/reference, xử lý idempotent |
| POST /assistant/conversations | Khách | Tạo phiên chat gắn chủ sở hữu và store |
| POST /assistant/conversations/{id}/messages | Chủ phiên | message, budget?, constraints?; trả gợi ý, nguồn, proposal |
| POST /assistant/proposals | Khách | storeId, items, budget?; preview giỏ có hạn, chưa thay giỏ |
| GET /assistant/proposals/{id} | Chủ proposal | Lấy lại preview/token còn hạn; không cache |
| POST /assistant/proposals/{id}/apply | Chủ proposal | Giao diện gửi `confirmationToken`, `expectedCartVersion` và `expectedStoreId`. API trả `409 STORE_CHANGED` nếu cửa hàng đang chọn khác cửa hàng của đề xuất. |
| GET /recommendations | Khách hoặc public theo policy | storeId, context; fallback bán chạy/còn hàng |
| GET /health/live | Probe nội bộ | Tiến trình còn sống |
| GET /health/ready | Probe nội bộ | DB và phụ thuộc tối thiểu sẵn sàng |

## Nhận tại quầy, thay món và mua lại

| Phương thức và đường dẫn | Ai sử dụng | Hành vi |
| --- | --- | --- |
| `PUT /orders/{orderId}/arrival` | Khách sở hữu đơn | Ghi giờ đến đầu tiên khi đơn ở trạng thái `READY`. Bấm lại giữ nguyên giờ. |
| `GET /stores/{storeId}/pickup/arrivals` | Quầy nhận, quản lý | Danh sách khách đã đến theo thứ tự chờ, kèm mã đơn và số phút. Đơn rời danh sách khi bàn giao. |
| `POST /stores/{storeId}/orders/{orderId}/substitutions` | Nhân viên được giao soạn, quản lý | Gửi `itemId`, `skuId`, `quantity`, `expectedVersion` và header `Idempotency-Key`. Khách cho phép từng dòng qua `substitutionSkuIds` khi đặt đơn. |
| `PUT /orders/{orderId}/substitutions/{proposalId}` | Khách sở hữu đơn | Truyền `decision` bằng `ACCEPTED` hoặc `DECLINED`. Khi khách đồng ý, hệ thống kiểm tra lại món thay, cập nhật tồn giữ, tổng đơn và số còn thu hoặc cần hoàn. |
| `PUT /stores/{storeId}/orders/{orderId}/substitutions/{proposalId}/withdraw` | Nhân viên được giao soạn, quản lý | Rút đề xuất đang chờ để tiếp tục soạn hoặc gửi phương án khác. |
| `GET /orders/{orderId}/reorder` | Khách sở hữu đơn đã nhận | Gom số lượng đã mua theo `familyId`, phân bổ sang các lô còn bán của cửa hàng theo hạn gần nhất. Mỗi dòng trả `skuId` thực tế, giá, hạn và lượng có thể thêm. |
| `POST /orders/{orderId}/reorder` | Khách sở hữu đơn đã nhận | Truyền `cartId`, `cartVersion`, từng lựa chọn `{skuId, quantity, price}` và header `Idempotency-Key` để thêm vào giỏ của cửa hàng gốc. |

Mỗi đơn có tối đa một đề xuất đang chờ. Sau khi khách duyệt, khoản giảm từ voucher lúc đặt được giữ tối đa bằng tạm tính mới. Khoản đã thanh toán được đối trừ vào tổng mới. Nếu khách đã trả dư, backend tạo yêu cầu hoàn phần chênh lệch theo luồng hoàn tiền hiện có.

## Sản phẩm cận hạn và báo khi có hàng

Khách mở kệ **Dùng sớm, giá tốt** qua `GET /stores/{storeId}/products?useSoon=true`. Kệ gồm các sản phẩm còn hàng, đang giảm trực tiếp, còn hạn đến hết hôm nay hoặc hết hạn trong 7 ngày tiếp theo, tính theo múi giờ cửa hàng.

Tại `/stores/{storeId}/products/{skuId}/stock-alert`, khách dùng `PUT` để đăng ký, `GET` để xem trạng thái và `DELETE` để hủy. Các lô cùng sản phẩm tại một cửa hàng dùng chung một đăng ký. Quản lý xem `waitingCustomers` ở dòng sản phẩm gốc. Khi một lô còn hạn có hàng bán được, `GET` trả `availableSkuId` và worker gửi một thông báo cho mỗi khách đang chờ. Giao diện dùng `storeId` và `skuId` trong thông báo để mở đúng lô.

## Vận hành soạn hàng, kho và quầy

Các đường dẫn trong bảng dưới đây có tiền tố `/stores/{storeId}/work`.

| Đường dẫn | Quyền | Cách dùng |
| --- | --- | --- |
| `GET /queue` | Picker, quản lý | Lọc `group` theo `ALL`, `SOON`, `PICKING`, `LATER` hoặc `READY`. Thứ tự theo giờ bắt đầu nhận. Nhóm sắp đến gồm đơn chưa nhận soạn có giờ hẹn trong 60 phút tới và đơn đã trễ. Dùng `nextCursor` để lật trang. |
| `GET /stock/{skuId}` và `PUT /stock/{skuId}/shelf` | Quản lý | Xem tồn các lô của sản phẩm. Lưu `zone`, `aisle`, `bin` cùng `expectedVersion`. Lô có thể dùng vị trí của sản phẩm gốc hoặc được gán kệ riêng. |
| `POST /stock/{skuId}/lots` | Quản lý | Tạo lô bằng mã, ngày hết hạn, số lượng và giá giảm tùy chọn. `RECEIPT` nhập hàng mới. `ON_HAND` tách từ phần tồn chưa giữ của sản phẩm gốc. Gửi `Idempotency-Key` khi nhập lô. |
| `PUT /stock/{lotSkuId}/lot-price` | Quản lý | Đặt `salePrice` hoặc truyền `null` để bỏ giá giảm, kèm phiên bản hiện tại. Giá giảm chỉ áp dụng cho phần còn bán của lô đến hết ngày ghi trên bao bì. |
| `GET /issues`, `GET /issues/{id}/photo` và `PUT /issues/{id}` | Quản lý | Xem báo cáo và ảnh riêng của cửa hàng. Duyệt hoặc bỏ qua. Nếu tồn đã đổi kể từ lúc báo, quản lý nhập số kiểm đếm mới. |
| `GET /shift` và `POST /shift` | Quản lý, quầy | Xem việc còn mở, vị trí túi và tiền mặt chưa chốt. Gửi `previousId`, ghi chú và `Idempotency-Key` để lưu bản bàn giao. Ca sau xem được bản đã chốt cùng tình trạng đơn hiện tại. |

Khi khách chọn mua theo hạn gần nhất, `POST /cart/products/{skuId}/lots` trả về các lô, số lượng, giá và tổng tiền cho cửa hàng. Gửi lại cùng `confirmation` và `Idempotency-Key` để thêm các dòng vào giỏ. Checkout hiện có kiểm tra lại giá, tồn và hạn theo giờ nhận. Picker đối chiếu mã hàng và mã lô hoặc quét mã SKU riêng của lô.

Endpoint báo sự cố của đơn nhận thêm `counted` và ảnh JPEG `photo` tùy chọn. Khi đưa đơn sang `READY`, giao diện gửi `bags` gồm loại túi, số túi và vị trí chờ. Quầy xem những thông tin này trong danh sách khách đã đến và khi tra QR.

## Endpoint mở rộng sau MVP

Thiết kế thêm `/delivery/jobs`, `/delivery/jobs/{id}/accept`, `/reject`, `/pickup`, `/complete`, `/proofs` và `/cod/settlements` khi chốt workflow giao hàng. Mở rộng `/returns`, `/loyalty`, `/reviews`, `/search/image`, `/forecasts`, `/promotion-suggestions`, `/fraud/reviews`, `/review-insights` sau khi có model dữ liệu, quyền và test tương ứng. Không công bố route chưa triển khai như khả năng sẵn có.

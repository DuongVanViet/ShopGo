# Mầm và dịch vụ hội thoại

Khách có thể chào, hỏi tên và trò chuyện với Mầm trước khi chọn cửa hàng. Tạo phiên bằng `POST /assistant/conversations` với `storeId` là ID cửa hàng hoặc `null`. Phiên gắn với tài khoản khách. Khi chưa có cửa hàng, Mầm có thể trả lời câu hỏi chung và dùng chính sách toàn hệ thống đã duyệt. Chọn cửa hàng để dùng danh mục và lập đề xuất giỏ. Giá, tồn và tiền của đề xuất do ShopGo kiểm tra. Ngân sách giới hạn giá trị món thêm vào, trước phí và voucher.

Để dùng hội thoại tự do, thêm `GEMINI_API_KEY` vào `backend/.env`, rồi khởi động lại backend. Model mặc định là `gemini-3.1-flash-lite`. Có thể đặt `GEMINI_MODEL` thành tên model Gemini hỗ trợ JSON có cấu trúc. Frontend chỉ gọi ShopGo. [GenerateContent của Gemini](https://ai.google.dev/api/generate-content)

Khi gọi Gemini, backend gửi câu hỏi, điều kiện, tối đa tám tin gần nhất của cùng cuộc trò chuyện, các sản phẩm đã lọc và tối đa bốn trích đoạn chính sách. Backend che các mẫu email và số điện thoại Việt Nam trong tin nhắn và điều kiện. Khách vẫn có thể tự nhập thông tin riêng tư khác. Câu hỏi chính sách thiếu nguồn được hướng sang liên hệ cửa hàng. Khi Gemini mất kết nối hoặc dữ liệu trả về không đọc được, Mầm chuyển sang tra danh mục tại ShopGo.

Nếu cấu hình cả hai nhà cung cấp, backend ưu tiên adapter riêng bên dưới cho phiên đã chọn cửa hàng. Lời chào, hỏi tên và các cuộc trao đổi xã giao phổ biến dùng được ngay cả khi chưa có API key. Các câu hỏi tự do có thể dùng Gemini ở cả hai loại phiên.

Khi Mầm hiểu khách muốn xem lịch sử mua, backend đọc các đơn đã nhận gần nhất của tài khoản đang đăng nhập. Mầm dùng số đơn khách hỏi, tối đa năm đơn mỗi lượt. Mỗi kết quả có mã đơn, ngày đặt, tổng tiền và tối đa ba dòng món. Gemini có thể trả về `action: "purchase_history"` để nhận diện một cách diễn đạt khác. Backend tự xác định tài khoản và truy xuất kết quả, rồi gửi chi tiết đơn thẳng về giao diện.

Kiến thức công khai về cách dùng ShopGo nằm trong [danh mục hướng dẫn](src/modules/ai-gateway/shopgo-guide.ts) và được dùng chung với giao diện `/huong-dan`. Mầm chọn bài theo nội dung câu hỏi và các lượt hỏi liên quan. Khi có Gemini, model có thể diễn đạt câu trả lời từ các bài được cung cấp và chỉ định `guideIds`. Backend kiểm tra các ID trước khi hiển thị liên kết. Khi Gemini chưa được bật hoặc gặp lỗi, Mầm trả lời các câu hướng dẫn đã khớp từ chính nội dung bài. Các chính sách đã duyệt vẫn được lấy theo phạm vi cửa hàng và ngày hiệu lực.

Backend gọi `POST /chat` tại AI_SERVICE_URL được cấu hình bởi người vận hành. Request dùng `Authorization: Bearer <AI_SERVICE_TOKEN>`; AI service phải kiểm tra danh tính dịch vụ trước xử lý. Dùng HTTPS khi chạy ngoài máy local, không cấp URL upstream từ input của khách. Redirect bị từ chối để tránh chuyển credential ngoài đích đã chọn.

## Request version 1

```json
{
  "contractVersion": 1,
  "message": "Lên giỏ bữa tối 4 người dưới 300k",
  "context": {
    "storeId": "4910464b-b301-4115-9a08-2d3b1cff1490",
    "budget": 300000,
    "constraints": ["Không dùng hải sản"]
  },
  "catalog": [
    { "skuId": "8f9981a4-3d56-4416-8904-09af8d38f900", "name": "Cà rốt", "unitPrice": 10000, "available": 10 }
  ]
}
```

Gateway xét các SKU đang bán, còn tồn và còn hạn tại cửa hàng. Tên hàng, mã, danh mục và từ khóa nguyên liệu được so khớp sau khi chuẩn hóa dấu tiếng Việt. Tối đa 40 ứng viên được đưa vào một lượt. Adapter riêng nhận các trường trong ví dụ trên.

## Response JSON

```json
{
  "answer": "Các món sau là gợi ý để bạn xem lại trước khi thêm giỏ.",
  "items": [{ "skuId": "8f9981a4-3d56-4416-8904-09af8d38f900", "quantity": 2 }],
  "documentIds": [],
  "modelVersion": "provider-model-prompt-version"
}
```

answer bắt buộc 1–5.000 ký tự; items tùy chọn, tối đa 20 SKU duy nhất, số lượng 1–1.000; documentIds tối đa 10 UUID, modelVersion tối đa 100 ký tự. Bỏ items khi không có đề xuất giỏ. Cả request/response phải dùng JSON; gateway giới hạn đọc response 64 KiB và timeout mặc định 8 giây, tối đa cấu hình 30 giây. Mỗi khách tối đa 20 lượt gọi mỗi phút.

Backend từ chối SKU không có trong catalog đã gửi, SKU ngừng bán, số lượng thiếu hoặc vượt ngân sách. Citation chỉ được tạo từ documentIds APPROVED, có hiệu lực và đúng store trong PostgreSQL. Việc kiểm tra metadata không chứng minh nội dung trả lời bám nguồn; AI service cần RAG/guardrails và eval theo docs/06-ai, đồng thời không khẳng định đã thay giỏ, đặt đơn, hoàn tiền hoặc an toàn dị ứng thiếu chứng cứ.

Nếu có items hợp lệ, backend tạo proposal 2 phút có preview và token xác nhận. Model không có công cụ apply, checkout, thu tiền hoặc chỉnh tồn. Khách xem preview và xác nhận qua API backend; trước apply backend kiểm tra lại toàn bộ dữ liệu. Không thay giỏ chỉ vì model trả lời “khách đã đồng ý”.

## Lỗi và audit

Với adapter riêng, timeout, mạng, redirect, non-2xx, JSON/schema sai hoặc response quá lớn trả AI_UNAVAILABLE. SKU ngoài danh mục trả AI_INVALID_RESPONSE. Nguồn trả về phải thuộc phạm vi cửa hàng và còn hiệu lực. Trace lưu hash của câu hỏi và phiên bản xử lý. `shopgo-catalog-v1` đánh dấu câu trả lời từ danh mục hoặc tài liệu tại ShopGo. Bảng tin nhắn lưu nội dung cuộc trò chuyện thành công theo chủ sở hữu.

Test tích hợp dùng một HTTP server giả để xác minh contract, danh tính dịch vụ, proposal không tự sửa giỏ và từ chối SKU bịa. Đó là test adapter, không là bằng chứng chất lượng một model AI thực.

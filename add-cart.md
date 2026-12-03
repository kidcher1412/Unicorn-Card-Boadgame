# Hướng dẫn cơ chế Card, Art và cách thêm Card mới vào game

Tài liệu này tổng hợp cơ chế hoạt động của hệ thống **Card** và **Artwork** trong *Unstable Unicorns Online*, cùng quy trình từng bước để thêm một lá bài mới hoạt động hoàn chỉnh trong game.

---

## 1. Cơ chế đọc & gắn Art vào trò chơi

Hệ thống hỗ trợ 2 nguồn ảnh (ảnh do người chơi tự upload trên trình duyệt sẽ ghi đè ảnh từ server cho riêng trình duyệt đó):

### 1.1. Tự động từ thư mục `art/` trên server (`server/art.js`, `server/index.js`)
- Server tự động quét thư mục `art/` ở gốc dự án (hoặc đường dẫn cấu hình qua biến môi trường `ART_DIR`).
- Quét đệ quy tối đa **4 cấp thư mục con** (`MAX_DEPTH = 4`, ví dụ `art/dragons/...`) và tối đa **5.000 file** (`MAX_FILES = 5000`).
- **Định dạng ảnh hỗ trợ:** `.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.avif`, `.svg`.
- **Cơ chế khớp tên (`buildManifest` & `normalizeText`):**
  - Lấy toàn bộ tên lá bài từ `allCardNames()` (gồm bộ gốc + tất cả các bản mở rộng).
  - Tên file và tên lá bài được chuẩn hóa về chữ thường, chuyển `_`, `-`, `.` và dấu câu thành khoảng trắng (`Neigh, M'Lord` ↔ `neigh_m_lord.jpg` ↔ `neigh-m-lord.webp`).
  - Lưu ý dấu nháy đơn trong từ như `M'Lord`: nếu viết liền `MLord` sẽ không khớp, cần thay bằng dấu cách/gạch nối/gạch dưới (`M Lord` / `m_lord`).
  - `candidateKeys()` tự động bỏ số thứ tự đầu file (`001 - Baby Unicorn (Pink).png`), bỏ hậu tố (`@2x`, `front`, `back`, `art`, `artwork`, `card`, `image`, `img`, `illustration`, `full`, `hd`), và bỏ số đếm cuối (`... 2`). File khớp chính xác tên chuẩn hóa sẽ luôn được ưu tiên.
- **Phục vụ ảnh:**
  - Client gọi `GET /api/art-manifest` (hoặc bấm nút **Rescan** trong *Manage Card Artwork*) để nhận bản đồ `art: { [cardName]: url }`.
  - Ảnh được phục vụ qua `/art/<đường_dẫn_tương_đối>?v=<mtime>`, nên chỉ cần thả ảnh mới vào `art/` là hiển thị ngay, **không cần restart server**.

### 1.2. Upload thủ công trên trình duyệt (`ArtStore` trong `client/src/App.jsx`)
- Người chơi có thể upload ảnh trực tiếp trong **Manage Card Artwork**, lưu vào `localStorage` (`uu_card_art`) dưới dạng Data URL.
- Chỉ phù hợp thêm lẻ vài lá vì `localStorage` giới hạn dung lượng (~5 MB).

---

## 2. Cơ chế đọc Card trong trò chơi

- **Bộ bài gốc (2nd Edition Base Deck):** định nghĩa trong hàm `createDeck()` tại `server/cards.js` thông qua:
  ```js
  makeCard(type, name, effect, description, emoji, qty, expansion)
  ```
- **Các bản mở rộng (Expansions):** định nghĩa trong `server/expansions.js` thông qua helper `c(type, name, effect, description, emoji, qty, expansion)` và đăng ký trong `EXPANSIONS`.
- **Các loại bài (`CARD_TYPES`):**
  - `baby_unicorn` (được tách vào **Nursery** khi bắt đầu ván)
  - `basic_unicorn`
  - `magical_unicorn`
  - `magic`
  - `instant`
  - `upgrade`
  - `downgrade`
- Khi khởi tạo ván chơi (`server/game.js`), server gộp `createDeck()` với các expansion được chọn trong phòng, tách `baby_unicorn` vào `nursery`, và xáo các lá còn lại vào `deck`.

---

## 3. Quy trình thêm một Card mới hoạt động trong game

### Bước 1: Chuẩn bị thông tin lá bài
Xác định đầy đủ các thuộc tính của lá bài:
- `type`: thuộc `CARD_TYPES`.
- `name`: tên lá bài (duy nhất nếu là lá mới).
- `qty`: số lượng bản sao trong bộ bài.
- `emoji`: biểu tượng hiển thị khi chưa có ảnh art.
- `description`: mô tả luật/hiệu ứng hiển thị trên lá bài và khi zoom.
- `effect`: `null` (với bài không có hiệu ứng như Basic/Baby) hoặc object `{ trigger, type, ... }`.

### Bước 2: Khai báo lá bài vào Server
- **Thuộc bộ gốc:** thêm vào `createDeck()` trong `server/cards.js`.
- **Thuộc bản mở rộng:** thêm vào expansion tương ứng trong `server/expansions.js`.
  - Nếu tạo một **expansion mới hoàn toàn**, cần đăng ký thêm metadata của expansion đó vào `EXP_META` trong `client/src/App.jsx` để hiển thị chọn được ở màn hình Lobby.

### Bước 3: Cài đặt logic Effect (nếu cần)
- **Trường hợp 1 — Dùng lại `effect.type` đã có sẵn** trong `server/game.js` (ví dụ: `EFFECTS.DRAW`, `EFFECTS.DESTROY`, `EFFECTS.STEAL`, `EFFECTS.ALL_DISCARD`, `pull_random_hand`, `protection_from_...`, v.v.):
  - Lá bài sẽ hoạt động **ngay lập tức**, không cần sửa thêm engine hay UI.
- **Trường hợp 2 — Tạo `effect.type` mới hoàn toàn:**
  1. **Server Engine (`server/game.js`):** cài đặt xử lý tại điểm kích hoạt tương ứng (`_enterTrigger`, `_executeMagic`, `_beginningPhaseBody`, `resolvePendingEffectImpl`, hoặc `_hasPassive` nếu là hiệu ứng thụ động).
  2. **Client UI (`client/src/App.jsx`):** nếu effect yêu cầu người chơi chọn mục tiêu trên bàn hoặc chọn nhiều lá:
     - Thêm vào `STABLE_EFFECTS` / `MULTI_SEL_EFFECTS` / `getCardTargetNeeds` (nếu cần chọn mục tiêu trước khi đánh).
     - Bổ sung giao diện prompt tương ứng trong phần xử lý `pendingEffect.type`.
  3. **Bot AI (`server/bot.js`):** bổ sung cách Bot xử lý `pendingEffect.type` mới để chế độ chơi với Bot không bị đứng lượt.

### Bước 4: Thêm ảnh Art cho lá bài
- Đặt file ảnh vào `art/` (hoặc thư mục con như `art/custom/`) với tên file khớp tên lá bài:
  - Ví dụ lá tên `Fire Fox Unicorn` → đặt file `art/Fire Fox Unicorn.png`.
- Mở **🖼 Manage Card Artwork** trong game (bấm **Rescan** nếu server đang chạy) để kiểm tra lá bài đã nhận ảnh và không còn nằm trong danh sách *Missing art*.

### Bước 5: Chạy kiểm thử xác nhận
Chạy các bộ test có sẵn trong `server/` để đảm bảo không có lỗi cú pháp, logic và đồng bộ UI–Server:

```bash
cd server
node test_cards.js
node test_client_server_target_consistency.js
```

Nếu bạn thêm lá bài mới có luật riêng, nên bổ sung thêm test case kiểm chứng vào `server/test_card_text_behavior.js`.


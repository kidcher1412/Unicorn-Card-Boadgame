# Luật chơi — Unstable Unicorns (bản engine online)

> Tài liệu mô tả **đúng những gì engine đang thực thi** trong `server/game.js`
> (build hiện hành trên cổng 3001), KHÔNG phải luật giấy của board game gốc.
> Mỗi luật kèm bằng chứng `game.js:dòng`. Cập nhật: 2026-12-05.

---

## 1. Thành phần & thiết lập ván chơi

| Hạng mục | Luật engine | Bằng chứng |
|---|---|---|
| Số người chơi | Tối thiểu **2** (tối đa theo phòng) | `game.js:104, 246` |
| Deck chính | Trộn đều (shuffle) các lá **Base Deck đã chọn** (mặc định `2nd_edition`; muốn dùng **NSFW** thì chọn `nsfw_base` ở phòng chờ) **+** các expansion đã chọn, **trừ** bài Baby Unicorn | `game.js:247–249` |
| Nursery (vườn trẻ) | Toàn bộ **Baby Unicorn** của base + expansion tách riêng thành pile `nursery`, trộn đều | `game.js:250–251` |
| Bài khởi đầu | Mỗi người nhận **1 Baby Unicorn từ nursery** vào Stable + **5 lá trên tay** từ deck | `game.js:252–254` |
| Thứ tự lượt | `playerOrder` được **trộn ngẫu nhiên**, người đầu là vị trí 0 | `game.js:256–257` |
| Điều kiện thắng | Đếm **≥ 7 Unicorn trong Stable** (mặc định 7, host chỉnh được **4–10**) | `game.js:116, 236–238, 5532` |

## 2. Cấu trúc một lượt (4 pha, chạy tuần tự)

`BEGINNING → DRAW → ACTION → END` (`game.js:258, 1057, 1080, 1523`)

### 2.1 Pha Beginning (`_beginningPhase`, game.js:708–794)
- Người bị hiệu ứng "skip turn" sẽ **mất luôn lượt** (`game.js:714`).
- **Flare Gun**: những người khác được mời chơi Flare Gun *trước khi* pha này bắt đầu; nếu không bị Neigh, nạn nhân **bỏ cả Beginning lẫn Draw** (`game.js:717, 721–740, 1196–1211`).
- Quét các bài trong Stable có hiệu ứng `trigger:'beginning'`:
  - Hiệu ứng **bắt buộc** được xếp hàng chờ (queue) và thực thi;
  - Hiệu ứng **tùy chọn** (optional) gộp thành một prompt `beginning_optional_choices` cho người chơi tự chọn (`game.js:777–790`).
- Downgrade bị vô hiệu hóa tập thể (Dragon's Blessing) sẽ không kích hoạt (`game.js:778`).

### 2.2 Pha Draw (game.js:1042–1058)
- Rút **1 lá** + số lá cộng thêm của mọi Upgrade có `trigger:'draw_phase'` (ví dụ Beautiful Rainicorn +1… tức mỗi upgrade `draw n`).
- Nếu có passive `skip_draw` (Hex)… → bỏ qua pha rút.
- **Trapped Chest** có thể thay thế lần rút này bằng mini-game.
- Passive `play_two_cards` (Double Dutch…) cấp **1 hành động phụ** cho pha Action.
- Deck hết → **trộn discard pile thành deck mới** ("Deck reshuffled"); cả hai hết → không rút (`game.js:4821`).

### 2.3 Pha Action (game.js:1094–1161, 1516–1531)
Mỗi lượt người chơi được làm **một trong hai**:
1. **Đánh 1 lá bài** từ tay (Unicorn / Magic / Upgrade / Downgrade), hoặc
2. **Rút 1 lá thay vì đánh** → hết lượt (`game.js:1066–1087`).

Số hành động = `1 + extraActionsThisTurn` (thẻ bài như Double Dutch, Totally Not Two Unicorns… có thể tăng) (`game.js:1517`).

**Chặn khi đánh bài** (engine trả `error` rõ ràng — đây là chuẩn để QA đối chiếu):
| Ràng buộc | Dòng |
|---|---|
| Không được đánh bài **Instant** làm hành động (Instant chỉ chơi "để đáp trả", ví dụ Neigh) | `1103` |
| `requires_basic_in_stable`: cần có Basic Unicorn trong Stable | `1102` |
| **Broken Stable**: không được đánh Upgrade | `1104` |
| **Brain Freeze**: không được đánh Instant/Neigh | `1106` |
| **Anti-Magic Bubble**: không được đánh Magic | `1108` |
| **Oceloticorn**: không được đánh Neigh; Elusive Oceloticorn chặn Neigh của người khác | `1109, 1226` |
| hiệu ứng cần mục tiêu Stable (STEAL/DESTROY/RETURN…) nhưng chưa chọn lá đích | `1118–1125` |
| hiệu ứng cần mục tiêu Player (DOWNGRADE, SKIP_TURN, TRADE_HANDS…) nhưng chưa chọn người | `1121–1126` |
| `targetOwner:'opponent'` mà lại chọn chính mình | `1129` |
| Magic có `targetType` (unicorn/upgrade/…) nhắm sai loại bài | `1133–1138` |
| Luật hạn chế của bài **trên sân đối thủ** (Queen Bee chặn Basic của người khác, block babies, Humbug chặn Magical…) — xem bộ đếm `playBlockReason` | `~4858` |

Sau khi đánh: bài của người chơi **trên tay bị trừ, hiệu ứng được xếp hàng chờ** rồi mới thực thi khi cửa Neigh đóng (`game.js:1140–1160, 1500–1533`).

### 2.4 Pha End (game.js:5445–5479)
- Trả các **temp steal** (No Strings Attached…) về chủ cũ.
- **Giới hạn bài trên tay = 7**, kiểm tra cho *mọi* người chơi; ai thừa phải discard bớt (`end_discard`).
- Giới hạn tay bị cộng/trừ bởi các hiệu ứng `reduce_hand_limit / increase_hand_limit / all_hand_limit_reduce`; Downgrade bị Dragon's Blessing vô hiệu không tính (`game.js:5425–5443`).

## 3. Cửa sổ Neigh & chuỗi phản-Neigh (quan trọng nhất cho UX)

Toàn bộ logic: `game.js:1140–1148, 1213–1269`

1. Mỗi lá bài được đánh ra **mở cửa sổ Neigh** cho mọi người khác, **trừ** khi:
   - bài có `effect.unneighable` (Wrecking Ball, Elusive Oceloticorn…), hoặc
   - người đánh được **Yay Unicorn** bảo vệ (`cards_cannot_be_neighed`) (`game.js:1142`).
2. Ai đó chơi **Neigh** → bài đó vào discard, chuỗi `neighChain` mở, chuyển sang **cửa sổ Super Neigh**: bất kỳ ai (kể cả chủ bài cũ) được chơi Neigh **chặn lại lá Neigh** (`game.js:1238–1252`).
3. Chuỗi có thể **dài tùy ý** (Neigh → Super Neigh → Neigh-of-Super…). Các lá **Super Neigh** (neigh-of-neigh chính thức, `effect.super`) thì **không thể bị Neigh** (`game.js:1240`).
4. Khi người giữ lá trên cùng xác nhận "hết người chặn" (`resolveNeigh`), **toàn bộ chuỗi phân định theo số chẵn/lẻ**:
   - **Lẻ** lá Neigh → lá Neigh cuối thắng → **bài gốc bị chặn**, về discard;
   - **Chẵn** → mọi Neigh bị bẻ → **bài gốc được giải quyết** đúng mô tả.
5. Kết quả được công khai: `stateFor` broadcast `pendingCard` trong suốt **cả hai cửa sổ** để client hiển thị chip đỏ "🚫 Neighed!" quấn xích, và hiệu ứng xích-đứt khi phản-Neigh thành công (`game.js:5564–5569`).

## 4. Thực thi hiệu ứng bài — khớp mô tả in trên lá

- Khi bài vào Stable: trigger `enter` bắn ngay (`_onUnicornEntered`), trigger `on_stolen` chỉ bắn **khi bị cướp** (Unicorn Cuckold — bản đã sửa R33), `beginning` bắn đầu lượt… (`game.js:777, 1114–1117, _onStolenTriggers`).
- **Không giới hạn cứng số bài trong Stable** — engine không chặn Stable đầy; điều kiện thắng đóng vai trò giới hạn thực tế (chỉ một số hiệu ứng yêu cầu `stable.length>=2` khi hy sinh…).
- "DISCARD a card" **không ghi "at random"** = chủ bài **tự chọn lá bỏ** — engine luôn queue prompt chọn bài, không bỏ bừa (`game.js:4826–4832`).
- Bài bị trung hòa diện rộng (Blinding Light: mọi Magical Unicorn thành Basic) thì hiệu ứng bị bỏ qua (`game.js:5430, 751`).
- Win-check chạy sau **mọi** hiệu ứng và sau mọi pha (`game.js:656, 672, 703, 1519`); các passive phong tỏa thắng: `cannot_win`, `cannot_win_with_basic`, `unicorns_are_pandas`; `need_one_fewer_with_baby` giảm 1 điều kiện; `count_as_two/count_double` tính 2 unicorn (`game.js:5531–5541, 5526`).

## 5. Loại bài trong hệ thống

`basic_unicorn · magical_unicorn · baby_unicorn · upgrade · downgrade · magic · instant` — trong đó Baby chỉ lên Stable bằng nursery/hiệu ứng; Instant (Neigh) chỉ chơi để đáp trả; Magic/Instant dùng xong về discard, Unicorn/Upgrade/Downgrade nằm lại Stable (`game.js:1103` + `_resolveCardEffect` switch theo `card.type`, `game.js:1535+`).

## 6. Đã kiểm chứng bằng suite tự động (để tin vào "khớp mô tả")

- **694 lá** được quét theo CSV mô tả: `server/csv_card_sweep.js` — trạng thái 2026-12-05: 0 HARD, 2 SOFT (Nymphicorn NOOP là artifact của harness).
- 326 bài test hành-vi-theo-text (`test_card_text_behavior.js`), 36 bot tests, 44 integration, 47 neigh-settle — toàn bộ xanh ở build đang chạy.

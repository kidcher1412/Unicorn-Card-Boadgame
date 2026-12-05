# Test Cases — Unicorn Card Game QA Audit (scope: 2nd Edition Base + NSFW Base + NSFW Expansion)

Quy ước: TC-ID | Mục tiêu | Các bước | Kết quả mong đợi | Trạng thái | Bằng chứng.
Trạng thái: PASS / FAIL / PARTIAL / BLOCKED / NOT TESTED. "Live" = thao tác thật trên http://localhost:5173/ (room 25VNGQ, 1 human + 4 bot Medium); "Harness" = engine scenario (simulate_all_cards / csv_card_sweep / test_card_text_behavior).

## A. Application discovery & setup

| TC | Mục tiêu | Các bước | Expected | Kết quả | Evidence |
|---|---|---|---|---|---|
| TC-A01 | Home screen render | Mở http://localhost:5173/ | Form tên, Create New Game, Play vs Bot (Easy/Medium/Hard), Join room, Spectate, Tutorial, Card Artwork, FX/Sound, card size A−/A+ | PASS (live) | EV-001 |
| TC-A02 | Tạo phòng | Nhập tên "QA Auditor" → Create New Game | Room code 6 ký tự, host badge, lobby 1/8 | PASS (live) | EV-002 |
| TC-A03 | Chọn base deck | Click hàng "NSFW Base Deck" | ✓ xuất hiện, tổng card tăng 127→257 | PASS (live) | EV-003 |
| TC-A04 | Age gate NSFW expansion | Click hàng NSFW expansion | Modal "Adults Only 18+" hiện, phải xác nhận mới bật; tổng 257→289 | PASS (live) | EV-004 |
| TC-A05 | Age gate NSFW **base deck** | Click hàng NSFW Base Deck (18+) | (Kỳ vọng nhất quán: có xác nhận 18+) | FAIL-UX: base deck 18+ bật không cần xác nhận, chỉ expansion có gate — xem UX-002 | EV-003 |
| TC-A06 | Thêm 4 bot | Click "🤖 Add Bot" ×4 (Medium) | PLAYERS 5/8, 4 bot Medium có nút ✕ remove | PASS (live) | EV-005 |
| TC-A07 | Start + loading gate | Click Start Game | Loading "READY?" → chia bài, mỗi người 1 Baby + 5 hand, deck 251 (289 − 25 hand − 13 babies còn lại…) | PASS (live) | EV-006 |
| TC-A08 | Cấu hình deck đúng scope | Đọc settings qua event game_start | baseDecks=[2nd_edition, nsfw_base], expansions=[nsfw] | PASS (live, event trail) | logs/room-25VNGQ-events.jsonl |

## B. Turn structure & phases

| TC | Mục tiêu | Các bước | Expected | Kết quả | Evidence |
|---|---|---|---|---|---|
| TC-B01 | DRAW phase khóa hand | Đến lượt, phase DRAW, click lá trên tay | Không chọn được, không có nút Play; banner "YOUR TURN — DRAW ↓" | PASS (live) | EV-007 (so sánh), ghi chú UX-003 |
| TC-B02 | Rút bài | Click "🎴 Draw Card" | Hand +1, phase → ACTION, deck −1 | PASS (live, event draw_card) | events seq 117, 161 |
| TC-B03 | Play card ACTION | Chọn Americorn → "▶ Play" | Card spotlight, neigh window mở, "⏳ Waiting on …" | PASS (live) | EV-008 |
| TC-B04 | Neigh chặn (lẻ) | Bot Neigh Americorn | chainLen 1 → blocked, card vào discard, action tiêu hao, lượt qua người kế | PASS (live, events 59–66) | events.jsonl |
| TC-B05 | Neigh không chặn (chẵn/không ai) | Sextra-Terrestrial không bị Neigh | played_untouched → effect prompt cho người đánh | PASS (live, events 164–167) | EV-011 |
| TC-B06 | Hand limit toàn cục ở END | Glitter Gus 8 lá sau khi bị return card | END phase của lượt tôi → end_discard cho Glitter Gus, discard 1 lá | PASS (live, events 171–172) | events.jsonl |
| TC-B07 | "Draw instead" | ACTION phase click "🎴 Draw instead" | Rút 1, kết thúc lượt (action_draw) | PASS (live, bot Glitter Gus seq 156; human sẽ test) | events.jsonl |

## C. Effect prompts & targeting

| TC | Mục tiêu | Các bước | Expected | Kết quả | Evidence |
|---|---|---|---|---|---|
| TC-C01 | Prompt chọn mục tiêu | Sextra enter → "Click any card in any stable to RETURN to hand" + Skip | Chỉ card đối thủ selectable; card mình không selectable | PASS (live) | EV-011 |
| TC-C02 | Click mục tiêu không hợp lệ | Click Baby của chính mình khi prompt return | Không resolve; kỳ vọng có feedback giải thích | PARTIAL (live): chặn đúng nhưng im lặng hoàn toàn — UX-004 | EV-012 |
| TC-C03 | Click mục tiêu hợp lệ | Click Greedy Flying Unicorn (Glitter Gus) | return_to_hand tức thì (1 click, không cần confirm), effect đóng, lượt tiếp | PASS (live, events 170–171) | EV-013 |
| TC-C04 | "you may" skip | Prompt có nút Skip | Skip đóng effect không thi hành | NOT TESTED (live) — sẽ test ở ván sau; harness: checkMaySkip pass | matrix.json |
| TC-C05 | Prompt chữ vs luật | So chữ prompt "any stable" với text lá "another player's Stable" | Chữ prompt phải khớp phạm vi luật | FAIL-UX (wording): prompt nói "any stable" nhưng chỉ opponent hợp lệ — UX-005 | EV-011 |

## D. Card rules validation (209 lá in-scope)

| TC | Mục tiêu | Phương pháp | Kết quả | Evidence |
|---|---|---|---|---|
| TC-D01 | Presence + type + description parity từng lá | build_matrix.js so CSV ↔ implementation (209 unique) | PASS 209/209, 0 paraphrase | card-validation/matrix.md |
| TC-D02 | Behavior từng lá (enter/beginning/on_leave/passive/neigh) | simulate_all_cards scenarios trong engine thật | PASS 209/209 (0 NOOP/BLOCKED/FAIL in-scope) | card-validation/matrix.json |
| TC-D03 | Clause probes (end-turn return, you-may, each-player) | csv_card_sweep full 694 lá | 0 HARD; 2 SOFT (Nymphicorn Control/Chaos — NGOÀI scope) | logs/sweep-run.log |
| TC-D04 | Card-text behavior regression | test_card_text_behavior.js | 326 passed / 0 failed | logs/card-text-behavior.log |
| TC-D05 | Live verification từng lá đã đánh | Đối chiếu event trail với text lá | Đang tích lũy theo ván chơi | events.jsonl + EV-* |

## E. Bot behavior

| TC | Mục tiêu | Expected | Kết quả | Evidence |
|---|---|---|---|---|
| TC-E01 | Bot chơi đúng lượt, không treo | Turn trail liên tục, không lặp | PASS (quan sát ~30 lượt, events 1–190) | events.jsonl |
| TC-E02 | Bot Neigh hợp lệ | Chỉ Neigh khi có instant, chain đúng parity | PASS (Rainbow Rex 2 neigh, chainLen 1 blocked) | events 59–66, 120–123 |
| TC-E03 | Bot resolve prompt | Bot tự chọn/skip đúng luật (sacrifice_then_revive optional skip) | PASS (events 79–80) | events.jsonl |
| TC-E04 | Bot không hành động ngoài lượt | Không có play_card ngoài turn | PASS (trail kiểm tra) | events.jsonl |

## F. UX / feedback (chi tiết trong báo cáo chính)

| TC | Mục tiêu | Kết quả | Evidence |
|---|---|---|---|
| TC-F01 | Turn banner rõ ràng | PASS — "👑 YOUR TURN — DRAW ↓ / ACTION ▶ / END" | EV-007+ |
| TC-F02 | Card selected có nút Play rõ | PASS — "▶ Play 🦄 …" | EV-007 |
| TC-F03 | Feedback khi click card không hợp lệ | PARTIAL — im lặng (UX-003/004) | EV-012 |
| TC-F04 | Neigh window có countdown/thông báo chờ | PASS — "⏳ Waiting on Rainbow Rex…" | EV-008 |
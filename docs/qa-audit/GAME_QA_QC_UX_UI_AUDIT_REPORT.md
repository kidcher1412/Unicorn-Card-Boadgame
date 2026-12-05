# GAME QA/QC & UX/UI AUDIT REPORT — Unstable Unicorns (online)

- **Audit date:** 2026-12-05 (session span 2026-12-04 → 2026-12-05)
- **Auditor:** Qoder agent acting as Senior QA/QC + UX/UI auditor (human player seat: "QA Auditor")
- **Build under test:** GUI 2.2.1 + API 2.3.1alpha (server `ENGINE_BUILD` stamp verified in `game_start`)
- **Mandate:** master prompt "FULL GAME QA/QC, GAME RULES VALIDATION & UX/UI AUDIT" — play the real app, no source modifications during audit, evidence-only conclusions.
- **Companion deliverables:** `evidence/` (66 screenshots), `logs/` (event trails + test logs), `test-cases/TEST-CASES.md` (game 1), `test-cases/TEST-CASES-GAME2-UI.md` (game 2 + UI), `card-validation/` (matrix, sweep, live validation).

---

## 1. Executive Summary

The game is **functionally solid and close to shippable**. Two full live sessions (1 completed game to a win screen, 1 deep-coverage game) plus the entire automated harness (server 1,936 assertions + 40 bot playthroughs, client 404 DOM tests, 209-card behavior matrix, 694-card CSV sweep) show **zero crashes, zero console errors, and correct core rules** (turn structure, Neigh parity chains, 30 s neigh fallback, hand limits, sacrifice/steal/destroy targeting, win condition).

However the audit found **one High-severity rules/engine bug** that silently skips a player's Draw and Action phases (BUG-002), **one Medium widespread UI mislabel** affecting 37 shared effect types (BUG-001), and a set of Low/UX issues (sacrifice banner wording, NSFW base-deck age-gate inconsistency, silent invalid clicks, fizzle feedback buried in the log, tutorial cosmetic).

**Verdict: READY WITH CONDITIONS** (section 15). Conditions: fix BUG-002 (P1) and BUG-001 (P2), and make the NSFW age gate consistent (P2), each with a regression test, before public release.

Headline numbers:

| Metric | Result |
|---|---|
| Live games played | 2 (room 25VNGQ completed; WAJ21O closed after coverage) |
| Live events captured | 561 (game 1) + 348+ (game 2), deduped JSONL |
| Screenshots | 66 (EV-001…EV-068, two numbers unused — see §12) |
| In-scope cards | 289 physical (127 + 130 + 32); 209 unique definitions |
| Card behavior matrix | 209/209 PASS (49 wording-paraphrase notes, informational) |
| CSV sweep (all decks) | 694 cards: 0 HARD, 2 SOFT (both OUT of scope) |
| Server test suite | 1,936 assertions + 40 bot games, 0 failed |
| Client DOM suite | 404/404 |
| Console errors / warnings | 0 / 1 benign startup WS warn |
| Bugs filed | 4 (1 High, 1 Medium, 2 Low) + 4 UX findings |

---

## 2. Test Environment

| Item | Value |
|---|---|
| OS | Windows 10.0.26100 (x64), Git Bash shell |
| Server | `node server/index.js`, port 3001 (restarted 2026-12-04T22:52 with current ENGINE_BUILD) |
| Client | Vite dev server, port 5173, played in Qoder in-app Browser (viewport 946×785) |
| Automation | `@qoder-space/in-app-browser` SDK via persistent Node REPL: `evaluateScript`, `take_screenshot`, `snapshot`, `listConsoleMessages`; synthetic PointerEvents for DnD |
| Observation | WS spectator + `dev_auth` → `state.events` trail, JSONL per room (`logs/observe_room.js`) |
| Players | 1 human (QA Auditor) + 4 Medium bots: Rainbow Rex, Sparkle Sam, Glitter Gus, Chaos Cassie |
| Rooms | 25VNGQ (game 1), WAJ21O (game 2) |
| Deck config | baseDecks = [2nd_edition, nsfw_base], expansions = [nsfw]; win = 7 |
| Source tree | READ-ONLY during audit (no product file modified; all tooling lives in `docs/qa-audit/`) |

Limitations: in-app Browser offers no device/touch emulation and no viewport resize; mobile layout therefore NOT TESTED (§9). `automation.drag` (UID-based) does not drive the app's pointer-event DnD; synthetic PointerEvent sequences were used instead and reproduce the real handler path.

## 3. Scope & Methodology

**In scope:** 2nd Edition Base Deck, NSFW Base Deck, NSFW Expansion only. **Out of scope:** Control, Chaos, Diamond, Dragons, Legend, Rainbow Apocalypse, Adventures, Christmas, Nightmares (sweep still ran over all 694 cards; the 2 SOFT findings are Nymphicorn Control/Chaos = out of scope).

Method layers:
1. **Live play** — real clicks/drags/prompts in the browser, 1 human + 4 bots, two rooms; every claim backed by a screenshot and/or event seq.
2. **Event-trail verification** — server `state.events` (seq/t/cat/kind/result/chainLen) cross-checked against UI state after each action; this caught two false alarms (stale window clicks) and one real bug (BUG-002).
3. **Harness** — `csv_card_sweep.js` (via wrapper `card-validation/run_sweep.js`), `card-validation/build_matrix.js` (per-card presence/type/description/behavior for the 3 in-scope decks), full `server npm test`, `client npm run test:dom`.
4. **Code review (read-only)** — root-cause localisation for each bug with file:line.
5. **Honest gaps** — anything not exercised is marked NOT TESTED with a reason (§13).

Neigh-window discipline: windows stay open exactly `MIN_NEIGH_WAIT_MS = 30000` (game.js:23) when unanswered; detection + reaction were executed in single automation cells to avoid false "missed window" conclusions.

## 4. App & UI Overview

Surfaces exercised: home/lobby (name, bot difficulty, win condition 5–8, deck toggles, expansions with 18+ gate), game board (opponent stables with counts/hand badges/zoom, own stable, hand panel with resize/collapse/zoom, Last Played panel, discard top), prompt banners (neigh vote, super-neigh, beginning chooser single & multi, target pickers, multi-select discard, search-deck lists), 📜 log, 🗑️ discard browser, 🔍 card zoom, ⤢ per-player board zoom, 💬 chat,  Report wizard (2 steps + persisted log), ✨ FX & sound settings (11 switches + volumes + reset), 📖 tutorial (7 topics, 2 interactive practice drills), card-size A−/A+, game-over standings.

Visual language: dark theme, purple = suggestion/legal target, green = armed/confirm, red chains = blocked-by-Neigh; spotlight banner shows the casting card with full text. Consistent and readable at desktop size.

## 5. Gameplay Results

**Game 1 (25VNGQ, completed):** 5 players, 289-card pool. Final: 🥇 Sparkle Sam 7🦄 (win by Stoner Unicorn, seq 557–560), 🥈 Glitter Gus 6, 🥉 QA Auditor 5, 4. Rainbow Rex 5, 5. Chaos Cassie 5. Game-over screen with FINAL STANDINGS captured (EV-033). 41 neigh windows: 8 blocked / 33 played_untouched; 2 compound Neigh-Motherfucker forced discards; 1 AFK 30 s fallback; global hand-limit discard fired cross-player.

**Game 2 (WAJ21O, closed by auditor after coverage):** verified upgrade play, super-neigh counters (chain=2 resolved ×2), explicit pass, beginning chooser single+multi, move+steal, search-deck picks (4 and 30 options), sacrifice→draw 2, action "Draw instead", own hand-limit discard 2, drag-drop Neigh, all-player forced discard (Horrifying Impaling). **BUG-002 reproduced here** (beginning-phase steal → enter search pick → turn skipped). Room left running; no win screen for game 2 (game 1 supplies that evidence).

Rules confirmed live (both games): DRAW-phase hand lock; draw→ACTION; one play per action (or Draw instead); Neigh parity (odd = blocked, even = resolves); super-neigh window same 30 s floor; forced-discard compounds; hand limit 7 enforced for ALL players at every end phase; babies are legal sacrifice/destroy targets; downgrade player-picker then Play; stable-target confirm flow; multi-select counters with toggle-off; win at 7 unicorns.

## 6. Card Deck Inventory

| Deck | Physical cards | Unique definitions in matrix |
|---|---|---|
| 2nd Edition Base | 127 | included |
| NSFW Base | 130 | included |
| NSFW Expansion | 32 | included |
| **Total in scope** | **289** | **209** |

Lobby counter showed "~289 cards" with exactly this config (EV-042); deck/discard counters tracked every draw/play/discard (📦252→… , 🗑0→15). Full per-card inventory with types, qty, effect types and triggers: `card-validation/matrix.md` / `matrix.json`.

## 7. Card Effect Validation

- **Matrix (in-scope, automated behavior):** 209/209 PASS — presence, type, description parity (normalized), and behavior scenarios (play/beginning/on-leave/passive) per card. 49 cards carry an informational `DESC_PARAPHRASE` note (implementation wording paraphrases the CSV; semantics verified equal) — wording-review backlog, not failures.
- **CSV sweep (all decks):** 694 cards, 0 HARD failures, 2 SOFT (Nymphicorn Control + Chaos — out of scope).
- **Card-text behavior suite:** 326/326.
- **Live validation:** ~35 cards exercised in real games with seq + screenshot evidence — `card-validation/LIVE-VALIDATION.md`. Includes the BUG-002 repro (Polyamorous + The Great Narwhal) and its ACTION-phase control (Classy Narwhal, correct).
- **Not exercised live:** deck-exhaustion reshuffle, own super-neigh counter click, remaining NSFW expansion cards — harness-covered or NOT TESTED (§13).

Per-card statuses (PASS/FAIL/PARTIAL/BLOCKED/NOT TESTED) live in `matrix.json` (automated) and the two TEST-CASES files (live). No in-scope card has a behavior FAIL; the only rule-level FAIL is the phase-skip engine bug BUG-002, which is trigger-path dependent rather than card-specific.

## 8. Bot AI Assessment

Medium bots, live + harness:
- **No stalls:** every bot turn completed; neigh fallback exactly 30 s; 40 harness playthroughs, 0 crashes.
- **Neigh discipline:** game 1 bots played 7 neighs / 15 passes; game 2 produced 2 super-counters (Rex Neigh-Motherfucker on Sam's Neigh; Gus Hell Neigh on my Neigh) with correct chain parity and compound forced discard.
- **Effect competence:** bots resolved search-deck picks (Rex → Narwhal Torpedo), beginning choosers, decline paths (Rex declined Rhinocorn destroy), and multi-step swaps.
- **Decision quality (observed):** Sam's Unicorn Swap traded a baby for Rex's Great Narwhal (tempo-positive); Gus countered my Neigh to protect Cassie's play (coalition-ish behavior emerges from threat evaluation). No illegal targets observed in 348+ game-2 events.
- **Gaps:** difficulty tiers not compared live (all Medium); Hard/Easy only harness-covered (`test_bot.js`, `test_bot_playthroughs.js`).

## 9. UX/UI Audit

**Strengths:** consistent purple→green targeting language; red-chain blocked state; spotlight with full card text; guided tutorial drills with highlights; per-player board zoom; readable log; persisted bug reports with attached match log; FX granularity with reset.

**Findings:**
- **UX-001 (Medium, consistency/compliance):** NSFW **Base Deck** toggle has NO 18+ gate while the NSFW **Expansion** does (App.jsx:2278 `toggleExp` vs :2289 `toggleBaseDeck`; gate modal :2318–2340). Same adult content, different assurance. EV-003/004/042.
- **UX-002 (Low):** invalid clicks are silent no-ops outside typed hand prompts (which do shake, R40). E.g. clicking an opponent card with no pending target effect gives no feedback (EV-012).
- **UX-003 (Low):** fizzle explanations appear only in 📜 log ("no Upgrades or Downgrades to target"), not inline on the banner (Kink Shame, EV-021). Players may think the card malfunctioned.
- **UX-004 (Low, cosmetic):** tutorial practice hand never consumes played cards (static `TUT_HAND`, App.jsx:1770/1906); drills still teach correctly (EV-038).
- **BUG-001/BUG-003** below are also UX-facing (wrong names / wrong wording on banners).
- **Mobile/touch:** NOT TESTED — no emulation available; pointer-drag handler path verified synthetically and via 404 DOM tests; responsive CSS not exercised. Honest gap, not a pass.

## 10. Bug Reports

### BUG-001 — Prompt banners mislabel shared effect types (Medium, P2, UI/rules presentation)
- **Repro:** play Unexpected Miracle (discard_then_nursery) or Black Market Baby (take_from_nursery path) → banner title reads "Mother Goose Unicorn — …" although a different card is resolving. Reproduced twice live.
- **Expected:** banner names the actual source card. **Actual:** hardcoded canonical name per effect type.
- **Root cause:** client prompt-title map hardcodes names for shared effects, ignoring `pendingEffect.sourceName/sourceCard` which the server sends correctly (verified seq 310/316).
- **Location:** `client/src/App.jsx:5280–5320`, esp. :5301 (`choose_opponent_discard` → 'Annoying Flying Unicorn'), :5303 (`take_from_nursery` → 'Mother Goose Unicorn'). 37 shared effect types among in-scope cards (computed from matrix.json).
- **Fix:** title = `pendingEffect.sourceName || pendingEffect.sourceCard?.name || fallbackMap[type]`; keep map only as fallback.
- **Regression:** DOM test asserting banner title equals `sourceCard.name` for every shared effect type (extend `client/test_dom.cjs`).
- **Evidence:** EV-019, EV-030; events 25VNGQ seq 310/316.

### BUG-002 — Beginning-phase enter-triggered pick effects skip the turn's Draw AND Action (High, P1, engine/rules)
- **Repro:** beginning phase → activate Polyamorous Unicorn → move it to Sparkle Sam and steal The Great Narwhal → Narwhal's enter effect queues `search_deck_pick` → take a card → **turn immediately passes to next player; no Draw, no Action** (room WAJ21O seq 171–189: no `draw_card`/action for QA Auditor).
- **Expected:** after the pick, return to the turn player's DRAW phase. **Actual:** `_effectDone()` sets phase END and advances turn.
- **Root cause:** effects queued by enter triggers during BEGINNING lack the `fromBeginning` stamp, so their resolver returns `done()` instead of `doneB()`. Manual stamps exist at some call sites (game.js:814, 3365, 3796) but not on the generic enter-trigger path.
- **Location:** `server/game.js:1698` (`_searchDeckPick` queues without stamp), :1717–1751 (`_enterTriggerImpl` queues), :5399 (`_stealCardImpl` fires enter trigger), :650–665 (`_effectDone` → END), :666–687 (`_effectDoneBeginning`), :512–517 (stamp helper + comment acknowledging this exact hazard).
- **Blast radius:** any beginning-phase steal/revive/place of a card whose enter effect queues a pick/prompt (Narwhal family, Ancestor-style sacrifice searches, …). Control case proves path-dependence: Classy Narwhal enter during ACTION resolves correctly (seq 314–322).
- **Fix (suggested):** stamp `fromBeginning = true` on every effect queued while `this.phase === PHASES.BEGINNING` (centralise in `_queueEffect`, game.js:489), or stamp the shifted effect inside `_effectDoneBeginning`; audit reactive exceptions (flare/trojan offers) explicitly.
- **Regression:** integration test — beginning-phase steal of The Great Narwhal, resolve pick, assert `phase === DRAW` and a `draw_card` event for the turn player; add to `test_integration.js` / `test_deep_flow_verification.js`.
- **Evidence:** EV-058/059/060; events WAJ21O 171–189; filed in-game via 🐛 wizard as `WAJ21O-20261205-233214` (persisted `server/logs/reports/index.json`, copy in `logs/bug-report-WAJ21O-20261205-233214.json`).
- **Note:** all existing harness suites pass despite this bug — the beginning-enter-pick path is a harness coverage gap (§13).

### BUG-003 — sacrifice_any banner says "a unicorn" but any card is legal (Low, P3, UI text)
- **Repro:** activate Caffeine Overload ("you may SACRIFICE a card, then DRAW 2") → banner: "Click a unicorn in YOUR stable to SACRIFICE it".
- **Expected:** wording matches card text and gating (any card). **Actual:** unicorn-only wording; gating accepts any card (client `SAC_ANY`, App.jsx:3578/3594; server queues `sacrifice_any`, game.js:870).
- **Location:** `client/src/App.jsx:5208` (single string for all `needsSacrifice` types).
- **Fix:** branch text: SAC_ANY → "Click a card in YOUR stable to SACRIFICE it"; keep unicorn wording for unicorn-only types.
- **Regression:** DOM test on banner text per sacrifice effect type.
- **Evidence:** EV-064.

### BUG-004 — `csv_card_sweep.js --json=` path off-by-one (Low, P3, tooling)
- **Repro:** `node csv_card_sweep.js --json=out.json` → ENOENT on `=out.json`.
- **Root cause:** `jsonArg.slice(6)` at `server/csv_card_sweep.js:361` should be `slice(7)` (`--json=` is 7 chars).
- **Fix:** slice(7). **Workaround used (no source edit):** `docs/qa-audit/card-validation/run_sweep.js` wrapper.
- **Regression:** CLI smoke test asserting the JSON file lands at the given path.
- **Evidence:** `logs/sweep-run.log`.

### UX findings (tracked as UX-001…UX-004 in §9; severities Medium/Low/Low/Low)

## 11. Code-Level Recommendations

1. **Centralise beginning-phase stamping** (BUG-002) in `_queueEffect` instead of 6+ manual call sites; the helper comment at game.js:507–511 already documents the failure mode — make the invariant structural.
2. **Single source of truth for prompt titles** (BUG-001): derive from `pendingEffect.sourceName/sourceCard`; delete hardcoded names except fallbacks.
3. **Banner text table keyed by effect semantics** (BUG-003): reuse the client's existing SAC_ANY/SAC_BASIC/SAC_MAGICAL sets for wording, not only gating.
4. **Age-gate policy function** (UX-001): one `requiresAgeGate(deckOrExp)` used by both toggles.
5. **Inline fizzle notes** (UX-003): surface the existing log explanation as a banner subline.
6. **Invalid-click feedback** (UX-002): reuse the R40 `.hand-pick-reject` shake/toast for stable clicks with no legal action.
7. **Tutorial hand consumption** (UX-004): remove played card from the drill hand state.
8. **Harness gap:** add beginning-phase enter-pick integration tests (BUG-002 regression) — current 1,936 assertions miss this path.
9. **Tooling:** fix sweep slice(7); observer dedup should key by `seq` (JSON-string dedup missed identical-content duplicates across poll replays).

## 12. Evidence Repository

`docs/qa-audit/evidence/` — 66 PNGs, EV-001…EV-068. **EV-054 and EV-055 were never written** (their capture cells aborted on host timeouts); no claim in this report depends on them. Index highlights:

| Range | Content |
|---|---|
| EV-001–005 | home, setup, deck config, NSFW age gate, lobby |
| EV-006–018 | game 1: plays, neigh windows, prompts, forced discards, invalid click |
| EV-019–032 | BUG-001 repros, fizzle, player picker, Barbed Wire, mid-board, multi-select, destroy targeting |
| EV-033 | game-over standings (Sam 7🦄) |
| EV-034–039 | tutorial topics + practice drills |
| EV-040–041 | FX settings + toggle off |
| EV-042–053 | game 2 setup, upgrade play, log, neigh vote, chooser, skip, discard browser, zooms, chat, Polyamorous |
| EV-056–060 | chooser multi, sacrifice picker, steal target, after-steal, search pick (BUG-002) |
| EV-061–063 | bug wizard steps + submitted confirmation |
| EV-064–068 | sacrifice mode (BUG-003), after-sacrifice, hand-limit discard, 30-option search, full board |

Logs: `logs/room-25VNGQ-events.jsonl` (561 deduped), `logs/room-WAJ21O-events.jsonl`, `logs/server-events-WAJ21O.jsonl`, `logs/server-full-test.log`, `logs/client-dom-test.log`, `logs/card-text-behavior.log`, `logs/sweep-run.log`, `logs/matrix-run.log`, `logs/bug-report-WAJ21O-20261205-233214.json`.

## 13. Coverage & Quality Metrics

| Layer | Coverage | Result |
|---|---|---|
| Live turn structure | draw/action/end, prompts, passes, skips | PASS |
| Live neigh system | odd/even parity, super windows, 30 s floor, compounds, drag & click | PASS |
| Live hand limits | self + cross-player | PASS |
| Live targeting | player picker, stable confirm, multi-select, sacrifice, steal | PASS |
| Live UI surfaces | 16 surfaces (§4) | PASS except noted UX |
| Card behavior (in scope) | 209/209 unique defs | PASS (49 wording notes) |
| Card sweep (all decks) | 694 | 0 HARD / 2 SOFT out-of-scope |
| Server suites | 1,936 asserts + 40 bot games | 0 fail |
| Client DOM | 404 | 0 fail |
| Console | both games | 0 errors / 1 benign warn |
| **NOT TESTED** | deck-exhaustion reshuffle live; mobile/touch viewport; own super-counter click; Easy/Hard bot tiers live | reasons in §2/§9; code or harness coverage cited |

Known harness gap: beginning-phase enter-triggered picks (BUG-002) — no existing suite exercises it.

## 14. Prioritized Roadmap

- **P0 (none):** no crashes, data loss, or security issues found.
- **P1:** BUG-002 fix + regression integration test (turn-structure integrity).
- **P2:** BUG-001 source-name banners + DOM regression; UX-001 consistent NSFW age gate; add beginning-enter-pick harness coverage.
- **P3:** BUG-003 wording; BUG-004 slice(7); UX-002 invalid-click feedback; UX-003 inline fizzle; UX-004 tutorial hand; 49-card DESC_PARAPHRASE wording review; observer seq-dedup.

## 15. Final QA Verdict

**READY WITH CONDITIONS.**

Conditions for public release:
1. BUG-002 fixed and regression-tested (P1) — a rules bug that silently deletes two phases of a turn is not acceptable in a rules-faithful product.
2. BUG-001 fixed (P2) — 37 shared effect types currently teach players the wrong card names.
3. NSFW age-gate consistency (P2) — compliance/consistency risk on adult content.

Everything else measured is green: core rules, neigh system, bots, persistence, UI surfaces, and the full automated harness. With the three conditions met and their regressions in place, this build would rate **READY**.

## 16. Appendix

- **Re-run commands:** `cd server && npm test`; `cd client && npm run test:dom`; `node docs/qa-audit/card-validation/run_sweep.js`; `node docs/qa-audit/card-validation/build_matrix.js`; `node docs/qa-audit/logs/observe_room.js <ROOM> <out.jsonl>`.
- **Room codes / pids:** 25VNGQ (me 43d4334b-c2e6-4364-a7e0-9e015c8aa72e); WAJ21O (me 04cde86e-c527-4c21-a2e0-dd958eee4d23). Bots: Glitter Gus bot_uy4qv8c0, Sparkle Sam bot_i6hxdf7i, Rainbow Rex bot_tfxfu2kp, Chaos Cassie bot_m02rjvii (game 1 ids).
- **Key event references:** BUG-002 = WAJ21O 171–189 (control 314–322); super chains = WAJ21O 44–51 & 84–86; 30 s floor = WAJ21O 141→145 (30007 ms) & 25VNGQ 469–472; win = 25VNGQ 557–560.
- **False alarms investigated and cleared:** "Dark Angel vanished" (helper scope included Last Played preview); "my Neigh hit wrong card" (stale window, click landed on next open window); "Horrifying Impaling failed" (legitimately Neighed, 25VNGQ 545–548); "super window closed too fast" (full 30 s elapsed between tool calls).
- **Audit integrity:** no product source file was modified; all wrappers/logs/matrices live under `docs/qa-audit/`; the single in-game bug report was filed through the product's own 🐛 wizard.
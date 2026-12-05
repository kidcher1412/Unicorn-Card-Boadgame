# TEST CASES — Game 2 (room WAJ21O) + Menu/UI surfaces

Auditor: QA Auditor (human) vs 4 Medium bots (Rainbow Rex, Sparkle Sam, Glitter Gus, Chaos Cassie).
Decks: 2nd Edition Base (127) + NSFW Base (130) + NSFW Expansion (32) = 289 cards. Win = 7 unicorns.
Engine build: GUI 2.2.1 + API 2.3.1alpha. Event trail: `logs/room-WAJ21O-events.jsonl` (observer),
`logs/server-events-WAJ21O.jsonl` (server-side copy). Screenshots: `evidence/EV-0xx`.

Status legend: PASS / FAIL / PARTIAL / NOT TESTED (reason given).

## G — Game 2 turn structure & prompts

| ID | Case | Expected | Actual | Status | Evidence |
|----|------|----------|--------|--------|----------|
| G-01 | Setup: NSFW base toggle | toggles without age gate (inconsistency, see UX-001) | ✓ 289 cards after expansion gate confirmed | PASS (behavior) / UX-001 | EV-042 |
| G-02 | NSFW expansion toggle | 18+ modal before enable | modal shown, confirm enables | PASS | EV-004 (game 1), EV-042 |
| G-03 | Upgrade play (Caffeine Overload) | neigh window → enters own stable as Upgrade | played_untouched seq 27–31; upgrade visible | PASS | EV-043, EV-044 |
| G-04 | Neigh vote as responder, click "🙅 Neigh!" | my Neigh chains on open window | chain recorded seq 80; Gus Hell Neigh counters seq 84–86 chain=2 resolved | PASS | EV-046 |
| G-05 | Explicit pass "✓ Let it play" | pass_neigh recorded, card resolves | seq 131 pass_neigh QA Auditor | PASS | events 127–131 |
| G-06 | Super-neigh window min wait | ≥30 s while responders pending | opened 1796487880472 → closed 1796487910479 = 30007 ms | PASS | events 141–145 |
| G-07 | Beginning chooser, single effect | Activate / Skip buttons | shown; Skip → DRAW phase | PASS | EV-047, EV-048 |
| G-08 | Beginning chooser, multi toggle | click rows toggles ✓; "Activate Selected (n)" | counter (1) appeared; resolved selected effect only | PASS | EV-056 |
| G-09 | move_self_steal_unicorn (Polyamorous) | player picker → steal target click → move+steal | Sam picked, Narwhal stolen, Polyamorous moved seq 175–181 | PASS | EV-058, EV-059 |
| G-10 | **Beginning-phase enter pick keeps turn** | after search pick, turn player gets DRAW+ACTION | **turn skipped to next player (no draw/action)** | **FAIL → BUG-002** | EV-060, events 171–189 |
| G-11 | Action-phase enter pick (Classy Narwhal) | pick → END → next player (correct) | seq 314–322 correct | PASS (control for G-10) | EV-067 |
| G-12 | search_deck_pick list | matching cards listed, click takes + reshuffle | 4 Narwhals / 30 Upgrades listed; taken to hand | PASS | EV-060, EV-067 |
| G-13 | sacrifice_any (Caffeine activate) | sacrifice own card → draw 2 | baby sacrificed seq 241–245, hand 5→7 | PASS | EV-064, EV-065 |
| G-14 | sacrifice_any banner wording | "a card" per card text | banner says "a unicorn" (gating accepts any) | FAIL-UI → BUG-003 | EV-064 |
| G-15 | Action "Draw instead" | second draw allowed as action | hand 8→9, phase END | PASS | events 251–254 |
| G-16 | Own hand-limit discard | END forces discard to 7 with counter | "Discard 2 card(s)… (0/2)" → 2/2 confirm → discard | PASS | EV-066 |
| G-17 | Drag & drop Neigh onto banner | pointer drag arms green, drop plays neigh | armed=true, play_neigh seq 301, Bukkakecorn blocked chain=1 | PASS (synthetic PointerEvents; UID automation.drag incompatible — see methodology) | events 298–302 |
| G-18 | Forced discard (Horrifying Impaling, all players) | discard_choice per player; select + "Discard Selected Card" | prompt seq 343–347; resolved via Discard Selected Card | PASS | events 338–348 |
| G-19 | Deck exhaustion reshuffle | discard reshuffled into deck when empty | not reached live (deck ≈ 220 at close) | NOT TESTED live; code present game.js:2257, 4821 | — |
| G-20 | My own super-neigh counter ("Neigh it back") | my counter chains even parity | windows closed before click twice (30 s elapsed between tool calls); bot counters verified instead | NOT TESTED (own click); bot path PASS | EV-046 |

## H — Menu / global UI surfaces

| ID | Case | Expected | Actual | Status | Evidence |
|----|------|----------|--------|--------|----------|
| H-01 | Tutorial open + topics | 7 topics incl. 2 practice drills | list renders | PASS | EV-034 |
| H-02 | Quick-rules content | matches engine (hand limit 7, neigh parity) | correct | PASS | EV-035 |
| H-03 | Practice drill step 2 | guided highlight card → zone → plays | Basic Unicorn entered stable, auto-advance 3/6 | PASS | EV-037, EV-038 |
| H-04 | Practice drill step 3 (upgrade on card) | target card glows (drag-target-card), drop attaches | Rainbow Aura attached, advance 4/6 | PASS | EV-039 |
| H-05 | Practice hand consumption | played card leaves practice hand | hand static (TUT_HAND) — cosmetic only | FAIL-UX (Low) → UX-004 | EV-038 |
| H-06 | FX settings toggles | 11 switches, aria-checked flips | shake off → false; Reset Defaults → all true | PASS | EV-040, EV-041 |
| H-07 | 📜 log panel | human-readable trail incl. super neigh + forced discard | matches event trail | PASS | EV-045 |
| H-08 | 🗑️ discard browser | all discarded cards + zoom | 6/6 correct at time of check | PASS | EV-049 |
| H-09 | 🔍 card zoom | full art + rules text | Unicorn Swap full text correct | PASS | EV-050 |
| H-10 | ⤢ board zoom | per-player enlarged stable + A−/A+ + close | modal correct | PASS | EV-051 |
| H-11 | 💬 chat send | message broadcast + rendered | "QA Auditor: QA test message 🦄" rendered, input cleared | PASS | EV-052 |
| H-12 | 🐛 report wizard 1/2 | card picker stable+hand+discard, checkbox select | input click selects ("1 đã chọn"); label-child synthetic click does not forward (automation artifact, trusted clicks fine) | PASS | EV-061, EV-062 |
| H-13 | 🐛 report wizard 2/2 + submit | category chips + textarea + submit persists with log | submitted WAJ21O-20261205-233214; server/logs/reports/index.json entry with cards/tags/desc/clientEvents | PASS | EV-063, logs/bug-report-*.json |
| H-14 | Card size A−/A+ | hand card width scales | 114.4 px → 75.4 px → restored | PASS | measured |
| H-15 | Mobile / narrow viewport | responsive layout + touch drag | in-app browser has no device emulation; not exercised | NOT TESTED (tooling limit); pointer-drag logic verified synthetically + 404 DOM tests | — |
| H-16 | Console health | no runtime errors | 0 errors; 1 benign startup WS warn (App.jsx:471) across both games | PASS | console dump |

## Methodology notes
- `automation.drag(uid,uid)` (UID-based) does not drive this app's pointer-event DnD; a synthetic
  PointerEvent sequence (pointerdown on card → window pointermove steps → pointerup on banner)
  reproduces the real handler path (hitTest via elementFromPoint) and was used for G-17.
- evaluateScript host timeout is 15 s: long in-page wait loops must be split across cells.
- Neigh windows last exactly 30 s when unanswered; detection and reaction must happen in one cell.
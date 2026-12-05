# LIVE CARD VALIDATION — cards exercised in real games (rooms 25VNGQ & WAJ21O)

Complements `matrix.json` (209/209 harness PASS). "Live" = played/resolved in a real client session
with event-trail + screenshot evidence. Seq numbers refer to `logs/room-<ROOM>-events.jsonl`.

## Room 25VNGQ (game 1, completed — Sparkle Sam wins 7🦄)

| Card | Deck | What was verified live | Seq | Evidence |
|------|------|------------------------|-----|----------|
| Americorn | 2nd | on-enter pull random; Neigh chain odd → blocked | 59–66 | EV-007/008 |
| Fuckboi | NSFW base | play + neigh block parity | 120–123 | EV-009 |
| Sextra-Terrestrial | NSFW base | choose_return → return_to_hand | 170–171 | EV-010/011 |
| Glitter Gus hand-limit | (rule) | global end_discard fired for opponent at my end phase | 172 | EV-016 |
| Neigh, Motherfucker! | NSFW exp | compound block + forced discard, bot→me and me→bot | 248–257, 484–491 | EV-016/026 |
| Extremely Destructive Unicorn | 2nd | all-player sacrifice incl. babies | ~200s | EV-014/015 |
| Unexpected Miracle | NSFW base | discard_then_nursery 2-step; **banner mislabel (BUG-001)** | 310/316 | EV-018/019 |
| Black Market Baby | NSFW base | beginning chooser + multi-discard-2 counter toggle; **mislabel (BUG-001)** | ~330s | EV-027–030 |
| Kink Shame | NSFW base | no-target fizzle, explanation only in log (UX-003) | — | EV-021 |
| Barbed Wire | 2nd | downgrade player-picker → Play → enters opponent stable | — | EV-022/023 |
| Glitter Bomb | 2nd | 30 s neigh fallback resolve while AFK | 469–472 | EV-025 |
| Unicorn on the Street Corner | 2nd | my Neigh click lands on open window, chain=1 blocked | 480–491 | EV-026 |
| Stoner Unicorn | NSFW base | winning 7th unicorn play → game_over + standings | 557–560 | EV-033 |
| Mother Goose Unicorn | 2nd | name appears only as WRONG banner title (BUG-001), not played | — | EV-019/030 |

## Room WAJ21O (game 2, closed by auditor after coverage targets met)

| Card | Deck | What was verified live | Seq | Evidence |
|------|------|------------------------|-----|----------|
| Caffeine Overload | 2nd | upgrade play untouched; beginning activate → sacrifice_any → draw 2; banner wording BUG-003 | 27–31, 241–245 | EV-043/044/064/065 |
| The Great Narwhal | NSFW base | enter search_deck_pick (Narwhal-name) both via Rex play and via my beginning steal (**BUG-002**) | 52–58, 180–187 | EV-060 |
| Neigh, Motherfucker! | NSFW exp | Rex super-counter chain=2 resolved + Sam forced discard | 44–51 | EV-045/046 |
| Hell Neigh! | NSFW exp | Gus super-counter on my Neigh (chain=2); my drag-drop Neigh blocked Bukkakecorn | 84–86, 301–302 | EV-046 |
| Naked Narwhal | NSFW base | enter steal-basic-temp with no basics → fizzle | 64–69 | EV-046 |
| Unicorn Swap | 2nd | move own unicorn + steal (Sam gave baby, took Narwhal); counts consistent | 75–98 | EV-050/053 |
| Polyamorous Unicorn | NSFW base | beginning move_self_steal_unicorn player picker + card steal; **triggers BUG-002** | 175–181 | EV-056–059 |
| Rhinocorn | 2nd | beginning_destroy_end_turn offered; bot declined → normal draw/action | 190–198 | EV-045 |
| Shabby the Narwhal | NSFW base | enter search downgrade | 151–158 | EV-045 |
| Mother Fuckin' Flying Unicorn | NSFW base | Rex Neigh chain=1 blocked | 138–145 | EV-046 |
| Unicorn on the Street Corner | 2nd | Gus play untouched | 164–166 | — |
| Classy Narwhal | NSFW base | enter search Upgrade (30 options) during ACTION → correct END (control for BUG-002) | 314–322 | EV-067 |
| Bukkakecorn | NSFW base | blocked by my drag-dropped Hell Neigh | 298–302 | events |
| Total Stud Unicorn | NSFW base | played untouched; later destroyed by Horrifying Impaling | 288–290, 342 | EV-068 |
| Horrifying Impaling | NSFW base | destroy + discard_choice for EVERY player; my discard resolved | 338–348 | EV-066/068 |
| Double Agent Unicorn | NSFW base | played untouched | 269–272 | — |
| Basic Unicorn (Red/Orange/Indigo), babies | both | plain plays, win-count increments | 104–106, 219–221, 328–330 | EV-068 |
| Pageant Baby Unicorn | 2nd | sacrificed as cost (babies are legal sacrifice targets) | 245 | EV-065 |

## Not exercised live (harness-only or NOT TESTED)
- Deck-exhaustion reshuffle (code game.js:2257/4821) — NOT TESTED live.
- My own click on "🙅 Neigh it back!" (super window) — NOT TESTED (bot counters verified).
- NSFW expansion remaining cards (Pony Play, Sticky Situation, …) — harness/matrix only.
- Control/Chaos/Diamond/Legend/etc. decks — OUT OF SCOPE per audit mandate.
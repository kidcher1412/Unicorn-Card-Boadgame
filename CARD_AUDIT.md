# Card-text audit

Source of truth: `unstable_unicorns_cards.csv`. Scope: all 12 decks. Every unique card with an effect has at least one behavioural test in
`server/test_card_text_behavior.js`, and `server/test_csv_fidelity.js` (both run by `npm test`) mechanically re-checks every CSV row
against the cards the game actually loads: name, quantity, printed TYPE, effect presence and description.

## Inventory
Deck names/quantities match the CSV exactly, including 8 cards that were missing and have been added: Heavenly Smite, Llamapocalypse, Overpopulation,
Storm of Cuteness, Ultimate Destruction (Rainbow Apocalypse), Dirty Mind ×2 (NSFW), Not-So-Secret Santacorn, Nutcrackercorn (Christmas).
(The Nightmares "Reference card" is not a playable card.)

## CSV-vs-code re-audit (all 12 decks, 699 rows) — found and fixed
- **Type precedence bug**: `baseDecks.js` let a same-named card from another set override the deck's printed type/description.
  Fixed — the CSV row now decides TYPE and DESCRIPTION for Control/Chaos/NSFW-Base/Diamond. Real mismatches this caused:
  **Putting on a Show** and **Unicorn Adoption Agency** printed as Upgrades but loaded as 🦄 Magical Unicorns.
- **3 cards loaded with NO effect at all** although the CSV gives them rules text — now implemented end-to-end
  (engine + bot + UI + behaviour tests):
  | Card | Deck(s) | Mechanic added |
  |---|---|---|
  | Trojan Unicorn | Control, Chaos | Reaction offer when another player plays a Unicorn: SACRIFICE this → STEAL that card (fizzles unpaid if the card already left) |
  | Unicorn Bribe | Control | Shield: your Unicorn would be sacrificed/destroyed → SACRIFICE an Upgrade or Downgrade of your choice instead (the Bribe can pay with itself) |
  | Sticky Situation | NSFW Base | Mandatory beginning-of-turn choice: skip your Draw phase or your Action phase |
- **Rhinocorn** (2nd Edition + Diamond): description said "then immediately end your turn"; printed text is "**If you do**, immediately
  end your turn" — behaviour already matched (skipping the destroy does not end the turn); the text is now verbatim.
- Quantity/missing/extra: 0 across all decks (was already correct).
- Remaining description deltas in the hand-authored 2nd Edition/expansion pools are deliberate paraphrases (e.g. the Neigh-family
  omits the standard "play this card when another player tries to play a card…" preamble); `test_csv_fidelity.js` enforces
  VERBATIM CSV text for the four alternate base decks and non-empty text everywhere else.

## Rules confirmed with the project owner
- SACRIFICE: only cards in your own Stable. DESTROY: only cards in another player's Stable.
- Mystical Vortex / Reset Button: the played card itself stays in the discard pile after "shuffle the discard into the deck".

## Defects found and fixed (all covered by tests)
| Card(s) | Was | Now |
|---|---|---|
| Mermaid Unicorn | could return your own card; soft-lock with no target; "must" skippable | other players only; no-target fizzles; can't be skipped |
| Swift Flying Unicorn (+ any "revive Basic") | Neigh offered then rejected, lost | shared `_matchesTargetType` |
| Back Kick, Unicorn Nap, Hangover | could target yourself | "another player" enforced at play |
| Unicorn Poison, Dragon's Breath | could destroy non-Unicorns / protected Pandas | validated before the Neigh window |
| Unicorn Swap | could swap with yourself | other player only |
| Chain Lightning | could target your own Stable | other Stables only |
| Fire and Brimstone, Zombie Apocalypse (3+ players) | bot ignored the per-opponent restriction | bot respects `onlyPlayerId` |
| Stable Artillery | waited on a target that could not exist | no-target fizzle |
| Survivalist, Fuck. Marry. Kill, Dominatrix Whip | sacrificed/destroyed in the wrong Stable; silent skips | validated |
| Dragon Slayer Unicorn | placeholder only | enforced (source tagging) |
| Dragon Unicorn | only fired on sacrifice/destroy | fires on any "leaves your Stable" |
| Dragon Skies | shuffled the Unicorn into the deck | bottom of the deck |
| Dragon Kiss | fetched the Magic card but never played it (card also vanished) | played immediately, ends in discard |
| Flare Gun | cast as an action; made the target skip their whole turn | reaction window at turn start; target skips Beginning+Draw only |
| Naked Narwhal, Free Candy Unicorn | stolen Unicorn returned at your next turn, not when the card left | returns when the stealing card leaves your Stable |
| Berserkercorn | drawback missing | "if destroyed, SACRIFICE a Unicorn" |
| Divine Peace | placeholder only | owner cannot destroy |
| The Tiniest Unicorn | placeholder only | immune to Unicorn/Upgrade effects |
| Bungee Jumping Unicorn (b) | returned any card in your Stable | returns THIS card |
| Glowing Horn (b) | Unicorns only | any card that can enter a Stable |
| Unicorn Shovel (b) | auto-picked 2 Unicorns | you choose |
| Silver Tongue (b), Unicorn Caroler | took a RANDOM card | the other player chooses what to give |
| Mysterious Compass (a) | left a stray effect pending | clean |
| Extremely Small Backpack | never fired | any draw |
| Silver Lining | needed an extra empty "continue" call | advances normally |
| Pony Play | made the VICTIM skip their draw, even if nothing was pulled | you skip it, only if you pulled |
| The Bitchiest Unicorn | playable without a Basic Unicorn | restriction enforced |
| Friendly Snowmancorn | never sacrificed | sacrificed after you steal/destroy |
| Helper Elficorn | offered with any number of Unicorns | only with 4 or fewer |
| Baby Unicorns (Nightmares) | ignored "returned to your hand" | return to the Nursery |
| Demonicorn, Winged Horrorcorn | triggers missing | implemented |
| Paranormal Affection | placeholder only | Upgrades can't be destroyed |
| Rainbow Shitstorm | a card returned to hand during the sacrifice step (e.g. Annoying Flying Unicorn) was erased by the final deal | discarded with the hand, shuffled in |
| Supernatural Selection ("destroy all Basics") | **infinite loop / out-of-memory** when a Basic couldn't be destroyed (Rainbow Aura, Divine Peace…) | each Basic tried once |
| Critical Hit | replayed the last Magic card in the discard pile (wrong card if the played card discarded another Magic card) | replays the card that was played |
| The Cornjuring | offered no cards; unusable | search → pick → placed in the chosen player's Stable |

## Open questions (current behaviour kept; not changed)
1. **Magical Kittencorn** — CSV: "cannot be destroyed by Magic cards". The engine also protects it from Upgrade/Downgrade-caused destroys (an earlier session's
   reported fix; `test_all_cards.js` asserts it).
2. **Prismatic Bray** — CSV: "DISCARD up to 2 cards, then force up to 2 players to SACRIFICE a Unicorn". The engine ties the number of players to the number discarded.
3. **Orcicorn Raider / Charming Bardicorn / Polyamorous Unicorn** — the steal after the move can be skipped in the UI and the server accepts it; the text reads as one effect.
4. **Dragon Kiss, Wizard Unicorn, Flare Gun** are not Neigh-able: "immediately play it" resolves directly and Flare Gun has no Neigh window.
5. (Resolved) The bot playthrough suite's occasional out-of-memory/timeout was the Supernatural Selection loop above; 3,200 seeded bot games now finish with no hangs, crashes or lost cards.

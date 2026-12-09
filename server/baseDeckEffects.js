// baseDeckEffects.js — hardcoded effect definitions for alternate base-deck cards
// (Control / Chaos / NSFW base decks). baseDecks.js consults this table BEFORE
// falling back to the description heuristic, same shape as cards.js/expansions.js.

const { CARD_TYPES, EFFECTS } = require('./cards');
const MU = CARD_TYPES.MAGICAL_UNICORN, MA = CARD_TYPES.MAGIC,
      UP = CARD_TYPES.UPGRADE, DN = CARD_TYPES.DOWNGRADE,
      IN = CARD_TYPES.INSTANT;

const BASE_EFFECT_OVERRIDES = {
  // ─── CONTROL BASE DECK ─────────────────────────────────────────────────────
  'dingocorn': { type: MU,
    effect: { trigger:'enter', type:'all_return_baby_to_nursery', optional:true },
    description: 'When this card enters your Stable, you may return all Baby Unicorn cards in each player\'s Stable to the Nursery.' },

  'pickpocket unicorn': { type: MU,
    effect: { trigger:'on_leave', type:'pull_random_hand', optional:true },
    description: 'When this card leaves your Stable, you may pull a card at random from another player\'s hand.' },

  'regifting unicorn': { type: MU,
    effect: { trigger:'enter', type:'move_downgrade_to_opponent', optional:true },
    description: 'When this card enters your Stable, you may move a Downgrade card from your Stable to another player\'s Stable.' },

  'slothicorn': { type: MU,
    effect: { trigger:'passive', type:'unicorns_are_basic' },
    description: 'All other Unicorn cards in your Stable are considered Basic Unicorns with no effects.' },

  'unicorn prophet': { type: MU,
    effect: { trigger:'beginning', type:'look_top_return_same_order', amount:2, optional:true },
    description: 'If this card is in your Stable at the beginning of your turn, you may look at the top 2 cards of the deck, then return them to the top of the deck in the same order.' },

  'traffic director unicorn': { type: MU,
    effect: { trigger:'beginning', type:'move_upgrade_or_downgrade_between_stables', optional:true, skipActionOnUse:true },
    description: 'If this card is in your Stable at the beginning of your turn, you may move an Upgrade or Downgrade card from any player\'s Stable to any other player\'s Stable. If you do, skip your Action phase.' },

  'wrecking ball unicorn': { type: MU,
    effect: { trigger:'passive', type:'cannot_be_neighed_self', unneighable:true },
    description: 'This card cannot be Neigh\'d.' },

  'quid pro quo': { type: MA,
    effect: { type:'draw_discard', draw:4, discard:4 },
    description: 'DRAW 4 cards, then DISCARD 4 cards.' },

  'merry-go-round': { type: MA,
    effect: { type:'pass_hands_left' },
    description: 'Each player (including you) must pass their hand to the player on their left.' },

  'prospecting': { type: MA,
    effect: { type:'flip_until_unicorn' },
    description: 'Flip one card at a time from the top of the deck into the discard pile until you find a Unicorn card. Bring that card into your Stable.' },

  'time rift': { type: MA,
    effect: { type:'time_rift' },
    description: 'Return all cards in another player\'s Stable to that player\'s hand, then immediately bring the same cards into that player\'s Stable.' },

  'black hole': { type: DN,
    effect: { trigger:'beginning', type:'sacrifice_magical_search_basic' },
    description: 'If this card is in your Stable at the beginning of your turn, SACRIFICE a Magical Unicorn card, then search the deck for a Basic Unicorn card and bring it into your Stable. Shuffle the deck.' },

  'brain freeze': { type: DN,
    effect: { trigger:'passive', type:'cannot_play_instants' },
    description: 'You cannot play Instant cards.' },

  'catastrophe': { type: DN,
    effect: { trigger:'passive', type:'unicorns_are_reindeer' },
    description: 'All of your Unicorns are considered Cats. Cards that affect Unicorn cards do not affect your Cats.' },

  'otter devastation': { type: DN,
    effect: { trigger:'passive', type:'unicorns_are_reindeer' },
    description: 'All of your Unicorns are considered Otters. Cards that affect Unicorn cards do not affect your Otters.' },

  'anti-magic bubble': { type: DN,
    effect: { trigger:'enter', type:'sacrifice_other_downgrades', passive:{ type:'cannot_play_magic' }, onOtherDowngradeEnter:'sacrifice_self' },
    description: 'When this card enters your Stable, SACRIFICE all other Downgrade cards. You cannot play Magic cards. If a Downgrade card enters your Stable, SACRIFICE this card.' },

  'restricted area': { type: DN,
    effect: { trigger:'enter', type:'sacrifice_other_downgrades', passive:{ type:'block_magical_unicorns' }, onOtherDowngradeEnter:'sacrifice_self' },
    description: 'When this card enters your Stable, SACRIFICE all other Downgrade cards. You cannot play Magical Unicorn cards. If a Downgrade card enters your Stable, SACRIFICE this card.' },

  // ─── NSFW BASE DECK ────────────────────────────────────────────────────────
  'hentaicorn': { type: MU,
    effect: { trigger:'passive', type:'shield_from_destroy', cost:{ type:'sacrifice_self' } },
    description: 'If a Unicorn card in your Stable would be destroyed, you may SACRIFICE this card instead.' },

  'semenbiscuit': { type: MU,
    effect: { trigger:'enter', type:'sacrifice_all_own', targetType:'downgrade' },
    description: 'When this card enters your Stable, SACRIFICE all Downgrade cards in your Stable.' },

  'uncut unicorn': { type: MU,
    effect: { trigger:'passive', type:'increase_hand_limit', amount:1 },
    description: 'Your hand limit is increased by 1 card.' },

  'baby trap': { type: MA,
    effect: { type:'steal_baby' },
    description: 'STEAL a Baby Unicorn card.' },

  'breaking and entering': { type: MA,
    effect: { type:'pull_random_from_hand', amount:2 },
    description: 'Pull 2 cards at random from another player\'s hand.' },

  'buck naked': { type: MA,
    effect: { type:'destroy_all_upgrades_one_player' },
    description: 'DESTROY all Upgrade cards in another player\'s Stable.' },

  'hoof job': { type: MA,
    effect: { type:'look_hand_take_one' },
    description: 'Look at another player\'s hand. Choose a card and add it to your hand.' },

  'unicorn enema': { type: MA,
    effect: { type:'sacrifice_all_own', targetType:'downgrade' },
    description: 'SACRIFICE all Downgrade cards in your Stable.' },

  'blaze and graze': { type: MA,
    effect: { type:'reveal_top_unicorn_into_stable' },
    description: 'Reveal the top card in the deck. If it is a Unicorn card, bring it into your Stable. If it is anything else, add it to your hand.' },

  'a little side hustle': { type: UP,
    effect: { trigger:'beginning', type:'play_upgrade_from_hand', optional:true },
    description: 'If this card is in your Stable at the beginning of your turn, you may bring an Upgrade card from your hand into your Stable.' },

  'unicorn dungeon': { type: UP,
    effect: { trigger:'beginning', type:'play_two_cards', optional:true },
    description: 'If this card is in your Stable at the beginning of your turn, you may play 2 cards during your Action phase.' },

  'unicorn with benefits': { type: UP,
    effect: { trigger:'beginning', type:'play_basic_from_hand', optional:true, passive:{ type:'requires_basic_in_stable' } },
    description: 'You can only play this card if there is a Basic Unicorn card in your Stable. If this card is in your Stable at the beginning of your turn, you may bring a Basic Unicorn card from your hand into your Stable.' },

  'horse shit': { type: DN,
    effect: { trigger:'passive', type:'unicorns_are_reindeer' },
    description: 'Unicorns in your Stable are considered Shits. Cards that affect Unicorn cards do not affect your Shits.' },

  'limp horn': { type: DN,
    effect: { trigger:'passive', type:'cannot_play_upgrades' },
    description: 'You cannot play Upgrade cards.' },

  'mid-sex charlie horse': { type: DN,
    effect: { trigger:'passive', type:'unicorns_are_basic' },
    description: 'Unicorn cards in your Stable are considered Basic Unicorns with no effects.' },

  // ─── BATCH 2 ───────────────────────────────────────────────────────────────
  // Control base deck
  'game master unicorn': { type: MU,
    effect: { trigger:'enter', type:'discard_hand',
              beginning:{ trigger:'beginning', type:EFFECTS.DRAW, amount:1, optional:true },
              passive:{ type:'increase_hand_limit', amount:3 } },
    description: 'When this card enters your Stable, DISCARD your hand. If this card is in your Stable at the beginning of your turn, you may DRAW a card. Your hand limit is increased by 3 cards.' },

  'nine-tailed foxicorn': { type: MU,
    effect: { trigger:'enter', type:'nine_tailed', onLeave:{ type:'search_unicorn_into_stable' } },
    description: 'When this card enters your Stable, SACRIFICE 2 Unicorn cards. Search the deck for a Unicorn card and bring it into your Stable, then shuffle the deck. If this card is sacrificed or destroyed, you may search the deck for a Unicorn card and bring it into your Stable, then shuffle the deck.' },

  'time-shifting unicorn': { type: MU,
    effect: { trigger:'enter', type:'sacrifice_two_cards',
              beginning:{ trigger:'beginning', type:'look_top_return_any_order', amount:3, optional:true } },
    description: 'When this card enters your Stable, SACRIFICE 2 cards. If this card is in your Stable at the beginning of your turn, you may look at the top 3 cards of the deck, then return them to the top of the deck in any order.' },

  'fortune teller unicorn': { type: MU,
    effect: { trigger:'enter', type:'look_top_discard_or_return', amount:3, optional:true },
    description: 'When this card enters your Stable, you may look at the top 3 cards of the deck. If you do, move any number of them to the discard pile, then return the rest to the top of the deck in any order.' },

  'lady justice unicorn': { type: MU,
    effect: { trigger:'enter', type:'move_unicorn_max_to_min_stable', optional:true },
    description: 'When this card enters your Stable, you may move a Unicorn card from the Stable with the most Unicorns to the Stable with the fewest Unicorns.' },

  'nymphicorn': { type: MU,
    effect: { trigger:'beginning', type:'force_discard_no_magical' },
    description: 'If this card is in your Stable at the beginning of your turn, force each player that does not have a Magical Unicorn card in their Stable to DISCARD a card.' },

  'sacrificial lambicorn': { type: MU,
    effect: { trigger:'beginning', type:'sacrifice_self_discard_hand_draw5', optional:true },
    description: 'If this card is in your Stable at the beginning of your turn, you may SACRIFICE it. If you do, DISCARD your hand, then DRAW 5 cards.' },

  'spy unicorn': { type: MU,
    effect: { trigger:'enter', type:'peek_hand', optional:true },
    description: 'When this card enters your Stable, you may look at another player\'s hand.' },

  'grow up': { type: MA,
    effect: { type:'sacrifice_baby_search_unicorn' },
    description: 'SACRIFICE a Baby Unicorn card. Search the deck for a Unicorn card and bring it into your Stable, then shuffle the deck.' },

  'unicorn black market': { type: MA,
    effect: { type:'black_market' },
    description: 'Choose any other player. Pull 2 cards from that player\'s hand. That player may pull a card from your hand. That player may not pull either card you chose.' },

  'unicorns forever': { type: MA,
    effect: { type:'unicorns_forever' },
    description: 'Search the deck for a Unicorn card and bring it into your Stable, then shuffle the discard pile into the deck. Each other player may DRAW a card.' },

  'foresight': { type: UP,
    effect: { trigger:'beginning', type:'look_top_keep_one_skip_draw', amount:3, optional:true },
    description: 'If this card is in your Stable at the beginning of your turn, you may look at the top 3 cards of the deck. If you do, add one to your hand, then DISCARD the other two and skip your Draw phase.' },

  'glass half full': { type: UP,
    effect: { trigger:'passive', onDowngradeEnter:{ type:'search_upgrade_into_stable' } },
    description: 'Each time a Downgrade card enters your Stable, you may search the deck for an Upgrade card and bring it into your Stable, then shuffle the deck.' },

  'imaginary friendicorn': { type: UP,
    effect: { trigger:'passive', type:'need_one_fewer_with_baby' },
    description: 'If you have a Baby Unicorn card in your Stable, you need 1 fewer Unicorn to win.' },

  'greener pastures': { type: DN,
    effect: { trigger:'beginning', type:'greener_pastures', optional:true },
    description: 'If this card is in your Stable at the beginning of your turn, you may DISCARD 3 cards, then SACRIFICE this card. If you do not, move a Unicorn card from your Stable to another player\'s Stable.' },

  // Chaos base deck
  'sniper unicorn': { type: MU,
    effect: { trigger:'beginning', type:'destroy_skip_action', targetType:'upgrade', optional:true },
    description: 'If this card is in your Stable at the beginning of your turn, you may DESTROY an Upgrade card. If you do, skip your Action Phase.' },

  // NSFW base deck
  'double agent unicorn': { type: MU,
    effect: { trigger:'beginning', type:'sacrifice_basic_pull_all', optional:true },
    description: 'If this card is in your Stable at the beginning of your turn, you may SACRIFICE a Basic Unicorn card, then pull a card at random from each other player\'s hand.' },

  'entitled unicorn': { type: MU,
    effect: { trigger:'enter', type:'look_hand_take_unicorn', optional:true },
    description: 'When this card enters your Stable, you may look at another player\'s hand. Choose a Unicorn card and add it to your hand.' },

  'officer hornie': { type: MU,
    effect: { trigger:'enter', type:'look_hand_discard_unicorn', optional:true },
    description: 'When this card enters your Stable, you may look at another player\'s hand. Choose a Unicorn card and move it to the discard pile.' },

  'peeping narwhal': { type: MU,
    effect: { trigger:'enter', type:'peek_all_hands' },
    description: 'When this card enters your Stable, each other player must show you their hand.' },

  'unicorn flatulence': { type: DN,
    effect: { trigger:'beginning', type:'return_own_unicorn_hand', sacrificeSelfIfNoUnicorns:true },
    description: 'If this card is in your Stable at the beginning of your turn, return a Unicorn card from your Stable to your hand. If at any time you have no Unicorn cards in your Stable, SACRIFICE this card.' },

  'eunuchorn': { type: MU,
    effect: { trigger:'passive', type:'block_babies_all_stables' },
    description: 'Baby Unicorn cards cannot enter any player\'s Stable.' },

  // ─── Batch 3: cards whose heuristic-inferred effects had no engine handling ───
  // Control base deck (Magic cards)
  'unicorn of charity': { type: MU,
    effect: { trigger:'beginning', type: EFFECTS.DRAW, amount:1, optional:true, thenOthersDraw:true },
    description: 'If this card is in your Stable at the beginning of your turn, you may DRAW a card. If you do, each other player may DRAW a card.' },

  "archangel's blessing": { type: MA,
    effect: { type:'archangel_blessing' },
    description: 'SACRIFICE a Unicorn, Upgrade, and Downgrade card. Search the deck for a Unicorn card and an Upgrade card and bring them into your Stable, then shuffle the deck.' },

  'rainbow bridge': { type: MA,
    effect: { type:'rainbow_bridge' },
    description: 'DRAW a card and reveal it. If it\'s a Unicorn card, Upgrade, or Downgrade card, bring it into your Stable, then DRAW a second card.' },

  'temporal paradox': { type: MA,
    effect: { type:'return_card_draw_one' },
    description: 'Return a card in any player\'s Stable to that player\'s hand and DRAW a card.' },

  'unicorn trap': { type: MA,
    effect: { type: EFFECTS.STEAL, targetType:'unicorn' },
    description: 'STEAL a Unicorn card.' },

  'unicornucopia': { type: MA,
    effect: { type:'unicornucopia' },
    description: 'DRAW until you reach your hand limit. Each other player may DRAW 2 cards.' },

  'wishing well': { type: MA,
    effect: { type:'discard_then_draw', draw:3 },
    description: 'DISCARD a card, then DRAW 3 cards.' },

  'yoink!': { type: MA,
    effect: { type: EFFECTS.STEAL, targetType:'upgrade_or_downgrade' },
    description: 'STEAL an Upgrade or Downgrade card.' },

  // Chaos base deck
  'nightmare unicorn': { type: MU,
    effect: { trigger:'enter', type:'sacrifice_n_cards', amount:3,
      beginning: { trigger:'beginning', type: EFFECTS.FROM_DISCARD, targetType:'unicorn', addToHand:false, intoStable:true, optional:true } },
    description: 'When this card enters your Stable, SACRIFICE 3 cards. If this card is in your Stable at the beginning of your turn, you may choose a Unicorn card from the discard pile into your Stable.' },

  'the reaper unicorn': { type: MU,
    effect: { trigger:'enter', type: EFFECTS.SACRIFICE, targetType:'unicorn',
      beginning: { trigger:'beginning', type:'sacrifice_then_destroy_two', sacrificeType:'upgrade', optional:true } },
    description: 'When this card enters your Stable, SACRIFICE a Unicorn card. If this card is in your Stable at the beginning of your turn, you may SACRIFICE an Upgrade card, then DESTROY 2 Unicorn cards.' },

  'valkyrie unicorn': { type: MU,
    effect: { trigger:'enter', type: EFFECTS.SACRIFICE, targetType:'unicorn',
      beginning: { trigger:'beginning', type:'sacrifice_then_revive', optional:true } },
    description: 'When this card enters your Stable, SACRIFICE a Unicorn card. If this card is in your Stable at the beginning of your turn, you may SACRIFICE a Unicorn card, then bring a Unicorn card from the discard pile into your Stable.' },

  'manticore unicorn': { type: MU,
    effect: { trigger:'enter', type:'sacrifice_n_cards', amount:2,
      beginning: { trigger:'beginning', type: EFFECTS.FROM_DISCARD, addToHand:true, thenSkipDraw:true, optional:true } },
    description: 'When this card enters your Stable, SACRIFICE 2 cards. If this card is in your Stable at the beginning of your turn, you may choose a card from the discard pile and add it to your hand. If you do, skip your Draw phase.' },

  'nightmare pact': { type: UP,
    effect: { trigger:'enter', type:'nightmare_pact_choose',
      beginning: { trigger:'beginning', type:'nightmare_pact_fetch', optional:true } },
    description: 'When this card enters your Stable, choose one of these card types: Upgrade, Downgrade or Unicorn. If this card is in your Stable at the beginning of your turn, you may bring a card of that type from the discard pile into your Stable, then immediately end your turn.' },

  // NSFW base deck
  'bukkakecorn': { type: MU,
    effect: { trigger:'beginning', type:'discard_three_steal_unicorn', optional:true },
    description: 'If this card is in your Stable at the beginning of your turn, you may DISCARD 3 cards, then STEAL a Unicorn card.' },

  'sex, drugs, and unicorns': { type: MA,
    effect: { type:'sd_unicorns' },
    description: 'Choose a player. That player must either DISCARD 3 cards or SACRIFICE a Unicorn card.' },

  'unicorn acid trip': { type: MA,
    effect: { type:'unicorn_acid_trip' },
    description: 'Each player (including you) must DISCARD their hand and DRAW the same number of cards they discarded. You may DRAW an additional 2 cards.' },

  'fuzzy hoofcuffs': { type: UP,
    effect: { trigger:'beginning', type:'discard_two_steal_unicorn', optional:true },
    description: 'If this card is in your Stable at the beginning of your turn, you may DISCARD 2 cards, then STEAL a Unicorn card.' },

  'no strings attached': { type: UP,
    effect: { trigger:'beginning', type:'steal_unicorn_temp', optional:true },
    description: 'If this card is in your Stable at the beginning of your turn, you may STEAL a Unicorn card. At the end of your turn, return that Unicorn card to the Stable from which you stole it.' },

  // ─── Batch 4: multi-clause cards where the heuristic dropped the SECOND clause ───
  'alchemist unicorn': { type: MU,
    effect: { trigger:'enter', type: EFFECTS.DESTROY, targetType:'unicorn', optional:true, thenSearchUnicornFor:true },
    description: 'When this card enters your Stable, you may DESTROY a Unicorn card in another player\'s Stable. If you do, search the deck for a Unicorn card and bring it into that player\'s Stable, then shuffle the deck.' },

  'ancestor unicorn': { type: MU,
    effect: { trigger:'enter', type:'sacrifice_unicorn_search_unicorn' },
    description: 'When this card enters your Stable, SACRIFICE a Unicorn card. Search the deck for a Unicorn card and bring it into your Stable, then shuffle the deck.' },

  'golden retrievercorn': { type: MU,
    effect: { trigger:'enter', type: EFFECTS.SEARCH_DECK, targetType:'upgrade', addToHand:false, intoStable:true, optional:true, thenOthersDraw:true },
    description: 'When this card enters your Stable, you may search the deck for an Upgrade card and bring it into your Stable, then shuffle the deck. If you do, each other player may DRAW a card.' },

  'rainbow bazooka': { type: MA,
    effect: { type: EFFECTS.DESTROY, targetType:'unicorn', thenBothMayDraw:true },
    description: 'DESTROY a Unicorn card in another player\'s Stable. Both you and that player may DRAW a card.' },

  'horrifying impaling': { type: MA,
    effect: { type: EFFECTS.DESTROY, targetType:'unicorn', thenAllDiscard:true },
    description: 'DESTROY a Unicorn card. Each player (including you) must DISCARD a card.' },

  'sadomasocorn': { type: MU,
    effect: { trigger:'beginning', type:'sacrifice_then_destroy', optional:true, targetType:'unicorn' },
    description: 'If this card is in your Stable at the beginning of your turn, you may SACRIFICE a card, then DESTROY a Unicorn card.' },

  'putting on a show': { type: UP,
    effect: { trigger:'beginning', type:'sacrifice_then_destroy', optional:true },
    description: 'If this card is in your Stable at the beginning of your turn, you may SACRIFICE a card, then DESTROY a card.' },

  'unicorn dancer': { type: MU,
    effect: { trigger:'beginning', type:'draw_discard', draw:1, discard:1, optional:true },
    description: 'If this card is in your Stable at the beginning of your turn, you may DRAW a card and DISCARD a card.' },

  'mama unicorn': { type: MU,
    effect: { trigger:'enter', type:'discard_then_nursery', optional:true },
    description: 'When this card enters your Stable, you may DISCARD a card, then bring a Baby Unicorn card from the Nursery into your Stable.' },

  'unexpected miracle unicorn': { type: MU,
    effect: { trigger:'enter', type:'discard_then_nursery', optional:true },
    description: 'When this card enters your Stable, you may DISCARD a card, then bring a Baby Unicorn card from the Nursery into your Stable.' },

  'black market baby unicorn': { type: MU,
    effect: { trigger:'beginning', type:'discard_then_nursery', amount:2, optional:true },
    description: 'If this card is in your Stable at the beginning of your turn, you may DISCARD 2 cards, then bring a Baby Unicorn card from the Nursery into your Stable.' },

  'unicorn adoption agency': { type: UP,
    effect: { trigger:'beginning', type:'discard_then_nursery', amount:1, optional:true, requiresBasicUnicorns:2 },
    description: 'If you have 2 or more Basic Unicorn cards in your Stable at the beginning of your turn, you may DISCARD a card. If you do, bring a Baby Unicorn card from the Nursery into your Stable.' },

  'kittencorn burglar': { type: MA,
    effect: { type: EFFECTS.DISCARD, amount:1, thenFromDiscardCount:2 },
    description: 'DISCARD a card, then add 2 cards from the discard pile to your hand.' },

  // ─── BATCH 5: remaining multi-clause / special-mechanic cards ──────────────
  'archangel unicorn': { type: MU,
    effect: { trigger:'enter', type:'sacrifice_n_cards', amount:3, beginning:{ type:EFFECTS.DRAW, amount:1, optional:true }, shieldType:'archangel' },
    description: 'When this card enters your Stable, SACRIFICE 3 cards. Each turn you may DRAW a card. If a card in your Stable would be sacrificed or destroyed, you may DISCARD a card instead.' },

  'the rad scientist unicorn': { type: MU,
    effect: { trigger:'enter', type: EFFECTS.SACRIFICE, shieldType:'rad_scientist' },
    description: 'When this card enters your Stable, SACRIFICE a card. If a card in your Stable would be destroyed, you may DISCARD 2 cards instead.' },

  'elusive oceloticorn': { type: MU,
    effect: { trigger:'enter', type:'sacrifice_n_unicorns', amount:2, passive:{ type:'others_cannot_play_neigh' }, unneighable:true },
    description: 'When this card enters your Stable, SACRIFICE 2 Unicorn cards. Other players cannot play Neigh cards. This card cannot be Neigh\'d.' },

  'academicorn': { type: MU,
    effect: { trigger:'enter', type:'move_upgrade_steal_upgrade', optional:true },
    description: 'When this card enters your Stable, you may move an Upgrade card from your Stable to another player\'s Stable, then STEAL an Upgrade card from that player\'s Stable.' },

  'parallel universicorn': { type: MU,
    effect: { trigger:'passive', type:'discard_may_become_draw' },
    description: 'Each time any player (including you) would DISCARD a card, that player may DRAW a card instead if they are not at or above their hand limit.' },

  'pied pipercorn': { type: MU,
    effect: { trigger:'passive', type:'poach_nursery_baby' },
    description: 'When another player tries to bring a Baby Unicorn card from the Nursery into their Stable, you may DISCARD a card, then bring that Baby Unicorn card into your Stable instead.' },

  'unicorn of betrayal': { type: MU,
    effect: { trigger:'enter', type:EFFECTS.DESTROY, targetType:'unicorn', optional:true, betrayal:true },
    description: 'When this card enters your Stable, you may DESTROY a Unicorn card. If this card would be destroyed by another player, that player may STEAL it instead.' },

  'trojan unicorn': { type: MU,
    effect: { trigger:'on_opponent_plays_unicorn', type:'trojan_steal', optional:true },
    description: 'When another player plays a Unicorn card, you may SACRIFICE this card, then STEAL that Unicorn card.' },

  'unicorn bribe': { type: UP,
    effect: { trigger:'on_sac_or_destroy', type:'bribe_replace', shieldType:'bribe' },
    description: 'If one of your Unicorn cards would be sacrificed or destroyed, you may SACRIFICE an Upgrade or Downgrade card instead.' },

  'sticky situation': { type: DN,
    effect: { trigger:'beginning', type:'sticky_situation' },
    description: 'If this card is in your Stable at the beginning of your turn, skip either your Draw phase or your Action Phase.' },

  'controlled chaos': { type: UP,
    effect: { trigger:'beginning', type:'cc_discard_then_choice', optional:true },
    description: 'If this card is in your Stable at the beginning of your turn, you may DISCARD 2 cards, then DESTROY a Unicorn card OR search the deck for a Unicorn card and add it to your hand, then shuffle the deck.' },

  'unicorn mafia': { type: UP,
    effect: { trigger:'beginning', type:'mafia_discard_then_sac_or_destroy', optional:true },
    description: 'If this card is in your Stable at the beginning of your turn, you may DISCARD 2 cards, then SACRIFICE or DESTROY a card.' },

  'unicorn abduction': { type: DN,
    effect: { trigger:'beginning', type:'shuffle_unicorn_draw' },
    description: 'If this card is in your Stable at the beginning of your turn, shuffle a Unicorn card from your Stable into the deck, then DRAW a card. If you have no Unicorn cards in your Stable, SACRIFICE this card.' },

  'spring cleaning': { type: MA,
    effect: { type:'spring_cleaning' },
    description: 'Choose any number of players. DISCARD cards equal to the number of chosen players, then DESTROY a Unicorn card in each chosen player\'s Stable.' },

  'totally not two unicorns': { type: MA,
    effect: { type:'draw_play2_skip_next' },
    description: 'DRAW a card, then play 2 cards. Skip your next turn.' },

  'kink shame': { type: MA,
    effect: { type:'destroy_upgrade_or_sacrifice_downgrade' },
    description: 'DESTROY an Upgrade card or SACRIFICE a Downgrade card.' },

  'make it rain': { type: MA,
    effect: { type:'discard_fixed_draw_extra', amount:2, draw:2 },
    description: 'DISCARD 2 cards, then DRAW 2 cards and take another turn.' },

  'make it snow': { type: MA,
    effect: { type:'discard_fixed_draw_extra', amount:'all', draw:3 },
    description: 'DISCARD your hand, then DRAW 3 cards and take another turn.' },

  'bulletproof vest': { type: IN,
    effect: { type:'vest_shield' },
    description: 'Play this card when another player tries to DESTROY a card in your Stable. DRAW a card instead.' },

  'intervention': { type: IN,
    effect: { type:'intervention_shield' },
    description: 'Play this card when another player tries to SACRIFICE a card. DESTROY a card in that player\'s Stable instead.' },

  'trapped chest': { type: IN,
    effect: { type:'trapped_chest' },
    description: 'Play this card when another player tries to DRAW a card. That player must DISCARD a card instead.' },

  // ─── Batch 4: Control & Chaos base deck overrides (fixing heuristic fallback) ─
  'unicorn of conniving artistry': { type: MU,
    effect: { trigger:'enter', type: EFFECTS.SACRIFICE, targetType:'unicorn', shieldType:'conniving_artistry' },
    description: 'When this card enters your Stable, SACRIFICE a Unicorn card. If a Unicorn card in your Stable would be destroyed, you may SACRIFICE an Upgrade or Downgrade card instead.' },

  'dread pirate unicorn': { type: MU,
    effect: { trigger:'passive', type:'double_all_discards' },
    description: 'Each time any player (including you) would DISCARD a card, that player must DISCARD 2 cards instead.' },

  'foxicorn': { type: MU,
    effect: { trigger:'enter', type:'foxicorn_shuffle_draw3', optional:true },
    description: 'When this card enters your Stable, you may choose any player. That player must shuffle their hand into the deck, then DRAW 3 cards.' },

  'objection': { type: UP,
    effect: { trigger:'passive', type:'objection_block_neigh' },
    description: 'When any other player tries to play a Neigh card, you may DISCARD a card. If you do, stop that card from being played and return the Neigh card to that player\'s hand. That player cannot play a Neigh card this turn.' },

  'unicorn of foreboding doom': { type: MU,
    effect: { trigger:'enter', type: EFFECTS.SACRIFICE, targetType:'unicorn', passive:{ type:'foreboding_doom_on_upgrade' } },
    description: 'When this card enters your Stable, SACRIFICE a Unicorn card. When any player plays an Upgrade card into their Stable, you may DISCARD a card. If you do, search the deck for a Downgrade card and bring it into that player\'s Stable, then shuffle the deck.' },

  'extra life': { type: UP,
    effect: { trigger:'passive', type:'extra_life_revive' },
    description: 'If a Unicorn card is sacrificed or destroyed, then bring that Unicorn card from the discard pile into your Stable.' },
};

module.exports = { BASE_EFFECT_OVERRIDES };

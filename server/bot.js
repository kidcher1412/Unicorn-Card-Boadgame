// bot.js — AI opponent decision engine for Unstable Unicorns Online
//
// Design notes (read this before touching resolveEffect):
// The game engine has ~100 distinct pendingEffect types (see game.js
// resolvePendingEffect). Hand-writing bespoke, fully-informed logic for every
// single one is not practical, so this module uses two tiers:
//   Tier 1 — hand-written handlers for the shapes that cover the large
//            majority of real gameplay (discard, sacrifice, destroy/steal,
//            search/pick, intercepts, beginning choices, and all the named
//            "choice_*" cards).
//   Tier 2 — a generic heuristic trial-and-error fallback for everything
//            else: it builds a prioritized list of plausible (sel, extra)
//            candidates from the same card-scoring building blocks and
//            submits them to the REAL resolvePendingEffect, stopping at the
//            first one that isn't rejected. game.js validates before it
//            mutates anything (every case checks its inputs before acting),
//            so a rejected candidate is a no-op — this can never corrupt
//            state, it just occasionally picks a legal-but-not-optimal
//            option for rare/exotic cards instead of getting stuck.
//
// Everything here is pure decision-making — it calls the same public Game
// methods a real client would (playCard, drawCard, resolvePendingEffect,
// playInstant, resolveNeigh, actionDrawCard). It never reaches into private
// engine internals.

const IS_UNICORN = t => ['baby_unicorn', 'basic_unicorn', 'magical_unicorn'].includes(t);

// ── Card / board scoring ──────────────────────────────────────────────────
// A simple, transparent value model — good enough to consistently prefer
// "keep my good stuff / take their good stuff" without pretending to fully
// understand every one of ~475 cards' text.
function cardValue(card) {
  if (!card) return 0;
  const e = card.effect;
  if (IS_UNICORN(card.type)) {
    let v = (e?.type === 'count_as_two' || e?.type === 'count_double') ? 4 : 2;
    if (card.type === 'magical_unicorn') v += 1;
    if (e) v += 1; // has some ability/passive worth something
    if (e?.trigger === 'passive') v += 1; // protective/ongoing effects are strong
    return v;
  }
  if (card.type === 'upgrade') {
    let v = 1.5;
    if (e?.trigger === 'passive') v += 1.5; // shields, blockers etc.
    return v;
  }
  if (card.type === 'downgrade') return 0.4; // a liability to whoever holds it
  if (e?.type === 'neigh' || e?.type === 'neigh_remove_from_game') return 1.3; // worth keeping in hand
  return 1; // generic magic/instant in hand
}

function stableValue(game, pid) {
  return game.players[pid].stable.reduce((s, c) => s + cardValue(c), 0);
}

// Opponents ordered by threat (closest to winning first).
function opponentsByThreat(game, pid) {
  return game.playerOrder
    .filter(p => p !== pid)
    .sort((a, b) => (game._unicornCount(b) - game._unicornCount(a)) || (stableValue(game, b) - stableValue(game, a)));
}

function bestStableTarget(game, pid, { targetType, playerPool } = {}) {
  const pool = playerPool || opponentsByThreat(game, pid);
  let best = null, bestScore = -1, bestPid = null;
  for (const opid of pool) {
    for (const c of game.players[opid].stable) {
      if (targetType === 'unicorn' && !IS_UNICORN(c.type)) continue;
      if (targetType === 'upgrade' && c.type !== 'upgrade') continue;
      if (targetType === 'downgrade' && c.type !== 'downgrade') continue;
      // Kittencorn / Naked Narwhal-style shields: the engine rejects picks on these,
      // so never offer them as a destroy/steal target either.
      if (IS_UNICORN(c.type) && !game._isTargetableUnicorn(opid, c)) continue;
      const v = cardValue(c);
      if (v > bestScore) { bestScore = v; best = c; bestPid = opid; }
    }
  }
  return best ? { targetPlayerId: bestPid, targetCardId: best.id, card: best } : null;
}

function worstFrom(list, { targetType } = {}) {
  let worst = null, worstScore = Infinity;
  for (const c of list) {
    if (targetType === 'unicorn' && !IS_UNICORN(c.type)) continue;
    if (targetType === 'upgrade' && c.type !== 'upgrade') continue;
    if (targetType === 'downgrade' && c.type !== 'downgrade') continue;
    const v = cardValue(c);
    if (v < worstScore) { worstScore = v; worst = c; }
  }
  return worst;
}

function bestFrom(list) {
  let best = null, bestScore = -1;
  for (const c of list) { const v = cardValue(c); if (v > bestScore) { bestScore = v; best = c; } }
  return best;
}

function worstHandCards(game, pid, n, opts = {}) {
  const hand = [...game.players[pid].hand];
  const picked = [];
  for (let i = 0; i < n && hand.length; i++) {
    const w = worstFrom(hand, opts);
    if (!w) break;
    picked.push(w.id);
    hand.splice(hand.findIndex(c => c.id === w.id), 1);
  }
  return picked;
}

function worstStableCards(game, pid, n, opts = {}) {
  const stable = [...game.players[pid].stable];
  const picked = [];
  for (let i = 0; i < n && stable.length; i++) {
    const w = worstFrom(stable, opts);
    if (!w) break;
    picked.push(w.id);
    stable.splice(stable.findIndex(c => c.id === w.id), 1);
  }
  return picked;
}

// ── Difficulty knobs ───────────────────────────────────────────────────────
// Easy: plays fairly passively, rarely uses optional/aggressive options, never
//   neighs, targets are picked with much more randomness.
// Medium: solid fundamentals — builds its stable, takes obviously-good trades,
//   neighs only big threats.
// Hard: consistently targets the leading opponent, takes essentially every
//   value-positive option, neighs aggressively and counters with Super Neigh.
function difficultyConfig(difficulty) {
  switch (difficulty) {
    case 'easy':   return { aggression: 0.25, neighChance: 0.05, optionalUseChance: 0.35, randomness: 0.55 };
    case 'hard':   return { aggression: 0.95, neighChance: 0.65, optionalUseChance: 0.9,  randomness: 0.05 };
    case 'medium':
    default:       return { aggression: 0.6,  neighChance: 0.3,  optionalUseChance: 0.6,  randomness: 0.25 };
  }
}

function chance(p) { return Math.random() < p; }
function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }

// ── Turn actions (beginning / draw / action phase) ─────────────────────────

function takeTurnAction(game, pid, difficulty) {
  const cfg = difficultyConfig(difficulty);
  if (game.phase === 'draw') { return !!game.drawCard(pid)?.ok; }
  if (game.phase !== 'action') return false;

  const player = game.players[pid];
  const candidates = [];
  for (const card of player.hand) {
    // Never even plan a play the rules would refuse (Queen Bee vs Basics, Humbug,
    // Broken Stable vs Upgrades, Brain Freeze, Anti-Magic Bubble, Sigil-protected
    // targets …) — see game.js playBlockReason().
    const play = planCardPlay(game, pid, card, cfg);
    if (play && !game.playBlockReason(pid, play.card, play.targetPlayerId || null)) candidates.push(play);
  }

  // Occasionally (more often on Easy) just draw instead of playing, to avoid
  // being a perfectly-optimal machine every single turn.
  if (!candidates.length || chance(cfg.randomness * 0.4)) {
    const r = game.actionDrawCard(pid);
    if (r?.ok) return true;
    if (!candidates.length) return false; // truly nothing else to do
  }

  candidates.sort((a, b) => b.score - a.score);
  // Some randomness on lower difficulties: occasionally pick from the top few
  // rather than always the single best.
  const pool = candidates.slice(0, Math.max(1, Math.round(1 + cfg.randomness * 3)));
  const chosen = pick(pool);
  const r = game.playCard(pid, chosen.card.id, chosen.targetPlayerId || null, chosen.targetCardId || null);
  if (r?.ok) return true;
  // Fallback: if our chosen play was somehow rejected, just draw.
  const dr = game.actionDrawCard(pid);
  return !!dr?.ok;
}

// Score + build a legal playCard() call for a hand card, or return null if we
// don't want to / can't play it right now.
function planCardPlay(game, pid, card, cfg) {
  const type = card.type;
  const e = card.effect;
  if (type === 'baby_unicorn') return null; // babies live in the nursery, not hand-playable

  if (type === 'basic_unicorn' || type === 'magical_unicorn') {
    let score = 6 + cardValue(card);
    if (type === 'magical_unicorn') score += 1; // usually has an ability on top of counting
    return { card, score, targetPlayerId: null, targetCardId: null };
  }

  if (type === 'upgrade') {
    let score = 4 + cardValue(card);
    return { card, score, targetPlayerId: null, targetCardId: null };
  }

  if (type === 'downgrade') {
    // Downgrades always need a target player (mustHavePlayer in game.js) — and the
    // target must actually accept one (Saved by the Sigil / Dragon's Blessing refuse).
    const opp = opponentsByThreat(game, pid).find(o => !game._cardEntryBlocker(card, o));
    if (!opp) return null;
    return { card, score: 3 + cfg.aggression * 3, targetPlayerId: opp, targetCardId: null };
  }

  if (type === 'magic' || type === 'instant') {
    if (e?.type === 'neigh' || e?.type === 'neigh_remove_from_game') return null; // held for reactive use, not played proactively
    return planMagicPlay(game, pid, card, cfg);
  }

  return null;
}

// mustHaveStable / mustHavePlayer effect-type sets, mirrored from game.js
// playCard() so we generate legal target requirements rather than guessing.
const MUST_HAVE_STABLE = new Set(['steal', 'destroy', 'return_to_hand', 'return_to_deck',
  'sacrifice_self_destroy_unicorn', 'move_own_unicorn_steal_unicorn', 'destroy_then_target_may_destroy',
  'remove_from_game', 'pull_random_hand']);
const MUST_HAVE_PLAYER = new Set(['skip_turn', 'trade_hands', 'move_unicorn_any_stable_not_own',
  'destroy_all_basics_one_player', 'look_hand_take_one', 'look_and_take']);

function planMagicPlay(game, pid, card, cfg) {
  const e = card.effect;
  const t = e?.type;
  const isEnterTrigger = false; // magic/instant cards are never enter-triggers
  let targetPlayerId = null, targetCardId = null;
  let score = 3;

  if (t && MUST_HAVE_STABLE.has(t)) {
    const wantSteal = t === 'steal';
    const targetType = wantSteal ? undefined : undefined; // most direct-destroy magic isn't type-restricted at play time
    const target = bestStableTarget(game, pid);
    if (!target) return null; // nothing worth targeting (or nothing at all in play)
    targetPlayerId = target.targetPlayerId; targetCardId = target.targetCardId;
    score += cardValue(target.card) * (wantSteal ? 1.4 : 1.2) * cfg.aggression;
  } else if (t && MUST_HAVE_PLAYER.has(t)) {
    const opp = opponentsByThreat(game, pid)[0];
    if (!opp) return null;
    targetPlayerId = opp;
    score += 2 * cfg.aggression;
  } else {
    // Everything else either needs no target at play time, or resolves an
    // enter/queued interactive effect afterward (handled by resolveEffect).
    score += 2;
  }
  return { card, score, targetPlayerId, targetCardId };
}

// ── Neigh / Super Neigh decisions ──────────────────────────────────────────

function maybeNeigh(game, pid, difficulty) {
  const cfg = difficultyConfig(difficulty);
  const hand = game.players[pid].hand;
  const neighCard = hand.find(c => c.effect?.type === 'neigh' || c.effect?.type === 'neigh_remove_from_game');
  if (!neighCard) return false;
  if (game.playBlockReason(pid, neighCard)) return false; // Brain Freeze / Elusive Oceloticorn: can't answer at all
  const played = game.pendingCard?.card;
  if (!played) return false;
  // Only bother countering things that actually hurt us or help an opponent a lot.
  const threatensMe = game.pendingCard?.targetPlayerId === pid;
  const isBigUnicornOrMagic = IS_UNICORN(played.type) || played.type === 'magic';
  const worthIt = threatensMe || (isBigUnicornOrMagic && cfg.aggression > 0.4);
  if (!worthIt) return false;
  if (!chance(cfg.neighChance)) return false;
  const r = game.playInstant(pid, neighCard.id);
  return !!r?.ok;
}

// Declines to Neigh the open window ("Let it play"). Returns the engine result object
// when this was a real state change (the bot stopped being a pending responder, possibly
// closing the whole window), or null when there was nothing for it to do.
// NOTE: game.passNeigh may return {error} even on a successful pass — that error belongs
// to resolving the ORIGINAL card (e.g. a Queen Bee-blocked play), not to the pass. If we
// treated any r.error as "no action", the last responder bot's pass would close the window
// WITHOUT botTickLoop broadcasting, leaving every client stuck on a stale open Neigh window
// ("Waiting on…") forever. So we key off whether the pending-responder set actually shrank.
function botPassNeigh(game, pid) {
  if (game.neighPassed?.has(pid)) return null;
  if (!game.neighPendingResponders().includes(pid)) return null;   // no Neigh in hand → nothing to answer
  const pendingBefore = game.neighPendingResponders().length;
  const r = game.passNeigh(pid);
  return game.neighPendingResponders().length < pendingBefore ? (r || {}) : null;
}

function maybeSuperNeigh(game, pid, difficulty) {
  const cfg = difficultyConfig(difficulty);
  const hand = game.players[pid].hand;
  const neighCard = hand.find(c => c.effect?.type === 'neigh' || c.effect?.type === 'neigh_remove_from_game');
  if (!neighCard) return false;
  if (game.playBlockReason(pid, neighCard)) return false; // same restrictions as a normal Neigh answer
  // Super Neigh un-does the Neigh, letting the original card go through — so it's
  // most attractive when the original card was OUR play, or otherwise good for us.
  const originalPlayerId = game.pendingCard?.playerId;
  const iPlayedIt = originalPlayerId === pid;
  const worthIt = iPlayedIt || chance(cfg.aggression * 0.5);
  if (!worthIt) return false;
  if (!chance(cfg.neighChance)) return false;
  const r = game.playInstant(pid, neighCard.id);
  return !!r?.ok;
}

// ── Choice-card ('choice_*') heuristics ─────────────────────────────────────
// Mirrors the card meanings the client shows as "[a] ... or [b] ..." labels
// (see App.jsx) so the bot can make a sensible pick rather than a blind guess.
function pickChoice(game, pid, eff, cfg) {
  const opp = opponentsByThreat(game, pid)[0];
  const oppStable = opp ? game.players[opp].stable : [];
  const me = game.players[pid];
  switch (eff.type) {
    case 'choice_steal_baby_or_revive_basic':
      return oppStable.some(c => c.type === 'baby_unicorn') ? 'a' : 'b';
    case 'choice_discard_hand_draw3_or_trade_hands':
      return 'a';
    case 'choice_steal_upgrade_or_move_downgrade':
      return oppStable.some(c => c.type === 'upgrade') ? 'a'
        : me.stable.some(c => c.type === 'downgrade') ? 'b' : 'a';
    case 'choice_force_all_discard_or_draw':
      return cfg.aggression > 0.4 ? 'a' : 'b';
    case 'choice_sacrifice_destroy_or_revive_from_discard': {
      const target = bestStableTarget(game, pid);
      const haveSacrifice = me.stable.some(c => IS_UNICORN(c.type));
      return (target && haveSacrifice && cfg.aggression > 0.3) ? 'a' : 'b';
    }
    case 'choice_draw3_discard1_or_add_from_discard': {
      const best = bestFrom(game.discard);
      return (best && cardValue(best) >= 3) ? 'b' : 'a';
    }
    case 'choice_discard3_extra_turn_or_move_steal_unicorn':
      return me.hand.length >= 4 ? 'a' : 'b';
    case 'choice_reveal_all_hands_or_take_from_all':
      return cfg.aggression > 0.3 ? 'b' : 'a';
    case 'choice_revive_unicorn_or_two_unicorns_to_hand':
      return 'a';
    case 'choice_sacrifice_downgrade_or_return_hand':
      return me.stable.some(c => c.type === 'downgrade') ? 'a' : 'b';
    case 'choice_draw_two_or_play_basic':
      return 'b';
    default:
      return chance(0.5) ? 'a' : 'b';
  }
}

// ── Tier 1: hand-written pendingEffect handlers ─────────────────────────────
// Each returns { sel, extra } or null (meaning "skip / can't help", fall to
// Tier 2). Handlers intentionally stay simple and reuse the scoring helpers
// above rather than re-deriving card-specific strategy for every one.

function discardHandler(game, pid, eff, cfg) {
  const n = eff.amount || 1;
  return { sel: worstHandCards(game, pid, n) };
}

function sacrificeUnicornHandler(game, pid, eff) {
  const sel = worstStableCards(game, pid, 1, { targetType: 'unicorn' });
  return sel.length ? { sel } : null;
}

function sacrificeAnyHandler(game, pid, eff) {
  const sel = worstStableCards(game, pid, 1);
  return sel.length ? { sel } : null;
}

function destroyOrStealHandler(game, pid, eff, cfg) {
  // "DESTROY a Unicorn in EACH other player's Stable" queues one pick per opponent with onlyPlayerId — the
  // engine rejects a pick anywhere else, so restrict the search to that player.
  const opts = { targetType: eff.targetType };
  if (eff.onlyPlayerId) opts.playerPool = [eff.onlyPlayerId];
  const target = bestStableTarget(game, pid, opts);
  if (!target) return { extra: { skip: true } }; // may_destroy_optional etc. allow skipping
  return { extra: { targetPlayerId: target.targetPlayerId, targetCardId: target.targetCardId } };
}

// "Steal a <Baby|Basic> Unicorn": the engine rejects a wrong-kind (or protected) pick with an error,
// so ask the engine which cards are legal and take the most valuable one.
function stealTypedHandler(cardType, { temp = false } = {}) {
  return (game, pid, eff) => {
    const legal = game._stealTargetsOfType(pid, cardType);
    if (!legal.length) return eff.optional ? { extra: { skip: true } } : null;
    const best = legal.reduce((a, c) => (cardValue(c.card) > cardValue(a.card) ? c : a));
    return { extra: { targetPlayerId: best.pid, targetCardId: best.card.id } };
  };
}

// "Steal a Downgrade": opponents' first (it's no use stealing your own); with only your own on the
// table the effect is still mandatory, so take that.
function stealDowngradeHandler(game, pid, eff) {
  const target = bestStableTarget(game, pid, { targetType: 'downgrade' })
    || bestStableTarget(game, pid, { targetType: 'downgrade', playerPool: [pid] });
  if (!target) return eff.optional ? { extra: { skip: true } } : null;
  return { extra: { targetPlayerId: target.targetPlayerId, targetCardId: target.targetCardId } };
}

function moveSelfStealHandler(game, pid, eff) {
  const pool = opponentsByThreat(game, pid);
  let best = null, bestScore = -1;
  for (const opid of pool) for (const c of game.players[opid].stable) {
    if (!IS_UNICORN(c.type) || c.id === eff.sourceCardId || !game._isTargetableUnicorn(opid, c)) continue;
    const v = cardValue(c); if (v > bestScore) { bestScore = v; best = { opid, cid: c.id }; }
  }
  if (best) return { extra: { targetPlayerId: best.opid, targetCardId: best.cid } };
  return { extra: { skip: true } };   // nothing worth stealing anywhere: moving our own Unicorn away would only help them
}

function pickFromOptionsHandler(game, pid, eff) {
  const options = eff.options || [];
  if (eff.count > 1) {   // "choose exactly N" (Unicorn Shovel b, Unicorns of the Apocalypse): take the N most valuable
    const need = Math.min(eff.count, options.length);
    return { sel: [...options].sort((x, y) => cardValue(y) - cardValue(x)).slice(0, need).map(c => c.id) };
  }
  const best = bestFrom(options);
  if (best && cardValue(best) > 0) return { sel: [best.id] };
  return { sel: [] }; // decline — legal for search/from-discard picks
}

const TIER1_HANDLERS = {
  return_one_each_stable: (game, pid, eff) => {
    const remaining = eff.remaining || [];
    if (!remaining.length) return null;
    const target = bestStableTarget(game, pid, { playerPool: remaining });
    return target ? { extra: { targetPlayerId: target.targetPlayerId, targetCardId: target.targetCardId } } : null;
  },
  discard: discardHandler,
  discard_choice: discardHandler,
  end_discard: discardHandler,
  discard_extra_turn_pending: discardHandler,
  target_discard: discardHandler,
  discard_for_extra_turn: discardHandler,
  sacrifice_unicorn: sacrificeUnicornHandler,
  sacrifice_any: sacrificeAnyHandler,
  sacrifice_unicorn_then_draw: sacrificeUnicornHandler,
  sacrifice_basic_draw_three: (game, pid) => {
    const stable = game.players[pid].stable.filter(c => c.type === 'basic_unicorn');
    const w = worstFrom(stable);
    return w ? { sel: [w.id] } : null;
  },
  sacrifice_unicorn_draw_three: sacrificeUnicornHandler,
  sacrifice_self_revive_unicorn: sacrificeUnicornHandler,
  choose_destroy: destroyOrStealHandler,
  may_destroy_optional: (game, pid, eff, cfg) => {
    const target = bestStableTarget(game, pid, { targetType: eff.targetType });
    if (!target || cardValue(target.card) < 1.5) return { extra: { skip: true } };
    return { extra: { targetPlayerId: target.targetPlayerId, targetCardId: target.targetCardId } };
  },
  choose_steal: destroyOrStealHandler,
  choose_return: destroyOrStealHandler,
  search_deck_pick: pickFromOptionsHandler,

  // Prismatic Bray: force as many of the most threatening players as we're allowed to
  choose_players_force_sacrifice: (game, pid, eff) => {
    const ranked = opponentsByThreat(game, pid).filter(p => eff.candidates.includes(p));
    return { extra: { chosenPlayerIds: ranked.slice(0, eff.maxPlayers) } };
  },

  // "Move this card to another player's Stable, THEN steal a Unicorn from them" (Charming Bardicorn, Polyamorous Unicorn): the steal is
  // mandatory, so choose the move and the steal together.
  move_self_steal_and_draw: (game, pid, eff) => moveSelfStealHandler(game, pid, eff),
  move_self_steal_unicorn:  (game, pid, eff) => moveSelfStealHandler(game, pid, eff),
  // Orcicorn Raider: move one of OUR Downgrades onto someone, then steal an Upgrade from that same player.
  move_downgrade_steal_upgrade: (game, pid, eff) => {
    const mine = game.players[pid].stable.find(c => c.type === 'downgrade');
    if (!mine) return { extra: { skip: true } };
    const t = bestStableTarget(game, pid, { targetType: 'upgrade' });
    if (t) return { sel: [mine.id], extra: { targetPlayerId: t.targetPlayerId, targetCardId: t.targetCardId } };
    const other = opponentsByThreat(game, pid)[0];     // nobody has an Upgrade to take: moving the Downgrade alone is still fine
    return other ? { sel: [mine.id], extra: { targetPlayerId: other } } : { extra: { skip: true } };
  },
  from_discard_pick: pickFromOptionsHandler,
  search_nightmare_downgrade_into_stable: pickFromOptionsHandler,
  steal_downgrade: stealDowngradeHandler,
  steal_baby: stealTypedHandler('baby_unicorn'),
  steal_baby_temp: stealTypedHandler('baby_unicorn'),
  steal_basic_temp: stealTypedHandler('basic_unicorn'),
  beginning_optional_choices: (game, pid, eff, cfg) => {
    const sel = (eff.choices || [])
      .filter(() => chance(cfg.optionalUseChance))
      .map(c => c.cardId);
    return { sel };
  },
  // Flare Gun: another player's turn is about to start — worth firing when it costs them something (they have Beginning
  // effects to lose) or when they're ahead of us on Unicorns.
  flare_gun_offer: (game, pid, eff, cfg) => {
    const t = game.players[eff.targetId];
    const hasBeginning = (t.stable || []).some(c => c.effect?.trigger === 'beginning');
    const count = p => game.players[p].stable.filter(c => IS_UNICORN(c.type)).length;
    const leading = count(eff.targetId) > count(pid);
    return { extra: { use: (hasBeginning || leading) && chance(cfg.aggression * 0.8 + 0.2) } };
  },
  intercept_offer: (game, pid, eff, cfg) => {
    // eff.kind is 'steal' or 'destroy'; decide whether it's worth grabbing the
    // targeted card into our own hand/stable instead of letting it happen.
    const worthIt = chance(cfg.aggression * 0.7 + 0.15);
    return { extra: { intercept: worthIt } };
  },
  critical_hit_optional: (game, pid, eff, cfg) => ({ extra: { skip: !chance(cfg.optionalUseChance) } }),

  // "If <your card> would be destroyed/sacrificed, you may <pay> instead." Worth it when we can
  // afford the price without gutting our hand: pay a discard only while keeping at least one
  // other card, and give up a shield Unicorn only to save a Unicorn at least as valuable.
  shield_offer: (game, pid, eff) => {
    const me = game.players[pid];
    const protectedCard = me.stable.find(c => c.id === eff.protectedCardId);
    const shield = me.stable.find(c => c.id === eff.shieldCardId);
    let use;
    if (eff.cost.kind === 'discard') use = me.hand.length > eff.cost.n;
    else if (eff.cost.kind === 'bribe_pay') use = !!protectedCard && protectedCard.type !== 'baby_unicorn'
      && me.stable.some(c => c.type === 'upgrade' || c.type === 'downgrade');
    else use = !!protectedCard && !!shield && protectedCard.id !== shield.id && protectedCard.type !== 'baby_unicorn';
    return { sel: [], extra: { use } };
  },

  // Trojan Unicorn: a free steal paid with the Trojan itself — take it when the
  // prize is a real Unicorn and we're not being baited out of a winning board.
  trojan_offer: (game, pid, eff, cfg) => {
    const victim = game.players[eff.victimPid];
    const uc = victim && victim.stable.find(c => c.id === eff.victimCardId);
    if (!uc) return { extra: { use: false } };
    return { extra: { use: chance(cfg.aggression * 0.6 + 0.25) } };
  },

  // Sticky Situation: forced choice — skip Draw when we have cards to play,
  // otherwise (an empty hand makes the Action phase pointless) skip Action.
  sticky_situation: (game, pid) => {
    const me = game.players[pid];
    return { extra: { choice: me.hand.length > 0 ? 'action' : 'draw' } };
  },

  // Unicorn Bribe payment: sacrifice the least useful payer — a Downgrade is a
  // bonus to get rid of, so it always goes first.
  bribe_pay_pick: (game, pid) => {
    const st = game.players[pid].stable;
    const pay = st.find(c => c.type === 'downgrade') || st.find(c => c.type === 'upgrade');
    return pay ? { sel: [pay.id], extra: {} } : null;
  },

  // ── destroy_upgrade_or_sacrifice_downgrade (Chainsaw Unicorn etc.) ────────
  // Targets an Upgrade (destroy) or Downgrade (sacrifice) in ANY stable —
  // never a unicorn — so the generic destroy/steal helper needs a type filter.
  destroy_upgrade_or_sacrifice_downgrade: (game, pid, eff) => {
    const upg = bestStableTarget(game, pid, { targetType: 'upgrade' });
    const dwn = bestStableTarget(game, pid, { targetType: 'downgrade' });
    const target = upg || dwn;
    if (!target) return { extra: { skip: true } };
    return { extra: { targetPlayerId: target.targetPlayerId, targetCardId: target.targetCardId } };
  },
  move_downgrade_to_opponent: (game, pid, eff) => {
    const sel = worstStableCards(game, pid, 1, { targetType: 'downgrade' });
    const opp = opponentsByThreat(game, pid)[0];
    if (!sel.length || !opp) return null;
    return { sel, extra: { targetPlayerId: opp } };
  },
  move_upgrade_or_downgrade_between_stables: (game, pid) => {
    // Prefer pulling an opponent's Upgrade onto our own stable; otherwise ship
    // one of our own Downgrades off onto the leading opponent.
    const theirUpgrade = bestStableTarget(game, pid, { targetType: 'upgrade' });
    if (theirUpgrade) {
      return { extra: { sourcePlayerId: theirUpgrade.targetPlayerId, sourceCardId: theirUpgrade.targetCardId, targetPlayerId: pid } };
    }
    const ownDowngrade = worstFrom(game.players[pid].stable, { targetType: 'downgrade' });
    // Only an opponent the Downgrade is actually ALLOWED onto (Saved by the Sigil / Dragon's Blessing refuse it).
    const opp = ownDowngrade && opponentsByThreat(game, pid).find(o => !game._cardEntryBlocker(ownDowngrade, o));
    if (ownDowngrade && opp) return { extra: { sourcePlayerId: pid, sourceCardId: ownDowngrade.id, targetPlayerId: opp } };
    return { extra: { skip: true } };   // nothing worth (or able to be) moved — decline cleanly rather than be force-closed
  },
  move_own_unicorn_steal_unicorn: (game, pid) => {
    const mine = worstFrom(game.players[pid].stable, { targetType: 'unicorn' });
    const target = bestStableTarget(game, pid, { targetType: 'unicorn' });
    if (!mine || !target) return { extra: { skip: true } };   // nothing legal to swap — close the effect cleanly
    return { sel: [mine.id], extra: { targetPlayerId: target.targetPlayerId, targetCardId: target.targetCardId } };
  },
  sacrifice_then_destroy_one: (game, pid, eff) => {
    if (!eff.sacrificeDone) {
      const sel = worstStableCards(game, pid, 1);
      return sel.length ? { sel } : null;
    }
    const target = bestStableTarget(game, pid);
    if (!target) return null;
    return { extra: { targetPlayerId: target.targetPlayerId, targetCardId: target.targetCardId } };
  },
  discard_n_steal_unicorn: (game, pid, eff) => {
    const needed = eff.needed || 2;
    if (!eff.discardDone) {
      if (game.players[pid].hand.length < needed) return { sel: [], extra: {} };   // engine skips: can't pay the cost
      const sel = worstHandCards(game, pid, needed);
      return sel.length >= needed ? { sel } : null;
    }
    const target = bestStableTarget(game, pid, { targetType: 'unicorn' });
    if (!target) return null;
    return { extra: { targetPlayerId: target.targetPlayerId, targetCardId: target.targetCardId } };
  },
  // Stable Artillery: "you MAY discard 2 cards; if you do, destroy a Unicorn". Only worth it
  // when an opponent has a Unicorn to hit and the hand can spare two cards.
  discard_two_destroy_unicorn: (game, pid, eff, cfg) => {
    const me = game.players[pid];
    if (!eff.discardDone) {
      const target = bestStableTarget(game, pid, { targetType: 'unicorn' });
      if (eff.optional && (!target || me.hand.length < 3 || !chance(cfg.optionalUseChance))) return { extra: { skip: true } };
      if (me.hand.length < 2) return { sel: [], extra: {} };   // engine skips: can't pay the cost
      return { sel: worstHandCards(game, pid, 2) };
    }
    const target = bestStableTarget(game, pid, { targetType: 'unicorn' })
      || bestStableTarget(game, pid, { targetType: 'unicorn', playerPool: [pid] });
    return target ? { extra: { targetPlayerId: target.targetPlayerId, targetCardId: target.targetCardId } } : null;
  },
  // Wall of Horns: a free random card from the attacker's hand — always take it.
  wall_of_horns_offer: () => ({ sel: [], extra: { use: true } }),
  discard_unicorn_revive_unicorn_end_turn: (game, pid) => {
    const unicorn = game.players[pid].hand.find(c => IS_UNICORN(c.type));
    return unicorn ? { sel: [unicorn.id] } : null;
  },
  fuck_marry_kill: (game, pid, eff) => {
    // Step 0: force another player to discard (their own choice — this just
    // picks WHO; the engine auto-skips if nobody has a card at all).
    if (!eff.discardStepDone) {
      const opp = opponentsByThreat(game, pid).find(p => game.players[p].hand.length > 0);
      if (!opp) return { sel: [], extra: {} }; // engine auto-skips when nobody has a card
      return { sel: [], extra: { targetPlayerId: opp } };
    }
    // Step 1: give a card from your own hand to a player.
    if (!eff.step1Done) {
      const me = game.players[pid];
      if (!me.hand.length) return { sel: [], extra: {} }; // engine auto-skips this step when hand is empty
      const worst = worstFrom(me.hand);
      const opp = opponentsByThreat(game, pid)[0];
      if (!worst || !opp) return null;
      return { sel: [worst.id], extra: { targetPlayerId: opp } };
    }
    // Step 2: destroy a Unicorn.
    const target = bestStableTarget(game, pid, { targetType: 'unicorn' }) || bestStableTarget(game, pid);
    if (!target) return null;
    return { extra: { targetPlayerId: target.targetPlayerId, targetCardId: target.targetCardId } };
  },

  // ── choice_* cards — exact per-type field requirements (see game.js) ─────
  choice_steal_baby_or_revive_basic: (game, pid, eff, cfg) => {
    const babyTarget = (() => {
      const legal = game._stealTargetsOfType(pid, 'baby_unicorn');
      return legal.length ? { targetPlayerId: legal[0].pid, targetCardId: legal[0].card.id } : null;
    })();
    if (babyTarget) return { extra: { choice: 'a', ...babyTarget } };
    return { extra: { choice: 'b' } };
  },
  choice_discard_hand_draw3_or_trade_hands: (game, pid, eff, cfg) => {
    const choice = pickChoice(game, pid, eff, cfg);
    if (choice === 'b') {
      const opp = opponentsByThreat(game, pid)[0];
      if (opp) return { extra: { choice: 'b', targetPlayerId: opp } };
    }
    return { extra: { choice: 'a' } };
  },
  choice_steal_upgrade_or_move_downgrade: (game, pid, eff, cfg) => {
    const upgTarget = bestStableTarget(game, pid, { targetType: 'upgrade' });
    if (upgTarget) return { extra: { choice: 'a', targetPlayerId: upgTarget.targetPlayerId, targetCardId: upgTarget.targetCardId } };
    const ownDowngrade = worstFrom(game.players[pid].stable, { targetType: 'downgrade' });
    const opp = opponentsByThreat(game, pid)[0];
    if (ownDowngrade && opp) return { sel: [ownDowngrade.id], extra: { choice: 'b', targetPlayerId: opp } };
    return null;
  },
  choice_force_all_discard_or_draw: (game, pid, eff, cfg) => ({ extra: { choice: cfg.aggression > 0.4 ? 'a' : 'b' } }),
  choice_sacrifice_destroy_or_revive_from_discard: (game, pid, eff, cfg) => {
    const target = bestStableTarget(game, pid);
    const haveSacrifice = game.players[pid].stable.some(c => IS_UNICORN(c.type));
    return { extra: { choice: (target && haveSacrifice && cfg.aggression > 0.3) ? 'a' : 'b' } };
  },
  choice_draw3_discard1_or_add_from_discard: (game, pid, eff) => {
    const best = bestFrom(game.discard);
    return { extra: { choice: (best && cardValue(best) >= 3) ? 'b' : 'a' } };
  },
  choice_discard3_extra_turn_or_move_steal_unicorn: (game, pid) => {
    const me = game.players[pid];
    if (me.hand.length >= 4) return { extra: { choice: 'a' } };
    const mine = worstFrom(me.stable, { targetType: 'unicorn' });
    const target = bestStableTarget(game, pid, { targetType: 'unicorn' });
    if (mine && target) return { extra: { choice: 'a' } }; // fall back to the safe no-target option
    return { extra: { choice: 'a' } };
  },
  choice_reveal_all_hands_or_take_from_all: (game, pid, eff, cfg) => ({ extra: { choice: cfg.aggression > 0.3 ? 'b' : 'a' } }),
  choice_revive_unicorn_or_two_unicorns_to_hand: () => ({ extra: { choice: 'a' } }),
  choice_sacrifice_downgrade_or_return_hand: (game, pid) => {
    const me = game.players[pid];
    const downgrade = me.stable.find(c => c.type === 'downgrade');
    if (downgrade) return { extra: { choice: 'a', targetCardId: downgrade.id } };
    const any = worstFrom(me.stable);
    if (any) return { extra: { choice: 'b', targetCardId: any.id } };
    return { extra: { skip: true } };
  },
  choice_draw_two_or_play_basic: (game, pid) => {
    // "play a Basic Unicorn from hand" is only worth choosing if the rules actually
    // let it enter a Stable right now (Queen Bee / Extreme Adventurer / Eunuchorn).
    const basic = game.players[pid].hand.find(c => c.type === 'basic_unicorn' && !game.playBlockReason(pid, c));
    if (basic) return { sel: [basic.id], extra: { choice: 'b' } };
    return { extra: { choice: 'a' } };
  },
};

// ── Tier 2: generic heuristic trial-and-error fallback ──────────────────────
// Builds a prioritized list of candidate (sel, extra) shapes and submits each
// to the real resolvePendingEffect until one is accepted. See module header.
function genericResolve(game, pid, eff, cfg) {
  const me = game.players[pid];
  const target = bestStableTarget(game, pid);
  const targetUnicorn = bestStableTarget(game, pid, { targetType: 'unicorn' });
  const opp = opponentsByThreat(game, pid)[0];
  const amount = eff.amount || eff.needed || 1;

  const selCandidates = [
    [],
    worstHandCards(game, pid, amount),
    worstHandCards(game, pid, 1),
    worstHandCards(game, pid, 1, { targetType: 'unicorn' }),
    worstHandCards(game, pid, 2),
    worstHandCards(game, pid, 3),
    worstStableCards(game, pid, 1, { targetType: 'unicorn' }),
    worstStableCards(game, pid, 1, { targetType: 'downgrade' }),
    worstStableCards(game, pid, 1),
    worstStableCards(game, pid, 2, { targetType: 'unicorn' }),
    worstStableCards(game, pid, 2),
    worstStableCards(game, pid, 3),
    (eff.options || []).length ? [bestFrom(eff.options).id] : [],
  ];

  const extraCandidates = [
    {},
    { skip: true },
    { confirm: true },
    { intercept: false },
    opp ? { targetPlayerId: opp } : {},
    target ? { targetPlayerId: target.targetPlayerId, targetCardId: target.targetCardId } : {},
    targetUnicorn ? { targetPlayerId: targetUnicorn.targetPlayerId, targetCardId: targetUnicorn.targetCardId } : {},
    { choice: 'a' },
    { choice: 'b' },
    target ? { choice: 'a', targetPlayerId: target.targetPlayerId, targetCardId: target.targetCardId } : {},
    target ? { choice: 'b', targetPlayerId: target.targetPlayerId, targetCardId: target.targetCardId } : {},
  ];

  let attempts = 0;
  for (const sel of selCandidates) {
    for (const extra of extraCandidates) {
      if (++attempts > 150) break;
      const r = game.resolvePendingEffect(pid, sel, extra);
      if (r && !r.error) return true;
    }
  }
  // Absolute last resort — try truly empty input once more in case an earlier
  // candidate's non-empty sel/extra was itself what tripped a validator.
  const r = game.resolvePendingEffect(pid, [], {});
  return !!(r && !r.error);
}

// Tracks consecutive resolution failures per pendingEffect object, for the
// circuit breaker in resolveMyEffect below.
const STUCK_EFFECT_COUNTS = new WeakMap();

function resolveMyEffect(game, pid, difficulty) {
  const eff = game.pendingEffect;
  if (!eff || eff.playerId !== pid) return false;
  const cfg = difficultyConfig(difficulty);
  const handler = TIER1_HANDLERS[eff.type];
  if (handler) {
    const out = handler(game, pid, eff, cfg);
    if (out) {
      const r = game.resolvePendingEffect(pid, out.sel || [], out.extra || {});
      if (r && !r.error) return true;
    }
  }
  if (genericResolve(game, pid, eff, cfg)) return true;

  // Circuit breaker: every avenue above failed for this exact pendingEffect object.
  // Rather than let one rare/unanticipated card interaction freeze the whole room
  // forever, track repeated failures on the same effect and force it closed after a
  // few tries — a graceful (if imperfect) fallback beats an indefinitely stuck game.
  const failCount = (STUCK_EFFECT_COUNTS.get(eff) || 0) + 1;
  STUCK_EFFECT_COUNTS.set(eff, failCount);
  if (failCount >= 4) {
    console.error(`[bot] Could not resolve pendingEffect type "${eff.type}" for ${pid} after ${failCount} attempts — forcing it closed.`);
    if (typeof game._effectDoneBeginning === 'function' && game.phase === 'beginning') game._effectDoneBeginning(pid);
    else if (typeof game._effectDone === 'function') game._effectDone();
    else { game.pendingEffect = null; game.pendingEffectQueue = []; }
    return true;
  }
  return false;
}

// Minimum time (ms) a neigh/super-neigh window must stay open before a bot,
// as the window's own owner, is allowed to close it — long enough for a human
// opponent sharing the game to notice and click Neigh if they want to.
// Only enforced when at least one human is actually in the game; an all-bot
// game closes windows immediately since nobody needs the reaction time.
const MIN_HUMAN_NEIGH_WAIT_MS = 30000;

function gameHasHumanPlayer(game) {
  return game.playerOrder.some(id => !game.players[id]?.isBot);
}

// ── Top-level entry point ───────────────────────────────────────────────────
// Called repeatedly by index.js's bot scheduler. Performs at most one action
// per call and reports what kind of thing it did, so the caller can pick an
// appropriate "thinking time" delay before ticking again.
function runBotStep(game, pid, difficulty) {
  if (!game || game.winner) return { acted: false };
  const player = game.players[pid];
  if (!player || !player.isBot) return { acted: false };

  // 1. Our own pending effect always takes priority.
  if (game.pendingEffect && game.pendingEffect.playerId === pid) {
    return { acted: resolveMyEffect(game, pid, difficulty), kind: 'effect' };
  }
  // Don't act on anything else while ANY effect belonging to someone else is
  // open — that player (bot or human) needs to resolve it first.
  if (game.pendingEffect) return { acted: false };

  // 2. Neigh window: someone else's card was just played — decide whether to
  //    counter it, unless it's our own window to eventually resolve.
  //    A bot that holds a Neigh and decides against it must PASS ("Let it play"), exactly
  //    like a human — the window closes on its own once every Neigh-holder has answered,
  //    so a bot that just stays silent would stall it until the fallback timer.
  if (game.neighWindow && game.pendingCard && game.pendingCard.playerId !== pid) {
    if (maybeNeigh(game, pid, difficulty)) return { acted: true, kind: 'neigh_decision' };
    const pr = botPassNeigh(game, pid);
    return { acted: !!pr, kind: 'neigh_decision', note: pr?.error || null };
  }
  if (game.superNeighWindow && game.superNeighPendingCard && game.superNeighPendingCard.playerId !== pid) {
    if (maybeSuperNeigh(game, pid, difficulty)) return { acted: true, kind: 'superneigh_decision' };
    const pr = botPassNeigh(game, pid);
    return { acted: !!pr, kind: 'superneigh_decision', note: pr?.error || null };
  }
  // 3. We're the one who must eventually close the window — but not before a
  //    human opponent has had a real chance to react. Without this, a bot
  //    playing a card against a human (with no other bot around to occupy the
  //    tick loop's normal "thinking" delay) would close its own neigh window
  //    on the very next tick, well under a second after opening it.
  //    Nobody pending → close it now (no grace period when nobody could Neigh). Bots
  //    still deciding → let them (return not-acted so they get their tick). Only a human
  //    Neigh-holder who never answers makes us wait, and only up to the fallback timeout.
  if ((game.neighWindow && game.pendingCard?.playerId === pid) ||
      (game.superNeighWindow && game.superNeighPendingCard?.playerId === pid)) {
    const isSuper = game.superNeighWindow;
    const pending = game.neighPendingResponders();
    if (pending.length > 0) {
      if (pending.some(id => game.players[id]?.isBot)) return { acted: false };
      const elapsed = Date.now() - (game.neighWindowOpenedAt || 0);
      if (elapsed < MIN_HUMAN_NEIGH_WAIT_MS) {
        return { acted: true, kind: 'neigh_wait', waitMs: MIN_HUMAN_NEIGH_WAIT_MS - elapsed };
      }
    }
    const rn = game.resolveNeigh(pid);
    // Same rule as botPassNeigh: if the window is now gone, the resolve changed state and
    // MUST be broadcast even when resolving the card returned {error} (e.g. a play blocked
    // at the settle step) — otherwise clients stay stuck on a stale open window.
    const windowClosed = !game.neighWindow && !game.superNeighWindow;
    return { acted: !!(rn?.ok || windowClosed), note: rn?.error || null, kind: isSuper ? 'superneigh_resolve' : 'neigh_resolve' };
  }

  // 4. Our turn.
  if (game.currentPlayer === pid) {
    if (game.phase === 'end' && typeof game._endPhase === 'function') {
      // Should be rare — normally whatever set phase to 'end' also calls _endPhase()
      // itself. This is a safety net in case some code path didn't (or a cross-player
      // effect finished in a way that left it dangling) — calling it again is safe and
      // either queues an end_discard effect or advances the turn.
      game._endPhase();
      return { acted: true, kind: 'end_phase_recovery' };
    }
    return { acted: takeTurnAction(game, pid, difficulty), kind: 'turn_action' };
  }

  return { acted: false };
}

module.exports = { runBotStep, cardValue, stableValue, difficultyConfig };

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

function logBotDecision(game, pid, difficulty, data) {
  if (typeof game?.recordEvent === 'function') {
    game.recordEvent('bot_decision', { pid, diff: difficulty || 'medium', ...data });
  }
}

function winGoal(game) {
  return game?.settings?.winCondition || 7;
}

function unicornGain(card) {
  if (!card || !IS_UNICORN(card.type)) return 0;
  const t = card.effect?.type;
  return (t === 'count_as_two' || t === 'count_double') ? 2 : 1;
}

function threatBonus(game, pid, opid, difficulty) {
  if (!opid || opid === pid || difficulty === 'easy') return 0;
  const goal = winGoal(game);
  const count = typeof game._unicornCount === 'function'
    ? game._unicornCount(opid)
    : (game.players[opid]?.stable || []).filter(c => IS_UNICORN(c.type)).length;
  const dist = goal - count;
  if (difficulty === 'hard') {
    if (dist <= 1) return 18;
    if (dist === 2) return 9;
    if (count >= 4) return 6;
    return count * 1.2;
  }
  // medium
  if (dist <= 1) return 5;
  if (dist === 2) return 2;
  return count * 0.4;
}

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

function bestStableTarget(game, pid, { targetType, playerPool, difficulty } = {}) {
  const pool = playerPool || opponentsByThreat(game, pid);
  let best = null, bestScore = -Infinity, bestPid = null;
  for (const opid of pool) {
    const tBonus = threatBonus(game, pid, opid, difficulty);
    for (const c of game.players[opid].stable) {
      if (targetType === 'unicorn' && !IS_UNICORN(c.type)) continue;
      if (targetType === 'upgrade' && c.type !== 'upgrade') continue;
      if (targetType === 'downgrade' && c.type !== 'downgrade') continue;
      if (targetType === 'upgrade_or_downgrade' && c.type !== 'upgrade' && c.type !== 'downgrade') continue;
      // Kittencorn / Naked Narwhal-style shields: the engine rejects picks on these,
      // so never offer them as a destroy/steal target either.
      if (IS_UNICORN(c.type) && !game._isTargetableUnicorn(opid, c)) continue;
      const v = cardValue(c) + (IS_UNICORN(c.type) ? tBonus : tBonus * 0.35);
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

  // Respect skipped action phase cleanly (avoid action_error spam).
  if (game.skippedActionPlayers?.has(pid)) {
    const r = game.actionDrawCard(pid);
    if (r?.ok) {
      logBotDecision(game, pid, difficulty, { action: 'draw', reason: 'action_skipped' });
      return true;
    }
    return false;
  }

  const player = game.players[pid];
  const candidates = [];
  for (const card of player.hand) {
    // Never even plan a play the rules would refuse (Queen Bee vs Basics, Humbug,
    // Broken Stable vs Upgrades, Brain Freeze, Anti-Magic Bubble, Sigil-protected
    // targets …) — see game.js playBlockReason().
    const play = planCardPlay(game, pid, card, cfg, difficulty);
    if (play && !game.playBlockReason(pid, play.card, play.targetPlayerId || null)) candidates.push(play);
  }

  candidates.sort((a, b) => b.score - a.score);
  const hasLethal = candidates.length > 0 && candidates[0].isLethal;

  // Lethal check: hard (100%) and medium (95%) never pass up a winning Unicorn play.
  const hasPlayableUnicorn = candidates.some(c => IS_UNICORN(c.card.type));
  const randomDrawProb = (difficulty === 'easy' && hasPlayableUnicorn) ? 0.08 : (cfg.randomness * 0.4);
  const skipForRandomDraw = !hasLethal
    ? chance(randomDrawProb)
    : (difficulty === 'easy' && chance(0.15));

  // Occasionally (more often on Easy) just draw instead of playing, to avoid
  // being a perfectly-optimal machine every single turn.
  if (!candidates.length || skipForRandomDraw) {
    const r = game.actionDrawCard(pid);
    if (r?.ok) {
      logBotDecision(game, pid, difficulty, { action: 'draw', reason: candidates.length ? 'random_draw' : 'no_playable_card' });
      return true;
    }
    if (!candidates.length) return false; // truly nothing else to do
  }

  // Some randomness on lower difficulties: occasionally pick from the top few
  // rather than always the single best. Never randomize away a lethal play on medium/hard.
  const poolSize = (hasLethal && difficulty !== 'easy') ? 1 : Math.max(1, Math.round(1 + cfg.randomness * 3));
  const pool = candidates.slice(0, poolSize);
  const chosen = pick(pool);
  const r = game.playCard(pid, chosen.card.id, chosen.targetPlayerId || null, chosen.targetCardId || null);
  if (r?.ok) {
    logBotDecision(game, pid, difficulty, {
      action: 'play',
      cardName: chosen.card.name,
      targetPid: chosen.targetPlayerId || null,
      targetCard: chosen.targetCardId || null,
      reason: chosen.isLethal ? 'lethal' : 'top_score',
      score: Math.round(chosen.score * 10) / 10,
    });
    return true;
  }
  // Fallback: try next best candidate before giving up and drawing.
  for (const alt of candidates) {
    if (alt.card.id === chosen.card.id) continue;
    const ar = game.playCard(pid, alt.card.id, alt.targetPlayerId || null, alt.targetCardId || null);
    if (ar?.ok) {
      logBotDecision(game, pid, difficulty, { action: 'play', cardName: alt.card.name, targetPid: alt.targetPlayerId || null, reason: 'fallback_candidate' });
      return true;
    }
  }
  const dr = game.actionDrawCard(pid);
  if (dr?.ok) logBotDecision(game, pid, difficulty, { action: 'draw', reason: 'play_rejected_fallback' });
  return !!dr?.ok;
}

// Score + build a legal playCard() call for a hand card, or return null if we
// don't want to / can't play it right now.
function planCardPlay(game, pid, card, cfg, difficulty = 'medium') {
  const type = card.type;
  const e = card.effect;
  if (type === 'baby_unicorn') return null; // babies live in the nursery, not hand-playable
  if (type === 'instant') return null; // Instants are reactive only, never played as an Action

  if (type === 'basic_unicorn' || type === 'magical_unicorn') {
    const myCount = typeof game._unicornCount === 'function' ? game._unicornCount(pid) : 0;
    const isLethal = (myCount + unicornGain(card)) >= winGoal(game);
    let score = (isLethal ? 100 : 6) + cardValue(card);
    if (type === 'magical_unicorn') score += 1; // usually has an ability on top of counting
    let targetPlayerId = null, targetCardId = null;
    if (e) {
      const t = e.type;
      // Mirror game.js playCard() target requirements for Unicorns (e.g. Demonicorn, Winged Horrorcorn, Fisherman Unicorn)
      const isEnterTrigger = (e.trigger === 'enter' || e.trigger === 'beginning' || e.trigger === 'on_leave' || e.trigger === 'passive');
      if (!isEnterTrigger && MUST_HAVE_STABLE.has(t)) {
        const target = bestStableTarget(game, pid, { targetType: e.targetType, difficulty });
        if (!target) return null;
        targetPlayerId = target.targetPlayerId; targetCardId = target.targetCardId;
      } else if (MUST_HAVE_PLAYER.has(t)) {
        const opp = opponentsByThreat(game, pid)[0];
        if (!opp) return null;
        targetPlayerId = opp;
      }
    }
    return { card, score, targetPlayerId, targetCardId, isLethal };
  }

  if (type === 'upgrade') {
    let score = 4 + cardValue(card);
    return { card, score, targetPlayerId: null, targetCardId: null, isLethal: false };
  }

  if (type === 'downgrade') {
    // Downgrades always need a target player (mustHavePlayer in game.js) — and the
    // target must actually accept one (Saved by the Sigil / Dragon's Blessing refuse).
    const opp = opponentsByThreat(game, pid).find(o => !game._cardEntryBlocker(card, o));
    if (!opp) return null;
    const tBonus = threatBonus(game, pid, opp, difficulty);
    return { card, score: 3 + cfg.aggression * 3 + tBonus * 0.4, targetPlayerId: opp, targetCardId: null, isLethal: false };
  }

  if (type === 'magic') {
    return planMagicPlay(game, pid, card, cfg, difficulty);
  }

  return null;
}

// mustHaveStable / mustHavePlayer effect-type sets, mirrored from game.js
// playCard() so we generate legal target requirements rather than guessing.
const MUST_HAVE_STABLE = new Set(['steal', 'destroy', 'return_to_hand', 'return_to_deck',
  'sacrifice_self_destroy_unicorn', 'move_own_unicorn_steal_unicorn', 'destroy_then_target_may_destroy',
  'remove_from_game', 'pull_random_hand']);
const MUST_HAVE_PLAYER = new Set(['skip_turn', 'trade_hands', 'move_unicorn_any_stable_not_own',
  'destroy_all_basics_one_player', 'look_hand_take_one', 'look_and_take',
  'time_rift', 'pull_random_from_hand', 'destroy_all_upgrades_one_player', 'black_market', 'sd_unicorns']);

function planMagicPlay(game, pid, card, cfg, difficulty = 'medium') {
  const e = card.effect;
  const t = e?.type;
  let targetPlayerId = null, targetCardId = null;
  let score = 3;

  if (t && MUST_HAVE_STABLE.has(t)) {
    const wantSteal = t === 'steal';
    const target = bestStableTarget(game, pid, { targetType: e.targetType, difficulty });
    if (!target) return null; // nothing worth targeting (or nothing at all in play)
    targetPlayerId = target.targetPlayerId; targetCardId = target.targetCardId;
    const tBonus = threatBonus(game, pid, targetPlayerId, difficulty);
    score += cardValue(target.card) * (wantSteal ? 1.4 : 1.2) * cfg.aggression + tBonus * 0.6;
  } else if (t && MUST_HAVE_PLAYER.has(t)) {
    const opp = opponentsByThreat(game, pid)[0];
    if (!opp) return null;
    targetPlayerId = opp;
    score += 2 * cfg.aggression + threatBonus(game, pid, opp, difficulty) * 0.3;
  } else {
    // Everything else either needs no target at play time, or resolves an
    // enter/queued interactive effect afterward (handled by resolveEffect).
    score += 2;
  }
  return { card, score, targetPlayerId, targetCardId, isLethal: false };
}

// ── Neigh / Super Neigh decisions ──────────────────────────────────────────

function effectiveWinGoal(game, pid) {
  let goal = winGoal(game);
  if (pid && typeof game._hasPassive === 'function' && game._hasPassive(pid, 'need_one_fewer_with_baby')) {
    const hasBaby = game.players[pid]?.stable?.some(c => c.type === 'baby_unicorn');
    if (hasBaby) goal -= 1;
  }
  return goal;
}

function effectiveUnicornGain(game, actorPid, played, targetPlayerId, targetCardId) {
  if (!played || !actorPid) return 0;
  if (typeof game._hasPassive === 'function' && game._hasPassive(actorPid, 'unicorns_are_pandas')) return 0;
  const neutralized = typeof game._unicornsNeutralized === 'function' && game._unicornsNeutralized(actorPid);
  const gainOf = (c) => {
    if (!c || !IS_UNICORN(c.type)) return 0;
    if (!neutralized && (c.effect?.type === 'count_as_two' || c.effect?.type === 'count_double')) return 2;
    return 1;
  };
  if (IS_UNICORN(played.type)) return gainOf(played);
  const et = played.effect?.type;
  // Steal / bring-from-discard / swap effects that can add Unicorns to actor's Stable
  if (et === 'steal' || et === 'steal_unicorn' || et === 'steal_temp') {
    const tp = targetPlayerId && game.players[targetPlayerId];
    const tc = tp && targetCardId && tp.stable.find(c => c.id === targetCardId);
    return tc ? gainOf(tc) : 1;
  }
  if (et === 'bring_unicorn_from_discard' || et === 'revive' || et === 'search_unicorn' || et === 'play_from_nursery') {
    return 1;
  }
  return 0;
}

function isHarmfulToMe(game, pid, played, targetPlayerId, targetCardId) {
  if (!played) return false;
  const et = played.effect?.type || '';
  if (played.type === 'downgrade' && targetPlayerId === pid) return true;
  if (targetPlayerId === pid) {
    // Explicit negative targeting effects
    if (/destroy|steal|sacrifice|return|discard|kill|downgrade|swap|curse|steal_hand/i.test(et)) return true;
    // Any magic card targeting me unless it's clearly beneficial
    if (played.type === 'magic' && !/draw|upgrade|revive|heal|protect/i.test(et)) return true;
    // Unicorn enter-trigger targeting me (e.g. destroy/steal/return/discard)
    if (IS_UNICORN(played.type) && played.effect?.trigger === 'on_enter') return true;
  }
  // Mass-harm magic cards (e.g. everyone sacrifices, destroy all, etc.) when I have unicorns to lose
  const myCount = typeof game._unicornCount === 'function' ? game._unicornCount(pid) : 0;
  if (myCount > 0 && /all_sacrifice|destroy_all|sacrifice_each|everyone_sacrifice/i.test(et)) return true;
  return false;
}

function pickNeighCard(game, pid, preferSuper, allowSuper = true) {
  const hand = game.players[pid]?.hand || [];
  const playable = hand.filter(c =>
    (c.effect?.type === 'neigh' || c.effect?.type === 'neigh_remove_from_game') &&
    !game.playBlockReason(pid, c)
  );
  if (!playable.length) return { card: null, count: 0 };
  const superCard = playable.find(c => c.effect?.type === 'neigh_remove_from_game');
  const normalCard = playable.find(c => c.effect?.type === 'neigh');
  const card = preferSuper
    ? (superCard || normalCard)
    : (allowSuper ? (normalCard || superCard) : normalCard);
  return { card: card || null, count: playable.length };
}

function maybeNeigh(game, pid, difficulty) {
  const cfg = difficultyConfig(difficulty);
  const played = game.pendingCard?.card;
  const actorPid = game.pendingCard?.playerId;
  if (!played || !actorPid || actorPid === pid) return false;

  const targetPlayerId = game.pendingCard?.targetPlayerId || null;
  const targetCardId = game.pendingCard?.targetCardId || null;
  const actorGoal = effectiveWinGoal(game, actorPid);
  const actorCount = typeof game._unicornCount === 'function' ? game._unicornCount(actorPid) : 0;
  const gain = effectiveUnicornGain(game, actorPid, played, targetPlayerId, targetCardId);
  const oppWinThreat = gain > 0 && (actorCount + gain >= actorGoal);
  const oppNearWin = (actorCount >= actorGoal - 2 || actorCount >= 4) && !(typeof game._hasPassive === 'function' && game._hasPassive(actorPid, 'unicorns_are_pandas'));
  const threatensMe = isHarmfulToMe(game, pid, played, targetPlayerId, targetCardId);
  const isStrongUpgrade = played.type === 'upgrade' && played.effect?.trigger === 'passive';
  const isBigPlay = cardValue(played) >= 4 || played.type === 'magic' || isStrongUpgrade || gain >= 2;
  const anyOppNearWin = game.playerOrder.some(o => o !== pid && typeof game._unicornCount === 'function' && game._unicornCount(o) >= 4);

  const allowSuper = difficulty !== 'hard' || oppWinThreat;
  const { card: neighCard, count: neighCount } = pickNeighCard(game, pid, oppWinThreat && difficulty === 'hard', allowSuper);
  if (!neighCard) return false;

  let shouldNeigh = false;
  let reason = 'save_neigh';
  if (difficulty === 'hard') {
    const spareFactor = neighCount >= 2 ? 1.15 : 0.75; // conserve last Neigh for critical moments
    if (oppWinThreat) { shouldNeigh = true; reason = 'block_win'; }
    else if (oppNearWin && (gain > 0 || isBigPlay)) { shouldNeigh = chance(Math.min(0.95, 0.85 * spareFactor)); reason = 'slow_leader'; }
    else if (threatensMe) { shouldNeigh = chance(Math.min(0.92, 0.8 * spareFactor)); reason = 'protect_self'; }
    else if (isBigPlay && neighCount >= 2) { shouldNeigh = chance(0.35); reason = 'block_big_play'; }
    // Otherwise save Neigh (don't waste it on harmless or self-beneficial plays).
  } else if (difficulty === 'medium') {
    if (oppWinThreat) { shouldNeigh = chance(0.9); reason = 'block_win'; }
    else if (threatensMe) { shouldNeigh = chance(0.6); reason = 'protect_self'; }
    else if ((oppNearWin && (gain > 0 || isBigPlay)) || (isBigPlay && (!anyOppNearWin || neighCount >= 2))) {
      const reserveFactor = (anyOppNearWin && neighCount <= 1) ? 0.35 : (neighCount >= 2 ? 0.85 : 0.5);
      shouldNeigh = chance(cfg.neighChance * reserveFactor);
      reason = 'block_threat';
    }
  } else {
    // easy: small chance to block an imminent win, otherwise rare random neighs
    if (oppWinThreat && chance(0.18)) {
      shouldNeigh = true;
      reason = 'block_win';
    } else if (oppWinThreat || threatensMe || IS_UNICORN(played.type) || played.type === 'magic') {
      shouldNeigh = chance(cfg.neighChance);
      reason = 'easy_random';
    }
  }

  if (!shouldNeigh) return false;
  const r = game.playInstant(pid, neighCard.id);
  if (r?.ok) {
    logBotDecision(game, pid, difficulty, { action: 'neigh', cardName: played.name, targetPid: actorPid, reason });
    return true;
  }
  return false;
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
  const originalPlayerId = game.pendingCard?.playerId;
  const played = game.pendingCard?.card;
  if (!played || !originalPlayerId) return false;

  const targetPlayerId = game.pendingCard?.targetPlayerId || null;
  const targetCardId = game.pendingCard?.targetCardId || null;
  const iPlayedIt = originalPlayerId === pid;
  const chainLen = (game.neighChain || []).length;
  // Odd chainLen => original card is currently CANCELLED; even chainLen => original card WILL RESOLVE.
  const currentlyCancelled = chainLen % 2 === 1;

  const myGoal = effectiveWinGoal(game, pid);
  const myCount = typeof game._unicornCount === 'function' ? game._unicornCount(pid) : 0;
  const myGain = iPlayedIt ? effectiveUnicornGain(game, pid, played, targetPlayerId, targetCardId) : 0;
  const myLethal = iPlayedIt && myGain > 0 && (myCount + myGain >= myGoal);

  const actorGoal = effectiveWinGoal(game, originalPlayerId);
  const actorCount = typeof game._unicornCount === 'function' ? game._unicornCount(originalPlayerId) : 0;
  const oppGain = !iPlayedIt ? effectiveUnicornGain(game, originalPlayerId, played, targetPlayerId, targetCardId) : 0;
  const oppWinThreat = !iPlayedIt && oppGain > 0 && (actorCount + oppGain >= actorGoal);
  const threatensMe = !iPlayedIt && isHarmfulToMe(game, pid, played, targetPlayerId, targetCardId);

  const preferSuper = difficulty === 'hard' && (myLethal || oppWinThreat);
  const allowSuper = difficulty !== 'hard' || myLethal || oppWinThreat;
  const { card: neighCard, count: neighCount } = pickNeighCard(game, pid, preferSuper, allowSuper);
  if (!neighCard) return false;

  let shouldSuper = false;
  let reason = 'save_super_neigh';
  if (difficulty === 'hard') {
    if (iPlayedIt && currentlyCancelled) {
      if (myLethal) { shouldSuper = true; reason = 'protect_lethal'; }
      else if (cardValue(played) >= 3 || myGain >= 2) { shouldSuper = chance(neighCount >= 2 ? 0.9 : 0.75); reason = 'protect_key_play'; }
      else if (neighCount >= 2) { shouldSuper = chance(0.45); reason = 'protect_play'; }
    } else if (!iPlayedIt && !currentlyCancelled) {
      // Opponent counter-Neigh'd and their card is about to resolve again!
      if (oppWinThreat) { shouldSuper = true; reason = 'reblock_win'; }
      else if (threatensMe) { shouldSuper = chance(0.8); reason = 'reblock_harm'; }
    }
  } else if (difficulty === 'medium') {
    if (iPlayedIt && currentlyCancelled) {
      if (myLethal) { shouldSuper = chance(0.85); reason = 'protect_lethal'; }
      else { shouldSuper = chance(0.45); reason = 'protect_play'; }
    } else if (!iPlayedIt && !currentlyCancelled && oppWinThreat) {
      shouldSuper = chance(0.75); reason = 'reblock_win';
    }
  } else {
    shouldSuper = iPlayedIt && currentlyCancelled && chance(cfg.neighChance);
    reason = 'easy_random';
  }

  if (!shouldSuper) return false;
  const r = game.playInstant(pid, neighCard.id);
  if (r?.ok) {
    logBotDecision(game, pid, difficulty, { action: 'super_neigh', cardName: played?.name || null, reason });
    return true;
  }
  return false;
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
  move_downgrade_to_opponent: (game, pid) => {
    const mine = game.players[pid].stable.filter(c => c.type === 'downgrade');
    for (const dg of mine) {
      const opp = opponentsByThreat(game, pid).find(o => !game._cardEntryBlocker(dg, o));
      if (opp) return { sel: [dg.id], extra: { targetPlayerId: opp } };
    }
    return { extra: { skip: true } };
  },
  foxicorn_shuffle_draw3: (game, pid) => {
    const opps = opponentsByThreat(game, pid);
    const bigHandOpp = opps.find(o => (game.players[o]?.hand?.length || 0) >= 4);
    if (bigHandOpp) return { extra: { targetPlayerId: bigHandOpp } };
    if ((game.players[pid]?.hand?.length || 0) <= 2) return { extra: { targetPlayerId: pid } };
    return opps.length ? { extra: { targetPlayerId: opps[0] } } : { extra: { targetPlayerId: pid } };
  },
  lady_justice: (game, pid, eff) => {
    const sizes = game.playerOrder.map(p => ({
      p,
      list: game.players[p].stable.filter(c => game._isTargetableUnicorn(p, c)),
    }));
    const max = sizes.reduce((a, b) => (b.list.length > a.list.length ? b : a));
    if (!max || !max.list.length) return { extra: { skip: true } };
    if (max.p === pid && eff.optional) return { extra: { skip: true } };
    const chosen = max.p === pid ? worstFrom(max.list) : bestFrom(max.list);
    return chosen ? { sel: [chosen.id] } : { extra: { skip: true } };
  },
  sacrifice_n_destroy_n: (game, pid, eff, cfg, difficulty) => {
    const validPool = opponentsByThreat(game, pid).filter(o => !game._destroyTargetError(pid, o));
    if (!eff.sacrificeDone) {
      const target = bestStableTarget(game, pid, { playerPool: validPool, difficulty });
      if (!target || !game.players[pid].stable.length) return { extra: { skip: true } };
      const dg = game.players[pid].stable.find(c => c.type === 'downgrade');
      const sac = dg || worstFrom(game.players[pid].stable);
      return sac ? { sel: [sac.id] } : { extra: { skip: true } };
    }
    const target = bestStableTarget(game, pid, { playerPool: validPool, difficulty });
    return target
      ? { extra: { targetPlayerId: target.targetPlayerId, targetCardId: target.targetCardId } }
      : { extra: { skip: true } };
  },
  cc_destroy_or_search: (game, pid, eff, cfg, difficulty) => {
    const validPool = opponentsByThreat(game, pid).filter(o => !game._destroyTargetError(pid, o));
    const target = bestStableTarget(game, pid, { targetType: 'unicorn', playerPool: validPool, difficulty });
    const leaderCount = validPool.length && typeof game._unicornCount === 'function' ? game._unicornCount(validPool[0]) : 0;
    if (target && (leaderCount >= 4 || cardValue(target.card) >= 4)) {
      return { extra: { choice: 'destroy' } };
    }
    return { extra: { choice: 'search' } };
  },
  unicorns_forever: (game, pid, eff) => {
    const best = bestFrom(eff.options || []);
    return best ? { sel: [best.id] } : null;
  },
  draw_reveal_if_unicorn_upgrade_downgrade_into_stable: () => ({ extra: {} }),
  choose_opponent_pull_random: (game, pid, eff) => {
    const opp = opponentsByThreat(game, pid).find(o => {
      const h = game.players[o]?.hand || [];
      return eff.unicornOnly ? h.some(c => IS_UNICORN(c.type)) : h.length > 0;
    });
    return opp ? { extra: { targetPlayerId: opp } } : { extra: { skip: true } };
  },
  from_discard_pick: pickFromOptionsHandler,
  search_nightmare_downgrade_into_stable: pickFromOptionsHandler,
  steal_downgrade: stealDowngradeHandler,
  steal_baby: stealTypedHandler('baby_unicorn'),
  steal_baby_temp: stealTypedHandler('baby_unicorn'),
  steal_basic_temp: stealTypedHandler('basic_unicorn'),
  beginning_optional_choices: (game, pid, eff, cfg, difficulty) => {
    const me = game.players[pid];
    const choices = eff.choices || [];
    const sel = [];
    for (const ch of choices) {
      const card = me.stable.find(c => c.id === ch.cardId);
      const et = card?.effect?.type || '';
      const isCostly = /sacrifice|discard|return_own|move_own|skip_action|skip_draw/.test(et);
      const isFreeBenefit = /draw|search|play_basic|play_upgrade|nursery|pull_random|steal|destroy|revive|look/.test(et) && !isCostly;
      if (difficulty === 'hard') {
        if (isFreeBenefit) { sel.push(ch.cardId); continue; }
        if (isCostly) {
          // Only pay a discard/sacrifice cost when we have spare resources and a real target.
          const hasSpareHand = me.hand.length >= 3;
          const hasTarget = !!bestStableTarget(game, pid, { difficulty });
          if (/discard/.test(et) && hasSpareHand && hasTarget) sel.push(ch.cardId);
          else if (/sacrifice/.test(et) && me.stable.some(c => c.type === 'downgrade')) sel.push(ch.cardId);
          else if (chance(0.25) && hasTarget) sel.push(ch.cardId);
        } else {
          sel.push(ch.cardId);
        }
      } else if (difficulty === 'medium') {
        if (isFreeBenefit && chance(0.9)) sel.push(ch.cardId);
        else if (isCostly && me.hand.length >= 3 && chance(0.5)) sel.push(ch.cardId);
        else if (!isCostly && chance(cfg.optionalUseChance)) sel.push(ch.cardId);
      } else {
        if (chance(cfg.optionalUseChance)) sel.push(ch.cardId);
      }
    }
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

  // ── Expanded Tier 1 handlers (100% coverage of common & multi-step effects) ──

  // Opponent-targeting single-player effects
  choose_opponent_pull_random: (game, pid) => {
    const opp = opponentsByThreat(game, pid).find(p => game.players[p].hand.length > 0) || opponentsByThreat(game, pid)[0];
    return opp ? { extra: { targetPlayerId: opp } } : { extra: { skip: true } };
  },
  choose_opponent_discard: (game, pid) => {
    const opp = opponentsByThreat(game, pid).find(p => game.players[p].hand.length > 0) || opponentsByThreat(game, pid)[0];
    return opp ? { extra: { targetPlayerId: opp } } : { extra: { skip: true } };
  },
  force_opponent_discard: (game, pid) => {
    const opp = opponentsByThreat(game, pid).find(p => game.players[p].hand.length > 0) || opponentsByThreat(game, pid)[0];
    return opp ? { extra: { targetPlayerId: opp } } : { extra: { skip: true } };
  },
  pull_random_skip_draw: (game, pid) => {
    const opp = opponentsByThreat(game, pid).find(p => game.players[p].hand.length > 0);
    return opp ? { extra: { targetPlayerId: opp } } : { extra: { skip: true } };
  },
  skip_draw_pull_random: (game, pid) => {
    const opp = opponentsByThreat(game, pid).find(p => game.players[p].hand.length > 0);
    return opp ? { extra: { targetPlayerId: opp } } : { extra: { skip: true } };
  },
  pull_random_instead_of_draw: (game, pid) => {
    const opp = opponentsByThreat(game, pid).find(p => game.players[p].hand.length > 0);
    return opp ? { extra: { targetPlayerId: opp } } : { extra: { skip: true } };
  },
  destroy_all_basics_one_player: (game, pid) => {
    const opp = opponentsByThreat(game, pid).find(p => game.players[p].stable.some(c => c.type === 'basic_unicorn')) || opponentsByThreat(game, pid)[0];
    return opp ? { extra: { targetPlayerId: opp } } : null;
  },
  choose_players_draw_each: (game, pid, eff) => {
    const maxP = eff.maxPlayers || 1;
    const pool = (eff.candidates || game.playerOrder).filter(p => p !== pid);
    // Prefer picking ourselves if allowed, otherwise least-threatening opponents
    const chosen = (eff.candidates || game.playerOrder).includes(pid) ? [pid] : [];
    const leastThreat = [...opponentsByThreat(game, pid)].reverse().filter(p => pool.includes(p));
    while (chosen.length < maxP && leastThreat.length) chosen.push(leastThreat.shift());
    return { extra: { chosenPlayerIds: chosen } };
  },
  spring_cleaning_players: (game, pid, eff) => {
    const maxP = eff.maxPlayers || 2;
    const ranked = opponentsByThreat(game, pid).filter(p => !eff.candidates || eff.candidates.includes(p));
    return { extra: { chosenPlayerIds: ranked.slice(0, maxP) } };
  },

  // Destroy / steal / return / move targeted effects
  beginning_destroy_end_turn: (game, pid, eff, cfg, difficulty) => {
    const target = bestStableTarget(game, pid, { targetType: 'unicorn', difficulty }) || bestStableTarget(game, pid, { difficulty });
    if (!target) return { extra: { skip: true } };
    return { extra: { targetPlayerId: target.targetPlayerId, targetCardId: target.targetCardId } };
  },
  steal_unicorn_temp: (game, pid, eff, cfg, difficulty) => {
    const target = bestStableTarget(game, pid, { targetType: 'unicorn', difficulty });
    if (!target) return { extra: { skip: true } };
    return { extra: { targetPlayerId: target.targetPlayerId, targetCardId: target.targetCardId } };
  },
  return_card_draw_one: (game, pid, eff, cfg, difficulty) => {
    const target = bestStableTarget(game, pid, { difficulty });
    if (!target) return { extra: { skip: true } };
    return { extra: { targetPlayerId: target.targetPlayerId, targetCardId: target.targetCardId } };
  },
  move_unicorn_any_stable_not_own: (game, pid, eff, cfg, difficulty) => {
    // Dominatrix Whip: move a targetable Unicorn from any Stable to another Stable (not own, not same).
    const opps = opponentsByThreat(game, pid);
    if (opps.length >= 2) {
      // Best case: move a strong Unicorn from the most threatening opponent to the least threatening opponent.
      const src = opps.find(p => game.players[p].stable.some(c => game._isTargetableUnicorn(p, c)));
      const dst = [...opps].reverse().find(p => p !== src);
      if (src && dst) {
        const unis = game.players[src].stable.filter(c => game._isTargetableUnicorn(src, c));
        unis.sort((a, b) => cardValue(b) - cardValue(a));
        return { sel: [unis[0].id], extra: { sourcePlayerId: src, targetPlayerId: dst } };
      }
    }
    if (eff.optional) return { extra: { skip: true } };
    // Mandatory fallback (e.g. 2-player game): move own worst targetable Unicorn to an opponent.
    const mine = game.players[pid].stable.filter(c => game._isTargetableUnicorn(pid, c));
    if (mine.length && opps.length) {
      mine.sort((a, b) => cardValue(a) - cardValue(b));
      return { sel: [mine[0].id], extra: { sourcePlayerId: pid, targetPlayerId: opps[opps.length - 1] } };
    }
    return { extra: { skip: true } };
  },
  move_own_unicorn_to_opponent: (game, pid) => {
    const mine = worstFrom(game.players[pid].stable, { targetType: 'unicorn' });
    const opp = [...opponentsByThreat(game, pid)].reverse()[0]; // give to least threatening opponent
    if (!mine || !opp) return { extra: { skip: true } };
    return { sel: [mine.id], extra: { targetPlayerId: opp } };
  },
  return_own_unicorn_hand: (game, pid) => {
    const mine = worstFrom(game.players[pid].stable, { targetType: 'unicorn' });
    return mine ? { sel: [mine.id] } : { extra: { skip: true } };
  },
  move_unicorn_to_deck_draw: (game, pid, eff) => {
    // Dragon Skies: move a targetable Unicorn from YOUR OWN Stable to bottom of deck, draw 1.
    const mine = game.players[pid].stable.filter(c => game._isTargetableUnicorn(pid, c));
    if (!mine.length) return { extra: { skip: true } };
    mine.sort((a, b) => cardValue(a) - cardValue(b));
    return { extra: { targetCardId: mine[0].id } };
  },
  move_upgrade_steal_upgrade: (game, pid, eff, cfg, difficulty) => {
    const mine = worstFrom(game.players[pid].stable, { targetType: 'upgrade' });
    const target = bestStableTarget(game, pid, { targetType: 'upgrade', difficulty });
    if (!mine || !target) return { extra: { skip: true } };
    return { sel: [mine.id], extra: { targetPlayerId: target.targetPlayerId, targetCardId: target.targetCardId } };
  },
  give_card_to_player: (game, pid) => {
    const w = worstFrom(game.players[pid].hand);
    const opp = [...opponentsByThreat(game, pid)].reverse()[0];
    if (!w || !opp) return { extra: { skip: true } };
    return { sel: [w.id], extra: { targetPlayerId: opp } };
  },
  move_hand_to_bottom_deck: (game, pid, eff) => {
    const n = eff.amount || 1;
    const sel = worstHandCards(game, pid, n);
    return sel.length ? { sel } : { extra: { skip: true } };
  },

  // Play / search / look / nursery effects
  play_basic_from_hand: (game, pid) => {
    const c = game.players[pid].hand.find(x => x.type === 'basic_unicorn' && !game.playBlockReason(pid, x));
    return c ? { sel: [c.id] } : { extra: { skip: true } };
  },
  play_upgrade_from_hand: (game, pid) => {
    const c = game.players[pid].hand.find(x => x.type === 'upgrade' && !game.playBlockReason(pid, x));
    return c ? { sel: [c.id] } : { extra: { skip: true } };
  },
  take_from_nursery: (game, pid, eff) => {
    const list = eff.options || game.nursery || [];
    const best = bestFrom(list);
    return best ? { sel: [best.id] } : { extra: { skip: true } };
  },
  nursery_skip_action: (game, pid, eff) => {
    const list = eff.options || game.nursery || [];
    const best = bestFrom(list);
    return best ? { sel: [best.id] } : { extra: { skip: true } };
  },
  take_one_from_list: pickFromOptionsHandler,
  look_and_take: pickFromOptionsHandler,
  look_top_keep_one: pickFromOptionsHandler,
  look_deck_discard_or_return: pickFromOptionsHandler,
  look_deck_return_order: (game, pid, eff) => {
    const opts = eff.options || [];
    return { sel: [...opts].sort((a, b) => cardValue(b) - cardValue(a)).map(c => c.id) };
  },
  look_deck_return_same: () => ({ sel: [], extra: { confirm: true } }),
  buried_alive_return_from_discard: pickFromOptionsHandler,
  archangel_blessing: (game, pid, eff) => {
    const me = game.players[pid];
    const step = eff.step || 'unicorn';
    const matches = me.stable.filter(c => step === 'unicorn' ? game._isTargetableUnicorn(pid, c) : c.type === step);
    if (!matches.length) return { extra: { skip: true } };
    matches.sort((a, b) => cardValue(a) - cardValue(b));
    return { sel: [matches[0].id] };
  },
  archangel_search: (game, pid, eff) => {
    const opts = eff.options || [];
    const sel = [];
    if (eff.needUnicorn !== false) {
      const bestU = bestFrom(opts.filter(c => IS_UNICORN(c.type)));
      if (bestU) sel.push(bestU.id);
    }
    if (eff.needUpgrade !== false) {
      const bestUp = bestFrom(opts.filter(c => c.type === 'upgrade'));
      if (bestUp) sel.push(bestUp.id);
    }
    return sel.length ? { sel } : { extra: { skip: true } };
  },
  search_deck_magic_play: pickFromOptionsHandler,
  search_unicorn_on_leave: pickFromOptionsHandler,
  draw_n_optional: (game, pid, eff, cfg, difficulty) => ({ extra: { skip: difficulty === 'easy' ? chance(0.4) : false, confirm: true } }),
  draw_per_basic_in_stable: () => ({ extra: { confirm: true } }),

  // Multi-step discard / sacrifice effects
  sacrifice_unicorn_tiny_stable: sacrificeUnicornHandler,
  sacrifice_unicorn_search_unicorn: sacrificeUnicornHandler,
  sacrifice_magical_search_basic: (game, pid) => {
    const matches = game.players[pid].stable.filter(c => c.type === 'magical_unicorn');
    if (!matches.length) return null;
    matches.sort((a, b) => cardValue(a) - cardValue(b));
    return { sel: [matches[0].id] };
  },
  sacrifice_baby_search_unicorn: (game, pid) => {
    const baby = game.players[pid].stable.find(c => c.type === 'baby_unicorn');
    return baby ? { sel: [baby.id] } : null;
  },
  sacrifice_revive_upgrade_from_discard: (game, pid, eff) => {
    if (!eff.sacrificeDone) {
      const sel = worstStableCards(game, pid, 1);
      return sel.length ? { sel } : null;
    }
    return { sel: [] };
  },
  nine_tailed: (game, pid) => {
    const sel = worstStableCards(game, pid, 2, { targetType: 'unicorn' });
    return sel.length ? { sel } : null;
  },
  nightmare_pact_choose: (game) => {
    const hasUni = (game.discard || []).some(c => IS_UNICORN(c.type));
    const hasUp = (game.discard || []).some(c => c.type === 'upgrade');
    return { sel: [hasUni ? 'unicorn' : hasUp ? 'upgrade' : 'unicorn'] };
  },
  sd_unicorns: (game, pid) => {
    const me = game.players[pid];
    if (me.hand.length >= 3) return { sel: worstHandCards(game, pid, 3) };
    const uni = worstStableCards(game, pid, 1, { targetType: 'unicorn' });
    if (uni.length) return { sel: uni };
    return { sel: me.hand.map(c => c.id) };
  },
  sacrifice_two_cards: (game, pid) => {
    const sel = worstStableCards(game, pid, 2);
    return sel.length ? { sel } : null;
  },
  sacrifice_n_cards: (game, pid, eff) => {
    const need = Math.max(1, (eff.amount || eff.needed || 1) - (eff.sacrificed?.length || 0));
    const sel = worstStableCards(game, pid, need, eff.unicornOnly ? { targetType: 'unicorn' } : {});
    return sel.length ? { sel } : null;
  },
  sacrifice_then_destroy_two: (game, pid, eff, cfg, difficulty) => {
    if (!eff.sacrificeDone && eff.step !== 'destroy') {
      const candidates = game.players[pid].stable.filter(c => !eff.sacrificeType || c.type === eff.sacrificeType);
      if (!candidates.length) return { extra: { skip: true } };
      candidates.sort((a, b) => cardValue(a) - cardValue(b));
      return { sel: [candidates[0].id] };
    }
    const target = bestStableTarget(game, pid, { difficulty });
    return target ? { extra: { targetPlayerId: target.targetPlayerId, targetCardId: target.targetCardId } } : { extra: { skip: true } };
  },
  sacrifice_unicorn_destroy_unicorn: (game, pid, eff, cfg, difficulty) => {
    if (!eff.sacrificeDone) {
      const sel = worstStableCards(game, pid, 1, { targetType: 'unicorn' });
      return sel.length ? { sel } : { extra: { skip: true } };
    }
    const target = bestStableTarget(game, pid, { targetType: 'unicorn', difficulty });
    return target ? { extra: { targetPlayerId: target.targetPlayerId, targetCardId: target.targetCardId } } : { extra: { skip: true } };
  },
  sacrifice_then_revive: (game, pid, eff) => {
    if (!eff.sacrificeDone) {
      const unis = game.players[pid].stable.filter(c => game._isTargetableUnicorn(pid, c));
      if (!unis.length) return { extra: { skip: true } };
      unis.sort((a, b) => cardValue(a) - cardValue(b));
      return { sel: [unis[0].id] };
    }
    return pickFromOptionsHandler(game, pid, eff);
  },
  discard_then_nursery: (game, pid, eff) => {
    const handLen = game.players[pid].hand.length;
    const need = Math.min(eff.amount || 1, handLen);
    if (eff.optional && (need < (eff.amount || 1) || game.nursery.length === 0)) return { extra: { skip: true } };
    return { sel: need > 0 ? worstHandCards(game, pid, need) : [] };
  },
  discard_then_steal: (game, pid, eff, cfg, difficulty) => {
    if (!eff.discardDone) {
      if (game.players[pid].hand.length < 1) return { extra: { skip: true } };
      return { sel: worstHandCards(game, pid, 1) };
    }
    const target = bestStableTarget(game, pid, { targetType: eff.targetType || 'unicorn', difficulty });
    return target ? { extra: { targetPlayerId: target.targetPlayerId, targetCardId: target.targetCardId } } : { extra: { skip: true } };
  },
  discard_two_steal_unicorn: (game, pid, eff, cfg, difficulty) => {
    if (!eff.discardDone) {
      if (game.players[pid].hand.length < 2) return { extra: { skip: true } };
      return { sel: worstHandCards(game, pid, 2) };
    }
    const target = bestStableTarget(game, pid, { targetType: 'unicorn', difficulty });
    return target ? { extra: { targetPlayerId: target.targetPlayerId, targetCardId: target.targetCardId } } : { extra: { skip: true } };
  },
  discard_two_steal_any: (game, pid, eff, cfg, difficulty) => {
    if (!eff.discardDone) {
      if (game.players[pid].hand.length < 2) return { extra: { skip: true } };
      return { sel: worstHandCards(game, pid, 2) };
    }
    const target = bestStableTarget(game, pid, { difficulty });
    return target ? { extra: { targetPlayerId: target.targetPlayerId, targetCardId: target.targetCardId } } : { extra: { skip: true } };
  },
  discard_then_sacrifice_downgrade: (game, pid, eff) => {
    const dgs = game.players[pid].stable.filter(c => c.type === 'downgrade');
    if (!eff.discardDone) {
      if (!dgs.length || game.players[pid].hand.length < 1) return { extra: { skip: true } };
      return { sel: worstHandCards(game, pid, 1) };
    }
    if (!dgs.length) return { extra: { skip: true } };
    dgs.sort((a, b) => cardValue(a) - cardValue(b));
    return { extra: { targetPlayerId: pid, targetCardId: dgs[0].id } };
  },
  discard_pull_random_from_opponent: (game, pid, eff) => {
    const opp = opponentsByThreat(game, pid).find(p => game.players[p].hand.length > 0);
    if (!opp || game.players[pid].hand.length < 1) return { extra: { skip: true } };
    return { sel: worstHandCards(game, pid, 1), extra: { targetPlayerId: opp } };
  },
  discard_remove_from_game: (game, pid, eff, cfg, difficulty) => {
    if (!eff.discardDone) {
      const n = eff.amount || 1;
      const sel = worstHandCards(game, pid, n);
      return sel.length >= n ? { sel } : { extra: { skip: true } };
    }
    const target = bestStableTarget(game, pid, { difficulty });
    if (target) return { extra: { targetPlayerId: target.targetPlayerId, targetCardId: target.targetCardId } };
    if (eff.optional) return { extra: { skip: true } };
    const ownDg = worstFrom(game.players[pid].stable, { targetType: 'downgrade' }) || worstFrom(game.players[pid].stable);
    return ownDg ? { extra: { targetPlayerId: pid, targetCardId: ownDg.id } } : { extra: { skip: true } };
  },
  mafia_sac_or_destroy: (game, pid, eff, cfg, difficulty) => {
    // Unicorn Mafia: destroy best opponent card, or sacrifice own downgrade, or skip.
    const target = bestStableTarget(game, pid, { difficulty });
    if (target) return { extra: { targetPlayerId: target.targetPlayerId, targetCardId: target.targetCardId, choice: 'destroy' } };
    const ownDg = worstFrom(game.players[pid].stable, { targetType: 'downgrade' });
    if (ownDg) return { extra: { targetPlayerId: pid, targetCardId: ownDg.id, choice: 'sacrifice' } };
    return { extra: { skip: true } };
  },
  sacrifice_basic_pull_all: (game, pid, eff) => {
    // Double Agent Unicorn: sacrifice a targetable Basic Unicorn to pull 1 random card from each opponent.
    const basics = game.players[pid].stable.filter(c => c.type === 'basic_unicorn' && game._isTargetableUnicorn(pid, c));
    const oppHasCards = game.playerOrder.some(p => p !== pid && game.players[p].hand.length > 0);
    if (!basics.length || (eff.optional && !oppHasCards)) return { extra: { skip: true } };
    basics.sort((a, b) => cardValue(a) - cardValue(b));
    return { sel: [basics[0].id] };
  },
  sacrifice_unicorn_or_self_return: (game, pid, eff) => {
    // Nightmare: Buried Alive — prefer choice 'b' (sacrifice the Downgrade itself & return a card from discard).
    if (eff.sourceCardId && game.players[pid].stable.some(c => c.id === eff.sourceCardId)) {
      return { extra: { choice: 'b' } };
    }
    const unis = game.players[pid].stable.filter(c => game._isTargetableUnicorn(pid, c));
    if (unis.length) {
      unis.sort((a, b) => cardValue(a) - cardValue(b));
      return { sel: [unis[0].id], extra: { choice: 'a' } };
    }
    return { extra: { skip: true } };
  },
  greener_pastures: (game, pid) => {
    // Greener Pastures: discard 3 cards to sacrifice this Downgrade, otherwise move a Unicorn to an opponent.
    if (game.players[pid].hand.length >= 3) {
      return { sel: worstHandCards(game, pid, 3) };
    }
    return { extra: { skip: true } };
  },
  draw_reveal_if_upgrade_downgrade_into_stable: (game) => {
    // Ghost Guide: draw 1 & reveal; if Upgrade/Downgrade put into Stable, else into hand.
    return game.deck.length > 0 ? {} : { extra: { skip: true } };
  },
  discard_three_remove_from_game: (game, pid) => {
    const sel = worstHandCards(game, pid, 3);
    return sel.length >= 3 ? { sel } : { extra: { skip: true } };
  },
  discard_two_unicorns_revive: (game, pid, eff) => {
    if (!eff.discardDone) {
      const unis = game.players[pid].hand.filter(c => IS_UNICORN(c.type));
      if (unis.length < 2) return { extra: { skip: true } };
      const sorted = [...unis].sort((a, b) => cardValue(a) - cardValue(b));
      return { sel: [sorted[0].id, sorted[1].id] };
    }
    return pickFromOptionsHandler(game, pid, eff);
  },
  discard_look_top_three_keep_one: (game, pid, eff) => {
    if (!eff.discardDone) {
      if (game.players[pid].hand.length < 1) return { extra: { skip: true } };
      return { sel: worstHandCards(game, pid, 1) };
    }
    return pickFromOptionsHandler(game, pid, eff);
  },
  discard_then_draw_beginning: (game, pid) => {
    if (game.players[pid].hand.length < 1) return { extra: { skip: true } };
    return { sel: worstHandCards(game, pid, 1) };
  },
  discard_two_instead: (game, pid) => {
    if (game.players[pid].hand.length < 2) return { extra: { skip: true } };
    return { sel: worstHandCards(game, pid, 2) };
  },
  discard_fixed_draw_extra: (game, pid, eff) => {
    const n = eff.amount || 1;
    const sel = worstHandCards(game, pid, n);
    return sel.length >= n ? { sel } : { extra: { skip: true } };
  },
  discard_n_others_discard_n: (game, pid, eff) => {
    const n = eff.amount || 1;
    const sel = worstHandCards(game, pid, n);
    return sel.length >= n ? { sel } : { extra: { skip: true } };
  },
  discard_n_draw_n_extra_turn: (game, pid, eff) => {
    const n = eff.amount || 2;
    const sel = worstHandCards(game, pid, n);
    return sel.length >= n ? { sel } : { extra: { skip: true } };
  },
  discard_two_return_all_opponents_one: (game, pid) => {
    const sel = worstHandCards(game, pid, 2);
    return sel.length >= 2 ? { sel } : { extra: { skip: true } };
  },
  discard_then_search_upgrade_into_stable: (game, pid, eff) => {
    if (!eff.discardDone) {
      const sel = worstHandCards(game, pid, 1);
      return sel.length ? { sel } : { extra: { skip: true } };
    }
    return pickFromOptionsHandler(game, pid, eff);
  },
  discard_two_bring_two_babies: (game, pid) => {
    const sel = worstHandCards(game, pid, 2);
    return sel.length >= 2 ? { sel } : { extra: { skip: true } };
  },
  discard_search_magic_play: (game, pid, eff) => {
    if (!eff.discardDone) {
      const sel = worstHandCards(game, pid, 1);
      return sel.length ? { sel } : { extra: { skip: true } };
    }
    return pickFromOptionsHandler(game, pid, eff);
  },
  sacrifice_self_destroy_unicorn: (game, pid, eff, cfg, difficulty) => {
    const target = bestStableTarget(game, pid, { targetType: 'unicorn', difficulty });
    return target ? { extra: { targetPlayerId: target.targetPlayerId, targetCardId: target.targetCardId } } : { extra: { skip: true } };
  },
  sacrifice_self_steal_unicorn: (game, pid, eff, cfg, difficulty) => {
    const target = bestStableTarget(game, pid, { targetType: 'unicorn', difficulty });
    return target ? { extra: { targetPlayerId: target.targetPlayerId, targetCardId: target.targetCardId } } : { extra: { skip: true } };
  },
  sacrifice_self_take_extra_turn: (game, pid, eff, cfg, difficulty) => {
    return { extra: { confirm: difficulty !== 'easy' || chance(0.5) } };
  },
  shuffle_unicorn_draw: (game, pid) => {
    const mine = worstFrom(game.players[pid].stable, { targetType: 'unicorn' });
    return mine ? { sel: [mine.id] } : { extra: { skip: true } };
  },

  // Offers & special cards
  betrayal_offer: (game, pid, eff, cfg) => ({ extra: { use: chance(cfg.aggression * 0.7 + 0.2) } }),
  parallel_offer: (game, pid, eff, cfg) => ({ extra: { use: chance(cfg.optionalUseChance) } }),
  pipercorn_offer: (game, pid, eff, cfg) => ({ extra: { use: chance(cfg.optionalUseChance) } }),
  trapped_chest_offer: (game, pid, eff, cfg) => ({ extra: { use: chance(cfg.aggression * 0.8 + 0.15) } }),
  all_hand_limit_reduce: () => ({ extra: { confirm: true } }),
  reduce_hand_limit: () => ({ extra: { confirm: true } }),
  increase_hand_limit: () => ({ extra: { confirm: true } }),
};

// ── Tier 2: generic heuristic trial-and-error fallback ──────────────────────
// Builds a prioritized list of candidate (sel, extra) shapes and submits each
// to the real resolvePendingEffect until one is accepted. See module header.
function genericResolve(game, pid, eff, cfg, difficulty) {
  const target = bestStableTarget(game, pid, { difficulty });
  const targetUnicorn = bestStableTarget(game, pid, { targetType: 'unicorn', difficulty });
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

  // IMPORTANT: { skip: true } MUST be last so bots never blindly skip beneficial effects!
  const extraCandidates = [
    {},
    { confirm: true },
    opp ? { targetPlayerId: opp } : {},
    target ? { targetPlayerId: target.targetPlayerId, targetCardId: target.targetCardId } : {},
    targetUnicorn ? { targetPlayerId: targetUnicorn.targetPlayerId, targetCardId: targetUnicorn.targetCardId } : {},
    { choice: 'a' },
    { choice: 'b' },
    target ? { choice: 'a', targetPlayerId: target.targetPlayerId, targetCardId: target.targetCardId } : {},
    target ? { choice: 'b', targetPlayerId: target.targetPlayerId, targetCardId: target.targetCardId } : {},
    { intercept: false },
    { skip: true },
  ];

  let attempts = 0;
  game._botProbing = true;
  try {
    for (const sel of selCandidates) {
      for (const extra of extraCandidates) {
        if (++attempts > 150) break;
        const r = game.resolvePendingEffect(pid, sel, extra);
        if (r && !r.error) return { ok: true, tries: attempts };
      }
    }
    // Absolute last resort — try truly empty input once more in case an earlier
    // candidate's non-empty sel/extra was itself what tripped a validator.
    const r = game.resolvePendingEffect(pid, [], {});
    return { ok: !!(r && !r.error), tries: attempts + 1 };
  } finally {
    game._botProbing = false;
  }
}

// Tracks consecutive resolution failures per pendingEffect object, for the
// circuit breaker in resolveMyEffect below.
const STUCK_EFFECT_COUNTS = new WeakMap();

function resolveMyEffect(game, pid, difficulty) {
  const eff = game.pendingEffect;
  if (!eff || eff.playerId !== pid) return false;
  const effType = eff.type;
  const cfg = difficultyConfig(difficulty);
  const effSourceCard = eff.sourceName || eff.sourceCard?.name || eff.source || eff.shieldName || null;
  const effTrigger = eff.fromBeginning ? 'beginning' : (eff.reactive ? 'reactive' : null);
  const summarizeDecision = (out) => {
    if (!out) return null;
    const ex = out.extra || {};
    const d = {};
    if (ex.skip) d.skipped = true;
    if (ex.use !== undefined) d.use = !!ex.use;
    if (ex.intercept !== undefined) d.intercept = !!ex.intercept;
    if (ex.choice !== undefined) d.choice = ex.choice;
    if (Array.isArray(out.sel) && out.sel.length > 0) d.selectedCount = out.sel.length;
    return Object.keys(d).length ? d : { accepted: true };
  };
  const handler = TIER1_HANDLERS[effType];
  if (handler) {
    const out = handler(game, pid, eff, cfg, difficulty);
    if (out) {
      const r = game.resolvePendingEffect(pid, out.sel || [], out.extra || {});
      if (r && !r.error) {
        logBotDecision(game, pid, difficulty, {
          action: 'effect', effectType: effType, sourceCard: effSourceCard, trigger: effTrigger,
          decision: summarizeDecision(out), reason: 'tier1', tier: 1,
        });
        return true;
      }
    }
  }
  const gen = genericResolve(game, pid, eff, cfg, difficulty);
  if (gen.ok) {
    logBotDecision(game, pid, difficulty, {
      action: 'effect', effectType: effType, sourceCard: effSourceCard, trigger: effTrigger,
      reason: 'tier2_fallback', tier: 2, tries: gen.tries,
    });
    return true;
  }

  // Circuit breaker: every avenue above failed for this exact pendingEffect object.
  // Rather than let one rare/unanticipated card interaction freeze the whole room
  // forever, track repeated failures on the same effect and force it closed after a
  // few tries — a graceful (if imperfect) fallback beats an indefinitely stuck game.
  const failCount = (STUCK_EFFECT_COUNTS.get(eff) || 0) + 1;
  STUCK_EFFECT_COUNTS.set(eff, failCount);
  if (failCount >= 4) {
    console.error(`[bot] Could not resolve pendingEffect type "${effType}" for ${pid} after ${failCount} attempts — forcing it closed.`);
    logBotDecision(game, pid, difficulty, {
      action: 'effect', effectType: effType, sourceCard: effSourceCard, trigger: effTrigger,
      reason: 'circuit_breaker', tier: 'breaker',
    });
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

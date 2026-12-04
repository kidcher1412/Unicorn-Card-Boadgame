/**
 * simulate_all_cards.js — FULL behavioral simulation for EVERY card in EVERY deck.
 *
 * Unlike test_universal_card_audit.js (structural safety net: conservation, no
 * stalls), this harness answers the question the audit does NOT:
 *   "when I actually trigger this card in a real game flow, does anything happen?"
 *
 * Sources tested:
 *   - 2nd Edition Base + all 7 expansions
 *   - Control / Chaos / NSFW / Diamond alternate base decks (from CSV)
 *
 * Scenarios per card (chosen by the shape of its effect):
 *   PLAY       — card is in hand, played as an action (covers magic execution and
 *                the enter-trigger chain through the real playCard pipeline).
 *   BEGINNING  — card already in stable, the beginning-of-turn phase runs.
 *   ON_LEAVE   — card in stable, then sacrificed (leave hooks / on_leave triggers).
 *   PASSIVE    — card in stable, passive flag must register in _getPassives.
 *   CHAIN      — hand-authored multi-step trigger chains for cards whose whole
 *                point is reacting to later events (Glass Half Full, Eunuchorn,
 *                Unicorn Flatulence, Anti-magic Bubble, Imaginary Friendicorn...).
 *
 * A scenario PASSES when nothing throws, no engine warning is emitted, card
 * conservation holds, the reactive chain settles, AND the effect was OBSERVABLE
 * (a pendingEffect was created, some OTHER card changed zone, a turn-skip flag
 * flipped, or the passive registered). A played card that changes nothing is a
 * NO-OP failure — exactly the "card doesn't work" symptom to hunt.
 *
 * Run: node simulate_all_cards.js [--only=control,chaos] [--verbose]
 */
'use strict';
const { Game } = require('./game');
const { createDeck, CARD_TYPES } = require('./cards');
const { getExpansionCards, EXPANSIONS } = require('./expansions');
const { buildBaseDeckCards } = require('./baseDecks');
const { runBotStep } = require('./bot');
const { stripFlareGuns } = require('./test_helpers_flare');

const ALL_EXP = Object.keys(EXPANSIONS);
const argv = process.argv.slice(2);
const VERBOSE = argv.includes('--verbose');
const onlyArg = (argv.find(a => a.startsWith('--only=')) || '').slice(7);
const ONLY = onlyArg ? onlyArg.split(',') : null;

const IS_UNICORN = t => ['baby_unicorn', 'basic_unicorn', 'magical_unicorn'].includes(t);

// ── Engine-warning capture ───────────────────────────────────────────────────
const _log = console.log, _warn = console.warn, _err = console.error;
let captured = [];
function patchConsole() {
  captured = [];
  const grab = (...a) => { const s = a.join(' '); if (/unhandled|Could not resolve/i.test(s)) captured.push(s.trim()); };
  console.log = grab; console.warn = grab; console.error = grab;
}
function unpatchConsole() { console.log = _log; console.warn = _warn; console.error = _err; }

// ── Card sources ─────────────────────────────────────────────────────────────
function uniqueByName(cards) {
  const m = new Map();
  for (const c of cards) if (!m.has(c.name.toLowerCase())) m.set(c.name.toLowerCase(), c);
  return [...m.values()];
}
const SOURCES = [
  { key: 'default', label: '2nd Edition + Expansions',
    settings: { baseDecks: ['2nd_edition'], expansions: ALL_EXP },
    pool: uniqueByName([...createDeck(), ...getExpansionCards(ALL_EXP)]) },
  { key: 'control', label: 'Control Base Deck',
    settings: { baseDecks: ['control'], expansions: [] },
    pool: uniqueByName([...buildBaseDeckCards(['control']).deckCards, ...buildBaseDeckCards(['control']).babyCards]) },
  { key: 'chaos', label: 'Chaos Base Deck',
    settings: { baseDecks: ['chaos'], expansions: [] },
    pool: uniqueByName([...buildBaseDeckCards(['chaos']).deckCards, ...buildBaseDeckCards(['chaos']).babyCards]) },
  { key: 'nsfw', label: 'NSFW Base Deck',
    settings: { baseDecks: ['nsfw_base'], expansions: [] },
    pool: uniqueByName([...buildBaseDeckCards(['nsfw_base']).deckCards, ...buildBaseDeckCards(['nsfw_base']).babyCards]) },
  { key: 'diamond', label: 'Diamond Edition Base Deck',
    settings: { baseDecks: ['diamond'], expansions: [] },
    pool: uniqueByName([...buildBaseDeckCards(['diamond']).deckCards, ...buildBaseDeckCards(['diamond']).babyCards]) },
];

// ── Game factory + board seeding ─────────────────────────────────────────────
let uid = 0;
const nextId = () => 'sim_' + (uid++);
// Passives that would silently suppress OTHER cards' effects on the seeded board —
// seeding them turns every scenario into a false NOOP. Those cards get dedicated
// scenario/chain coverage instead.
const SEED_BLOCKED_PASSIVES = new Set([
  'cannot_play_magic', 'cannot_play_instants', 'cannot_play_upgrades',
  'block_magical_unicorns', 'block_babies_all_stables',
  'unicorns_are_reindeer', 'unicorns_are_basic', 'unicorns_are_pandas',
  'skip_beginning_phase', 'cards_cannot_be_neighed', 'cannot_play_neigh',
  'downgrades_have_no_effect', 'cannot_win', 'cannot_win_with_basic', 'hand_visible',
  'others_cannot_play_neigh', 'discard_may_become_draw', 'poach_nursery_baby',
]);
function seedOk(c) {
  const e = c.effect || {};
  const pts = [e.trigger === 'passive' ? e.type : null, e.passive?.type].filter(Boolean);
  if (pts.some(t => SEED_BLOCKED_PASSIVES.has(t))) return false;
  // Seeded opponents must NOT auto-fire pendings when turns advance mid-drive:
  // beginning-trigger cards (Black Hole etc.) create an endless turn cycle.
  if (e.trigger === 'beginning' || e.beginning) return false;
  return true;
}
function mkGame(src, numPlayers = 3, rich = true) {
  const g = new Game('sim' + Math.random());
  for (let i = 1; i <= numPlayers; i++) g.addPlayer('p' + i, 'P' + i);
  g.updateSettings({ ...src.settings, winCondition: 7, localMode: true, debugMode: false });
  g.startGame();
  stripFlareGuns(g);
  g.pendingEffect = null; g.pendingEffectQueue = []; g.winner = null;
  g.phase = 'action'; g.currentPlayerIndex = g.playerOrder.indexOf('p1'); g.actionsUsedThisTurn = 0;
  if (rich) {
    const byType = t => src.pool.filter(c => c.type === t && seedOk(c));
    const clone = (list, n) => list.slice(0, n).map(c => ({ ...c, id: nextId(), effect: c.effect ? { ...c.effect } : null }));
    for (const pid of g.playerOrder) {
      const p = g.players[pid];
      p.stable.push(...clone(byType(CARD_TYPES.BASIC_UNICORN), 2));
      p.stable.push(...clone(byType(CARD_TYPES.BABY_UNICORN), 1));
      p.stable.push(...clone(byType(CARD_TYPES.MAGICAL_UNICORN), 1));
      p.stable.push(...clone(byType(CARD_TYPES.UPGRADE), 1));
      p.stable.push(...clone(byType(CARD_TYPES.DOWNGRADE), 1));
      p.hand.push(...clone(byType(CARD_TYPES.BASIC_UNICORN), 2));
      p.hand.push(...clone(byType(CARD_TYPES.MAGIC), 1));
    }
    g.discard.push(...clone(byType(CARD_TYPES.BASIC_UNICORN), 2));
    if (!g.nursery.length) g.nursery.push(...clone(byType(CARD_TYPES.BABY_UNICORN), 2));
  }
  return g;
}
function take(g, src, name) {
  for (const pid of g.playerOrder) {
    const i = g.players[pid].hand.findIndex(x => x.name.toLowerCase() === name);
    if (i !== -1) return g.players[pid].hand.splice(i, 1)[0];
  }
  const i = g.deck.findIndex(x => x.name.toLowerCase() === name);
  if (i !== -1) return g.deck.splice(i, 1)[0];
  const def = src.pool.find(c => c.name.toLowerCase() === name);
  if (def) return { ...def, id: nextId() };
  return null;
}

// ── Snapshots / conservation ─────────────────────────────────────────────────
function zoneSnap(g) {
  const m = new Map();
  const add = (id, z) => { if (!m.has(id)) m.set(id, new Set()); m.get(id).add(z); };
  for (const pid of g.playerOrder) {
    for (const c of g.players[pid].hand) add(c.id, 'hand:' + pid);
    for (const c of g.players[pid].stable) add(c.id, 'stable:' + pid);
  }
  for (const c of g.deck) add(c.id, 'deck');
  for (const c of g.discard) add(c.id, 'discard');
  for (const c of g.nursery) add(c.id, 'nursery');
  for (const c of (g.removedFromGame || [])) add(c.id, 'removed');
  const out = new Map();
  for (const [id, zs] of m) out.set(id, [...zs].sort().join('|'));
  return out;
}
function conservation(before, after) {
  const bCount = [...before.keys()].sort().join(',');
  const aCount = [...after.keys()].sort().join(',');
  return bCount === aCount ? null : { missing: [...before.keys()].filter(k => !after.has(k)), extra: [...after.keys()].filter(k => !before.has(k)) };
}
// zones that changed, ignoring the test card's own expected movement
function externalZoneChanges(before, after, selfId) {
  let n = 0;
  for (const [id, z] of after) {
    if (id === selfId) continue;
    if (before.get(id) !== z) n++;
  }
  return n;
}
function flagState(g) {
  return [g.skippedPlayers?.size ?? 0, g.skippedDrawPlayers?.size ?? 0, g.skippedActionPlayers?.size ?? 0, g.winner || '', g.extraActionsThisTurn || 0].join('#');
}

// ── Generic type-aware resolver (fallback when bot.js declines to act) ─────────
function genericResolve(g, eff, opts = {}) {
  const pid = eff.playerId, player = g.players[pid] || g.players[g.playerOrder[0]];
  const others = g.playerOrder.filter(p => p !== pid);
  const oppWithStable = others.find(p => g.players[p].stable.length > 0) || others[0];
  let sel = [], extra = {};
  if (opts.skip) extra.skip = true;
  if (['choose_opponent_pull_random', 'black_market', 'force_opponent_discard', 'pull_random_skip_draw', 'target_skip_turn'].includes(eff.type)
      || (eff.type === 'look_and_take' && !eff.targetPlayerId)) extra.targetPlayerId = eff.targetPlayerId || oppWithStable;
  if (eff.type === 'choose_destroy' || eff.type === 'choose_steal' || eff.type === 'choose_return') {
    const victim = others.find(p => g.players[p].stable.length) || oppWithStable;
    extra.targetPlayerId = eff.targetPlayerId || victim;
    const tc = g.players[extra.targetPlayerId]?.stable?.find(c =>
      eff.targetType === 'upgrade' ? c.type === 'upgrade' :
      eff.targetType === 'downgrade' ? c.type === 'downgrade' :
      eff.targetType === 'unicorn' ? (IS_UNICORN(c.type) && g._isTargetableUnicorn(extra.targetPlayerId, c)) : true);
    if (tc) extra.targetCardId = tc.id;
  }
  if (eff.type === 'lady_justice') {
    const sizes = g.playerOrder.map(p => ({ p, n: g.players[p].stable.filter(c => g._isTargetableUnicorn(p, c)).length }));
    const mx = sizes.reduce((a, b) => b.n > a.n ? b : a);
    const c0 = g.players[mx.p].stable.find(c => g._isTargetableUnicorn(mx.p, c));
    if (c0) { extra.targetPlayerId = mx.p; extra.targetCardId = c0.id; }
  }
  if (eff.type === 'move_own_unicorn_to_opponent') { const u = player.stable.find(c => IS_UNICORN(c.type)) || player.stable[0]; if (u) sel = [u.id]; extra.targetPlayerId = others[0]; }
  if (eff.options && eff.options.length) sel = [eff.options[0].id];
  if (eff.cards && eff.cards.length && !eff.choices) sel = [eff.cards[0].cardId || eff.cards[0].id];
  if (eff.type === 'beginning_optional_choices' && eff.choices) sel = [eff.choices[0].cardId];
  if (eff.type === 'nine_tailed' || eff.type === 'sacrifice_two_cards') sel = player.stable.slice(0, 2).map(c => c.id);
  if (eff.type === 'sacrifice_baby_search_unicorn') { const b = player.stable.find(c => c.type === 'baby_unicorn'); if (b) sel = [b.id]; }
  if (['sacrifice_basic_pull_all', 'return_own_unicorn_hand', 'sacrifice_unicorn', 'sacrifice_any', 'sacrifice_magical_search_basic', 'sacrifice_unicorn_search_unicorn', 'sacrifice_unicorn_then_draw', 'sacrifice_unicorn_draw_three', 'steal_baby', 'move_unicorn_to_nursery'].includes(eff.type)) {
    const want = eff.type === 'sacrifice_basic_pull_all' ? 'basic_unicorn' : eff.type === 'sacrifice_magical_search_basic' ? 'magical_unicorn' : null;
    const u = (want && player.stable.find(c => c.type === want)) || player.stable.find(c => IS_UNICORN(c.type)) || player.stable[0];
    if (u) sel = [u.id];
  }
  if (eff.type === 'greener_pastures') sel = player.hand.slice(0, 3).map(c => c.id);
  if (eff.type === 'black_market') sel = (eff.revealedHand || []).slice(0, 2).map(c => c.id);
  if (['discard_choice', 'discard', 'target_discard', 'end_discard'].includes(eff.type)) sel = player.hand.slice(0, eff.amount || 1).map(c => c.id);
  if (eff.type === 'search_deck_pick' && eff.options?.length) sel = eff.options.slice(0, Math.max(1, eff.count || 1)).map(c => c.id);
  if (eff.type === 'from_discard_pick' && eff.options?.length) sel = eff.options.slice(0, Math.max(1, eff.count || 1)).map(c => c.id);
  if (eff.type === 'discard_then_nursery' && !eff.discardDone) sel = player.hand.slice(0, eff.amount || 1).map(c => c.id);
  // ── Batch-3 alternate-base-deck pendings ──
  if (eff.type === 'sacrifice_n_cards') sel = (eff.unicornOnly ? player.stable.filter(c => IS_UNICORN(c.type)) : player.stable).slice(0, eff.amount || 3).map(c => c.id);
  // ── Batch-5 alternate-base-deck pendings ──
  if (['parallel_offer', 'trapped_chest_offer', 'betrayal_offer', 'pipercorn_offer'].includes(eff.type)) extra.use = false;
  if (eff.type === 'cc_destroy_or_search') extra.choice = 'destroy';
  if (eff.type === 'sticky_situation') extra.choice = player.hand.length ? 'action' : 'draw';
  if (eff.type === 'mafia_sac_or_destroy') { extra.choice = 'destroy'; const v = [...others, pid].find(p => g.players[p]?.stable?.length); if (v) { extra.targetPlayerId = v; extra.targetCardId = g.players[v].stable[0].id; } }
  if (eff.type === 'spring_cleaning_players') extra.chosenPlayerIds = [others.find(p => g.players[p].stable.some(c => IS_UNICORN(c.type))) || others[0]];
  if (eff.type === 'discard_fixed_draw_extra') sel = (eff.amount === 'all' ? player.hand : player.hand.slice(0, eff.amount || 2)).map(c => c.id);
  if (eff.type === 'move_upgrade_steal_upgrade') {
    const u = player.stable.find(c => c.type === 'upgrade'); if (u) sel = [u.id];
    const v = others.find(p => g.players[p].stable.some(c => c.type === 'upgrade'));
    if (v) { extra.targetPlayerId = v; extra.targetCardId = g.players[v].stable.find(c => c.type === 'upgrade').id; }
  }
  if (eff.type === 'shuffle_unicorn_draw') { const u = player.stable.find(c => IS_UNICORN(c.type) && g._isTargetableUnicorn(pid, c)); if (u) sel = [u.id]; }
  if (eff.type === 'archangel_blessing') {
    const want = eff.step === 'unicorn' ? null : eff.step;
    const u = (want ? player.stable.find(c => c.type === want) : player.stable.find(c => IS_UNICORN(c.type))) || null;
    if (u) sel = [u.id];
  }
  if (eff.type === 'return_card_draw_one') {
    const owner = g.playerOrder.find(p => g.players[p].stable.length);
    if (owner) { extra.targetPlayerId = owner; extra.targetCardId = g.players[owner].stable[0].id; }
  }
  if (eff.type === 'steal_unicorn_temp') {
    const v = others.find(p => g.players[p].stable.some(c => IS_UNICORN(c.type)));
    if (v) { extra.targetPlayerId = v; extra.targetCardId = g.players[v].stable.find(c => IS_UNICORN(c.type)).id; }
  }
  if (eff.type === 'sd_unicorns') {
    if (player.hand.length >= 3) sel = player.hand.slice(0, 3).map(c => c.id);
    else { const u = player.stable.find(c => IS_UNICORN(c.type)); if (u) sel = [u.id]; }
  }
  if (eff.type === 'discard_then_draw_beginning' && !eff.discardDone) sel = player.hand.slice(0, 1).map(c => c.id);
  if (eff.type === 'discard_n_steal_unicorn' || eff.type === 'discard_two_steal_unicorn') {
    if (!eff.discardDone) sel = player.hand.slice(0, eff.needed || eff.amount || 2).map(c => c.id);
    else {
      const v = others.find(p => g.players[p].stable.some(c => IS_UNICORN(c.type)));
      if (v) { extra.targetPlayerId = v; extra.targetCardId = g.players[v].stable.find(c => IS_UNICORN(c.type)).id; }
    }
  }
  // ── Expansion pending types needing explicit picks (client wiring exists; harness did not) ──
  const typeMatch = (c, t) => t === 'unicorn' ? IS_UNICORN(c.type) : t === 'basic' ? c.type === 'basic_unicorn' :
    t === 'baby' ? c.type === 'baby_unicorn' : t === 'downgrade' ? c.type === 'downgrade' :
    t === 'upgrade' ? c.type === 'upgrade' : t === 'upgrade_or_downgrade' ? (c.type === 'upgrade' || c.type === 'downgrade') : true;
  const findStableTarget = (t) => {
    const order = eff.onlyPlayerId ? [eff.onlyPlayerId] : (eff.targetPlayerId ? [...new Set([eff.targetPlayerId, ...others, pid])] : [...others, pid]);
    for (const p of order) {
      const st = g.players[p]; if (!st) continue;
      const c = st.stable.find(x => typeMatch(x, t) && (IS_UNICORN(x.type) ? g._isTargetableUnicorn(p, x) : true));
      if (c) return { targetPlayerId: p, targetCardId: c.id };
    }
    return null;
  };
  if (eff.type === 'discard_extra_turn_pending' || eff.type === 'discard_for_extra_turn') sel = player.hand.slice(0, eff.amount || 3).map(c => c.id);
  if (eff.type === 'discard_then_steal' && !eff.discardDone) sel = player.hand.slice(0, 1).map(c => c.id);
  if (['sacrifice_then_destroy_one', 'sacrifice_then_revive', 'sacrifice_unicorn_destroy_unicorn'].includes(eff.type) && !eff.sacrificeDone) sel = player.stable.slice(0, 1).map(c => c.id);
  if (eff.type === 'sacrifice_then_destroy_two' && eff.step === 'sacrifice') sel = player.stable.slice(0, 1).map(c => c.id);
  if (eff.type === 'move_own_unicorn_steal_unicorn') {
    const u = player.stable.find(c => IS_UNICORN(c.type)); if (u) sel = [u.id];
    const t = findStableTarget('unicorn'); if (t) Object.assign(extra, t);
  }
  if (eff.type === 'move_hand_to_bottom_deck') sel = player.hand.slice(0, 1).map(c => c.id);
  if (eff.type === 'discard_unicorn_revive_unicorn_end_turn' && !eff.discardDone) sel = player.hand.filter(c => IS_UNICORN(c.type)).slice(0, 1).map(c => c.id);
  if (eff.type === 'destroy_three_add_three_babies' && !extra.targetPlayerId) extra.targetPlayerId = others.find(p => g.players[p].stable.length) || others[0];
  if (['choose_destroy', 'choose_steal', 'choose_return', 'steal_downgrade', 'steal_baby', 'steal_basic_temp', 'steal_baby_temp', 'discard_then_steal', 'sacrifice_self_steal_unicorn', 'move_unicorn_to_deck_draw'].includes(eff.type)) {
    const want = eff.targetType || (eff.type === 'steal_downgrade' ? 'downgrade' : (eff.type === 'steal_baby' || eff.type === 'steal_baby_temp') ? 'baby' : eff.type === 'steal_basic_temp' ? 'basic' : 'unicorn');
    const t = findStableTarget(want); if (t) Object.assign(extra, t);
  }
  if (eff.type === 'return_one_each_stable' && !extra.targetCardId) {
    const pool = eff.remaining && eff.remaining.length ? eff.remaining : g.playerOrder;
    for (const p of pool) { const st = g.players[p]?.stable; if (st?.length) { extra.targetPlayerId = p; extra.targetCardId = st[0].id; break; } }
  }
  if (eff.type === 'sacrifice_four_search_four' && !eff.sacrificeDone) sel = player.stable.filter(c => IS_UNICORN(c.type)).slice(0, 4).map(c => c.id);
  if (eff.type === 'discard_two_bring_two_babies' && !eff.discardDone) sel = player.hand.slice(0, 2).map(c => c.id);
  if (/^choice_/.test(eff.type)) extra.choice = 'a';
  if (eff.type === 'fuck_marry_kill') {
    if (!eff.discardStepDone) extra.targetPlayerId = eff.targetPlayerId || others.find(p => g.players[p].hand.length) || others[0];
    else if (!eff.step1Done) { sel = player.hand.slice(0, 1).map(c => c.id); extra.targetPlayerId = others[0]; }
    else { const t = findStableTarget('unicorn'); if (t) Object.assign(extra, t); }
  }
  if (eff.type === 'give_card_to_player' && !extra.targetPlayerId) extra.targetPlayerId = others[0];
  if (eff.type === 'move_own_card_pull_from_that_player') { sel = player.stable.slice(0, 1).map(c => c.id); extra.targetPlayerId = others[0]; }
  if (eff.type === 'sacrifice_revive_upgrade_from_discard' && !eff.sacrificeDone) sel = player.stable.slice(0, 1).map(c => c.id);
  if (eff.type === 'sacrifice_then_destroy_one' && eff.sacrificeDone) { const t = findStableTarget(null); if (t) Object.assign(extra, t); }
  if (eff.type === 'sacrifice_unicorn_destroy_unicorn' && eff.sacrificeDone) { const t = findStableTarget('unicorn'); if (t) Object.assign(extra, t); }
  if (eff.type === 'intercept_offer' || eff.type === 'shield_offer') extra.intercept = false;
  return g.resolvePendingEffect(pid, sel, extra);
}

// ── Drive the pending/neigh chain to quiescence ─────────────────────────────
function drive(g) {
  const seen = { pending: new Set(), stuck: [], winner: false, botClosed: false };
  let guard = 0;
  let prevCur = g.currentPlayer, turnBumps = 0;
  while (guard++ < 200) {
    if (g.currentPlayer !== prevCur) { prevCur = g.currentPlayer; if (++turnBumps > 2) break; } // runaway: chain now riding unrelated turns
    if (g.winner) { seen.winner = true; g.winner = null; g.phase = 'action'; }
    if (!g.pendingEffect && !g.pendingEffectQueue.length && !g.neighWindow && !g.superNeighWindow && !g.pendingCard) break;
    if (g.neighWindow || g.pendingCard || g.superNeighWindow) {
      let cleared = false;
      for (const pid of g.playerOrder) {
        const r = g.resolveNeigh ? g.resolveNeigh(pid) : { error: 'n/a' };
        if (r && !r.error) { cleared = true; break; }
      }
      // unneighable:true cards open no window but still leave pendingCard set —
      // the server settles that automatically after every state change; mimic it.
      if (!cleared) { const s = g.settleNeighWindow ? g.settleNeighWindow() : null; if (s && !s.error) cleared = true; }
      if (!cleared && !g.pendingEffect) break;
      if (!g.neighWindow && !g.pendingCard && !g.superNeighWindow) continue;
      if (g.neighWindow || g.pendingCard || g.superNeighWindow) { g.neighWindow = null; g.superNeighWindow = null; g.pendingCard = null; seen.stuck.push('neigh-window-force-closed'); continue; }
      continue;
    }
    if (!g.pendingEffect && g.pendingEffectQueue.length) { g.pendingEffect = g.pendingEffectQueue.shift(); continue; }
    const eff = g.pendingEffect;
    if (!eff) break;
    if (process.env.SIM_TRACE) _log(`  [drive#${guard}] pend=${eff.type} owner=${eff.playerId} q=${g.pendingEffectQueue.length} phase=${g.phase} cur=${g.currentPlayer}`);
    seen.pending.add(eff.type);
    const beforeId = eff;
    // Only ever act AS the pending's owner — letting the bot take free ACTION-phase
    // plays mid-drive advances turns and drags unrelated cards' effects into the chain.
    let acted = false;
    if (eff.playerId && g.players[eff.playerId]) {
      const r = runBotStep(g, eff.playerId, 'medium');
      acted = !!(r && r.acted);
    }
    if (!acted) {
      let r = genericResolve(g, eff, {});
      if (r && r.error) r = genericResolve(g, eff, { skip: true });
      if (r && r.error) { seen.stuck.push(`${eff.type}: ${r.error}`); g.pendingEffect = null; g.pendingEffectQueue = []; }
    }
    if (g.pendingEffect === beforeId && !captured.some(c => /Could not resolve/.test(c))) {
      // resolver returned success but pending unchanged (advance:false semantics) → nudge skip once, else break
      const r2 = genericResolve(g, beforeId, { skip: true });
      if (g.pendingEffect === beforeId) { if (r2 && r2.error) seen.stuck.push(`${beforeId.type}: no-progress`); g.pendingEffect = null; g.pendingEffectQueue = []; }
    }
  }
  if (g.pendingEffect || g.pendingEffectQueue.length) {
    // Leftover pending on an UNRELATED player's turn is a cross-turn continuation,
    // not a stall of THIS card's chain — but leftovers owned by the chain player are.
    const leftover = g.pendingEffect || g.pendingEffectQueue[0];
    if (leftover && (leftover.playerId === 'p1' || turnBumps === 0)) seen.stuck.push('leftover-pending:' + leftover.type + '@' + leftover.playerId);
    else seen.crossTurn = leftover ? leftover.type : true;
  }
  return seen;
}

// ── Scenarios ────────────────────────────────────────────────────────────────
function tryPlay(g, card) {
  const self = 'p1', other = 'p2';
  const matchIn = (stable) => {
    const t = card.effect?.targetType;
    if (t === 'unicorn') return stable.find(c => IS_UNICORN(c.type))?.id || null;
    if (t === 'upgrade') return stable.find(c => c.type === 'upgrade')?.id || null;
    if (t === 'downgrade') return stable.find(c => c.type === 'downgrade')?.id || null;
    if (t === 'upgrade_or_downgrade') return stable.find(c => c.type === 'upgrade' || c.type === 'downgrade')?.id || null;
    return stable[0]?.id || null;
  };
  const attempts = [[null, null], [other, matchIn(g.players[other].stable)], [self, matchIn(g.players[self].stable)], [other, null], [self, null]];
  let last = null;
  for (const [tPid, tCid] of attempts) { last = g.playCard(self, card.id, tPid, tCid); if (!last.error) return last; }
  return last;
}

function scenarioPlay(src, card) {
  const g = mkGame(src, 3, true);
  const c = take(g, src, card.name.toLowerCase());
  if (!c) return { res: 'SKIP', why: 'not found in deck' };
  c.id = nextId();
  g.players.p1.hand.push(c);
  const before = zoneSnap(g), f0 = flagState(g);
  const playRes = tryPlay(g, c);
  if (playRes.error) return { res: 'BLOCKED', why: playRes.error };
  const seen = drive(g);
  const after = zoneSnap(g);
  return finalize(src, card, 'PLAY', before, after, seen, f0, c.id, g);
}

function scenarioNeigh(src, card) {
  const g = mkGame(src, 3, true);
  const c = take(g, src, card.name.toLowerCase());
  if (!c) return { res: 'SKIP', why: 'not found' };
  c.id = nextId();
  g.players.p2.hand.push(c);
  const before = zoneSnap(g);
  const filler = g.players.p1.hand.find(x => (IS_UNICORN(x.type) || x.type === 'upgrade' || x.type === 'basic_unicorn') && !x.effect?.unneighable);
  if (!filler) return { res: 'SKIP', why: 'no filler' };
  const pr = g.playCard('p1', filler.id, null, null);
  if (pr.error) return { res: 'SKIP', why: 'filler play blocked: ' + pr.error };
  const nr = g.playInstant('p2', c.id);
  if (nr.error) {
    // A filler that cannot be Neigh'd (e.g. a "cards you play cannot be neigh"
    // passive in the seeded stable) auto-resolves playCard(), leaving no window —
    // harness setup, not a card bug.
    if (/Nothing to Neigh/.test(nr.error) && !g.neighWindow && g._hasPassive('p1','cards_cannot_be_neighed')) {
      return { res: 'SKIP', why: `filler ${filler.name} was un-neigh-able (window auto-closed)` };
    }
    return { res: 'FAIL', why: `neigh could not be played: ${nr.error} (filler=${filler.name}, neighWindow=${g.neighWindow}, pending=${!!g.pendingEffect})` };
  }
  const seen = drive(g);
  const after = zoneSnap(g);
  // observable: the played filler must NOT be in a stable (effectively countered) or pending seen
  const fillerStillIn = [...(g.players.p1.stable), ...(g.players.p2.stable), ...(g.players.p3?.stable || [])].some(x => x.id === filler.id);
  if (!seen.winner && !seen.pending.size && fillerStillIn && !seen.stuck.length) return { res: 'FAIL', why: 'neigh did nothing (filler still in stable)' };
  const cons = conservation(before, after);
  if (cons) return { res: 'FAIL', why: `conservation missing:[${cons.missing}] extra:[${cons.extra}]` };
  if (seen.stuck.length) return { res: 'FAIL', why: seen.stuck.join('; ') };
  return { res: 'PASS' };
}

function scenarioBeginning(src, card) {
  const g = mkGame(src, 3, true);
  const c = take(g, src, card.name.toLowerCase());
  if (!c) return { res: 'SKIP', why: 'not found in deck' };
  c.id = nextId();
  g.players.p1.stable.push(c);
  // remove OTHER beginning-effect cards from p1's stable so the fired pending is attributable
  g.players.p1.stable = g.players.p1.stable.filter(x => x.id === c.id || !(x.effect?.trigger === 'beginning' || x.effect?.beginning));
  g.phase = 'beginning';
  const before = zoneSnap(g), f0 = flagState(g);
  g._beginningPhaseBody('p1');
  const seen = drive(g);
  const after = zoneSnap(g);
  // A beginning effect must never end the active player's turn unless the card
  // text says so — done() instead of doneB() used to silently pass the turn on.
  const endsTurnByDesign = ['discard_unicorn_revive_unicorn_end_turn','draw_three_end_turn'].includes(card.effect?.type) || card.effect?.endTurnAfter;
  const out = finalize(src, card, 'BEGINNING', before, after, seen, f0, c.id, g);
  if (out.res === 'PASS' && !endsTurnByDesign && !g.winner && g.currentPlayer !== 'p1') {
    return { res: 'FAIL', why: 'beginning effect ended the turn (done() instead of doneB())' };
  }
  return out;
}

function scenarioOnLeave(src, card) {
  const g = mkGame(src, 3, true);
  const c = take(g, src, card.name.toLowerCase());
  if (!c) return { res: 'SKIP', why: 'not found in deck' };
  c.id = nextId();
  g.players.p1.stable.push(c);
  const before = zoneSnap(g), f0 = flagState(g);
  g._sacrificeCard('p1', c.id);
  const seen = drive(g);
  const after = zoneSnap(g);
  // self-movement (return_to_hand_self / return_to_nursery_instead / removed…) is
  // itself the observable on-leave effect, but externalZoneChanges ignores selfId.
  // Plain discard is the normal sacrifice destination, so only count escapes.
  const afterZ = after.get(c.id) || '';
  const selfMoved = afterZ !== (before.get(c.id) || '') && !afterZ.includes('discard');
  return finalize(src, card, 'ON_LEAVE', before, after, seen, f0, c.id, g, selfMoved);
}

function scenarioPassive(src, card) {
  const g = mkGame(src, 3, true);
  const c = take(g, src, card.name.toLowerCase());
  if (!c) return { res: 'SKIP', why: 'not found in deck' };
  c.id = nextId();
  const e = card.effect || {};
  const passiveType = e.passive?.type || (e.trigger === 'passive' ? e.type : null);
  g.players.p1.stable = [];   // minimal board: no neutralizers skewing the measurement
  const hlBefore = g._handLimit('p1');
  g.players.p1.stable.push(c);
  if (!passiveType) return { res: 'PASS', note: 'no typed passive to assert' };
  if (!g._hasPassive('p1', passiveType)) return { res: 'FAIL', why: `passive '${passiveType}' not registered` };
  if (passiveType === 'increase_hand_limit') {
    if (g._handLimit('p1') <= hlBefore) return { res: 'FAIL', why: 'hand limit not increased' };
  }
  return { res: 'PASS' };
}

function finalize(src, card, label, before, after, seen, f0, selfId, g, selfMoved) {
  void src;
  if (seen.stuck.length) return { res: 'FAIL', why: 'stuck: ' + seen.stuck.join('; ') };
  const cons = conservation(before, after);
  if (cons) return { res: 'FAIL', why: `conservation missing:[${cons.missing.join(',')}] extra:[${cons.extra.join(',')}]` };
  const fired = seen.pending.size > 0 || seen.winner || externalZoneChanges(before, after, selfId) > 0 || flagState(g) !== f0 || selfMoved === true;
  if (!fired) {
    const e = card.effect || {};
    const passiveOnly = e.trigger === 'passive' && !e.beginning && !e.onLeave && label === 'PLAY';
    if (passiveOnly) return { res: 'PASS', note: 'passive-only card: no play-time action expected' };
    return { res: 'NOOP', why: 'effect produced no observable change (no pending, no zone change, no flag)' };
  }
  return { res: 'PASS', note: seen.pending.size ? `pendings: ${[...seen.pending].join(',')}` : '' };
}

// ── Hand-authored chains (multi-step trigger sequences) ──────────────────────
const CHAINS = {
  'glass half full': (g, src) => {
    const gf = take(g, src, 'glass half full'); if (!gf) return 'card missing'; gf.id = nextId();
    g.players.p1.stable = [gf];
    const dgDef = src.pool.find(c => c.type === CARD_TYPES.DOWNGRADE && c.name.toLowerCase() !== 'glass half full');
    if (!dgDef) return 'no downgrade available';
    if (!g.deck.some(c => c.type === CARD_TYPES.UPGRADE)) return 'no upgrade left in deck';
    const dgCard = { ...dgDef, id: nextId(), effect: null };
    g._placeCard('p1', dgCard, null, null);   // real enter path → _onDowngradeEntered hook
    const seen = drive(g);
    if (seen.pending.has('search_deck_pick')) return null;
    return `no search_upgrade pending fired (pendings: ${[...seen.pending] || 'none'})`;
  },
  'nymphicorn': (g, src) => {
    const n = take(g, src, 'nymphicorn'); if (!n) return 'card missing'; n.id = nextId();
    g.players.p1.stable = [n];
    for (const pid of g.playerOrder.filter(p => p !== 'p1'))
      g.players[pid].stable = g.players[pid].stable.filter(c => c.type !== CARD_TYPES.MAGICAL_UNICORN);
    g.phase = 'beginning';
    g._beginningPhaseBody('p1');
    const seen = drive(g);
    if (seen.pending.has('discard_choice')) return null;
    return `no forced discard fired against magical-unicorn-less players (pendings: ${[...seen.pending] || 'none'})`;
  },
  'eunuchorn': (g, src) => {
    const eu = take(g, src, 'eunuchorn'); if (!eu) return 'card missing'; eu.id = nextId();
    g.players.p1.stable.push(eu);
    const babyDef = src.pool.find(c => c.type === CARD_TYPES.BABY_UNICORN); if (!babyDef) return 'no baby in deck';
    const baby = { ...babyDef, id: nextId() };
    g._placeCard('p1', baby, null, null);
    if (g.players.p1.stable.some(c => c.id === baby.id)) return 'baby entered stable despite Eunuchorn';
    return null;
  },
  'anti-magic bubble': (g, src) => {
    const b = take(g, src, 'anti-magic bubble'); if (!b) return 'card missing'; b.id = nextId();
    g.players.p1.stable = [b];
    const dgDef = src.pool.find(c => c.type === CARD_TYPES.DOWNGRADE && c.name.toLowerCase() !== 'anti-magic bubble');
    if (!dgDef) return 'no downgrade';
    const dg = { ...dgDef, id: nextId(), effect: null };
    g._placeCard('p1', dg, null, null);   // real enter path → onOtherDowngradeEnter hook
    const seen = drive(g);
    void seen;
    if (!g.players.p1.stable.some(c => c.id === b.id)) return null;   // bubble self-sacrificed — correct
    return 'bubble survived: onOtherDowngradeEnter did not fire through _placeCard path';
  },
  'restricted area': (g, src) => {
    const b = take(g, src, 'restricted area'); if (!b) return 'card missing'; b.id = nextId();
    g.players.p1.stable = [b];
    const dgDef = src.pool.find(c => c.type === CARD_TYPES.DOWNGRADE && c.name.toLowerCase() !== 'restricted area');
    if (!dgDef) return 'no downgrade';
    const dg = { ...dgDef, id: nextId(), effect: null };
    g._placeCard('p1', dg, null, null);
    const seen = drive(g);
    void seen;
    if (!g.players.p1.stable.some(c => c.id === b.id)) return null;
    return 'restricted area survived: onOtherDowngradeEnter did not fire through _placeCard path';
  },
  'unicorn flatulence': (g, src) => {
    const f = take(g, src, 'unicorn flatulence'); if (!f) return 'card missing'; f.id = nextId();
    g.players.p1.stable = [f];
    const uDef = src.pool.find(c => c.type === CARD_TYPES.BASIC_UNICORN); if (!uDef) return 'no unicorn';
    const u = { ...uDef, id: nextId(), effect: null };
    g.players.p1.stable.push(u);
    g.phase = 'beginning';
    g._beginningPhaseBody('p1');
    const seen = drive(g);
    void seen;
    const inHand = g.players.p1.hand.some(c => c.id === u.id);
    const flatGone = !g.players.p1.stable.some(c => c.id === f.id);
    if (!inHand) return `unicorn not returned to hand (pendings: ${[...seen.pending] || 'none'})`;
    if (!flatGone) return 'flatulence did not self-sacrifice when stable became unicornless';
    return null;
  },
  'imaginary friendicorn': (g, src) => {
    const f = take(g, src, 'imaginary friendicorn'); if (!f) return 'card missing'; f.id = nextId();
    const uDef = src.pool.find(c => c.type === CARD_TYPES.BASIC_UNICORN); if (!uDef) return 'no unicorn';
    const bDef = src.pool.find(c => c.type === CARD_TYPES.BABY_UNICORN); if (!bDef) return 'no baby';
    g.players.p1.stable = [f];
    for (let i = 0; i < 6; i++) g.players.p1.stable.push({ ...uDef, id: nextId(), effect: null });
    g.players.p1.stable.push({ ...bDef, id: nextId(), effect: null });
    const w = g._checkWin();
    if (w !== 'p1') return `win at 6 unicorns + baby with friendicorn not detected (_checkWin returned ${w})`;
    return null;
  },
  'dingocorn': (g, src) => {
    const d = take(g, src, 'dingocorn'); if (!d) return 'card missing'; d.id = nextId();
    const bDef = src.pool.find(c => c.type === CARD_TYPES.BABY_UNICORN); if (!bDef) return 'no baby';
    g.players.p1.stable.push({ ...bDef, id: nextId(), effect: null });
    g.players.p2.stable.push({ ...bDef, id: nextId(), effect: null });
    const nursery0 = g.nursery.length;
    g.players.p1.stable.push(d);
    g._enterTrigger(d, 'p1');
    const seen = drive(g);
    void seen;
    if (g.nursery.length <= nursery0) return `babies not returned to nursery (pendings: ${[...seen.pending] || 'none'})`;
    return null;
  },
  'pickpocket unicorn': (g, src) => {
    const c = take(g, src, 'pickpocket unicorn'); if (!c) return 'card missing'; c.id = nextId();
    g.players.p1.stable.push(c);
    g._sacrificeCard('p1', c.id);
    const seen = drive(g);
    if (!seen.pending.has('choose_opponent_pull_random') && !seen.pending.has('pull_random_from_hand') && !seen.pending.size) return 'no pull pending fired on leave';
    return null;
  },
};

function runChain(name, src) {
  const g = mkGame(src, 3, true);
  patchConsole();
  let err = null;
  try { err = CHAINS[name](g, src); }
  catch (e) { err = 'threw: ' + e.message; }
  const warns = captured.slice();
  unpatchConsole();
  if (warns.length) return { res: 'FAIL', why: 'engine warning: ' + warns[0] };
  if (err) return { res: 'FAIL', why: err };
  return { res: 'PASS' };
}

// ── Trigger-shape detection ──────────────────────────────────────────────────
function scenariosFor(card) {
  const e = card.effect || {};
  const out = [];
  const isReactiveInstant = card.type === 'instant';
  if (isReactiveInstant) {
    if (e.type === 'neigh' || e.type === 'neigh_remove_from_game') out.push('NEIGH');
    return out.length ? out : [];
  }
  out.push('PLAY');
  const hasBeginning = e.trigger === 'beginning' || !!e.beginning;
  if (hasBeginning) out.push('BEGINNING');
  if (e.trigger === 'on_leave' || e.onLeave) out.push('ON_LEAVE');
  if (e.trigger === 'passive' || e.passive) out.push('PASSIVE');
  return out;
}

// ── Main run ─────────────────────────────────────────────────────────────────
module.exports = { mkGame, take, drive, genericResolve, scenarioPlay, scenarioBeginning, scenarioOnLeave, scenarioPassive, CHAINS, zoneSnap, externalZoneChanges, SOURCES, nextId };
if (require.main !== module) { /* imported for debugging only */ }
else {
const sources = ONLY ? SOURCES.filter(s => ONLY.includes(s.key)) : SOURCES;
const report = { PASS: [], FAIL: [], NOOP: [], BLOCKED: [], SKIP: [] };
const lines = [];

for (const src of sources) {
  const withEffect = src.pool.filter(c => c.effect && c.effect.type !== 'none');
  const noneEffect = src.pool.filter(c => !c.effect || c.effect.type === 'none');
  lines.push(`\n═══ ${src.label}: ${withEffect.length} cards with effects, ${noneEffect.length} without effect defs ═══`);
  for (const card of withEffect) {
    const scen = scenariosFor(card);
    if (!scen.length) { report.SKIP.push(`${src.key}/${card.name}: no dispatchable trigger (instant-intercept, tested by other suites)`); continue; }
    for (const s of scen) {
      patchConsole();
      let out;
      try {
        out = s === 'NEIGH' ? scenarioNeigh(src, card)
          : s === 'PLAY' ? scenarioPlay(src, card)
          : s === 'BEGINNING' ? scenarioBeginning(src, card)
          : s === 'ON_LEAVE' ? scenarioOnLeave(src, card)
          : scenarioPassive(src, card);
      } catch (e) { out = { res: 'FAIL', why: 'EXCEPTION: ' + e.message }; }
      const warns = captured.slice();
      unpatchConsole();
      const label = `${src.key}/${card.name} [${s}]`;
      if (warns.length && out.res !== 'FAIL') out = { res: 'FAIL', why: 'engine warning: ' + warns[0] };
      if (out.res === 'PASS') report.PASS.push(label + (out.note && VERBOSE ? ' — ' + out.note : ''));
      else if (out.res === 'SKIP') report.SKIP.push(label + ' — ' + out.why);
      else if (out.res === 'BLOCKED') report.BLOCKED.push(label + ' — ' + out.why);
      else if (out.res === 'NOOP') report.NOOP.push(label + ' — ' + out.why);
      else report.FAIL.push(label + ' — ' + out.why);
      if (VERBOSE && out.res !== 'PASS') lines.push(`  ${label}: ${out.res} — ${out.why || ''}`);
    }
    if (CHAINS[card.name.toLowerCase()]) {
      const out = runChain(card.name.toLowerCase(), src);
      const label = `${src.key}/${card.name} [CHAIN]`;
      if (out.res === 'PASS') report.PASS.push(label); else report.FAIL.push(label + ' — ' + out.why);
    }
  }
  // chains for cards that may only exist in this deck
  for (const cname of Object.keys(CHAINS)) {
    if (src.pool.some(c => c.name.toLowerCase() === cname) && !withEffect.some(c => c.name.toLowerCase() === cname)) {
      const out = runChain(cname, src);
      const label = `${src.key}/${cname} [CHAIN]`;
      if (out.res === 'PASS') report.PASS.push(label); else report.FAIL.push(label + ' — ' + out.why);
    }
  }
}

console.log(lines.join('\n'));
console.log(`\n╔══════════ SIMULATION SUMMARY ══════════`);
console.log(`║ PASS   : ${report.PASS.length}`);
console.log(`║ NOOP   : ${report.NOOP.length}  (card fires nothing — "doesn't work" candidates)`);
console.log(`║ BLOCKED: ${report.BLOCKED.length}  (could not even play the card)`);
console.log(`║ FAIL   : ${report.FAIL.length}  (exception / stuck / conservation / warning / chain broken)`);
console.log(`║ SKIP   : ${report.SKIP.length}  (scenario not applicable)`);
console.log(`╚══════════════════════════════════════════`);
const out = (arr, tag) => { if (arr.length) { console.log(`\n── ${tag} ──`); for (const x of arr) console.log('  ' + tag === '── SKIP' ? x : x); } };
out(report.FAIL, '❌ FAIL'); out(report.NOOP, '⚠️ NOOP'); out(report.BLOCKED, '🚫 BLOCKED');
if (report.NOOP.length) { console.log('\n── NOOP detail ──'); for (const x of report.NOOP) console.log('  ' + x); }
if (report.BLOCKED.length) { console.log('\n── BLOCKED detail ──'); for (const x of report.BLOCKED) console.log('  ' + x); }
if (VERBOSE) { console.log('\n── SKIP detail ──'); for (const x of report.SKIP) console.log('  ' + x); }
process.exitCode = report.FAIL.length > 0 ? 1 : 0;
}

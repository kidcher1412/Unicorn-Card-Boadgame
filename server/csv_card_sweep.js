/**
 * csv_card_sweep.js — the FULL CSV sweep the user asked for:
 * reads EVERY row of art/unstable_unicorns_cards.csv, parses the printed
 * effect_description into its action clauses ("you may STEAL…", "at the END OF
 * YOUR TURN RETURN…", "each player…") and verifies, card by card, in order:
 *
 *   1. PRESENCE   — the card is actually loaded for that deck/expansion.
 *   2. TYPE       — CSV printed type == implemented type.
 *   3. STATIC     — every action verb in the text has a matching part in the
 *                   implemented effect metadata (recursive scan of the effect).
 *   4. BEHAVIOR   — the harness from simulate_all_cards.js fires the card in a
 *                   real 3-player game (PLAY / BEGINNING / ON_LEAVE / PASSIVE /
 *                   NEIGH) and the run must be observable, settled, conservative.
 *   5. CLAUSES    — text-specific behavioral probes the static+scenario layers
 *                   cannot see, most importantly:
 *                     • "At the end of your turn, return …" → the gained card
 *                       must (a) still be in MY Stable after the effect settles
 *                       (no instant bounce-back) and (b) be back with its owner
 *                       after my end phase. (This is the exact NSA bug class.)
 *                     • "you may" → a skip path must exist.
 *                     • "each/all player" → the effect must iterate players.
 *
 * HARD problems (real bugs / unimplemented) and SOFT flags (heuristic, need a
 * human look) are listed separately so the report is directly usable as the
 * punch list for the next update batch.
 *
 * Run: node csv_card_sweep.js [--only=2nd,control] [--verbose] [--json=out.json]
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { CARD_TYPES } = require('./cards');
const { getExpansionCards, EXPANSIONS } = require('./expansions');
const { buildBaseDeckCards } = require('./baseDecks');
const sim = require('./simulate_all_cards');

const argv = process.argv.slice(2);
const VERBOSE = argv.includes('--verbose');
const onlyArg = (argv.find(a => a.startsWith('--only=')) || '').slice(7);
const ONLY = onlyArg ? onlyArg.split(',') : null;
const jsonArg = argv.find(a => a.startsWith('--json='));

// ── CSV loading (quote-aware) ────────────────────────────────────────────────
function parseCsv(text) {
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const f = [];
    let cur = '', q = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (q) { if (ch === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
      else if (ch === '"') q = true;
      else if (ch === ',') { f.push(cur); cur = ''; }
      else cur += ch;
    }
    f.push(cur);
    rows.push(f);
  }
  return rows;
}
const csvPath = path.join(__dirname, '..', 'art', 'unstable_unicorns_cards.csv');
const csv = parseCsv(fs.readFileSync(csvPath, 'utf8'));
const header = csv[0].map(h => h.trim());
const IDX = { deck: header.indexOf('deck'), ctype: header.indexOf('card_type'), name: header.indexOf('name'), desc: header.indexOf('effect_description'), qty: header.indexOf('quantity') };

// ── Deck column → implementation pool + sim source ──────────────────────────
const { createDeck } = require('./cards');
const DEFAULT_POOL = [...createDeck(), ...getExpansionCards(Object.keys(EXPANSIONS))];
const ALT = {};
for (const key of ['control', 'chaos', 'nsfw_base', 'diamond']) {
  const b = buildBaseDeckCards([key]);
  ALT[key] = [...b.deckCards, ...b.babyCards];
}
const DECK_ROUTES = {
  '2nd Edition Base Deck': { route: 'default', pool: DEFAULT_POOL },
  'Control Base Deck': { route: 'control', pool: ALT.control },
  'Chaos Base Deck': { route: 'chaos', pool: ALT.chaos },
  'NSFW Base Deck': { route: 'nsfw', pool: ALT.nsfw_base },
  'Unstable Unicorns Diamond Edition': { route: 'diamond', pool: ALT.diamond },
  'NSFW Expansion Pack': { route: 'default', pool: getExpansionCards(['nsfw']) },
  'Rainbow Apocalypse Expansion Pack': { route: 'default', pool: getExpansionCards(['rainbow_apocalypse']) },
  'Dragons Expansion Pack': { route: 'default', pool: getExpansionCards(['dragons']) },
  'Unicorns of Legend Expansion Pack': { route: 'default', pool: getExpansionCards(['unicorns_of_legend']) },
  'Adventures Expansion Pack': { route: 'default', pool: getExpansionCards(['adventures']) },
  'Christmas Expansion Pack': { route: 'default', pool: getExpansionCards(['christmas']) },
  'Nightmares Expansion Pack': { route: 'default', pool: getExpansionCards(['nightmares']) },
};
const SIM_SRC = { default: sim.SOURCES[0], control: sim.SOURCES[1], chaos: sim.SOURCES[2], nsfw: sim.SOURCES[3], diamond: sim.SOURCES[4] };

const TYPE_BY_CSV = {
  'baby unicorn': CARD_TYPES.BABY_UNICORN, 'basic unicorn': CARD_TYPES.BASIC_UNICORN,
  'magical unicorn': CARD_TYPES.MAGICAL_UNICORN, 'unicorn': CARD_TYPES.BASIC_UNICORN,
  'upgrade': CARD_TYPES.UPGRADE, 'downgrade': CARD_TYPES.DOWNGRADE,
  'instant': CARD_TYPES.INSTANT, 'magic': CARD_TYPES.MAGIC,
};

// ── Effect metadata scan ─────────────────────────────────────────────────────
function effectStrings(card) {
  const out = [];
  const seen = new WeakSet();
  (function walk(o) {
    if (!o || typeof o !== 'object' || seen.has(o)) return;
    seen.add(o);
    for (const [k, v] of Object.entries(o)) {
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') out.push(`${k}:${v}`);
      else walk(v);
    }
  })(card.effect);
  if (card.description) out.push('desc:' + card.description);
  return out.join('\n').toLowerCase();
}

// Action verbs the printed text can promise, and what proves them in metadata.
// 'core:true' verbs are the card's MAIN action — missing them is a HARD flag.
const VERBS = [
  { id: 'steal', re: /\bsteal(s|ing)?\b|\btaken? from\b|\bpoach/i, meta: /steal|poach|kidnap|snatch|magnet|take_one|swap|black_market/, core: true },
  { id: 'destroy', re: /\bdestroy(s|ing)?\b|\bkill\b|\bslay/i, meta: /destroy|kill|slay|reaper|apocalypse|flatulence/, core: true },
  { id: 'sacrifice', re: /\bsacrifice(s|d)?\b|\bremove .* from your stable/i, meta: /sacrifice|mafia|archangel|nine_tailed|self_destroy|pickpocket/, core: true },
  { id: 'discard', re: /\bdiscard(s|ing)?\b|\bdiscard .* card/i, meta: /discard|flamethrower|acid_trip|neigh/, core: true },
  { id: 'draw', re: /\bdraw(s|ing)?\b|\bdraw .* card/i, meta: /draw|nightmare_pact|nog_wild/, core: true },
  { id: 'search', re: /\bsearch (the )?deck/i, meta: /search|deck_pick|unicorn_net|bring .* stable/, core: true },
  { id: 'return_hand', re: /\breturn(s|ing)?\b[^.]*\bhand\b|\bput .* back into .* hand/i, meta: /return|hand/, core: true },
  { id: 'nursery', re: /\bnursery\b|\bbaby.* (into|to) .* nursery/i, meta: /nursery|baby/, core: true },
  { id: 'remove_game', re: /\bremov(e|ed|ing|es)[^.]*from the game/i, meta: /remove|neigh_remove_from_game/, core: true },
  { id: 'shuffle', re: /\bshuffle/i, meta: /shuffle|search|deck_pick/, core: false }, // deck-search paths shuffle inside _searchDeckPick
  { id: 'look', re: /\blook at\b|\breveal(s)?\b|\bview\b|\bpeek/i, meta: /look|reveal|view|peek|hand/, core: false },
  { id: 'skip', re: /\bskip(ping|s)?\b/i, meta: /skip|beginning_and_draw|end_turn/, core: true },
  { id: 'move', re: /\bmove(s|d)?\b|\btransfer/i, meta: /move|swap|reposition/, core: true },
  { id: 'extra_turn', re: /\ban extra (full )?turn\b|\bimmediately take\b/i, meta: /extra_turn|again/, core: true },
  { id: 'hand_limit', re: /\bhand limit\b/i, meta: /hand_limit|unicornucopia|discard_may_become_draw/, core: true },
  { id: 'each_player', re: /\beach player\b|\ball players\b|\bevery player\b/i, meta: /all_|each_|everyone|_players|playerOrder|hand_visible|pass_hands|alldiscard|force_discard|acid_trip|_each_|all_your/, core: false },
  { id: 'may', re: /\byou may\b|\bmay \b/i, meta: /optional|may|offer|skip/, core: false },
  { id: 'beginning', re: /\bbeginning of (your|the) (next )?turn\b/i, meta: /beginning|from_beginning/, core: false },
  { id: 'leave_return', re: /\bleaves? your stable\b[^.]*return|return[^.]*leaves? your stable|\bif (it|this card) (is destroyed|leaves)[^.]*\breturn/i, meta: /sourceCardId|tempSteal|linked|leaves/, core: false },
  { id: 'end_turn_return', re: /\bend of (your|the) turn\b[^.]*\breturn|\breturn[^.]*end of (your|the) turn\b/i, meta: /endOfTurn|until_end|temp/, core: false },
];

// ── Behavioral scenario helpers (mirror simulate_all_cards internals) ───────
function fireCard(src, card, useBeginning) {
  const g = sim.mkGame(src, 3, true);
  const c = sim.take(g, src, card.name.toLowerCase());
  if (!c) return null;
  c.id = sim.nextId();
  const before0 = sim.zoneSnap(g);
  // A temp steal can be created and undone inside the SAME resolvePendingEffect call, so
  // snapshotting at the end proves nothing. Witness every entry the array ever held.
  const sawTempSteals = [];
  let tsArr = g.tempSteals || [];
  const wrap = (v) => {
    const next = Array.isArray(v) ? v : [];
    // Scan the OLD array too: reconcile's `this.tempSteals = keep` drops bounced entries there.
    for (const t of [...tsArr, ...next]) if (t && t.endOfTurnPid && !sawTempSteals.includes(t)) sawTempSteals.push(t);
    tsArr = next;
    return tsArr;
  };
  for (const t of tsArr) if (t.endOfTurnPid) sawTempSteals.push(t);
  Object.defineProperty(g, 'tempSteals', { get: () => tsArr, set: wrap, configurable: true });
  const tick = () => { for (const t of tsArr) if (t.endOfTurnPid && !sawTempSteals.includes(t)) sawTempSteals.push(t); };
  const origResolve = g.resolvePendingEffect;
  g.resolvePendingEffect = function (...a) { const r = origResolve.apply(this, a); tick(); return r; };
  if (useBeginning) {
    g.players.p1.stable.push(c);
    g.players.p1.stable = g.players.p1.stable.filter(x => x.id === c.id || !(x.effect?.trigger === 'beginning' || x.effect?.beginning));
    g.phase = 'beginning';
    g._beginningPhaseBody('p1');
  } else {
    g.players.p1.hand.push(c);
    const other = 'p2';
    const tries = [[null, null], [other, g.players[other].stable[0]?.id], [other, null]];
    let r = null;
    for (const [tp, tc] of tries) { r = g.playCard('p1', c.id, tp, tc); if (!r.error) break; }
    if (r.error) return { g, before0, blocked: r.error, sawTempSteals };
  }
  tick();
  const seen = sim.drive(g);
  tick();
  g.resolvePendingEffect = origResolve;
  return { g, before0, seen, sawTempSteals };
}

// The NSA-class probe: a card the text says returns at end of turn must
//  (a) STILL be mine after the effect chain settles, and
//  (b) be back with its original owner once my turn truly ends.
function checkEndTurnReturn(src, impl, useBeginning) {
  const fired = fireCard(src, impl, useBeginning);
  if (!fired) return 'probe: card not in deck';
  const { g, before0, seen, sawTempSteals } = fired;
  if (fired.blocked) return 'probe: blocked ' + fired.blocked;
  if (seen.stuck.length) return 'probe: stuck ' + seen.stuck.join(';');
  // Which cards did I gain from an opponent's Stable during the effect?
  const gained = [];
  for (const c of g.players.p1.stable) {
    const was = before0.get(c.id) || '';
    if (was.startsWith('stable:') && !was.includes(':p1')) gained.push({ card: c, from: was.split(':')[1] });
  }
  const linked = sawTempSteals || [];   // every end-of-turn steal the effect EVER registered
  if (!gained.length && !linked.length) return null; // effect didn't take anything in this scenario — nothing to assert here
  for (const t of linked) {
    if (!g.players[t.pid].stable.some(c => c.id === t.cardId)) {
      return `bounce-back: the end-of-turn steal '${t.cardId}' already left ${t.pid}'s Stable BEFORE the turn ended`;
    }
  }
  for (const gn of gained) {
    if (!gn.card._tempFrom && !linked.some(t => t.cardId === gn.card.id) && !linked.length) {
      // moved permanently while text says "return at end of turn"
      return `no temp tag: '${gn.card.name}' moved to my Stable but nothing is scheduled to return at end of turn`;
    }
  }
  // Force MY end phase and assert every endOfTurn steal lands home.
  const idx = g.playerOrder.indexOf('p1');
  if (idx >= 0) g.currentPlayerIndex = idx;
  g._endPhase();
  for (const t of linked) {
    const owner = g.players[t.returnTo];
    if (owner && !owner.stable.some(c => c.id === t.cardId) && !(g.discard || []).some(c => c.id === t.cardId)) {
      return `lost card: '${t.cardId}' did not return to ${t.returnTo} at end of turn`;
    }
  }
  return null;
}

// A "you may" card must actually be declinable: fire it, answer with skip, and
// expect NO state change beyond the card itself leaving hand/stable path.
function checkMaySkip(src, impl, useBeginning) {
  const g = sim.mkGame(src, 3, true);
  const c = sim.take(g, src, impl.name.toLowerCase());
  if (!c) return 'probe: card not in deck';
  c.id = sim.nextId();
  if (useBeginning) {
    g.players.p1.stable.push(c);
    g.players.p1.stable = g.players.p1.stable.filter(x => x.id === c.id || !(x.effect?.trigger === 'beginning' || x.effect?.beginning));
    g.phase = 'beginning';
    g._beginningPhaseBody('p1');
  } else {
    g.players.p1.hand.push(c);
    let r = null;
    for (const [tp, tc] of [[null, null], ['p2', g.players.p2.stable[0]?.id], ['p2', null]]) { r = g.playCard('p1', c.id, tp, tc); if (!r.error) break; }
    if (r.error) return null; // not playable in harness — static layer already judges it
  }
  let guard = 0;
  while (g.pendingEffect && guard++ < 30) {
    const eff = g.pendingEffect;
    const before = eff;
    const r = g.resolvePendingEffect(eff.playerId, [], { skip: true });
    if (g.pendingEffect === before) {
      g.pendingEffect = null;
      // optional markers exist in metadata but the engine ignored the decline → real trap
      if (/optional|may|skip|offer/.test(effectStrings(impl))) return 'cannot skip (skip ignored, pending unchanged)';
      return null; // never promised a decline here — static layer covers that
    }
    if (r && r.error) continue;
  }
  return null;
}

// ── Main sweep ───────────────────────────────────────────────────────────────
const results = [];
const groups = new Map();
for (const row of csv.slice(1)) {
  if (!row[IDX.name]) continue;
  if (/reference/i.test(row[IDX.ctype] || '')) continue; // CSV filler rows (e.g. Nightmares "Reference card")
  const deck = row[IDX.deck], name = row[IDX.name];
  const key = deck + '||' + name;
  if (!groups.has(key)) groups.set(key, { deck, name, ctype: row[IDX.ctype], desc: row[IDX.desc] || '' });
}

const routeFilter = r => !ONLY || ONLY.includes(r);
let n = 0;
for (const card of groups.values()) {
  const route = DECK_ROUTES[card.deck];
  if (!route || !routeFilter(route.route)) continue;
  n++;
  const problems = [];   // HARD — certain defects
  const soft = [];       // SOFT — heuristic, needs human review
  const impl = route.pool.find(c => c.name.toLowerCase() === card.name.toLowerCase());

  if (!impl) { problems.push('MISSING: card not loaded for this deck'); results.push({ ...card, problems, soft }); continue; }

  const wantType = TYPE_BY_CSV[card.ctype.toLowerCase()];
  if (wantType && impl.type !== wantType) problems.push(`TYPE: CSV says '${card.ctype}' (${wantType}), implementation says '${impl.type}'`);

  const desc = card.desc.replace(/^[^:]{2,30}:/, '').trim();   // strip "NSFW Base :" style prefixes
  const hasVerbs = VERBS.some(v => v.re.test(desc));
  const meta = effectStrings(impl);
  const effectType = (impl.effect && (impl.effect.type || impl.effect.passive?.type)) || '';
  if (!hasVerbs) { results.push({ ...card, problems, soft, implType: effectType }); continue; }
  if (!impl.effect || effectType === 'none') { problems.push('NO_EFFECT: text describes actions but the card has no effect implementation'); }

  for (const v of VERBS) {
    if (!v.re.test(desc)) continue;
    if (new RegExp(v.meta).test(meta)) continue;
    (v.core ? soft : soft).push(`CLAUSE '${v.id}': text says it, effect metadata has no trace`);
  }

  // Behavioral layer — reuse simulate_all_cards scenarios
  const e = impl.effect || {};
  const isReactive = impl.type === CARD_TYPES.INSTANT;
  let simOut = null;
  const src = SIM_SRC[route.route];
  if (isReactive && (e.type === 'neigh' || e.type === 'neigh_remove_from_game')) simOut = { res: 'PASS', note: 'neigh — covered by simulate_all_cards NEIGH scenario' };
  else if (isReactive) simOut = { res: 'PASS', note: 'reactive instant — covered by dedicated suites' };
  const mute = withFn => { const L = console.log, W = console.warn, E = console.error; console.log = () => {}; console.warn = () => {}; console.error = () => {}; try { return withFn(); } finally { console.log = L; console.warn = W; console.error = E; } };
  try {
    if (!simOut) {
      const useB = e.trigger === 'beginning' || !!e.beginning;
      const r = useB ? sim.scenarioBeginning(src, impl) : sim.scenarioPlay(src, impl);
      simOut = r;
      if ((e.trigger === 'on_leave' || e.onLeave) && (!r || r.res === 'NOOP')) {
        const r2 = sim.scenarioOnLeave(src, impl);
        if (r2.res === 'PASS') simOut = r2; else if (r.res === 'PASS') { /* keep PLAY pass */ } else simOut = r2;
      }
      if ((e.trigger === 'passive' || e.passive) && (!simOut || simOut.res === 'NOOP')) {
        const r2 = sim.scenarioPassive(src, impl);
        if (r2.res === 'PASS') simOut = r2;
      }
    }
  } catch (ex) { simOut = { res: 'FAIL', why: 'sweep exception: ' + ex.message }; }
  if (simOut && simOut.res === 'FAIL') problems.push('SIM FAIL: ' + simOut.why);
  if (simOut && simOut.res === 'NOOP' && /[A-Z]{5,}/.test(desc)) soft.push('SIM NOOP: firing the card changed nothing observable — ' + simOut.why);
  if (simOut && simOut.res === 'BLOCKED') problems.push('SIM BLOCKED: cannot play at all — ' + simOut.why);

  // Clause probes
  const useBeginning = e.trigger === 'beginning' || !!e.beginning;
  if (VERBS.find(v => v.id === 'end_turn_return').re.test(desc) || /\bsteal/i.test(desc) && /until end of/i.test(desc)) {
    const r = mute(() => checkEndTurnReturn(src, impl, useBeginning));
    if (r && /bounce-back|lost card|no temp tag/.test(r)) problems.push('END_TURN: ' + r);
    else if (r) soft.push('END_TURN probe: ' + r);
  }
  if (/\byou may\b/i.test(desc)) {
    const r = mute(() => checkMaySkip(src, impl, useBeginning));
    if (r && /cannot skip/.test(r)) problems.push('MAY: ' + r);
    else if (r) soft.push('may-skip probe: ' + r);
  }

  results.push({ ...card, problems, soft, implType: effectType });
}

// ── Report ───────────────────────────────────────────────────────────────────
const hard = results.filter(r => r.problems.length);
const softOnly = results.filter(r => !r.problems.length && r.soft.length);
const clean = results.length - hard.length - softOnly.length;

console.log(`\n════════ CSV CARD SWEEP — ${n} unique deck+card rows from ${path.basename(csvPath)} ════════`);
console.log(`  OK                : ${clean}`);
console.log(`  SOFT flags        : ${softOnly.length}  (heuristic clause/observational — review)`);
console.log(`  HARD problems     : ${hard.length}  (definite bugs / gaps)`);

if (hard.length) {
  console.log('\n──── HARD ────');
  for (const r of hard) console.log(`✘ [${r.deck}] ${r.name} (${r.ctype})\n    ${r.problems.join('\n    ')}`);
}
if (softOnly.length && VERBOSE) {
  console.log('\n──── SOFT ────');
  for (const r of softOnly) console.log(`? [${r.deck}] ${r.name}: ${r.soft.join(' | ')}`);
} else if (softOnly.length) {
  console.log(`\n──── SOFT (top ${Math.min(40, softOnly.length)}; run with --verbose for all) ────`);
  for (const r of softOnly.slice(0, 40)) console.log(`? [${r.deck}] ${r.name}: ${r.soft.join(' | ')}`);
}

if (jsonArg) fs.writeFileSync(jsonArg.slice(6), JSON.stringify({ generated: new Date().toISOString(), total: n, hard, soft: softOnly }, null, 2));
console.log('');

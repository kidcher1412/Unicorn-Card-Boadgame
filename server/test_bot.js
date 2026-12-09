/**
 * test_bot.js — Bot/AI opponent regression tests
 *
 * Covers: bot lifecycle (add/remove), the bot decision engine's ability to
 * play full games to completion without crashing or stalling, and the
 * specific engine bugs discovered and fixed while building the bot (several
 * of these are latent bugs that could also affect human players — see
 * CONTINUATION_PROMPT.md "Bot / AI opponent" section for the full list).
 *
 * Run: node test_bot.js   → all lines should begin with ✅
 */

'use strict';
const { Game } = require('./game');
const { EXPANSIONS } = require('./expansions');
const { runBotStep } = require('./bot');

let passed = 0, failed = 0;
const pass = label        => { process.stdout.write(`✅ ${label}\n`); passed++; };
const fail = (label, det) => { process.stdout.write(`❌ ${label} — ${det}\n`); failed++; process.exitCode = 1; };

function setup(n = 2, exps = []) {
  const g = new Game('t' + Math.random());
  for (let i = 1; i <= n; i++) g.addPlayer('p' + i, 'P' + i);
  g.updateSettings({ expansions: exps, winCondition: 7, localMode: false, debugMode: false });
  return g;
}

function simulate(g, ids, maxSteps = 3000) {
  let steps = 0, noProgressStreak = 0;
  while (!g.winner && steps < maxSteps) {
    let anyActed = false;
    for (const pid of ids) {
      const res = runBotStep(g, pid, g.players[pid].botDifficulty);
      if (res.acted) anyActed = true;
    }
    steps++;
    if (!anyActed) { noProgressStreak++; if (noProgressStreak > 20) break; } else noProgressStreak = 0;
  }
  return { steps, stuck: !g.winner && noProgressStreak > 20, timedOut: !g.winner && steps >= maxSteps };
}

// ─── 1. Bot lifecycle ─────────────────────────────────────────────────────────

{
  const g = setup(1);
  const r = g.addBot('Rex', 'hard');
  (r.ok && g.players[r.playerId]?.isBot && g.players[r.playerId]?.botDifficulty === 'hard')
    ? pass('addBot: creates a bot player with the requested difficulty')
    : fail('addBot', JSON.stringify(r));
}
{
  const g = setup(1);
  const r = g.addBot(undefined, 'nonsense-difficulty');
  (r.ok && g.players[r.playerId]?.botDifficulty === 'medium')
    ? pass('addBot: invalid difficulty falls back to medium, name falls back to default')
    : fail('addBot fallback', JSON.stringify(r) + ' ' + JSON.stringify(g.players[r.playerId]));
}
{
  const g = setup(1);
  const r = g.addBot('Rex', 'easy');
  const rr = g.removeBot(r.playerId);
  (rr.ok && !g.players[r.playerId] && !g.playerOrder.includes(r.playerId))
    ? pass('removeBot: removes the bot from players and playerOrder')
    : fail('removeBot', JSON.stringify(rr));
}
{
  const g = setup(1);
  const r = g.removeBot('p1'); // not a bot
  r.error ? pass('removeBot: rejects removing a non-bot player') : fail('removeBot non-bot', 'no error');
}
{
  const g = setup(1);
  const r = g.addBot('Rex', 'easy');
  g.phase = 'action'; // simulate started game
  const rr = g.removeBot(r.playerId);
  rr.error ? pass('removeBot: rejects once the game has started') : fail('removeBot after start', 'no error');
}
{
  const g = setup(1);
  g.addBot('Rex', 'easy');
  const s = g.stateFor('p1');
  const botEntry = Object.values(s.players).find(p => p.isBot);
  (botEntry && botEntry.botDifficulty === 'easy')
    ? pass('stateFor: exposes isBot/botDifficulty to clients')
    : fail('stateFor bot fields', JSON.stringify(botEntry));
}

// ─── 2. Full bot-vs-bot games complete without crashing or stalling ──────────

{
  const allExpansions = Object.keys(EXPANSIONS);
  const scenarios = [
    { n: 2, diffs: ['easy', 'hard'], exp: [] },
    { n: 2, diffs: ['medium', 'medium'], exp: allExpansions },
    { n: 3, diffs: ['easy', 'medium', 'hard'], exp: allExpansions },
    { n: 4, diffs: ['easy', 'easy', 'hard', 'hard'], exp: allExpansions },
  ];
  let allOk = true, detail = '';
  for (const s of scenarios) {
    const g = setup(0, s.exp);
    const ids = s.diffs.slice(0, s.n).map((d, i) => g.addBot('Bot' + i, d).playerId);
    g.updateSettings({ expansions: s.exp, winCondition: 7 });
    g.startGame();
    const r = simulate(g, ids);
    if (r.stuck) { allOk = false; detail = `${s.n}p stuck after ${r.steps} steps`; break; }
  }
  allOk ? pass('Bot-vs-bot: representative games (2-4p, various expansions) complete without stalling')
        : fail('Bot-vs-bot games', detail);
}

// ─── 3. Regression: engine bugs found while building the bot ────────────────
// These were real, pre-existing bugs (not bot-specific) that happened to be
// invisible to human playtesting but were immediately hit by automated bot
// play. Fixed in game.js; guarded here so they can't silently come back.

{
  // choose_destroy/choose_steal: optional effects with no legal target used to
  // have no way to decline, permanently stalling the game.
  const g = setup(2);
  g.pendingEffect = { type: 'choose_destroy', playerId: 'p1', optional: true };
  const r = g.resolvePendingEffect('p1', [], { skip: true });
  (r.ok && !g.pendingEffect) ? pass('choose_destroy: optional effect can be skipped') : fail('choose_destroy skip', JSON.stringify(r));
}
{
  const g = setup(2);
  g.pendingEffect = { type: 'choose_steal', playerId: 'p1', optional: true };
  const r = g.resolvePendingEffect('p1', [], { skip: true });
  (r.ok && !g.pendingEffect) ? pass('choose_steal: optional effect can be skipped') : fail('choose_steal skip', JSON.stringify(r));
}
{
  // sacrifice_basic_draw_three: used to have no feasibility check at all —
  // a player with zero Basic Unicorns in their stable had no way to resolve it.
  const g = setup(2);
  g.phase = 'action'; g.currentPlayerIndex = g.playerOrder.indexOf('p1');
  g.players['p1'].stable = [{ id: 'm1', type: 'magical_unicorn', name: 'X', emoji: '🦄', effect: null, description: '', expansion: null }];
  g.pendingEffect = { type: 'sacrifice_basic_draw_three', playerId: 'p1' };
  const r = g.resolvePendingEffect('p1', [], {});
  (r.ok && !g.pendingEffect) ? pass('sacrifice_basic_draw_three: skips cleanly when no Basic Unicorn exists') : fail('sacrifice_basic_draw_three feasibility', JSON.stringify(r));
}
{
  // end_discard: used to accept an empty/insufficient selection as a silent
  // no-op, which _endPhase() would immediately re-queue — an infinite
  // discard/requeue loop with no way out for any client that under-selects.
  const g = setup(2);
  g.players['p1'].hand = [1, 2, 3].map(i => ({ id: 'h' + i, type: 'basic_unicorn', name: 'X', emoji: '🦄', effect: null, description: '', expansion: null }));
  g.pendingEffect = { type: 'end_discard', playerId: 'p1', amount: 2 };
  const r = g.resolvePendingEffect('p1', [], {}); // empty selection — must be rejected, not silently accepted
  r.error ? pass('end_discard: rejects an insufficient/empty selection instead of silently no-opping') : fail('end_discard validation', 'accepted empty selection: ' + JSON.stringify(r));
}
{
  const g = setup(2);
  g.players['p1'].hand = [1, 2, 3].map(i => ({ id: 'h' + i, type: 'basic_unicorn', name: 'X', emoji: '🦄', effect: null, description: '', expansion: null }));
  g.pendingEffect = { type: 'end_discard', playerId: 'p1', amount: 2 };
  const r = g.resolvePendingEffect('p1', ['h1', 'h2'], {});
  (r.ok && g.players['p1'].hand.length === 1) ? pass('end_discard: a correct full selection still works') : fail('end_discard valid case', JSON.stringify(r) + ' handLen=' + g.players['p1'].hand.length);
}
{
  // _placeCard's internal win-check used to set this.winner without ever
  // transitioning phase to GAME_OVER or logging/announcing the win — so any
  // win reached via a route other than "play a unicorn directly from hand"
  // (revive-from-discard, search-and-place, sacrifice-then-revive, etc.)
  // would silently set winner in the background while the game kept running.
  const g = setup(2);
  g.phase = 'action'; g.currentPlayerIndex = g.playerOrder.indexOf('p1');
  for (let i = 0; i < 6; i++) g.players['p1'].stable.push({ id: 'u' + i, type: 'basic_unicorn', name: 'BU', emoji: '🦄', effect: null, description: '', expansion: null });
  g._placeCard('p1', { id: 'winner', type: 'basic_unicorn', name: 'BU', emoji: '🦄', effect: null, description: '', expansion: null }, null, null);
  (g.winner === 'p1' && g.phase === 'game_over')
    ? pass('_placeCard: winning via direct placement properly sets winner AND transitions to game_over')
    : fail('_placeCard win transition', `winner=${g.winner} phase=${g.phase}`);
}

// ─── Restricted plays: the bot never tries what the rules forbid ────────────
{
  const g = setup(2);
  g.startGame();
  const mk = (id, type, effect = null) => ({ id, type, name: id, emoji: '', effect, description: '', expansion: null });
  const P = (type) => ({ trigger: 'passive', type });
  g.players['p2'].stable.push(mk('qb', 'magical_unicorn', P('block_basic_to_others')));
  g.playBlockReason('p1', mk('b1', 'basic_unicorn'))
    ? pass('Queen Bee: Basic Unicorn plays report a block reason')
    : fail('Queen Bee basic', 'not blocked');
  g.playBlockReason('p1', mk('m1', 'magical_unicorn')) === null
    ? pass('Queen Bee does NOT block Magical Unicorns')
    : fail('Queen Bee scope', g.playBlockReason('p1', mk('m1', 'magical_unicorn')));
  g.players['p1'].stable.push(mk('hb', 'magical_unicorn', { trigger: 'enter', type: 'sacrifice_other_downgrades', passive: P('block_magical_unicorns') }));
  g.playBlockReason('p1', mk('m2', 'magical_unicorn'))
    ? pass('Humbug (nested passive shape) blocks own Magical plays')
    : fail('Humbug', 'not blocked');
  g.players['p1'].stable.push(mk('ea', 'basic_unicorn', P('block_basic_unicorns_own_stable')));
  g.playBlockReason('p1', mk('b2', 'basic_unicorn'))
    ? pass('Extreme Adventurer blocks own Basic plays')
    : fail('Extreme Adventurer', 'not blocked');
  g.players['p1'].stable.push(mk('bs', 'downgrade', P('cannot_play_upgrades')));
  g.playBlockReason('p1', mk('u1', 'upgrade'))
    ? pass('Broken Stable blocks Upgrade plays')
    : fail('Broken Stable', 'not blocked');
  g.players['p1'].stable.push(mk('am', 'downgrade', P('cannot_play_magic')));
  g.playBlockReason('p1', mk('mg', 'magic', { type: 'destroy' }))
    ? pass('Anti-Magic Bubble blocks Magic plays')
    : fail('Anti-Magic Bubble', 'not blocked');
  g.players['p2'].stable.push(mk('oc', 'magical_unicorn', P('others_cannot_play_neigh')));
  g.playBlockReason('p1', mk('n1', 'instant', { type: 'neigh' }))
    ? pass("Elusive Oceloticorn (opponent's) blocks Neigh plays")
    : fail('Oceloticorn', 'not blocked');
  g.players['p1'].stable.push(mk('bf', 'downgrade', P('cannot_play_instants')));
  g.playBlockReason('p1', mk('n2', 'instant', { type: 'neigh' }))
    ? pass('Brain Freeze blocks Neigh plays too')
    : fail('Brain Freeze', 'not blocked');
  g.players['p1'].stable = g.players['p1'].stable.filter(c => !['hb','ea','bs','am','bf'].includes(c.id));
  g.players['p2'].stable.push(mk('sg', 'upgrade', P('block_downgrades_self_protected')));
  g.playBlockReason('p1', mk('d1', 'downgrade'), 'p2')
    ? pass('Saved by the Sigil: Downgrade onto that player is blocked')
    : fail('Sigil', 'not blocked');
  g.playBlockReason('p1', mk('d1', 'downgrade'), 'p1') === null
    ? pass('…but a Downgrade onto yourself is still allowed')
    : fail('Sigil scope', g.playBlockReason('p1', mk('d1', 'downgrade'), 'p1'));
  // The real card uses the nested effect.passive shape and is a Magical Unicorn,
  // so Queen Bee on p2 must not interfere with this check.
  const rbCard = () => mk('rb', 'magical_unicorn', { trigger: 'beginning', type: 'play_basic_from_hand', optional: true, passive: P('requires_basic_in_stable') });
  g.playBlockReason('p1', rbCard())
    ? pass('requires_basic_in_stable: blocked while the Stable holds no Basic Unicorn')
    : fail('requires_basic blocked case', 'not blocked');
  g.players['p1'].stable.push(mk('bu', 'basic_unicorn'));
  g.playBlockReason('p1', rbCard()) === null
    ? pass('requires_basic_in_stable: allowed once a Basic sits in the Stable')
    : fail('requires_basic allowed case', g.playBlockReason('p1', rbCard()));
}
{
  // Behavior: with Queen Bee on the table, the bot must not even ATTEMPT a Basic —
  // no fake play, no Neigh window churn — it draws instead and keeps the card.
  const g = setup(1);
  const botId = g.addBot('Rex', 'hard').playerId;
  g.startGame();
  const mk = (id, type, effect = null) => ({ id, type, name: id, emoji: '', effect, description: '', expansion: null });
  g.pendingEffect = null; g.pendingCard = null;
  g.phase = 'action';
  g.currentPlayerIndex = g.playerOrder.indexOf(botId);
  g.players[botId].hand = [mk('keepme', 'basic_unicorn')];
  const human = g.playerOrder.find(p => p !== botId);
  g.players[human].stable.push(mk('qb', 'magical_unicorn', { trigger: 'passive', type: 'block_basic_to_others' }));
  runBotStep(g, botId, 'hard');
  (g.players[botId].hand.some(c => c.id === 'keepme') && !g.pendingCard && !g.neighWindow)
    ? pass('bot never attempts a Queen-Bee-blocked Basic (card stays in hand, no window opens)')
    : fail('bot Queen Bee behavior', JSON.stringify({ hand: g.players[botId].hand.map(c => c.id), pc: !!g.pendingCard }));
}
{
  // Behavior: the only opponent is Sigil-protected → the bot must not throw its Downgrade at them.
  const g = setup(1);
  const botId = g.addBot('Ned', 'hard').playerId;
  g.startGame();
  const mk = (id, type, effect = null) => ({ id, type, name: id, emoji: '', effect, description: '', expansion: null });
  g.pendingEffect = null; g.pendingCard = null;
  g.phase = 'action';
  g.currentPlayerIndex = g.playerOrder.indexOf(botId);
  g.players[botId].hand = [mk('dg', 'downgrade')];
  const human = g.playerOrder.find(p => p !== botId);
  g.players[human].stable.push(mk('sg', 'upgrade', { trigger: 'passive', type: 'block_downgrades_self_protected' }));
  runBotStep(g, botId, 'hard');
  (g.players[botId].hand.some(c => c.id === 'dg') && !g.pendingCard)
    ? pass('bot never attempts a Downgrade onto a Sigil-protected player')
    : fail('bot Sigil behavior', JSON.stringify({ hand: g.players[botId].hand.map(c => c.id), pc: !!g.pendingCard }));
}

// ─── Neigh-window stall: a bot pass that CLOSES the window is always an action ──
// Bug (play-tested 2026-12-05): human dsaw played a Basic Unicorn into their own
// stable while bot Rainbow Rex held Queen Bee + a Neigh. The bot's pass settled the
// window, and the Queen Bee refusal came back as {error} — old botPassNeigh read
// that as "not acted", so botTickLoop exited WITHOUT broadcasting the closed window.
// Every client stayed frozen on "Waiting on Rainbow Rex…" forever.
{
  const g = setup(1);
  const rex = g.addBot('Rainbow Rex', 'medium').playerId;
  const sam = g.addBot('Sparkle Sam', 'medium').playerId;
  g.startGame();
  const mk = (id, type, effect = null, name = id) => ({ id, type, name, emoji: '', effect, description: '', expansion: null });
  g.pendingEffect = null; g.pendingCard = null; g.neighWindow = false;
  g.phase = 'action';
  g.currentPlayerIndex = g.playerOrder.indexOf('p1');
  g.players[rex].stable.push(mk('qb', 'magical_unicorn', { trigger: 'passive', type: 'block_basic_to_others' }, 'Queen Bee Unicorn'));
  g.players[rex].hand = [mk('n1', 'instant', { type: 'neigh' }, 'Neigh')];
  g.players[sam].hand = [];
  g.players['p1'].hand = [mk('c408', 'basic_unicorn', null, 'Basic Unicorn (Blue)')];
  const pr = g.playCard('p1', 'c408');
  (pr.ok && g.neighWindow) ? pass('stall setup: the play opens a Neigh window with Rainbow Rex as sole responder')
    : fail('stall setup', JSON.stringify(pr));
  // A bot with no Neigh has nothing to answer → must report NOT acted.
  // Determinism: medium difficulty would play its Neigh ~30% of the time (chance
  // (cfg.neighChance)); this section tests the PASS path, so pin the RNG high.
  const _rnd = Math.random; Math.random = () => 0.99;
  let rs, rr;
  try {
    rs = runBotStep(g, sam, 'medium');
    rr = runBotStep(g, rex, 'medium');
  } finally { Math.random = _rnd; }
  (!rs.acted) ? pass('non-responder bot: reports not-acted for someone else\u2019s window')
    : fail('non-responder acted', JSON.stringify(rs));
  (rr.acted) ? pass('bot pass that closes a Queen-Bee-blocked window reports acted=true (state MUST be broadcast)')
    : fail('bot pass acted', JSON.stringify(rr));
  (!g.neighWindow && !g.pendingCard) ? pass('window actually closed after the bot pass') : fail('window state', `${g.neighWindow} ${!!g.pendingCard}`);
  (rr.note && /Queen Bee/.test(rr.note)) ? pass('the block reason rides along as res.note so the human gets a toast')
    : fail('res.note', JSON.stringify(rr));
  (g.players['p1'].hand.some(c => c.id === 'c408')) ? pass('the refused Basic Unicorn went back to the human hand')
    : fail('card return', JSON.stringify(g.players['p1'].hand.map(c => c.id)));
}
{
  // Route 3 (the bot closing its OWN window): a resolve that settles with an entry
  // error must still count as an action (window closed → broadcast), with the error
  // as note. Reachable when the board changes between play and settle (Queen Bee
  // appeared mid-window), so it bypasses the play-time block preview.
  const g = setup(0);
  const owner = g.addBot('Owner Ollie', 'medium').playerId;
  const rex = g.addBot('Rainbow Rex', 'medium').playerId;
  g.startGame();
  const mk = (id, type, effect = null, name = id) => ({ id, type, name, emoji: '', effect, description: '', expansion: null });
  g.phase = 'action';
  g.currentPlayerIndex = g.playerOrder.indexOf(owner);
  g.players[owner].hand = [mk('c7', 'basic_unicorn', null, 'Basic Unicorn (Green)')];
  g.players[rex].hand = []; // holds no Neigh → never a pending responder
  g.pendingEffect = null; g.pendingCard = null; g.neighWindow = false;
  // Queen Bee lands on Rex DURING the window (after the play passed the pre-check).
  const pr = g.playCard(owner, 'c7');
  g.players[rex].stable.push(mk('qb', 'magical_unicorn', { trigger: 'passive', type: 'block_basic_to_others' }, 'Queen Bee Unicorn'));
  (pr.ok && g.neighWindow) ? pass('own-window setup: bot play opens its own Neigh window')
    : fail('own-window setup', JSON.stringify(pr));
  const ro = runBotStep(g, owner, 'medium');
  (ro.acted && !g.neighWindow) ? pass('bot closing its own window with a blocked resolve still reports acted=true')
    : fail('own-window acted', JSON.stringify(ro) + ` open=${g.neighWindow}`);
  (ro.note && /Queen Bee/.test(ro.note)) ? pass('own-window blocked resolve surfaces the reason as note')
    : fail('own-window note', JSON.stringify(ro));
}

// ─── 4. Strategic AI & logging regression tests ──────────────────────────────
{
  // Hard bot: always plays a lethal Unicorn instead of random-drawing
  const g = setup(1);
  const botId = g.addBot('HardBot', 'hard').playerId;
  g.startGame();
  const mk = (id, type, effect = null, name = id) => ({ id, type, name, emoji: '🦄', effect, description: '', expansion: null });
  g.pendingEffect = null; g.pendingCard = null; g.neighWindow = false;
  g.phase = 'action';
  g.currentPlayerIndex = g.playerOrder.indexOf(botId);
  g.players[botId].stable = [1,2,3,4,5,6].map(i => mk('u' + i, 'basic_unicorn'));
  g.players[botId].hand = [mk('win_u', 'basic_unicorn', null, 'Winning Unicorn')];
  const _rnd = Math.random; Math.random = () => 0.001; // would trigger random draw if lethal check were missing
  try { runBotStep(g, botId, 'hard'); } finally { Math.random = _rnd; }
  const playedWin = g.pendingCard?.card?.id === 'win_u' || g.winner === botId;
  playedWin ? pass('hard bot: always plays lethal Unicorn (never random-draws)')
            : fail('hard bot lethal', `winner=${g.winner} pc=${g.pendingCard?.card?.id}`);
}
{
  // Hard bot: 100% Neighs an opponent's winning Unicorn
  const g = setup(1);
  const botId = g.addBot('HardBot', 'hard').playerId;
  g.startGame();
  const mk = (id, type, effect = null, name = id) => ({ id, type, name, emoji: '🦄', effect, description: '', expansion: null });
  g.pendingEffect = null; g.pendingCard = null; g.neighWindow = false;
  g.phase = 'action';
  g.currentPlayerIndex = g.playerOrder.indexOf('p1');
  g.players['p1'].stable = [1,2,3,4,5,6].map(i => mk('p1u' + i, 'basic_unicorn'));
  g.players['p1'].hand = [mk('p1win', 'basic_unicorn', null, 'Winning Unicorn')];
  g.players[botId].hand = [mk('n1', 'instant', { type: 'neigh' }, 'Neigh')];
  g.playCard('p1', 'p1win');
  const _rnd = Math.random; Math.random = () => 0.99; // would fail any probabilistic neigh check
  try { runBotStep(g, botId, 'hard'); } finally { Math.random = _rnd; }
  (g.neighChain.length === 1 && g.superNeighWindow)
    ? pass('hard bot: 100% Neighs opponent winning Unicorn')
    : fail('hard bot block_win neigh', `chain=${g.neighChain.length} super=${g.superNeighWindow}`);
}
{
  // Non-Neigh Instant cards are never attempted as an Action phase play
  const g = setup(1);
  const botId = g.addBot('HardBot', 'hard').playerId;
  g.startGame();
  const mk = (id, type, effect = null, name = id) => ({ id, type, name, emoji: '⚡', effect, description: '', expansion: null });
  g.pendingEffect = null; g.pendingCard = null; g.neighWindow = false;
  g.phase = 'action';
  g.currentPlayerIndex = g.playerOrder.indexOf(botId);
  g.players[botId].hand = [mk('fg', 'instant', { type: 'flare_gun' }, 'Flare Gun')];
  runBotStep(g, botId, 'hard');
  (g.players[botId].hand.some(c => c.id === 'fg') && !g.pendingCard)
    ? pass('bot never plays non-Neigh Instant cards in Action phase')
    : fail('bot non-Neigh instant', JSON.stringify(g.players[botId].hand.map(c => c.id)));
}
{
  // bot_decision event is recorded cleanly
  const g = setup(1);
  const botId = g.addBot('HardBot', 'hard').playerId;
  g.startGame();
  g.pendingEffect = null; g.pendingCard = null; g.neighWindow = false;
  g.phase = 'action';
  g.currentPlayerIndex = g.playerOrder.indexOf(botId);
  runBotStep(g, botId, 'hard');
  const hasBotEvent = (g.events || []).some(e => e.kind === 'bot_decision' && e.cat === 'bot' && e.pid === botId);
  hasBotEvent ? pass('bot_decision: recorded with category "bot"')
              : fail('bot_decision log', 'no bot_decision event found');
}

// ─── Unicorn counting & win-condition regression tests ────────────────────────
{
  // Blinding Light neutralizes 2-Unicorn cards (Ginormous Unicorn counts as 1, not 2)
  const g = setup(2);
  g.startGame();
  const mk = (id, type, effect = null, name = id) => ({ id, type, name, emoji: '🦄', effect, description: '', expansion: null });
  g.players['p1'].stable = [
    mk('gino', 'magical_unicorn', { trigger: 'passive', type: 'count_as_two', restriction: 'cannot_play_neigh' }, 'Ginormous Unicorn'),
    mk('bl', 'downgrade', { trigger: 'passive', type: 'unicorns_are_basic' }, 'Blinding Light'),
  ];
  g._unicornCount('p1') === 1
    ? pass('_unicornCount: Blinding Light reduces Ginormous Unicorn from 2 to 1')
    : fail('_unicornCount Blinding Light', `got ${g._unicornCount('p1')}`);
}
{
  // Pandamonium makes _unicornCount return 0 (consistent with _checkWin and client display)
  const g = setup(2);
  g.startGame();
  const mk = (id, type, effect = null, name = id) => ({ id, type, name, emoji: '🦄', effect, description: '', expansion: null });
  g.players['p1'].stable = [
    mk('u1', 'basic_unicorn'), mk('u2', 'basic_unicorn'),
    mk('panda', 'downgrade', { trigger: 'passive', type: 'unicorns_are_pandas' }, 'Pandamonium'),
  ];
  const st = g.stateFor('p1');
  (g._unicornCount('p1') === 0 && st.players['p1'].unicornCount === 0 && !g._checkWin())
    ? pass('_unicornCount: Pandamonium reports 0 unicorns on server & client state')
    : fail('_unicornCount Pandamonium', `count=${g._unicornCount('p1')} client=${st.players['p1'].unicornCount}`);
}
{
  // Tiny Stable + Ginormous Unicorn: entering at 5/7 -> 7 must NOT win prematurely, and sacrificing a 1-Unicorn (leaving 6 > 5) must queue another sacrifice
  const g = setup(2);
  g.startGame();
  const mk = (id, type, effect = null, name = id) => ({ id, type, name, emoji: '🦄', effect, description: '', expansion: null });
  g.pendingEffect = null; g.pendingCard = null; g.neighWindow = false;
  g.phase = 'action'; g.currentPlayerIndex = g.playerOrder.indexOf('p1');
  g.players['p1'].stable = [
    mk('ts', 'downgrade', { trigger: 'passive', type: 'tiny_stable_limit', limit: 5 }, 'Tiny Stable'),
    ...[1,2,3,4,5].map(i => mk('u' + i, 'basic_unicorn')),
  ];
  g.players['p1'].hand = [mk('gino', 'magical_unicorn', { trigger: 'passive', type: 'count_as_two', restriction: 'cannot_play_neigh' }, 'Ginormous Unicorn')];
  g.players['p2'].hand = [];
  g.playCard('p1', 'gino');
  if (g.neighWindow) g.resolveNeigh('p1', true);
  const blockedPrematureWin = !g.winner && g.pendingEffect?.type === 'sacrifice_unicorn_tiny_stable';
  g.resolvePendingEffect('p1', ['u1'], { targetCardId: 'u1' }); // 7 -> 6, still > 5!
  const retriggered = !g.winner && g.pendingEffect?.type === 'sacrifice_unicorn_tiny_stable' && g._unicornCount('p1') === 6;
  g.resolvePendingEffect('p1', ['u2'], { targetCardId: 'u2' }); // 6 -> 5, now legal
  const settledAt5 = !g.winner && !g.pendingEffect && g._unicornCount('p1') === 5;
  (blockedPrematureWin && retriggered && settledAt5)
    ? pass('Tiny Stable + Ginormous Unicorn: no premature win, re-triggers sacrifice down to 5')
    : fail('Tiny Stable + Ginormous', JSON.stringify({ blockedPrematureWin, retriggered, settledAt5, winner: g.winner, count: g._unicornCount('p1'), pe: g.pendingEffect?.type }));
}
{
  // Stealing a 2-Unicorn card at 5/7 wins immediately
  const g = setup(2);
  g.startGame();
  const mk = (id, type, effect = null, name = id) => ({ id, type, name, emoji: '🦄', effect, description: '', expansion: null });
  g.pendingEffect = null; g.pendingCard = null; g.neighWindow = false;
  g.phase = 'action'; g.currentPlayerIndex = g.playerOrder.indexOf('p1');
  g.players['p1'].stable = [1,2,3,4,5].map(i => mk('p1u' + i, 'basic_unicorn'));
  g.players['p2'].stable = [mk('gino', 'magical_unicorn', { trigger: 'passive', type: 'count_as_two', restriction: 'cannot_play_neigh' }, 'Ginormous Unicorn')];
  g.players['p1'].hand = [mk('steal_m', 'magic', { type: 'steal', targetType: 'unicorn' }, 'Unicorn Swap')];
  g.players['p2'].hand = [];
  g.playCard('p1', 'steal_m', 'p2', 'gino');
  if (g.neighWindow) g.resolveNeigh('p1', true);
  (g.winner === 'p1' && g.phase === 'game_over' && g._unicornCount('p1') === 7)
    ? pass('steal 2-Unicorn at 5/7: wins cleanly with unicornCount=7')
    : fail('steal 2-Unicorn win', `winner=${g.winner} phase=${g.phase} count=${g._unicornCount('p1')}`);
}
{
  // Hard bot: Neighs opponent playing 2-Unicorn lethal at 5/7, preferring Super Neigh
  const g = setup(1);
  const botId = g.addBot('HardBot', 'hard').playerId;
  g.startGame();
  const mk = (id, type, effect = null, name = id) => ({ id, type, name, emoji: '🦄', effect, description: '', expansion: null });
  g.pendingEffect = null; g.pendingCard = null; g.neighWindow = false;
  g.phase = 'action'; g.currentPlayerIndex = g.playerOrder.indexOf('p1');
  g.players['p1'].stable = [1,2,3,4,5].map(i => mk('p1u' + i, 'basic_unicorn'));
  g.players['p1'].hand = [mk('gino', 'magical_unicorn', { trigger: 'passive', type: 'count_as_two', restriction: 'cannot_play_neigh' }, 'Ginormous Unicorn')];
  g.players[botId].hand = [
    mk('n_norm', 'instant', { type: 'neigh' }, 'Neigh'),
    mk('n_super', 'instant', { type: 'neigh_remove_from_game' }, 'Super Neigh'),
  ];
  g.playCard('p1', 'gino');
  const _rnd = Math.random; Math.random = () => 0.99;
  try { runBotStep(g, botId, 'hard'); } finally { Math.random = _rnd; }
  const usedSuper = !g.players[botId].hand.some(c => c.id === 'n_super') && g.players[botId].hand.some(c => c.id === 'n_norm');
  (usedSuper && !g.winner)
    ? pass('hard bot: blocks 2-Unicorn lethal at 5/7 and prefers Super Neigh')
    : fail('hard bot 2-Unicorn lethal', `usedSuper=${usedSuper} winner=${g.winner}`);
}
{
  // Hard bot: does NOT waste Neigh on opponent with Pandamonium playing a Basic Unicorn
  const g = setup(1);
  const botId = g.addBot('HardBot', 'hard').playerId;
  g.startGame();
  const mk = (id, type, effect = null, name = id) => ({ id, type, name, emoji: '🦄', effect, description: '', expansion: null });
  g.pendingEffect = null; g.pendingCard = null; g.neighWindow = false;
  g.phase = 'action'; g.currentPlayerIndex = g.playerOrder.indexOf('p1');
  g.players['p1'].stable = [
    mk('panda', 'downgrade', { trigger: 'passive', type: 'unicorns_are_pandas' }, 'Pandamonium'),
    ...[1,2,3,4,5,6].map(i => mk('p1u' + i, 'basic_unicorn')),
  ];
  g.players['p1'].hand = [mk('u7', 'basic_unicorn', null, 'Basic Unicorn')];
  g.players[botId].hand = [mk('n1', 'instant', { type: 'neigh' }, 'Neigh')];
  g.playCard('p1', 'u7');
  runBotStep(g, botId, 'hard');
  (g.players[botId].hand.some(c => c.id === 'n1') && !g.winner)
    ? pass('hard bot: saves Neigh when opponent has Pandamonium (cannot win)')
    : fail('hard bot Pandamonium save', `keptNeigh=${g.players[botId].hand.some(c => c.id === 'n1')} winner=${g.winner}`);
}
{
  // Hard bot: counter-Neighs (Super Neigh) to protect its own lethal Unicorn
  const g = setup(1);
  const botId = g.addBot('HardBot', 'hard').playerId;
  g.startGame();
  const mk = (id, type, effect = null, name = id) => ({ id, type, name, emoji: '🦄', effect, description: '', expansion: null });
  g.pendingEffect = null; g.pendingCard = null; g.neighWindow = false;
  g.phase = 'action'; g.currentPlayerIndex = g.playerOrder.indexOf(botId);
  g.players[botId].stable = [1,2,3,4,5,6].map(i => mk('bu' + i, 'basic_unicorn'));
  g.players[botId].hand = [
    mk('win_u', 'basic_unicorn', null, 'Winning Unicorn'),
    mk('bot_sn', 'instant', { type: 'neigh_remove_from_game' }, 'Super Neigh'),
  ];
  g.players['p1'].hand = [mk('p1_n', 'instant', { type: 'neigh' }, 'Neigh')];
  g.playCard(botId, 'win_u');
  g.playInstant('p1', 'p1_n'); // p1 Neighs bot's winning Unicorn -> superNeighWindow opens
  const _rnd = Math.random; Math.random = () => 0.99;
  try { runBotStep(g, botId, 'hard'); } finally { Math.random = _rnd; }
  if (g.superNeighWindow || g.neighWindow) g.resolveNeigh(botId, true);
  (g.winner === botId && g.phase === 'game_over')
    ? pass('hard bot: counter-Neighs with Super Neigh to protect own lethal play')
    : fail('hard bot counter-neigh lethal', `winner=${g.winner} phase=${g.phase}`);
}

// ─── Results ──────────────────────────────────────────────────────────────────
console.log(`\n── Results: ${passed} passed, ${failed} failed ──`);
if (failed > 0) process.exitCode = 1;

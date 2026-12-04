// Scratch repro: find card-conservation violations in bot playthroughs, dump the cards involved.
const { Game } = require('./game');
const { runBotStep } = require('./bot');
const { EXPANSIONS } = require('./expansions');

function setup(n) {
  const g = new Game('t' + Math.random());
  for (let i = 1; i <= n; i++) g.addPlayer('p' + i, 'P' + i);
  g.updateSettings({ expansions: Object.keys(EXPANSIONS), winCondition: 7, localMode: false, debugMode: false });
  g.startGame();
  for (const pid of g.playerOrder) g.players[pid].isBot = true;
  return g;
}
function snapshot(g) {
  const m = new Map();
  const add = (c, zone) => m.set(c.id, (m.get(c.id) ? m.get(c.id) + '+' : '') + zone);
  for (const pid of g.playerOrder) {
    for (const c of g.players[pid].hand) add(c, 'hand:' + pid);
    for (const c of g.players[pid].stable) add(c, 'stable:' + pid);
  }
  for (const c of g.deck) add(c, 'deck');
  for (const c of g.discard) add(c, 'discard');
  for (const c of g.nursery) add(c, 'nursery');
  for (const c of g.removedFromGame) add(c, 'removed');
  const collect = eff => { if (eff?.options && eff.type !== 'take_one_from_list') for (const c of eff.options) add(c, 'pending:' + eff.type); };
  collect(g.pendingEffect);
  if (Array.isArray(g.pendingEffectQueue)) for (const eff of g.pendingEffectQueue) collect(eff);
  if (g.pendingCard && !m.has(g.pendingCard.card.id)) add(g.pendingCard.card, 'pendingCard');
  return m;
}
const nameOf = {};
function trackNames(g) {
  const note = c => { nameOf[c.id] = c.name; };
  for (const pid of g.playerOrder) { g.players[pid].hand.forEach(note); g.players[pid].stable.forEach(note); }
  g.deck.forEach(note); g.discard.forEach(note); g.nursery.forEach(note);
}

let found = 0;
for (let game = 1; game <= 400 && !found; game++) {
  const n = 2 + (game % 2);
  const g = setup(n);
  const before = snapshot(g);
  trackNames(g);
  let steps = 0, noProgress = 0;
  try {
    while (!g.winner && steps < 5000) {
      let acted = false;
      for (const pid of g.playerOrder) {
        const r = runBotStep(g, pid, 'hard');
        steps++;
        if (r && r.acted) { acted = true; break; }
      }
      if (!acted) { noProgress++; if (noProgress > 30) break; } else noProgress = 0;
      // live conservation check every step to pinpoint the transition
      const now = snapshot(g);
      if (now.size !== before.size) {
        const b = new Map(); for (const [k, v] of before) b.set(k, (b.get(k) || 0) + 1);
        const a = new Map(); for (const [k, v] of now) a.set(k, v.split('+').length);
        const missing = [...b.keys()].filter(k => !a.has(k)).map(k => `${nameOf[k] || '?'}(${k})`);
        const extra = [...a.keys()].filter(k => !b.has(k)).map(k => `${nameOf[k] || '?'}(${k})`);
        const dup = [...a.keys()].filter(k => a.get(k) > 1).map(k => `${nameOf[k] || '?'}(${k}) x${a.get(k)} in ${[...now.get(k).split('+')].join(',')}`);
        console.log(`\nGAME ${game} (${n}p) step ${steps}: size ${before.size}->${now.size}`);
        if (missing.length) console.log(' MISSING:', missing.join(', '));
        if (extra.length) console.log(' EXTRA:', extra.join(', '));
        if (dup.length) console.log(' DUPLICATED:', dup.join(', '));
        console.log(' LAST LOG:', g.log.slice(-12).map(l => l.msg).join(' | '));
        console.log(' PENDING:', JSON.stringify({ type: g.pendingEffect?.type, playerId: g.pendingEffect?.playerId, q: g.pendingEffectQueue.map(e => e.type) }));
        found = game; break;
      }
    }
  } catch (e) { console.log('CRASH game', game, e.stack); found = game; break; }
  if (!found) {
    const after = snapshot(g);
    if (after.size !== before.size) { console.log('end mismatch game', game); found = game; }
  }
}
if (!found) console.log('No violation in', 400, 'games');

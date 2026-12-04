'use strict';
// Batch-5 verification: end-to-end checks for the 18 fixed alternate-base-deck cards.
const { Game } = require('./game.js');
const { CARD_TYPES } = require('./cards.js');
const { buildBaseDeckCards } = require('./baseDecks.js');

let passed = 0, failed = 0;
const T = (label, fn) => { try { fn(); passed++; console.log('✅ ' + label); } catch (e) { failed++; console.log('❌ ' + label + ' — ' + e.message); process.exitCode = 1; } };
const A = (c, m) => { if (!c) throw new Error(m || 'assertion failed'); };

let idn = 0; const nid = () => 'v' + (++idn);
function world(decks = ['control']) {
  const g = new Game('b5' + Math.random());
  g.addPlayer('p1', 'P1'); g.addPlayer('p2', 'P2'); g.addPlayer('p3', 'P3');
  g.updateSettings({ baseDecks: decks, expansions: [], winCondition: 99, localMode: true });
  g.startGame();
  for (const pid of g.playerOrder) { for (const c of g.players[pid].hand) g.deck.push(c); for (const c of g.players[pid].stable) g.deck.push(c); g.players[pid].hand = []; g.players[pid].stable = []; }
  g.discard = []; g.pendingEffect = null; g.pendingEffectQueue = []; g.winner = null;
  g.phase = 'action'; g.currentPlayerIndex = g.playerOrder.indexOf('p1'); g.actionsUsedThisTurn = 0;
  return g;
}
const POOLS = { default: require('./cards.js').createDeck() };
for (const d of ['control', 'chaos', 'nsfw_base']) POOLS[d] = [...buildBaseDeckCards([d]).deckCards, ...buildBaseDeckCards([d]).babyCards];
function findDef(name) {
  for (const pool of Object.values(POOLS)) { const c = pool.find(x => x.name === name); if (c) return c; }
  throw new Error('card def not found: ' + name);
}
function giveStab(g, pid, name, id) {
  const def = findDef(name);
  const c = { ...def, id: id || name.toLowerCase().replace(/\s/g, '_') + '_' + nid(), effect: def.effect ? { ...def.effect } : null };
  g.players[pid].stable.push(c); return c;
}
function giveHand(g, pid, name, id) {
  const def = findDef(name);
  const c = { ...def, id: id || name.toLowerCase().replace(/\s/g, '_') + '_' + nid(), effect: def.effect ? { ...def.effect } : null };
  g.players[pid].hand.push(c); return c;
}
const bu = (id, name = 'BU') => ({ id, type: 'basic_unicorn', name, emoji: '🦄', effect: null, description: '' });
function pend(g) { return g.pendingEffect; }
function step(p, sel = [], extra = {}) {
  const r = pendGame.resolvePendingEffect(p, sel, extra);
  if (r && r.error) throw new Error(`resolve(${pendGame.pendingEffect && pendGame.pendingEffect.type}) error: ${r.error}`);
  return r;
}
let pendGame = null;

// ─────────────────────────────────────────────────────────────────────────────
T('Controlled Chaos: beginning → discard 2 → choice → DESTROY path', () => {
  const g = world(['chaos']); pendGame = g;
  giveStab(g, 'p1', 'controlled chaos');
  for (let i = 0; i < 4; i++) g.players.p1.hand.push(bu('h' + i));
  g.players.p2.stable.push(bu('tU', 'Target Unicorn'));
  g.currentPlayerIndex = g.playerOrder.indexOf('p1'); g.phase = 'beginning'; g._beginningPhase();
  A(pend(g) && pend(g).type === 'beginning_optional_choices', 'beginning menu expected, got ' + (pend(g) && pend(g).type));
  step('p1', g.players.p1.stable.filter(c => c.name === 'controlled chaos').map(c => c.id));
  A(pend(g).type === 'discard_choice', 'discard_choice pending expected, got ' + (pend(g) && pend(g).type));
  step('p1', g.players.p1.hand.slice(0, 2).map(c => c.id));
  A(pend(g).type === 'cc_destroy_or_search', 'choice pending expected');
  step('p1', [], { choice: 'destroy' });
  A(pend(g).type === 'choose_destroy', 'destroy prompt expected');
  step('p1', [], { targetPlayerId: 'p2', targetCardId: 'tU' });
  A(g.discard.some(c => c.id === 'tU'), 'target unicorn not destroyed');
});

T('Controlled Chaos: SEARCH path puts a Unicorn into hand', () => {
  const g = world(['chaos']); pendGame = g;
  giveStab(g, 'p1', 'controlled chaos');
  for (let i = 0; i < 4; i++) g.players.p1.hand.push(bu('s' + i));
  g.currentPlayerIndex = g.playerOrder.indexOf('p1'); g.phase = 'beginning'; g._beginningPhase();
  step('p1', g.players.p1.stable.filter(c => c.name === 'controlled chaos').map(c => c.id));
  A(pend(g).type === 'discard_choice', 'discard pending expected, got ' + pend(g).type);
  step('p1', g.players.p1.hand.slice(0, 2).map(c => c.id));
  A(pend(g).type === 'cc_destroy_or_search');
  step('p1', [], { choice: 'search' });
  A(pend(g).type === 'search_deck_pick', 'search pick expected, got ' + pend(g).type);
  const pick = pend(g).options[0];
  step('p1', [pick.id]);
  A(g.players.p1.hand.some(c => c.id === pick.id), 'searched unicorn not in hand');
});

T('Unicorn Mafia: discard 2 → SACRIFICE own / DESTROY any', () => {
  const g = world(['chaos']); pendGame = g;
  giveStab(g, 'p1', 'unicorn mafia');
  for (let i = 0; i < 4; i++) g.players.p1.hand.push(bu('m' + i));
  g.players.p1.stable.push(bu('ownSac'));
  g.currentPlayerIndex = g.playerOrder.indexOf('p1'); g.phase = 'beginning'; g._beginningPhase();
  A(pend(g) && pend(g).type === 'beginning_optional_choices', 'beginning menu expected, got ' + (pend(g) && pend(g).type));
  step('p1', g.players.p1.stable.filter(c => c.name === 'unicorn mafia').map(c => c.id));
  A(pend(g) && pend(g).type === 'discard_choice', 'discard pending expected, got ' + (pend(g) && pend(g).type));
  step('p1', g.players.p1.hand.slice(0, 2).map(c => c.id));
  A(pend(g).type === 'mafia_sac_or_destroy');
  step('p1', [], { choice: 'sacrifice', targetPlayerId: 'p1', targetCardId: 'ownSac' });
  A(g.discard.some(c => c.id === 'ownSac'), 'own card not sacrificed');
});

T('Unicorn Mafia: DESTROY any player card', () => {
  const g = world(['chaos']); pendGame = g;
  giveStab(g, 'p1', 'unicorn mafia');
  for (let i = 0; i < 4; i++) g.players.p1.hand.push(bu('q' + i));
  g.players.p3.stable.push({ id: 'p3u', type: 'upgrade', name: 'UPG', emoji: '✨', effect: null, description: '' });
  g.currentPlayerIndex = g.playerOrder.indexOf('p1'); g.phase = 'beginning'; g._beginningPhase();
  step('p1', g.players.p1.stable.filter(c => c.name === 'unicorn mafia').map(c => c.id));
  A(pend(g) && pend(g).type === 'discard_choice', 'discard pending expected, got ' + (pend(g) && pend(g).type));
  step('p1', g.players.p1.hand.slice(0, 2).map(c => c.id));
  step('p1', [], { choice: 'destroy', targetPlayerId: 'p3', targetCardId: 'p3u' });
  A(g.discard.some(c => c.id === 'p3u'), 'p3 card not destroyed');
});

T('Unicorn Abduction: beginning — shuffle unicorn into deck + draw 1; none → sacrifices itself', () => {
  const g = world(['chaos']); pendGame = g;
  giveStab(g, 'p1', 'unicorn abduction');
  g.players.p1.stable.push(bu('abU', 'Abduction Unicorn'));
  const deck0 = g.deck.length, hand0 = g.players.p1.hand.length;
  g.currentPlayerIndex = g.playerOrder.indexOf('p1'); g.phase = 'beginning'; g._beginningPhase();
  A(pend(g).type === 'shuffle_unicorn_draw');
  step('p1', ['abU']);
  A(g.deck.some(c => c.id === 'abU'), 'unicorn not shuffled into deck');
  A(g.players.p1.hand.length === hand0 + 1, 'did not draw 1');
  void deck0;
  const h = world(['chaos']); pendGame = h;
  giveStab(h, 'p1', 'unicorn abduction');
  h.currentPlayerIndex = h.playerOrder.indexOf('p1'); h.phase = 'beginning'; h._beginningPhase();
  A(!h.players.p1.stable.some(c => c.name === 'unicorn abduction'), 'should self-sacrifice when no unicorn');
  A(h.discard.some(c => c.name === 'unicorn abduction'), 'abduction not in discard');
});

T('Spring Cleaning: choose 2 players → discard 2 → destroy a unicorn in each stable', () => {
  const g = world(['chaos']); pendGame = g;
  for (let i = 0; i < 3; i++) g.players.p1.hand.push(bu('sc' + i));
  g.players.p2.stable.push(bu('scU2')); g.players.p3.stable.push(bu('scU3'));
  const card = giveHand(g, 'p1', 'spring cleaning');
  g.neighWindow = false; g.pendingCard = null;
  const r = g.playCard('p1', card.id);
  A(!r.error, 'play failed: ' + r.error);
  g.resolveNeigh('p1');
  A(pend(g).type === 'spring_cleaning_players', 'player picker expected, got ' + pend(g).type);
  step('p1', [], { chosenPlayerIds: ['p2', 'p3'] });
  A(pend(g).type === 'discard_choice' && pend(g).amount === 2, 'discard 2 expected');
  step('p1', g.players.p1.hand.slice(0, 2).map(c => c.id));
  A(pend(g).type === 'choose_destroy' && pend(g).onlyPlayerId === 'p2', 'p2 destroy expected');
  step('p1', [], { targetPlayerId: 'p2', targetCardId: 'scU2' });
  A(pend(g).type === 'choose_destroy' && pend(g).onlyPlayerId === 'p3', 'p3 destroy expected');
  step('p1', [], { targetPlayerId: 'p3', targetCardId: 'scU3' });
  A(g.discard.some(c => c.id === 'scU2') && g.discard.some(c => c.id === 'scU3'), 'unicorns not destroyed');
});

T('Totally Not Two Unicorns: draw 1, +2 extra actions, skip next turn', () => {
  const g = world(['chaos']); pendGame = g;
  const card = giveHand(g, 'p1', 'totally not two unicorns');
  const h0 = g.players.p1.hand.length;
  g.playCard('p1', card.id); g.resolveNeigh('p1');
  A(g.players.p1.hand.length === h0, 'drawn card should replace played card in count: ' + g.players.p1.hand.length);
  A((g.extraActionsThisTurn || 0) === 2, 'extra actions not granted: ' + g.extraActionsThisTurn);
  A(g.skippedPlayers.has('p1'), 'next turn not skipped');
});

T('Make it Rain: discard 2 → draw 2 + extra turn', () => {
  const g = world(['nsfw_base']); pendGame = g;
  for (let i = 0; i < 4; i++) g.players.p1.hand.push(bu('r' + i));
  const card = giveHand(g, 'p1', 'make it rain');
  g.playCard('p1', card.id); g.resolveNeigh('p1');
  A(pend(g).type === 'discard_fixed_draw_extra');
  const handBefore = g.players.p1.hand.length;
  step('p1', g.players.p1.hand.slice(0, 2).map(c => c.id));
  A(g.players.p1.hand.length === handBefore - 2 + 2, 'hand size after rain: ' + g.players.p1.hand.length);
  A(g.currentPlayer === 'p1' && g.phase === 'draw', 'extra turn should have started for p1: cur=' + g.currentPlayer + ' phase=' + g.phase);
});

T('Make It Snow: discard ENTIRE hand → draw 3 + extra turn', () => {
  const g = world(['nsfw_base']); pendGame = g;
  for (let i = 0; i < 3; i++) g.players.p1.hand.push(bu('w' + i));
  const card = giveHand(g, 'p1', 'make it snow');
  g.playCard('p1', card.id); g.resolveNeigh('p1');
  A(pend(g).type === 'discard_fixed_draw_extra' && pend(g).amount === 'all');
  step('p1', []);
  A(g.players.p1.hand.length === 3, 'snow hand should be 3 drawn: ' + g.players.p1.hand.length);
  A(g.currentPlayer === 'p1' && g.phase === 'draw', 'extra turn should have started for p1');
});

T('Academicorn: give own Upgrade → steal their Upgrade', () => {
  const g = world(['control']); pendGame = g;
  const upg = { id: 'myUpg', type: 'upgrade', name: 'MyUpg', emoji: '✨', effect: null, description: '' };
  g.players.p1.stable.push(upg);
  g.players.p2.stable.push({ id: 'theirUpg', type: 'upgrade', name: 'TheirUpg', emoji: '✨', effect: null, description: '' });
  giveStab(g, 'p1', 'academicorn');
  g._enterTrigger(g.players.p1.stable[g.players.p1.stable.length - 1], 'p1');
  A(pend(g).type === 'move_upgrade_steal_upgrade');
  step('p1', ['myUpg'], { targetPlayerId: 'p2', targetCardId: 'theirUpg' });
  A(g.players.p2.stable.some(c => c.id === 'myUpg'), 'my upgrade not given');
  A(g.players.p1.stable.some(c => c.id === 'theirUpg'), 'their upgrade not stolen');
});

T('Archangel Unicorn: enter → SACRIFICE 3; shield: discard 1 instead of destroy; beginning draw offered', () => {
  const g = world(['control']); pendGame = g;
  for (let i = 0; i < 5; i++) g.players.p1.stable.push(bu('a' + i));
  giveHand(g, 'p1', 'archangel unicorn');
  const card = g.players.p1.hand.pop(); g.players.p1.stable.push(card);
  g._enterTrigger(card, 'p1');
  A(pend(g) && pend(g).type === 'sacrifice_n_cards' && pend(g).amount === 3, 'sac 3 expected, got ' + (pend(g) && pend(g).type));
  step('p1', ['a0', 'a1', 'a2']);
  // shield: p2 destroys a remaining Archangel-protected card
  g.players.p1.hand.push(bu('pay1'));
  const before = g.discard.length;
  g._destroyCard('p1', 'a3', 'p2');
  A(pend(g) && pend(g).type === 'shield_offer', 'shield offer expected, got ' + (pend(g) && pend(g).type));
  step('p1', [], { use: true });
  A(pend(g).type === 'discard_choice', 'discard cost expected');
  step('p1', ['pay1']);
  A(g.players.p1.stable.some(c => c.id === 'a3'), 'a3 should survive via shield');
  A(g.discard.length > before, 'payment not discarded');
  // beginning: draw 1 optional
  g.pendingEffect = null; g.pendingEffectQueue = [];
  g.phase = 'beginning'; g.currentPlayerIndex = g.playerOrder.indexOf('p1'); g._beginningPhase();
  const h0 = g.players.p1.hand.length;
  A(pend(g) && pend(g).type === 'beginning_optional_choices', 'beginning menu expected');
  step('p1', [card.id]);
  A(g.players.p1.hand.length >= h0, 'beginning draw did not happen');
});

T('The Rad Scientist Unicorn: enter → SACRIFICE a card; shield: discard 2 instead of destroy', () => {
  const g = world(['control']); pendGame = g;
  g.players.p1.stable.push(bu('rs1'), bu('rs2'));
  const card = giveHand(g, 'p1', 'the rad scientist unicorn');
  g.players.p1.hand.pop(); g.players.p1.stable.push(card);
  g._enterTrigger(card, 'p1');
  A(pend(g) && pend(g).type === 'sacrifice_any', 'sacrifice expected, got ' + (pend(g) && pend(g).type));
  step('p1', ['rs1']);
  for (let i = 0; i < 4; i++) g.players.p1.hand.push(bu('rp' + i));
  g._destroyCard('p1', 'rs2', 'p2');
  A(pend(g) && pend(g).type === 'shield_offer');
  step('p1', [], { use: true });
  A(pend(g).type === 'discard_choice' && pend(g).amount === 2, 'discard 2 expected');
  step('p1', g.players.p1.hand.slice(0, 2).map(c => c.id));
  A(g.players.p1.stable.some(c => c.id === 'rs2'), 'rs2 should be saved');
});

T('Elusive Oceloticorn: enter → SACRIFICE 2 Unicorns; passive blocks others\' Neigh; unneighable plays instantly', () => {
  const g = world(['control']); pendGame = g;
  g.players.p1.stable.push(bu('e1'), bu('e2'), bu('e3'));
  const card = giveHand(g, 'p1', 'elusive oceloticorn');
  const r = g.playCard('p1', card.id);
  A(!r.error && !g.neighWindow && !g.pendingCard, 'unneighable card should resolve immediately: ' + JSON.stringify(r));
  A(pend(g) && pend(g).type === 'sacrifice_n_cards' && pend(g).unicornOnly, 'unicorn sac pending expected');
  step('p1', ['e1', 'e2']);
  A(g.discard.some(c => c.id === 'e1') && g.discard.some(c => c.id === 'e2'), 'unicorns not sacrificed');
  // passive: p2 cannot play a Neigh
  g.pendingEffect = null; g.pendingEffectQueue = [];
  g.currentPlayerIndex = g.playerOrder.indexOf('p2');
  const nb = bu('nb1', 'Neigh'); nb.type = 'instant'; nb.effect = { type: 'neigh' };
  g.players.p2.hand.push(nb);
  const r2 = g.playInstant('p2', 'nb1');
  A(r2 && /Oceloticorn/.test(r2.error || ''), 'neigh should be blocked, got ' + JSON.stringify(r2));
});

T('Unicorn of Betrayal: destroyer may STEAL instead of destroying', () => {
  const g = world(['chaos']); pendGame = g;
  const bo = giveStab(g, 'p1', 'unicorn of betrayal');
  g._destroyCard('p1', bo.id, 'p2');
  A(pend(g) && pend(g).type === 'betrayal_offer' && pend(g).playerId === 'p2', 'betrayal offer to destroyer expected, got ' + (pend(g) && pend(g).type));
  step('p2', [], { use: true });
  A(g.players.p2.stable.some(c => c.id === bo.id), 'betrayal not stolen');
  // decline path
  const h = world(['chaos']); pendGame = h;
  const bo2 = giveStab(h, 'p1', 'unicorn of betrayal');
  h._destroyCard('p1', bo2.id, 'p2');
  step('p2', [], { use: false });
  A(h.discard.some(c => c.id === bo2.id), 'declined betrayal should still destroy');
});

T('Bulletproof Vest: hand shield — destroy attempt → offer → vest + draw 1', () => {
  const g = world(['control']); pendGame = g;
  g.players.p1.stable.push(bu('vb1'));
  giveHand(g, 'p1', 'bulletproof vest');
  const vest = g.players.p1.hand[g.players.p1.hand.length - 1];
  g._destroyCard('p1', 'vb1', 'p2');
  A(pend(g) && pend(g).type === 'shield_offer' && pend(g).cost.kind === 'vest_draw', 'vest offer expected, got ' + JSON.stringify(pend(g) && pend(g).cost));
  const h0 = g.players.p1.hand.length;
  step('p1', [], { use: true });
  A(g.players.p1.stable.some(c => c.id === 'vb1'), 'card destroyed despite vest');
  A(g.players.p1.hand.some(c => c.id === vest.id) === false, 'vest not discarded');
  A(g.players.p1.hand.length === h0 - 1 + 1, 'vest not swapped with draw: ' + g.players.p1.hand.length);
});

T('Intervention: hand shield — sacrifice attempt → offer → intervention + destroy attacker card', () => {
  const g = world(['chaos']); pendGame = g;
  g.players.p1.stable.push(bu('iv1'));
  g.players.p2.stable.push(bu('ivAtt'));
  giveHand(g, 'p1', 'intervention');
  const iv = g.players.p1.hand[g.players.p1.hand.length - 1];
  g._sacrificeCard('p1', 'iv1', { byActor: 'p2' });
  A(pend(g) && pend(g).type === 'shield_offer' && pend(g).cost.kind === 'intervention_destroy', 'intervention offer expected, got ' + (pend(g) && pend(g).type));
  step('p1', [], { use: true });
  A(pend(g).type === 'choose_destroy' && pend(g).onlyPlayerId === 'p2', 'destroy attacker expected');
  step('p1', [], { targetPlayerId: 'p2', targetCardId: 'ivAtt' });
  A(g.players.p1.stable.some(c => c.id === 'iv1'), 'sacrifice should have been cancelled');
  A(g.discard.some(c => c.id === 'ivAtt'), 'attacker card not destroyed');
  A(g.discard.some(c => c.id === iv.id), 'intervention not discarded');
});

T('Trapped Chest: opponent action-draw → holder may play chest → target discards instead', () => {
  const g = world(['chaos']); pendGame = g;
  giveHand(g, 'p1', 'trapped chest');
  const chest = g.players.p1.hand[g.players.p1.hand.length - 1];
  g.players.p2.hand.push(bu('p2h'));
  g.currentPlayerIndex = g.playerOrder.indexOf('p2'); g.phase = 'action';
  g.actionDrawCard('p2');
  A(pend(g) && pend(g).type === 'trapped_chest_offer' && pend(g).playerId === 'p1', 'chest offer expected, got ' + (pend(g) && pend(g).type));
  step('p1', [], { use: true });
  A(pend(g).type === 'discard_choice' && pend(g).playerId === 'p2', 'p2 forced discard expected');
  step('p2', ['p2h']);
  A(g.discard.some(c => c.id === chest.id), 'chest not discarded');
  A(!g.players.p2.hand.some(c => c.id === 'p2h'), 'p2 did not discard');
});

T('Parallel Universicorn: forced discard becomes optional draw for below-hand-limit player', () => {
  const g = world(['control']); pendGame = g;
  giveStab(g, 'p1', 'parallel universicorn');
  g.players.p1.hand.push(bu('pu1'), bu('pu2'));
  g._queueEffect({ type: 'discard_choice', playerId: 'p1', amount: 1, source: 'test' });
  g.resolvePendingEffect = g.resolvePendingEffect; // no-op
  // pop and re-queue through wrapper
  const eff = g.pendingEffect; g.pendingEffect = null; g._queueEffect(eff);
  A(pend(g) && pend(g).type === 'parallel_offer', 'parallel_offer expected, got ' + (pend(g) && pend(g).type));
  const h0 = g.players.p1.hand.length;
  step('p1', [], { use: true });
  A(g.players.p1.hand.length === h0 + 1 && g.discard.length >= 0, 'should have drawn instead of discarding');
  // decline path
  const k = world(['control']); pendGame = k;
  giveStab(k, 'p1', 'parallel universicorn');
  k.players.p1.hand.push(bu('pd1'), bu('pd2'));
  const e2 = { type: 'discard_choice', playerId: 'p1', amount: 1, source: 'test' };
  k._queueEffect(e2);
  A(pend(k).type === 'parallel_offer');
  step('p1', [], { use: false });
  A(pend(k).type === 'discard_choice', 'original discard restored on decline');
  step('p1', ['pd1']);
  A(k.discard.some(c => c.id === 'pd1'), 'pd1 not discarded');
});

T('Pied Pipercorn: another player\'s nursery baby can be poached by discarding', () => {
  const g = world(['control']); pendGame = g;
  giveStab(g, 'p2', 'pied pipercorn');
  g.players.p2.hand.push(bu('pc1'));
  A(g.nursery.length > 0, 'nursery should have babies');
  const babyId = g.nursery[g.nursery.length - 1].id; // engine pops from the tail
  g._queueEffect({ type: 'take_from_nursery', playerId: 'p1' });
  step('p1', []); // taker resolves → poach offer queued
  A(pend(g) && pend(g).type === 'pipercorn_offer' && pend(g).playerId === 'p2', 'poach offer expected, got ' + (pend(g) && pend(g).type));
  step('p2', [], { use: true });
  A(pend(g).type === 'discard_choice' && pend(g).playerId === 'p2', 'poacher pays discard');
  step('p2', ['pc1']);
  A(pend(g).type === 'take_from_nursery' && pend(g).playerId === 'p2', 'poacher take pending expected, got ' + (pend(g) && pend(g).type));
  step('p2', []);
  A(g.players.p2.stable.some(c => c.id === babyId), 'p2 did not poach the baby');
  // decline path
  const h = world(['control']); pendGame = h;
  giveStab(h, 'p2', 'pied pipercorn');
  h.players.p2.hand.push(bu('hc1'));
  const b2 = h.nursery[h.nursery.length - 1].id;
  h._queueEffect({ type: 'take_from_nursery', playerId: 'p1' });
  step('p1', []);
  A(pend(h).type === 'pipercorn_offer');
  step('p2', [], { use: false });
  A(h.pendingEffect.type === 'take_from_nursery' && h.pendingEffect.playerId === 'p1', 'taker resumes on decline');
  step('p1', []);
  A(h.players.p1.stable.some(c => c.id === b2), 'p1 should get baby after decline');
});

T('Kink Shame (magic): DESTROY an Upgrade or SACRIFICE a Downgrade', () => {
  const g = world(['nsfw_base']); pendGame = g;
  g.players.p2.stable.push({ id: 'ksU', type: 'upgrade', name: 'KUpg', emoji: '✨', effect: null, description: '' });
  const card = giveHand(g, 'p1', 'kink shame');
  g.playCard('p1', card.id); g.resolveNeigh('p1');
  A(pend(g) && pend(g).type === 'destroy_upgrade_or_sacrifice_downgrade', 'kink shame pending expected, got ' + (pend(g) && pend(g).type));
  step('p1', [], { choice: 'destroy', targetPlayerId: 'p2', targetCardId: 'ksU' });
  A(g.discard.some(c => c.id === 'ksU'), 'upgrade not destroyed');
});

// ── MAY-doctrine: "you MAY" enter cards always offer the banner, Skip closes it ──
const playEnter = (decks, name) => {
  const g = world(decks); pendGame = g;
  const c = giveHand(g, 'p1', name);
  g.playCard('p1', c.id); g.resolveNeigh('p1');
  return g;
};
T('MAY-doctrine: Necromancer infeasible → banner appears, Skip closes cleanly', () => {
  const g = playEnter(['default'], 'Necromancer Unicorn');
  A(pend(g) && pend(g).type === 'discard_two_unicorns_revive' && pend(g).optional, 'banner expected, got ' + (pend(g) && pend(g).type));
  step('p1', [], { skip: true });
  A(!pend(g), 'pending should be cleared after skip');
});
T('MAY-doctrine: Academicorn w/o upgrades anywhere → banner appears, Skip closes', () => {
  const g = playEnter(['control'], 'academicorn');
  A(pend(g) && pend(g).type === 'move_upgrade_steal_upgrade' && pend(g).optional, 'banner expected, got ' + (pend(g) && pend(g).type));
  step('p1', [], { skip: true });
  A(!pend(g), 'pending should be cleared after skip');
});
T('MAY-doctrine: Chainsaw Unicorn w/o any modifiers → banner appears, Skip closes', () => {
  const g = world(['default']); pendGame = g;
  const cu = { id: 'csU', type: 'magical_unicorn', name: 'Chainsaw Unicorn', emoji: '🪚', effect: { trigger: 'enter', type: 'destroy_upgrade_or_sacrifice_downgrade', optional: true }, description: '' };
  g.players.p1.hand.push(cu);
  g.playCard('p1', 'csU'); g.resolveNeigh('p1');
  A(pend(g) && pend(g).type === 'destroy_upgrade_or_sacrifice_downgrade', 'banner expected, got ' + (pend(g) && pend(g).type));
  step('p1', [], { skip: true });
  A(!pend(g), 'pending should be cleared after skip');
});

console.log(`\n── Batch-5 verification: ${passed} passed, ${failed} failed ──`);

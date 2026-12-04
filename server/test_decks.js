'use strict';

const fs = require('fs');
const path = require('path');
const { Game } = require('./game');
const { CARD_TYPES } = require('./cards');
const { EXPANSIONS, getExpansionCards } = require('./expansions');
const { BASE_DECK_META, buildBaseDeckCards, isDefaultBaseSelection } = require('./baseDecks');

let passes = 0;
let fails = 0;
function ok(cond, label, detail = '') {
  if (cond) {
    console.log('✅ ' + label);
    passes++;
  } else {
    console.log('❌ ' + label + (detail ? ' — ' + detail : ''));
    fails++;
  }
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cur = '';
  let inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"' && text[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') inQ = false;
      else cur += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ',') { row.push(cur); cur = ''; }
    else if (ch === '\r') {}
    else if (ch === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
    else cur += ch;
  }
  if (cur.length || row.length) { row.push(cur); rows.push(row); }
  return rows;
}

// Compute expected CSV totals per Base Deck
const csvRows = parseCsv(fs.readFileSync(path.join(__dirname, '..', 'art', 'unstable_unicorns_cards.csv'), 'utf8'));
const csvTotals = {};
for (let i = 1; i < csvRows.length; i++) {
  const [deck, deckType, cardType, name, , qty] = csvRows[i];
  if (deckType !== 'Base Deck') continue;
  if (String(cardType || '').trim().toLowerCase() === 'reference card') continue;
  if (!String(name || '').trim()) continue;
  csvTotals[deck] = (csvTotals[deck] || 0) + (parseInt(qty, 10) || 1);
}

console.log('── 1. Base Deck loading & exact CSV counts ──');
ok(BASE_DECK_META.length === 5, '5 Base Decks registered in BASE_DECK_META');
ok(isDefaultBaseSelection(['2nd_edition']) === true, '2nd_edition alone uses hardcoded default');
ok(isDefaultBaseSelection(['chaos']) === false, 'chaos does not use hardcoded default');

for (const meta of BASE_DECK_META) {
  const expectedQty = csvTotals[meta.csvName] || 0;
  ok(meta.cardCount === expectedQty, `${meta.csvName} metadata cardCount (${meta.cardCount}) matches CSV (${expectedQty})`);
  if (meta.id !== '2nd_edition') {
    const built = buildBaseDeckCards([meta.id]);
    const totalBuilt = built.deckCards.length + built.babyCards.length;
    ok(!built.usedHardcoded && totalBuilt === expectedQty, `${meta.csvName} built cards (${totalBuilt}) matches CSV (${expectedQty})`);
  }
}

// Multi-base combination
{
  const multi = buildBaseDeckCards(['control', 'chaos']);
  const expectedMulti = (csvTotals['Control Base Deck'] || 0) + (csvTotals['Chaos Base Deck'] || 0);
  ok(multi.deckCards.length + multi.babyCards.length === expectedMulti, `Multi-base [control, chaos] total (${multi.deckCards.length + multi.babyCards.length}) matches sum (${expectedMulti})`);
}

console.log('\n── 2. Expansion Packs + Base Deck combinations in Game ──');
const expIds = Object.keys(EXPANSIONS);
ok(expIds.length === 7, '7 Expansion Packs registered');

for (const expId of expIds) {
  const expCards = getExpansionCards([expId]);
  ok(expCards.length > 0, `Expansion ${expId} loads ${expCards.length} cards`);
}

// Test each non-default Base Deck paired with an Expansion Pack in a real Game
const pairings = [
  { baseDecks: ['control'], expansions: ['dragons'] },
  { baseDecks: ['chaos'], expansions: ['unicorns_of_legend'] },
  { baseDecks: ['nsfw_base'], expansions: ['nsfw'] },
  { baseDecks: ['diamond'], expansions: ['rainbow_apocalypse'] },
  { baseDecks: ['control', 'chaos'], expansions: ['adventures', 'christmas', 'nightmares'] },
];

for (const pair of pairings) {
  const g = new Game('TEST');
  g.addPlayer('p1', 'Alice', { isHost: true });
  g.addPlayer('p2', 'Bob', { isHost: false });
  g.updateSettings({ baseDecks: pair.baseDecks, expansions: pair.expansions });
  const startRes = g.startGame();
  ok(!startRes?.error, `Game starts with base=[${pair.baseDecks.join(',')}] + exp=[${pair.expansions.join(',')}]`);

  const baseBuilt = buildBaseDeckCards(pair.baseDecks);
  const expBuilt = getExpansionCards(pair.expansions);
  const expectedTotal = baseBuilt.deckCards.length + baseBuilt.babyCards.length + expBuilt.length;
  const actualTotal = g.deck.length + g.nursery.length + g.players.p1.hand.length + g.players.p2.hand.length + g.players.p1.stable.length + g.players.p2.stable.length;
  ok(actualTotal === expectedTotal, `Total cards in game (${actualTotal}) equals Base + Expansion (${expectedTotal})`);

  // Interactive turn simulation: draw, play a card, resolve neigh/effects, advance turn
  let simError = null;
  try {
    const pid = g.currentPlayer;
    if (g.phase === 'beginning' && g.pendingEffect) {
      g.resolvePendingEffect(g.pendingEffect.playerId, [], { skip: true });
    }
    if (g.phase === 'draw') g.drawCard(pid);
    if (g.phase === 'action') {
      const hand = g.players[pid].hand;
      const playable = hand.find((c) => c.type !== CARD_TYPES.INSTANT);
      if (playable) {
        const opp = g.playerOrder.find((id) => id !== pid);
        const oppCard = g.players[opp]?.stable?.[0]?.id || null;
        g.playCard(pid, playable.id, opp, oppCard);
        if (g.neighWindow) g.resolveNeigh(pid);
      } else {
        g.actionDrawCard(pid);
      }
    }
    // Resolve any pending effect safely (skip if optional, or pick first valid card)
    let guard = 0;
    while (g.pendingEffect && guard++ < 5) {
      const eff = g.pendingEffect;
      const ep = eff.playerId;
      const pickIds = [];
      if (eff.options?.length) pickIds.push(eff.options[0].id);
      else if (g.players[ep]?.hand?.length) pickIds.push(g.players[ep].hand[0].id);
      else if (g.players[ep]?.stable?.length) pickIds.push(g.players[ep].stable[0].id);
      g.resolvePendingEffect(ep, pickIds, { skip: !!eff.optional });
    }
  } catch (err) {
    simError = err.message;
  }
  ok(!simError, `Interactive play/effect simulation succeeded for [${pair.baseDecks.join(',')}] + [${pair.expansions.join(',')}]`, simError || '');
}

console.log(`\n── Results: ${passes} passed, ${fails} failed ──`);
process.exit(fails ? 1 : 0);


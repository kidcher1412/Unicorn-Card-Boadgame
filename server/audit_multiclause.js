'use strict';
// audit_multiclause.js — find alternate-base-deck cards whose description has a
// SECOND action clause that the heuristic-inferred single effect does not cover.
const { SOURCES } = require('./simulate_all_cards.js');

const VERBS = [
  ['DESTROY', /\bdestroy\b/], ['SACRIFICE', /\bsacrifice\b/], ['STEAL', /\bsteal\b/],
  ['DRAW', /\bdraw\b/], ['DISCARD', /\bdiscard\b/], ['SEARCH', /search the deck/],
  ['BRING_DISCARD', /from the discard pile/], ['RETURN_HAND', /return .* to (their|the) .*hand/],
  ['NURSERY', /nursery/], ['SHUFFLE', /shuffle/], ['SKIP', /skip/], ['NEIGH', /\bneigh\b/],
  ['MOVE', /\bmove\b/], ['EXTRA_TURN', /another turn|extra turn/],
];
// effect-type tokens that prove an engine effect exists for a clause
function coveredVerbs(eff) {
  const s = JSON.stringify(eff || {}).toLowerCase();
  const out = new Set();
  if (/destroy|_destro/.test(s)) out.add('DESTROY');
  if (/sacrifice/.test(s)) out.add('SACRIFICE');
  if (/steal|pull_random|sd_unicorns/.test(s)) out.add('STEAL');
  if (/\bdraw|draw_|_draw|"type":"draw"/.test(s)) out.add('DRAW');
  if (/discard/.test(s)) out.add('DISCARD');
  if (/search_deck|search/.test(s)) out.add('SEARCH');
  if (/from_discard|revive/.test(s)) out.add('BRING_DISCARD');
  if (/return/.test(s)) out.add('RETURN_HAND');
  if (/nursery/.test(s)) out.add('NURSERY');
  if (/shuffle/.test(s)) out.add('SHUFFLE');
  if (/skip/.test(s)) out.add('SKIP');
  if (/neigh/.test(s)) out.add('NEIGH');
  if (/move|transfer|trade/.test(s)) out.add('MOVE');
  if (/extra_turn|another_turn|take_another/.test(s)) out.add('EXTRA_TURN');
  return out;
}

const flagged = [];
for (const src of SOURCES) {
  if (src.key === 'default') continue; // 2nd-edition cards are hand-authored
  for (const card of src.pool) {
    const e = card.effect;
    if (!e || e.type === 'none') continue;
    const desc = (card.description || '').toLowerCase();
    // count independent action clauses
    const verbs = VERBS.filter(([, re]) => re.test(desc)).map(([k]) => k);
    if (verbs.length < 2) continue;
    const cov = coveredVerbs(e);
    const missing = verbs.filter(v => !cov.has(v) && !['SHUFFLE', 'NEIGH'].includes(v));
    if (missing.length) {
      flagged.push({ deck: src.key, name: card.name, missing, desc: card.description, eff: JSON.stringify(e) });
    }
  }
}
console.log(`${flagged.length} candidate multi-clause cards with possibly-missing clauses:\n`);
for (const f of flagged) {
  console.log(`[${f.deck}] ${f.name}`);
  console.log(`   missing: ${f.missing.join(', ')}`);
  console.log(`   desc: ${f.desc}`);
  console.log(`   eff:  ${f.eff}\n`);
}

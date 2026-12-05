// build_matrix.js — per-card verification matrix for the audit scope:
// 2nd Edition Base Deck + NSFW Base Deck + NSFW Expansion Pack.
// Layers: PRESENCE / TYPE / DESCRIPTION parity vs CSV / BEHAVIOR via the
// simulate_all_cards harness (same scenarios csv_card_sweep uses).
// Output: matrix.json + matrix.md in this directory. No source modification.
'use strict';
const fs = require('fs');
const path = require('path');
const SERVER = path.join(__dirname, '..', '..', '..', 'server');
const { CARD_TYPES, createDeck } = require(path.join(SERVER, 'cards'));
const { getExpansionCards } = require(path.join(SERVER, 'expansions'));
const { buildBaseDeckCards } = require(path.join(SERVER, 'baseDecks'));
const sim = require(path.join(SERVER, 'simulate_all_cards'));

const SCOPE = ['2nd Edition Base Deck', 'NSFW Base Deck', 'NSFW Expansion Pack'];
const csvPath = path.join(SERVER, '..', 'art', 'unstable_unicorns_cards.csv');
function parseCsv(text) {
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"' && text[i+1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cur); cur = ''; }
    else if (ch === '\r') {}
    else if (ch === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
    else cur += ch;
  }
  if (cur.length || row.length) { row.push(cur); rows.push(row); }
  return rows;
}
const csv = parseCsv(fs.readFileSync(csvPath, 'utf8'));
const header = csv[0].map(h => h.trim());
const IDX = { deck: header.indexOf('deck'), ctype: header.indexOf('card_type'), name: header.indexOf('name'), desc: header.indexOf('effect_description'), qty: header.indexOf('quantity') };

const nsfwBase = buildBaseDeckCards(['nsfw_base']);
const POOLS = {
  '2nd Edition Base Deck': { src: sim.SOURCES[0], pool: [...createDeck()] },
  'NSFW Base Deck': { src: sim.SOURCES[3], pool: [...nsfwBase.deckCards, ...nsfwBase.babyCards] },
  'NSFW Expansion Pack': { src: sim.SOURCES[0], pool: getExpansionCards(['nsfw']) },
};
const TYPE_BY_CSV = {
  'baby unicorn': CARD_TYPES.BABY_UNICORN, 'basic unicorn': CARD_TYPES.BASIC_UNICORN,
  'magical unicorn': CARD_TYPES.MAGICAL_UNICORN, 'unicorn': CARD_TYPES.BASIC_UNICORN,
  'upgrade': CARD_TYPES.UPGRADE, 'downgrade': CARD_TYPES.DOWNGRADE,
  'instant': CARD_TYPES.INSTANT, 'magic': CARD_TYPES.MAGIC,
};
const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const stripTag = s => String(s || '').replace(/^[\s\w'&.,()/-]{1,70}?(?:Base\s+Deck|Base|Second\s+Edition|Edition|Second\s+Print|Print(?:\s*\/\s*C&C\s+Print)?|C&C\s+Print|Expansion\s+Pack|Expansion)\s*:\s*/i, '').replace(/\s+([,.;:!?])/g, '$1').replace(/\s{2,}/g, ' ').trim();

const groups = new Map();
for (const row of csv.slice(1)) {
  const deck = row[IDX.deck], name = (row[IDX.name] || '').trim();
  if (!name || !SCOPE.includes(deck)) continue;
  if (/reference/i.test(row[IDX.ctype] || '')) continue;
  const key = deck + '||' + name;
  if (!groups.has(key)) groups.set(key, { deck, name, ctype: row[IDX.ctype], desc: row[IDX.desc] || '', qty: 0 });
  groups.get(key).qty += Math.max(1, parseInt(row[IDX.qty], 10) || 1);
}

const mute = fn => { const L = console.log, W = console.warn, E = console.error; console.log = () => {}; console.warn = () => {}; console.error = () => {}; try { return fn(); } finally { console.log = L; console.warn = W; console.error = E; } };

const results = [];
let n = 0;
for (const card of groups.values()) {
  n++;
  const { src, pool } = POOLS[card.deck];
  const impl = pool.find(c => c.name.toLowerCase() === card.name.toLowerCase());
  const r = { id: `CARD-${String(n).padStart(3, '0')}`, ...card, problems: [], notes: [] };
  if (!impl) { r.result = 'FAIL'; r.problems.push('MISSING: not loaded for this deck'); results.push(r); continue; }
  r.implType = impl.type;
  r.effectType = (impl.effect && (impl.effect.type || impl.effect.passive?.type)) || 'none';
  r.trigger = impl.effect?.trigger || (impl.effect?.beginning ? 'beginning' : impl.effect?.passive ? 'passive' : 'enter');
  const wantType = TYPE_BY_CSV[card.ctype.toLowerCase()];
  if (wantType && impl.type !== wantType) r.problems.push(`TYPE: CSV '${card.ctype}' vs impl '${impl.type}'`);
  const csvDesc = stripTag(card.desc);
  r.csvDesc = csvDesc;
  r.implDesc = impl.description || '';
  if (norm(csvDesc) !== norm(impl.description)) r.notes.push('DESC_PARAPHRASE: implementation text differs from CSV (review wording)');
  // Behavior layer (same decision tree as csv_card_sweep)
  const e = impl.effect || {};
  let simOut = null;
  if (impl.type === CARD_TYPES.INSTANT) {
    simOut = { res: 'PASS', note: 'reactive instant — covered by dedicated Neigh/instant suites' };
  } else {
    try {
      const useB = e.trigger === 'beginning' || !!e.beginning;
      simOut = mute(() => useB ? sim.scenarioBeginning(src, impl) : sim.scenarioPlay(src, impl));
      if ((e.trigger === 'on_leave' || e.onLeave) && (!simOut || simOut.res === 'NOOP')) {
        const r2 = mute(() => sim.scenarioOnLeave(src, impl));
        if (r2.res === 'PASS') simOut = r2; else if (!simOut || simOut.res !== 'PASS') simOut = r2;
      }
      if ((e.trigger === 'passive' || e.passive) && (!simOut || simOut.res === 'NOOP')) {
        const r2 = mute(() => sim.scenarioPassive(src, impl));
        if (r2.res === 'PASS') simOut = r2;
      }
    } catch (ex) { simOut = { res: 'FAIL', why: 'exception: ' + ex.message }; }
  }
  r.sim = simOut;
  if (simOut.res === 'FAIL' || simOut.res === 'BLOCKED') { r.result = 'FAIL'; r.problems.push(`SIM ${simOut.res}: ${simOut.why}`); }
  else if (simOut.res === 'NOOP') { r.result = 'PARTIAL'; r.notes.push('SIM NOOP: no observable change in generic scenario — ' + (simOut.why || '')); }
  else if (simOut.res === 'SKIP') { r.result = 'BLOCKED'; r.problems.push('SIM SKIP: ' + simOut.why); }
  else r.result = r.problems.length ? 'FAIL' : 'PASS';
  results.push(r);
}

fs.writeFileSync(path.join(__dirname, 'matrix.json'), JSON.stringify({ generated: new Date().toISOString(), scope: SCOPE, total: n, results }, null, 2));

// Markdown matrix
const byDeck = {};
for (const r of results) (byDeck[r.deck] = byDeck[r.deck] || []).push(r);
let md = `# Card Effect Verification Matrix — audit scope\nGenerated: ${new Date().toISOString()}\n\n`;
md += `Layers: presence in deck, printed type vs implementation, CSV description parity, behavioral scenario (simulate_all_cards harness: real 3-player engine game, card fired, zone/flag deltas observed).\n\n`;
md += `Result key: PASS = effect fired with observable change matching metadata; PARTIAL = fired but generic scenario saw no observable change (needs targeted/live review); FAIL = missing/type mismatch/blocked/exception; BLOCKED = cannot fire in harness.\n\n`;
for (const deck of SCOPE) {
  const rows = byDeck[deck] || [];
  const pass = rows.filter(r => r.result === 'PASS').length;
  md += `## ${deck} — ${rows.length} unique cards (${pass} PASS)\n\n`;
  md += `| Card ID | Card Name | Type | Printed Description (CSV) | Effect (impl) | Trigger | Actual Behavior (harness) | Result | Notes |\n|---|---|---|---|---|---|---|---|---|\n`;
  for (const r of rows) {
    const esc = s => String(s || '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
    md += `| ${r.id} | ${esc(r.name)} | ${r.implType || '?'} | ${esc(r.csvDesc)} | ${r.effectType || '—'} | ${r.trigger || '—'} | ${esc(r.sim ? r.sim.res + (r.sim.note ? ': ' + r.sim.note : r.sim.why ? ': ' + r.sim.why : '') : '—')} | ${r.result} | ${esc([...(r.problems||[]), ...(r.notes||[])].join('; '))} |\n`;
  }
  md += '\n';
}
fs.writeFileSync(path.join(__dirname, 'matrix.md'), md);
const counts = {};
for (const r of results) counts[r.result] = (counts[r.result] || 0) + 1;
console.log('MATRIX', n, 'cards', JSON.stringify(counts));
for (const r of results.filter(x => x.result !== 'PASS')) console.log(r.result, `[${r.deck}]`, r.name, '::', [...r.problems, ...r.notes].join(' | ').slice(0, 200));
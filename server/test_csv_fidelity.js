/*
 * test_csv_fidelity.js — permanent guard for art/unstable_unicorns_cards.csv
 * (source of truth) vs the cards the game ACTUALLY loads, across ALL decks:
 *
 *   • quantity per deck, exact match (duplicated CSV rows summed);
 *   • printed card TYPE (the CSV wins — e.g. Putting on a Show is an Upgrade,
 *     even though a same-named card exists in another set);
 *   • no deck row missing from code, no code card absent from the CSV;
 *   • EFFECT PRESENCE: any CSV row whose rules text describes something must
 *     load with a non-null effect (Trojan Unicorn / Unicorn Bribe / Sticky
 *     Situation were exactly the cards this class of bug let slip through);
 *   • DESCRIPTION: alternate base decks (Control / Chaos / NSFW Base / Diamond)
 *     load the CSV text VERBATIM (baseDecks.js deliberately prefers the CSV);
 *     the 2nd Edition + expansion pools are hand-authored paraphrases, which is
 *     accepted house style (Neigh preamble etc.), so there we only require a
 *     non-empty description and report similarity instead of failing.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { createDeck } = require('./cards.js');
const { EXPANSIONS } = require('./expansions.js');
const { buildBaseDeckCards } = require('./baseDecks.js');

let pass = 0, fail = 0;
const okLog = m => { pass++; console.log(`✅ ${m}`); };
const badLog = m => { fail++; console.log(`❌ ${m}`); process.exitCode = 1; };

const CSV = path.join(__dirname, '..', 'art', 'unstable_unicorns_cards.csv');

function parseCsv(text) {
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; }
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cur); cur = '';
      if (row.some(x => x !== '')) rows.push(row);
      row = [];
    } else cur += c;
  }
  if (cur !== '' || row.length) { row.push(cur); if (row.some(x => x !== '')) rows.push(row); }
  return rows;
}

const TYPE_MAP = {
  'baby unicorn': 'baby_unicorn', 'baby unicorn card': 'baby_unicorn',
  'basic unicorn': 'basic_unicorn',
  'magical unicorn': 'magical_unicorn', 'ultimate unicorn': 'magical_unicorn', 'diamond unicorn': 'magical_unicorn',
  'magic': 'magic', 'magic card': 'magic',
  'instant': 'instant', 'instant card': 'instant',
  'upgrade': 'upgrade', 'upgrade card': 'upgrade',
  'downgrade': 'downgrade', 'downgrade card': 'downgrade',
  'reference card': null,
};

function norm(s) {
  return String(s || '')
    .replace(/[’‘]/g, "'").replace(/[“”]/g, '"')
    .toLowerCase()
    .replace(/\(a\)|\(b\)/g, ' ')
    .replace(/[^a-z0-9' ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
// strip provenance prefixes the CSV prints before the rules text ("NSFW Base :",
// "C&C Print Second Edition :") — same cleaning baseDecks.js applies at load.
function stripTag(desc) {
  return String(desc || '')
    .replace(/^[\s\w'&.,()\/-]{1,70}?(?:Base\s+Deck|Base|Second\s+Edition|Edition|Second\s+Print|Print(?:\s*\/\s*C&C\s+Print)?|C&C\s+Print)\s*:\s*/i, '')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

const codeByDeck = {};
codeByDeck['2nd Edition Base Deck'] = createDeck();
const EXP_CSV = { dragons: 'Dragons Expansion Pack', unicorns_of_legend: 'Unicorns of Legend Expansion Pack',
  rainbow_apocalypse: 'Rainbow Apocalypse Expansion Pack', adventures: 'Adventures Expansion Pack',
  nsfw: 'NSFW Expansion Pack', christmas: 'Christmas Expansion Pack', nightmares: 'Nightmares Expansion Pack' };
for (const [id, e] of Object.entries(EXPANSIONS)) codeByDeck[EXP_CSV[id] || '??' + id] = e.cards();
const BASE_CSV = { 'Control Base Deck': 'control', 'Chaos Base Deck': 'chaos', 'NSFW Base Deck': 'nsfw_base', 'Unstable Unicorns Diamond Edition': 'diamond' };
// baseDecks.js deliberately takes the TYPE and description from the CSV row, so for those
// decks the authoring source that could go stale is baseDeckEffects.js — check THAT table
// too (this test caught "Putting on a Show" being authored as a Magical Unicorn although
// the printed card is an Upgrade).
const { BASE_EFFECT_OVERRIDES } = require('./baseDeckEffects.js');
const OVERRIDE_TYPE = {};
for (const [k, ov] of Object.entries(BASE_EFFECT_OVERRIDES)) OVERRIDE_TYPE[norm(k)] = ov.type;
for (const [csvName, id] of Object.entries(BASE_CSV)) {
  const built = buildBaseDeckCards([id]);
  codeByDeck[csvName] = [...built.deckCards, ...built.babyCards].map(c => ({ ...c, _ovType: OVERRIDE_TYPE[norm(c.name)] }));
}
const PARAPHRASE_OK = new Set(['2nd Edition Base Deck', ...Object.values(EXP_CSV)]);

const rows = parseCsv(fs.readFileSync(CSV, 'utf8'));
const csvByDeck = {};
for (let i = 1; i < rows.length; i++) {
  const [deck, , rawType, name, desc, qty] = rows[i];
  (csvByDeck[deck] = csvByDeck[deck] || []).push({ rawType, name: name.trim(), desc, qty: parseInt(qty, 10) || 1 });
}

let checked = 0;
const checkedQty = new Set();
const problems = { qty: [], type: [], missing: [], extra: [], effect: [], desc: [] };
for (const [deck, crows] of Object.entries(csvByDeck)) {
  const code = codeByDeck[deck];
  if (!code) { problems.missing.push(`NO CODE DECK FOR "${deck}"`); continue; }
  const byName = new Map(), codeCount = new Map();
  for (const c of code) {
    const k = norm(c.name);
    if (!byName.has(k)) byName.set(k, c);
    codeCount.set(k, (codeCount.get(k) || 0) + 1);
  }
  const seen = new Set();
  for (const r of crows) {
    const tt = String(r.rawType || '').trim().toLowerCase();
    if (!(tt in TYPE_MAP)) { problems.type.push(`${deck} :: ${r.name} :: UNKNOWN CSV TYPE "${r.rawType}"`); continue; }
    if (TYPE_MAP[tt] === null) continue; // Reference card — not a playable card
    const want = TYPE_MAP[tt];
    const c = byName.get(norm(r.name));
    if (!c) { problems.missing.push(`${deck} :: ${r.name}`); continue; }
    seen.add(norm(r.name));
    checked++;
    const csvTotal = crows.filter(x => norm(x.name) === norm(r.name)).reduce((s, x) => s + x.qty, 0);
    const key = deck + '||' + norm(r.name);
    if (!checkedQty.has(key)) {
      checkedQty.add(key);
      const n = codeCount.get(norm(r.name)) || 0;
      if (n !== csvTotal) problems.qty.push(`${deck} :: ${r.name} :: CSV qty total=${csvTotal} vs code copies=${n}`);
    }
    if (c.type !== want) problems.type.push(`${deck} :: ${r.name} :: CSV=${r.rawType} (${want}) vs CODE=${c.type}`);
    if (c._ovType && c._ovType !== want) problems.type.push(`${deck} :: ${r.name} :: CSV=${want} vs BASE_EFFECT_OVERRIDES type=${c._ovType}`);
    const cleaned = norm(stripTag(r.desc));
    if (cleaned.length > 3 && !c.effect && want !== 'basic_unicorn' && want !== 'baby_unicorn') {
      problems.effect.push(`${deck} :: ${r.name} :: CSV text "${r.desc.slice(0, 60)}…" loads with NO effect`);
    }
    if (PARAPHRASE_OK.has(deck)) {
      if (cleaned.length > 3 && !norm(c.description)) problems.desc.push(`${deck} :: ${r.name} :: code has NO description`);
    } else if (cleaned.length > 3 && norm(c.description) !== cleaned) {
      problems.desc.push(`${deck} :: ${r.name} ::\n     CSV : ${cleaned}\n     CODE: ${norm(c.description)}`);
    }
  }
  for (const k of byName.keys()) if (!seen.has(k)) problems.extra.push(`${deck} :: ${byName.get(k).name} (${byName.get(k).type})`);
}

console.log(`CSV fidelity: ${checked} deck rows checked across ${Object.keys(csvByDeck).length} decks`);
for (const [kind, list] of Object.entries(problems)) {
  if (list.length === 0) okLog(`${kind}: clean (${list.length})`);
  else { badLog(`${kind}: ${list.length} problem(s)`); list.forEach(m => console.log('   • ' + m)); }
}
console.log(`\n── Results: ${pass} passed, ${fail} failed ──`);
process.exit(fail > 0 ? 1 : 0);

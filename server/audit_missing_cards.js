// audit_missing_cards.js — cross-check CSV vs hardcoded cards
const fs = require('fs');
const path = require('path');
const { createDeck, CARD_TYPES } = require('./cards');
const { EXPANSIONS, getExpansionCards } = require('./expansions');

function parseCsv(text) {
  const rows = []; let row = []; let cur = ''; let inQ = false;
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
  if (cur.length > 0 || row.length > 0) { row.push(cur); rows.push(row); }
  return rows;
}

const rows = parseCsv(fs.readFileSync(path.resolve(__dirname, '..', 'art', 'unstable_unicorns_cards.csv'), 'utf8'));

// known hardcoded cards by lowercase name
const known = new Map();
for (const c of createDeck()) if (!known.has(c.name.toLowerCase())) known.set(c.name.toLowerCase(), { src: 'cards.js(base 2nd)', card: c });
for (const [id, exp] of Object.entries(EXPANSIONS)) {
  for (const c of exp.cards()) {
    const k = c.name.toLowerCase();
    if (!known.has(k)) known.set(k, { src: `expansions.js(${id})`, card: c });
  }
}

const noEffectTypes = new Set([CARD_TYPES.BABY_UNICORN, CARD_TYPES.BASIC_UNICORN]);
const csvTypeToCardType = t => {
  const s = String(t || '').trim().toLowerCase();
  if (s === 'baby unicorn' || s === 'baby unicorn card') return CARD_TYPES.BABY_UNICORN;
  if (s === 'basic unicorn') return CARD_TYPES.BASIC_UNICORN;
  if (s === 'magical unicorn' || s === 'ultimate unicorn' || s === 'diamond unicorn') return CARD_TYPES.MAGICAL_UNICORN;
  if (s === 'magic' || s === 'magic card') return CARD_TYPES.MAGIC;
  if (s === 'instant' || s === 'instant card') return CARD_TYPES.INSTANT;
  if (s === 'upgrade' || s === 'upgrade card') return CARD_TYPES.UPGRADE;
  if (s === 'downgrade' || s === 'downgrade card') return CARD_TYPES.DOWNGRADE;
  return 'unknown:' + s;
};

const report = {
  missingExpansion: [],   // expansion-pack card with no hardcoded def at all
  missingBase: [],        // base-deck card not hardcoded (relies on inference)
  hardcodedNullEffect: [],// hardcoded but effect null while description suggests an effect
  okCount: 0,
};

const seen = new Set();
for (let i = 1; i < rows.length; i++) {
  const [deck, deckType, rawCardType, rawName, rawDesc, rawQty] = rows[i];
  const name = String(rawName || '').trim();
  const desc = String(rawDesc || '').trim();
  if (!name) continue;
  const key = deck + '|' + name;
  if (seen.has(key)) continue; seen.add(key);
  const mappedType = csvTypeToCardType(rawCardType);
  if (String(rawCardType).toLowerCase().includes('reference')) continue;

  const k = name.toLowerCase();
  if (known.has(k)) {
    const { src, card } = known.get(k);
    const hasEffect = card.effect && Object.keys(card.effect).length > 0;
    if (!hasEffect && !noEffectTypes.has(card.type) && desc) {
      report.hardcodedNullEffect.push({ deck, name, src, cardType: card.type, desc });
    } else report.okCount++;
  } else {
    const entry = { deck, deckType, name, cardType: mappedType, qty: rawQty, desc: desc.slice(0, 160) };
    if (deckType === 'Expansion') report.missingExpansion.push(entry);
    else report.missingBase.push(entry);
  }
}

const out = {
  summary: {
    csvRows: rows.length - 1,
    uniqueDeckCards: seen.size,
    ok: report.okCount,
    missingExpansion: report.missingExpansion.length,
    missingBase: report.missingBase.length,
    hardcodedNullEffect: report.hardcodedNullEffect.length,
  },
  ...report,
};
console.log(JSON.stringify(out, null, 1));

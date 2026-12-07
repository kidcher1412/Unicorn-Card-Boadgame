const fs = require('fs');
const path = require('path');
const { CARD_TYPES, EFFECTS, createDeck, createBabyUnicornDeck } = require('./cards');
const { EXPANSIONS } = require('./expansions');
const { BASE_EFFECT_OVERRIDES } = require('./baseDeckEffects');

const CSV_PATH = path.resolve(__dirname, '..', 'art', 'unstable_unicorns_cards.csv');

const BASE_DECK_DEFS = [
  { id: '2nd_edition', csvName: '2nd Edition Base Deck',             name: '🦄 2nd Edition Base Deck',             color: '#b44fff', ageRating: '14+', adult: false, isDefault: true },
  { id: 'control',     csvName: 'Control Base Deck',                 name: '🛡️ Control Base Deck',                 color: '#4fb8ff', ageRating: '14+', adult: false, isDefault: false },
  { id: 'chaos',       csvName: 'Chaos Base Deck',                   name: '🔥 Chaos Base Deck',                   color: '#ff9a3c', ageRating: '14+', adult: false, isDefault: false },
  { id: 'nsfw_base',   csvName: 'NSFW Base Deck',                    name: '🔞 NSFW Base Deck',                    color: '#ff4fa3', ageRating: '18+', adult: true,  isDefault: false },
  { id: 'diamond',     csvName: 'Unstable Unicorns Diamond Edition', name: '💎 Diamond Edition Base Deck',         color: '#4fffa0', ageRating: '14+', adult: false, isDefault: false },
];

const TYPE_EMOJI = {
  [CARD_TYPES.BABY_UNICORN]:    '🐴',
  [CARD_TYPES.BASIC_UNICORN]:   '🌈',
  [CARD_TYPES.MAGICAL_UNICORN]: '🦄',
  [CARD_TYPES.MAGIC]:           '🪄',
  [CARD_TYPES.INSTANT]:         '🙅',
  [CARD_TYPES.UPGRADE]:         '✨',
  [CARD_TYPES.DOWNGRADE]:       '💣',
};

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cur = '';
  let inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"' && text[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQ = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQ = true;
    } else if (ch === ',') {
      row.push(cur);
      cur = '';
    } else if (ch === '\r') {
      // ignore CR
    } else if (ch === '\n') {
      row.push(cur);
      rows.push(row);
      row = [];
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.length > 0 || row.length > 0) {
    row.push(cur);
    rows.push(row);
  }
  return rows;
}

function mapCsvCardType(rawType) {
  const t = String(rawType || '').trim().toLowerCase();
  if (t === 'reference card') return null;
  if (t === 'baby unicorn' || t === 'baby unicorn card') return CARD_TYPES.BABY_UNICORN;
  if (t === 'basic unicorn') return CARD_TYPES.BASIC_UNICORN;
  if (t === 'magical unicorn' || t === 'ultimate unicorn' || t === 'diamond unicorn') return CARD_TYPES.MAGICAL_UNICORN;
  if (t === 'magic' || t === 'magic card') return CARD_TYPES.MAGIC;
  if (t === 'instant' || t === 'instant card') return CARD_TYPES.INSTANT;
  if (t === 'upgrade' || t === 'upgrade card') return CARD_TYPES.UPGRADE;
  if (t === 'downgrade' || t === 'downgrade card') return CARD_TYPES.DOWNGRADE;
  return null;
}

function cleanDescription(desc) {
  return String(desc || '')
    // Leading provenance tags from the CSV, e.g. "C&C Print Second Edition :",
    // "NSFW Base :", "Chaos Base Deck :" — printing artifacts, not card text.
    .replace(/^[\s\w'&.,()\/-]{1,70}?(?:Base\s+Deck|Base|Second\s+Edition|Edition|Second\s+Print|Print(?:\s*\/\s*C&C\s+Print)?|C&C\s+Print)\s*:\s*/i, '')
    .trim()
    // CSV spacing noise: "Stable , you" / "turn ." → "Stable, you" / "turn."
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/\s{2,}/g, ' ');
}

function inferEffectFromDescription(type, name, rawDesc) {
  const desc = cleanDescription(rawDesc);
  const low = desc.toLowerCase();

  if (type === CARD_TYPES.BABY_UNICORN || type === CARD_TYPES.BASIC_UNICORN) return null;
  if (type === CARD_TYPES.INSTANT) {
    if (low.includes('remove') && low.includes('from the game')) {
      return { type: 'neigh_remove_from_game' };
    }
    return { type: EFFECTS.NEIGH };
  }

  // Passive effects
  if (low.includes('counts for 2 unicorns') || low.includes('count for 2 unicorns')) {
    return { trigger: 'passive', type: EFFECTS.COUNT_AS_TWO };
  }
  if (low.includes('cards you play cannot be neigh')) {
    return { trigger: 'passive', type: 'cards_cannot_be_neighed' };
  }
  if (low.includes('cannot play any neigh') || low.includes('cannot play neigh')) {
    return { trigger: 'passive', type: 'cannot_play_neigh' };
  }
  if (low.includes('hand must be visible')) {
    return { trigger: 'passive', type: 'hand_visible' };
  }
  if (low.includes('cannot be destroyed by magic')) {
    return { trigger: 'passive', type: 'protect_from_magic' };
  }
  if (low.includes('your unicorn cards cannot be destroyed')) {
    return { trigger: 'passive', type: 'unicorns_cannot_be_destroyed' };
  }
  if (low.includes('considered pandas')) {
    return { trigger: 'passive', type: 'unicorns_are_pandas' };
  }

  // Triggered / Magic effects
  const isBeginning = low.includes('at the beginning of your turn');
  const isEnter = low.includes('when this card enters your stable');
  const trigger = isBeginning ? 'beginning' : (isEnter ? 'enter' : undefined);
  const optional = low.includes('you may');

  const wrap = (obj) => {
    const out = { ...obj };
    if (trigger && !out.trigger) out.trigger = trigger;
    if (optional && out.optional === undefined) out.optional = true;
    return out;
  };

  if (low.includes('trade hands')) return wrap({ type: EFFECTS.TRADE_HANDS });
  if (low.includes('skip') && low.includes('next turn')) return wrap({ type: EFFECTS.SKIP_TURN });
  if (low.includes('take another turn') || low.includes('extra turn')) return wrap({ type: EFFECTS.EXTRA_TURN });

  if (low.includes('discard') && low.includes('baby unicorn') && low.includes('nursery into your stable')) {
    return wrap({ type: 'discard_then_nursery', amount: 1 });
  }
  if (low.includes('from the nursery into your stable')) {
    return wrap({ type: EFFECTS.NURSERY });
  }
  // Unicorn Cuckold: "Each time a Unicorn card in your Stable is stolen, you MAY add a card
  // from the discard pile to your hand." — a REACTIVE theft trigger, not a play-time pickup.
  if (low.includes('each time') && low.includes('stolen') && low.includes('from the discard pile')) {
    return wrap({ type: EFFECTS.FROM_DISCARD, addToHand: true, trigger: 'on_stolen' });
  }
  if (low.includes('from the discard pile into your stable')) {
    return wrap({ type: EFFECTS.FROM_DISCARD, intoStable: true, addToHand: false });
  }
  if (low.includes('from the discard pile') && low.includes('to your hand')) {
    return wrap({ type: EFFECTS.FROM_DISCARD, addToHand: true });
  }
  if (low.includes('search the deck') && low.includes('to your hand')) {
    return wrap({ type: EFFECTS.SEARCH_DECK, addToHand: true });
  }
  if (low.includes('steal a unicorn')) {
    return wrap({ type: EFFECTS.STEAL, targetType: 'unicorn' });
  }
  if (low.includes('steal an upgrade') || low.includes('steal a upgrade')) {
    return wrap({ type: EFFECTS.STEAL, targetType: 'upgrade' });
  }
  if (low.includes('destroy a unicorn')) {
    return wrap({ type: EFFECTS.DESTROY, targetType: 'unicorn' });
  }
  if (low.includes('destroy an upgrade') || low.includes('destroy a card')) {
    return wrap({ type: EFFECTS.DESTROY });
  }
  if (low.includes('return a card') && low.includes('to their hand')) {
    return wrap({ type: EFFECTS.RETURN_TO_HAND });
  }
  if (low.includes('each player') && low.includes('must discard')) {
    return wrap({ type: EFFECTS.ALL_DISCARD, amount: 1 });
  }
  if (low.includes('each player') && low.includes('must sacrifice')) {
    return wrap({ type: EFFECTS.ALL_SACRIFICE });
  }
  if (low.includes('draw 2 cards and discard')) {
    return wrap({ type: 'draw_discard', draw: 2, discard: 1 });
  }
  if (low.includes('draw 3 cards and discard')) {
    return wrap({ type: 'draw_discard', draw: 3, discard: 1 });
  }
  const drawMatch = low.match(/draw (\d+|a) card/);
  if (drawMatch && !low.includes('discard')) {
    const amt = drawMatch[1] === 'a' ? 1 : parseInt(drawMatch[1], 10) || 1;
    return wrap({ type: EFFECTS.DRAW, amount: amt });
  }
  if (low.includes('force another player to discard')) {
    return wrap({ type: 'force_discard', amount: 1 });
  }
  if (low.includes('discard a card') && !low.includes('each player')) {
    return wrap({ type: EFFECTS.DISCARD, amount: 1 });
  }
  if (low.includes('sacrifice a unicorn') || low.includes('sacrifice a card')) {
    return wrap({ type: EFFECTS.SACRIFICE });
  }

  return type === CARD_TYPES.MAGIC ? { type: 'none' } : null;
}

let _cachedData = null;

function loadCsvBaseData() {
  if (_cachedData) return _cachedData;

  const knownCards = new Map();
  for (const c of createDeck()) {
    const k = c.name.toLowerCase();
    if (!knownCards.has(k)) knownCards.set(k, c);
  }
  for (const exp of Object.values(EXPANSIONS)) {
    for (const c of exp.cards()) {
      const k = c.name.toLowerCase();
      if (!knownCards.has(k)) knownCards.set(k, c);
    }
  }
  // Hand-authored effects for alternate base-deck cards (Control/Chaos/NSFW base),
  // preferred over the inferEffectFromDescription heuristic below. They are keyed by
  // lowercase name, so they carry no display casing — the CSV row's own name wins.
  for (const [k, ov] of Object.entries(BASE_EFFECT_OVERRIDES)) {
    if (!knownCards.has(k)) knownCards.set(k, { name: k, fromOverride: true, ...ov });
  }

  const byId = new Map();
  const byCsvName = new Map();
  for (const def of BASE_DECK_DEFS) {
    const bucket = { ...def, rows: [], cardCount: 0, uniqueCount: 0 };
    byId.set(def.id, bucket);
    byCsvName.set(def.csvName, bucket);
  }

  try {
    const text = fs.readFileSync(CSV_PATH, 'utf8');
    const rows = parseCsv(text);
    for (let i = 1; i < rows.length; i++) {
      const [deckName, deckType, rawCardType, rawName, rawDesc, rawQty] = rows[i];
      if (deckType !== 'Base Deck') continue;
      const bucket = byCsvName.get(deckName);
      if (!bucket) continue;
      const mappedType = mapCsvCardType(rawCardType);
      if (!mappedType) continue;
      const name = String(rawName || '').trim();
      if (!name) continue;
      const qty = Math.max(1, parseInt(rawQty, 10) || 1);
      const known = knownCards.get(name.toLowerCase()) || null;
      const cleanedDesc = cleanDescription(rawDesc);
      const cardDef = {
        // The CSV is authoritative for the printed type and rules text of each
        // alternate base deck: a card that also exists in another set (knownCards)
        // must not silently inherit that set's type or paraphrased description.
        type: mappedType,
        name: known && !known.fromOverride ? known.name : name,
        effect: known ? known.effect : inferEffectFromDescription(mappedType, name, cleanedDesc),
        description: cleanedDesc || known?.description || '',
        emoji: known?.emoji || TYPE_EMOJI[mappedType] || '🦄',
        qty,
        baseDeckId: bucket.id,
        baseDeckName: bucket.csvName,
      };
      bucket.rows.push(cardDef);
      bucket.uniqueCount++;
      bucket.cardCount += qty;
    }
  } catch (err) {
    console.warn('[UU] Failed to read base decks from CSV:', err.message);
  }

  const meta = BASE_DECK_DEFS.map((d) => {
    const b = byId.get(d.id);
    return {
      id: d.id,
      csvName: d.csvName,
      name: d.name,
      color: d.color,
      ageRating: d.ageRating,
      adult: d.adult,
      isDefault: d.isDefault,
      cardCount: b.cardCount,
      uniqueCount: b.uniqueCount,
    };
  });

  _cachedData = { byId, meta };
  return _cachedData;
}

const BASE_DECK_META = loadCsvBaseData().meta;

function isDefaultBaseSelection(baseDecks) {
  if (!Array.isArray(baseDecks) || baseDecks.length === 0) return true;
  return baseDecks.length === 1 && baseDecks[0] === '2nd_edition';
}

let _dynId = 100000;

function buildBaseDeckCards(baseDecks) {
  if (isDefaultBaseSelection(baseDecks)) {
    const all = createDeck();
    return {
      deckCards: all.filter((c) => c.type !== CARD_TYPES.BABY_UNICORN),
      babyCards: createBabyUnicornDeck(),
      usedHardcoded: true,
    };
  }

  const { byId } = loadCsvBaseData();
  const deckCards = [];
  const babyCards = [];
  const validIds = baseDecks.filter((id) => byId.has(id));
  const ids = validIds.length > 0 ? validIds : ['2nd_edition'];

  for (const id of ids) {
    const bucket = byId.get(id);
    if (!bucket) continue;
    for (const row of bucket.rows) {
      for (let i = 0; i < row.qty; i++) {
        const card = {
          id: `b${_dynId++}`,
          type: row.type,
          name: row.name,
          effect: row.effect,
          description: row.description,
          emoji: row.emoji,
          expansion: null,
          baseDeck: bucket.id,
        };
        if (card.type === CARD_TYPES.BABY_UNICORN) babyCards.push(card);
        else deckCards.push(card);
      }
    }
  }

  return { deckCards, babyCards, usedHardcoded: false };
}

function getAllBaseDeckCardEntries() {
  const { byId } = loadCsvBaseData();
  const entries = [];
  for (const def of BASE_DECK_DEFS) {
    const bucket = byId.get(def.id);
    if (!bucket) continue;
    for (const row of bucket.rows) {
      entries.push({
        name: row.name,
        expansion: null,
        baseDeck: bucket.id,
        baseDeckName: bucket.csvName,
      });
    }
  }
  return entries;
}

module.exports = {
  BASE_DECK_META,
  isDefaultBaseSelection,
  buildBaseDeckCards,
  getAllBaseDeckCardEntries,
};


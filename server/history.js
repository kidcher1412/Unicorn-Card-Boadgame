'use strict';
// ── Match history store ──────────────────────────────────────────────────────
// Every finished game is appended here so players can review past matches from
// the main menu. Stored as one compact JSON file (server/match_history.json) and
// capped so it can never grow without bound. Records are intentionally small:
// winner, final standings and the room's settings — enough to answer "who won,
// with what, and when" without keeping whole deck/log payloads.
const fs = require('fs');
const path = require('path');

const FILE = process.env.HISTORY_FILE || path.join(__dirname, 'match_history.json');
const MAX_RECORDS = 500;

let matches = [];
try {
  const v = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  if (Array.isArray(v)) matches = v;
} catch { /* first run — no file yet */ }

function persist() {
  try {
    const tmp = FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(matches));
    fs.renameSync(tmp, FILE);
  } catch (e) { console.warn('[UU] history persist failed:', e.message); }
}

function addMatch(rec = {}) {
  const entry = {
    id: String(rec.id || `${rec.roomId || 'ROOM'}-${Date.now()}`),
    ts: Number(rec.ts) || Date.now(),
    roomId: rec.roomId || null,
    winner: rec.winner || null,
    players: Array.isArray(rec.players) ? rec.players.slice(0, 12) : [],
    winCondition: Number(rec.winCondition) || 7,
    baseDecks: Array.isArray(rec.baseDecks) ? rec.baseDecks.slice(0, 12) : [],
    expansions: Array.isArray(rec.expansions) ? rec.expansions.slice(0, 24) : [],
    startedAt: Number(rec.startedAt) || null,
    durationMs: Number(rec.durationMs) || null,
  };
  // Replace an existing entry with the same id (e.g. a re-broadcast after a
  // reconnect) instead of duplicating the same match.
  const i = matches.findIndex(m => m.id === entry.id);
  if (i !== -1) matches[i] = entry; else matches.push(entry);
  if (matches.length > MAX_RECORDS) matches.splice(0, matches.length - MAX_RECORDS);
  persist();
  return entry;
}

function listMatches({ player, limit } = {}) {
  const n = Math.min(MAX_RECORDS, Math.max(1, Number(limit) || 50));
  const q = typeof player === 'string' ? player.trim().toLowerCase() : '';
  let out = matches;
  if (q) {
    out = matches.filter(m =>
      (m.winner && String(m.winner.name || '').toLowerCase().includes(q)) ||
      (m.players || []).some(p => String(p?.name || '').toLowerCase().includes(q)));
  }
  return [...out].sort((a, b) => b.ts - a.ts).slice(0, n);
}

module.exports = { addMatch, listMatches, _all: () => matches, HISTORY_FILE: FILE };

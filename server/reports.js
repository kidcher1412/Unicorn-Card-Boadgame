'use strict';
// ── R30: bug-report store ────────────────────────────────────────────────────
// Players attach the match log to a bug report (cards + tags + description).
// Reports persist as ONE JSON file (server/logs/reports.json) keyed by
// `code = ROOM-YYYYMMDD-HHMMSS`, so a problem reported on a phone can later be
// replayed here with the exact event trail from the moment it was sent.
const fs = require('fs');
const path = require('path');

const DIR = process.env.REPORTS_DIR || path.join(__dirname, 'logs', 'reports');
const IDX = path.join(DIR, 'index.json');

let reports = [];
function persist() {
  try {
    fs.mkdirSync(DIR, { recursive: true });
    const tmp = IDX + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(reports));
    fs.renameSync(tmp, IDX);
  } catch (e) { console.warn('[UU] report persist failed:', e.message); }
}
try {
  const v = JSON.parse(fs.readFileSync(IDX, 'utf8'));
  if (Array.isArray(v)) reports = v;
} catch { /* first run — no file yet */ }

const stamp = (d = new Date()) =>
  `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}`;

function addReport({ roomId, reporter, cards, tags, desc, clientEvents, meta, events }) {
  let code = `${(roomId || 'ROOM').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24) || 'ROOM'}-${stamp()}`;
  let n = 1;
  while (reports.some(r => r.code === code)) code = code.replace(/(-\d+)?$/, `-${++n}`);
  const r = {
    code,
    ts: Date.now(),
    roomId: roomId || null,
    reporter: reporter || null,
    cards: (cards || []).slice(0, 60),
    tags: (tags || []).slice(0, 12),
    desc: String(desc || '').slice(0, 4000),
    clientEvents: (clientEvents || []).slice(-600),
    meta: meta || {},
    events: (events || []).slice(-1500),
    resolved: false,
  };
  reports.push(r);
  if (reports.length > 300) reports.splice(0, reports.length - 300);
  persist();
  return r;
}

// Compact rows for the dev list view — no log payloads.
function listReports() {
  return reports
    .map(r => ({
      code: r.code, ts: r.ts, roomId: r.roomId,
      tags: r.tags,
      cards: (r.cards || []).map(c => c && (c.name || c.id)).filter(Boolean),
      desc: String(r.desc || '').slice(0, 140),
      reporter: r.reporter && r.reporter.name,
      resolved: !!r.resolved,
      logLines: (r.events || []).length,
      clientLines: (r.clientEvents || []).length,
    }))
    .sort((a, b) => b.ts - a.ts);
}

function getReport(code) { return reports.find(r => r.code === code) || null; }

function setResolved(code, resolved) {
  const r = reports.find(x => x.code === code);
  if (!r) return null;
  r.resolved = !!resolved;
  persist();
  return { code: r.code, resolved: r.resolved };
}

function openCount() { return reports.filter(r => !r.resolved).length; }

module.exports = { addReport, listReports, getReport, setResolved, openCount, _all: () => reports };

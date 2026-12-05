// Audit observer — joins a room as SPECTATOR, unlocks the dev event trail
// (read-only) and appends every game event to a JSONL evidence file.
// Usage: node observe_room.js ROOMCODE OUT.jsonl
const path = require('path');
const WebSocket = require(path.join(__dirname, '..', '..', '..', 'server', 'node_modules', 'ws'));
const fs = require('fs');
const room = process.argv[2];
const out = process.argv[3];
const seen = new Set();
const ws = new WebSocket('ws://localhost:3001');
const stream = fs.createWriteStream(out, { flags: 'a' });
function dump(events) {
  for (const e of events || []) {
    const k = JSON.stringify(e);
    if (seen.has(k)) continue;
    seen.add(k);
    stream.write(k + '\n');
  }
}
ws.on('open', () => {
  ws.send(JSON.stringify({ type: 'join_spectator', room }));
  ws.send(JSON.stringify({ type: 'dev_auth', user: 'admin', pass: 'admin' }));
  console.log('[observer] connected to', room);
});
ws.on('message', raw => {
  let m; try { m = JSON.parse(raw); } catch { return; }
  if (m.type === 'state_update') dump(m.state && m.state.events);
  if (m.type === 'dev_events') { dump(m.events); console.log('[observer] dev_events', (m.events||[]).length); }
  if (m.type === 'game_over') console.log('[observer] GAME_OVER winner=', m.name);
});
ws.on('close', () => { console.log('[observer] closed'); stream.end(); process.exit(0); });
ws.on('error', e => { console.error('[observer] error', e.message); });
setInterval(() => { if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'dev_events' })); }, 15000);
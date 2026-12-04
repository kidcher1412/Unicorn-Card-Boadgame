/*
 * test_dev_toolkit.js — regression guard for the Dev Toolkit server layer:
 *   • game.js audit events are recorded for the UI-relevant actions
 *   • ws dev_auth gate (wrong creds never unlock, right creds do)
 *   • state_update only carries `events` for dev-authenticated sockets
 *   • dev_events returns the full trail only to a dev socket
 *   • POST /api/rooms dev preset (all-bot table starts itself; wrong pass ignored)
 *   • JSONL event file is written for unlocked rooms and nothing for locked ones
 */
'use strict';
process.env.SAVE_FILE = require('path').join(require('os').tmpdir(), 'uu_devkit_test_' + Date.now() + '.json');
const fs = require('fs');
const path = require('path');
const os = require('os');

let pass = 0, fail = 0;
const ok = (c, l) => { console.log((c ? '✅ ' : '❌ ') + l); c ? pass++ : fail++; };

const WebSocket = require('ws');
const { Game } = require('./game.js');

// ── 1. In-process: recordEvent wiring ────────────────────────────────────────
{
  const g = new Game('DEVKIT1');
  g.addPlayer('p1', 'A'); g.addPlayer('p2', 'B');
  g.startGame();
  ok(g.events.some(e => e.kind === 'game_start'), 'startGame records game_start');
  const before = g.events.length;
  g.drawCard(g.currentPlayer);
  ok(g.events.length > before && g.events[g.events.length - 1].kind === 'draw_card', 'drawCard records draw_card');
  const seqs = g.events.map(e => e.seq);
  ok(seqs.every((s, i) => i === 0 || s > seqs[i - 1]), 'event seq numbers are strictly increasing');
}

(async () => {
  const watchdog = setTimeout(() => { console.error('⏱ WATCHDOG: test did not finish in 60s'); process.exit(2); }, 60000);
  // ── Isolated log dir so the JSONL assertions can't collide with real files ──
  const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'uu-devkit-logs-'));
  process.env.DEV_LOG_DIR = logDir;

  const { server, rooms } = require('./index.js');
  await new Promise(r => server.listen(0, r));
  console.log('[trace] server up');
  const port = server.address().port;
  const httpBase = `http://localhost:${port}`;
  const wsUrl = `ws://localhost:${port}`;

  const mkWs = () => new Promise(res => {
    const ws = new WebSocket(wsUrl);
    const inbox = [];
    let notify = null;
    ws.on('message', raw => {
      inbox.push(JSON.parse(raw));
      if (notify) { const n = notify; notify = null; n(); }
    });
    ws.on('open', () => res({
      ws, inbox,
      send: o => ws.send(JSON.stringify(o)),
      // wait until a message of the given type arrives (beyond an index watermark)
      expect: async (type, fromIdx = 0) => {
        const deadline = Date.now() + 10000;
        while (!inbox.slice(fromIdx).some(m => m.type === type)) {
          if (Date.now() > deadline) throw new Error('timed out waiting for ' + type + ' (got: ' + inbox.slice(fromIdx).map(m => m.type).join(',') + ')');
          await new Promise(r2 => { notify = r2; setTimeout(r2, 1000); });
        }
        return inbox.length;
      },
      find: type => inbox.find(m => m.type === type),
    }));
  });

  try {
    // ── 2. dev_auth gate ──────────────────────────────────────────────────────
    const c1 = await mkWs();
    const n0 = c1.inbox.length;
    c1.send({ type: 'dev_auth', user: 'admin', pass: 'WRONG' });
    await c1.expect('dev_ready', n0);
    ok(c1.find('dev_ready')?.ok === false, 'wrong dev password → dev_ready ok:false');

    const n1 = c1.inbox.length;
    c1.send({ type: 'dev_auth', user: 'admin', pass: 'admin' });
    await c1.expect('dev_ready', n1);
    const readyMsgs = c1.inbox.filter(m => m.type === 'dev_ready');
    ok(readyMsgs.length === 2 && readyMsgs[1].ok === true, 'correct dev creds → dev_ready ok:true');

    // dev_events allowed once authed even before joining a room (empty trail)
    const n2 = c1.inbox.length;
    c1.send({ type: 'dev_events' });
    await c1.expect('dev_events', n2);
    ok(Array.isArray(c1.find('dev_events').events), 'dev socket can fetch dev_events');
    c1.ws.close();

    // Non-dev socket is refused
    const c2 = await mkWs();
    const n3 = c2.inbox.length;
    c2.send({ type: 'dev_events' });
    await c2.expect('error', n3);
    ok(/dev access/i.test(c2.find('error').error), 'non-dev dev_events request is refused');
    c2.ws.close();

    // ── 3. Dev player room: events stream into state_update + JSONL file ─────
    const room = await fetch(`${httpBase}/api/rooms`, { method: 'POST' }).then(r => r.json());
    const dev = await mkWs();
    let n = dev.inbox.length;
    dev.send({ type: 'dev_auth', user: 'admin', pass: 'admin' });
    await dev.expect('dev_ready', n);
    n = dev.inbox.length;
    dev.send({ type: 'join', name: 'DevPlayer', room: room.roomId });
    await dev.expect('joined', n);
    ok(rooms[room.roomId].devUnlocked === true, 'joining as an authed dev socket unlocks the room');
    n = dev.inbox.length;
    dev.send({ type: 'add_bot' });
    await dev.expect('state_update', n);
    const upd = dev.inbox.slice(n).find(m => m.type === 'state_update');
    ok(Array.isArray(upd.state.events) && upd.state.events.some(e => e.kind === 'game_start') === false, 'pre-start state_update carries an event array for dev clients');
    ok(upd.state.events.some(e => /bot|add|player/i.test(JSON.stringify(e)) || upd.state.events.length > 0), 'lobby actions append events (trail non-empty)');

    // Normal (non-dev) client in the same room sees NO events
    const plain = await mkWs();
    n = plain.inbox.length;
    plain.send({ type: 'join', name: 'Normal', room: room.roomId });
    await plain.expect('joined', n);
    n = plain.inbox.length;
    plain.send({ type: 'action_draw' }); // any game action triggers broadcastState
    await plain.expect('state_update', n);
    const plainUpd = plain.inbox.slice(n).find(m => m.type === 'state_update');
    ok(plainUpd.state.events === undefined, 'non-dev client state_update has NO events field');
    const devUpd = dev.inbox.filter(m => m.type === 'state_update').pop();
    ok(Array.isArray(devUpd.state.events), 'dev client still receives events in its own state_update copy');

    plain.ws.close(); dev.ws.close();

    // ── 4. Dev preset room (all bots, no human) ─────────────────────────────
    const pre = await fetch(`${httpBase}/api/rooms`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dev: { pass: 'admin', botCount: 3, difficulty: 'easy', baseDecks: ['2nd_edition'], expansions: [], winCondition: 5, human: false } }) }).then(r => r.json());
    const pg = rooms[pre.roomId].game;
    ok(Object.keys(pg.players).length === 3 && pg.phase !== 'waiting', 'dev preset: 3 bots added and game started with no human');
    ok(pg.settings.winCondition === 5, 'dev preset: win condition applied');
    ok(rooms[pre.roomId].devUnlocked === true, 'dev preset: room is dev-unlocked (file logging on)');

    // Wrong pass → preset silently ignored
    const bad = await fetch(`${httpBase}/api/rooms`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dev: { pass: 'nope', botCount: 3, human: false } }) }).then(r => r.json());
    const bg = rooms[bad.roomId].game;
    ok(Object.keys(bg.players).length === 0 && bg.phase === 'waiting', 'wrong dev pass: preset ignored entirely');

    // Give the bot game a few seconds to actually play, then check its JSONL tail
    await new Promise(r => setTimeout(r, 9000));
    const files = fs.readdirSync(logDir).filter(f => f.startsWith(`events-${pre.roomId}-`));
    ok(files.length === 1, 'exactly one JSONL log file for the unlocked bot room');
    if (files.length) {
      const lines = fs.readFileSync(path.join(logDir, files[0]), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
      ok(lines.length >= 3 && new Set(lines.map(l => l.kind)).size >= 2, `bot actions tail-logged to file (${lines.length} lines, kinds: ${[...new Set(lines.map(l => l.kind))].join(',')})`);
      ok(lines.every(l => l.roomId === pre.roomId && typeof l.seq === 'number'), 'every logged line carries roomId + monotonic seq');
      // Locked room must produce NO file at all
      const lockedFiles = fs.readdirSync(logDir).filter(f => f.startsWith(`events-${bad.roomId}-`));
      ok(lockedFiles.length === 0, 'non-dev room writes no log file');
    }

    // ── 5. debugMode rooms log too ───────────────────────────────────────────
    const dbg = await fetch(`${httpBase}/api/rooms`, { method: 'POST' }).then(r => r.json());
    const c3 = await mkWs();
    n = c3.inbox.length;
    c3.send({ type: 'join', name: 'Host', room: dbg.roomId });
    await c3.expect('joined', n);
    n = c3.inbox.length;
    c3.send({ type: 'update_settings', settings: { debugMode: true } });
    await c3.expect('state_update', n);
    c3.send({ type: 'add_bot' });
    await new Promise(r => setTimeout(r, 500));
    const dbgFiles = fs.readdirSync(logDir).filter(f => f.startsWith(`events-${dbg.roomId}-`));
    ok(dbgFiles.length === 1, 'debugMode room also gets a JSONL event file without dev_auth');
    c3.ws.close();
    clearTimeout(watchdog);
  } finally {
    server.close();
    try { fs.rmSync(logDir, { recursive: true, force: true }); } catch {}
    try { fs.rmSync(process.env.SAVE_FILE); } catch {}
  }

  console.log(`\n── Results: ${pass} passed, ${fail} failed ──`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

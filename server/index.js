const express = require('express');
const http    = require('http');
const WebSocket = require('ws');
const { v4: uuidv4 } = require('uuid');
const cors   = require('cors');
const path   = require('path');
const fs     = require('fs');
const { Game, MIN_NEIGH_WAIT_MS, ENGINE_BUILD } = require('./game');
const { createDeck } = require('./cards');
const { buildManifest } = require('./art');
const { addReport, listReports, getReport, setResolved, openCount } = require('./reports');
const { addMatch, listMatches } = require('./history');
const { EXPANSIONS } = require('./expansions');
const { BASE_DECK_META, getAllBaseDeckCardEntries } = require('./baseDecks');
const { runBotStep } = require('./bot');

// ── Last-resort safety net ───────────────────────────────────────────────────
// A single malformed/unexpected input should never be able to take the whole
// process (and every other player's game) down. The per-message try/catch below
// is the primary defense; this is a backstop for anything that still slips
// through (e.g. from a timer callback or a library internal).
process.on('uncaughtException', err => {
  console.error('[UU] uncaughtException (ignored, process kept alive):', err);
});
process.on('unhandledRejection', err => {
  console.error('[UU] unhandledRejection (ignored, process kept alive):', err);
});

const app = express();
app.use(cors());
app.use(express.json());

const clientBuildPath = path.join(__dirname, '../client/dist');
app.use(express.static(clientBuildPath));

const server = http.createServer(app);
// maxPayload caps a single WebSocket message at 64 KiB — far more than any real
// game message needs — so a client can't tie up the server parsing huge frames.
const wss    = new WebSocket.Server({ server, maxPayload: 64 * 1024 });

// ── Room state ────────────────────────────────────────────────────────────────
const rooms = {};
const MAX_ROOMS = 1000; // hard cap so spamming room creation can't grow memory unbounded

// ── Dev Toolkit ───────────────────────────────────────────────────────────────
// A socket that passes dev_auth gets: the game's full audit event trail streamed in
// its state updates (stateFor opts.dev), an on-demand dev_events fetch, and per-room
// JSONL event files under server/logs/ for offline cross-referencing with the audit
// tests. Credentials come from env (DEV_USER/DEV_PASS), defaulting to admin/admin.
const DEV_USER = process.env.DEV_USER || 'admin';
const DEV_PASS = process.env.DEV_PASS || 'admin';
const DEV_LOG_DIR = process.env.DEV_LOG_DIR || path.join(__dirname, 'logs');

function devLogEnabled(room) {
  return !!(room && (room.devUnlocked || room.game.settings?.debugMode));
}

function devLogStream(room, rid) {
  const day = new Date().toISOString().slice(0, 10);
  if (room._logDay === day && room._logStream) return room._logStream;
  if (room._logStream) { try { room._logStream.end(); } catch { /* ignore */ } room._logStream = null; }
  try {
    fs.mkdirSync(DEV_LOG_DIR, { recursive: true });
    room._logDay = day;
    room._logStream = fs.createWriteStream(
      path.join(DEV_LOG_DIR, `events-${rid}-${day}.jsonl`), { flags: 'a' });
  } catch (e) {
    console.warn('[UU] dev log: could not open file for room', rid, e.message);
  }
  return room._logStream;
}

// Tail the in-memory event ring into the room's JSONL file, tracking progress by
// event `seq` (the ring trims old entries, so a plain length offset would drift).
function flushEventLog(rid) {
  const room = rooms[rid];
  if (!room || !devLogEnabled(room)) return;
  const events = room.game.events;
  if (!Array.isArray(events) || !events.length) return;
  const since = room._evLoggedSeq || 0;
  const fresh = events.filter(e => e.seq > since);
  if (!fresh.length) { if (events[0].seq > since) room._evLoggedSeq = events[events.length - 1].seq; return; }
  const stream = devLogStream(room, rid);
  if (!stream) return;
  for (const ev of fresh) {
    try { stream.write(JSON.stringify({ roomId: rid, ...ev }) + '\n'); } catch { /* ignore */ }
  }
  room._evLoggedSeq = fresh[fresh.length - 1].seq;
}

// ── Persistence ───────────────────────────────────────────────────────────────
const SAVE_FILE = process.env.SAVE_FILE || path.join(__dirname, 'rooms_snapshot.json');
let   saveTimer = null;

function persistRooms() {
  // Only persist rooms that have started and still have players
  const snapshot = {};
  for (const [rid, room] of Object.entries(rooms)) {
    const g = room.game;
    if (g.phase === 'waiting') continue;           // not started — skip
    if (Object.keys(g.players).length === 0) continue; // empty — skip
    try {
      snapshot[rid] = {
        phase:      g.phase,
        settings:   g.settings,
        players:    g.players,
        winner:     g.winner || null,
        startedAt:  g.startedAt || null,
        endedAt:    g.endedAt || null,
        deck:       g.deck,
        discard:    g.discard,
        nursery:    g.nursery,
        removedFromGame: g.removedFromGame || [],
        log:        g.log,
        currentPlayerIndex: g.currentPlayerIndex,
        playerOrder: g.playerOrder,
        winCondition: g.winCondition,
        pendingEffect: g.pendingEffect,
        pendingEffectQueue: g.pendingEffectQueue,
        pendingCard: g.pendingCard,
        neighWindow: g.neighWindow,
        neighWindowOpenedAt: g.neighWindowOpenedAt,
        neighPassed: [...(g.neighPassed || [])],
        superNeighWindow: g.superNeighWindow,
        superNeighPendingCard: g.superNeighPendingCard,
        neighChain: g.neighChain,
        skippedActionPlayers: [...(g.skippedActionPlayers || new Set())],
        extraActionsThisTurn: g.extraActionsThisTurn || 0,
        actionsUsedThisTurn: g.actionsUsedThisTurn || 0,
      };
    } catch (e) {
      console.warn('[UU] persist: failed to serialise room', rid, e.message);
    }
  }
  fs.writeFile(SAVE_FILE, JSON.stringify(snapshot, null, 2), err => {
    if (err) console.warn('[UU] persist: write failed:', err.message);
  });
}

function scheduleSave() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(persistRooms, 1500); // debounce — 1.5 s after last change
}

// ── Abandoned room cleanup ───────────────────────────────────────────────────
// Rooms are never otherwise removed — even once every player has been gone for
// hours — so a long-running server would accumulate memory (and an ever-growing
// persisted snapshot) indefinitely, eventually tripping MAX_ROOMS for brand new
// games. This only ever touches a room once it has had zero connected players
// AND zero spectators for a sustained period, so it can never interrupt an
// active game or a legitimate reconnect — a player who comes back well within
// the window just reconnects into their game exactly as today.
const ABANDONED_ROOM_MS = 2 * 60 * 60 * 1000; // 2 hours with nobody connected at all
const ABANDONED_SWEEP_INTERVAL_MS = 15 * 60 * 1000;

function sweepAbandonedRooms() {
  const now = Date.now();
  let removed = 0;
  for (const [rid, room] of Object.entries(rooms)) {
    const hasConnectedPlayer = Object.values(room.game.players).some(p => p.connected);
    const hasSpectators = room.spectators && Object.keys(room.spectators).length > 0;
    if (hasConnectedPlayer || hasSpectators) { room.allDisconnectedSince = null; continue; }
    if (!room.allDisconnectedSince) { room.allDisconnectedSince = now; continue; }
    if (now - room.allDisconnectedSince > ABANDONED_ROOM_MS) {
      delete rooms[rid];
      removed++;
    }
  }
  if (removed > 0) {
    console.log(`[UU] Cleaned up ${removed} abandoned room(s)`);
    scheduleSave(); // keep the persisted snapshot in sync so a restart doesn't resurrect them
  }
}
setInterval(sweepAbandonedRooms, ABANDONED_SWEEP_INTERVAL_MS);

// ── Room cancellation: delete immediately when nobody is left in the room ──────
// The abandoned sweep above used to be the ONLY way a room ever disappeared — it
// only fires two hours after the last seat went quiet, so a room whose last player
// left kept its code reserved (and could even be handed out by createRoom) long
// after the table was empty. Rooms are now torn down the moment a leave/disconnect
// leaves nobody alive in the room (and no spectator watching), which is exactly the
// "room code is cancelled when no players remain" contract.
function maybeDiscardRoom(rid) {
  const room = rooms[rid];
  if (!room) return;
  const g = room.game;
  // Bots sit in playerOrder with connected=false while they drive a seat — those
  // still count as "alive", so a finished-but-bots-left table is kept together.
  const live = Object.values(g.players || {}).some(p => p && (p.isBot || p.connected));
  const hasSpectators = !!(room.spectators && Object.keys(room.spectators).length > 0);
  if (!live && !hasSpectators) {
    try { if (room.turnAdvanceTimer) { clearTimeout(room.turnAdvanceTimer); room.turnAdvanceTimer = null; } } catch { /* ignore */ }
    try { loadingRooms.delete(rid); } catch { /* ignore */ }
    delete rooms[rid];
    scheduleSave();
    try { console.log(`[UU] Room ${rid} closed — nobody left in the room`); } catch { /* ignore */ }
  }
}


function loadPersistedRooms() {
  if (!fs.existsSync(SAVE_FILE)) return;
  try {
    const raw  = fs.readFileSync(SAVE_FILE, 'utf8');
    const snap = JSON.parse(raw);
    let   n    = 0;
    for (const [rid, data] of Object.entries(snap)) {
      if (!data.players || Object.keys(data.players).length === 0) continue;
      const g = new Game(rid);
      g.deferAdvanceTurn = true;
      // Restore all fields
      g.phase          = data.phase;
      g.settings       = data.settings || {};
      g.players        = data.players;
      g.winner         = data.winner || null;
      g.startedAt      = data.startedAt || null;
      g.endedAt        = data.endedAt || null;
      g.deck           = data.deck;
      g.discard        = data.discard;
      g.nursery        = data.nursery;
      g.removedFromGame = data.removedFromGame || [];
      g.log            = data.log || [];
      g.currentPlayerIndex = data.currentPlayerIndex || 0;
      g.playerOrder    = data.playerOrder || Object.keys(data.players);
      g.winCondition   = data.winCondition || 7;
      g.pendingEffect  = data.pendingEffect || null;
      g.pendingEffectQueue = data.pendingEffectQueue || [];
      g.pendingCard    = data.pendingCard || null;
      g.neighWindow    = data.neighWindow || false;
      g.neighWindowOpenedAt = data.neighWindowOpenedAt || null;
      g.neighPassed    = new Set(data.neighPassed || []);
      g.superNeighWindow = data.superNeighWindow || false;
      g.superNeighPendingCard = data.superNeighPendingCard || null;
      g.neighChain     = data.neighChain || [];
      g.skippedActionPlayers = new Set(data.skippedActionPlayers || []);
      g.extraActionsThisTurn = data.extraActionsThisTurn || 0;
      g.actionsUsedThisTurn = data.actionsUsedThisTurn || 0;
      // Mark all players as disconnected — they'll reconnect via WS
      for (const p of Object.values(g.players)) p.connected = false;
      rooms[rid] = { game: g, clients: {}, createdAt: data.startedAt || Date.now() };
      n++;
    }
    if (n > 0) console.log(`[UU] Restored ${n} room(s) from snapshot`);
  } catch (e) {
    console.warn('[UU] persist: load failed (starting fresh):', e.message);
  }
}

// Load persisted rooms on startup
loadPersistedRooms();

// ── Bot scheduler ─────────────────────────────────────────────────────────────
// After every state change, give any bot players in the room a chance to act.
// Runs one bot action at a time (not a silent batch) so humans watching can
// actually follow what happened, with a short "thinking" delay between moves.
// A per-room flag prevents overlapping tick chains from broadcastState firing
// again mid-loop; an iteration cap is a last-resort safety valve in case some
// future change reintroduces a true infinite loop (bot.js's own circuit
// breaker should make this essentially unreachable in practice).
const BOT_TICK_SAFETY_CAP = 500;

function scheduleBotTick(roomId) {
  const room = rooms[roomId];
  if (!room || room.botTicking) return;
  room.botTicking = true;
  botTickLoop(roomId, 0);
}

function botTickLoop(roomId, iterations) {
  const room = rooms[roomId];
  if (!room) return;
  const game = room.game;
  if (game.winner || iterations > BOT_TICK_SAFETY_CAP) {
    if (iterations > BOT_TICK_SAFETY_CAP) console.error(`[UU] Bot tick loop for room ${roomId} exceeded safety cap — stopping.`);
    room.botTicking = false;
    return;
  }
  const botIds = game.playerOrder.filter(pid => game.players[pid]?.isBot);
  if (!botIds.length) { room.botTicking = false; return; }

  let kind = null, didAct = false, waitMs = null, stateChanged = false;
  const neighSig = (gm) => `${gm.phase}|${gm.currentPlayer}|${gm.neighWindow ? 1 : 0}|${gm.superNeighWindow ? 1 : 0}|${gm.pendingCard?.card?.id || ''}|${gm.pendingEffect?.type || ''}|${gm.winner ? 1 : 0}`;
  for (const pid of botIds) {
    const neighOwner = game.pendingCard?.playerId || game.superNeighPendingCard?.playerId;
    const sig0 = neighSig(game);
    let res;
    try { res = runBotStep(game, pid, game.players[pid].botDifficulty); }
    catch (err) { console.error(`[UU] Bot step threw for room ${roomId}, player ${pid} (ignored):`, err); continue; }
    // A bot's neigh-window answer can settle the window with the original card being
    // REFUSED on entry (e.g. Queen Bee). runBotStep surfaces that as res.note so the
    // affected player gets the same toast the human-initiated settleNeigh path sends.
    if (res?.acted && res.note && neighOwner) {
      const wso = room.clients[neighOwner];
      try { game.recordEvent('action_error', { pid: neighOwner, action: 'bot_neigh_settle', error: String(res.note).slice(0, 200) }); } catch { /* ignore */ }
      try { game.recordEvent('notify', { pid: neighOwner, note: 'error', text: String(res.note).slice(0, 200), via: 'botTick' }); } catch { /* ignore */ }
      if (wso?.readyState === WebSocket.OPEN) wso.send(JSON.stringify({ type: 'error', error: String(res.note) }));
    }
    if (res?.acted) { kind = res.kind; waitMs = res.waitMs ?? null; didAct = true; break; } // one action per tick
    // Safety net: a step that reports "not acted" but demonstrably changed the board
    // (window closed, effect queued…) still needs its result broadcast — otherwise a
    // misreported acted flag strands every client on stale state, i.e. a "Waiting on…" hang.
    if (neighSig(game) !== sig0) stateChanged = true;
  }

  if (!didAct) { room.botTicking = false; if (stateChanged) broadcastState(roomId); return; } // nothing to do right now

  // 'neigh_wait' means nothing actually changed (a bot is deliberately holding
  // off on closing its own neigh window so a human has time to react) — skip
  // the state broadcast, since there's nothing new to tell anyone.
  if (kind !== 'neigh_wait') {
    broadcastState(roomId);
    if (game.winner) {
      broadcast(roomId, { type:'game_over', winner: game.winner, name: game.players[game.winner]?.name });
      room.botTicking = false;
      return;
    }
  }
  // Pacing: every visible bot action is followed by a randomized 1.5–3s beat
  // so humans can follow the game flow (turn actions, neigh decisions and
  // window closes alike). 'neigh_wait' is the exception — it is a silent poll
  // (nothing changed on board), kept at a bounded short interval so other bots
  // still get their own regular chance to act and human neigh windows close on
  // time.
  const actionDelay = () => 1500 + Math.random() * 1500;
  const delay = kind === 'neigh_wait' ? Math.min(1000, waitMs || 1000)
    : actionDelay();
  setTimeout(() => botTickLoop(roomId, iterations + 1), delay);
}

// ── Broadcast helpers ─────────────────────────────────────────────────────────
// The acting player never has to press "Let it play": the Neigh window closes by itself
// the moment nobody is left who could Neigh it — immediately when nobody holds a Neigh
// (no grace period at all), otherwise once every Neigh-holder has played one or passed
// (their "Let it play" button). Runs before every broadcast, so it also catches a
// responder disconnecting. See Game.settleNeighWindow().
function settleNeigh(roomId) {
  const room = rooms[roomId];
  if (!room) return;
  const g = room.game;
  if (!g.neighWindow && !g.superNeighWindow) return;
  const owner = g.pendingCard?.playerId;
  let r;
  try { r = g.settleNeighWindow(); }
  catch (err) { console.error(`[UU] settleNeighWindow threw for room ${roomId} (ignored):`, err); return; }
  if (!r) return;
  // e.g. a Queen Bee-blocked play: tell the player whose card it was, as resolve_neigh used to.
  if (r.error && owner) {
    const ws = room.clients[owner];
    // A card that opened the window but was refused on ENTRY (Queen Bee…) — the
    // handle() wrapper never sees this path, so log the block + the toast here.
    try { g.recordEvent('action_error', { pid: owner, action: 'neigh_settle_entry', error: String(r.error).slice(0, 200) }); } catch { /* ignore */ }
    try { g.recordEvent('notify', { pid: owner, note: 'error', text: String(r.error).slice(0, 200), via: 'settleNeigh' }); } catch { /* ignore */ }
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type:'error', error:r.error }));
  }
  if (r.gameOver) broadcast(roomId, { type:'game_over', winner:r.winner, name:g.players[r.winner]?.name });
}

function recordMatchIfNeeded(roomId) {
  const room = rooms[roomId];
  if (!room) return;
  const g = room.game;
  if (!g.winner || g.phase !== 'game_over') return;
  // One record per finished match. `startedAt` changes when the same room starts
  // a new game, so the signature naturally allows a rematch to be recorded too.
  const sig = `${g.startedAt || 0}:${g.winner}`;
  if (room._matchRecordedFor === sig) return;
  room._matchRecordedFor = sig;
  if (!g.endedAt) g.endedAt = Date.now();
  try {
    addMatch({
      id: `${roomId}-${g.endedAt}`,
      ts: g.endedAt,
      roomId,
      winner: g.players[g.winner] ? {
        pid: g.winner,
        name: g.players[g.winner].name,
        isBot: !!g.players[g.winner].isBot,
      } : { pid: g.winner, name: 'Unknown', isBot: false },
      players: g.playerOrder.map(pid => {
        const p = g.players[pid] || {};
        return { name: p.name || '?', isBot: !!p.isBot, unicorns: g._unicornCount ? g._unicornCount(pid) : 0 };
      }),
      winCondition: g.settings?.winCondition || 7,
      baseDecks: g.settings?.baseDecks || [],
      expansions: g.settings?.expansions || [],
      startedAt: g.startedAt || null,
      durationMs: g.startedAt ? Math.max(0, g.endedAt - g.startedAt) : null,
    });
  } catch (e) { console.warn('[UU] history: could not record match', roomId, e.message); }
}

function broadcastState(roomId) {
  const room = rooms[roomId];
  if (!room) return;
  settleNeigh(roomId);
  recordMatchIfNeeded(roomId);
  flushEventLog(roomId);
  const spectatorCount = Object.keys(room.spectators || {}).length;
  for (const pid of Object.keys(room.clients)) {
    const ws = room.clients[pid];
    if (ws?.readyState === WebSocket.OPEN) {
      const dev = room.devPids?.has(pid);
      ws.send(JSON.stringify({ type:'state_update', state: { ...room.game.stateFor(pid, { dev }), spectatorCount } }));
    }
  }
  if (room.spectators) {
    const specState = JSON.stringify({ type:'state_update', state: { ...room.game.stateFor(null, {spectator:true, dev: room.devUnlocked}), spectatorCount } });
    for (const ws of Object.values(room.spectators)) {
      if (ws?.readyState === WebSocket.OPEN) ws.send(specState);
    }
  }
  scheduleSave();
  if (room.game._pendingTurnAdvance && !room.game.winner) {
    if (!room.turnAdvanceTimer) {
      room.turnAdvanceTimer = setTimeout(() => {
        room.turnAdvanceTimer = null;
        const r = rooms[roomId];
        if (!r || r.game.winner) return;
        if (r.game.flushPendingTurnAdvance()) {
          broadcastState(roomId);
        }
      }, 500);
    }
    return;
  }
  if (!room.game.playerOrder.every(id => room.game.players[id]?.isBot || !room.game.players[id]?.connected || room.game.artReadyPlayers?.has(id))) {
    return;
  }
  scheduleBotTick(roomId);
}

function broadcast(roomId, msg, excludePlayerId) {
  const room = rooms[roomId];
  if (!room) return;
  const data = JSON.stringify(msg);
  for (const [pid, ws] of Object.entries(room.clients)) {
    if (pid !== excludePlayerId && ws?.readyState === WebSocket.OPEN) ws.send(data);
  }
  if (room.spectators) {
    for (const ws of Object.values(room.spectators)) {
      if (ws?.readyState === WebSocket.OPEN) ws.send(data);
    }
  }
}

// ─── Pre-game loading gate ────────────────────────────────────────────────────
// When the host presses Start we do NOT deal immediately: the room enters a short
// loading state during which every client preloads ALL card art (deck + expansions)
// and reports 0–100 via 'art_progress'. Bots and offline players count as ready.
// The game truly starts once everyone is ready — or after the grace period (clients
// too old to report) / the hard cap, so a stuck loader never blocks the table.
const LOADING_GRACE_MS = 2500;   // nobody reported any progress → old build, start anyway
const LOADING_MAX_MS = 20000;    // never delay the start beyond this
const loadingRooms = new Map();  // roomId -> { pids:{pid:pct}, tracked, timer, grace }

function loadingSnapshot(game, L) {
  return game.playerOrder.map(pid => ({
    id: pid,
    name: game.players[pid]?.name || '?',
    isBot: !!game.players[pid]?.isBot,
    connected: !!game.players[pid]?.connected,
    pct: L.pids[pid] || 0,
  }));
}

function loadingReady(game, L) {
  return game.playerOrder.every(pid => {
    const p = game.players[pid];
    return !p || p.isBot || !p.connected || (L.pids[pid] || 0) >= 100;
  });
}

function beginLoading(roomId, game) {
  if (loadingRooms.has(roomId)) return loadingRooms.get(roomId);
  const L = { pids: {}, tracked: false, timer: null, grace: null };
  loadingRooms.set(roomId, L);
  L.timer = setTimeout(() => finishLoading(roomId), LOADING_MAX_MS);
  L.grace = setTimeout(() => { if (!L.tracked) finishLoading(roomId); }, LOADING_GRACE_MS);
  broadcast(roomId, { type: 'loading_started', players: loadingSnapshot(game, L) });
  return L;
}

// Re-share the roster after join/reconnect/bot changes during loading, and close
// the gate early if the roster change made everyone ready (e.g. a player left).
function syncLoading(roomId) {
  const room = rooms[roomId];
  const L = room && loadingRooms.get(roomId);
  if (!room || !L) return;
  const game = room.game;
  for (const pid of Object.keys(L.pids)) if (!game.players[pid]) delete L.pids[pid];
  broadcast(roomId, { type: 'loading_started', players: loadingSnapshot(game, L) });
  if (loadingReady(game, L)) finishLoading(roomId);
}

function finishLoading(roomId) {
  const L = loadingRooms.get(roomId);
  if (!L) return;
  loadingRooms.delete(roomId);
  clearTimeout(L.timer);
  clearTimeout(L.grace);
  const room = rooms[roomId];
  if (!room) return;
  const game = room.game;
  if (game.phase !== 'waiting') return; // already started (or game_over) by another path
  const r = game.startGame();
  if (r?.error) {
    broadcast(roomId, { type: 'loading_cancelled', error: r.error });
    broadcastState(roomId);
    return;
  }
  broadcastState(roomId);
  broadcast(roomId, { type: 'game_started' });
}

// ── REST endpoints ────────────────────────────────────────────────────────────
// Simple in-memory rate limit on room creation: max 20 rooms per IP per 10 minutes.
// Not a substitute for a real reverse-proxy rate limiter in production, but stops
// trivial "spam POST /api/rooms forever" memory-exhaustion DoS out of the box.
const ROOM_CREATE_LIMIT = 20;
const ROOM_CREATE_WINDOW_MS = 10 * 60 * 1000;
const roomCreateLog = new Map(); // ip -> [timestamps]

function isRateLimited(ip) {
  const now = Date.now();
  const hits = (roomCreateLog.get(ip) || []).filter(t => now - t < ROOM_CREATE_WINDOW_MS);
  hits.push(now);
  roomCreateLog.set(ip, hits);
  return hits.length > ROOM_CREATE_LIMIT;
}

app.post('/api/rooms', (req, res) => {
  if (Object.keys(rooms).length >= MAX_ROOMS) return res.status(503).json({ error:'Server is at capacity, try again shortly' });
  if (isRateLimited(req.ip)) return res.status(429).json({ error:'Too many rooms created — try again later' });
  let roomId;
  do { roomId = Math.random().toString(36).substr(2,6).toUpperCase(); } while (rooms[roomId]);
  const g = new Game(roomId);
  g.deferAdvanceTurn = true;
  rooms[roomId] = { game: g, clients: {}, createdAt: Date.now() };

  // Dev Toolkit preset: {"dev":{pass,botCount,difficulty,baseDecks,expansions,winCondition,human}}.
  // Only honoured with the dev password; `human:false` means an all-bot table the
  // caller spectates, so the server seeds everything and starts the game itself.
  const dev = req.body && typeof req.body === 'object' ? req.body.dev : null;
  if (dev && typeof dev === 'object' && DEV_PASS && dev.pass === DEV_PASS) {
    rooms[roomId].devUnlocked = true;
    try {
      g.updateSettings({
        baseDecks: Array.isArray(dev.baseDecks) ? dev.baseDecks : undefined,
        expansions: Array.isArray(dev.expansions) ? dev.expansions : undefined,
        winCondition: Number(dev.winCondition) || undefined,
      });
      if (dev.human === false) {
        const n = Math.max(2, Math.min(7, Number(dev.botCount) || 2));
        for (let i = 0; i < n; i++) g.addBot(null, ['easy','medium','hard'].includes(dev.difficulty) ? dev.difficulty : 'medium');
        g.startGame();
        // No human socket owns this room's setup, so nothing would otherwise kick
        // the deferred turn advance or the bot scheduler — do it explicitly.
        broadcastState(roomId);
      }
    } catch (e) {
      console.warn('[UU] dev room preset failed for', roomId, e.message);
    }
  }
  res.json({ roomId });
});

app.get('/api/rooms', (req, res) => {
  // Public room browser for the main menu: who is hosting, what is selected and
  // whether the room is still open for players. Never exposes hands/cards.
  const baseCount = new Map(BASE_DECK_META.map(b => [b.id, Number(b.cardCount) || 0]));
  const list = Object.entries(rooms).map(([rid, room]) => {
    const g = room.game;
    const players = Object.values(g.players || {}).filter(Boolean);
    const host = players.find(p => p.isHost);
    const baseDecks = Array.isArray(g.settings?.baseDecks) ? g.settings.baseDecks : [];
    const expansions = Array.isArray(g.settings?.expansions) ? g.settings.expansions : [];
    const totalCards =
      baseDecks.reduce((a, id) => a + (baseCount.get(id) || 0), 0) +
      expansions.reduce((a, id) => a + (Number(EXPANSIONS[id]?.cardCount) || 0), 0);
    return {
      roomId: rid,
      phase: g.phase,
      status: g.phase === 'waiting' ? 'waiting' : (g.winner ? 'finished' : 'playing'),
      host: host?.name || null,
      hostIsBot: !!host?.isBot,
      playerCount: players.length,
      humanCount: players.filter(p => !p.isBot).length,
      maxPlayers: g.maxPlayers || 8,
      spectators: room.spectators ? Object.keys(room.spectators).length : 0,
      winCondition: g.settings?.winCondition || 7,
      baseDecks,
      expansions,
      totalCards,
      createdAt: room.createdAt || g.startedAt || null,
      startedAt: g.startedAt || null,
      cardCount: totalCards,
    };
  }).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  res.set('Cache-Control', 'no-store');
  res.json(list);
});

app.get('/api/rooms/:roomId', (req, res) => {
  const room = rooms[req.params.roomId];
  if (!room) return res.status(404).json({ error:'Room not found' });
  res.json({ roomId: req.params.roomId, phase: room.game.phase, playerCount: Object.keys(room.game.players).length });
});

app.get('/api/history', (req, res) => {
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
  const player = typeof req.query.player === 'string' ? req.query.player.slice(0, 40) : '';
  res.set('Cache-Control', 'no-store');
  res.json(listMatches({ player, limit }));
});

app.get('/api/expansions', (req, res) => {
  res.json(Object.entries(EXPANSIONS).map(([id,e]) => ({
    id, name:e.name, description:e.desc||e.description, cardCount:e.cardCount, ageRating:e.ageRating, color:e.color
  })));
});

// Every distinct card in the game (base deck + every expansion, regardless of which are enabled in
// any particular room) — used by the art importer/folder scanner to match filenames to card names.
function allCardNames() {
  const seen = new Map(); // name -> { name, expansion, baseDeck }
  for (const card of createDeck()) {
    if (!seen.has(card.name)) seen.set(card.name, { name: card.name, expansion: null, baseDeck: '2nd_edition' });
  }
  for (const entry of getAllBaseDeckCardEntries()) {
    if (!seen.has(entry.name)) {
      seen.set(entry.name, { name: entry.name, expansion: null, baseDeck: entry.baseDeck });
    }
  }
  for (const [id, e] of Object.entries(EXPANSIONS)) {
    for (const card of e.cards()) {
      if (!seen.has(card.name)) seen.set(card.name, { name: card.name, expansion: id, baseDeck: null });
    }
  }
  return [...seen.values()];
}

app.get('/api/base-decks', (req, res) => { res.json(BASE_DECK_META); });
app.get('/api/card-names', (req, res) => { res.json(allCardNames()); });

// ── Automatic card artwork ─────────────────────────────────────────────────────
// Put images in the `art/` folder next to `client/` and `server/` (or set ART_DIR) and any file
// named after a card is used for that card automatically — no importing. See server/art.js for the
// naming rules and art/README.md for a short guide. New files show up within seconds; no restart.
const ART_DIR = path.resolve(process.env.ART_DIR || path.join(__dirname, '..', 'art'));
let artCache = null;
function artManifest(force) {
  if (force || !artCache || Date.now() - artCache.at > 5000) {
    artCache = { at: Date.now(), data: buildManifest(ART_DIR, allCardNames()) };
  }
  return artCache.data;
}
app.get('/api/art-manifest', (req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.json(artManifest(req.query.refresh === '1'));
});
app.use('/art', express.static(ART_DIR, {
  maxAge: '1h', dotfiles: 'ignore', index: false,
  // Images are only ever meant to be shown in <img> tags; stop a stray .svg being a script host.
  setHeaders: res => res.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox"),
}));

app.get('*', (req, res) => {
  res.sendFile(path.join(clientBuildPath,'index.html'), err => {
    if (err) res.status(200).send('🦄 Unstable Unicorns server running.');
  });
});

// ── WebSocket handler ─────────────────────────────────────────────────────────
const MAX_NAME_LEN = 24;
const MAX_CHAT_LEN = 500;
const isNonEmptyString = (v, maxLen) => typeof v === 'string' && v.length > 0 && v.length <= maxLen;

wss.on('connection', ws => {
  let playerId = null, roomId = null, spectatorId = null;
  let isDev = false;

  ws.on('error', err => {
    console.error('[UU] WebSocket connection error (ignored):', err.message);
  });

  ws.on('message', raw => {
    // Every branch below can throw on unexpected input shapes (wrong types, missing
    // fields, etc). A single malformed message must never be allowed to crash the
    // whole process and disconnect every other room — so the entire handler runs
    // inside a try/catch, and the sender gets an error back instead.
    try {
      let msg; try { msg = JSON.parse(raw); } catch { return; }
      if (!msg || typeof msg !== 'object') return;
      const { type } = msg;
      if (typeof type !== 'string') return;

      if (type === 'dev_auth') {
        isDev = msg.user === DEV_USER && msg.pass === DEV_PASS;
        if (isDev && roomId && rooms[roomId]) {
          rooms[roomId].devUnlocked = true;
          if (playerId) { (rooms[roomId].devPids = rooms[roomId].devPids || new Set()).add(playerId); }
          flushEventLog(roomId);
        }
        ws.send(JSON.stringify({ type: 'dev_ready', ok: isDev }));
        if (isDev && roomId) broadcastState(roomId); // re-send state so the event trail appears
        return;
      }

      if (type === 'dev_events') {
        // Room-level dev unlock counts too: after a silent reconnect the new socket's
        // per-connection isDev flag is gone until the client re-auths — the room keeps
        // the flag, so dev reads don't dead-end (the client still pops a renew form on
        // a real rejection).
        if (!isDev && !(roomId && rooms[roomId]?.devUnlocked)) { ws.send(JSON.stringify({ type: 'error', error: 'Dev access required' })); return; }
        const r = roomId && rooms[roomId];
        ws.send(JSON.stringify({
          type: 'dev_events',
          events: r?.game?.events ? r.game.events.slice(-1000) : [],
          log: r?.game?.log ? r.game.log.slice(-300) : [],
        }));
        return;
      }

      if (type === 'join_spectator') {
        const { room } = msg;
        if (!isNonEmptyString(room, 12)) { ws.send(JSON.stringify({type:'error',error:'Room required'})); return; }
        const rid = room.toUpperCase();
        const r = rooms[rid];
        if (!r) { ws.send(JSON.stringify({type:'error',error:'Room not found'})); return; }
        spectatorId = uuidv4(); roomId = rid;
        if (!r.spectators) r.spectators = {};
        r.spectators[spectatorId] = ws;
        if (isDev) r.devUnlocked = true;
        ws.send(JSON.stringify({type:'joined_spectator', roomId}));
        ws.send(JSON.stringify({type:'state_update', state: r.game.stateFor(null, {spectator:true, dev: isDev})}));
        return;
      }

      if (type === 'join') {
        const { name, room } = msg;
        if (!isNonEmptyString(name, MAX_NAME_LEN) || !isNonEmptyString(room, 12)) {
          ws.send(JSON.stringify({type:'error',error:`Name (max ${MAX_NAME_LEN} chars) and room required`})); return;
        }
        const rid = room.toUpperCase();
        const r   = rooms[rid];
        if (!r) { ws.send(JSON.stringify({type:'error',error:'Room not found'})); return; }

        // Reconnect: player ID already known and exists in game
        if (typeof msg.playerId === 'string' && r.game.players[msg.playerId]) {
          playerId = msg.playerId; roomId = rid;
          // If an old connection for this player is still registered (e.g. a
          // flaky mobile network hasn't fired its 'close' event yet even though
          // the client already reconnected on a new socket), explicitly close
          // it rather than leaving it to linger. Without this, the old socket
          // could sit around and its eventual belated 'close' would otherwise
          // (see the guard below) be harmless — but closing it here also means
          // a genuine second tab/device joining as the same player cleanly
          // kicks the first one instead of both silently fighting over who
          // gets broadcasts.
          const oldWs = r.clients[playerId];
          if (oldWs && oldWs !== ws && oldWs.readyState === WebSocket.OPEN) {
            try { oldWs.close(); } catch { /* already closing */ }
          }
          r.clients[playerId] = ws;
          r.game.reconnectPlayer(playerId);
          if (isDev) { r.devUnlocked = true; (r.devPids = r.devPids || new Set()).add(playerId); }
          ws.send(JSON.stringify({type:'joined',playerId,roomId,isHost:r.game.players[playerId].isHost}));
          broadcastState(roomId); syncLoading(roomId); return;
        }

        // New player
        playerId = uuidv4(); roomId = rid;
        const result = r.game.addPlayer(playerId, name);
        if (result.error) { ws.send(JSON.stringify({type:'error',error:result.error})); return; }
        // Host continuity: in a WAITING room the host seat can drift onto a bot (their
        // human left earlier, the seat moved on via removePlayer's hand-off). If a human
        // comes back through the room browser / join screen in that situation, they take
        // the host flag — otherwise they sit in the lobby forever with "Waiting for the
        // host to start the game…".
        if (r.game.phase === 'waiting') {
          const hostSeat = Object.keys(r.game.players).map(id => r.game.players[id]).find(p => p && p.isHost) || null;
          const hostIsHuman = !!hostSeat && !hostSeat.isBot && !!hostSeat.connected;
          if (!hostIsHuman) {
            const joiner = r.game.players[playerId];
            joiner.isHost = true;
            if (hostSeat) hostSeat.isHost = false;
            try { r.game.recordEvent('host_transfer', { from: hostSeat?.id || null, to: playerId }); } catch { /* ignore */ }
          }
        }
        r.clients[playerId] = ws;
        if (isDev) { r.devUnlocked = true; (r.devPids = r.devPids || new Set()).add(playerId); }
        ws.send(JSON.stringify({type:'joined',playerId,roomId,isHost:r.game.players[playerId].isHost}));
        broadcastState(roomId); syncLoading(roomId); return;
      }

      // Explicit "Leave Game" from the in-game menu. The socket stays open so the
      // player can create/join another room, but the old seat is released at once:
      // a mid-game seat is handed to a bot (see Game.removePlayer) so the remaining
      // table never freezes waiting for a player who already walked away.
      // Once the board is empty the room code is cancelled — same contract as a
      // disconnect, so leaving the LAST seat always frees the code right away.
      if (type === 'leave_room') {
        const rid = roomId;
        const r = rid && rooms[rid];
        if (r && playerId) {
          const phaseAtLeave = r.game.phase;
          r.game.removePlayer(playerId);
          delete r.clients[playerId];
          if (r.devPids) r.devPids.delete(playerId);
          // Lobby seats are ephemeral: wipe the leaving player's seat outright (after
          // removePlayer's host hand-off ran) so the room never keeps ghost/disconnected
          // seats around — and a later rejoin into this room starts from a clean roster.
          if (phaseAtLeave === 'waiting') {
            delete r.game.players[playerId];
            r.game.playerOrder = (r.game.playerOrder || []).filter(id => id !== playerId);
          }
          maybeDiscardRoom(rid);
          broadcastState(rid);
          syncLoading(rid);
        }
        playerId = null; roomId = null;
        ws.send(JSON.stringify({ type: 'left_room' }));
        return;
      }

      // ── R30 dev report store — readable before joining a room (menu screens too) ──
      if (type === 'reports_list' || type === 'reports_get' || type === 'reports_resolve') {
        // Same room-level fallback as dev_events: a socket whose dev session was lost on
        // a silent reconnect can still refresh reports while a dev is present in its room.
        if (!isDev && !(roomId && rooms[roomId]?.devUnlocked)) { ws.send(JSON.stringify({ type:'error', error:'Dev access required' })); return; }
        if (type === 'reports_list') ws.send(JSON.stringify({ type: 'reports_list', reports: listReports(), open: openCount() }));
        else if (type === 'reports_get') ws.send(JSON.stringify({ type: 'reports_get', report: isNonEmptyString(msg.code, 64) ? getReport(msg.code) : null }));
        else {
          const up = isNonEmptyString(msg.code, 64) ? setResolved(msg.code, !!msg.resolved) : null;
          ws.send(JSON.stringify({ type: 'reports_resolve_done', ...(up || { code: String(msg.code||'').slice(0,64), error: 'not found' }), open: openCount() }));
        }
        return;
      }

      if (!playerId || !roomId) { ws.send(JSON.stringify({type:'error',error:'Not in a game'})); return; }
      const room_obj = rooms[roomId]; if (!room_obj) return;
      const game = room_obj.game;

      const send_err = e => {
        // The user-visible toast is itself a logged event: reports can show what a
        // player was told, not just what they did.
        try { game.recordEvent('notify', { pid: playerId, note: 'error', text: String(e).slice(0, 200) }); } catch { /* ignore */ }
        ws.send(JSON.stringify({ type:'error', error:e }));
      };
      const handle = (fn, ...args) => {
        const r = fn(...args);
        if (r?.error) {
          try { game.recordEvent?.('action_error', { pid: playerId, action: type, error: r.error }); } catch { /* ignore */ }
          send_err(r.error); broadcastState(roomId);
        }
        else {
          broadcastState(roomId);
          if (r?.gameOver) broadcast(roomId, {type:'game_over', winner:r.winner, name:game.players[r.winner]?.name});
        }
      };

      switch (type) {
        case 'update_settings':
          if (!game.players[playerId]?.isHost) { send_err('Only host'); return; }
          game.updateSettings(msg.settings && typeof msg.settings === 'object' ? msg.settings : {}); broadcastState(roomId); break;
        case 'add_bot': {
          if (!game.players[playerId]?.isHost) { send_err('Only host can add bots'); return; }
          const difficulty = ['easy','medium','hard'].includes(msg.difficulty) ? msg.difficulty : 'medium';
          const name = isNonEmptyString(msg.name, MAX_NAME_LEN) ? msg.name : undefined;
          handle(game.addBot.bind(game), name, difficulty);
          syncLoading(roomId);
          break;
        }
        case 'remove_bot': {
          if (!game.players[playerId]?.isHost) { send_err('Only host can remove bots'); return; }
          if (!isNonEmptyString(msg.botId, 64)) { send_err('botId required'); return; }
          handle(game.removeBot.bind(game), msg.botId);
          break;
        }
        case 'start_game':
          if (!game.players[playerId]?.isHost) { send_err('Only host can start'); return; }
          if (game.phase !== 'waiting') { send_err('Game already started'); return; }
          beginLoading(roomId, game);
          break;
        case 'back_to_lobby': {
          // "Play again": keep the room code and its seats alive, but return the
          // whole table to the lobby to start another match with the same settings.
          if (game.phase === 'waiting') { broadcastState(roomId); return; }
          const r = game.resetToLobby();
          if (r?.error) { send_err(r.error); return; }
          for (const pid of Object.keys(room_obj.clients)) {
            if (!game.players[pid]) delete room_obj.clients[pid];
          }
          if (room_obj.devPids) {
            for (const pid of [...room_obj.devPids]) if (!game.players[pid]) room_obj.devPids.delete(pid);
          }
          broadcastState(roomId);
          break;
        }
        case 'art_progress': {
          const L = loadingRooms.get(roomId);
          if (!L || game.players[playerId]?.isBot) break;
          const pct = Math.max(0, Math.min(100, Math.round(Number(msg.pct) || 0)));
          if (L.pids[playerId] === pct) break;
          L.pids[playerId] = pct;
          L.tracked = true;
          broadcast(roomId, { type: 'art_progress', playerId, pct });
          if (loadingReady(game, L)) finishLoading(roomId);
          break;
        }
        // ── R30: client UI trail + bug reports ──────────────────────────────
        case 'ui_event': {
          // One on-screen interaction (click, modal open, animation…) folded into
          // the global match log so reports carry the user's side of the story.
          if (!isNonEmptyString(msg.ev, 48)) break;
          try { game.recordEvent('ui_event', { pid: playerId, ev: msg.ev, d: msg.d == null ? undefined : String(msg.d).slice(0, 160) }); } catch { /* ignore */ }
          break;
        }
        case 'bug_report': {
          if (room_obj._lastReportTs && Date.now() - room_obj._lastReportTs < 5000) { send_err('Slow down — one report every 5 seconds'); break; }
          room_obj._lastReportTs = Date.now();
          const cards = (Array.isArray(msg.cards) ? msg.cards : []).slice(0, 60)
            .map(c => ({ id: String(c?.id ?? '').slice(0, 48), name: String(c?.name ?? '').slice(0, 80), owner: String(c?.owner ?? '').slice(0, 40) }));
          const tags = (Array.isArray(msg.tags) ? msg.tags : []).slice(0, 12).map(t => String(t).slice(0, 40));
          const p = game.players[playerId];
          const rep = addReport({
            roomId,
            reporter: { pid: playerId, name: p?.name || '?', isBot: !!p?.isBot },
            cards, tags,
            desc: String(msg.desc || '').slice(0, 4000),
            clientEvents: Array.isArray(msg.clientEvents) ? msg.clientEvents.slice(-600) : [],
            meta: {
              phase: game.phase,
              currentPlayer: game.playerOrder[game.currentPlayerIndex] ? game.players[game.playerOrder[game.currentPlayerIndex]]?.name : null,
              winCondition: game.settings?.winCondition, winner: game.winner || null,
              expansions: game.settings?.expansions || [],
              stables: game.playerOrder.map(pid => `${game.players[pid]?.name}: ${game.players[pid]?.stable.length || 0}🦄/${game.players[pid]?.hand.length || 0}✋`),
              pendingEffect: game.pendingEffect?.type || null,
              pendingEffectSource: game.pendingEffect?.sourceName || game.pendingEffect?.sourceCard?.name || null,
              pendingCard: game.pendingCard?.card?.name || null,
              neighWindow: !!game.neighWindow, superNeighWindow: !!game.superNeighWindow,
              log: (game.log || []).slice(-40).map(l => l.msg),
            },
            events: game.events.slice(-1500),
          });
          game.recordEvent('bug_report', { pid: playerId, code: rep.code, cards: cards.map(c => c.name).slice(0, 10), tags });
          ws.send(JSON.stringify({ type: 'bug_report_saved', code: rep.code }));
          broadcastState(roomId);
          break;
        }
        case 'draw_card':        handle(game.drawCard.bind(game), playerId); break;
        case 'action_draw':      handle(game.actionDrawCard.bind(game), playerId); break;
        case 'play_card':        handle(game.playCard.bind(game), playerId, msg.cardId, msg.targetPlayerId, msg.targetCardId); break;
        case 'play_neigh':       handle(game.playInstant.bind(game), playerId, msg.cardId); break;
        case 'resolve_neigh': {
          // Fallback only. The acting player normally never sends this: the window
          // closes by itself (settleNeigh) as soon as every opponent who could Neigh
          // has played one or passed, or immediately if nobody holds a Neigh. It is
          // only useful when an opponent who DOES hold a Neigh has gone AFK and
          // never answers — so it is refused while anyone is still pending until the
          // MIN_NEIGH_WAIT_MS grace period has run out. (bot.js and the in-process
          // engine tests call game.resolveNeigh() directly and are not subject to this.)
          if (game.neighPendingResponders().length > 0) {
            const openedAt = game.neighWindowOpenedAt;
            const remaining = openedAt ? MIN_NEIGH_WAIT_MS - (Date.now() - openedAt) : 0;
            if (remaining > 0) { send_err('Give opponents a moment to respond'); return; }
          }
          handle(game.resolveNeigh.bind(game), playerId);
          break;
        }
        case 'pass_neigh': handle(game.passNeigh.bind(game), playerId); break;
        case 'resolve_effect':   handle(game.resolvePendingEffect.bind(game), playerId, msg.selectedCardIds, msg.extra); break;
        case 'art_ready': {
          if (game.artReadyPlayers) game.artReadyPlayers.add(playerId);
          broadcastState(roomId);
          break;
        }
        case 'debug_action':     handle(game.debugAction.bind(game), playerId, msg.action, msg.payload||{}); break;
        case 'chat': {
          if (!isNonEmptyString(msg.text, MAX_CHAT_LEN)) return;
          const name = game.players[playerId]?.name || '?';
          broadcast(roomId, {type:'chat', name, text:msg.text}); break;
        }
        default: send_err(`Unknown: ${type}`);
      }
    } catch (err) {
      console.error('[UU] Error handling message (ignored, connection kept alive):', err);
      try { ws.send(JSON.stringify({type:'error', error:'Internal error processing your request'})); } catch { /* socket may already be closed */ }
    }
  });

  ws.on('close', () => {
    // Only tear down if THIS socket is still the one on record for this player.
    // A newer connection may have already superseded it (reconnect, or a second
    // tab/device) — in that case this is a stale/zombie socket's belated close
    // event, and acting on it would wrongly mark an actively-connected player
    // as offline and, worse, delete the NEW working socket's registration,
    // silently cutting the player off again until another refresh.
    if (playerId && roomId && rooms[roomId] && rooms[roomId].clients[playerId] === ws) {
      const room_obj = rooms[roomId];
      room_obj.game.removePlayer(playerId);
      delete room_obj.clients[playerId];
      // Nobody left the table → the room code is free again (see maybeDiscardRoom).
      maybeDiscardRoom(roomId);
      broadcastState(roomId);
      syncLoading(roomId);
    }
    if (spectatorId && roomId && rooms[roomId]?.spectators?.[spectatorId] === ws) {
      delete rooms[roomId].spectators[spectatorId];
    }
  });
});

// Started directly (`node index.js`) → listen. Required by test_server_layer.js → the test picks the port.
if (require.main === module) {
  const PORT = process.env.PORT || 3001;
  server.listen(PORT, () => console.log(`🦄 Unstable Unicorns on port ${PORT} (engine build ${ENGINE_BUILD.slice(0, 16)})`));
}
module.exports = { server, wss, rooms, broadcastState };

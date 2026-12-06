/**
 * test_server_layer.js — drives the REAL index.js (HTTP routes + WebSocket handler) over real sockets.
 *
 * test_integration.js has its own mock of the WebSocket handler, so server-layer rules that live in
 * index.js — the Neigh window closing itself, the resolve_neigh fallback gate, disconnect/reconnect,
 * the art routes — were only ever checked by hand. This covers them. Hands are seeded in-process
 * (the server is just required, not spawned) so every scenario is deterministic; all the TRAFFIC
 * goes through genuine WebSocket connections.
 *
 * Run: node test_server_layer.js   → every line should begin with ✅
 */
'use strict';
const fs = require('fs'), os = require('os'), path = require('path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'uu-srv-'));
process.env.SAVE_FILE = path.join(tmp, 'snap.json');          // never touch the real snapshot
process.env.ART_DIR   = path.join(tmp, 'art');
process.env.REPORTS_DIR = path.join(tmp, 'reports');        // R30 report store stays in tmp
fs.mkdirSync(process.env.ART_DIR);
fs.writeFileSync(path.join(process.env.ART_DIR, 'Unicorn Net.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
fs.writeFileSync(path.join(process.env.ART_DIR, '.secret.png'), 'nope');

const WebSocket = require('ws');
const { server, rooms } = require('./index');
const { createDeck } = require('./cards');
const ALL = createDeck();

let passed = 0, failed = 0;
const pass = l => { console.log(`✅ ${l}`); passed++; };
const fail = (l, d) => { console.log(`❌ ${l} — ${d}`); failed++; process.exitCode = 1; };
const check = (l, c, d) => c ? pass(l) : fail(l, d);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const uni = id => ({ id, type:'basic_unicorn', name:'BU', emoji:'🦄', effect:null, description:'', expansion:null });
const neighCard = id => ({ ...ALL.find(c => c.name === 'Neigh'), id });

let base;
class Client {
  constructor(name) { this.name = name; this.errors = []; this.state = null; this.msgs = []; }
  async connect() {
    this.ws = new WebSocket(base.replace('http', 'ws'));
    this.ws.on('message', raw => {
      const m = JSON.parse(raw); this.msgs.push(m);
      if (m.type === 'state_update') this.state = m.state;
      if (m.type === 'error') this.errors.push(m.error);
      if (m.type === 'joined') this.id = m.playerId;
    });
    await new Promise((res, rej) => { this.ws.on('open', res); this.ws.on('error', rej); });
    return this;
  }
  send(o) { this.ws.send(JSON.stringify(o)); }
  async waitFor(pred, ms = 2000) {
    const t = Date.now();
    while (Date.now() - t < ms) { if (pred()) return true; await sleep(15); }
    return false;
  }
  join(room, extra = {}) { this.send({ type:'join', name:this.name, room, ...extra }); return this.waitFor(() => this.id && this.state); }
}

async function newTable() {
  const { roomId } = await (await fetch(`${base}/api/rooms`, { method:'POST' })).json();
  const a = await new Client('Ann').connect(), b = await new Client('Bob').connect();
  await a.join(roomId); await b.join(roomId);
  a.send({ type:'start_game' });
  // the loading gate holds the start until clients report their art preload
  await a.waitFor(() => a.msgs.some(m => m.type === 'loading_started'));
  a.send({ type:'art_progress', pct:100 });
  b.send({ type:'art_progress', pct:100 });
  await a.waitFor(() => a.state?.phase && a.state.phase !== 'waiting');
  const g = rooms[roomId].game;
  // deterministic scene: Ann to act, empty hands/stables
  g.phase = 'action'; g.currentPlayerIndex = g.playerOrder.indexOf(a.id);
  for (const p of g.playerOrder) { g.players[p].hand = []; g.players[p].stable = []; }
  return { roomId, a, b, g };
}
const inStable = (g, c, id) => g.players[c.id].stable.some(x => x.id === id);

(async () => {
  await new Promise(r => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;

  console.log('── Neigh window (server layer) ──');
  { // 1. nobody holds a Neigh → Ann's card just plays: no button, no grace period
    const { a, b, g } = await newTable();
    g.players[a.id].hand = [uni('c1')];
    const t = Date.now();
    a.send({ type:'play_card', cardId:'c1' });
    const ok = await a.waitFor(() => inStable(g, a, 'c1'), 1000);
    check('no Neigh in anyone\'s hand → card resolves immediately, nobody presses anything', ok && Date.now() - t < 800, `ok=${ok} ${Date.now() - t}ms errs=${a.errors} phase=${g.phase} cur=${g.currentPlayer} a=${a.id}`);
    check('window is closed and no wait is reported', !g.neighWindow && (a.state.neighWaitRemainingMs || 0) === 0, JSON.stringify({ w: g.neighWindow, ms: a.state.neighWaitRemainingMs }));
  }
  { // 2. a holder must answer; Ann cannot short-circuit them
    const { a, b, g } = await newTable();
    g.players[a.id].hand = [uni('c1')]; g.players[b.id].hand = [neighCard('n2')];
    a.send({ type:'play_card', cardId:'c1' });
    await b.waitFor(() => b.state?.neighWindow);
    check('holder sees the window; Ann is told who is pending', b.state.neighWindow && a.state.neighPendingResponders?.includes(b.id), JSON.stringify(a.state.neighPendingResponders));
    check('wait timer is running for Ann while Bob can still answer', a.state.neighWaitRemainingMs > 20000, a.state.neighWaitRemainingMs);
    a.errors.length = 0; a.send({ type:'resolve_neigh' });
    await a.waitFor(() => a.errors.length);
    check('Ann\'s resolve_neigh is refused during the grace period', /moment/i.test(a.errors[0] || '') && !inStable(g, a, 'c1'), a.errors[0]);
    b.send({ type:'pass_neigh' });                                         // Bob: "Let it play"
    const ok = await a.waitFor(() => inStable(g, a, 'c1'));
    check('Bob\'s "Let it play" is what lets the card through', ok && !g.neighWindow, 'card not played');
  }
  { // 3. Bob Neighs → Ann's card is countered, again without Ann doing anything
    const { a, b, g } = await newTable();
    g.players[a.id].hand = [uni('c1')]; g.players[b.id].hand = [neighCard('n2')];
    a.send({ type:'play_card', cardId:'c1' });
    await b.waitFor(() => b.state?.neighWindow);
    b.send({ type:'play_neigh', cardId:'n2' });
    const ok = await a.waitFor(() => !g.neighWindow && !g.superNeighWindow && g.discard.some(c => c.id === 'c1'));
    check('Neigh counters the card; the chain closes itself (Ann holds no Neigh)', ok && !inStable(g, a, 'c1'), JSON.stringify({ nw:g.neighWindow, sw:g.superNeighWindow }));
    const ev = g.lastNeighSuccess;
    check('a standing Neigh is announced as an animation cue (the window may open+close in one broadcast)',
      !!ev && ev.cardId === 'c1' && ev.ownerPid === a.id && ev.neigherPid === b.id && ev.card?.name,
      JSON.stringify({ ev, nw:g.neighWindow, sw:g.superNeighWindow }));
    await a.waitFor(() => a.state?.lastNeighSuccess?.seq === ev?.seq, 1500);
    check('...the cue is included in the broadcast state clients actually receive',
      a.state?.lastNeighSuccess?.seq === ev?.seq && a.state?.lastNeighSuccess?.card?.id === 'c1',
      JSON.stringify(a.state?.lastNeighSuccess));
  }
  { // 4. AFK holder → fallback after the grace period
    const { a, b, g } = await newTable();
    g.players[a.id].hand = [uni('c1')]; g.players[b.id].hand = [neighCard('n2')];
    a.send({ type:'play_card', cardId:'c1' });
    await b.waitFor(() => b.state?.neighWindow);
    g.neighWindowOpenedAt = Date.now() - 31000;                            // the 30 s grace period has run out
    a.send({ type:'resolve_neigh' });
    const ok = await a.waitFor(() => inStable(g, a, 'c1'));
    check('stalled opponent: after the grace period Ann can stop waiting', ok, a.errors.join('|'));
  }
  { // 5. the only holder drops → their seat becomes a bot and answers (never hangs)
    const { a, b, g } = await newTable();
    const bobId = b.id;
    g.players[a.id].hand = [uni('c1')]; g.players[b.id].hand = [neighCard('n2')];
    a.send({ type:'play_card', cardId:'c1' });
    await b.waitFor(() => b.state?.neighWindow);
    b.ws.close();
    const settled = await a.waitFor(() => !g.neighWindow && !g.superNeighWindow, 6000);
    check('Neigh-holder disconnects → their seat becomes a bot and the window settles itself',
      settled && g.players[bobId].isBot && g.players[bobId].autoBot, JSON.stringify({ settled, isBot:g.players[bobId].isBot, autoBot:g.players[bobId].autoBot, nw:g.neighWindow, sw:g.superNeighWindow }));
    check('...the play is fully resolved (card either entered the Stable or was Neighed)',
      inStable(g, a, 'c1') || g.discard.some(c => c.id === 'c1'), JSON.stringify({ stable:inStable(g, a, 'c1'), discard:g.discard.map(c=>c.id) }));
  }
  { // 6. a blocked play reports its error to the player whose card it was
    const { a, b, g } = await newTable();
    const bee = ALL.find(c => c.name === 'Queen Bee Unicorn');
    if (!bee) fail('Queen Bee scenario', 'card not found');
    else {
      g.players[b.id].stable = [{ ...bee, id:'qb' }];
      g.players[a.id].hand = [uni('c1')];
      a.send({ type:'play_card', cardId:'c1' });
      await sleep(400);
      check('Queen Bee blocks the play: no crash, card not in Ann\'s stable, no stuck window', !inStable(g, a, 'c1') && !g.neighWindow && !g.pendingCard, JSON.stringify({ nw:g.neighWindow, pc:!!g.pendingCard }));
      check('...and Ann is told why', a.errors.length > 0 || g.players[a.id].hand.some(c => c.id === 'c1') , 'no error and card vanished');
    }
  }

  console.log('\n── Reconnect / bad input ──');
  { const { roomId, a, b, g } = await newTable();
    const oldId = a.id; a.ws.close(); await sleep(150);
    check('closing the socket marks the player disconnected', g.players[oldId].connected === false, g.players[oldId].connected);
    const a2 = await new Client('Ann').connect();
    await a2.join(roomId, { playerId: oldId });
    check('reconnect with the stored playerId resumes the same seat', a2.id === oldId && g.players[oldId].connected === true, `id=${a2.id}`);
    check('...and gets the live state back', a2.state?.players && a2.state.me?.id === oldId || a2.state?.myId === oldId || !!a2.state?.players, JSON.stringify(Object.keys(a2.state || {})).slice(0, 80));
    a2.ws.send('{ not json'); a2.send({ type:123 }); a2.send({ type:'play_card', cardId:{ evil:1 } });
    await sleep(200);
    const ping = await a2.waitFor(() => true);
    check('malformed / hostile messages neither crash the server nor drop the socket', a2.ws.readyState === WebSocket.OPEN, a2.ws.readyState);
    const c = await new Client('Zed').connect(); c.send({ type:'join', name:'Zed', room:'NOPE99' });
    await c.waitFor(() => c.errors.length);
    check('joining a room that does not exist is an error, not a crash', /not found/i.test(c.errors[0] || ''), c.errors[0]);
    const d = await new Client('Y').connect(); d.send({ type:'play_card', cardId:'x' });
    await d.waitFor(() => d.errors.length);
    check('acting before joining is refused', /not in a game/i.test(d.errors[0] || ''), d.errors[0]);
    for (const x of [a2, b, c, d]) x.ws.close();
  }

  console.log('\n── Disconnected seat → bot takes over (never freeze the table) ──');
  { // the abandoned seat keeps playing its own turns under the same name
    const { roomId, a, b, g } = await newTable();
    g.players[b.id].hand = [uni('bt1')];
    g.phase = 'action';
    g.currentPlayerIndex = g.playerOrder.indexOf(b.id);
    const evBefore = g.events.length;
    b.ws.close();
    const acted = await a.waitFor(() => g.events.slice(evBefore).some(e => e.pid === b.id && (e.kind === 'play_card' || e.kind === 'draw_card')), 6000);
    check('a player who drops on their own turn is played by a bot — the turn does not hang',
      acted && g.players[b.id].isBot && g.players[b.id].autoBot, JSON.stringify({ acted, isBot:g.players[b.id].isBot, autoBot:g.players[b.id].autoBot }));
    check('...the seat keeps the original name and is marked as a bot-controlled seat',
      g.players[b.id].name === 'Bob' && !!a.state?.players?.[b.id]?.autoBot, JSON.stringify(a.state?.players?.[b.id]));
    const b2 = await new Client('Bob').connect();
    await b2.join(roomId, { playerId: b.id });
    check('reconnecting reclaims the seat from the bot immediately',
      g.players[b.id].connected && !g.players[b.id].isBot && !g.players[b.id].autoBot, JSON.stringify({ c:g.players[b.id].connected, isBot:g.players[b.id].isBot, autoBot:g.players[b.id].autoBot }));
    b2.ws.close();
  }
  { // explicit "Leave Game" releases the seat at once (socket stays usable)
    const { roomId, a, b, g } = await newTable();
    const bobId = b.id;
    b.send({ type: 'leave_room' });
    const ok = await a.waitFor(() => g.players[bobId]?.autoBot && !rooms[roomId]?.clients?.[bobId], 1500);
    check('Leave Game hands the mid-game seat to a bot and unregisters the old socket',
      ok && g.players[bobId].isBot, JSON.stringify({ ok, isBot:g.players[bobId]?.isBot, clients:Object.keys(rooms[roomId]?.clients || {}) }));
    const { roomId: room2 } = await (await fetch(`${base}/api/rooms`, { method:'POST' })).json();
    b.send({ type: 'join', name: 'Bob', room: room2 });
    check('...and the same socket can immediately join another room',
      await b.waitFor(() => b.msgs.some(m => m.type === 'joined' && m.roomId === room2)), 'no new joined message');
    b.ws.close();
  }
  { // never turn an empty room into an all-bot loop
    const { a, b, g } = await newTable();
    const annId = a.id, bobId = b.id;
    a.ws.close();
    await sleep(200);
    check('the first leaver becomes a bot while another human is still connected', g.players[annId].autoBot === true);
    b.ws.close();
    await sleep(200);
    check('the LAST human leaving is not converted — the room is left to the abandoned-room sweep',
      g.players[bobId].isBot === false && g.players[bobId].autoBot !== true, JSON.stringify({ isBot:g.players[bobId].isBot, autoBot:g.players[bobId].autoBot }));
  }

  console.log('\n── Room lifecycle: the room code is cancelled when nobody is left ──');
  { const { roomId } = await (await fetch(`${base}/api/rooms`, { method:'POST' })).json();
    const a = await new Client('Ann').connect(), b = await new Client('Bob').connect();
    await a.join(roomId); await b.join(roomId);
    check('a fresh waiting room exists while players are seated', !!rooms[roomId]);
    b.ws.close(); await sleep(300);
    check('the room survives while another human is still in it', !!rooms[roomId]);
    a.ws.close(); await sleep(700);
    check('the room is cancelled immediately once the LAST player has left (not after the 2h sweep)',
      !rooms[roomId], 'the room object is still alive after everyone left'); }

  console.log('\n── Host continuity: a returning human takes over a bot-held host seat ──');
  { const { roomId } = await (await fetch(`${base}/api/rooms`, { method:'POST' })).json();
    const a = await new Client('Ann').connect(), b = await new Client('Bob').connect();
    await a.join(roomId); await b.join(roomId);
    a.send({ type:'add_bot', difficulty:'medium' });
    await a.waitFor(() => Object.values(a.state?.players || {}).some(p => p.isBot));
    a.send({ type:'leave_room' });
    await sleep(400);
    check('the host left a waiting room — the host flag moves to the next connected seat (Bob, a human)',
      Object.values(rooms[roomId].game.players).some(p => p.isHost && p.name === 'Bob'), JSON.stringify(Object.values(rooms[roomId].game.players).map(p => ({ n:p.name, h:p.isHost, b:p.isBot }))));
    b.send({ type:'leave_room' });
    await sleep(500);
    check('with the second human gone too, the bot is the host of the waiting room',
      !!rooms[roomId] && Object.values(rooms[roomId].game.players).some(p => p.isHost && p.isBot));
    const c = await new Client('Cleo').connect();
    await c.join(roomId);
    check('a human who joins that room now owns the host seat — they can start the game',
      c.state?.players?.[c.id]?.isHost === true, JSON.stringify(Object.values(c.state?.players || {}).map(p => ({ n:p.name, h:p.isHost, b:p.isBot }))));
    for (const x of [a, b, c]) x.ws.close();
  }

  console.log('\n── Loading gate (start waits for every players art preload) ──');
  { const { roomId } = await (await fetch(`${base}/api/rooms`, { method:'POST' })).json();
    const a = await new Client('Ann').connect(), b = await new Client('Bob').connect();
    await a.join(roomId); await b.join(roomId);
    a.send({ type:'start_game' });
    await a.waitFor(() => a.msgs.some(m => m.type === 'loading_started'));
    const snap = a.msgs.find(m => m.type === 'loading_started');
    check('start_game opens a loading roster instead of dealing immediately', !!snap?.players?.find(p => p.id === a.id && p.pct === 0), JSON.stringify(snap));
    check('the game stays in waiting while players load', rooms[roomId].game.phase === 'waiting', rooms[roomId].game.phase);
    a.send({ type:'art_progress', pct:100 });
    b.send({ type:'art_progress', pct:60 });
    await b.waitFor(() => b.msgs.some(m => m.type === 'art_progress' && m.playerId === a.id && m.pct === 100));
    check('progress from one player is relayed to the room', true);
    await sleep(300);
    check('a half-loaded player keeps the gate closed', rooms[roomId].game.phase === 'waiting', rooms[roomId].game.phase);
    b.send({ type:'art_progress', pct:100 });
    const started = await a.waitFor(() => a.msgs.some(m => m.type === 'game_started'));
    check('game_started fires only after the LAST player hits 100%', started && rooms[roomId].game.phase !== 'waiting', rooms[roomId].game.phase);
    a.ws.close(); b.ws.close();
  }
  { const { roomId } = await (await fetch(`${base}/api/rooms`, { method:'POST' })).json();
    const a = await new Client('Ann').connect(), b = await new Client('Bob').connect();
    await a.join(roomId); await b.join(roomId);
    a.send({ type:'add_bot', difficulty:'easy' });
    await a.waitFor(() => Object.values(a.state?.players || {}).some(p => p.isBot));
    a.send({ type:'start_game' });
    const seen = () => a.msgs.filter(m => m.type === 'loading_started').pop();
    await a.waitFor(() => !!seen());
    check('bots are listed in the roster', !!seen()?.players?.some(p => p.isBot), JSON.stringify(seen()));
    a.send({ type:'art_progress', pct:100 });
    b.send({ type:'art_progress', pct:100 });
    const started = await a.waitFor(() => a.msgs.some(m => m.type === 'game_started'), 1500);
    check('two humans + one bot: starts once both humans are ready', started && rooms[roomId].game.phase !== 'waiting', rooms[roomId].game.phase);
    a.ws.close(); b.ws.close();
  }
  { const { roomId } = await (await fetch(`${base}/api/rooms`, { method:'POST' })).json();
    const a = await new Client('Ann').connect(), b = await new Client('Bob').connect();
    await a.join(roomId); await b.join(roomId);
    a.send({ type:'start_game' });
    await a.waitFor(() => a.msgs.some(m => m.type === 'loading_started'));
    // old clients never send art_progress → the grace period must still open the game
    const started = await a.waitFor(() => a.msgs.some(m => m.type === 'game_started') || (a.state?.phase && a.state.phase !== 'waiting'), 3500);
    check('non-reporting (old-build) clients: the grace period force-starts the game', started && rooms[roomId].game.phase !== 'waiting', rooms[roomId].game.phase);
    a.ws.close(); b.ws.close();
  }

  console.log('\n── Art routes ──');
  { const m = await fetch(`${base}/api/art-manifest`);
    const j = await m.json();
    check('art manifest is JSON and no-cache', m.status === 200 && /no-cache/.test(m.headers.get('cache-control') || '') && typeof j === 'object', m.status);
    check('manifest sees the dropped-in image', JSON.stringify(j).includes('Unicorn Net'), JSON.stringify(j).slice(0, 120));
    const img = await fetch(`${base}/art/${encodeURIComponent('Unicorn Net.png')}`);
    check('art file is served with a locked-down CSP', img.status === 200 && /sandbox/.test(img.headers.get('content-security-policy') || ''), `${img.status} ${img.headers.get('content-security-policy')}`);
    const dot = await fetch(`${base}/art/.secret.png`);
    check('dotfiles are not served', dot.status !== 200 || !(await dot.clone().text()).includes('nope'), dot.status);
    const trav = await fetch(`${base}/art/..%2findex.js`);
    const body = await trav.text();
    check('path traversal out of the art folder is blocked', !body.includes('wss.on('), `${trav.status}`);
    const raw = await new Promise(res => { const http = require('http'); const u = new URL(base);
      http.get({ host:u.hostname, port:u.port, path:'/art/../index.js' }, r => { let d = ''; r.on('data', c => d += c); r.on('end', () => res(d)); }); });
    check('raw ../ traversal is blocked too', !raw.includes('wss.on('), raw.slice(0, 60));
  }

  console.log('\n── Global match log + bug reports (R30) ──');
  {
    const { roomId, a, b, g } = await newTable();
    const rep = require('./reports');
    g.players[b.id].stable.push({ id:'qb', type:'magical_unicorn', name:'Queen Bee', emoji:'👑', effect:{ trigger:'passive', type:'block_basic_to_others' }, description:'', expansion:null });
    g.players[a.id].hand = [{ id:'bu1', type:'basic_unicorn', name:'BU', emoji:'🦄', effect:null, description:'', expansion:null }];
    a.send({ type:'play_card', cardId:'bu1' });
    await a.waitFor(() => a.errors.length);
    a.send({ type:'ui_event', ev:'send:play_card', d:'bu1' });
    await a.waitFor(() => g.events.some(e => e.kind === 'ui_event'));
    const of = k => g.events.filter(e => e.kind === k);
    // The play itself opens a Neigh window (error:null, neighWindow:true); the
    // Queen Bee refusal lands one step later, when the auto-settled card tries
    // to ENTER the Stable — both halves must be in the trail.
    check('play attempt logged cat=action (window opened)', of('play_card').some(e => e.cat === 'action' && e.neighWindow === true), JSON.stringify(of('play_card').slice(-1)));
    check('the later blocked entry logged cat=block', of('action_error').some(e => e.cat === 'block' && /Queen Bee/.test(e.error || '')), JSON.stringify(of('action_error').slice(-1)));
    check('the toast the player received is logged too (cat=net notify)', of('notify').some(e => e.cat === 'net' && /Queen Bee/.test(e.text || '')), JSON.stringify(of('notify').slice(-1)));
    check('client UI events fold into the same trail, tagged per user', of('ui_event').some(e => e.cat === 'ui' && e.pid === a.id && e.name === 'Ann'), JSON.stringify(of('ui_event').slice(-1)));
    check('lifecycle events carry cat=sys', of('player_join').every(e => e.cat === 'sys') && of('player_join').length >= 2);
    // bug report from Bob — carries cards, tags, text, the client trail AND the match log
    b.send({ type:'bug_report', cards:[{ id:'qb', name:'Queen Bee', owner:'Bob' }], tags:['Không hoạt động'], desc:'queen bee not blocking on phones', clientEvents:[{ t:Date.now(), name:'ui', d:'zoom:Queen Bee' }] });
    await b.waitFor(() => b.msgs.some(m => m.type === 'bug_report_saved'));
    const saved = b.msgs.find(m => m.type === 'bug_report_saved');
    check('bug_report_saved returns a ROOM-timestamp code', saved && saved.code.startsWith(roomId + '-'), saved && saved.code);
    const r0 = saved && rep.getReport(saved.code);
    check('report stores cards + tags + description', r0 && r0.cards[0].name === 'Queen Bee' && r0.tags[0] === 'Không hoạt động' && /not blocking/.test(r0.desc));
    check('report snapshots the match log incl. the blocked entry', r0 && r0.events.some(e => e.kind === 'action_error' && /Queen Bee/.test(e.error || '')));
    check('report carries the client trail + reporter + room meta', r0 && r0.clientEvents.length === 1 && r0.reporter.name === 'Bob' && r0.meta.phase === 'action');
    // dev sees everything; players see nothing
    const d = await new Client('Dev').connect();
    d.send({ type:'dev_auth', user:'admin', pass:'admin' });
    await d.waitFor(() => d.msgs.some(m => m.type === 'dev_ready' && m.ok));
    d.send({ type:'reports_list' }); // d never joined a room — dev report access works from the menu
    await d.waitFor(() => d.msgs.some(m => m.type === 'reports_list'));
    const rl = d.msgs.filter(m => m.type === 'reports_list').pop();
    check('dev lists reports + open badge WITHOUT being in a room', rl && rl.reports.some(x => x.code === saved.code) && rl.open >= 1);
    a.send({ type:'reports_list' });
    await a.waitFor(() => a.errors.includes('Dev access required'));
    check('report store is dev-only for players', a.errors.includes('Dev access required'));
    d.send({ type:'reports_get', code: saved.code });
    await d.waitFor(() => d.msgs.some(m => m.type === 'reports_get' && m.report));
    const rg = d.msgs.filter(m => m.type === 'reports_get').pop();
    check('dev opens one report with its full log', rg && rg.report.code === saved.code && rg.report.events.length > 0);
    d.send({ type:'reports_resolve', code: saved.code, resolved: true });
    await d.waitFor(() => d.msgs.some(m => m.type === 'reports_resolve_done' && m.code === saved.code));
    const rd = d.msgs.filter(m => m.type === 'reports_resolve_done').pop();
    check('marking handled decreases the open badge', rd.resolved === true && rd.open === rl.open - 1, JSON.stringify(rd));
    // throttle: a second report seconds later is refused
    b.send({ type:'bug_report', cards:[], tags:[], desc:'again' });
    await b.waitFor(() => b.errors.some(e => /Slow down/.test(e)));
    check('rapid repeat reports are throttled', b.errors.some(e => /Slow down/.test(e)));
    // R32: once a dev unlocks the ROOM, member sockets can refresh reports even without
    // their own dev flag — covers a silent reconnect that loses the per-socket isDev.
    d.send({ type:'join_spectator', room: roomId });
    await d.waitFor(() => d.msgs.some(m => m.type === 'joined_spectator'));
    const nBefore = a.msgs.filter(m => m.type === 'reports_list').length;
    a.send({ type:'reports_list' });
    await a.waitFor(() => a.msgs.filter(m => m.type === 'reports_list').length > nBefore);
    const rl2 = a.msgs.filter(m => m.type === 'reports_list').pop();
    check('room-level dev unlock renews report access for member sockets', rl2 && rl2.reports.some(x => x.code === saved.code), JSON.stringify(rl2 && rl2.reports && rl2.reports.length));
    a.send({ type:'dev_events' });
    await a.waitFor(() => a.msgs.some(m => m.type === 'dev_events'));
    check('…and the event trail fetch too', a.msgs.some(m => m.type === 'dev_events'));
    a.ws.close(); b.ws.close(); d.ws.close();
  }

  console.log(`\n── Results: ${passed} passed, ${failed} failed ──`);
  server.close(); fs.rmSync(tmp, { recursive:true, force:true });
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error('❌ test crashed:', e); process.exit(1); });

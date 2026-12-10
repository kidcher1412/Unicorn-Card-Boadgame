// game.js — Unstable Unicorns game engine (fully fixed)

const fs = require('fs');
const { createDeck, createBabyUnicornDeck, shuffle, CARD_TYPES, EFFECTS } = require('./cards');
const { getExpansionCards, EXPANSIONS } = require('./expansions');
const { BASE_DECK_META, isDefaultBaseSelection, buildBaseDeckCards } = require('./baseDecks');

// mtime of this engine file — a running node process caches this module forever,
// so bug reports (game_start events) must carry the BUILD the server actually
// loaded, otherwise a stale process looks like an unfixed bug.
const ENGINE_BUILD = (() => { try { return fs.statSync(__filename).mtime.toISOString(); } catch { return 'unknown'; } })();

const PHASES = { WAITING:'waiting', BEGINNING:'beginning', DRAW:'draw', ACTION:'action', END:'end', GAME_OVER:'game_over' };
const IS_UNICORN = t => [CARD_TYPES.BABY_UNICORN, CARD_TYPES.BASIC_UNICORN, CARD_TYPES.MAGICAL_UNICORN].includes(t);

// Minimum time (ms) a Neigh/Super Neigh window must stay open before the acting
// player (the one whose card is pending, or whose Neigh most recently stood) is
// allowed to resolve/close it. Without this, the acting player — who sees the
// "Let it play" button immediately — could click it before an opponent holding a
// Neigh card even has a chance to react. bot.js already respects this exact
// value for bot-controlled actors; enforcing it here as well makes sure a human
// acting player can't shortcut past it.
const MIN_NEIGH_WAIT_MS = 30000;

// ── Shield (replacement-effect) rules ────────────────────────────────────────
// "If <a card> would be destroyed/sacrificed, you MAY <pay a cost> instead."
// One row per shield card family, replacing eight hand-copied if-blocks that
// lived inside _sacrificeCard/_destroyCard (and, in Black Knight's case, did
// something other than what the card says).
//   match : which card effect this row describes
//   scope : whose loss it can prevent — 'self' (only the shield itself),
//           'unicorn' (any OTHER Unicorn card in the owner's Stable),
//           'any' (any card in the owner's Stable)
//   how   : which kinds of removal it replaces
//   cost  : what the owner pays instead — discard N cards (their choice of
//           which), or sacrifice the shield card itself
const SHIELD_RULES = [
  // Unicorn Phoenix
  { match: e => e.trigger==='on_would_sac_destroy' && e.type==='discard_instead',      scope:'self',    how:['destroy','sacrifice'], cost:{ kind:'discard', n:1 } },
  // Dragon Protection
  { match: e => e.type==='discard_instead_of_destroy',                                scope:'any',     how:['destroy'],             cost:{ kind:'discard', n:1 } },
  // Magic Elixir
  { match: e => e.trigger==='on_sac_or_destroy' && e.type==='discard_instead',        scope:'any',     how:['destroy','sacrifice'], cost:{ kind:'discard', n:1 } },
  // Unicorn Survival Kit
  { match: e => e.trigger==='on_sac_or_destroy' && e.type==='discard_two_instead',    scope:'unicorn', how:['destroy','sacrifice'], cost:{ kind:'discard', n:2 } },
  // Blow Up Unicorn
  { match: e => e.trigger==='on_sac_or_destroy' && e.type==='sacrifice_self_instead', scope:'unicorn', how:['destroy','sacrifice'], cost:{ kind:'sacrifice_self' } },
  // Black Knight Unicorn: "you may SACRIFICE this card instead"
  { match: e => e.type==='shield_from_destroy',                                       scope:'unicorn', how:['destroy'],             cost:{ kind:'sacrifice_self' } },
  // Archangel Unicorn (Control base): "If a card in your Stable would be sacrificed or destroyed, you may DISCARD a card instead"
  { match: e => e.shieldType==='archangel',                                           scope:'any',     how:['destroy','sacrifice'], cost:{ kind:'discard', n:1 } },
  // The Rad Scientist Unicorn (Control base): "If a card in your Stable would be destroyed, you may DISCARD 2 cards instead"
  { match: e => e.shieldType==='rad_scientist',                                       scope:'any',     how:['destroy'],             cost:{ kind:'discard', n:2 } },
  // Unicorn of Conniving Artistry (Control base): "If a Unicorn card in your Stable would be destroyed, you may SACRIFICE an Upgrade or Downgrade card instead"
  { match: e => e.shieldType==='conniving_artistry',                                  scope:'unicorn', how:['destroy'],             cost:{ kind:'bribe_pay' } },
  // Unicorn Bribe (Control base): "If one of your Unicorn cards would be sacrificed or destroyed,
  // you may SACRIFICE an Upgrade or Downgrade card instead" — payment card chosen in a follow-up step.
  { match: e => e.shieldType==='bribe',                                               scope:'unicorn', how:['destroy','sacrifice'], cost:{ kind:'bribe_pay' } },
];

// R30 global match-log standard: which debug bucket each recorded event kind belongs to.
// Any new recordEvent(kind) should be listed here so reports stay filterable by category.
const EV_CATEGORIES = {
  player_join: 'sys', player_disconnect: 'sys', bot_removed: 'sys',
  host_transfer: 'sys', bot_takeover: 'sys', bot_takeover_released: 'sys', return_to_lobby: 'sys', debug_action: 'sys',
  game_start: 'sys', game_over: 'sys', turn: 'sys',
  play_card: 'action', draw_card: 'action', action_draw: 'action', play_neigh: 'neigh', pass_neigh: 'neigh', resolve_neigh: 'neigh',
  neigh_open: 'neigh', neigh_super_open: 'neigh', neigh_close: 'neigh', neigh_success: 'neigh',
  action_error: 'block', place_blocked: 'block', destroy_blocked: 'block',
  prompt: 'prompt', prompt_answer: 'prompt',
  resolve_effect: 'effect', enter_stable: 'effect', destroy: 'effect', steal: 'effect',
  sacrifice: 'effect', return_to_hand: 'effect',
  ui_event: 'ui', notify: 'net', bug_report: 'report', bot_decision: 'bot',
};

class Game {
  constructor(roomId) {
    this.id = roomId;
    this.players = {};
    this.playerOrder = [];
    this.currentPlayerIndex = 0;
    this.turnNumber = 0;
    this.phase = PHASES.WAITING;
    this.deck = [];
    this.discard = [];
    this.nursery = [];
    this.winner = null;
    this.startedAt = null;
    this.endedAt = null;
    this.lastNeigh = null;
    // Last Neigh that actually BLOCKED a card (odd chain) — a one-shot animation
    // cue for clients. `seq` increments on every success so a client can tell a new
    // blast from the previous one even when a window opened and closed between two
    // broadcasts (nobody had a Neigh, or Yay/Elusive Oceloticorn answered for them).
    this.lastNeighSuccess = null;
    this._neighSuccessSeq = 0;
    this._effectSeq = 0;
    this.effectEvents = [];
    this._srcCard = null;
    this.log = [];
    this.pendingEffect = null;
    this.pendingEffectQueue = [];
    this._turnEffectCounts = Object.create(null);
    this.neighWindow = false;
    this.neighWindowOpenedAt = null; // Date.now() timestamp of when neighWindow/superNeighWindow
                                      // most recently opened — used to enforce a minimum time
                                      // before a bot is allowed to auto-close its own window,
                                      // so a human opponent has a real chance to react.
    this.neighPassed = new Set(); // playerIds who've explicitly declined to Neigh the
                                   // currently-open window (see passNeigh()); reset whenever
                                   // the window (re)opens.
    this.pendingCard = null;
    this.superNeighWindow = false;
    this.superNeighPendingCard = null;
    this.neighChain = []; // full sequence of {card, playerId} Neigh plays in the current chain (superNeighPendingCard always mirrors the last entry, for client compat)
    this.maxPlayers = 8;
    this.minPlayers = 2;
    this.skippedPlayers = new Set();
    this._endTurnAfterEffects = false; // set by _endTurnNow() while reactions are still resolving
    this.deferAdvanceTurn = false;
    this._pendingTurnAdvance = false;
    this._advancingTurnNow = false;
    this.skippedActionPlayers = new Set();
    this.skippedDrawPlayers = new Set();
    this.extraTurns = {};
    this.removedFromGame = [];
    this.extraActionsThisTurn = 0;
    this.actionsUsedThisTurn = 0;
    this.settings = { expansions:[], baseDecks:['2nd_edition'], winCondition:7, localMode:false, debugMode:false };
    // Tracks whether the card-effect chain CURRENTLY resolving originated from a
    // MAGIC card (true) or anything else - a Unicorn, Upgrade or Downgrade (false).
    // Printed text: this card cannot be destroyed by Magic cards. Set at each dispatch entry point (_enterTrigger, _queueBeginningEffect,
    // _executeMagic, on_leave dispatch) based on the triggering card's type, and read
    // by _destroyCard's Magical Kittencorn check instead of a per-call-site literal —
    // see that check for why a single dispatch-time flag (rather than threading a
    // parameter through every intermediate call) is both correct and far less invasive
    // here: pendingEffect resolution is exclusive to one chain at a time, and
    // _maybeIntercept already captures this value into its stored `action` object at
    // offer-time, so it stays correct even across an async intercept round-trip.
    this._kittenProtects = false;
    // ── Dev/audit event log ──────────────────────────────────────────────────
    // Structured record of every player-visible action and state transition
    // (plays, neighs, effect activations/skips, steals, destroys, card movements,
    // turn changes, wins). Powers the in-app Dev Toolkit console and the per-room
    // JSONL file export; kept regardless of debugMode so history survives a
    // toggle, and capped so a long game can't grow it without bound.
    this.events = [];
    this._evSeq = 0;
  }

  // ── Global match log (R30 standard) ───────────────────────────────────────
  // ONE structured trail per room. Every entry:
  //   { seq, t, cat, kind, ...fields }
  // cat is the debug bucket:
  //   sys     joins/leaves/turns/phase/game lifecycle     action   a player attempted something
  //   block   an attempt or effect was refused (error)    neigh    Neigh/Super-Neigh windows open, answers, close
  //   prompt  the game ASKED a user to confirm/pick (and who was asked)
  //   effect  a card actually resolving (enter/leave/destroy/steal/sacrifice/steps)
  //   ui      raw client interaction events (ui_event messages relayed verbatim)
  //   net     server→user notifications (toasts, errors)  report  a bug report was filed
  recordEvent(kind, data = {}) {
    const e = { seq: ++this._evSeq, t: Date.now(), cat: EV_CATEGORIES[kind] || (data.cat) || 'flow', kind, turn: this.turnNumber || 0, phase: this.phase };
    if (data.pid && this.players[data.pid]?.name && data.name == null) e.name = this.players[data.pid].name;
    Object.assign(e, data);
    this.events.push(e);
    if (this.events.length > 4000) this.events.splice(0, 1000);
  }

  // Neigh window opened: record WHO could answer — the most common "why was my
  // card not stopped / why did nobody react" question in bug reports.
  _logNeighOpen(pid, card) {
    const ask = this.playerOrder.filter(p => p !== pid && (this.players[p]?.hand || [])
      .some(c => c.effect?.type === EFFECTS.NEIGH || c.effect?.type === 'neigh_remove_from_game'));
    this.recordEvent('neigh_open', { pid, cardId: card.id, cardName: card.name, ask, askNames: ask.map(p => this.players[p]?.name) });
  }

  addPlayer(pid, name, opts={}) {
    if (Object.keys(this.players).length >= this.maxPlayers) return { error:'Game is full' };
    if (this.phase !== PHASES.WAITING) return { error:'Game already started' };
    const isBot = !!opts.isBot;
    const botDifficulty = ['easy','medium','hard'].includes(opts.botDifficulty) ? opts.botDifficulty : 'medium';
    this.players[pid] = { id:pid, name, hand:[], stable:[], isHost:Object.keys(this.players).length===0, connected:true,
      isBot, ...(isBot ? { botDifficulty } : {}) };
    this.playerOrder.push(pid);
    this.addLog(`${name} joined${isBot ? ` (bot — ${botDifficulty})` : ''}`);
    this.recordEvent('player_join', { pid, name, isBot, botDifficulty: isBot ? botDifficulty : undefined });
    return { ok:true };
  }
  // Bots get an internally-generated id (never exposed as a "reconnect token" since
  // nothing ever needs to reconnect as a bot) — callers just get the id back so they
  // can broadcast state / reference it if needed (e.g. for a "remove bot" button).
  addBot(name, difficulty) {
    const pid = 'bot_' + Math.random().toString(36).slice(2, 10);
    const botName = (name && typeof name === 'string' && name.trim()) ? name.trim().slice(0, 24) : 'Bot';
    const r = this.addPlayer(pid, botName, { isBot:true, botDifficulty: difficulty });
    if (r.error) return r;
    return { ok:true, playerId: pid };
  }
  removeBot(pid) {
    if (this.phase !== PHASES.WAITING) return { error:'Cannot remove players after the game has started' };
    const p = this.players[pid];
    if (!p || !p.isBot) return { error:'Not a bot' };
    delete this.players[pid];
    this.playerOrder = this.playerOrder.filter(x => x !== pid);
    // If the bot happened to be host (shouldn't normally happen — bots are never
    // added first — but guard anyway), hand host to the next real/earliest player.
    if (p.isHost && this.playerOrder.length) this.players[this.playerOrder[0]].isHost = true;
    this.addLog(`${p.name} (bot) removed`);
    this.recordEvent('bot_removed', { pid, name: p.name });
    return { ok:true };
  }
  removePlayer(pid) {
    const p = this.players[pid];
    if (!p) return;
    p.connected = false;
    this.addLog(`${p.name} disconnected`);
    this.recordEvent('player_disconnect', { pid, name: p.name });
    // If the disconnected player was host and the game hasn't started yet, the
    // lobby would otherwise be stuck forever — nobody else can start the game
    // or change settings while waiting for a host who may never come back.
    // Hand host to another connected player (mirrors removeBot()'s handoff).
    if (p.isHost && this.phase === PHASES.WAITING) {
      const next = this.playerOrder.find(id => id !== pid && this.players[id]?.connected);
      if (next) {
        p.isHost = false;
        this.players[next].isHost = true;
        this.addLog(`${this.players[next].name} is now the host`);
        this.recordEvent('host_transfer', { from: pid, to: next, toName: this.players[next].name });
      }
    }
    // Mid-game hand-over: a seat nobody can drive would freeze the table on its
    // turn (or while a Neigh decision is pending). If at least one human is still
    // connected to watch/play, keep the seat and let a bot play it under the same
    // name — exactly like the normal "play vs bot" opponents. Reconnecting later
    // (reconnectPlayer) hands the seat straight back to the human.
    const otherHumanOnline = this.playerOrder.some(id => id !== pid && this.players[id]?.connected && !this.players[id]?.isBot);
    if (this.phase !== PHASES.WAITING && otherHumanOnline && !p.isBot) {
      p.isBot = true;
      p.autoBot = true;
      p.botDifficulty = p.botDifficulty || 'medium';
      this.addLog(`🤖 A bot takes over ${p.name}'s seat`);
      this.recordEvent('bot_takeover', { pid, name: p.name, reason: 'disconnect' });
    }
  }
  reconnectPlayer(pid) {
    const p = this.players[pid];
    if (!p) return;
    p.connected = true;
    if (p.autoBot) {
      p.autoBot = false;
      p.isBot = false;
      delete p.botDifficulty;
      this.addLog(`${p.name} reconnected — back in control`);
      this.recordEvent('bot_takeover_released', { pid, name: p.name });
    }
  }
  updateSettings(s) {
    if (this.phase !== PHASES.WAITING) return { error:'Already started' };
    if (s.expansions !== undefined) {
      // Must be an array of known expansion id strings — anything else (object, string,
      // number, unknown ids) is silently dropped rather than stored and later crashing
      // getExpansionCards()/startGame() when it's finally iterated over.
      this.settings.expansions = Array.isArray(s.expansions)
        ? s.expansions.filter(id => typeof id === 'string' && Object.prototype.hasOwnProperty.call(EXPANSIONS, id))
        : [];
    }
    if (s.baseDecks !== undefined) {
      const validIds = new Set(BASE_DECK_META.map(b => b.id));
      const next = Array.isArray(s.baseDecks)
        ? [...new Set(s.baseDecks.filter(id => typeof id === 'string' && validIds.has(id)))]
        : [];
      this.settings.baseDecks = next.length > 0 ? next : ['2nd_edition'];
    }
    if (s.winCondition !== undefined) {
      const n = Number(s.winCondition);
      this.settings.winCondition = Number.isFinite(n) ? Math.min(10, Math.max(4, Math.trunc(n))) : this.settings.winCondition ?? 7;
    }
    if (s.localMode !== undefined)    this.settings.localMode    = !!s.localMode;
    if (s.debugMode !== undefined)    this.settings.debugMode    = !!s.debugMode;
    return { ok:true };
  }

  startGame() {
    if (Object.keys(this.players).length < this.minPlayers) return { error:`Need at least ${this.minPlayers} players` };
    this.winner = null;
    this.endedAt = null;
    this.startedAt = Date.now();
    this.lastNeigh = null;
    this.lastNeighSuccess = null;
    const { deckCards: baseCards, babyCards: baseBabies, usedHardcoded } = buildBaseDeckCards(this.settings.baseDecks);
    const expCards  = getExpansionCards(this.settings.expansions).filter(c => c.type !== CARD_TYPES.BABY_UNICORN);
    this.deck = shuffle([...baseCards, ...expCards]);
    const expBabies  = getExpansionCards(this.settings.expansions).filter(c => c.type === CARD_TYPES.BABY_UNICORN);
    this.nursery = shuffle([...baseBabies, ...expBabies]);
    for (const pid of this.playerOrder) {
      this.players[pid].stable = [this.nursery.pop()];
      this.players[pid].hand   = this.deck.splice(0, 5);
    }
    this.playerOrder = shuffle(this.playerOrder);
    this.currentPlayerIndex = 0;
    this.turnNumber = 1;
    this.phase = PHASES.BEGINNING;
    const baseLabel = usedHardcoded ? 'base' : (this.settings.baseDecks || []).join(', ');
    this.recordEvent('game_start', { baseDecks: baseLabel.split(','), expansions: [...this.settings.expansions], deckSize: this.deck.length, nurserySize: this.nursery.length, order: [...this.playerOrder], engineBuild: ENGINE_BUILD.slice(0, 16) });
    this.addLog(`Game started! [${baseLabel}]${this.settings.expansions.length ? ' +' + this.settings.expansions.join(', ') : ''}`);
    if (this.settings.localMode) this.addLog('LOCAL MODE: all hands visible');
    if (this.settings.debugMode) this.addLog('DEBUG MODE: enabled');
    this.addLog('Turn order: ' + this.playerOrder.map(p=>this.players[p]?.name).join(' → '));
    this._beginningPhase();
    return { ok:true };
  }

  // ── "Play again" without losing the room ──────────────────────────────────
  // After a game ends the room code and its seats stay alive so the table can go
  // back to the lobby and start another match on the SAME code. This clears every
  // match-scoped field (hands, stables, deck, pending effects, winner…) but keeps
  // the roster, host and settings. Seats whose human left (autoBot, disconnected)
  // are dropped — they walked away, and a new game shouldn't wait on them.
  resetToLobby() {
    if (this.phase !== PHASES.GAME_OVER && !this.winner) return { error:'Game has not finished' };

    for (const pid of [...this.playerOrder]) {
      const p = this.players[pid];
      if (!p) continue;
      const abandoned = p.connected === false && p.autoBot;
      if (abandoned) {
        delete this.players[pid];
        this.playerOrder = this.playerOrder.filter(x => x !== pid);
      }
    }
    // Keep at least one host if the old host walked away.
    if (!this.playerOrder.some(pid => this.players[pid]?.isHost) && this.playerOrder.length) {
      this.players[this.playerOrder[0]].isHost = true;
    }

    this.phase = PHASES.WAITING;
    this.winner = null;
    this.startedAt = null;
    this.endedAt = null;
    this.deck = [];
    this.discard = [];
    this.nursery = [];
    this.removedFromGame = [];
    this.log = [];
    this.pendingEffect = null;
    this.pendingEffectQueue = [];
    this._turnEffectCounts = Object.create(null);
    this.pendingCard = null;
    this.neighWindow = false;
    this.neighWindowOpenedAt = null;
    this.neighPassed = new Set();
    this.superNeighWindow = false;
    this.superNeighPendingCard = null;
    this.neighChain = [];
    this.skippedPlayers = new Set();
    this.skippedActionPlayers = new Set();
    this.actionsUsedThisTurn = 0;
    this.extraActionsThisTurn = 0;
    this.currentPlayerIndex = 0;
    this.lastNeigh = null;
    this.lastNeighSuccess = null;
    this.lastPlayed = null;
    this._effectSeq = 0;
    this.effectEvents = [];
    this._pendingTurnAdvance = false;

    for (const pid of this.playerOrder) {
      const p = this.players[pid];
      if (!p) continue;
      p.hand = [];
      p.stable = [];
      p.unicornCount = 0;
      if (p.autoBot) { p.autoBot = false; p.isBot = false; delete p.botDifficulty; }
    }

    this.addLog('Game over — back to the lobby. Start a new match whenever you\'re ready!');
    this.recordEvent('return_to_lobby', { players: this.playerOrder.map(pid => this.players[pid]?.name) });
    return { ok:true };
  }

  debugAction(pid, action, payload) {
    if (!this.settings.debugMode) return { error:'Debug mode not enabled' };
    if (!this.players[pid]?.isHost) return { error:'Only host can use debug actions' };
    switch(action) {
      case 'draw_specific': {
        const target = payload.targetPlayerId || this.currentPlayer;
        const idx = this.deck.findIndex(c => c.id === payload.cardId);
        if (idx === -1) return { error:'Card not in deck' };
        const drawn = this.deck.splice(idx, 1)[0];
        this.players[target].hand.push(drawn);
        this.addLog(`[DEBUG] ${this.players[target].name} draws specific card`);
        this.recordEvent('debug_action', { pid, action, targetPid: target, cardId: drawn.id, cardName: drawn.name });
        return { ok:true };
      }
      case 'skip_turn': { this._advanceTurn(); this.addLog(`[DEBUG] Turn skipped`); this.recordEvent('debug_action', { pid, action }); return { ok:true }; }
      case 'set_phase': { this.phase = payload.phase; this.addLog(`[DEBUG] Phase → ${payload.phase}`); this.recordEvent('debug_action', { pid, action, targetPhase: payload.phase }); return { ok:true }; }
      case 'clear_pending': {
        this.pendingEffect = null; this.pendingEffectQueue = [];
        this.neighWindow = false; this.pendingCard = null; this.neighWindowOpenedAt = null;
        this.superNeighWindow = false; this.superNeighPendingCard = null; this.neighChain = [];
        this.addLog(`[DEBUG] Pending cleared`);
        this.recordEvent('debug_action', { pid, action });
        return { ok:true };
      }
      case 'set_action_phase': {
        this.phase = PHASES.ACTION; this.addLog(`[DEBUG] Action phase set`);
        this.recordEvent('debug_action', { pid, action });
        return { ok:true };
      }
      case 'win_now': {
        const w = payload.playerId || pid;
        this.phase = PHASES.GAME_OVER; this.winner = w;
        this.addLog(`[DEBUG] ${this.players[w].name} wins!`);
        this.recordEvent('debug_action', { pid, action, winnerPid: w });
        return { ok:true, gameOver:true, winner:w };
      }
      default: return { error:`Unknown debug action: ${action}` };
    }
  }

  _getPassives(pid) {
    const passives = [];
    const neutralized = this._unicornsNeutralized(pid);
    const stable = this.players[pid]?.stable || [];
    // Dragon's Blessing: "Downgrade cards in your Stable have no effect." Detected
    // directly from the stable (rather than via _hasPassive, to avoid recursing
    // into this same function) so every Downgrade card's passive-derived effect
    // below can be skipped — not just new ones blocked from being played.
    const downgradesNeutered = stable.some(c => c.effect?.trigger==='passive' && c.effect?.type==='downgrades_have_no_effect');
    for (const card of stable) {
      const e = card.effect;
      if (!e) continue;
      // Blinding Light / Slothicorn-style "no effects" Unicorns suppress OTHER
      // Unicorns' abilities, but their own passive must survive — the old comment
      // ("the neutralizing card itself is always a Downgrade") was false for
      // Slothicorn/Mid-Sex Charlie Horse, which silently cancelled themselves out.
      if (neutralized && IS_UNICORN(card.type) && !(e.trigger === 'passive' && e.type === 'unicorns_are_basic')) continue;
      if (downgradesNeutered && card.type === CARD_TYPES.DOWNGRADE) continue;
      if (e.trigger === 'passive') {
        passives.push({ ...e, sourceCard:card });
        // Cards like Ginormous Unicorn store secondary restrictions in e.restriction
        if (e.restriction) passives.push({ type:e.restriction, trigger:'passive', sourceCard:card });
        // Index PROTECTION passives under their protectsFrom key so _hasPassive() can find them.
        // e.g. Rainbow Aura (protectsFrom:'destroy') → 'protect_from_destroy'
        //      Magical Kittencorn (protectsFrom:'magic_destroy') → 'protect_from_magic_destroy'
        if (e.type === 'protection' && e.protectsFrom) {
          passives.push({ type:'protect_from_' + e.protectsFrom, trigger:'passive', sourceCard:card });
        }
      }
      if (e.passive) passives.push({ ...e.passive, sourceCard:card });
      // Index protection triggers as passives so _hasPassive() can query them
      if (e.trigger === 'on_sac_or_destroy')         passives.push({ type:e.type, trigger:e.trigger, optional:e.optional, sourceCard:card });
      if (e.trigger === 'on_would_sac_destroy')       passives.push({ type:e.type, trigger:e.trigger, optional:e.optional, sourceCard:card });
      if (e.trigger === 'on_sac_destroy_return_hand') passives.push({ type:e.type, trigger:e.trigger, sourceCard:card });
      if (e.onLeave?.type === 'return_to_hand_self')  passives.push({ type:'return_to_hand_self', trigger:'on_leave', sourceCard:card });
      if (e.trigger === 'on_unicorn_enter_or_leave')   passives.push({ type:'on_unicorn_enter_or_leave', trigger:e.trigger, sourceCard:card, amount:e.amount });
      if (e.trigger === 'passive' && e.type === 'shield_from_destroy') passives.push({ type:'shield_from_destroy', trigger:'passive', sourceCard:card });
      if (e.trigger === 'on_magic_play')  passives.push({ type:e.type, trigger:e.trigger, sourceCard:card });
      if (e.trigger === 'on_draw')        passives.push({ type:e.type, trigger:e.trigger, sourceCard:card });   // Extremely Small Backpack
      if (e.trigger === 'on_unicorn_destroyed') passives.push({ type:e.type, trigger:e.trigger, sourceCard:card });
      if (e.trigger === 'on_unicorn_enter') passives.push({ type:'on_unicorn_enter', trigger:e.trigger, sourceCard:card, amount:e.amount });
      if (e.trigger === 'on_upgrade_enter') passives.push({ type:'on_upgrade_enter', trigger:e.trigger, sourceCard:card, amount:e.amount });
    }
    return passives;
  }
  _hasPassive(pid, type) { return this._getPassives(pid).some(p => p.type === type); }
  _getPassiveCard(pid, type) { return this._getPassives(pid).find(p => p.type === type)?.sourceCard || null; }
  // Nutcrackercorn: "Baby Unicorn cards in your Stable cannot be sacrificed, destroyed, or stolen."
  _babyShielded(pid, card) { return card.type===CARD_TYPES.BABY_UNICORN && this._hasPassive(pid,'babies_cannot_be_removed'); }
  _unicornsNeutralized(pid) {
    // Only Blinding Light / Medieval Sanitation ("...considered Basic Unicorns with
    // NO EFFECTS") actually strip a unicorn's own abilities. Pandamonium ("...considered
    // Pandas") and Oh Deer ("...considered Reindeer") only change the card's TYPE for
    // targeting/protection and win-condition purposes — their printed text says nothing
    // about suppressing effects, so they must NOT be treated the same way here.
    return (this.players[pid]?.stable||[]).some(c =>
      c.effect?.type === 'unicorns_are_basic' ||
      (c.effect?.trigger==='passive' && c.effect?.type === 'unicorns_are_basic')
    );
  }
  // Pandamonium ("Cards that affect Unicorn cards do not affect your Pandas") and Oh Deer
  // (same wording, Reindeer) make every Unicorn card in that player's Stable immune to
  // OTHER effects that specifically act on Unicorn cards — steal/destroy/sacrifice-a-
  // Unicorn, forced mass-sacrifice, etc. — while it remains in their Stable. It's a type
  // change for targeting purposes only, not an ability suppression (see _unicornsNeutralized).
  _unicornsProtectedByType(pid) {
    return (this.players[pid]?.stable||[]).some(c =>
      c.effect?.type === 'unicorns_are_pandas' || c.effect?.type === 'unicorns_are_reindeer'
    );
  }
  // Whether `card`, sitting in player `pid`'s Stable, is a valid target for an effect that
  // "affects Unicorn cards" (steal/destroy/sacrifice a Unicorn, etc). Use this instead of a
  // bare IS_UNICORN(card.type) check anywhere such an effect selects/validates a card from a
  // player's STABLE — cards in hand/deck/discard are never Pandas/Reindeer (the rule only
  // covers "your Unicorns" while they're in your Stable under the passive).
  _isTargetableUnicorn(pid, card) {
    return IS_UNICORN(card.type) && !this._unicornsProtectedByType(pid) && !this._babyShielded(pid, card);
  }

  // "STEAL a Baby/Basic Unicorn" effects: which cards could the acting player legally pick?
  // (another player's Stable only, and only Unicorns that aren't protected from being targeted.)
  // Naked Narwhal / Free Candy Unicorn: "If this card leaves your Stable, return that Unicorn card to the Stable from
  // which you stole it." Run after every way a card can leave a Stable (sacrifice, destroy, return to hand, steal, move).
  _reconcileLinkedSteals() {
    if (!this.tempSteals || !this.tempSteals.length) return;
    const keep = [], back = [];
    for (const ts of this.tempSteals) {
      // No Strings Attached steals are bound to the TURN (returned in _endPhase), not to a
      // source card — they carry no sourceCardId, so without this they looked "orphaned"
      // here and bounced back to the owner the moment the steal resolved.
      if (ts.endOfTurnPid) { keep.push(ts); continue; }
      const holder = this.players[ts.pid], dest = this.players[ts.returnTo];
      if (holder && holder.stable.some(c => c.id === ts.sourceCardId)) { keep.push(ts); continue; }   // stealing card still here
      const ci = holder ? holder.stable.findIndex(c => c.id === ts.cardId) : -1;
      if (ci !== -1 && dest) {
        const c = holder.stable.splice(ci, 1)[0]; delete c._tempFrom; dest.stable.push(c);
        this.addLog(`${c.name} returns to ${dest.name}'s Stable (the card that stole it left ${holder.name}'s Stable)`);
        back.push({ from: ts.pid, to: ts.returnTo, card: c });
      }
    }
    this.tempSteals = keep;
    for (const r of back) { this._onUnicornLeft(r.from, r.card); this._onUnicornEntered(r.to, r.card); }
  }

  // "...move this card to another player's Stable, THEN STEAL a Unicorn from that player's Stable" (Charming Bardicorn,
  // Polyamorous Unicorn) / Orcicorn Raider (a Downgrade, then an Upgrade). Validated BEFORE anything moves. Once you move, the
  // steal is not optional: it must name a legal card whenever that player has one. Returns an {error} or null.
  _moveThenStealCheck(pid, targetPid, extra, excludeCardId, kind) {
    if (!targetPid || !this.players[targetPid]) return {error:'Select a player to move it to'};
    if (targetPid === pid) return {error:"Move it to ANOTHER player's Stable"};
    const cands = this.players[targetPid].stable.filter(c => c.id!==excludeCardId && (kind==='upgrade' ? c.type===CARD_TYPES.UPGRADE : this._isTargetableUnicorn(targetPid,c)));
    if (!cands.length) return null;      // nothing to steal there — the move alone is fine
    const noun = kind==='upgrade' ? 'an Upgrade' : 'a Unicorn';
    if (!extra?.targetCardId) return {error:`You must STEAL ${noun} from that player's Stable`};
    if (!cands.some(c => c.id===extra.targetCardId)) return {error:`Select ${noun} in that player's Stable to steal`};
    return null;
  }

  _stealTargetsOfType(pid, type) {
    const out = [];
    for (const p of this.playerOrder) {
      if (p === pid) continue;
      for (const c of this.players[p].stable) if (c.type === type && this._isTargetableUnicorn(p, c)) out.push({ pid:p, card:c });
    }
    return out;
  }

  // Validates the card the player clicked for a "steal a <type>" effect. Returns {} when it's a
  // legal pick, or {error} telling them what to repick — never silently does nothing (which used
  // to end the effect, and with it the turn, on a mis-click).
  _checkStealPick(pid, extra, type, label) {
    const tp = this.players[extra.targetPlayerId];
    const card = tp?.stable.find(c => c.id === extra.targetCardId);
    if (!tp || !card) return { error:`Card not found — pick a ${label} in another player's Stable` };
    if (extra.targetPlayerId === pid) return { error:`You can't steal from your own Stable — pick a ${label} in another player's Stable` };
    if (card.type !== type) return { error:`${card.name} isn't a ${label} — pick a ${label} in another player's Stable` };
    if (!this._isTargetableUnicorn(extra.targetPlayerId, card)) return { error:`${card.name} can't be targeted right now — pick another ${label}` };
    const blk = this._stealBlockReason(pid, extra.targetPlayerId, card);
    if (blk) return { error: blk };
    return {};
  }

  // Is there at least one Unicorn the acting player could pick as a target?
  // (othersOnly: stealing never targets your own Stable.) Used so a "discard N, THEN
  // steal/destroy a Unicorn" effect doesn't leave a player stuck on a pick that
  // can't be made once the discard has been paid.
  _hasUnicornTarget(pid, othersOnly) {
    return this.playerOrder.some(p => (!othersOnly || p !== pid) &&
      this.players[p].stable.some(c => this._isTargetableUnicorn(p, c)));
  }

  _compactCard(card) {
    return card ? { id: card.id, name: card.name, emoji: card.emoji, type: card.type } : null;
  }

  _emitEffectEvent(ev) {
    const seq = ++this._effectSeq;
    this.effectEvents.push({ seq, ts: Date.now(), ...ev });
    if (this.effectEvents.length > 25) this.effectEvents.shift();
  }

  // Parallel Universicorn: "Each time any player (including you) would DISCARD a
  // card, that player may DRAW a card instead if they are not at or above their
  // hand limit." Wraps effect-driven discard pendings at the single queueing
  // choke point; the wrapped original rides along in .orig and is re-queued
  // (guarded by _puAsked) if the player declines.
  _parallelUniversicornEligible(pid) {
    const p = this.players[pid];
    if (!p) return false;
    if (!(p.hand.length < this._handLimit(pid))) return false;
    return this.playerOrder.some(o => this._hasPassive(o, 'discard_may_become_draw'));
  }

  // Trapped Chest: "Play this card when another player tries to DRAW a card.
  // That player must DISCARD a card instead." Hooks the normal Draw phase and
  // the action-phase "draw instead of playing" — each holder is offered in turn.
  _offerTrappedChest(targetPid, count, phaseDraw) {
    const holders = [];
    for (const p of this.playerOrder) {
      if (p === targetPid) continue;
      for (const hc of this.players[p].hand) if (hc.effect?.type === 'trapped_chest') holders.push({ pid:p, cardId:hc.id });
    }
    if (!holders.length) return false;
    const [first, ...rest] = holders;
    this._queueEffect({ type:'trapped_chest_offer', playerId:first.pid, cardId:first.cardId,
      targetPid, count, phaseDraw, holdersLeft:rest, fromBeginning: this.phase === PHASES.BEGINNING,
      sourceName: 'Trapped Chest' });
    return true;
  }

  _queueEffect(eff) {
    if (eff && eff.fromBeginning === undefined && this.phase === PHASES.BEGINNING) eff.fromBeginning = true;
    if (eff && eff.sourceName == null && this._srcName) eff.sourceName = this._srcName;   // which card's effect this is (Dragon Slayer)
    if (eff && eff.sourceType == null && this._srcType) eff.sourceType = this._srcType;   // ...and its card type (The Tiniest Unicorn)
    if (eff && eff.sourceCard == null && this._srcCard) eff.sourceCard = this._compactCard(this._srcCard);
    if (eff && eff.sourceCardId == null && this._srcCard?.id) eff.sourceCardId = this._srcCard.id;
    // Per-turn effect loop guard: prevents infinite self-retriggering loops
    // (e.g. Dark Angel Unicorn sacrificing and reviving itself, or Nightmare's Conjuring chains).
    if (eff && eff.type) {
      if (!this._turnEffectCounts) this._turnEffectCounts = Object.create(null);
      const loopKey = `${eff.playerId || ''}|${eff.type}|${eff.sourceCardId || eff.sourceName || eff.source || ''}`;
      const seen = (this._turnEffectCounts[loopKey] || 0) + 1;
      this._turnEffectCounts[loopKey] = seen;
      if (seen > 8) {
        if (Array.isArray(eff.options) && eff.options.length && !String(eff.type).includes('discard')) {
          this.deck.push(...eff.options);
        }
        const src = eff.sourceName || eff.sourceCard?.name || eff.source || eff.type;
        this.addLog(`Loop guard: skipped repeated ${src} (${eff.type}) this turn`);
        this.recordEvent('loop_guard', { pid: eff.playerId || null, effType: eff.type, sourceCard: src, count: seen });
        return null;
      }
    }
    if (eff && !eff._puAsked
        && ['discard','discard_choice','end_discard','target_discard','force_discard'].includes(eff.type)
        && this._parallelUniversicornEligible(eff.playerId)) {
      eff = { type:'parallel_offer', playerId:eff.playerId, orig:eff, reactive:eff.reactive, fromBeginning:eff.fromBeginning };
    }
    if (!this.pendingEffect) this.pendingEffect = eff;
    else this.pendingEffectQueue.push(eff);
    // The game just ASKED a user to confirm/pick — the "who was asked what, when"
    // trail answers most "the prompt never appeared / it hung" reports.
    this.recordEvent('prompt', {
      pid: eff?.playerId, effType: eff?.type, targetId: eff?.targetId, optional: !!eff?.optional,
      amount: eff?.amount, sourceCard: eff?.sourceName || eff?.sourceCard?.name || eff?.source || null,
      ...(Array.isArray(eff?.choices) ? { choices: eff.choices.map(c => c.cardName || c.name || c.id) } : {}),
      queued: this.pendingEffect !== eff,
    });
    return eff;
  }

  // Stamp helper for beginning-phase effects that queue a pick through
  // _searchDeckPick/_discardPick: while a beginning_optional_choices (or any
  // other pending) is still being resolved, the freshly queued pick lands at the
  // queue TAIL, not in pendingEffect — a "pendingEffect || tail" lookup would
  // stamp the wrong object and the pick would resolve via done(), ending the turn.
  _stampPickFromBeginning(typeName) {
    const q = this.pendingEffectQueue[this.pendingEffectQueue.length - 1];
    if (q && q.type === typeName) return q;
    if (this.pendingEffect && this.pendingEffect.type === typeName) return this.pendingEffect;
    return null;
  }

  // Used wherever pendingEffectQueue is discarded outright (e.g. an endTurnAfter/
  // immediate-turn-end effect firing while something else happens to be queued behind
  // it). Any cards sitting in a queued effect's .options were extracted from a zone
  // (deck/discard) pending a player's choice — return them to discard so they aren't
  // silently lost. Exception: take_one_from_list's options are a LIVE reference into
  // cards that are simultaneously still sitting in this.discard (a valid "here's what
  // got discarded, take one back" design, not an extraction) — pushing those again
  // would create an in-array duplicate rather than rescuing anything.
  _salvageQueuedOptions() {
    for (const queued of this.pendingEffectQueue) {
      if (queued?.options && queued.type !== 'take_one_from_list') this.discard.push(...queued.options);
    }
  }

  // Same rescue, for the moment a winner is declared: every in-flight pending (the
  // active one too) is being dropped, so any zone-extracted option cards must be
  // returned or they vanish from the game.
  _salvageAllPendingOptions() {
    this._salvageQueuedOptions();
    const pe = this.pendingEffect;
    if (pe?.options && pe.type !== 'take_one_from_list') this.discard.push(...pe.options);
  }

  // ── Intercept instants (Adventures: Fishing Rod / Unicorn Net) ─────────────
  // Finds the first other player (search order starting right after byPid,
  // wrapping around) holding the matching counter-instant in hand.
  // kind: 'steal' -> Fishing Rod, 'destroy' -> Unicorn Net.
  _findInterceptHolder(byPid, kind) {
    const cardName = kind === 'steal' ? 'Fishing Rod' : 'Unicorn Net';
    const order = this.playerOrder;
    const startIdx = order.indexOf(byPid);
    for (let i = 1; i <= order.length; i++) {
      const p = order[(startIdx + i) % order.length];
      if (p === byPid) continue;
      const card = (this.players[p]?.hand || []).find(c => c.name === cardName);
      if (card) return { pid: p, card };
    }
    return null;
  }
  // Opens an intercept window if an eligible player holds the counter-instant.
  // Returns true if the original steal/destroy/sacrifice was DEFERRED — caller
  // must NOT execute the action itself; resolution happens through
  // resolvePendingEffect's 'intercept_offer' case once the holder accepts or
  // declines (declining performs the original action via the stored `action`).
  // opts:
  //   resumeType: 'destroy'|'sacrifice'|'steal' — which underlying function to call on decline
  //               (defaults to 'steal' for kind='steal', else 'destroy')
  //   advance:    'done'|'doneB'|'endTurn' — how to close the effect once resolved (default 'done')
  //   thenDraw:   N — draw N cards after the action resolves (either branch), e.g. Ancient Ritual
  //   thenDiscardPick: {targetType} — run _discardPick after the action resolves (accept branch skips this,
  //               since the underlying cost was itself intercepted and never completed)
  //   continuation: { type, ... } — resumed via _runContinuation after the effect closes (for loops)
  _maybeIntercept(kind, byPid, tPid, tCid, byMagic=false, opts={}) {
    // Divine Peace: its owner cannot DESTROY — nothing to intercept (the destroy itself fizzles in _destroyCard).
    if (kind==='destroy' && (opts.resumeType||'destroy')==='destroy' && byPid && this._hasPassive(byPid,'cannot_destroy')) return false;
    const holder = this._findInterceptHolder(byPid, kind);
    if (!holder) return false;
    const resumeType = opts.resumeType || (kind === 'steal' ? 'steal' : 'destroy');
    const advance = opts.advance || 'done';
    this._queueEffect({ type:'intercept_offer', playerId:holder.pid, kind,
      interceptCardId:holder.card.id,
      action:{ ...opts, resumeType, byPid, tPid, tCid, byMagic, kittenProtects:this._kittenProtects, advance, sourceCard:this._compactCard(this._srcCard) } });
    this.addLog(`${this.players[holder.pid].name} may play ${holder.card.emoji} ${holder.card.name} to intercept!`);
    return true;
  }
  // Runs a stored continuation once an intercept_offer (or the action it deferred) has closed.
  // Used for multi-target loop effects (e.g. Spray Bottle of Youth) so each target still gets
  // its own intercept window without unrolling the whole loop into pendingEffect state.
  // wasIntercepted: true if the holder accepted (redirected the card) rather than declining
  // (declining means the original sacrifice/destroy/steal actually happened).
  _runContinuation(cont, wasIntercepted) {
    if (!cont) return;
    if (cont.type === 'destroy_all_basics_step') {
      this._processDestroyAllBasics(cont.byPid, cont.targetId);
    } else if (cont.type === 'multi_sacrifice_step') {
      // On decline, the generic intercept resolver already performed the sacrifice for us —
      // credit it toward the running count before resuming the loop.
      const count = cont.sacrificedCount + (wasIntercepted ? 0 : 1);
      this._processMultiSacrifice(cont.pid, cont.cardIds, cont.index, count, cont.thenType);
    } else if (cont.type === 'requeue') {
      // Generic: re-queues a fully-formed pendingEffect for the next step of a chain
      // (e.g. advancing a multi-player sacrifice queue) once the intercept has closed.
      this._queueEffect(cont.effect);
    }
  }
  // Generalized multi-card sacrifice loop (e.g. "sacrifice up to 4 unicorns, then search
  // for that many" / "sacrifice any number, then destroy that many"). Each card gets its
  // own intercept window; a card grabbed by an interceptor doesn't count toward the
  // resulting count (it wasn't actually sacrificed). thenType selects what to queue once
  // the loop completes: 'sacrifice_four_search_four' or 'sacrifice_n_destroy_n'.
  _processMultiSacrifice(pid, cardIds, index, sacrificedCount, thenType) {
    for (let i = index; i < cardIds.length; i++) {
      const cid = cardIds[i];
      if (!this.players[pid].stable.some(c => c.id === cid)) continue; // already gone
      const intercepted = this._maybeIntercept('destroy', pid, pid, cid, false, {
        resumeType: 'sacrifice',
        continuation: { type:'multi_sacrifice_step', pid, cardIds, index:i+1, sacrificedCount, thenType }
      });
      if (intercepted) return; // resumes via intercept_offer -> _runContinuation
      this._sacrificeCard(pid, cid);
      sacrificedCount++;
    }
    this.addLog(`${this.players[pid].name} sacrifices ${sacrificedCount} card${sacrificedCount===1?'':'s'}`);
    if (sacrificedCount > 0) {
      if (thenType === 'sacrifice_n_destroy_n') {
        this._queueEffect({ type:'sacrifice_n_destroy_n', playerId:pid, sacrificeDone:true, destroyCount:sacrificedCount });
      } else {
        this._queueEffect({ type:'sacrifice_four_search_four', playerId:pid, sacrificeDone:true, searchCount:sacrificedCount });
      }
    }
  }
  // "Destroy all basics in one player's stable" effects. Each basic gets its own intercept
  // window; re-filters the stable each iteration since it shrinks as cards are removed
  // (no need to track a fixed id list upfront).
  _processDestroyAllBasics(byPid, targetId) {
    const tp = this.players[targetId];
    // A Basic that SURVIVES its destroy (Rainbow Aura, Divine Peace, Dragon Slayer, a Phoenix/shield…) is still in the Stable;
    // remember what we've already tried so we never loop on it forever.
    const tried = new Set();
    while (true) {
      const next = tp.stable.find(c => c.type === CARD_TYPES.BASIC_UNICORN && !tried.has(c.id));
      if (!next) break;
      tried.add(next.id);
      const intercepted = this._maybeIntercept('destroy', byPid, targetId, next.id, false, {
        continuation: { type:'destroy_all_basics_step', byPid, targetId }
      });
      if (intercepted) return; // resumes via intercept_offer -> _runContinuation
      this._destroyCard(targetId, next.id, byPid);
    }
    this.addLog(`${this.players[byPid].name} destroys all basics in ${tp.name}'s stable`);
  }
  _effectDone() {
    if (this.phase === PHASES.BEGINNING) {
      this._effectDoneBeginning(this.currentPlayer);
      return;
    }
    this.pendingEffect = null;
    if (this.pendingEffectQueue.length > 0) {
      this.pendingEffect = this.pendingEffectQueue.shift();
      return;
    }
    const win = this.winner || this._checkWin();
    if (win) {
      if (!this.winner) { this.winner = win; this.addLog(`🎉 ${this.players[win].name} wins!`); this.recordEvent('game_over', { winnerPid: win }); }
      this.phase = PHASES.GAME_OVER;
      return;
    }
    if (this._endTurnAfterEffects) { this._advanceTurn(); return; }
    this.phase = PHASES.END;
    this._endPhase();
  }
  _effectDoneBeginning(pid) {
    this.pendingEffect = null;
    if (this.pendingEffectQueue.length > 0) {
      this.pendingEffect = this.pendingEffectQueue.shift();
      return;
    }
    const win = this.winner || this._checkWin();
    if (win) {
      if (!this.winner) { this.winner = win; this.addLog(`🎉 ${this.players[win].name} wins!`); this.recordEvent('game_over', { winnerPid: win }); }
      this.phase = PHASES.GAME_OVER;
      return;
    }
    if (this._endTurnAfterEffects) { this._advanceTurn(); return; }
    this.phase = PHASES.DRAW;
    // Log the actual current-turn player, not necessarily `pid` — a chained
    // beginning-phase effect can end up resolved by a DIFFERENT player than
    // whoever's turn it is (e.g. Bitchiest Unicorn queues a discard_choice for
    // the targeted opponent; it's their resolvePendingEffect call that finally
    // drains the queue here, but it's still the acting player's Draw Phase).
    const turnPlayer = this.players[this.playerOrder[this.currentPlayerIndex]] || this.players[pid];
    this.addLog(`${turnPlayer?.name}'s turn — Draw Phase`);
  }

  // A temp-stolen Unicorn went back to its owner when the thief's next turn began
  // (see _advanceTurn). Fire the reactions that move implies — the thief's Stable lost a
  // Unicorn, the owner's gained one — now that queueing effects is safe. Runs with the
  // phase set to BEGINNING so each reaction exits through doneB() back to the Draw phase.
  _fireReturnedTempStealHooks() {
    const returned = this._returnedTempSteals;
    if (!returned || returned.length === 0) return;
    this._returnedTempSteals = [];
    this.phase = PHASES.BEGINNING;
    for (const r of returned) {
      this._onUnicornLeft(r.from, r.card);
      this._onUnicornEntered(r.to, r.card);
    }
    for (const e of [this.pendingEffect, ...this.pendingEffectQueue]) if (e && e.fromBeginning === undefined) e.fromBeginning = true;
    const win = this.winner || this._checkWin();   // the owner may have just regained a winning Unicorn
    if (win && !this.winner) { this.winner = win; this.addLog(`🎉 ${this.players[win].name} wins!`); this.recordEvent('game_over', { winnerPid: win }); }
    if (this.winner) { this._salvageAllPendingOptions(); this.phase = PHASES.GAME_OVER; this.pendingEffect = null; this.pendingEffectQueue = []; }
  }

  _beginningPhase() {
    const pid = this.currentPlayer;
    if (!pid) return;
    const player = this.players[pid];
    this.extraActionsThisTurn = 0;
    this.actionsUsedThisTurn  = 0;
    if (this.skippedPlayers.has(pid)) { this.skippedPlayers.delete(pid); this.addLog(`${player.name} skips their turn`); this._advanceTurn(); return; }
    this._fireReturnedTempStealHooks();
    if (this.phase === PHASES.GAME_OVER) return;
    if (this._offerFlareGuns(pid)) return;   // Flare Gun: another player may play it "at the beginning of [this] turn"
    return this._beginningPhaseBody(pid);
  }

  // Flare Gun — "Play this card at the beginning of another player's turn. That player must skip their Beginning of
  // Turn phase and their Draw phase." Each other player holding one is offered it, in turn order, before the Beginning
  // phase starts. If nobody plays it the normal Beginning phase carries on (see the flare_gun_offer resolver).
  _flareGunHolders(pid) {
    const order = this.playerOrder, i = order.indexOf(pid), out = [];
    for (let k = 1; k < order.length; k++) {
      const h = order[(i + k) % order.length], c = this.players[h].hand.find(c => c.effect?.type === 'target_skip_beginning_and_draw');
      if (c) out.push({ holder:h, cardId:c.id });
    }
    return out;
  }
  _offerFlareGuns(pid) {
    if (this.pendingEffect) return false;
    const [first, ...rest] = this._flareGunHolders(pid);
    if (!first) return false;
    this.phase = PHASES.BEGINNING;
    this.pendingEffect = { type:'flare_gun_offer', playerId:first.holder, targetId:pid, cardId:first.cardId, remaining:rest, reactive:true, fromBeginning:true, sourceName:'Flare Gun' };
    this.recordEvent('prompt', { pid: first.holder, effType: 'flare_gun_offer', targetId: pid, optional: true, sourceCard: 'Flare Gun', queued: false });
    this.addLog(`${this.players[pid].name}'s turn is starting — ${this.players[first.holder].name} may play Flare Gun`);
    return true;
  }

  // Trojan Unicorn (Control/Chaos base) — "When another player plays a Unicorn card,
  // you may SACRIFICE this card, then STEAL that Unicorn card." Every other player
  // holding one is offered it in turn order (like Flare Gun); the offer is queued
  // behind any enter-trigger effects of the played card.
  _offerTrojan(byPid, playedCard) {
    if (!playedCard || !IS_UNICORN(playedCard.type)) return false;
    const order = this.playerOrder, i = order.indexOf(byPid), holders = [];
    for (let k = 1; k < order.length; k++) {
      const h = order[(i + k) % order.length];
      if (this._unicornsNeutralized(h)) continue;   // Blinding Light etc. — the Trojan is just a Basic Unicorn
      for (const c of this.players[h].stable) {
        if (c.effect?.type === 'trojan_steal') holders.push({ holder:h, cardId:c.id });
      }
    }
    if (holders.length === 0) return false;
    const [first, ...rest] = holders;
    const trojan = this.players[first.holder].stable.find(c=>c.id===first.cardId);
    this._queueEffect({ type:'trojan_offer', playerId:first.holder, cardId:first.cardId,
      victimPid:byPid, victimCardId:playedCard.id, remaining:rest, reactive:true,
      fromBeginning: this.phase === PHASES.BEGINNING,
      sourceName:'Trojan Unicorn', sourceType:trojan?.type, sourceCardId:first.cardId, sourceCard:this._compactCard(trojan) });
    this.addLog(`${this.players[first.holder].name} may sacrifice Trojan Unicorn to STEAL ${playedCard.name}`);
    return true;
  }

  _beginningPhaseBody(pid) {
    const player = this.players[pid];
    if (this._hasPassive(pid,'skip_beginning_phase')) {
      this.addLog(`${player.name} skips Beginning phase`);
      this.phase = this.pendingEffect ? PHASES.BEGINNING : PHASES.DRAW;   // a returned-card reaction may still need answering
      return;
    }
    // Multi-trigger cards (e.g. Game Master Unicorn: enter + beginning) keep their
    // once-per-turn part in effect.beginning — scan those too, using the sub-effect's
    // own optional/condition flags.
    const beginningEff = c => c.effect?.trigger === 'beginning' ? c.effect : (c.effect?.beginning || null);
    const beginCards = player.stable.filter(c => beginningEff(c) && !(c.type === CARD_TYPES.DOWNGRADE && this._hasPassive(pid,'downgrades_have_no_effect'))
      && !(beginningEff(c).condition === 'four_or_fewer_unicorns' && this._unicornCount(pid) > 4));   // Helper Elficorn: "...and you have 4 or fewer Unicorn cards in your Stable"
    if (beginCards.length === 0) {
      if (this.pendingEffect) { this.phase = PHASES.BEGINNING; return; }
      this.phase=PHASES.DRAW; this.addLog(`${player.name}'s turn — Draw Phase`); return;
    }
    const required = beginCards.filter(c => !beginningEff(c)?.optional);
    const optional = beginCards.filter(c => beginningEff(c)?.optional);
    for (const card of required) this._queueBeginningEffect(card, pid);
    if (optional.length > 0) {
      this._queueEffect({ type:'beginning_optional_choices', playerId:pid,
        choices: optional.map(c => ({ cardId:c.id, cardName:c.name, description:c.description, effect:c.effect })) });
    }
    this.phase = PHASES.BEGINNING;
    this.addLog(`${player.name}'s Beginning phase`);
    if (!this.pendingEffect) { this.phase=PHASES.DRAW; this.addLog(`${player.name}'s turn — Draw Phase`); }
  }

  _queueBeginningEffect(card, pid) {
    const _prev = this._srcName, _pt = this._srcType, _pc = this._srcCard;
    this._srcName = card.name; this._srcType = card.type; this._srcCard = card;
    try { return this._queueBeginningEffectImpl(card, pid); } finally { this._srcName = _prev; this._srcType = _pt; this._srcCard = _pc; }
  }

  _queueBeginningEffectImpl(card, pid) {
    // Multi-trigger cards carry the turn-start part in effect.beginning.
    const e = (card.effect?.trigger === 'beginning' || !card.effect?.beginning) ? card.effect : card.effect.beginning;
    const player = this.players[pid];
    this._kittenProtects = false;   // only MAGIC cards are blocked by Magical Kittencorn (set true in _executeMagic)
    switch(e.type) {
      // "DISCARD a card" (Dragon's Curse, Autoerotic Asphyxiation) — the
      // owner's own choice of which card, not a random pick.
      case EFFECTS.DISCARD: this._queueEffect({ type:'discard_choice', playerId:pid, amount:e.amount||1, source:card.name, fromBeginning:true }); break;
      // Controlled Chaos & other heuristic base-deck upgrades: beginning-of-turn deck search.
      case EFFECTS.SEARCH_DECK: case 'search_deck': {
        if (this._searchDeckPick(pid, e, e.addToHand !== false, e.intoStable === true)) {
          const q = this._stampPickFromBeginning('search_deck_pick');
          if (q) q.fromBeginning = true;
        }
        break;
      }
      // Generic beginning fallbacks for heuristic-inferred base-deck cards
      // (Bukkakecorn-style steal chains, Valkyrie revives, Reaper double-destroys…).
      case EFFECTS.STEAL: {
        const can = this.playerOrder.some(p => p !== pid && this.players[p].stable.some(c =>
          e.targetType === 'upgrade' ? c.type === CARD_TYPES.UPGRADE : this._isTargetableUnicorn(p, c)));
        if (can) this._queueEffect({ type:'choose_steal', playerId:pid, targetType:e.targetType||'unicorn', optional:e.optional!==false, fromBeginning:true });
        break;
      }
      case EFFECTS.SACRIFICE: {
        const has = e.targetType === 'unicorn' ? player.stable.some(c => this._isTargetableUnicorn(pid,c)) : player.stable.length > 0;
        if (has) this._queueEffect({ type: e.targetType==='unicorn'?'sacrifice_unicorn':'sacrifice_any', playerId:pid, optional:e.optional===true, fromBeginning:true, source:card.name });
        break;
      }
      case EFFECTS.FROM_DISCARD: {
        if (this._discardPick(pid, e, e.addToHand===true, e.intoStable===true, e.thenDraw, e.endTurnAfter, e.count)) {
          const q = this._stampPickFromBeginning('from_discard_pick');
          if (q) { q.fromBeginning = true; q.optional = e.optional === true; q.thenSkipDraw = e.thenSkipDraw === true; }
        }
        break;
      }
      case 'discard_two_steal_unicorn': this._queueEffect({ type:'discard_two_steal_unicorn', playerId:pid, amount:2, optional:e.optional===true, fromBeginning:true }); break;
      case 'sacrifice_then_revive': if (player.stable.some(c=>this._isTargetableUnicorn(pid,c))) this._queueEffect({ type:'sacrifice_then_revive', playerId:pid, step:'sacrifice', optional:e.optional===true, fromBeginning:true }); break;
      case 'sacrifice_then_destroy_two': {
        const ok = e.sacrificeType === 'upgrade' ? player.stable.some(c=>c.type===CARD_TYPES.UPGRADE) : player.stable.length > 0;
        if (ok) this._queueEffect({ type:'sacrifice_then_destroy_two', playerId:pid, step:'sacrifice', optional:e.optional===true, sacrificeType:e.sacrificeType||null, fromBeginning:true });
        break;
      }
      case 'steal_unicorn_temp': if (this._stealTargetsOfType(pid,CARD_TYPES.BASIC_UNICORN).length + this._stealTargetsOfType(pid,CARD_TYPES.MAGICAL_UNICORN).length) this._queueEffect({ type:'steal_unicorn_temp', playerId:pid, optional:e.optional===true, fromBeginning:true, sourceCardId:card.id }); break;
      case 'nightmare_pact_fetch': {
        const t = (this._nightmarePact || {})[pid];
        if (!t) { this.addLog(`${player.name}: Nightmare Pact — no chosen type`); break; }
        const matches = this.discard.filter(c => t==='unicorn' ? IS_UNICORN(c.type) : c.type===t);
        if (matches.length) {
          this.discard = this.discard.filter(c => !matches.includes(c));
          this._queueEffect({ type:'from_discard_pick', playerId:pid, options:matches, addToHand:false, intoStable:true, endTurnAfter:true, fromBeginning:true, optional:e.optional!==false, targetType: t==='unicorn'?'unicorn':t });
        } else this.addLog(`${player.name}: Nightmare Pact — no ${t} in discard`);
        break;
      }
      case 'sacrifice_unicorn_draw':
        if (player.stable.some(c => this._isTargetableUnicorn(pid, c))) {
          this._queueEffect({ type:'sacrifice_unicorn_then_draw', playerId:pid, draw:e.draw||1 });
        }
        break;
      case 'move_hand_card_to_bottom_deck': this._queueEffect({ type:'move_hand_to_bottom_deck', playerId:pid }); break;
      case EFFECTS.DESTROY: this._queueEffect({ type:'beginning_destroy_end_turn', playerId:pid, optional:e.optional, targetType:e.targetType||'unicorn' }); break;
      case 'move_self_steal_and_draw': this._queueEffect({ type:'move_self_steal_and_draw', playerId:pid, sourceCardId:card.id }); break;
      // Claw Machine: discard 1, then draw 1
      case 'discard_then_draw': this._queueEffect({ type:'discard_then_draw_beginning', playerId:pid, draw:e.draw||1, optional:e.optional, fromBeginning:true }); break;
      // Unicorn Dancer: draw 1, then discard 1
      case 'draw_discard': this._drawCards(pid, e.draw||1); this._queueEffect({ type:'discard_choice', playerId:pid, amount:e.discard||1, source:card.name, fromBeginning:true }); break;
      // Caffeine Overload: sacrifice a unicorn, then draw 2
      // Caffeine Overload: "SACRIFICE a card" — ANY stable card, not restricted
      // to Unicorns (that restriction belongs to Sadistic Ritual's separate
      // "SACRIFICE a Unicorn card" text, which correctly uses a different type
      // below) — was incorrectly sharing the unicorn-only handler.
      case 'sacrifice_then_draw': this._queueEffect({ type:'sacrifice_any', playerId:pid, thenDraw:e.draw||2, optional:e.optional, fromBeginning:true, source:card.name }); break;
      // Controlled Chaos: discard 2, then DESTROY a Unicorn OR search one into your hand
      case 'cc_discard_then_choice': if (player.hand.length >= 2) this._queueEffect({ type:'discard_choice', playerId:pid, amount:2, source:card.name, fromBeginning:true, resumeEffect:{ type:'cc_destroy_or_search', playerId:pid, fromBeginning:true } }); break;
      // Unicorn Mafia: discard 2, then SACRIFICE (own) or DESTROY (any) a Stable card
      case 'mafia_discard_then_sac_or_destroy': if (player.hand.length >= 2) this._queueEffect({ type:'discard_choice', playerId:pid, amount:2, source:card.name, fromBeginning:true, resumeEffect:{ type:'mafia_sac_or_destroy', playerId:pid, fromBeginning:true } }); break;
      // Unicorn Abduction: shuffle a Unicorn from your Stable into the deck, then draw 1
      case 'shuffle_unicorn_draw': if (player.stable.some(c=>c.id!==card.id&&IS_UNICORN(c.type)&&this._isTargetableUnicorn(pid,c))) this._queueEffect({ type:'shuffle_unicorn_draw', playerId:pid, fromBeginning:true, sourceCardId:card.id }); else { this._sacrificeCard(pid, card.id); this.addLog(`${player.name}: Unicorn Abduction — no other Unicorns, so it sacrifices itself`); } break;
      // Double Dutch: play an extra card this turn (grants extra action on draw)
      case 'play_two_cards': this.extraActionsThisTurn = (this.extraActionsThisTurn||0) + 1; this.addLog(`${player.name}: Double Dutch — play 2 cards this turn`); break;
      // Nightmare: Existential Dread: steal a downgrade from opponent's stable
      case 'steal_downgrade': this._queueEffect({ type:'steal_downgrade', playerId:pid, optional:e.optional, fromBeginning:true }); break;
      // Glitter Bomb: sacrifice 1, destroy 1 (beginning phase)
      case 'sacrifice_then_destroy': this._queueEffect({ type:'sacrifice_then_destroy_one', playerId:pid, optional:e.optional, targetType:e.targetType||null, fromBeginning:true }); break;
      // Sticky Situation (NSFW base): "skip either your Draw phase or your Action Phase" — mandatory, own choice.
      case 'sticky_situation': this._queueEffect({ type:'sticky_situation', playerId:pid, fromBeginning:true, sourceCardId:card.id }); break;
      // Dragon's Fortune: optionally sacrifice itself for an extra turn
      case 'sacrifice_self_take_extra_turn': this._queueEffect({ type:'sacrifice_self_take_extra_turn', playerId:pid, sourceCardId:card.id }); break;
      // Dragon Skies: move a unicorn from any stable to bottom of deck, that player draws 1
      case 'move_unicorn_to_deck_draw': this._queueEffect({ type:'move_unicorn_to_deck_draw', playerId:pid }); break;
      // Special Delivery: take a baby from nursery, skip action phase
      case 'nursery_skip_action': this._queueEffect({ type:'nursery_skip_action', playerId:pid }); break;
      // Bitchiest Unicorn: force target opponent to discard 1
      case 'force_opponent_discard': this._queueEffect({ type:'force_opponent_discard', playerId:pid, amount:e.amount||1 }); break;
      // Polyamorous Unicorn: move self to another stable and steal a unicorn
      case 'move_self_steal_unicorn': this._queueEffect({ type:'move_self_steal_unicorn', playerId:pid, sourceCardId:card.id }); break;
      // Pony Play: pull random from target, target skips draw phase
      case 'pull_random_skip_draw': this._queueEffect({ type:'pull_random_skip_draw', playerId:pid }); break;
      // Gift Inspector: look at top 2, return in any order
      case 'look_top_two_return_any_order': { const top=this.deck.splice(0,2); if(top.length>0){this._queueEffect({type:'look_deck_return_order',playerId:pid,options:top,fromBeginning:true});} break; }
      // Adventures: sacrifice unicorn, draw 3 (Ancient Ritual)
      case 'sacrifice_unicorn_draw_three': this._queueEffect({ type:'sacrifice_unicorn_draw_three', playerId:pid }); break;
      // Adventures: sacrifice self (the upgrade card), then steal a unicorn (Pit Covered in Leaves)
      case 'sacrifice_self_steal_unicorn': this._queueEffect({ type:'sacrifice_self_steal_unicorn', playerId:pid, sourceCardId:card.id }); break;
      // Adventures: pull random card from target instead of drawing (Royal Hooves)
      case 'pull_random_instead_of_draw': this._queueEffect({ type:'pull_random_instead_of_draw', playerId:pid }); break;
      // Adventures: discard 1, then pull random from opponent (Vagabond Unicorn)
      case 'discard_pull_random_from_opponent': this._queueEffect({ type:'discard_pull_random_from_opponent', playerId:pid }); break;
      // Adventures: discard 1, then sacrifice opponent's downgrade (Survivalist Unicorn)
      case 'discard_then_sacrifice_downgrade': this._queueEffect({ type:'discard_then_sacrifice_downgrade', playerId:pid }); break;
      // Nightmares: skip draw, pull random from target (Poltergeist Swipe)
      case 'skip_draw_pull_random': this._queueEffect({ type:'skip_draw_pull_random', playerId:pid }); break;
      // Nightmares: discard 3 and remove from game 1 from discard (Strange Craft Project)
      case 'discard_three_remove_from_game': this._queueEffect({ type:'discard_three_remove_from_game', playerId:pid }); break;
      // Nightmares: owner sacrifices a unicorn at beginning (Currently Indisposed passive effect on each turn)
      // (sacrifices are handled via enter trigger only; ongoing via beginning trigger on downgrade)
      // Nightmares: Ghost Guide — draw, if upgrade/downgrade place into stable
      // Ghost Guide: "you MAY draw a card and reveal it" — needs its own
      // confirm/skip (was forced unconditionally, no decline at all).
      case 'draw_reveal_if_upgrade_downgrade_into_stable': this._queueEffect({ type:'draw_reveal_if_upgrade_downgrade_into_stable', playerId:pid, optional:true, fromBeginning:true }); break;
      // Nightmares: Buried Alive — sacrifice a unicorn or sacrifice itself to return card from discard
      case 'sacrifice_unicorn_or_self_return': this._queueEffect({ type:'sacrifice_unicorn_or_self_return', playerId:pid, sourceCardId:card.id }); break;
      // Beginning draw (Extreme Adventurer Unicorn, Friendly Snowmancorn, Clairvoyant Unicorn, etc.)
      // "you MAY draw a card" (Extreme Adventurer Unicorn, Friendly Snowmancorn,
      // Helper Elficorn, Clairvoyant Unicorn) — selecting the card in the
      // beginning-of-turn optional-effects list only means "I want to consider
      // this"; the draw itself still needs its own confirm/skip, consistent
      // with every other "may X" beginning-trigger card fixed this session
      // (Caffeine Overload, Glitter Bomb, Unicorn of Death, etc.) — otherwise
      // a forced draw can push the player over their hand limit into a
      // discard they never actually agreed to.
      case EFFECTS.DRAW:
        if (e.optional) { this._queueEffect({ type:'draw_n_optional', playerId:pid, amount:e.amount||1, optional:true, fromBeginning:true, thenOthersDraw:e.thenOthersDraw||undefined, source:card.name }); }
        else { this._drawCards(pid, e.amount||1); this.addLog(`${player.name}: ${card.name} — draws ${e.amount||1}`); }
        break;
      // Nursery (Beast Master Unicorn) — take from nursery; with cost skip_draw
      case EFFECTS.NURSERY:
        if (this.nursery.length>0) {
          if (e.cost?.type==='skip_draw') this.skippedDrawPlayers.add(pid);
          // routed through take_from_nursery so Pied Pipercorn poach windows apply
          this._queueEffect({ type:'take_from_nursery', playerId:pid, fromBeginning:true, source:card.name });
        }
        break;
      // Hex beginning routing (passive skip_draw already active; this ensures consistent handling)
      case EFFECTS.SKIP_TURN: case 'skip_draw': this.skippedDrawPlayers.add(pid); this.addLog(`${player.name}: ${card.name} — skip draw this turn`); break;
      // Rainbow Lasso: discard 3, steal a unicorn
      case 'discard_three_steal_unicorn': this._queueEffect({ type:'discard_n_steal_unicorn', playerId:pid, needed:3, optional:e.optional===true, fromBeginning:true }); break;
      // Stable Artillery: discard 2, destroy a unicorn
      case 'discard_two_destroy_unicorn': this._queueEffect({ type:'discard_two_destroy_unicorn', playerId:pid, optional:e.optional, fromBeginning:true }); break;
      // Angel Unicorn: sacrifice itself, revive a unicorn from discard
      case 'sacrifice_self_revive_unicorn': this._queueEffect({ type:'sacrifice_self_revive_unicorn', playerId:pid, sourceCardId:card.id, fromBeginning:true }); break;
      // Extremely Fertile Unicorn: discard 1, take a baby from nursery
      case 'discard_then_nursery': {
        // Unicorn Adoption Agency: only usable with 2+ Basic Unicorns in Stable
        if (e.requiresBasicUnicorns && player.stable.filter(c=>c.type===CARD_TYPES.BASIC_UNICORN).length < e.requiresBasicUnicorns) break;
        this._queueEffect({ type:'discard_then_nursery', playerId:pid, optional:e.optional, amount:e.amount||1, fromBeginning:true }); break;
      }
      // Unicorn of Death: sacrifice a unicorn, destroy a unicorn
      case 'sacrifice_unicorn_destroy_unicorn': this._queueEffect({ type:'sacrifice_unicorn_destroy_unicorn', playerId:pid, optional:e.optional, fromBeginning:true }); break;
      // Zombie Unicorn: discard a unicorn, revive a unicorn, end turn
      case 'discard_unicorn_revive_unicorn_end_turn': this._queueEffect({ type:'discard_unicorn_revive_unicorn_end_turn', playerId:pid }); break;
      // Rainbow Sprinkles: "draw 3, then immediately end your turn" — that means
      // skip the rest of THIS turn entirely (Draw phase included), not just the
      // Action phase. skippedActionPlayers (used correctly by Special Delivery,
      // whose text really does only say "skip your Action phase") would leave
      // the normal Draw phase still happening afterward — an extra free card —
      // and playCard()'s skippedActionPlayers check doesn't even cover
      // actionDrawCard()'s "draw instead of playing", so the turn wouldn't
      // actually end at all. Returning this sentinel tells the caller
      // (beginning_optional_choices) to end the turn outright instead of its
      // normal doneB() (→ Draw phase).
      case 'draw_three_end_turn': {
        this._drawCards(pid, 3);
        this.addLog(`${player.name}: Rainbow Sprinkles — draws 3, ends turn`);
        return 'END_TURN';
      }
      // Dominatrix Whip: move a unicorn to any other stable
      case 'move_unicorn_any_stable_not_own': this._queueEffect({ type:'move_unicorn_any_stable_not_own', playerId:pid, optional:e.optional, fromBeginning:true }); break;
      // ── Control / NSFW base deck beginning triggers (mirror existing resolvers) ──
      // Unicorn Prophet: look at top 2, return them on top in the same order.
      case 'look_top_return_same_order': { const top=this.deck.splice(0,e.amount||2); if(top.length){this._queueEffect({type:'look_deck_return_same',playerId:pid,options:top,fromBeginning:true});} break; }
      // Black Hole: sacrifice a Magical Unicorn, then search the deck for a Basic Unicorn.
      // Guard: with no Magical Unicorn in the Stable the forced sacrifice has no legal
      // selection, and the (unskippable) pending would soft-lock the player's turn every game.
      case 'sacrifice_magical_search_basic': if (player.stable.some(c=>c.type===CARD_TYPES.MAGICAL_UNICORN)) this._queueEffect({ type:'sacrifice_magical_search_basic', playerId:pid, fromBeginning:true }); else this.addLog(`${player.name}: Black Hole — no Magical Unicorn to sacrifice`); break;
      // A Little Side Hustle: bring an Upgrade card from hand into your Stable.
      case 'play_upgrade_from_hand': if (player.hand.some(c=>c.type===CARD_TYPES.UPGRADE)) { this._queueEffect({type:'play_upgrade_from_hand',playerId:pid,optional:e.optional,fromBeginning:true}); } break;
      // Unicorn with Benefits: bring a Basic Unicorn from hand into your Stable.
      case 'play_basic_from_hand': if (player.hand.some(c=>c.type===CARD_TYPES.BASIC_UNICORN)) { this._queueEffect({type:'play_basic_from_hand',playerId:pid,optional:e.optional,fromBeginning:true}); } break;
      // Traffic Director: move an Upgrade/Downgrade between Stables; using it skips your Action phase.
      case 'move_upgrade_or_downgrade_between_stables': this._queueEffect({ type:'move_upgrade_or_downgrade_between_stables', playerId:pid, optional:e.optional, fromBeginning:true, skipActionOnUse:e.skipActionOnUse===true }); break;
      // Time-Shifting Unicorn: "SACRIFICE 2 cards" was the ENTER cost; its beginning part is
      // "look at the top 3, return them in any order" — routed here via the beginning sub-effect.
      case 'look_top_return_any_order': { const top=this.deck.splice(0,e.amount||3); if(top.length){this._queueEffect({type:'look_deck_return_order',playerId:pid,options:top,fromBeginning:true});} break; }
      // Nymphicorn: force each player WITHOUT a Magical Unicorn in their Stable to DISCARD a card.
      case 'force_discard_no_magical': {
        for (const p of this.playerOrder) {
          if (this.players[p].hand.length>0 && !this.players[p].stable.some(c=>c.type===CARD_TYPES.MAGICAL_UNICORN))
            this._queueEffect({type:'discard_choice',playerId:p,amount:1,source:card.name,fromBeginning:true});
        }
        break;
      }
      // Sacrificial Lambicorn: sacrifice itself, discard hand, draw 5 (opt-in via beginning_optional_choices).
      case 'sacrifice_self_discard_hand_draw5': {
        this._sacrificeCard(pid, card.id);
        this.discard.push(...player.hand); player.hand=[];
        this._drawCards(pid,5);
        this.addLog(`${player.name}: ${card.name} — sacrificed itself, discarded hand, draws 5`);
        break;
      }
      // Foresight: look at top 3, keep 1, discard the other two, skip your Draw phase.
      case 'look_top_keep_one_skip_draw': {
        const top=this.deck.splice(0,e.amount||3);
        if (top.length) { this._queueEffect({type:'look_top_keep_one',playerId:pid,options:top,discardRest:true,thenSkipDraw:true,fromBeginning:true}); }
        break;
      }
      // Sniper Unicorn: DESTROY an Upgrade; if you do, skip your Action Phase (draw still happens).
      case 'destroy_skip_action': this._queueEffect({ type:'choose_destroy', playerId:pid, targetType:e.targetType||'upgrade', optional:e.optional, fromBeginning:true, skipActionOnUse:true }); break;
      // Double Agent Unicorn: sacrifice a Basic Unicorn, then pull a random card from each other player.
      case 'sacrifice_basic_pull_all': {
        if (player.stable.some(c=>c.type===CARD_TYPES.BASIC_UNICORN)) this._queueEffect({type:'sacrifice_basic_pull_all',playerId:pid,fromBeginning:true,optional:e.optional});
        break;
      }
      // Greener Pastures: discard 3 and sacrifice this, OR move a Unicorn from your Stable to another player's.
      case 'greener_pastures': this._queueEffect({type:'greener_pastures',playerId:pid,sourceCardId:card.id,fromBeginning:true,optional:e.optional}); break;
      // Unicorn Flatulence: return a Unicorn from your Stable to your hand.
      case 'return_own_unicorn_hand': {
        if (player.stable.some(c=>this._isTargetableUnicorn(pid,c))) this._queueEffect({type:'return_own_unicorn_hand',playerId:pid,fromBeginning:true});
        break;
      }
      default:
        this.addLog(`${player.name}: ${card.name} beginning (${e.type})`);
        if (process.env.NODE_ENV !== 'production') {
          console.warn(`[UU] _queueBeginningEffect: unhandled effect type '${e.type}' on card '${card.name}'`);
        }
    }
  }

  drawCard(...a) {
    const deckBefore = this.deck.length;
    const r = this._drawCardImpl(...a);
    this.recordEvent('draw_card', { pid:a[0], phase: this.phase, deckBefore, deckAfter: this.deck.length, error: r?.error || null, gameOver: !!r?.gameOver });
    return r;
  }
  _drawCardImpl(pid) {
    if (this.phase !== PHASES.DRAW) return { error:'Not in draw phase' };
    if (pid !== this.currentPlayer) return { error:'Not your turn' };
    if (this.skippedDrawPlayers.has(pid)) { this.skippedDrawPlayers.delete(pid); this.phase=PHASES.ACTION; return {ok:true}; }
    if (this._hasPassive(pid,'skip_draw')) { this.phase=PHASES.ACTION; this.addLog(`${this.players[pid].name} skips Draw (Hex)`); return {ok:true}; }
    let drawCount = 1;
    for (const card of this.players[pid].stable) {
      if (card.type===CARD_TYPES.UPGRADE && card.effect?.trigger==='draw_phase') drawCount += card.effect.amount||0;
    }
    if (this._hasPassive(pid,'play_two_cards')) this.extraActionsThisTurn = 1;
    if (!this._offerTrappedChest(pid, drawCount, true)) {   // Trapped Chest may replace this draw
      this._drawCards(pid, drawCount, true);
      this.addLog(`${this.players[pid].name} drew ${drawCount}`);
      if (this._hasPassive(pid,'discard_after_draw')) this._queueEffect({type:'discard',playerId:pid,amount:1});
    }
    this.phase = PHASES.ACTION;
    return { ok:true };
  }

  actionDrawCard(...a) {
    const deckBefore = this.deck.length;
    const r = this._actionDrawCardImpl(...a);
    this.recordEvent('action_draw', { pid:a[0], phase: this.phase, deckBefore, deckAfter: this.deck.length, error: r?.error || null });
    return r;
  }
  _actionDrawCardImpl(pid) {
    if (this.phase !== PHASES.ACTION) return { error:'Not in action phase' };
    if (pid !== this.currentPlayer) return { error:'Not your turn' };
    const chested = this._offerTrappedChest(pid, 1, false);   // Trapped Chest may replace this draw
    if (!chested) {
      this._drawCards(pid, 1, true);   // (Backpack discard queued below)
      this.addLog(`${this.players[pid].name} drew instead of playing`);
    }
    this.actionsUsedThisTurn++;
    // Extremely Small Backpack: "Each time you draw any number of cards,
    // DISCARD a card" — this applies to drawing via this action-phase
    // "draw instead of playing" option too, not just the normal Draw phase
    // (which already queues this separately in drawCard() above).
    if (this._hasPassive(pid,'discard_after_draw')) this._queueEffect({ type:'discard', playerId:pid, amount:1, source:'Extremely Small Backpack' });
    this.phase = PHASES.END;
    if (!this.pendingEffect) this._endPhase();
    // Else: the discard above is still pending — _effectDone() will call
    // _endPhase() itself once it resolves, same pattern as the Neigh-bonus
    // fix above (an unconditional _endPhase() here would otherwise silently
    // wipe out whatever was just queued).
    return { ok:true };
  }

  playCard(...a) {
    const _c = this.players[a[0]]?.hand?.find(c => c.id === a[1]);
    const cardName = _c?.name || null;
    const cardType = _c?.type || null;
    const r = this._playCardImpl(...a);
    this.recordEvent('play_card', { pid: a[0], cardId: a[1], cardName, cardType, targetPlayerId: a[2] || null, targetCardId: a[3] || null, error: r?.error || null, neighWindow: !!r?.neighWindow, pendingEffect: !!r?.pendingEffect, pendingType: this.pendingEffect?.type || null, gameOver: !!r?.gameOver });
    return r;
  }
  _playCardImpl(pid, cardId, targetPlayerId, targetCardId) {
    if (this.phase !== PHASES.ACTION) return { error:'Not in action phase' };
    if (pid !== this.currentPlayer) return { error:'Not your turn' };
    if (this.skippedActionPlayers.has(pid)) { this.skippedActionPlayers.delete(pid); return { error:'Action phase skipped this turn' }; }
    const player = this.players[pid];
    const idx = player.hand.findIndex(c => c.id === cardId);
    if (idx === -1) return { error:'Card not in hand' };
    const card = player.hand[idx];
    if (card.effect?.passive?.type==='requires_basic_in_stable' && !player.stable.some(c=>c.type===CARD_TYPES.BASIC_UNICORN)) return { error:`${card.name} can only be played if you have a Basic Unicorn card in your Stable` };
    if (card.type===CARD_TYPES.INSTANT) return { error:`${card.name} is an Instant — it is played in response to something, not as your action` };
    if (card.type===CARD_TYPES.UPGRADE && this._hasPassive(pid,'cannot_play_upgrades')) return { error:'Broken Stable prevents Upgrades' };
    // Brain Freeze (Downgrade): "You cannot play Instant cards."
    if (this._hasPassive(pid,'cannot_play_instants') && (card.type===CARD_TYPES.INSTANT || card.effect?.type===EFFECTS.NEIGH)) return { error:'Brain Freeze prevents playing Instant cards' };
    // Anti-Magic Bubble (Downgrade): "You cannot play Magic cards."
    if (card.type===CARD_TYPES.MAGIC && this._hasPassive(pid,'cannot_play_magic')) return { error:'Anti-Magic Bubble prevents playing Magic cards' };
    if (card.effect?.type===EFFECTS.NEIGH && this._hasPassive(pid,'cannot_play_neigh')) return { error:'Cannot play Neigh cards' };
    const yayProtected = this._hasPassive(pid,'cards_cannot_be_neighed');
    const e = card.effect;
    if (e) {
      const t = e.type;
      // mustHaveStable only for magic/instant cards — unicorn enter/beginning triggers (e.g. Rhinocorn,
      // whose destroy fires later at the start of a future turn, not when the card is played) queue
      // choose_steal/choose_destroy/beginning_destroy_end_turn interactively instead
      const isEnterTrigger = (e.trigger === 'enter' || e.trigger === 'beginning' || e.trigger === 'on_leave' || e.trigger === 'passive') && IS_UNICORN(card.type);
      const mustHaveStable = card.type !== CARD_TYPES.UPGRADE && card.type !== CARD_TYPES.DOWNGRADE && !isEnterTrigger && [EFFECTS.STEAL,EFFECTS.DESTROY,EFFECTS.RETURN_TO_HAND,EFFECTS.RETURN_TO_DECK,
        'sacrifice_self_destroy_unicorn','destroy_then_target_may_destroy',
        'remove_from_game','pull_random_hand'].includes(t);
      const mustHavePlayer = card.type===CARD_TYPES.DOWNGRADE||[EFFECTS.SKIP_TURN,'skip_turn','trade_hands',
        'destroy_all_basics_one_player',
        'time_rift','pull_random_from_hand','destroy_all_upgrades_one_player','black_market',
        'look_hand_take_one','look_and_take','sd_unicorns'].includes(t);
      if (mustHaveStable && (!targetPlayerId||!targetCardId)) return { error:'Select a target card in a stable first' };
      if (mustHavePlayer && !targetPlayerId) return { error:'Select a target player first' };
    }
    if (targetPlayerId && !this.players[targetPlayerId]) return { error:'Invalid target player' };
    if (card.effect?.targetOwner==='opponent' && targetPlayerId===pid) return { error:'Choose another player' };
    if (card.type===CARD_TYPES.MAGIC && [EFFECTS.DESTROY,'destroy_then_target_may_destroy'].includes(card.effect?.type) && targetPlayerId) { const _de=this._destroyTargetError(pid,targetPlayerId); if(_de) return {error:_de}; }
    // A directly-targeted Magic destroy/steal must name a card that actually is the right kind (e.g. Unicorn Poison:
    // "DESTROY a Unicorn card" can't be aimed at an Upgrade, nor at a Unicorn its owner's Pandamonium protects).
    if (card.type===CARD_TYPES.MAGIC && card.effect && [EFFECTS.DESTROY,EFFECTS.STEAL].includes(card.effect.type)
        && card.effect.targetType && card.effect.targetType!=='any' && targetPlayerId && targetCardId) {
      const tc = this.players[targetPlayerId].stable.find(c=>c.id===targetCardId);
      if (!tc) return { error:'Card not found in that Stable' };
      if (!this._matchesTargetType(tc, card.effect.targetType)) return { error:`${card.name} can only target a ${card.effect.targetType} card` };
      if (card.effect.targetType==='unicorn' && !this._isTargetableUnicorn(targetPlayerId, tc)) return { error:'That Unicorn cannot be targeted' };
    }
    this.pendingCard = { card, playerId:pid, cardIndex:idx, targetPlayerId, targetCardId, yayProtected };
    this.lastPlayed = { card, playerId: pid, ts: Date.now() };
    this.neighWindow = !yayProtected && !card.effect?.unneighable;
    this.neighWindowOpenedAt = this.neighWindow ? Date.now() : null;
    this.neighPassed = new Set();
    this.superNeighWindow = false;
    this.superNeighPendingCard = null;
    this.neighChain = [];
    if (this.neighWindow) this._logNeighOpen(pid, card);
    // Build a rich log entry: include target player and target card when known
    const tPName = targetPlayerId ? this.players[targetPlayerId]?.name : null;
    const tCName = targetCardId
      ? (this.players[targetPlayerId]?.stable.find(c=>c.id===targetCardId)?.name ||
         this.players[targetPlayerId]?.hand.find(c=>c.id===targetCardId)?.name)
      : null;
    const targetStr = tCName ? ` → ${tPName}'s ${tCName}` : tPName ? ` → ${tPName}` : '';
    this.addLog(`${player.name} plays ${card.emoji} ${card.name}${targetStr}…`);
    // No Neigh window opened (yay-protected, or an unneighable card like
    // Wrecking Ball / Elusive Oceloticorn) — the card resolves immediately.
    if (!this.neighWindow) return this._finalizeCardResolution();
    return { ok:true, neighWindow:true };
  }

  // ── Free plays ("immediately play it", Flare Gun) ───────────────────────────
  // A card played OUTSIDE the normal action: it is still a played card, so it opens the normal Neigh window, but it uses no
  // action and does not end the phase. `free` says what to do once the window resolves, whether the card was played or Neigh'd:
  //   {after:'done'|'doneB'}                       — finish the effect that triggered the play (Dragon Kiss, Wizard Unicorn)
  //   {after:'flare', targetId, remaining}         — Flare Gun: apply the skip, or (if Neigh'd) carry on with the turn start
  _startFreePlay(pid, card, tPid, tCid, free) {
    const player = this.players[pid];
    const idx = player.hand.findIndex(c => c.id === card.id);
    if (idx === -1) return { error:'Card not in hand' };
    const yayProtected = this._hasPassive(pid,'cards_cannot_be_neighed');
    this.pendingCard = { card, playerId:pid, cardIndex:idx, targetPlayerId:tPid, targetCardId:tCid, yayProtected, free };
    this.lastPlayed = { card, playerId: pid, ts: Date.now() };
    this.neighWindow = !yayProtected && !card.effect?.unneighable;
    this.neighWindowOpenedAt = this.neighWindow ? Date.now() : null;
    this.neighPassed = new Set();
    this.superNeighWindow = false;
    this.superNeighPendingCard = null;
    this.neighChain = [];
    if (this.neighWindow) this._logNeighOpen(pid, card);
    this.addLog(`${player.name} plays ${card.emoji} ${card.name}…`);
    // No Neigh window opened (yay-protected, or an unneighable card like
    // Wrecking Ball / Elusive Oceloticorn) — the card resolves immediately.
    if (!this.neighWindow) return this._finalizeCardResolution();
    return { ok:true, neighWindow:true };
  }

  // The free play is finished (played, or blocked by a Neigh): carry on with whatever started it.
  _afterFree(free, blocked) {
    if (free.after === 'done')  return this._effectDone();
    if (free.after === 'doneB') return this._effectDoneBeginning(this.currentPlayer);
    if (free.after === 'flare') return this._afterFlareGun(free, blocked);
  }

  _afterFlareGun(free, blocked) {
    const target = this.players[free.targetId];
    if (!blocked) {
      this.addLog(`${target.name} skips their Beginning of Turn phase and Draw phase`);
      this._salvageAllPendingOptions();
      this.pendingEffect = null; this.pendingEffectQueue = [];
      this.phase = PHASES.ACTION; this.actionsUsedThisTurn = 0;
      this.extraActionsThisTurn = this._hasPassive(free.targetId,'play_two_cards') ? 1 : 0;
      return;
    }
    // Neigh'd: any other Flare Gun holder may still try; otherwise the turn starts normally.
    const [next, ...rest] = free.remaining || [];
    if (next) { this.pendingEffect = { type:'flare_gun_offer', playerId:next.holder, targetId:free.targetId, cardId:next.cardId, remaining:rest }; return; }
    this.pendingEffect = null;
    this._beginningPhaseBody(free.targetId);
  }

  playInstant(...a) {
    const r = this._playInstantImpl(...a);
    this.recordEvent('play_neigh', { pid: a[0], cardId: a[1], neighChainLen: this.neighChain?.length || 0, error: r?.error || null, gameOver: !!r?.gameOver });
    return r;
  }
  _playInstantImpl(pid, cardId) {
    const player = this.players[pid];
    const idx = player.hand.findIndex(c => c.id === cardId);
    if (idx === -1) return { error:'Card not in hand' };
    const card = player.hand[idx];
    if (card.effect?.type !== EFFECTS.NEIGH && card.effect?.type !== 'neigh_remove_from_game') return { error:'Not a Neigh card' };
    if (this._hasPassive(pid,'cannot_play_neigh')) return { error:'Cannot play Neigh cards' };
    // Elusive Oceloticorn: "Other players cannot play Neigh cards" (while it is in a Stable).
    if (this.playerOrder.some(p => p !== pid && this._hasPassive(p,'others_cannot_play_neigh'))) return { error:'An Elusive Oceloticorn prevents you from playing Neigh cards' };
    if (this._hasPassive(pid,'cannot_play_instants')) return { error:'Brain Freeze prevents playing Instant cards' };

    // ── Countering a Neigh that's already in flight ──────────────────────────
    // Any player (including the original card's player) holding a Neigh card may play
    // it here to counter the most recent Neigh in the chain. This just extends the
    // chain and reopens the window — it does NOT resolve anything yet. The chain can
    // go arbitrarily deep (each side keeps countering with their remaining Neigh
    // cards) until someone with the current "top" card confirms nobody's countering
    // it (resolveNeigh), at which point the whole chain resolves based on its length:
    // an odd number of Neighs played means the last one stands and blocks the
    // original card; an even number means the original card resolves normally.
    if (this.superNeighWindow) {
      const topCard = this.neighChain.length ? this.neighChain[this.neighChain.length-1].card : null;
      if (topCard?.effect?.super) return { error:`${topCard.name} cannot be Neigh'd` };
      player.hand.splice(idx, 1);
      this.discard.push(card);
      const neighedCard = this.superNeighPendingCard?.card;
      const neighedPlayerId = this.superNeighPendingCard?.playerId || this.pendingCard?.playerId || null;
      this.addLog(`${player.name} Super Neigh! — ${neighedCard?.name || 'the Neigh'} is countered!`);
      this.neighChain.push({ card, playerId: pid });
      this.superNeighPendingCard = { card, playerId: pid };
      this.recordEvent('neigh_super_open', { pid, cardName: card.name, neighedName: neighedCard?.name || null, chain: this.neighChain.length });
      this.lastNeigh = { playerId: pid, playerName: player.name, cardName: card.name, card: this._compactCard(card), targetPlayerId: neighedPlayerId, targetCardName: neighedCard?.name || this.pendingCard?.card?.name || null, ts: Date.now() };
      this.neighWindowOpenedAt = Date.now();
      this.neighPassed = new Set();
      return { ok:true, superNeighWindow:true };
    }

    if (!this.neighWindow) return { error:'Nothing to Neigh' };
    player.hand.splice(idx, 1);
    this.discard.push(card);
    const pendingName = this.pendingCard?.card?.name || 'card';
    this.addLog(`${player.name} Neigh! — ${pendingName}…`);
    // Open the Super Neigh window instead of resolving immediately: the original card's
    // player (and anyone else holding a Neigh) gets a chance to Neigh this Neigh right back.
    this.neighWindow = false;
    this.superNeighWindow = true;
    this.neighChain = [{ card, playerId: pid }];
    this.superNeighPendingCard = { card, playerId: pid };
    this.lastNeigh = { playerId: pid, playerName: player.name, cardName: card.name, card: this._compactCard(card), targetPlayerId: this.pendingCard?.playerId || null, targetCardName: this.pendingCard?.card?.name || null, ts: Date.now() };
    this.neighWindowOpenedAt = Date.now();
    this.neighPassed = new Set();
    return { ok:true, superNeighWindow:true };
  }

  // How much longer (ms) the acting player must wait before they're allowed to
  // resolve/close the currently-open Neigh or Super Neigh window. 0 once elapsed.
  // NOTE: this is informational only at the engine level (used to populate
  // neighWaitRemainingMs in stateFor() for the client's countdown UI); the actual
  // wait is enforced in index.js's WebSocket handler for the human-initiated
  // 'resolve_neigh' message, not here in resolveNeigh() itself. Enforcing it here
  // would also gate every direct, in-process engine caller — including bot.js
  // (which already manages its own deliberate wait before calling this) and the
  // entire synchronous test suite, which calls resolveNeigh() immediately after
  // playCard() by design, with no real opponent present to react.
  _neighWaitRemaining() {
    if (!this.neighWindowOpenedAt) return 0;
    return Math.max(0, MIN_NEIGH_WAIT_MS - (Date.now() - this.neighWindowOpenedAt));
  }

  // Every other connected player currently holding a card that could actually
  // Neigh this — the only players whose response is meaningful. A player with
  // no Neigh card in hand has no decision to make, so they don't block anything.
  // A disconnected seat that a bot took over counts as present: the bot scheduler
  // gives it its turn/Neigh decision like any other bot instead of silently skipping it.
  _eligibleNeighResponders(actorId) {
    return this.playerOrder.filter(otherId => {
      if (otherId === actorId) return false;
      const p = this.players[otherId];
      if (!p || (p.connected === false && !p.isBot)) return false;
      if (this._hasPassive(otherId,'cannot_play_neigh')) return false;
      return p.hand.some(c => c.effect?.type==='neigh' || c.effect?.type==='neigh_remove_from_game');
    });
  }

  _allEligibleRespondersPassed(actorId) {
    return this._eligibleNeighResponders(actorId).every(otherId => this.neighPassed.has(otherId));
  }

  // Who the open Neigh / Super Neigh window is still waiting on: every opponent who
  // holds a playable Neigh and hasn't yet played one or passed ("Let it play").
  // Empty when nobody CAN respond — in which case the window needs no waiting at all.
  // A Super Neigh card can't itself be Neigh'd, so nobody can answer one.
  neighPendingResponders() {
    if (this.superNeighWindow) {
      const top = this.neighChain.length ? this.neighChain[this.neighChain.length-1] : null;
      if (!top || top.card?.effect?.super) return [];
      return this._eligibleNeighResponders(top.playerId).filter(id => !this.neighPassed.has(id));
    }
    if (this.neighWindow && this.pendingCard) {
      return this._eligibleNeighResponders(this.pendingCard.playerId).filter(id => !this.neighPassed.has(id));
    }
    return [];
  }

  // The acting player never has to press anything to let their own card play: the
  // window closes by itself the moment nobody is left who could Neigh it (nobody
  // holds a Neigh, or everyone who does has played one or passed). Called by the
  // server after every state change; deliberately NOT folded into playCard()/
  // resolveNeigh(), because the synchronous engine tests and bot.js call those
  // directly and expect the window to stay open until they close it.
  // Returns null when the window is still waiting (or none is open), otherwise
  // whatever closing it returned (may be {error} — e.g. a Queen Bee-blocked play).
  settleNeighWindow() {
    if (!this.neighWindow && !this.superNeighWindow) return null;
    if (this.neighWindow && !this.pendingCard) return null;
    if (this.superNeighWindow && !this.neighChain.length) return null;
    if (this.neighPendingResponders().length > 0) return null;
    return this.superNeighWindow ? this._finalizeNeighChain() : this._closeNeighWindowAndResolve();
  }

  // A player explicitly declines to Neigh the currently-open window. Once every
  // opponent who could actually Neigh it has either done so or passed, the
  // window closes automatically — nobody has to wait on the acting player's own
  // button (which still exists only as a fallback for a stalled/AFK opponent;
  // see MIN_NEIGH_WAIT_MS / index.js).
  passNeigh(...a) {
    const r = this._passNeighImpl(...a);
    this.recordEvent('pass_neigh', { pid: a[0], neighChainLen: this.neighChain?.length || 0, error: r?.error || null });
    return r;
  }
  _passNeighImpl(pid) {
    const isSuper = this.superNeighWindow;
    if (!this.neighWindow && !isSuper) return { error:'No Neigh window open' };
    const actorId = isSuper ? this.superNeighPendingCard?.playerId : this.pendingCard?.playerId;
    if (!actorId) return { error:'No pending card' };
    if (!this.players[pid]) return { error:'Unknown player' };
    if (pid === actorId) return { error:'You cannot pass on your own card — use resolve_neigh instead' };
    this.neighPassed.add(pid);
    const settled = this.settleNeighWindow();
    return settled || { ok:true };
  }

  _closeNeighWindowAndResolve() {
    this.recordEvent('neigh_close', { pid: this.pendingCard?.playerId, result: 'played_untouched', cardName: this.pendingCard?.card?.name });
    this.neighWindow = false;
    this.neighWindowOpenedAt = null;
    return this._finalizeCardResolution();
  }

  resolveNeigh(...a) {
    const r = this._resolveNeighImpl(...a);
    this.recordEvent('resolve_neigh', { pid: a[0], neighChainLen: this.neighChain?.length || 0, error: r?.error || null, gameOver: !!r?.gameOver });
    return r;
  }
  _resolveNeighImpl(pid) {
    // Super Neigh window open: the player who played the most recent (still-standing)
    // Neigh in the chain confirms nobody countered it further, so the chain resolves.
    if (this.superNeighWindow) {
      if (!this.superNeighPendingCard || pid !== this.superNeighPendingCard.playerId) return { error:'Not your Neigh to resolve' };
      return this._finalizeNeighChain();
    }
    if (!this.pendingCard || pid !== this.pendingCard.playerId) return { error:'Not your card' };
    if (!this.neighWindow && !this.pendingCard.yayProtected) return { error:'No pending card' };
    if (!this.neighWindow) return this._finalizeCardResolution(); // yayProtected: nothing to close
    return this._closeNeighWindowAndResolve();
  }

  // Resolves a Neigh chain of any depth once nobody counters the most recent Neigh.
  // Only the LAST Neigh in the chain "stood" (every earlier one in the chain was itself
  // countered by the next, so only the final one's own rider effects fire) — its
  // neighTarget_*/you_may_draw/both_may_draw effects target whoever's card or Neigh it
  // directly countered (the original card's owner, or the previous Neigh's player).
  // The original card's fate then depends purely on the chain's length: an odd number
  // of Neighs played means the last one stands and blocks the original card; an even
  // number means every Neigh in the chain cancelled the one before it, so the original
  // card resolves normally.
  _finalizeNeighChain() {
    const chain = this.neighChain;
    const last = chain[chain.length - 1];
    const card = last.card;
    const neigherPid = last.playerId;
    const isRemovedFromGame = card.effect?.type==='neigh_remove_from_game';
    // Whoever's card/Neigh this last Neigh directly countered: the previous entry in
    // the chain (already discarded), or the original pendingCard (still in hand) if
    // this was the first Neigh played.
    if (chain.length >= 2) {
      const prev = chain[chain.length - 2];
      // "may DRAW" is a choice, not a forced draw (a forced draw can push someone
      // over their hand limit into an unwanted discard they never agreed to) —
      // queue draw_n_optional per player instead of drawing unconditionally.
      if (card.effect?.neighTarget_may_draw) this._queueEffect({ type:'draw_n_optional', playerId:prev.playerId, amount:1, optional:true, source:card.name });
      // "must DISCARD a card" with no "at random" wording — the target picks
      // their own card, same convention as every other forced discard on cards.
      if (card.effect?.neighTarget_must_discard) this._queueEffect({ type:'discard_choice', playerId:prev.playerId, amount:1, source:card.name });
      if (card.effect?.you_may_draw) this._queueEffect({ type:'draw_n_optional', playerId:neigherPid, amount:1, optional:true, source:card.name });
      if (card.effect?.both_may_draw) {
        this._queueEffect({ type:'draw_n_optional', playerId:neigherPid, amount:1, optional:true, source:card.name });
        this._queueEffect({ type:'draw_n_optional', playerId:prev.playerId, amount:1, optional:true, source:card.name });
      }
      if (isRemovedFromGame) {
        const di = this.discard.findIndex(c => c.id === prev.card.id);
        if (di !== -1) {
          const removed = this.discard.splice(di,1)[0];
          this.removedFromGame.push(removed);
          this.addLog(`${removed.name} removed from game!`);
        }
      }
    } else {
      const countered = this.pendingCard?.playerId;
      if (card.effect?.neighTarget_may_draw) this._queueEffect({ type:'draw_n_optional', playerId:countered, amount:1, optional:true, source:card.name });
      if (card.effect?.neighTarget_must_discard) this._queueEffect({ type:'discard_choice', playerId:countered, amount:1, source:card.name });
      if (card.effect?.you_may_draw) this._queueEffect({ type:'draw_n_optional', playerId:neigherPid, amount:1, optional:true, source:card.name });
      if (card.effect?.both_may_draw) {
        this._queueEffect({ type:'draw_n_optional', playerId:neigherPid, amount:1, optional:true, source:card.name });
        this._queueEffect({ type:'draw_n_optional', playerId:countered, amount:1, optional:true, source:card.name });
      }
    }

    const blocked = chain.length % 2 === 1;
    if (!blocked) {
      // Even-length chain: every Neigh cancelled the one before it, so the original
      // card is unblocked and resolves exactly as if nobody had ever Neighed it.
      this.superNeighWindow = false; this.superNeighPendingCard = null; this.neighChain = []; this.neighWindowOpenedAt = null;
      this.recordEvent('neigh_close', { pid: chain[chain.length - 1]?.playerId || null, result: 'resolved', chainLen: chain.length });
      return this._finalizeCardResolution();
    }

    // Odd-length chain: the last Neigh stands and blocks the original card. Only a
    // chain of length 1 means the last (only) Neigh directly countered the original
    // card itself, so remove-from-game only applies to the original card in that case
    // — at length 3+ the last Neigh countered a previous Neigh instead (handled above),
    // and the original card is simply discarded as an ordinary consequence of parity.
    const targetPid = this.pendingCard?.playerId;
    const blockedCard = this.pendingCard?.card;
    const freePlay = this.pendingCard?.free;
    const pendingCardIndex = this.pendingCard?.cardIndex;
    const pendingName = blockedCard?.name || 'card';
    const removeOriginalFromGame = isRemovedFromGame && chain.length === 1;
    // Animation cue: this Neigh stood, so every client can tear the blocked card
    // apart at the caster's board. Recorded BEFORE the state is mutated below so the
    // full card face (id/name/emoji) is available; clients ignore stale timestamps.
    if (blockedCard) {
      this.lastNeighSuccess = {
        seq: ++this._neighSuccessSeq,
        ts: Date.now(),
        card: this._compactCard(blockedCard),
        cardId: blockedCard.id,
        cardName: blockedCard.name,
        ownerPid: targetPid || null,
        neigherPid,
        neigherName: this.players[neigherPid]?.name || null,
        neighCard: this._compactCard(card),
        chainLen: chain.length,
      };
      this.recordEvent('neigh_success', { pid: targetPid, cardName: blockedCard.name, neigherPid, chainLen: chain.length });
    }
    // The blocked card was "played" — it leaves the player's hand either way: discarded
    // normally, or removed from game entirely for Hex Neigh (never both).
    if (targetPid && blockedCard) {
      const hand = this.players[targetPid].hand;
      const hi = (pendingCardIndex!=null && hand[pendingCardIndex]?.id===blockedCard.id)
        ? pendingCardIndex
        : hand.findIndex(c=>c.id===blockedCard.id);
      if (hi !== -1) {
        const removed = hand.splice(hi,1)[0];
        if (removeOriginalFromGame) {
          this.removedFromGame.push(removed);
          this.addLog(`${pendingName} removed from game!`);
        } else {
          this.discard.push(removed);
        }
      }
    }
    if (this._hasPassive(targetPid,'on_neigh_take_card_from_neigher') && this.players[neigherPid].hand.length>0) {
      // "that player must GIVE you a card from their hand" — the Neigher picks which one.
      this._queueEffect({type:'target_discard',playerId:neigherPid,giveTo:targetPid,source:'Unicorn Caroler'});
      this.addLog(`Unicorn Caroler triggers — ${this.players[neigherPid].name} must give ${this.players[targetPid].name} a card`);
    }
    this.addLog(`${pendingName} — Neigh stands, blocked!`);
    this.superNeighWindow = false; this.superNeighPendingCard = null; this.neighChain = []; this.pendingCard = null; this.neighWindowOpenedAt = null;
    this.recordEvent('neigh_close', { pid: chain[chain.length - 1]?.playerId || null, result: 'blocked', cardName: pendingName, chainLen: chain.length });
    if (freePlay) {   // a free play was Neigh'd: no action was used and the phase is untouched — just carry on
      if (!this.pendingEffect) this._afterFree(freePlay, true);
      return { ok:true, negated:true };
    }
    this.phase = PHASES.END;
    if (!this.pendingEffect) {
      // No rider effect (may-draw/must-discard) queued above — safe to end the
      // turn immediately, exactly as before.
      this._endPhase();
    }
    // Else: a queued draw_n_optional/discard_choice (neighTarget_may_draw,
    // you_may_draw, both_may_draw, neighTarget_must_discard) is still pending —
    // calling _endPhase() unconditionally here would silently wipe it out
    // (_endPhase can itself overwrite pendingEffect, or jump straight to
    // _advanceTurn(), with no awareness of what's already queued). Leave it;
    // _effectDone() will call _endPhase() itself once that resolves.
    return { ok:true, negated:true };
  }

  // Resolves the original pending card (used both when nobody neighs at all, and when a
  // Neigh chain of even length cancels itself out).
  _finalizeCardResolution() {
    const { card, cardIndex, playerId:pid, targetPlayerId, targetCardId, free:_free } = this.pendingCard;
    const player = this.players[pid];
    const hi = (cardIndex!=null && player.hand[cardIndex]?.id===card.id)
      ? cardIndex
      : player.hand.findIndex(c=>c.id===card.id);
    if (hi !== -1) player.hand.splice(hi, 1);
    this.pendingCard = null;
    const result = this._resolveCardEffect(pid, card, targetPlayerId, targetCardId);
    if (result?.error) return result;
    if (_free) {
      const w0 = !!this.winner, w = this.winner || (!this._hasMandatoryPending() ? this._checkWin() : null);
      if (w) { this.phase=PHASES.GAME_OVER; this.winner=w; if(!w0){this.addLog(`🎉 ${this.players[w].name} wins!`); this.recordEvent('game_over', { winnerPid: w });} return {ok:true,gameOver:true,winner:w}; }
      if (!this.pendingEffect) this._afterFree(_free, false);   // effects the card queued carry on by themselves via _effectDone
      return { ok:true, pendingEffect: !!this.pendingEffect };
    }
    this.actionsUsedThisTurn++;
    const maxActions = 1 + this.extraActionsThisTurn;
    const alreadyWon = !!this.winner;
    const win = this.winner || (!this._hasMandatoryPending() ? this._checkWin() : null);
    if (win) { this.phase=PHASES.GAME_OVER; this.winner=win; if(!alreadyWon){this.addLog(`🎉 ${this.players[win].name} wins!`); this.recordEvent('game_over', { winnerPid: win });} return {ok:true,gameOver:true,winner:win}; }
    if (!this.pendingEffect) {
      if (this.actionsUsedThisTurn < maxActions) return { ok:true, pendingEffect: false }; // stay in action (Double Dutch)
      this.phase = PHASES.END; this._endPhase();
    } else {
      // A card effect is pending (for current player or an opponent).
      // Lock the action phase immediately — no more cards can be played.
      // _effectDone() will call _endPhase() → _advanceTurn() once all effects resolve.
      if (this.actionsUsedThisTurn < maxActions) return { ok:true, pendingEffect: true }; // Double Dutch still gets extra action first
      this.phase = PHASES.END; // mark END so playCard/actionDrawCard are blocked
      // Do NOT call _endPhase() here — _effectDone() handles turn advance after all effects resolve
    }
    return { ok:true, pendingEffect: !!this.pendingEffect };
  }

  _resolveCardEffect(pid, card, tPid, tCid) {
    const player  = this.players[pid];
    const tPlayer = tPid ? this.players[tPid] : null;
    const e = card.effect;
    switch(card.type) {
      case CARD_TYPES.BABY_UNICORN:
      case CARD_TYPES.BASIC_UNICORN:
      case CARD_TYPES.MAGICAL_UNICORN: {
        // Queen Bee: block basics from entering others. This is a blocked play, not a
        // completed one — return an error and restore the card to hand so the player's
        // turn/action isn't consumed by a card that never actually did anything.
        if (card.type===CARD_TYPES.BASIC_UNICORN) {
          for (const p of this.playerOrder) {
            if (p!==pid && this._hasPassive(p,'block_basic_to_others')) {
              player.hand.push(card);
              return {error:`${this.players[p].name}'s Queen Bee Unicorn blocks Basic Unicorns from entering any Stable but its own — choose a different action`};
            }
          }
        }
        // Extreme Adventurer: block basics entering own stable — same fix as above.
        if (card.type===CARD_TYPES.BASIC_UNICORN && this._hasPassive(pid,'block_basic_unicorns_own_stable')) {
          player.hand.push(card);
          return {error:`${card.name} is blocked by your Extreme Adventurer Unicorn — choose a different action`};
        }
        // Humbug: Magical Unicorn cards cannot enter your Stable (was defined but never
        // enforced anywhere — found while auditing this same bug class).
        if (card.type===CARD_TYPES.MAGICAL_UNICORN && this._hasPassive(pid,'block_magical_unicorns')) {
          player.hand.push(card);
          return {error:`${card.name} is blocked by your Humbug — choose a different action`};
        }
        player.stable.push(card);
        this.addLog(`${player.name} adds ${card.emoji} ${card.name} to stable`);
        this._onUnicornEntered(pid, card);   // Barbed Wire / Tiny Stable / Gingerbread Stable
        const r = this._enterTrigger(card,pid,tPid,tCid);
        if (this._offerTrojan(pid, card) && !r?.pendingEffect) return {ok:true};
        if (r?.pendingEffect) return {ok:true};
        break;
      }
      case CARD_TYPES.UPGRADE: {
        const target = tPlayer||player;
        target.stable.push({...card,isUpgrade:true});
        this.addLog(`${player.name} plays ${card.emoji} ${card.name} → ${target.name}'s stable`);
        if (target.id !== pid) {
          this._emitEffectEvent({ kind:'place_modifier', actorId:pid, sourceCard:this._compactCard(card), sourcePlayerId:pid, targetPlayerId:target.id, targetCardId:card.id, targetCard:this._compactCard(card) });
        }
        if (this._hasPassive(target.id,'on_upgrade_enter') && target.id===pid) this._drawCards(pid,1);
        if (card.effect?.type==='play_two_cards') this.extraActionsThisTurn=1;
        const r = this._enterTrigger(card,target.id,tPid,tCid);
        if (r?.pendingEffect) return {ok:true};
        break;
      }
      case CARD_TYPES.DOWNGRADE: {
        if (!tPlayer) return {error:'Downgrade requires a target player'};
        if (this._hasPassive(tPid,'block_downgrades_self_protected')) {
          player.hand.push(card);
          return {error:`${tPlayer.name} is protected by Saved by the Sigil — Downgrades cannot be played on them. Choose a different action`};
        }
        if (this._hasPassive(tPid,'downgrades_have_no_effect')) {
          player.hand.push(card);
          return {error:`${tPlayer.name} is protected by Dragon's Blessing — Downgrades have no effect. Choose a different action`};
        }
        tPlayer.stable.push({...card,isDowngrade:true});
        this.addLog(`${player.name} plays ${card.emoji} ${card.name} → ${tPlayer.name}'s stable`);
        this._onDowngradeEntered(tPid, card);   // Anti-Magic Bubble / Restricted Area
        if (tPlayer.id !== pid) {
          this._emitEffectEvent({ kind:'place_modifier', actorId:pid, sourceCard:this._compactCard(card), sourcePlayerId:pid, targetPlayerId:tPlayer.id, targetCardId:card.id, targetCard:this._compactCard(card) });
        }
        // (Barbed Wire is NOT triggered here: it only reacts to UNICORN cards entering or
        // leaving a Stable, and this is a Downgrade.)
        // Hand-limit changes are not applied here: _handLimit() derives them from whatever is in
        // the Stables right now, so they follow the card when it is moved, stolen, destroyed or neutralised.
        if (e?.type==='discard_hand_draw_one') { this.discard.push(...tPlayer.hand); tPlayer.hand=[]; this._drawCards(tPid,1); }
        if (e?.trigger==='enter' && e?.type===EFFECTS.SACRIFICE) this._queueEffect({type:'sacrifice_unicorn',playerId:tPid,source:card.name});
        // Anti-Magic Bubble / Restricted Area: their enter trigger fires in the Stable they land in.
        if (e?.trigger==='enter' && e?.type==='sacrifice_other_downgrades') this._enterTrigger(card, tPid, tPid, card.id);
        break;
      }
      case CARD_TYPES.MAGIC:
      case CARD_TYPES.INSTANT: {
        this.discard.push(card);
        const tPName2 = tPid ? this.players[tPid]?.name : null;
        const tCName2 = tCid ? this.players[tPid]?.stable.find(c=>c.id===tCid)?.name : null;
        const tStr2 = tCName2 ? ` → ${tPName2}'s ${tCName2}` : tPName2 ? ` → ${tPName2}` : '';
        this.addLog(`${player.name} plays ${card.emoji} ${card.name}${tStr2}`);
        const magicResult = this._executeMagic(pid,card,tPid,tCid);
        // Critical Hit: on_magic_play — may sacrifice Critical Hit to replay last magic from discard
        if (this._hasPassive(pid,'sacrifice_self_replay_magic')) {
          this._queueEffect({type:'critical_hit_optional',playerId:pid,magicCardId:card.id,optional:true});   // remember WHICH card was played
        }
        return magicResult;
      }
    }
    return {ok:true};
  }

  // Does `card` satisfy an effect's targetType ('unicorn' = any Unicorn, 'basic' = Basic Unicorn,
  // 'neigh' = a Neigh/Super Neigh/Hex Neigh etc. — which are type 'instant' — else an exact card type)?
  // Must stay in step with _searchDeckMatches/_searchDiscardMatches so a card OFFERED is never then REJECTED.
  _matchesTargetType(card, t) {
    if (!t) return true;
    if (t==='unicorn') return IS_UNICORN(card.type);
    if (t==='basic')   return card.type===CARD_TYPES.BASIC_UNICORN;
    if (t==='stable_card') return IS_UNICORN(card.type) || card.type===CARD_TYPES.UPGRADE || card.type===CARD_TYPES.DOWNGRADE;
    if (t==='upgrade_or_downgrade') return card.type===CARD_TYPES.UPGRADE || card.type===CARD_TYPES.DOWNGRADE;
    if (t==='neigh')   return card.effect?.type===EFFECTS.NEIGH;
    return card.type===t;
  }

  // Is there ANY legal card for a choose_destroy / choose_steal / choose_return pick? Used so that a MANDATORY pick
  // can't be dodged with {skip:true} while a legal target exists, but an impossible one can still be closed.
  _pickTargetExists(eff, pid) {
    return this.playerOrder.some(p => {
      if (eff.onlyPlayerId && p !== eff.onlyPlayerId) return false;
      if (p === pid && (eff.targetOwner==='opponent' || eff.type==='choose_steal')) return false;
      return this.players[p].stable.some(c => !eff.targetType ? true
        : eff.targetType==='unicorn' ? this._isTargetableUnicorn(p,c)
        : eff.targetType==='upgrade_or_downgrade' ? (c.type===CARD_TYPES.UPGRADE || c.type===CARD_TYPES.DOWNGRADE)
        : c.type===eff.targetType);
    });
  }

  // DESTROY always targets a card in ANOTHER player's Stable; SACRIFICE always targets a card in YOUR OWN Stable.
  // Swap the effect currently being resolved for its next step (like `this.pendingEffect={...}; return {ok:true}` used elsewhere).
  _queueEffectReplacing(next) { this.pendingEffect = next; return { ok:true }; }
  _destroyTargetError(pid, tPid) { return tPid===pid ? "DESTROY targets a card in ANOTHER player's Stable" : null; }

  _searchDeckMatches(e) {
    if (!e) return [...this.deck];
    if (e.fromExpansion) return this.deck.filter(c=>c.expansion===e.fromExpansion);
    if (e.nameContains) return this.deck.filter(c=>c.name.toLowerCase().includes(e.nameContains.toLowerCase()));
    if (e.targetType==='unicorn') return this.deck.filter(c=>IS_UNICORN(c.type));
    if (e.targetType==='magic')   return this.deck.filter(c=>c.type===CARD_TYPES.MAGIC);
    if (e.targetType==='upgrade') return this.deck.filter(c=>c.type===CARD_TYPES.UPGRADE);
    if (e.targetType==='downgrade') return this.deck.filter(c=>c.type===CARD_TYPES.DOWNGRADE);
    if (e.targetType==='instant') return this.deck.filter(c=>c.type===CARD_TYPES.INSTANT);
    if (e.targetType==='basic')   return this.deck.filter(c=>c.type===CARD_TYPES.BASIC_UNICORN);
    if (e.targetType==='neigh')   return this.deck.filter(c=>c.effect?.type===EFFECTS.NEIGH);
    if (e.targetType)             return this.deck.filter(c=>c.type===e.targetType);
    return [...this.deck];
  }

  _searchDiscardMatches(e) {
    if (!e) return [...this.discard];
    if (e.nameContains) return this.discard.filter(c=>c.name.toLowerCase().includes(e.nameContains.toLowerCase()));
    if (e.targetType==='unicorn') return this.discard.filter(c=>IS_UNICORN(c.type));
    if (e.targetType==='magic')   return this.discard.filter(c=>c.type===CARD_TYPES.MAGIC);
    if (e.targetType==='upgrade') return this.discard.filter(c=>c.type===CARD_TYPES.UPGRADE);
    if (e.targetType==='downgrade') return this.discard.filter(c=>c.type===CARD_TYPES.DOWNGRADE);
    if (e.targetType==='instant') return this.discard.filter(c=>c.type===CARD_TYPES.INSTANT);
    if (e.targetType==='basic')   return this.discard.filter(c=>c.type===CARD_TYPES.BASIC_UNICORN);
    if (e.targetType==='neigh')   return this.discard.filter(c=>c.effect?.type===EFFECTS.NEIGH);
    if (e.targetType==='stable_card') return this.discard.filter(c=>this._matchesTargetType(c,'stable_card'));
    if (e.targetType)             return this.discard.filter(c=>c.type===e.targetType);
    return [...this.discard];
  }

  // Remove matching cards from deck/discard, queue pick effect
  _searchDeckPick(pid, e, addToHand=true, intoStable=false, thenPlay=false, count=1) {
    const matches = this._searchDeckMatches(e);
    if (matches.length===0) { this.addLog(`Nothing found in deck`); return false; }
    const ids = new Set(matches.map(c=>c.id));
    this.deck = this.deck.filter(c=>!ids.has(c.id));
    this.deck = shuffle(this.deck);
    this._queueEffect({type:'search_deck_pick',playerId:pid,options:matches,addToHand,intoStable,thenPlay,count,optional:e?.optional||undefined,thenOthersDraw:e?.thenOthersDraw||undefined,source:e?.source||undefined});
    return true;
  }

  _discardPick(pid, e, addToHand=true, intoStable=false, thenDraw=0, endTurnAfter=false, count=1) {
    const matches = this._searchDiscardMatches(e);
    if (matches.length===0) { this.addLog(`Nothing in discard`); return false; }
    const ids = new Set(matches.map(c=>c.id));
    this.discard = this.discard.filter(c=>!ids.has(c.id));
    this._queueEffect({type:'from_discard_pick',playerId:pid,options:matches,addToHand,intoStable,thenDraw,endTurnAfter,targetType:e?.targetType||null,count,optional:e?.optional||undefined,source:e?.source||undefined});
    return true;
  }

  _enterTrigger(card, pid, tPid, tCid) {
    const _prev = this._srcName, _pt = this._srcType, _pc = this._srcCard;
    this._srcName = card.name; this._srcType = card.type; this._srcCard = card;
    try { return this._enterTriggerImpl(card, pid, tPid, tCid); } finally { this._srcName = _prev; this._srcType = _pt; this._srcCard = _pc; }
  }

  _enterTriggerImpl(card, pid, tPid, tCid) {
    const e = card.effect;
    if (!e) return null;
    // Passive-trigger cards have no enter effect (their numeric hand-limit modifiers are derived
    // on demand by _handLimit, not applied here).
    if (e.trigger && e.trigger !== 'enter') return null;
    const player = this.players[pid];
    if (card.type===CARD_TYPES.MAGICAL_UNICORN && this._unicornsNeutralized(pid)) {
      this.addLog(`${card.name} effect suppressed`); return null;
    }
    this._kittenProtects = false;   // only MAGIC cards are blocked by Magical Kittencorn (set true in _executeMagic)
    switch(e.type) {
      case EFFECTS.DRAW: {
        if (e.optional) { this._queueEffect({type:'draw_n_optional',playerId:pid,amount:e.amount||1,optional:true}); return {pendingEffect:true}; }
        this._drawCards(pid,e.amount||1); this.addLog(`${player.name} draws ${e.amount||1} (${card.name})`); break;
      }
      case 'draw_discard': this._drawCards(pid,e.draw||2); this._queueEffect({type:'discard',playerId:pid,amount:e.discard||1}); return {pendingEffect:true};
      // Generic enter "SACRIFICE a (Unicorn) card" (The Rad Scientist Unicorn).
      case EFFECTS.SACRIFICE: this._queueEffect({type:e.targetType==='unicorn'?'sacrifice_unicorn':'sacrifice_any',playerId:pid,source:card.name}); return {pendingEffect:true};
      case 'look_top_keep_one': { const top=this.deck.splice(0,e.amount||3); this._queueEffect({type:'look_top_keep_one',playerId:pid,options:top,discardRest:e.discardRest||false,giveRest:e.giveRest||false,optional:e.optional||false}); return {pendingEffect:true}; }
      case 'look_top_return_any_order': { const top=this.deck.splice(0,e.amount||3); this._queueEffect({type:'look_deck_return_order',playerId:pid,options:top}); return {pendingEffect:true}; }
      case 'look_top_return_same_order': { const top=this.deck.splice(0,e.amount||3); this._queueEffect({type:'look_deck_return_same',playerId:pid,options:top}); return {pendingEffect:true}; }
      case 'all_may_draw': {
        // "Each player (including you) MAY draw a card" — this is optional per
        // player, not a forced draw. Queue one draw_n_optional per player (in
        // turn order) so each gets their own confirm/skip choice.
        for (const p of this.playerOrder) this._queueEffect({ type:'draw_n_optional', playerId:p, amount:e.amount||1, optional:true });
        this.addLog(`${card.name}: each player may draw ${e.amount||1}`);
        if (this.pendingEffect) return {pendingEffect:true};
        break;
      }
      case EFFECTS.ALL_SACRIFICE: {
        const queue=this.playerOrder.filter(p=>e.targetType==='unicorn'?this.players[p].stable.some(c=>this._isTargetableUnicorn(p,c)):this.players[p].stable.length>0);
        for(const p of queue) this._queueEffect({type:e.targetType==='unicorn'?'sacrifice_unicorn':'sacrifice_any',playerId:p,source:card.name});
        if(queue.length>0) return {pendingEffect:true}; break;
      }
      case 'all_sacrifice_unicorn_draw': {
        // Each player chooses WHICH Unicorn to sacrifice (not auto-picked) —
        // queue one sacrifice_unicorn (then draw 1) per player with a valid target.
        const targets = this.playerOrder.filter(p => this.players[p].stable.some(c=>this._isTargetableUnicorn(p,c)));
        for (const p of targets) this._queueEffect({ type:'sacrifice_unicorn', playerId:p, source:card.name, thenDraw:1 });
        this.addLog(`${card.name}: all players must sacrifice a Unicorn, then draw 1`);
        break;
      }
      case EFFECTS.ALL_DISCARD: case 'all_discard': {
        // Each player chooses their own card to discard (not random).
        // Queue one discard_choice effect per player with a hand, in turn order.
        const targets = this.playerOrder.filter(p => this.players[p].hand.length > 0);
        for (const p of targets) this._queueEffect({ type:'discard_choice', playerId:p, amount:e.amount||1, source:card.name });
        this.addLog(`${card.name}: all players must discard ${e.amount||1}`);
        if (this.pendingEffect) return { pendingEffect:true };
        break;
      }
      case 'all_discard_take_one': {
        // "Each other player must DISCARD a card" — THEIR choice, not a random
        // pick — "choose one of the discarded cards" (the actor picks from
        // whatever they actually discarded, afterward). Chain one discard_choice
        // per victim, threading the gathered cards forward, then hand the actor
        // a take_one_from_list once everyone's discarded.
        const targets = this.playerOrder.filter(p=>p!==pid && this.players[p].hand.length>0);
        if (targets.length > 0) {
          const [first, ...rest] = targets;
          this._queueEffect({ type:'discard_choice', playerId:first, amount:1, source:card.name, gatherForActor:pid, gathered:[], remainingTargets:rest });
          return {pendingEffect:true};
        }
        this.addLog(`${player.name}: ${card.name} — nobody has cards in hand to discard`);
        break;
      }
      case EFFECTS.SEARCH_DECK: case 'search_deck': if(this._searchDeckPick(pid,e,e.addToHand!==false,e.intoStable===true)) return {pendingEffect:true}; if(e.optional){this._queueEffect({type:'search_deck_pick',playerId:pid,options:[],addToHand:e.addToHand!==false,intoStable:e.intoStable===true,optional:true,source:card.name}); return {pendingEffect:true};} break;
      // Ancestor Unicorn: SACRIFICE a Unicorn, then search the deck for a Unicorn into your Stable.
      case 'sacrifice_unicorn_search_unicorn': this._queueEffect({type:'sacrifice_unicorn_search_unicorn',playerId:pid,source:card.name}); return {pendingEffect:true};
      // Mama / Unexpected Miracle Unicorn: DISCARD a card, then bring a Baby from the Nursery.
      case 'discard_then_nursery': this._queueEffect({type:'discard_then_nursery',playerId:pid,optional:e.optional,amount:e.amount||1}); return {pendingEffect:true};
      case EFFECTS.FROM_DISCARD: case 'from_discard': if(this._discardPick(pid,e,e.addToHand!==false,e.intoStable===true)) return {pendingEffect:true}; if(e.optional){this._queueEffect({type:'from_discard_pick',playerId:pid,options:[],addToHand:e.addToHand!==false,intoStable:e.intoStable===true,optional:true,source:card.name}); return {pendingEffect:true};} break;
      case EFFECTS.STEAL: if(tPid&&tCid){if(this._maybeIntercept('steal',pid,tPid,tCid,false))return {pendingEffect:true}; this._stealCard(pid,tPid,tCid);}else{this._queueEffect({type:'choose_steal',playerId:pid,targetType:e.targetType||null,optional:e.optional});return {pendingEffect:true};} break;
      case EFFECTS.DESTROY: if(tPid&&tCid){if(this._maybeIntercept('destroy',pid,tPid,tCid,false))return {pendingEffect:true}; this._destroyCard(tPid,tCid,pid);}else{this._queueEffect({type:'choose_destroy',playerId:pid,targetType:e.targetType||null,optional:e.optional,thenSearchUnicornFor:e.thenSearchUnicornFor||undefined,thenBothMayDraw:e.thenBothMayDraw||undefined,thenAllDiscard:e.thenAllDiscard||undefined,source:card.name});return {pendingEffect:true};} break;
      case EFFECTS.RETURN_TO_HAND: if(tPid&&tCid){this._returnToHand(tPid,tCid,pid);}else{
        const eff={type:'choose_return',playerId:pid,targetOwner:e.targetOwner,optional:e.optional};
        if(!this._pickTargetExists(eff,pid)){this.addLog(`${player.name}: ${card.name} — no card to return, skipped`);break;}
        this._queueEffect(eff);return {pendingEffect:true};} break;
      case 'play_upgrade_from_hand': this._queueEffect({type:'play_upgrade_from_hand',playerId:pid,optional:e.optional}); return {pendingEffect:true};
      case 'play_basic_from_hand': { const hasBasic=player.hand.some(c=>c.type===CARD_TYPES.BASIC_UNICORN); if(hasBasic||e.optional){this._queueEffect({type:'play_basic_from_hand',playerId:pid,optional:e.optional}); return {pendingEffect:true};} this.addLog(`${player.name}: ${card.name} — no Basic Unicorn in hand to play`); break; }
      case EFFECTS.NURSERY: if(this.nursery.length>0||e.optional){this._queueEffect({type:'take_from_nursery',playerId:pid,optional:e.optional}); return {pendingEffect:true};} this.addLog(`${player.name}: ${card.name} — the Nursery is empty`); break;
      case 'sacrifice_all_own': { const dgs=player.stable.filter(c=>c.type===CARD_TYPES.DOWNGRADE); player.stable=player.stable.filter(c=>c.type!==CARD_TYPES.DOWNGRADE); this.discard.push(...dgs); break; }
      // Anti-Magic Bubble / Restricted Area: "SACRIFICE all OTHER Downgrade cards."
      case 'sacrifice_other_downgrades': { const dgs=player.stable.filter(c=>c.type===CARD_TYPES.DOWNGRADE&&c.id!==card.id); player.stable=player.stable.filter(c=>!(c.type===CARD_TYPES.DOWNGRADE&&c.id!==card.id)); this.discard.push(...dgs); if(dgs.length)this.addLog(`${player.name}: ${card.name} — sacrifices ${dgs.length} other Downgrade(s)`); break; }
      case 'sacrifice_then_revive': this._queueEffect({type:'sacrifice_then_revive',playerId:pid,step:'sacrifice',optional:e.optional}); return {pendingEffect:true};
      case 'discard_two_unicorns_revive': {
        // "you MAY discard 2 Unicorns…" — under MAY-doctrine an optional card
        // always offers the Activate/Skip banner, even when the cost or the
        // revive target isn't available (Skip just closes it). Only mandatory
        // variants auto-skip, with an explanatory log.
        const unicornsInHand = player.hand.filter(c=>IS_UNICORN(c.type)).length;
        const unicornsInDiscard = this.discard.filter(c=>IS_UNICORN(c.type)).length;
        const feasible = unicornsInHand >= 2 && unicornsInDiscard > 0;
        if (e.optional || feasible) {
          this._queueEffect({type:'discard_two_unicorns_revive',playerId:pid,optional:e.optional,feasible});
          return {pendingEffect:true};
        }
        this.addLog(`${player.name}: ${card.name} — can't activate (need 2 unicorns in hand + 1 in discard)`);
        break;
      }
      // Shark With a Horn: "you may SACRIFICE this card, then DESTROY a Unicorn card."
      // The whole chain is one up-front decision — queue it so the player can decline
      // before anything irreversible happens, instead of sacrificing synchronously here.
      case 'sacrifice_self_destroy_unicorn': {
        this._queueEffect({type:'sacrifice_self_destroy_unicorn',playerId:pid,sourceCardId:card.id,optional:e.optional});
        return {pendingEffect:true};
      }
      case 'destroy_upgrade_or_sacrifice_downgrade': {
        const anyModifier=Object.values(this.players).some(p=>p.stable.some(c=>c.type===CARD_TYPES.UPGRADE||c.type===CARD_TYPES.DOWNGRADE));
        if(!anyModifier && !card.effect?.optional){this.addLog(`${player.name}: ${card.name} — no Upgrades or Downgrades to target`);break;}
        this._queueEffect({type:'destroy_upgrade_or_sacrifice_downgrade',playerId:pid,optional:card.effect?.optional}); return {pendingEffect:true};
      }
      case 'discard_then_steal': this._queueEffect({type:'discard_then_steal',playerId:pid,optional:e.optional}); return {pendingEffect:true};
      case 'sacrifice_magical_search_basic': if (!player.stable.some(c=>c.type===CARD_TYPES.MAGICAL_UNICORN)) { this.addLog(`${card.name}: no Magical Unicorn to sacrifice`); break; } this._queueEffect({type:'sacrifice_magical_search_basic',playerId:pid}); return {pendingEffect:true};
      case 'discard_then_search_upgrade_into_stable': this._queueEffect({type:'discard_then_search_upgrade_into_stable',playerId:pid,optional:e.optional}); return {pendingEffect:true};
      case 'move_downgrade_steal_upgrade': this._queueEffect({type:'move_downgrade_steal_upgrade',playerId:pid,optional:e.optional}); return {pendingEffect:true};
      case 'look_hand_take_one': {
        if (tPid && this.players[tPid]?.hand.length) { this._queueEffect({type:'look_and_take',playerId:pid,targetPlayerId:tPid,revealedHand:(this.players[tPid]?.hand||[]).map(c=>({...c})),optional:e.optional||undefined}); return {pendingEffect:true}; }
        // Enter-trigger version (Entitled Unicorn / Officer Hornie): no pre-chosen
        // target — pick an opponent first, then look at their hand and take a Unicorn.
        if (this.playerOrder.some(p=>p!==pid&&this.players[p].hand.length>0)) { this._queueEffect({type:'choose_opponent_pull_random',playerId:pid,lookAndTake:true,optional:e.optional||undefined,sourceName:card.name,sourceType:card.type}); return {pendingEffect:true}; }
        this.addLog(`${player.name}: ${card.name} — no hand to look at`); break;
      }
      // Spy Unicorn: peek only. Entitled: take a Unicorn. Officer Hornie: discard a Unicorn.
      case 'peek_hand': case 'look_hand_take_unicorn': case 'look_hand_discard_unicorn': {
        const anyHand = this.playerOrder.some(p=>p!==pid&&this.players[p].hand.length>0);
        if (anyHand || e.optional) {
          this._queueEffect({type:'choose_opponent_pull_random',playerId:pid,lookAndTake:true,
            peekOnly:e.type==='peek_hand', unicornOnly:e.type!=='peek_hand', toDiscard:e.type==='look_hand_discard_unicorn',
            sourceName:card.name,sourceType:card.type});
          return {pendingEffect:true};
        }
        this.addLog(`${player.name}: ${card.name} — no hand to look at`); break;
      }
      // Peeping Narwhal: every other player shows you their hand (sequential peeks).
      case 'peek_all_hands': {
        for (const p of this.playerOrder) {
          if (p!==pid && this.players[p].hand.length>0)
            this._queueEffect({type:'look_and_take',playerId:pid,targetPlayerId:p,peekOnly:true,revealedHand:this.players[p].hand.map(c=>({...c})),sourceName:card.name,sourceType:card.type});
        }
        if (this.pendingEffect) return {pendingEffect:true};
        this.addLog(`${player.name}: ${card.name} — nobody has cards to show`); break;
      }
      // Game Master Unicorn: DISCARD your whole hand (mandatory).
      case 'discard_hand': { if(player.hand.length){this.discard.push(...player.hand);player.hand=[];} this.addLog(`${player.name}: ${card.name} — discards hand`); break; }
      // Nine-Tailed Foxicorn: SACRIFICE 2 Unicorns, then search the deck for a Unicorn into your Stable.
      case 'nine_tailed': {
        if (player.stable.filter(c=>this._isTargetableUnicorn(pid,c)).length>=2) { this._queueEffect({type:'nine_tailed',playerId:pid}); return {pendingEffect:true}; }
        this.addLog(`${player.name}: ${card.name} — not enough Unicorns to sacrifice`); break;
      }
      // Time-Shifting Unicorn: SACRIFICE 2 cards (any), then search the deck for a card into your hand.
      case 'sacrifice_two_cards': {
        if (player.stable.length>=2) { this._queueEffect({type:'sacrifice_two_cards',playerId:pid,sacrificed:[]}); return {pendingEffect:true}; }
        this.addLog(`${player.name}: ${card.name} — not enough cards to sacrifice`); break;
      }
      // Nightmare Unicorn: SACRIFICE 3 cards when this enters your Stable.
      case 'sacrifice_n_cards': {
        const need = e.amount || 3;
        if (player.stable.filter(c=>c.id!==card.id).length >= need) { this._queueEffect({type:'sacrifice_n_cards',playerId:pid,amount:need,sacrificed:[],source:card.name}); return {pendingEffect:true}; }
        this.addLog(`${player.name}: ${card.name} — not enough cards to sacrifice`); break;
      }
      // Elusive Oceloticorn: SACRIFICE 2 Unicorn cards (any number if fewer available).
      case 'sacrifice_n_unicorns': {
        const n = e.amount || 2;
        const unis = player.stable.filter(c=>c.id!==card.id&&IS_UNICORN(c.type)&&this._isTargetableUnicorn(pid,c));
        if (unis.length >= 1) { this._queueEffect({type:'sacrifice_n_cards',playerId:pid,amount:Math.min(n,unis.length),sacrificed:[],unicornOnly:true,source:card.name}); return {pendingEffect:true}; }
        this.addLog(`${player.name}: ${card.name} — no other Unicorns to sacrifice`); break;
      }
      // Academicorn: give another player one of YOUR Upgrades, then STEAL one of THEIRS.
      case 'move_upgrade_steal_upgrade': {
        const hasOwn = player.stable.some(c=>c.type===CARD_TYPES.UPGRADE);
        const hasOther = this.playerOrder.some(p=>p!==pid&&this.players[p].stable.some(c=>c.type===CARD_TYPES.UPGRADE));
        if ((hasOwn && hasOther) || e.optional===true) { this._queueEffect({type:'move_upgrade_steal_upgrade',playerId:pid,optional:e.optional===true,source:card.name}); return {pendingEffect:true}; }
        this.addLog(`${player.name}: ${card.name} — ${hasOwn ? 'no Upgrade in another player\'s Stable to steal' : 'no Upgrade in YOUR Stable to give'}`);
        break;
      }
      // Nightmare Pact: choose Unicorn/Upgrade/Downgrade, then may take one matching card from the discard each beginning.
      case 'nightmare_pact_choose': { this._queueEffect({type:'nightmare_pact_choose',playerId:pid,source:card.name,options:[{id:'unicorn',name:'🦄 Unicorns'},{id:'upgrade',name:'✨ Upgrades'},{id:'downgrade',name:'💣 Downgrades'}]}); return {pendingEffect:true}; }
      // Fortune Teller Unicorn: look at top 3, move any number to discard, rest back in any order.
      case 'look_top_discard_or_return': { const top=this.deck.splice(0,e.amount||3); if(top.length){this._queueEffect({type:'look_deck_discard_or_return',playerId:pid,options:top});return {pendingEffect:true};} this.addLog(`${player.name}: ${card.name} — the deck is empty`); break; }
      // Lady Justice Unicorn: move a Unicorn from the largest Stable to the smallest.
      case 'move_unicorn_max_to_min_stable': {
        const sizes = this.playerOrder.map(p=>({p,n:this.players[p].stable.filter(c=>this._isTargetableUnicorn(p,c)).length}));
        const max = sizes.reduce((a,b)=>b.n>a.n?b:a); const min = sizes.reduce((a,b)=>b.n<a.n?b:a);
        if ((max.n>0 && min.p!==max.p) || e.optional) { this._queueEffect({type:'lady_justice',playerId:pid,optional:e.optional}); return {pendingEffect:true}; }
        this.addLog(`${player.name}: ${card.name} — no Unicorn to move`); break;
      }
      case 'pull_random_hand': { const hasTarget=this.playerOrder.some(p=>p!==pid&&this.players[p].hand.length>0); if(hasTarget||e.optional){this._queueEffect({type:'choose_opponent_pull_random',playerId:pid,optional:e.optional}); return {pendingEffect:true};} this.addLog(`${player.name}: ${card.name} — nobody has cards in hand`); break; }
      case 'force_discard':
        if (tPid) {
          this._queueEffect({type:'target_discard',playerId:tPid,amount:e.amount||1,source:card.name});
          return {pendingEffect:true};
        } else if (e.optional) {
          // Player must pick a target opponent — queue chooser
          this._queueEffect({type:'choose_opponent_discard',playerId:pid,amount:e.amount||1,source:card.name});
          return {pendingEffect:true};
        }
        this.addLog(`${player.name}: ${card.name} — no target to force a discard from`);
        break;
      case 'move_upgrade_or_downgrade_between_stables': this._queueEffect({type:'move_upgrade_or_downgrade_between_stables',playerId:pid,optional:e.optional}); return {pendingEffect:true};
      case 'discard_n_others_discard_n': this._queueEffect({type:'discard_n_others_discard_n',playerId:pid}); return {pendingEffect:true};
      case 'all_may_destroy_unicorn': {
        // "EACH PLAYER (including you) may DESTROY a Unicorn card" — every
        // player gets their own independent optional choice, not just the
        // player who played this card. Queue one choose_destroy per player.
        for (const p of this.playerOrder) this._queueEffect({ type:'choose_destroy', playerId:p, targetType:'unicorn', optional:true, source:card.name });
        return {pendingEffect:true};
      }
      case 'choose_players_draw_each': this._queueEffect({type:'choose_players_draw_each',playerId:pid}); return {pendingEffect:true};
      // Jack the Reapercorn: "you MAY draw a card. If that card is a Neigh
      // card, you MAY reveal it and draw a second card." Both draws are a
      // choice — previously both were forced.
      case 'draw_if_neigh_draw_again': this._queueEffect({ type:'draw_n_optional', playerId:pid, amount:1, optional:true, revealIfNeighBonus:true, source:card.name }); return {pendingEffect:true};
      case 'draw_per_basic_in_stable': { const n=player.stable.filter(c=>c.type===CARD_TYPES.BASIC_UNICORN).length; if(n>0||e.optional){this._queueEffect({type:'draw_per_basic_in_stable',playerId:pid,amount:n,optional:e.optional}); return {pendingEffect:true};} this.addLog(`${player.name}: ${card.name} — no Basic Unicorns in your Stable to count`); break; }
      case 'sacrifice_basic_draw_three': this._queueEffect({type:'sacrifice_basic_draw_three',playerId:pid,optional:e.optional}); return {pendingEffect:true};
      case 'discard_remove_from_game': this._queueEffect({type:'discard_remove_from_game',playerId:pid,optional:e.optional}); return {pendingEffect:true};
      case 'discard_two_return_all_opponents_one': this._queueEffect({type:'discard_two_return_all_opponents_one',playerId:pid,optional:e.optional}); return {pendingEffect:true};
      case 'steal_baby':
        if (this._stealTargetsOfType(pid, CARD_TYPES.BABY_UNICORN).length) { this._queueEffect({type:'steal_baby',playerId:pid,optional:e.optional}); return {pendingEffect:true}; }
        this.addLog(`${player.name}: no Baby Unicorn to steal`); break;
      // The Great Narwhal: search deck for a Narwhal card by name
      case 'search_deck_by_name': if(e.nameContains){if(this._searchDeckPick(pid,{nameContains:e.nameContains},e.addToHand!==false,false))return {pendingEffect:true}; if(e.optional){this._queueEffect({type:'search_deck_pick',playerId:pid,options:[],addToHand:e.addToHand!==false,optional:true,source:card.name}); return {pendingEffect:true};}}break;
      // Adventures enter-trigger choice cards
      case 'choice_steal_baby_or_revive_basic': this._queueEffect({type:'choice_steal_baby_or_revive_basic',playerId:pid,optional:e.optional||undefined}); return {pendingEffect:true};
      case 'choice_discard_hand_draw3_or_trade_hands': this._queueEffect({type:'choice_discard_hand_draw3_or_trade_hands',playerId:pid,optional:e.optional||undefined}); return {pendingEffect:true};
      case 'choice_steal_upgrade_or_move_downgrade': this._queueEffect({type:'choice_steal_upgrade_or_move_downgrade',playerId:pid,optional:e.optional||undefined}); return {pendingEffect:true};
      case 'choice_force_all_discard_or_draw': this._queueEffect({type:'choice_force_all_discard_or_draw',playerId:pid,optional:e.optional||undefined}); return {pendingEffect:true};
      case 'foxicorn_shuffle_draw3': this._queueEffect({type:'foxicorn_shuffle_draw3',playerId:pid,optional:e.optional===true,source:card.name}); return {pendingEffect:true};
      // Nightmares: Currently Indisposed enter trigger — sacrifice a unicorn
      case 'sacrifice': this._queueEffect({type:'sacrifice_unicorn',playerId:pid,source:card.name}); return {pendingEffect:true};
      // Nightmares: Exorcise Regimen — handled inline in downgrade case, but if somehow routed here:
      case 'discard_hand_draw_one': {
        this.discard.push(...player.hand); player.hand=[]; this._drawCards(pid,1);
        this.addLog(`${player.name}: ${card.name} — discard hand, draw 1`); break;
      }
      // NSFW: temp steal enter triggers
      case 'steal_basic_temp':
        if (this._stealTargetsOfType(pid, CARD_TYPES.BASIC_UNICORN).length) { this._queueEffect({type:'steal_basic_temp',playerId:pid,sourceCardId:card.id}); return {pendingEffect:true}; }
        this.addLog(`${player.name}: no Basic Unicorn to steal`); break;
      case 'steal_baby_temp':
        if (this._stealTargetsOfType(pid, CARD_TYPES.BABY_UNICORN).length) { this._queueEffect({type:'steal_baby_temp',playerId:pid,sourceCardId:card.id}); return {pendingEffect:true}; }
        this.addLog(`${player.name}: no Baby Unicorn to steal`); break;
      // Stowaway Unicorn: "you may DRAW a card and reveal it..." — the may covers the
      // whole action, so when optional, queue a confirm/skip step instead of drawing
      // unconditionally (a revealed Downgrade could be forced into the stable otherwise).
      case 'draw_reveal_if_unicorn_upgrade_downgrade_into_stable': {
        if (e.optional) { this._queueEffect({type:'draw_reveal_if_unicorn_upgrade_downgrade_into_stable',playerId:pid,optional:true}); return {pendingEffect:true}; }
        const drawn=this.deck.shift(); if(drawn){if([CARD_TYPES.BASIC_UNICORN,CARD_TYPES.MAGICAL_UNICORN,CARD_TYPES.BABY_UNICORN,CARD_TYPES.UPGRADE,CARD_TYPES.DOWNGRADE].includes(drawn.type)){this._placeCard(pid,drawn,null,null);this.addLog(`${player.name} places ${drawn.emoji} ${drawn.name} in stable`);}else{player.hand.push(drawn);this.addLog(`${player.name} draws ${drawn.emoji} ${drawn.name}`);}} break;
      }
      case 'discard_look_top_three_keep_one': this._queueEffect({type:'discard_look_top_three_keep_one',playerId:pid,optional:e.optional}); return {pendingEffect:true};
      // Dingocorn (Control base deck): mirror of the Magic-card handler below.
      case 'all_return_baby_to_nursery': for(const p of this.playerOrder){const bs=this.players[p].stable.filter(c=>c.type===CARD_TYPES.BABY_UNICORN);if(bs.length){this.players[p].stable=this.players[p].stable.filter(c=>c.type!==CARD_TYPES.BABY_UNICORN);this.nursery.push(...bs);}}this.addLog(`${card.name}: all babies return to the Nursery`); break;
      case 'move_downgrade_to_opponent': this._queueEffect({type:'move_downgrade_to_opponent',playerId:pid,optional:e.optional}); return {pendingEffect:true};
      case 'discard_two_steal_any': this._queueEffect({type:'discard_two_steal_any',playerId:pid,optional:e.optional}); return {pendingEffect:true};
      case 'sacrifice_n_destroy_n': this._queueEffect({type:'sacrifice_n_destroy_n',playerId:pid,sacrificed:[],optional:e.optional}); return {pendingEffect:true};
      case 'discard_search_magic_play': case 'discard_wizard_search_magic': this._queueEffect({type:'discard_search_magic_play',playerId:pid,optional:e.optional||undefined}); return {pendingEffect:true};
      // Heuristic-discovered enter effects (NSFW base): "SACRIFICE/DISCARD a card" on enter.
      case 'discard': this._queueEffect({type:'discard',playerId:pid,amount:e.amount||1}); return {pendingEffect:true};
      // Passive/numeric modifiers applied on enter
      case EFFECTS.COUNT_AS_TWO: case EFFECTS.PROTECTION: case 'block_basic_to_others': case 'hand_visible':
      case 'cannot_play_neigh': case 'cannot_play_upgrades': case 'unicorns_are_pandas': case 'unicorns_are_basic':
      case 'unicorns_are_reindeer': case 'cards_cannot_be_neighed': case 'cannot_be_destroyed':
      case 'cannot_be_sacrificed_or_destroyed': case 'protection_from_dragon_destroy': case 'all_hand_limit_reduce':
      case 'reduce_hand_limit': case 'increase_hand_limit': case 'protection_from_unicorn_upgrade_effects':
      case 'cannot_destroy': case 'downgrades_have_no_effect': case 'unicorns_cannot_be_stolen':
      case 'block_magical_unicorns': case 'block_downgrades_self_protected': case 'tiny_stable_limit':
      case 'skip_beginning_phase': case 'cannot_win_with_basic': case 'cannot_win': case 'upgrades_cannot_be_destroyed':
      case 'on_neigh_take_card_from_neigher': case 'play_two_cards': case 'on_unicorn_enter':
      case 'on_upgrade_enter': case 'on_unicorn_enter_or_leave': case 'skip_draw': case 'discard_after_draw':
      case 'block_basic_unicorns_own_stable': case 'requires_basic_in_stable':
      case 'cannot_play_instants': case 'cannot_play_magic': case 'cannot_be_neighed_self':
      case 'double_all_discards': case 'objection_block_neigh': case 'extra_life_revive':
      case 'foreboding_doom_on_upgrade':
        break;
      default:
        this.addLog(`${card.name}: ${e.type}`);
        if (process.env.NODE_ENV !== 'production') {
          console.warn(`[UU] _enterTrigger: unhandled effect type '${e.type}' on card '${card.name}'`);
        }
    }
    return null;
  }

  _executeMagic(pid, card, tPid, tCid) {
    const _prev = this._srcName, _pt = this._srcType, _pc = this._srcCard;
    this._srcName = card.name; this._srcType = card.type; this._srcCard = card;
    try { return this._executeMagicImpl(pid, card, tPid, tCid); } finally { this._srcName = _prev; this._srcType = _pt; this._srcCard = _pc; }
  }

  _executeMagicImpl(pid, card, tPid, tCid) {
    const player  = this.players[pid];
    const tPlayer = tPid ? this.players[tPid] : null;
    const e = card.effect;
    if (!e) return {ok:true};
    this._kittenProtects = true; // this function only ever runs for Magic/Instant cards
    switch(e.type) {
      case EFFECTS.SEARCH_DECK: case 'search_deck': if(this._searchDeckPick(pid,e,e.addToHand!==false,e.intoStable===true)) return {pendingEffect:true}; break;
      // ── Generic fallbacks for heuristic-inferred alternate-base-deck magics ──
      // (Yoink!, Unicorn Trap, Wishing Well, Archangel's Blessing, Rainbow Bridge,
      //  Unicornucopia, Temporal Paradox, Sex/Drugs/Unicorns, Unicorn Acid Trip…)
      case EFFECTS.DRAW: this._drawCards(pid,e.amount||1); this.addLog(`${player.name} draws ${e.amount||1}`); break;
      case EFFECTS.DISCARD: this._queueEffect({type:'discard',playerId:pid,amount:e.amount||1,source:card.name,thenFromDiscardCount:e.thenFromDiscardCount||undefined}); return {pendingEffect:true};
      case EFFECTS.SACRIFICE: this._queueEffect({type:e.targetType==='unicorn'?'sacrifice_unicorn':'sacrifice_any',playerId:pid,source:card.name}); return {pendingEffect:true};
      case EFFECTS.STEAL: if(tPid&&tCid){if(this._maybeIntercept('steal',pid,tPid,tCid,false))return {pendingEffect:true}; this._stealCard(pid,tPid,tCid);}else{this._queueEffect({type:'choose_steal',playerId:pid,targetType:e.targetType||null,source:card.name});return {pendingEffect:true};} break;
      case EFFECTS.ALL_DISCARD: for(const p of this.playerOrder) this._queueEffect({type:'discard_choice',playerId:p,amount:e.amount||1,source:card.name}); break;
      case 'discard_then_draw': this._queueEffect({type:'discard_then_draw_beginning',playerId:pid,draw:e.draw||1,optional:e.optional===true}); return {pendingEffect:true};
      case 'rainbow_bridge': {
        const top=this.deck.shift();
        if (top) {
          const okT = IS_UNICORN(top.type) || top.type===CARD_TYPES.UPGRADE || top.type===CARD_TYPES.DOWNGRADE;
          if (okT) { this._placeCard(pid, top, null, null); this.addLog(`${player.name}: Rainbow Bridge reveals ${top.name} → Stable`); this._drawCards(pid,1); }
          else { player.hand.push(top); this.addLog(`${player.name}: Rainbow Bridge reveals ${top.name} (not a Stable card) → hand`); }
        } else this.addLog(`${player.name}: Rainbow Bridge — deck empty`);
        break;
      }
      case 'unicornucopia': {
        const lim=this._handLimit(pid); let guard=0;
        while (player.hand.length<lim && this.deck.length && guard++<lim+2) { const c=this.deck.shift(); if(c) player.hand.push(c); }
        this.addLog(`${player.name}: Unicornucopia — draws up to hand limit`);
        for (const p of this.playerOrder) if (p!==pid) this._queueEffect({type:'draw_n_optional',playerId:p,amount:2,optional:true,source:card.name});
        break;
      }
      case 'unicorn_acid_trip': {
        for (const p of this.playerOrder) {
          const pl=this.players[p]; const n=pl.hand.length;
          if (n>0) { this.discard.push(...pl.hand); pl.hand=[]; this._drawCards(p,n); }
        }
        this.addLog(`${player.name}: Unicorn Acid Trip — everyone flushes and redraws`);
        this._queueEffect({type:'draw_n_optional',playerId:pid,amount:2,optional:true,source:card.name});
        break;
      }
      case 'return_card_draw_one': this._queueEffect({type:'return_card_draw_one',playerId:pid,source:card.name}); return {pendingEffect:true};
      case 'archangel_blessing': {
        const has3 = player.stable.some(c=>this._isTargetableUnicorn(pid,c)) &&
                     player.stable.some(c=>c.type===CARD_TYPES.UPGRADE) &&
                     player.stable.some(c=>c.type===CARD_TYPES.DOWNGRADE);
        if (!has3) { this.addLog(`${player.name}: Archangel's Blessing — you don't have all 3 card types (nothing happens)`); break; }
        this._queueEffect({type:'archangel_blessing',playerId:pid,step:'unicorn',source:card.name}); return {pendingEffect:true};
      }
      case 'sd_unicorns': {
        if (!tPid || tPid===pid || !this.players[tPid]) return {error:'Select another player'};
        this._queueEffect({type:'sd_unicorns',playerId:tPid,actorId:pid,source:card.name}); return {pendingEffect:true};
      }
      case 'draw_discard': this._drawCards(pid,e.draw||3); this._queueEffect({type:'discard',playerId:pid,amount:e.discard||1}); break;
      // Spring Cleaning (magic): choose players → you discard that many → destroy a Unicorn in each.
      case 'spring_cleaning': {
        const others = this.playerOrder.filter(p=>p!==pid);
        if (!others.length) { this.addLog(`${player.name}: Spring Cleaning — no other players`); break; }
        this._queueEffect({ type:'spring_cleaning_players', playerId:pid, source:card.name }); break;
      }
      // Totally Not Two Unicorns (magic): draw 1, play 2 extra cards this turn, skip your next turn.
      case 'draw_play2_skip_next': this._drawCards(pid, e.draw||1); this.extraActionsThisTurn=(this.extraActionsThisTurn||0)+(e.extraActions||2); this.skippedPlayers.add(pid); this.addLog(`${player.name}: Totally Not Two Unicorns — draws ${e.draw||1}, plays ${e.extraActions||2} more cards, then SKIPS their next turn`); break;
      // Make it Rain / Make It Snow (magic): discard a fixed number ('all' = whole hand), draw, extra turn.
      case 'discard_fixed_draw_extra': this._queueEffect({ type:'discard_fixed_draw_extra', playerId:pid, amount:e.amount, draw:e.draw, source:card.name }); break;
      case 'draw_discard_extra_turn': this._drawCards(pid,e.draw||2); this._queueEffect({type:'discard_extra_turn_pending',playerId:pid,amount:e.discard||3}); break;
      case EFFECTS.DESTROY: if(tPid&&tCid){
        if (!this._maybeIntercept('destroy',pid,tPid,tCid,true)) this._destroyCard(tPid,tCid,pid,true);
        // Rainbow Bazooka: "Both you and that player may DRAW a card."
        if (e.thenBothMayDraw) { this._queueEffect({type:'draw_n_optional',playerId:pid,amount:1,optional:true,source:card.name}); this._queueEffect({type:'draw_n_optional',playerId:tPid,amount:1,optional:true,source:card.name}); }
        // Horrifying Impaling: "Each player (including you) must DISCARD a card."
        if (e.thenAllDiscard) for (const p of this.playerOrder) this._queueEffect({type:'discard_choice',playerId:p,amount:1,source:card.name});
        if (this.pendingEffect) return {pendingEffect:true};
      } else return {error:'Select target card'}; break;
      case EFFECTS.RETURN_TO_HAND:
        if(e.all&&e.ownStable){const unis=player.stable.filter(c=>this._isTargetableUnicorn(pid,c));player.stable=player.stable.filter(c=>!this._isTargetableUnicorn(pid,c));player.hand.push(...unis);this._drawCards(pid,2);this.addLog(`${player.name} returns unicorns to hand, draws 2`);}
        else if(tPid&&tCid){
          this._returnToHand(tPid,tCid,pid);
          if(e.thenDiscard){const owner=e.thenDiscard.owner==='target'?tPid:pid;this._queueEffect({type:'target_discard',playerId:owner,amount:e.thenDiscard.amount||1,source:'Back Kick'});}
        } else return {error:'Select target'};
        break;
      case EFFECTS.RETURN_TO_DECK:
        if(tPid&&tCid){const idx=this.players[tPid].stable.findIndex(c=>c.id===tCid);if(idx!==-1){const c=this.players[tPid].stable.splice(idx,1)[0];this.deck.push(c);this.deck=shuffle(this.deck);this.addLog(`${player.name} returns ${c.name} to deck`);this._emitEffectEvent({ kind:'return', actorId:pid, sourceCard:this._compactCard(this._srcCard), sourcePlayerId:pid, targetPlayerId:tPid, targetCardId:c.id, targetCard:this._compactCard(c) });}}
        else return {error:'Select target'};
        break;
      case EFFECTS.TRADE_HANDS: case 'trade_hands':
        if(tPlayer){[player.hand,tPlayer.hand]=[tPlayer.hand,player.hand];this.addLog(`${player.name} trades hands with ${tPlayer.name}`);this._emitEffectEvent({ kind:'spell', label:'🔄 SWAP', actorId:pid, sourceCard:this._compactCard(this._srcCard), sourcePlayerId:pid, targetPlayerId:tPid });}
        else return {error:'Select target player'};
        break;
      case EFFECTS.SKIP_TURN: case 'skip_turn':
        if(tPid){this.skippedPlayers.add(tPid);this.addLog(`${tPlayer.name} skips next turn`);this._emitEffectEvent({ kind:'spell', label:'⏭️ SKIP', actorId:pid, sourceCard:this._compactCard(this._srcCard), sourcePlayerId:pid, targetPlayerId:tPid });}
        else return {error:'Select target player'};
        break;
      case EFFECTS.FROM_DISCARD: case 'from_discard': case 'revive_unicorn':
        this._discardPick(pid,e.type==='revive_unicorn'?{targetType:'unicorn'}:e,e.type!=='revive_unicorn',e.type==='revive_unicorn'||e.intoStable); break;
      case 'all_discard_one_shuffle_discard': {
        const targets = this.playerOrder.filter(p => this.players[p].hand.length > 0);
        if (targets.length === 0) {
          this.deck = shuffle([...this.deck, ...this.discard]); this.discard = [];
          this.addLog(`${card.name}: no one had a card to discard; discard pile shuffled in`);
        } else {
          targets.forEach((p, i) => this._queueEffect({ type:'discard_choice', playerId:p, amount:1, source:card.name, thenShuffleDiscard: i === targets.length - 1 }));
          this.addLog(`${card.name}: all players must discard 1 (their choice)`);
        }
        break;
      }
      case 'all_sacrifice_upgrades_downgrades_shuffle':
        for(const p of this.playerOrder){const rm=this.players[p].stable.filter(c=>c.type===CARD_TYPES.UPGRADE||c.type===CARD_TYPES.DOWNGRADE);this.players[p].stable=this.players[p].stable.filter(c=>c.type!==CARD_TYPES.UPGRADE&&c.type!==CARD_TYPES.DOWNGRADE);this.discard.push(...rm);}
        this.deck=shuffle([...this.deck,...this.discard]);this.discard=[];this.addLog(`Reset Button`); break;
      case 'all_sacrifice_upgrades_downgrades':
        for(const p of this.playerOrder){const rm=this.players[p].stable.filter(c=>c.type===CARD_TYPES.UPGRADE||c.type===CARD_TYPES.DOWNGRADE);this.players[p].stable=this.players[p].stable.filter(c=>c.type!==CARD_TYPES.UPGRADE&&c.type!==CARD_TYPES.DOWNGRADE);this.discard.push(...rm);}
        this.addLog(`Dragon-Scorched Stables`); break;
      case 'shake_up_shuffle_draw5': case 'shuffle_hand_discard_draw5':
        this.discard.push(...player.hand);player.hand=[];this.deck=shuffle([...this.deck,...this.discard]);this.discard=[];this._drawCards(pid,5);this.addLog(`${player.name}: Shake Up`); break;
      case 'return_one_each_stable': case 'all_return_one_to_hand': {
        const remaining = this.playerOrder.filter(p=>this.players[p].stable.length>0);
        if (remaining.length>0) this._queueEffect({type:'return_one_each_stable',playerId:pid,remaining});
        break;
      }
      case 'move_upgrade_or_downgrade_between_stables': this._queueEffect({type:'move_upgrade_or_downgrade_between_stables',playerId:pid}); break;
      case 'destroy_upgrade_or_sacrifice_downgrade': {
        const anyMod=Object.values(this.players).some(p=>p.stable.some(c=>c.type===CARD_TYPES.UPGRADE||c.type===CARD_TYPES.DOWNGRADE));
        if(!anyMod){this.addLog(`${player.name}: no Upgrades or Downgrades to target`);break;}
        this._queueEffect({type:'destroy_upgrade_or_sacrifice_downgrade',playerId:pid}); break;
      }
      case 'sacrifice_then_destroy_two': this._queueEffect({type:'sacrifice_then_destroy_two',playerId:pid,step:'sacrifice'}); break;
      case 'move_own_unicorn_steal_unicorn': {
        const hasOwn = player.stable.some(c=>this._isTargetableUnicorn(pid,c));
        const hasTargetUnicorn = this.playerOrder.some(p=>p!==pid && this.players[p].stable.some(c=>this._isTargetableUnicorn(p,c)));
        if (hasOwn && hasTargetUnicorn) this._queueEffect({type:'move_own_unicorn_steal_unicorn',playerId:pid});
        else this.addLog(`${card.name}: no valid Unicorns to swap`);
        break;
      }
      case 'look_hand_take_one': case 'look_and_take':
        if(tPlayer)this._queueEffect({type:'look_and_take',playerId:pid,targetPlayerId:tPid,revealedHand:tPlayer.hand.map(c=>({...c})),optional:e.optional||undefined});
        else return {error:'Select target player'};
        break;
      case 'all_sacrifice_unicorn': case EFFECTS.ALL_SACRIFICE: {
        const queue=this.playerOrder.filter(p=>this.players[p].stable.some(c=>this._isTargetableUnicorn(p,c)));
        for(const p of queue)this._queueEffect({type:'sacrifice_unicorn',playerId:p,source:card.name}); break;
      }
      case 'all_sacrifice_discard_shuffle_deal5': {
        // "DISCARD their hand" — all of it, no choice, happens immediately for
        // everyone. "SACRIFICE a card" (from their Stable) IS a choice, though
        // — queue one sacrifice_any per player with a stable card to sacrifice;
        // the shuffle + deal-5 happens once the LAST one resolves (thenShuffleDealFive).
        for (const p of this.playerOrder) { this.discard.push(...this.players[p].hand); this.players[p].hand=[]; }
        const targets = this.playerOrder.filter(p => this.players[p].stable.length>0);
        if (targets.length === 0) {
          this.deck=shuffle([...this.deck,...this.discard]);this.discard=[];
          for(const p of this.playerOrder)this._drawCards(p,5);
          this.addLog(`Rainbow Shitstorm!`);
        } else {
          targets.forEach((p,i) => this._queueEffect({ type:'sacrifice_any', playerId:p, source:card.name, thenShuffleDealFive: i===targets.length-1 }));
          this.addLog(`${card.name}: everyone discards their hand; each player must now sacrifice a card`);
        }
        break;
      }
      case 'sacrifice_n_destroy_n': this._queueEffect({type:'sacrifice_n_destroy_n',playerId:pid,sacrificed:[]}); break;
      case 'sacrifice_unicorn_revive_unicorn': this._queueEffect({type:'sacrifice_then_revive',playerId:pid,step:'sacrifice'}); break;
      case 'discard_two_steal_unicorn': this._queueEffect({type:'discard_n_steal_unicorn',playerId:pid,needed:2}); break;
      case 'discard_then_steal': this._queueEffect({type:'discard_then_steal',playerId:pid}); break;
      case 'search_deck_magic_play_immediately': this._queueEffect({type:'search_deck_magic_play',playerId:pid}); break;
      case 'discard_two_bring_two_babies': this._queueEffect({type:'discard_two_bring_two_babies',playerId:pid}); break;
      case EFFECTS.EXTRA_TURN: this.extraTurns[pid]=(this.extraTurns[pid]||0)+1;this.addLog(`${player.name} takes extra turn!`); break;
      case 'apocalypse_sacrifice_all_destroy_each_search': {
        // Sacrifice ALL of your own Unicorns — no choice involved, matches the text.
        // Every Unicorn goes through _sacrificeCard so its own "if this card is sacrificed" effect (Annoying Flying
        // Unicorn, Stabby, Phoenix…) and Barbed Wire etc. actually fire.
        for (const id of player.stable.filter(c=>this._isTargetableUnicorn(pid,c)).map(c=>c.id)) this._sacrificeCard(pid,id);
        // "DESTROY a Unicorn card in EACH other player's Stable" — the ACTOR
        // chooses which one in each stable (standard destroy convention), not
        // auto-picked. Queue one choose_destroy per opponent who has a target.
        const targets = this.playerOrder.filter(p=>p!==pid && this.players[p].stable.some(c=>this._isTargetableUnicorn(p,c)));
        for (const p of targets) this._queueEffect({ type:'choose_destroy', playerId:pid, targetType:'unicorn', onlyPlayerId:p, source:card.name });
        if(e.searchFor)this._searchDeckPick(pid,{nameContains:e.searchFor},false,true);
        this.addLog(`${card.name}: Apocalypse!`);
        if (this.pendingEffect) return {pendingEffect:true};
        break;
      }
      case 'destroy_three_add_three_babies': this._queueEffect({type:'destroy_three_add_three_babies',playerId:pid,targetPlayerId:tPid}); break;
      case 'sacrifice_four_search_four': this._queueEffect({type:'sacrifice_four_search_four',playerId:pid}); break;
      case 'discard_up_to_two_force_sacrifice': this._queueEffect({type:'discard_up_to_two_force_sacrifice',playerId:pid}); break;
      case 'destroy_each_opponent_unicorn_offer_babies': {
        // "DESTROY a Unicorn in EACH other player's Stable" — the ACTOR chooses
        // which one (standard destroy convention), not auto-picked. "Each other
        // player MAY bring a Baby Unicorn from the Nursery" — THEIR optional
        // choice, triggered only for whoever actually lost a Unicorn.
        const targets = this.playerOrder.filter(p=>p!==pid && this.players[p].stable.some(c=>this._isTargetableUnicorn(p,c)));
        for (const p of targets) this._queueEffect({ type:'choose_destroy', playerId:pid, targetType:'unicorn', onlyPlayerId:p, thenOfferNurseryTo:p, source:'Spray Bottle of Youth' });
        this.addLog(`Spray Bottle of Youth`);
        if (this.pendingEffect) return {pendingEffect:true};
        break;
      }
      case 'all_return_baby_to_nursery': for(const p of this.playerOrder){const b=this.players[p].stable.findIndex(c=>c.type===CARD_TYPES.BABY_UNICORN);if(b!==-1)this.nursery.push(this.players[p].stable.splice(b,1)[0]);}this.addLog(`All return babies`); break;
      case 'draw_equal_to_basics_in_stable': { const n=player.stable.filter(c=>c.type===CARD_TYPES.BASIC_UNICORN).length;if(n>0){this._drawCards(pid,n);this.addLog(`${player.name} draws ${n}`);} break; }
      case 'revive_basic_draw': this._discardPick(pid,{targetType:'basic'},false,true,1); break;
      case 'destroy_all_basics_one_player': this._queueEffect({type:'destroy_all_basics_one_player',playerId:pid,targetPlayerId:tPid}); break;
      case 'search_nightmare_downgrade_into_stable': {   // The Cornjuring: "Search the deck for a Nightmare Downgrade card and bring it into ANY player's Stable, then shuffle"
        const matches = this.deck.filter(c=>c.type===CARD_TYPES.DOWNGRADE && c.expansion==='nightmares');
        if (!matches.length) { this.addLog(`${player.name}: The Cornjuring — no Nightmare Downgrade left in the deck`); this.deck=shuffle(this.deck); break; }
        const ids = new Set(matches.map(c=>c.id)); this.deck = this.deck.filter(c=>!ids.has(c.id));
        this._queueEffect({type:'search_deck_pick',playerId:pid,options:matches,addToHand:false,intoStable:true,placeInPlayer:(tPid && this.players[tPid]) ? tPid : pid});
        break;
      }
      case 'remove_from_game':
        // Route through _destroyCard (byMagic=true, toRemovedFromGame=true) so this respects
        // indestructible cards (Phantom Unicorn), Kittencorn's magic-destroy immunity, all
        // discard-instead shields (Dragon Protection, Black Knight, on_sac_or_destroy), the
        // Phoenix, and on_sac_or_destroy/on_steal_or_destroy triggers — and is still
        // interceptable via Fishing Rod / Unicorn Net — instead of bypassing all of it.
        if(tPid&&tCid){
          if(!this._maybeIntercept('destroy',pid,tPid,tCid,true,{toRemovedFromGame:true})) this._destroyCard(tPid,tCid,pid,true,true);
        } else return {error:'Select target'};
        break;
      case 'force_discard_give_card_destroy_unicorn': this._queueEffect({type:'fuck_marry_kill',playerId:pid}); break;
      case 'sacrifice_revive_upgrade_from_discard': this._queueEffect({type:'sacrifice_revive_upgrade_from_discard',playerId:pid}); break;
      case 'move_own_card_pull_from_that_player': this._queueEffect({type:'move_own_card_pull_from_that_player',playerId:pid}); break;
      case 'discard_n_draw_n_extra_turn': this._queueEffect({type:'discard_n_draw_n_extra_turn',playerId:pid}); break;
      case 'destroy_then_target_may_destroy':
        if(tPid&&tCid){
          if(!this._maybeIntercept('destroy',pid,tPid,tCid,false)) this._destroyCard(tPid,tCid,pid);
          this._queueEffect({type:'may_destroy_optional',playerId:tPid,source:card.name});
        }
        else return {error:'Select target'}; break;
      case EFFECTS.NEIGH: case 'neigh_remove_from_game': break;
      // Adventures magic choice cards
      case 'choice_sacrifice_destroy_or_revive_from_discard': this._queueEffect({type:'choice_sacrifice_destroy_or_revive_from_discard',playerId:pid}); break;
      case 'choice_draw3_discard1_or_add_from_discard': this._queueEffect({type:'choice_draw3_discard1_or_add_from_discard',playerId:pid}); break;
      case 'choice_discard3_extra_turn_or_move_steal_unicorn': this._queueEffect({type:'choice_discard3_extra_turn_or_move_steal_unicorn',playerId:pid}); break;
      case 'choice_reveal_all_hands_or_take_from_all': this._queueEffect({type:'choice_reveal_all_hands_or_take_from_all',playerId:pid,revealedHands:Object.fromEntries(this.playerOrder.map(p=>[p,this.players[p].hand.map(c=>({...c}))]))}); break;
      case 'choice_revive_unicorn_or_two_unicorns_to_hand': this._queueEffect({type:'choice_revive_unicorn_or_two_unicorns_to_hand',playerId:pid}); break;
      // Intercept instants — these are played reactively (handled via playInstant flow); if somehow in magic path, treat as no-op
      case 'intercept_steal_into_your_stable': case 'intercept_sacrifice_or_destroy_add_to_hand': break;
      // Flare Gun is played at the START of another player's turn (see _offerFlareGuns), never as an action.
      case 'target_skip_beginning_and_draw': break;
      // ── Control / NSFW base deck Magic cards ─────────────────────────────────
      // Baby Trap: "STEAL a Baby Unicorn card." — mirror of the enter-trigger handler.
      case 'steal_baby':
        if (this._stealTargetsOfType(pid, CARD_TYPES.BABY_UNICORN).length) { this._queueEffect({type:'steal_baby',playerId:pid,optional:e.optional}); return {pendingEffect:true}; }
        this.addLog(`${player.name}: no Baby Unicorn to steal`); break;
      // Unicorn Enema / Semenbiscuit-style: "SACRIFICE all Downgrade cards in your Stable."
      case 'sacrifice_all_own': { const dgs=player.stable.filter(c=>c.type===CARD_TYPES.DOWNGRADE); player.stable=player.stable.filter(c=>c.type!==CARD_TYPES.DOWNGRADE); this.discard.push(...dgs); if(dgs.length)this.addLog(`${player.name}: ${card.name} — sacrifices ${dgs.length} Downgrade(s)`); break; }
      // Merry-Go-Round: each player passes their whole hand to the left.
      case 'pass_hands_left': {
        if (this.playerOrder.length < 2) { this.addLog(`${card.name}: needs another player`); break; }
        const hands = this.playerOrder.map(p => this.players[p].hand);
        this.playerOrder.forEach((p,i) => { this.players[p].hand = hands[(i-1+hands.length)%hands.length]; });
        this.addLog(`${card.name}: everyone passes their hand to the left`); break;
      }
      // Prospecting: flip top cards into discard until a Unicorn appears, bring it into Stable.
      case 'flip_until_unicorn': {
        if (!this.deck.length && this.discard.length) { this.deck = shuffle(this.discard); this.discard = []; }
        let found = null, flipped = 0;
        while (this.deck.length) { const c = this.deck.shift(); if (IS_UNICORN(c.type)) { found = c; break; } this.discard.push(c); flipped++; }
        if (found) { this._placeCard(pid, found, null, null); this.addLog(`${card.name}: flipped ${flipped} card(s), found ${found.emoji} ${found.name}`); }
        else this.addLog(`${card.name}: no Unicorn left in the deck`);
        break;
      }
      // Time Rift: return the target's whole Stable to hand, then immediately put the same cards back.
      case 'time_rift': {
        if (!tPlayer) return { error:'Select target player' };
        const moved = tPlayer.stable.splice(0, tPlayer.stable.length);
        tPlayer.hand.push(...moved);
        tPlayer.hand = tPlayer.hand.filter(c => !moved.includes(c));
        tPlayer.stable.push(...moved);
        this.addLog(`${card.name}: ${tPlayer.name}'s Stable flickers out of and back into existence (${moved.length} card(s))`);
        break;
      }
      // Breaking and Entering: pull N cards at random from another player's hand.
      case 'pull_random_from_hand': {
        if (!tPlayer) return { error:'Select target player' };
        if (!tPlayer.hand.length) { this.addLog(`${card.name}: ${tPlayer.name} has no cards in hand`); break; }
        const n = Math.min(e.amount||2, tPlayer.hand.length);
        for (let i=0;i<n;i++){const ri=Math.floor(Math.random()*tPlayer.hand.length);const c=tPlayer.hand.splice(ri,1)[0];player.hand.push(c);this.addLog(`${player.name} pulls a random card from ${tPlayer.name}`);}
        break;
      }
      // Buck Naked: DESTROY all Upgrade cards in another player's Stable.
      case 'destroy_all_upgrades_one_player': {
        if (!tPlayer) return { error:'Select target player' };
        const ups = tPlayer.stable.filter(c => c.type === CARD_TYPES.UPGRADE);
        if (!ups.length) { this.addLog(`${card.name}: no Upgrades in ${tPlayer.name}'s Stable`); break; }
        for (const u of ups) this._destroyCard(tPid, u.id, pid, true);
        this.addLog(`${card.name}: destroys all ${ups.length} Upgrade(s) in ${tPlayer.name}'s Stable`);
        break;
      }
      // Blaze and Graze: reveal top card — Unicorn into Stable, anything else into hand.
      case 'reveal_top_unicorn_into_stable': {
        const top = this.deck[0];
        if (!top) { this.addLog(`${card.name}: deck is empty`); break; }
        this.deck.shift();
        if (IS_UNICORN(top.type)) { this._placeCard(pid, top, null, null); this.addLog(`${card.name}: reveals ${top.emoji} ${top.name} — into your Stable`); }
        else { player.hand.push(top); this.addLog(`${card.name}: reveals ${top.emoji} ${top.name} — added to hand`); }
        break;
      }
      // Grow Up: SACRIFICE a Baby Unicorn, search the deck for a Unicorn into your Stable, shuffle.
      case 'sacrifice_baby_search_unicorn': {
        if (player.stable.some(c=>c.type===CARD_TYPES.BABY_UNICORN)) { this._queueEffect({type:'sacrifice_baby_search_unicorn',playerId:pid}); return {pendingEffect:true}; }
        this.addLog(`${card.name}: no Baby Unicorn in your Stable`); break;
      }
      // Unicorn Black Market: choose 2 cards from another player's hand; they may then
      // pull 1 card from yours — but not one of the 2 you just took.
      case 'black_market': {
        if (!tPlayer || tPlayer.hand.length===0) { this.addLog(`${card.name}: ${tPlayer?tPlayer.name:'that player'} has no cards in hand`); break; }
        this._queueEffect({type:'black_market',playerId:pid,targetPlayerId:tPid,revealedHand:tPlayer.hand.map(c=>({...c})),source:card.name});
        return {pendingEffect:true};
      }
      // Unicorns Forever: search the deck for a Unicorn into your Stable, shuffle the
      // discard into the deck, then each other player may DRAW a card.
      case 'unicorns_forever': {
        const matches = this._searchDeckMatches({targetType:'unicorn'});
        if (matches.length) {
          const ids=new Set(matches.map(c=>c.id));
          this.deck=this.deck.filter(c=>!ids.has(c.id));
          this._queueEffect({type:'unicorns_forever',playerId:pid,options:matches,source:card.name});
          return {pendingEffect:true};
        }
        this.deck=shuffle([...this.deck,...this.discard]);this.discard=[];
        for (const p of this.playerOrder) if (p!==pid) this._queueEffect({type:'draw_n_optional',playerId:p,amount:1,optional:true,source:card.name});
        this.addLog(`${card.name}: no Unicorn in the deck`);
        return {pendingEffect:true};
      }
      // Nightmares: Buried Alive / other nightmares magic effects routed here if needed
      default:
        this.addLog(`${card.name} played`);
        if (process.env.NODE_ENV !== 'production') {
          console.warn(`[UU] _executeMagic: unhandled effect type '${e.type}' on card '${card.name}'`);
        }
    }
    return {ok:true};
  }

  resolvePendingEffect(...a) {
    const _prev = this._srcName, _pt = this._srcType, _pc = this._srcCard;
    this._srcName = (this.pendingEffect && this.pendingEffect.sourceName) || null;
    this._srcType = (this.pendingEffect && this.pendingEffect.sourceType) || null;
    let sc = (this.pendingEffect && this.pendingEffect.sourceCard) || null;
    if (!sc && this.pendingEffect?.sourceCardId) {
      const cid = this.pendingEffect.sourceCardId;
      for (const p of this.playerOrder) {
        const found = this.players[p]?.stable.find(c => c.id === cid);
        if (found) { sc = this._compactCard(found); break; }
      }
      if (!sc) {
        const foundD = this.discard.find(c => c.id === cid);
        if (foundD) sc = this._compactCard(foundD);
      }
    }
    if (!sc && (this.pendingEffect?.sourceName || this.pendingEffect?.source)) {
      const nm = this.pendingEffect.sourceName || this.pendingEffect.source;
      const pid0 = this.pendingEffect.playerId;
      const found = (pid0 && this.players[pid0]?.stable.find(c => c.name === nm)) || this.discard.find(c => c.name === nm);
      if (found) sc = this._compactCard(found);
      else sc = { id: this.pendingEffect.sourceCardId || null, name: nm, emoji: '✨', type: this.pendingEffect.sourceType || 'magic' };
    }
    this._srcCard = sc;
    const _beforeEff = {
      effect: this.pendingEffect?.type || null,
      effectOwner: this.pendingEffect?.playerId || null,
      optional: !!this.pendingEffect?.optional,
      sourceCard: this.pendingEffect?.sourceName || this.pendingEffect?.sourceCard?.name || this.pendingEffect?.source || null,
    };
    try {
      const r = this.resolvePendingEffectImpl(...a);
      if (!this._botProbing || !r?.error) {
        this.recordEvent('resolve_effect', {
          pid: a[0], effect: _beforeEff.effect, effectOwner: _beforeEff.effectOwner,
          optional: _beforeEff.optional, sourceCard: _beforeEff.sourceCard,
          selected: Array.isArray(a[1]) ? a[1] : [], skipped: !!(a[2] && a[2].skip),
          use: a[2]?.use ?? null, intercept: a[2]?.intercept ?? null, choice: a[2]?.choice ?? null,
          targetPlayerId: a[2]?.targetPlayerId || null, targetCardId: a[2]?.targetCardId || null,
          extraKeys: a[2] ? Object.keys(a[2]).filter(k => !['targetPlayerId','targetCardId','skip','use','intercept','choice'].includes(k)) : [],
          error: r?.error || null,
          nextPending: this.pendingEffect?.type || null,
        });
      }
      this._reconcileLinkedSteals();
      if (!r?.error && !this._hasMandatoryPending()) {
        const win = this.winner || this._checkWin();
        if (win) {
          if (!this.winner) { this.winner = win; this.addLog(`🎉 ${this.players[win].name} wins!`); this.recordEvent('game_over', { winnerPid: win }); }
          this.phase = PHASES.GAME_OVER;
          this._salvageAllPendingOptions();
          this.pendingEffect = null;
          this.pendingEffectQueue = [];
          return { ...(r && typeof r === 'object' ? r : { ok: true }), gameOver: true, winner: win };
        }
      }
      return r;
    } finally { this._srcName = _prev; this._srcType = _pt; this._srcCard = _pc; }
  }

  resolvePendingEffectImpl(pid, selectedCardIds, extra) {
    if (!this.pendingEffect) return { error:'No pending effect' };
    const eff = this.pendingEffect;
    const player = this.players[pid];
    const sel = selectedCardIds || [];
    const done = () => { this._effectDone(); return {ok:true}; };
    const doneB = () => { this._effectDoneBeginning(pid); return {ok:true}; };

    // ── Flare Gun offer ─────────────────────────────────────────────────────────
    if (eff.type==='flare_gun_offer' && eff.playerId===pid) {
      const target = this.players[eff.targetId];
      if (extra?.use) {
        const ci = player.hand.findIndex(c=>c.id===eff.cardId);
        if (ci===-1) return {error:'That Flare Gun is no longer in your hand'};
        const flare = player.hand[ci];
        this.addLog(`${player.name} plays 🔫 Flare Gun on ${target.name}'s turn…`);
        this.pendingEffect = null;
        // A real play: any other player holding a Neigh may block it. If it stands, the target skips Beginning + Draw.
        return this._startFreePlay(pid, flare, null, null, { after:'flare', targetId:eff.targetId, remaining:eff.remaining || [] });
      }
      const [next, ...rest] = eff.remaining || [];
      if (next) { this.pendingEffect = { type:'flare_gun_offer', playerId:next.holder, targetId:eff.targetId, cardId:next.cardId, remaining:rest }; return {ok:true}; }
      this.pendingEffect = null; this._beginningPhaseBody(eff.targetId);
      return {ok:true};
    }

    // ── Trojan Unicorn offer: "When another player plays a Unicorn card, you may
    // SACRIFICE this card, then STEAL that Unicorn card." Queued by _offerTrojan;
    // the played card may have been removed since, in which case the steal fizzles.
    if (eff.type==='trojan_offer' && eff.playerId===pid) {
      if (extra?.use) {
        const trojan = player.stable.find(c=>c.id===eff.cardId);
        if (!trojan) return { error:'Trojan Unicorn is no longer in your Stable' };
        const victim = this.players[eff.victimPid];
        const uc = victim && victim.stable.find(c=>c.id===eff.victimCardId);
        if (!uc) { this.addLog(`${player.name}'s Trojan Unicorn fizzles — that Unicorn is no longer in play`); return eff.fromBeginning ? doneB() : done(); }
        this.addLog(`${player.name} plays the Trojan! Sacrificing 🐴 Trojan Unicorn to STEAL ${uc.name} from ${victim.name}`);
        // The sacrifice itself names THIS card, so the Bribe replacement (which
        // could otherwise pay with some other Upgrade) must not apply to it.
        const bribeIds = player.stable.filter(c=>c.effect?.shieldType==='bribe').map(c=>c.id);
        this._sacrificeCard(pid, eff.cardId, { declined:bribeIds });
        this._stealCard(pid, eff.victimPid, eff.victimCardId);
        return eff.fromBeginning ? doneB() : done();
      }
      const [next, ...rest] = eff.remaining || [];
      if (next) { this.pendingEffect = { ...eff, playerId:next.holder, cardId:next.cardId, remaining:rest }; return {ok:true}; }
      return eff.fromBeginning ? doneB() : done();
    }

    // ── Sticky Situation (NSFW base): "at the beginning of your turn, skip either
    // your Draw phase or your Action Phase" — mandatory, which one is your choice.
    if (eff.type==='sticky_situation' && eff.playerId===pid) {
      if (extra?.choice!=='draw' && extra?.choice!=='action') return { error:'Choose which phase to skip: draw or action' };
      if (extra.choice==='draw') { this.skippedDrawPlayers.add(pid); this.addLog(`${player.name}: 🍯 Sticky Situation — skipping the Draw phase`); }
      else { this.skippedActionPlayers.add(pid); this.addLog(`${player.name}: 🍯 Sticky Situation — skipping the Action phase`); }
      return doneB();
    }

    // ── Beginning choices ──────────────────────────────────────────────────────
    if (eff.type==='beginning_optional_choices' && eff.playerId===pid) {
      let endTurn = false;
      for (const ch of (eff.choices||[])) {
        if (sel.includes(ch.cardId)) {
          const sc = player.stable.find(c=>c.id===ch.cardId);
          if (sc) {
            const qLenBefore = this.pendingEffectQueue.length;
            const seqBefore = this._effectSeq;
            if (this._queueBeginningEffect(sc, pid) === 'END_TURN') endTurn = true;
            else if (this.pendingEffectQueue.length === qLenBefore && this._effectSeq === seqBefore) {
              this._emitEffectEvent({ kind:'activate', actorId:pid, sourceCard:this._compactCard(sc), sourcePlayerId:pid });
            }
          }
        }
      }
      if (endTurn) {
        // A chosen effect (e.g. Rainbow Sprinkles) explicitly ends the turn —
        // this skips straight to the next player rather than doneB()'s normal
        // "return to Draw phase", and discards any other still-queued optional
        // effects for this turn, matching "immediately end your turn".
        this._endTurnNow();
        return {ok:true};
      }
      return doneB();
    }

    // ── Intercept offer (Fishing Rod / Unicorn Net) ─────────────────────────────
    // extra.intercept truthy → holder plays their counter-instant, redirecting the
    // steal/destroy/sacrifice. Otherwise (declined / no counter-instant played) the
    // original action proceeds exactly as if no intercept window had existed.
    if (eff.type==='intercept_offer' && eff.playerId===pid) {
      const { kind, action } = eff;
      const wasIntercepted = !!extra?.intercept;
      const finishIntercept = () => {
        if (action.grantNurseryTo && this.nursery.length>0) this._placeCard(action.grantNurseryTo, this.nursery.pop(), null, null);
        if (action.continuation) this._runContinuation(action.continuation, wasIntercepted);
        if (action.advance==='doneB') { this._effectDoneBeginning(action.byPid); return {ok:true}; }
        if (action.advance==='endTurn') { this._endTurnNow(); return {ok:true}; }
        return done();
      };
      if (extra?.intercept) {
        const ci = player.hand.findIndex(c=>c.id===eff.interceptCardId);
        if (ci===-1) return { error:'Intercept card not in hand' };
        const fromP = this.players[action.tPid];
        const idx = fromP?.stable.findIndex(c=>c.id===action.tCid) ?? -1;
        if (idx !== -1 && kind==='steal') {
          const blk = this._stealBlockReason(pid, action.tPid, fromP.stable[idx]);
          if (blk) return { error: blk };
        }
        const interceptCard = player.hand.splice(ci,1)[0];
        this.discard.push(interceptCard);
        if (idx !== -1) {
          if (kind==='steal') {
            const targetCard = fromP.stable[idx];
            this._stealCard(pid, action.tPid, action.tCid, {
              sourceCard: interceptCard,
              logMessage: `${player.name} plays ${interceptCard.emoji} ${interceptCard.name} — intercepts and steals ${targetCard.emoji} ${targetCard.name} instead!`
            });
          } else {
            const grabbed = fromP.stable.splice(idx,1)[0];
            this._onUnicornLeft(action.tPid, grabbed);  // the original owner lost it, whichever way it went
            this._fireLeavesStableTrigger(action.tPid, grabbed);
            player.hand.push(grabbed);
            this.addLog(`${player.name} plays ${interceptCard.emoji} ${interceptCard.name} — adds ${grabbed.emoji} ${grabbed.name} to hand instead!`);
            this._emitEffectEvent({ kind:'return', actorId:pid, sourceCard:this._compactCard(interceptCard), sourcePlayerId:pid, targetPlayerId:action.tPid, targetCardId:grabbed.id, targetCard:this._compactCard(grabbed) });
            this._reconcileLinkedSteals();
          }
        } else {
          this.addLog(`${interceptCard.name}: nothing to intercept — card already gone`);
        }
        // The intercepted cost/effect never completed, so cost-triggered follow-ups
        // (thenDraw, thenDiscardPick) are skipped — only the redirect itself happens.
        return finishIntercept();
      } else {
        // Declined — the original steal/destroy/sacrifice proceeds unchanged.
        this._srcCard = action.sourceCard || null;
        if (action.resumeType==='steal') this._stealCard(action.byPid, action.tPid, action.tCid);
        else if (action.resumeType==='sacrifice') this._sacrificeCard(action.tPid, action.tCid);
        else { this._kittenProtects = action.kittenProtects; this._destroyCard(action.tPid, action.tCid, action.byPid, action.byMagic, action.toRemovedFromGame); }
        if (action.thenDraw) this._drawCards(action.byPid, action.thenDraw);
        if (action.thenDiscardPick) this._discardPick(action.byPid, action.thenDiscardPick, false, true);
        if (action.thenRequeue) this._queueEffect(action.thenRequeue);
        return finishIntercept();
      }
    }

    // ── Rhinocorn: beginning destroy then end turn ─────────────────────────────
    if (eff.type==='beginning_destroy_end_turn' && eff.playerId===pid) {
      if (extra?.skip) { return doneB(); }
      if (extra?.targetPlayerId && extra?.targetCardId) {
        const tCard = this.players[extra.targetPlayerId]?.stable.find(c=>c.id===extra.targetCardId);
        if (!tCard || (eff.targetType && !(eff.targetType==='unicorn' ? this._isTargetableUnicorn(extra.targetPlayerId,tCard) : tCard.type===eff.targetType))) {
          return {error:'Select a Unicorn'};
        }
        this.pendingEffect = null; // about to become intercept_offer, or resolve immediately below
        { const _de = this._destroyTargetError(pid, extra.targetPlayerId); if (_de) return {error:_de}; }
        const intercepted = this._maybeIntercept('destroy', pid, extra.targetPlayerId, extra.targetCardId, false, {advance:'endTurn'});
        if (!intercepted) {
          this._destroyCard(extra.targetPlayerId, extra.targetCardId, pid);
          this._endTurnNow();   // reactions to the destroy (or a shield offer) still resolve first
        }
        return {ok:true};
      }
      return doneB();
    }

    // ── Search deck pick ───────────────────────────────────────────────────────
    if (eff.type==='search_deck_pick' && eff.playerId===pid && eff.count>1) {   // "Search the deck for N cards"
      const need = Math.min(eff.count, eff.options.length), ids = [...new Set(sel)];
      if (ids.length !== need) return {error:`Choose exactly ${need} card${need===1?'':'s'}`};
      const chosen = ids.map(id=>eff.options.find(c=>c.id===id));
      if (chosen.some(c=>!c)) return {error:'Invalid selection'};
      if (eff.intoStable) {
        const dest = eff.placeInPlayer || pid;
        for (const c of chosen) { const blk = this._stableEntryBlocker(c, dest); if (blk) return { error: blk }; }
      }
      this.deck.push(...eff.options.filter(c=>!ids.includes(c.id))); this.deck = shuffle(this.deck);
      for (const c of chosen) { if (eff.intoStable) this._placeCard(eff.placeInPlayer||pid, c, null, null); else player.hand.push(c); }
      this.addLog(`${player.name} searches the deck and takes ${chosen.map(c=>c.name).join(', ')}`);
      return eff.fromBeginning ? doneB() : done();
    }

    if (eff.type==='search_deck_pick' && eff.playerId===pid) {
      if (sel.length>0 && eff.options) {
        const chosen = eff.options.find(c=>c.id===sel[0]);
        if (chosen) {
          if (eff.intoStable) {
            const dest = eff.placeInPlayer || pid;
            const blk = this._stableEntryBlocker(chosen, dest);
            if (blk) return { error: blk };
          }
          const rest = eff.options.filter(c=>c.id!==chosen.id);
          if (eff.intoStable) { const dest = eff.placeInPlayer || pid; this._placeCard(dest, chosen, null, null); this.addLog(`${player.name} → ${chosen.emoji} ${chosen.name} into ${dest===pid?'their':this.players[dest].name+"'s"} stable`); }
          else { player.hand.push(chosen); this.addLog(`${player.name} → ${chosen.name} to hand`); }
          this.deck.push(...rest); this.deck = shuffle(this.deck);
          // Golden Retrievercorn: "If you do, each other player may DRAW a card."
          if (eff.thenOthersDraw) for (const p of this.playerOrder) if (p!==pid) this._queueEffect({ type:'draw_n_optional', playerId:p, amount:1, optional:true, fromBeginning:eff.fromBeginning||undefined, source:eff.source||'Golden Retrievercorn' });
          if (eff.thenPlay) {
            // Play the magic card immediately
            // "immediately play it": a real play, so it can be Neigh'd. The search effect is finished; what happens next depends on
            // the play (see _startFreePlay / _afterFree).
            if (player.hand.some(c=>c.id===chosen.id)) {
              this.pendingEffect = null;
              return this._startFreePlay(pid, chosen, extra?.targetPlayerId, extra?.targetCardId, { after: eff.fromBeginning ? 'doneB' : 'done' });
            }
          }
        } else { this.deck.push(...(eff.options||[])); this.deck=shuffle(this.deck); }
      } else { this.deck.push(...(eff.options||[])); this.deck=shuffle(this.deck); }
      return eff.fromBeginning ? doneB() : done();
    }

    // ── Search nightmare downgrade into specific stable ────────────────────────
    if (eff.type==='search_nightmare_downgrade_into_stable' && eff.playerId===pid) {
      const matches = this.deck.filter(c=>c.type===CARD_TYPES.DOWNGRADE&&c.expansion==='nightmares');
      if (matches.length>0) {
        const ids=new Set(matches.map(c=>c.id)); this.deck=this.deck.filter(c=>!ids.has(c.id)); this.deck=shuffle(this.deck);
        const targetPid = extra?.targetPlayerId || pid;
        if (sel.length>0) {
          const chosen=matches.find(c=>c.id===sel[0]);
          if (chosen) { this._placeCard(targetPid, chosen, null, null); this.addLog(`${player.name}: The Cornjuring → ${chosen.emoji} ${chosen.name}`); }
          const rest=matches.filter(c=>c.id!==sel[0]); this.deck.push(...rest); this.deck=shuffle(this.deck);
        } else { this.deck.push(...matches); this.deck=shuffle(this.deck); }
      }
      return done();
    }

    // ── From discard pick ──────────────────────────────────────────────────────
    if (eff.type==='from_discard_pick' && eff.playerId===pid && eff.count>1) {   // "Add N cards from the discard pile to your hand"
      const need = Math.min(eff.count, eff.options.length), ids = [...new Set(sel)];
      if (ids.length !== need) return {error:`Choose exactly ${need} card${need===1?'':'s'}`};
      const chosen = ids.map(id=>eff.options.find(c=>c.id===id && this._matchesTargetType(c,eff.targetType)));
      if (chosen.some(c=>!c)) return {error:'Invalid selection'};
      if (eff.intoStable) {
        for (const c of chosen) { const blk = this._stableEntryBlocker(c, pid); if (blk) return { error: blk }; }
      }
      for (const c of chosen) { if (eff.intoStable) this._placeCard(pid,c,null,null); else player.hand.push(c); this.addLog(`${player.name} takes ${c.name} from the discard pile`); }
      this.discard.push(...eff.options.filter(c=>!ids.includes(c.id)));
      return eff.fromBeginning ? doneB() : done();
    }

    if (eff.type==='from_discard_pick' && eff.playerId===pid) {
      if (extra?.skip && eff.optional) { this.addLog(`${player.name} declines ${eff.source||'the discard pick'}`); this.discard.push(...(eff.options||[])); return eff.fromBeginning ? doneB() : done(); }
      if (sel.length>0 && eff.options) {
        let chosen = eff.options.find(c=>c.id===sel[0]);
        if (chosen && eff.targetType) {
          const typeOk = this._matchesTargetType(chosen, eff.targetType);
          if (!typeOk) chosen = null; // reject a mismatched selection rather than placing/handing it out
        }
        if (chosen) {
          if (eff.intoStable) {
            const blk = this._stableEntryBlocker(chosen, pid);
            if (blk) return { error: blk };
          }
          const rest = eff.options.filter(c=>c.id!==chosen.id);
          if (eff.intoStable) { this._placeCard(pid, chosen, null, null); this.addLog(`${player.name} revives ${chosen.emoji} ${chosen.name} into stable`); }
          else { player.hand.push(chosen); this.addLog(`${player.name} takes ${chosen.name} from discard`); }
          this.discard.push(...rest);
          if (eff.thenDraw) this._drawCards(pid, eff.thenDraw);
          if (eff.thenSkipDraw) this.skippedDrawPlayers.add(pid); // Manticore: "If you do, skip your Draw phase"
        } else { this.discard.push(...(eff.options||[])); }
      } else { this.discard.push(...(eff.options||[])); }
      if (eff.endTurnAfter) {
        // Any other effect still queued behind this one would otherwise have its
        // extracted cards (e.g. a search result sitting in .options, pending a
        // player's choice) silently vanish when the queue is wiped below — salvage
        // them back to discard first so nothing is lost from the game.
        this._endTurnNow(); return {ok:true};
      }
      return eff.fromBeginning ? doneB() : done();
    }

    // ── Discard N ──────────────────────────────────────────────────────────────
    if (eff.type==='discard' && eff.playerId===pid) {
      if (sel.length < eff.amount && player.hand.length >= eff.amount) return {error:`Select ${eff.amount} card(s) to discard`};
      for (const cid of sel.slice(0,eff.amount)) { const i=player.hand.findIndex(c=>c.id===cid); if(i!==-1)this.discard.push(player.hand.splice(i,1)[0]); }
      this.addLog(`${player.name} discards ${Math.min(sel.length,eff.amount)}`);
      // Kittencorn Burglar: "then add 2 cards from the discard pile to your hand"
      if (eff.thenFromDiscardCount) this._discardPick(pid, {}, true, false, 0, false, eff.thenFromDiscardCount);
      return done();
    }

    // discard_choice — like 'discard' but used for all-players effects (e.g. Llamacorn):
    // each affected player picks their own card; one is queued per player in turn order.
    // ── shield_offer: "if X would be destroyed/sacrificed, you MAY <cost> instead" ──
    // Queued by _offerShield (see SHIELD_RULES). The protected card has NOT moved yet.
    if (eff.type==='shield_offer' && eff.playerId===pid) {
      const finish = () => eff.fromBeginning ? doneB() : done();
      if (extra?.use) {
        if (eff.cost.kind === 'discard') {
          if (player.hand.length < eff.cost.n) return { error:`You need ${eff.cost.n} card(s) in your hand to use ${eff.shieldName}` };
          this._queueEffect({ type:'discard_choice', playerId:pid, amount:eff.cost.n, source:eff.shieldName, reactive:true, fromBeginning:eff.fromBeginning });
        } else if (eff.cost.kind === 'vest_draw' || eff.cost.kind === 'intervention_destroy') {
          // Hand-held reaction instants: playing them moves the card itself to the discard pile.
          const hi = player.hand.findIndex(c=>c.id===eff.shieldCardId);
          if (hi===-1) return { error:`${eff.shieldName} is no longer in your hand` };
          this.discard.push(player.hand.splice(hi,1)[0]);
          if (eff.cost.kind === 'vest_draw') this._drawCards(pid,1);
          else if (eff.byPid && this.players[eff.byPid]?.stable.length) this._queueEffect({ type:'choose_destroy', playerId:pid, onlyPlayerId:eff.byPid, source:'Intervention' });
        } else if (eff.cost.kind === 'bribe_pay') {
          // Unicorn Bribe: "SACRIFICE an Upgrade or Downgrade card instead" — which one is the owner's pick.
          this._queueEffect({ type:'bribe_pay_pick', playerId:pid, shieldName:eff.shieldName, protectedName:eff.protectedName,
            reactive:true, fromBeginning:eff.fromBeginning, sourceCardId:eff.shieldCardId });
        } else if (player.stable.some(c => c.id === eff.shieldCardId)) {
          this._sacrificeCard(pid, eff.shieldCardId, { declined:eff.declined });
        }
        this.addLog(`${player.name}: ${eff.shieldName} — ${eff.protectedName} is saved`);
        return finish();
      }
      // Declined: the original sacrifice/destroy goes ahead (a DIFFERENT shield may still be offered).
      this._kittenProtects = eff.kittenProtects;
      this._srcCard = eff.origSourceCard || null;
      if (eff.how === 'sacrifice') this._sacrificeCard(pid, eff.protectedCardId, { declined:eff.declined });
      else this._destroyCard(pid, eff.protectedCardId, eff.byPid, eff.byMagic, eff.toRemovedFromGame, { declined:eff.declined });
      return finish();
    }

    // ── bribe_pay_pick: Unicorn Bribe follow-up — which Upgrade/Downgrade pays ──
    if (eff.type==='bribe_pay_pick' && eff.playerId===pid) {
      const pay = player.stable.find(c=>c.id===sel[0]);
      if (!pay || (pay.type!==CARD_TYPES.UPGRADE && pay.type!==CARD_TYPES.DOWNGRADE))
        return { error:'Click an Upgrade or Downgrade card in your Stable to sacrifice instead' };
      this.addLog(`${player.name} pays 💸 ${eff.shieldName}: ${pay.emoji} ${pay.name} is sacrificed instead`);
      this._sacrificeCard(pid, pay.id);
      return eff.fromBeginning ? doneB() : done();
    }

    // ── wall_of_horns_offer: "you MAY pull a card at random from that player's hand" ──
    if (eff.type==='wall_of_horns_offer' && eff.playerId===pid) {
      const finish = () => eff.fromBeginning ? doneB() : done();
      if (extra?.use && !extra?.skip) {
        const attacker = this.players[eff.attackerId];
        if (attacker && attacker.hand.length > 0) {
          const ri = Math.floor(Math.random() * attacker.hand.length);
          player.hand.push(attacker.hand.splice(ri, 1)[0]);
          this.addLog(`${player.name}: ${eff.source||'Wall of Horns'} — pulls a card from ${attacker.name}`);
        }
      } else {
        this.addLog(`${player.name} declines to pull a card (${eff.source||'Wall of Horns'})`);
      }
      return finish();
    }

    if (eff.type==='discard_choice' && eff.playerId===pid) {
      const needed = Math.min(eff.amount||1, player.hand.length);
      if (sel.length < needed) return {error:`Select ${needed} card(s) to discard`};
      const justDiscarded = [];
      for (const cid of sel.slice(0,needed)) { const i=player.hand.findIndex(c=>c.id===cid); if(i!==-1){ const c=player.hand.splice(i,1)[0]; this.discard.push(c); justDiscarded.push(c); } }
      this.addLog(`${player.name} discards ${needed}${eff.source?` (${eff.source})`:''}`);
      if (eff.thenShuffleDiscard) {
        this.deck = shuffle([...this.deck, ...this.discard]); this.discard = [];
        this.addLog(`Discard pile shuffled into the deck`);
      }
      // Frenchiecorn-style chain: each victim's own discarded card(s) get
      // threaded forward through remainingTargets/gathered until everyone's
      // gone, then the actor gets to pick one of the (actually-discarded, not
      // random) cards via take_one_from_list.
      if (eff.gatherForActor) {
        const gathered = [...(eff.gathered||[]), ...justDiscarded];
        if (eff.remainingTargets && eff.remainingTargets.length > 0) {
          const [nextTarget, ...rest] = eff.remainingTargets;
          this._queueEffect({ type:'discard_choice', playerId:nextTarget, amount:1, source:eff.source, gatherForActor:eff.gatherForActor, gathered, remainingTargets:rest });
        } else if (gathered.length > 0) {
          this._queueEffect({ type:'take_one_from_list', playerId:eff.gatherForActor, options:gathered });
        }
      }
      // Hands control back to a different player's own multi-step flow (e.g.
      // Fuck. Marry. Kill: the acting player forces someone else to discard —
      // their own choice of card — then the ACTOR resumes picking who to give
      // a card to and which Unicorn to destroy).
      if (eff.resumeEffect) this._queueEffect(eff.resumeEffect);
      return eff.fromBeginning ? doneB() : done();
    }

    if (eff.type==='end_discard' && eff.playerId===pid) {
      const need = Math.min(eff.amount, player.hand.length);
      if (sel.length < need) return {error:`Select ${need} card(s) to discard`};
      for (const cid of sel.slice(0,eff.amount)) { const i=player.hand.findIndex(c=>c.id===cid); if(i!==-1)this.discard.push(player.hand.splice(i,1)[0]); }
      this.addLog(`${player.name} discards to hand limit`);
      this.pendingEffect=null; this._endPhase(); return {ok:true};
    }

    if (eff.type==='discard_extra_turn_pending' && eff.playerId===pid) {
      if (sel.length < eff.amount && player.hand.length >= eff.amount) return {error:`Select ${eff.amount} to discard`};
      for (const cid of sel.slice(0,eff.amount)) { const i=player.hand.findIndex(c=>c.id===cid); if(i!==-1)this.discard.push(player.hand.splice(i,1)[0]); }
      this.extraTurns[pid]=(this.extraTurns[pid]||0)+1; this.addLog(`${player.name} discards, takes extra turn`);
      return done();
    }

    if (eff.type==='target_discard' && eff.playerId===pid) {
      if (!sel.length) return {error:'Select a card to discard'};
      const i=player.hand.findIndex(c=>c.id===sel[0]); if(i===-1) return {error:'Select a card from your hand'};
      const moved=player.hand.splice(i,1)[0];
      if (eff.giveTo && this.players[eff.giveTo]) { this.players[eff.giveTo].hand.push(moved); this.addLog(`${player.name} gives a card to ${this.players[eff.giveTo].name}`); }
      else { this.discard.push(moved); this.addLog(`${player.name} discards`); }
      return done();
    }

    // ── Choose destroy/steal/return ────────────────────────────────────────────
    if (eff.type==='choose_destroy' && eff.playerId===pid) {
      const finish = () => eff.fromBeginning ? doneB() : done();
      // Optional steal/destroy effects (e.g. Alluring Narwhal, Dragon Unicorn) must be
      // skippable — including when no legal target exists at all — or the game stalls
      // forever with no way to resolve this effect. (Latent bug: previously there was
      // no skip path here at all, even though this pendingEffect can be queued with
      // eff.optional:true.)
      if (extra?.skip && !eff.optional && this._pickTargetExists(eff,pid)) return {error:'You must destroy a card'};
      if (extra?.skip || (!extra?.targetPlayerId && !extra?.targetCardId && eff.optional)) return finish();
      if (!extra?.targetPlayerId||!extra?.targetCardId) return {error:'Click a card in a stable to destroy it'};
      // "DESTROY a Unicorn in EACH other player's Stable" (Fire and Brimstone,
      // Zombie Apocalypse, etc.) queues one of these per opponent — restrict
      // this particular instance to that one opponent's stable so the actor
      // can't just dump every destroy on a single player.
      if (eff.onlyPlayerId && extra.targetPlayerId !== eff.onlyPlayerId) return {error:`Must destroy a Unicorn in ${this.players[eff.onlyPlayerId]?.name}'s stable`};
      // Enforce targetType restriction (e.g. Stabby the Unicorn: unicorn only)
      if (eff.targetType) {
        const fromStable = this.players[extra.targetPlayerId]?.stable;
        const targetCard = fromStable?.find(c=>c.id===extra.targetCardId);
        if (!targetCard) return {error:'Card not found in that stable'};
        const typeOk = eff.targetType==='unicorn'   ? this._isTargetableUnicorn(extra.targetPlayerId,targetCard) :
                       eff.targetType==='upgrade'    ? targetCard.type===CARD_TYPES.UPGRADE :
                       eff.targetType==='downgrade'  ? targetCard.type===CARD_TYPES.DOWNGRADE : true;
        if (!typeOk) return {error:`You can only destroy a ${eff.targetType} card`};
      }
      const remaining=(eff.count||1)-1;
      // If an interceptor is offered the destroy and DECLINES, the destroy still happens later
      // (intercept_offer resolver) — so the Nursery offer has to ride along as thenRequeue, or a
      // table with a Net in play would silently lose it.
      const nurseryOffer = eff.thenOfferNurseryTo ? { type:'take_from_nursery', playerId:eff.thenOfferNurseryTo, optional:true, source:eff.source } : null;
      // Alchemist Unicorn: "If you do, search the deck for a Unicorn card and bring it into
      // THAT player's Stable" — extract matches now (they leave the deck), ride along on
      // intercept like nurseryOffer so nothing is lost.
      let searchOffer = null;
      if (eff.thenSearchUnicornFor) {
        const m = this.deck.filter(c => IS_UNICORN(c.type));
        if (m.length) {
          const ids = new Set(m.map(c=>c.id)); this.deck = this.deck.filter(c=>!ids.has(c.id));
          searchOffer = { type:'search_deck_pick', playerId:pid, options:m, addToHand:false, intoStable:true, placeInPlayer:extra.targetPlayerId, source:eff.source||'Alchemist Unicorn' };
        }
      }
      { const _de = this._destroyTargetError(pid, extra.targetPlayerId); if (_de) return {error:_de}; }
      const requeueFollow = nurseryOffer || searchOffer;
      const intercepted = this._maybeIntercept('destroy', pid, extra.targetPlayerId, extra.targetCardId, false, requeueFollow ? { thenRequeue: requeueFollow } : {});
      if (!intercepted) {
        this._destroyCard(extra.targetPlayerId,extra.targetCardId,pid);
        // Sniper Unicorn (Chaos base): "If you do, skip your Action Phase" — only when the
        // destroy actually resolved.
        if (eff.skipActionOnUse) this.skippedActionPlayers.add(eff.playerId);
        // Spray Bottle of Youth: "Each other player may bring a Baby Unicorn
        // from the Nursery" — only for the player whose Unicorn was actually
        // just destroyed, and only if the destroy wasn't intercepted/blocked.
        // Their own optional choice (take_from_nursery already supports skip),
        // not an automatic grant.
        if (nurseryOffer) this._queueEffect(nurseryOffer);
        if (searchOffer) this._queueEffect(searchOffer);
        // Rainbow Bazooka: "Both you and that player may DRAW a card."
        if (eff.thenBothMayDraw) {
          this._queueEffect({ type:'draw_n_optional', playerId:pid, amount:1, optional:true, fromBeginning:eff.fromBeginning||undefined, source:eff.source||'Rainbow Bazooka' });
          this._queueEffect({ type:'draw_n_optional', playerId:extra.targetPlayerId, amount:1, optional:true, source:eff.source||'Rainbow Bazooka' });
        }
        // Horrifying Impaling: "Each player (including you) must DISCARD a card."
        if (eff.thenAllDiscard) for (const p of this.playerOrder) this._queueEffect({ type:'discard_choice', playerId:p, amount:1, source:eff.source||'Horrifying Impaling' });
      }
      if (remaining>0) this._queueEffect({...eff,count:remaining});
      return finish();
    }

    if (eff.type==='may_destroy_optional' && eff.playerId===pid) {
      if (extra?.targetPlayerId&&extra?.targetCardId) {
        { const _de = this._destroyTargetError(pid, extra.targetPlayerId); if (_de) return {error:_de}; }
        if (!this._maybeIntercept('destroy', pid, extra.targetPlayerId, extra.targetCardId, false)) {
          this._destroyCard(extra.targetPlayerId,extra.targetCardId,pid);
        }
      }
      return done();
    }

    if (eff.type==='choose_steal' && eff.playerId===pid) {
      const finish = () => eff.fromBeginning ? doneB() : done();
      if (extra?.skip && !eff.optional && this._pickTargetExists(eff,pid)) return {error:'You must steal a card'};
      if (extra?.skip || (!extra?.targetPlayerId && !extra?.targetCardId && eff.optional)) return finish();
      if (!extra?.targetPlayerId||!extra?.targetCardId) return {error:'Click a card in a stable to steal it'};
      // Enforce targetType restriction (e.g. Alluring Narwhal: upgrade only)
      if (eff.targetType) {
        const fromStable = this.players[extra.targetPlayerId]?.stable;
        const targetCard = fromStable?.find(c=>c.id===extra.targetCardId);
        if (!targetCard) return {error:'Card not found in that stable'};
        const typeOk = eff.targetType==='upgrade'  ? targetCard.type===CARD_TYPES.UPGRADE :
                       eff.targetType==='upgrade_or_downgrade' ? (targetCard.type===CARD_TYPES.UPGRADE || targetCard.type===CARD_TYPES.DOWNGRADE) :
                       eff.targetType==='unicorn'   ? this._isTargetableUnicorn(extra.targetPlayerId,targetCard) :
                       eff.targetType==='downgrade' ? targetCard.type===CARD_TYPES.DOWNGRADE : true;
        if (!typeOk) return {error:`You can only steal a ${eff.targetType} card`};
      }
      if (!this._maybeIntercept('steal', pid, extra.targetPlayerId, extra.targetCardId, false)) {
        this._stealCard(pid,extra.targetPlayerId,extra.targetCardId);
      }
      return finish();
    }

    if (eff.type==='choose_return' && eff.playerId===pid) {
      if (extra?.skip) { if (!eff.optional && this._pickTargetExists(eff,pid)) return {error:'You must return a card'}; return done(); }
      if (!extra?.targetPlayerId||!extra?.targetCardId) return {error:'Click a card in a stable to return it'};
      if (eff.targetOwner==='opponent' && extra.targetPlayerId===pid) return {error:"Choose a card in another player's Stable"};
      if (!this.players[extra.targetPlayerId]?.stable.some(c=>c.id===extra.targetCardId)) return {error:'Card not found in that Stable'};
      this._returnToHand(extra.targetPlayerId,extra.targetCardId,pid); return done();
    }

    // ── Sacrifice variants (all routed through _sacrificeCard) ─────────────────
    if (eff.type==='sacrifice_unicorn' && eff.playerId===pid) {
      const nextInQueue = eff._queue?.length>0
        ? { type:'requeue', effect:{type:'sacrifice_unicorn',playerId:eff._queue[0],_queue:eff._queue.slice(1)} }
        : null;
      if (!player.stable.some(c=>this._isTargetableUnicorn(pid,c))) {
        // No valid (unprotected) Unicorn to sacrifice — nothing happens, per "Cards that
        // affect Unicorn cards do not affect your Pandas/Reindeer".
        this.addLog(`${player.name}: no valid Unicorn to sacrifice — skipped`);
        if (nextInQueue) this._queueEffect(nextInQueue.effect);
        return done();
      }
      if (!sel.length) return {error:'Select a unicorn to sacrifice'};
      if (!player.stable.find(c=>c.id===sel[0]&&this._isTargetableUnicorn(pid,c))) return {error:'Select a Unicorn'};
      const cid = sel[0];
      const intercepted = this._maybeIntercept('destroy', pid, pid, cid, false, {resumeType:'sacrifice', continuation:nextInQueue});
      if (!intercepted) {
        const r=this._sacrificeCard(pid,cid);
        if(r?.error) return r;
        if (eff.thenDraw) this._drawCards(pid, eff.thenDraw);
        if (nextInQueue) this._queueEffect(nextInQueue.effect);
      }
      return done();
    }

    if (eff.type==='sacrifice_any' && eff.playerId===pid) {
      const finish = () => eff.fromBeginning ? doneB() : done();
      const afterAll = () => {
        // Rainbow Shitstorm: after every player's chosen sacrifice has resolved,
        // shuffle the discard pile into the deck and deal everyone a fresh hand
        // of 5 — flagged only on the LAST queued sacrifice_any so it fires once.
        if (eff.thenShuffleDealFive) {
          // Any card that bounced back into a hand during the sacrifice step (Annoying Flying Unicorn & co. return to hand
          // "instead of being sacrificed") is part of "DISCARD their hand": it goes to the discard pile before the shuffle.
          for (const p of this.playerOrder) { this.discard.push(...this.players[p].hand); this.players[p].hand = []; }
          this.deck = shuffle([...this.deck, ...this.discard]); this.discard = [];
          for (const p of this.playerOrder) this._drawCards(p, 5);
          this.addLog(`Rainbow Shitstorm: discard shuffled into deck, everyone deals a fresh hand of 5`);
        }
        // Caffeine Overload: "SACRIFICE a card, then DRAW N cards."
        if (eff.thenDraw) this._drawCards(pid, eff.thenDraw);
      };
      // Caffeine Overload: "you MAY sacrifice a card" — a real decline option,
      // not just an empty-stable auto-skip.
      if (extra?.skip && eff.optional) { this.addLog(`${player.name} declines to sacrifice`); return finish(); }
      if (!player.stable.length) { this.addLog(`${player.name}: nothing to sacrifice — skipped`); afterAll(); return finish(); }
      if (!sel.length) return {error:'Select a card to sacrifice'};
      if (!player.stable.find(c=>c.id===sel[0])) return {error:'Not in your stable'};
      const cid = sel[0];
      const intercepted = this._maybeIntercept('destroy', pid, pid, cid, false, {resumeType:'sacrifice', advance: eff.fromBeginning?'doneB':'done'});
      if (!intercepted) {
        const r=this._sacrificeCard(pid,cid);
        if(r?.error) return r;
        afterAll();
      }
      return finish();
    }

    if (eff.type==='sacrifice_unicorn_tiny_stable' && eff.playerId===pid) {
      if (!sel.length) return {error:'Select a unicorn to sacrifice (Tiny Stable)'};
      if (player.stable.find(c=>c.id===sel[0]&&this._isTargetableUnicorn(pid,c))) {
        if (!this._maybeIntercept('destroy', pid, pid, sel[0], false, {resumeType:'sacrifice'})) this._sacrificeCard(pid,sel[0]);
      }
      // Re-check Tiny Stable limit (e.g. if a 2-Unicorn card pushed count to 7 and sacrificing a 1-Unicorn leaves 6 > 5)
      if (this._hasPassive(pid,'tiny_stable_limit')) {
        const limit = this._getPassives(pid).find(p=>p.type==='tiny_stable_limit')?.limit||5;
        if (this._unicornCount(pid) > limit && player.stable.some(c=>this._isTargetableUnicorn(pid,c))) {
          this._queueEffect({ type:'sacrifice_unicorn_tiny_stable', playerId:pid, reactive:true });
        }
      }
      return done();
    }

    if (eff.type==='sacrifice_unicorn_then_draw' && eff.playerId===pid) {
      const hasUnicorn = player.stable.some(c=>this._isTargetableUnicorn(pid,c));
      if (extra?.skip || (!sel.length && (eff.optional || !hasUnicorn))) return doneB();
      if (!sel.length) return {error:'Select a unicorn to sacrifice'};
      const si=player.stable.findIndex(c=>c.id===sel[0]&&this._isTargetableUnicorn(pid,c)); if(si===-1)return {error:'Select a Unicorn'};
      const cid=sel[0];
      if (!this._maybeIntercept('destroy', pid, pid, cid, false, {resumeType:'sacrifice', advance:'doneB', thenDraw:eff.draw||1})) {
        this._sacrificeCard(pid,cid); this._drawCards(pid,eff.draw||1);
        this.addLog(`${player.name} sacrifices unicorn, draws ${eff.draw||1}`);
      }
      return doneB();
    }

    if (eff.type==='sacrifice_basic_draw_three' && eff.playerId===pid) {
      const hasBasic = player.stable.some(c=>c.type===CARD_TYPES.BASIC_UNICORN);
      // No feasibility check existed at all before this fix — if the player had zero
      // Basic Unicorns in their stable when this card resolved, the game had no way
      // to ever close this pendingEffect (mandatory selection with an impossible pool).
      if (extra?.skip || !hasBasic) { this.addLog(`${player.name}: no Basic Unicorn to sacrifice — skipped`); return done(); }
      if (!sel.length) return {error:'Select a Basic Unicorn to sacrifice'};
      const si=player.stable.findIndex(c=>c.id===sel[0]&&c.type===CARD_TYPES.BASIC_UNICORN); if(si===-1)return {error:'Select a Basic Unicorn'};
      const cid=sel[0];
      if (!this._maybeIntercept('destroy', pid, pid, cid, false, {resumeType:'sacrifice', thenDraw:3})) {
        this._sacrificeCard(pid,cid); this._drawCards(pid,3); this.addLog(`${player.name} sacrifices basic, draws 3`);
      }
      return done();
    }

    if (eff.type==='sacrifice_unicorn_destroy_unicorn' && eff.playerId===pid) {
      // Unicorn of Death (the only card using this type) is a beginning-phase
      // trigger — every exit must return to the Draw phase (doneB), not end
      // the action phase (done) — the Gift Inspector bug class — and "you MAY
      // sacrifice" needs an actual decline option, which was missing entirely.
      const finish = () => eff.fromBeginning ? doneB() : done();
      if (extra?.skip && eff.optional && !eff.sacrificeDone) { this.addLog(`${player.name} declines`); return finish(); }
      if (!eff.sacrificeDone) {
        if (!player.stable.some(c=>this._isTargetableUnicorn(pid,c))) {
          this.addLog(`${player.name}: no valid Unicorn to sacrifice — skipped`);
          this.pendingEffect={...eff,sacrificeDone:true}; return {ok:true};
        }
        if (!sel.length) return {error:'Select a unicorn to sacrifice'};
        const si=player.stable.findIndex(c=>c.id===sel[0]&&this._isTargetableUnicorn(pid,c)); if(si===-1)return {error:'Select a Unicorn'};
        const cid=sel[0];
        const intercepted = this._maybeIntercept('destroy', pid, pid, cid, false, {resumeType:'sacrifice', thenRequeue:{...eff,sacrificeDone:true}, advance: eff.fromBeginning?'doneB':'done'});
        if (!intercepted) {
          this._sacrificeCard(pid,cid); this.addLog(`${player.name} sacrifices`);
          this.pendingEffect={...eff,sacrificeDone:true}; return {ok:true};
        }
        return finish();
      }
      if (!extra?.targetPlayerId||!extra?.targetCardId) return {error:'Select a unicorn to destroy'};
      { const _de = this._destroyTargetError(pid, extra.targetPlayerId); if (_de) return {error:_de}; }
      if (!this._maybeIntercept('destroy', pid, extra.targetPlayerId, extra.targetCardId, false, {advance: eff.fromBeginning?'doneB':'done'})) this._destroyCard(extra.targetPlayerId,extra.targetCardId,pid);
      return finish();
    }

    if (eff.type==='sacrifice_then_revive' && eff.playerId===pid) {
      if (eff.step==='sacrifice') {
        if (extra?.skip) return eff.fromBeginning ? doneB() : done();
        if (!player.stable.some(c=>this._isTargetableUnicorn(pid,c))) {
          this.addLog(`${player.name}: no valid Unicorn to sacrifice — skipped`);
          return eff.fromBeginning ? doneB() : done();
        }
        if (!sel.length) return {error:'Select a unicorn to sacrifice'};
        const si=player.stable.findIndex(c=>c.id===sel[0]&&this._isTargetableUnicorn(pid,c)); if(si===-1)return {error:'Select a Unicorn'};
        const cid=sel[0];
        const intercepted = this._maybeIntercept('destroy', pid, pid, cid, false, {resumeType:'sacrifice', thenDiscardPick:{targetType:'unicorn'}, advance: eff.fromBeginning?'doneB':'done'});
        if (!intercepted) {
          this._sacrificeCard(pid,cid); this.addLog(`${player.name} sacrifices`);
          this._discardPick(pid,{targetType:'unicorn'},false,true);
          if (eff.fromBeginning) {
            const q = this._stampPickFromBeginning('from_discard_pick');
            if (q) q.fromBeginning = true;
          }
        }
        // Whether intercepted (deferred) or resolved directly above, advance to whatever's
        // now queued (the intercept offer, a from_discard_pick, or nothing at all).
        this.pendingEffect = null;
        if (this.pendingEffectQueue.length > 0) this.pendingEffect = this.pendingEffectQueue.shift();
        return {ok:true};
      }
    }

    if (eff.type==='sacrifice_then_destroy_two' && eff.playerId===pid) {
      if (eff.step==='sacrifice') {
        if (extra?.skip && eff.optional) { this.addLog(`${player.name} declines ${eff.source||'the effect'}`); return eff.fromBeginning ? doneB() : done(); }
        const okCard = c => eff.sacrificeType ? c.type===eff.sacrificeType : true;
        if (!player.stable.some(c=>okCard(c))) {
          this.addLog(`${player.name}: no ${eff.sacrificeType||'valid'} card to sacrifice — skipped`);
          return eff.fromBeginning ? doneB() : done();
        }
        if (!sel.length) return {error:eff.sacrificeType?`Select a ${eff.sacrificeType} to sacrifice`:'Select a card to sacrifice'};
        const pick = player.stable.find(c=>c.id===sel[0]&&okCard(c));
        if (!pick) return {error:eff.sacrificeType?`Select a ${eff.sacrificeType} in your stable`:'Not in your stable'};
        const cid=pick.id;
        const intercepted = this._maybeIntercept('destroy', pid, pid, cid, false, {resumeType:'sacrifice', thenRequeue:{type:'choose_destroy',playerId:pid,count:2}});
        if (!intercepted) {
          this._sacrificeCard(pid,cid);
          this.addLog(`${player.name} sacrifices`); this.pendingEffect={type:'choose_destroy',playerId:pid,count:2}; return {ok:true};
        }
        return done();
      }
    }

    if (eff.type==='sacrifice_then_destroy_one' && eff.playerId===pid) {
      // Glitter Bomb (the only card using this type) is a beginning-phase
      // trigger — every exit here must return to the Draw phase (doneB), not
      // end the action phase (done), or the player's turn gets cut short the
      // instant this resolves (the same bug class as Gift Inspector).
      const finish = () => eff.fromBeginning ? doneB() : done();
      if (extra?.skip && eff.optional && !eff.sacrificeDone) { this.addLog(`${player.name} declines to sacrifice`); return finish(); }
      if (!eff.sacrificeDone) {
        if (!player.stable.length) { this.pendingEffect={...eff,sacrificeDone:true}; return {ok:true}; }
        if (!sel.length) return {error:'Select a card to sacrifice'};
        if (!player.stable.some(c=>c.id===sel[0])) return {error:'Not in your stable'};
        const cid=sel[0];
        const intercepted = this._maybeIntercept('destroy', pid, pid, cid, false, {resumeType:'sacrifice', thenRequeue:{...eff,sacrificeDone:true}, advance: eff.fromBeginning?'doneB':'done'});
        if (!intercepted) {
          this._sacrificeCard(pid,cid);
          this.pendingEffect={...eff,sacrificeDone:true}; return {ok:true};
        }
        return finish();
      }
      if (!extra?.targetPlayerId||!extra?.targetCardId) return {error:'Select a card to destroy'};
      { const _de = this._destroyTargetError(pid, extra.targetPlayerId); if (_de) return {error:_de}; }
      if (eff.targetType) {
        const tc = this.players[extra.targetPlayerId]?.stable.find(c=>c.id===extra.targetCardId);
        if (!tc) return {error:'Card not found in that stable'};
        const typeOk = eff.targetType==='unicorn' ? this._isTargetableUnicorn(extra.targetPlayerId,tc) :
                       eff.targetType==='upgrade' ? tc.type===CARD_TYPES.UPGRADE :
                       eff.targetType==='downgrade' ? tc.type===CARD_TYPES.DOWNGRADE : true;
        if (!typeOk) return {error:`You can only destroy a ${eff.targetType} card`};
      }
      if (!this._maybeIntercept('destroy', pid, extra.targetPlayerId, extra.targetCardId, false, {advance: eff.fromBeginning?'doneB':'done'})) this._destroyCard(extra.targetPlayerId,extra.targetCardId,pid);
      return finish();
    }

    if (eff.type==='discard_two_unicorns_revive' && eff.playerId===pid) {
      if (extra?.skip) return done();
      if (!eff.discardDone) {
        if (sel.length<2) return {error:'Select 2 Unicorn cards from hand to discard (or skip)'};
        let discarded=0;
        for(const cid of sel){const i=player.hand.findIndex(c=>c.id===cid&&IS_UNICORN(c.type));if(i!==-1&&discarded<2){this.discard.push(player.hand.splice(i,1)[0]);discarded++;}}
        if(discarded<2) return {error:'Select 2 Unicorn cards'};
        const found=this._discardPick(pid,{targetType:'unicorn'},false,true);
        if(!found) return done();
        this.pendingEffect = null;
        if (this.pendingEffectQueue.length > 0) this.pendingEffect = this.pendingEffectQueue.shift();
        return {ok:true};
      }
    }

    if (eff.type==='sacrifice_n_destroy_n' && eff.playerId===pid) {
      if (!eff.sacrificeDone) {
        if (extra?.skip) return done();
        if (player.stable.length === 0) {
          this.addLog(`${player.name}: no cards in Stable to sacrifice — skipped`);
          return done();
        }
        if (!sel.length) return {error:'Select cards from your stable to sacrifice (any number)'};
        const validIds = sel.filter(cid => player.stable.some(c=>c.id===cid));
        if (validIds.length===0) return {error:'Select at least one card from your stable'};
        this._processMultiSacrifice(pid, validIds, 0, 0, 'sacrifice_n_destroy_n');
        return done();
      }
      if(eff.destroyCount>0&&extra?.targetPlayerId&&extra?.targetCardId){
        const rem=eff.destroyCount-1;
        const nextStep = rem>0 ? {type:'requeue', effect:{...eff,destroyCount:rem}} : null;
        { const _de = this._destroyTargetError(pid, extra.targetPlayerId); if (_de) return {error:_de}; }
        const intercepted = this._maybeIntercept('destroy', pid, extra.targetPlayerId, extra.targetCardId, false, {continuation:nextStep});
        if (!intercepted) {
          this._destroyCard(extra.targetPlayerId,extra.targetCardId,pid);
          if (nextStep) this._queueEffect(nextStep.effect);
        }
      }
      return done();
    }

    // ── Look/peek effects ──────────────────────────────────────────────────────
    if (eff.type==='look_top_keep_one' && eff.playerId===pid) {
      if (sel.length>0&&eff.options) {
        const kept=eff.options.find(c=>c.id===sel[0]);
        if(!kept) return {error:'Pick one of the revealed cards'};
        player.hand.push(kept);
        const rest=eff.options.filter(c=>c.id!==sel[0]);
        if(eff.giveRest && rest.length && this.playerOrder.some(p=>p!==pid)){
          // Not-So-Secret Santacorn: "give the other card to another player" — you choose who.
          this.addLog(`${player.name} keeps a card from the top of the deck`);
          return this._queueEffectReplacing({type:'give_card_to_player',playerId:pid,card:rest[0]});
        }
        if(eff.discardRest)this.discard.push(...rest); else this.deck.unshift(...rest);
        // Foresight (Control/Chaos base): "…then DISCARD the other two and skip your Draw phase."
        if(eff.thenSkipDraw)this.skippedDrawPlayers.add(pid);
        this.addLog(`${player.name} keeps a card from top of deck`);
      } else if(eff.options){ if(eff.giveRest && !extra?.skip) return {error:'Add one of the cards to your hand'}; this.deck.unshift(...eff.options);}
      return eff.fromBeginning ? doneB() : done();
    }

    if (eff.type==='give_card_to_player' && eff.playerId===pid) {
      const to=extra?.targetPlayerId;
      if(!to||to===pid||!this.players[to]) return {error:'Choose ANOTHER player to give the card to'};
      this.players[to].hand.push(eff.card);
      this.addLog(`${player.name} gives a card to ${this.players[to].name}`);
      return done();
    }

    if ((eff.type==='look_deck_return_order'||eff.type==='look_deck_return_same')&&eff.playerId===pid) {
      if(eff.options){const ordered=sel.map(id=>eff.options.find(c=>c.id===id)).filter(Boolean);const rest=eff.options.filter(c=>!sel.includes(c.id));this.deck.unshift(...ordered,...rest);}
      return eff.fromBeginning ? doneB() : done();
    }

    if (eff.type==='look_and_take'&&eff.playerId===pid) {
      if (!eff.peekOnly && sel.length>0 && eff.targetPlayerId) {
        const tp=this.players[eff.targetPlayerId];
        const hi=tp.hand.findIndex(c=>c.id===sel[0]);
        if (hi!==-1) {
          const taken=tp.hand[hi];
          if (eff.unicornOnly && !IS_UNICORN(taken.type)) return {error:'You may only choose a Unicorn card'};
          tp.hand.splice(hi,1);
          if (eff.toDiscard) { this.discard.push(taken); this.addLog(`${player.name} makes ${tp.name} discard ${taken.name}`); }
          else { player.hand.push(taken); this.addLog(`${player.name} takes card from ${tp.name}`); }
          this._emitEffectEvent({ kind:'spell', label: eff.toDiscard ? '👁️ 💨' : '👁️ TAKE', actorId:pid, sourceCard:this._compactCard(this._srcCard), sourcePlayerId:pid, targetPlayerId:eff.targetPlayerId });
        }
      }
      return eff.fromBeginning ? doneB() : done();
    }

    if (eff.type==='take_one_from_list'&&eff.playerId===pid) {
      if(sel.length>0&&eff.options){const chosen=eff.options.find(c=>c.id===sel[0]);if(chosen){const di=this.discard.findIndex(c=>c.id===chosen.id);if(di!==-1)this.discard.splice(di,1);player.hand.push(chosen);this.addLog(`${player.name} takes ${chosen.name}`);}}
      return done();
    }

    if (eff.type==='discard_look_top_three_keep_one'&&eff.playerId===pid) {
      if(!eff.discardDone){
        if (extra?.skip) return done();
        if(!sel.length)return {error:'Select a card to discard'};
        const di=player.hand.findIndex(c=>c.id===sel[0]);if(di!==-1)this.discard.push(player.hand.splice(di,1)[0]);
        const top=this.deck.splice(0,3);
        this.pendingEffect={type:'look_top_keep_one',playerId:pid,options:top,discardRest:true};return {ok:true};
      }
    }

    if (eff.type==='move_hand_to_bottom_deck'&&eff.playerId===pid) {
      if (player.hand.length===0) return doneB();
      if(!sel.length)return {error:'Select a card to move to bottom of deck'};
      const di=player.hand.findIndex(c=>c.id===sel[0]);if(di!==-1){this.deck.push(player.hand.splice(di,1)[0]);this.addLog(`${player.name} moves card to bottom`);}
      return doneB();
    }

    // ── Discard then X ─────────────────────────────────────────────────────────
    if (eff.type==='discard_then_steal'&&eff.playerId===pid) {
      if(!eff.discardDone){
        if (extra?.skip && eff.optional) return done();
        if(!sel.length)return {error:'Select a card to discard'};const di=player.hand.findIndex(c=>c.id===sel[0]);if(di!==-1)this.discard.push(player.hand.splice(di,1)[0]);this.pendingEffect={...eff,discardDone:true};return {ok:true};}
      if (extra?.skip && eff.optional) return done();
      if(!extra?.targetPlayerId||!extra?.targetCardId)return {error:'Select a card to steal'};
      if (!this._maybeIntercept('steal', pid, extra.targetPlayerId, extra.targetCardId, false)) this._stealCard(pid,extra.targetPlayerId,extra.targetCardId);
      return done();
    }

    if ((eff.type==='discard_n_steal_unicorn'||eff.type==='discard_two_steal_unicorn')&&eff.playerId===pid) {
      const needed=eff.needed||2;
      // Optional "you may DISCARD N, then STEAL" (Bukkakecorn, Fuzzy Hoofcuffs):
      // declining before paying the cost skips the whole effect.
      if (extra?.skip && eff.optional && !eff.discardDone) { this.addLog(`${player.name} declines ${eff.source||'effect'}`); return eff.fromBeginning ? doneB() : done(); }
      if(!eff.discardDone){
        if (player.hand.length < needed) {
          // Can't pay the discard cost at all — skip the effect entirely rather than
          // stalling forever on a selection that can never be satisfied.
          this.addLog(`${player.name}: not enough cards to discard — skipped`);
          return eff.fromBeginning ? doneB() : done();
        }
        if(sel.length<needed)return {error:`Select ${needed} cards to discard`};
        for(const cid of sel.slice(0,needed)){const di=player.hand.findIndex(c=>c.id===cid);if(di!==-1)this.discard.push(player.hand.splice(di,1)[0]);}
        if (!this._hasUnicornTarget(pid, true)) {
          this.addLog(`${player.name}: no Unicorn to steal`);
          return eff.fromBeginning ? doneB() : done();
        }
        this.pendingEffect={...eff,discardDone:true};return {ok:true};
      }
      if(!extra?.targetPlayerId||!extra?.targetCardId)return {error:'Select a unicorn to steal'};
      const tgt=this.players[extra.targetPlayerId]?.stable.find(c=>c.id===extra.targetCardId);
      if(tgt&&!this._isTargetableUnicorn(extra.targetPlayerId,tgt))return {error:'You must steal a Unicorn card'};
      if (!this._maybeIntercept('steal', pid, extra.targetPlayerId, extra.targetCardId, false, {advance: eff.fromBeginning?'doneB':'done'})) {
        this._stealCard(pid,extra.targetPlayerId,extra.targetCardId);
      }
      return eff.fromBeginning ? doneB() : done();
    }

    if (eff.type==='discard_two_steal_any'&&eff.playerId===pid) {
      if(!eff.discardDone){
        if (extra?.skip) return done();
        if(sel.length<2)return {error:'Select 2 cards to discard'};for(const cid of sel.slice(0,2)){const di=player.hand.findIndex(c=>c.id===cid);if(di!==-1)this.discard.push(player.hand.splice(di,1)[0]);}this.pendingEffect={...eff,discardDone:true};return {ok:true};}
      if (extra?.skip) return done();
      if(!extra?.targetPlayerId||!extra?.targetCardId)return {error:'Select a card to steal'};
      if (!this._maybeIntercept('steal', pid, extra.targetPlayerId, extra.targetCardId, false)) this._stealCard(pid,extra.targetPlayerId,extra.targetCardId);
      return done();
    }

    if (eff.type==='discard_two_destroy_unicorn'&&eff.playerId===pid) {
      // Stable Artillery (the only card using this type) is a beginning-phase
      // trigger — must return to the Draw phase (doneB), not end the action
      // phase (done), same bug class as Gift Inspector.
      const finish = () => eff.fromBeginning ? doneB() : done();
      if (extra?.skip && eff.optional && !eff.discardDone) { this.addLog(`${player.name} declines`); return finish(); }
      if(!eff.discardDone){
        if (player.hand.length < 2) { this.addLog(`${player.name}: not enough cards to discard — skipped`); return finish(); }
        if(sel.length<2)return {error:'Select 2 cards to discard'};for(const cid of sel.slice(0,2)){const di=player.hand.findIndex(c=>c.id===cid);if(di!==-1)this.discard.push(player.hand.splice(di,1)[0]);}
        // DESTROY only ever targets ANOTHER player's Stable, so your own Unicorns don't count as a target.
        if (!this._hasUnicornTarget(pid, true)) { this.addLog(`${player.name}: no Unicorn to destroy`); return finish(); }
        this.pendingEffect={...eff,discardDone:true};return {ok:true};}
      if(!extra?.targetPlayerId||!extra?.targetCardId)return {error:'Select a unicorn to destroy'};
      { const _de = this._destroyTargetError(pid, extra.targetPlayerId); if (_de) return {error:_de}; }
      if (!this._maybeIntercept('destroy', pid, extra.targetPlayerId, extra.targetCardId, false, {advance: eff.fromBeginning?'doneB':'done'})) this._destroyCard(extra.targetPlayerId,extra.targetCardId,pid);
      return finish();
    }

    // Extremely Fertile Unicorn (the only card using this type) is a
    // beginning-phase trigger — must return to Draw phase (doneB), not end the
    // action phase (done); and "you MAY discard" needs an actual decline,
    // which was missing (both the Gift Inspector bug class, together).
    if (eff.type==='discard_then_nursery'&&eff.playerId===pid) {
      if (extra?.skip && eff.optional) { this.addLog(`${player.name} declines`); return eff.fromBeginning ? doneB() : done(); }
      const need = Math.min(eff.amount||1, player.hand.length);
      if (sel.length < need) return {error:`Select ${need} card(s) to discard`};
      for (const cid of sel.slice(0,need)) { const di=player.hand.findIndex(c=>c.id===cid); if(di!==-1)this.discard.push(player.hand.splice(di,1)[0]); }
      if(this.nursery.length>0){ this._queueEffect({ type:'take_from_nursery', playerId:pid, fromBeginning:eff.fromBeginning, source:eff.source||'Discard for Baby' }); }
      return eff.fromBeginning ? doneB() : done();
    }

    if (eff.type==='discard_then_search_upgrade_into_stable'&&eff.playerId===pid) {
      if (extra?.skip) return done();
      if(!sel.length)return {error:'Select a card to discard'};
      const di=player.hand.findIndex(c=>c.id===sel[0]);
      if(di!==-1)this.discard.push(player.hand.splice(di,1)[0]);
      // _searchDeckPick queues a 'search_deck_pick' sub-effect (since pendingEffect is
      // still set here, it lands in pendingEffectQueue) — done() is what pops the queue
      // and surfaces it. (Latent bug: this used to hand-set discardDone:true and return
      // without calling done(), so the queued sub-effect was never surfaced and the
      // game stalled forever on this already-completed step.)
      this._searchDeckPick(pid,{targetType:'upgrade'},false,true);
      return done();
    }

    if (eff.type==='discard_two_bring_two_babies'&&eff.playerId===pid) {
      if(!eff.discardDone){
        if (player.hand.length < 2) { this.addLog(`${player.name}: not enough cards to discard — skipped`); return done(); }
        if(sel.length<2)return {error:'Select 2 cards to discard'};for(const cid of sel.slice(0,2)){const di=player.hand.findIndex(c=>c.id===cid);if(di!==-1)this.discard.push(player.hand.splice(di,1)[0]);}this.pendingEffect={...eff,discardDone:true};return {ok:true};}
      for(let i=0;i<2;i++){if(this.nursery.length>0)this._placeCard(pid,this.nursery.pop(),null,null);}this.addLog(`${player.name} brings 2 babies from nursery`);return done();
    }

    if (eff.type==='discard_search_magic_play'&&eff.playerId===pid) {
      if (extra?.skip) return done();
      if(!sel.length)return {error:'Select a card to discard'};
      const di=player.hand.findIndex(c=>c.id===sel[0]);
      if(di!==-1)this.discard.push(player.hand.splice(di,1)[0]);
      this._searchDeckPick(pid,{targetType:'magic'},true,false,true);
      return done();
    }

    if (eff.type==='search_deck_magic_play'&&eff.playerId===pid) {
      const found=this._searchDeckPick(pid,{targetType:'magic'},true,false,true); // Dragon Kiss: "Immediately play it"
      return done();
    }

    if (eff.type==='discard_up_to_two_force_sacrifice'&&eff.playerId===pid) {
      const toDiscard=sel.slice(0,2);
      for(const cid of toDiscard){const di=player.hand.findIndex(c=>c.id===cid);if(di!==-1)this.discard.push(player.hand.splice(di,1)[0]);}
      const n=toDiscard.length;
      if(n>0){const targets=this.playerOrder.filter(p=>p!==pid&&this.players[p].stable.some(c=>this._isTargetableUnicorn(p,c)));
        if(targets.length>0) this._queueEffect({type:'choose_players_force_sacrifice',playerId:pid,maxPlayers:Math.min(n,targets.length),candidates:targets,source:'Prismatic Bray'});}   // you choose WHICH players, up to the number of cards you discarded
      return done();
    }

    if (eff.type==='choose_players_force_sacrifice' && eff.playerId===pid) {
      const chosen = [...new Set(extra?.chosenPlayerIds || sel || [])];
      if (chosen.length > eff.maxPlayers) return {error:`Choose up to ${eff.maxPlayers} player${eff.maxPlayers===1?'':'s'}`};
      if (chosen.some(p => !eff.candidates.includes(p))) return {error:'Choose from the players who have a Unicorn to sacrifice'};
      for (const p of chosen) this._queueEffect({type:'sacrifice_unicorn',playerId:p,source:eff.source||'Prismatic Bray'});
      this.addLog(`${player.name} forces ${chosen.length ? chosen.map(p=>this.players[p].name).join(' and ') : 'nobody'} to sacrifice a Unicorn`);
      return done();
    }

    if (eff.type==='sacrifice_four_search_four'&&eff.playerId===pid) {
      if(!eff.sacrificeDone){
        const toSac=sel.slice(0,4);if(toSac.length<1)return {error:'Select up to 4 unicorns to sacrifice'};
        this._processMultiSacrifice(pid, toSac, 0, 0, 'sacrifice_four_search_four');
        return done();
      }
      const n=eff.searchCount||4;
      this._searchDeckPick(pid,{targetType:'unicorn'},false,true,false,n);   // you CHOOSE the Unicorns; they go through _placeCard so enter triggers fire
      return done();
    }

    if (eff.type==='destroy_three_add_three_babies'&&eff.playerId===pid) {
      const targetId=eff.targetPlayerId||extra?.targetPlayerId;if(!targetId)return {error:'Select a target player'};
      if (targetId === pid) return {error:'Choose another player'};
      const tp=this.players[targetId];
      const unis=tp.stable.filter(c=>this._isTargetableUnicorn(targetId,c)).slice(0,3);
      for(const u of unis){tp.stable=tp.stable.filter(c=>c.id!==u.id);this.discard.push(u);}
      for(let i=0;i<3;i++){if(this.nursery.length>0)this._placeCard(targetId,this.nursery.pop(),null,null);}
      this.addLog(`${player.name}: A Cute Attack on ${tp.name}`);return done();
    }

    if (eff.type==='foxicorn_shuffle_draw3'&&eff.playerId===pid) {
      if (extra?.skip) return done();
      const targetId = extra?.targetPlayerId;
      if (!targetId || !this.players[targetId]) return {error:'Select a player'};
      const tp = this.players[targetId];
      this.deck = shuffle([...this.deck, ...tp.hand]);
      tp.hand = [];
      this._drawCards(targetId, 3);
      this.addLog(`${player.name}: Foxicorn — ${tp.name} shuffles hand into deck and draws 3`);
      return done();
    }

    if (eff.type==='destroy_all_basics_one_player'&&eff.playerId===pid) {
      const targetId=eff.targetPlayerId||extra?.targetPlayerId;if(!targetId)return {error:'Select a target player'};
      this._processDestroyAllBasics(pid, targetId);
      return done();
    }

    if (eff.type==='sacrifice_unicorn_search_unicorn'&&eff.playerId===pid) {
      // Ancestor Unicorn (enter): sacrifice any targetable Unicorn → search a Unicorn into own Stable.
      if(!sel.length)return {error:'Select a Unicorn to sacrifice'};
      const si=player.stable.findIndex(c=>c.id===sel[0]&&this._isTargetableUnicorn(pid,c));if(si===-1)return {error:'Select a Unicorn'};
      const cid=sel[0];
      if (!this._maybeIntercept('destroy', pid, pid, cid, false, {resumeType:'sacrifice', advance:'done'})) {
        this._sacrificeCard(pid,cid);
        this._searchDeckPick(pid,{targetType:'unicorn'},false,true);
        this.addLog(`${player.name}: Ancestor Unicorn`);
      }
      return done();
    }

    if (eff.type==='sacrifice_magical_search_basic'&&eff.playerId===pid) {
      if(!sel.length)return {error:'Select a Magical Unicorn to sacrifice'};
      const si=player.stable.findIndex(c=>c.id===sel[0]&&c.type===CARD_TYPES.MAGICAL_UNICORN);if(si===-1)return {error:'Select a Magical Unicorn'};
      const cid=sel[0];
      if (!this._maybeIntercept('destroy', pid, pid, cid, false, {resumeType:'sacrifice', advance:'doneB'})) {
        this._sacrificeCard(pid,cid);
        this._searchDeckPick(pid,{targetType:'basic'},false,true);
        const q = this._stampPickFromBeginning('search_deck_pick'); if (q) q.fromBeginning = true;
        this.addLog(`${player.name}: Black Hole`);
      }
      return doneB();
    }

    // ── Alternate base deck (Control / Chaos / NSFW) batch 2 ──────────────
    // Fortune Teller Unicorn: move any number to discard, return the rest to top.
    if (eff.type==='look_deck_discard_or_return'&&eff.playerId===pid) {
      if (eff.options) {
        if (extra?.skip) { this.deck.unshift(...eff.options); return done(); }
        const keep=sel.map(id=>eff.options.find(c=>c.id===id)).filter(Boolean);
        const keepIds=new Set(keep.map(c=>c.id));
        const gone=eff.options.filter(c=>!keepIds.has(c.id));
        if (gone.length) this.discard.push(...gone);
        this.deck.unshift(...keep);
        this.addLog(`${player.name}: Fortune Teller — ${gone.length} discarded, ${keep.length} back on top`);
      }
      return done();
    }

    // Nine-Tailed Foxicorn (enter): sacrifice 2 Unicorns → search a Unicorn into Stable.
    if (eff.type==='nine_tailed'&&eff.playerId===pid) {
      const picks=sel.slice(0,2).map(id=>player.stable.find(c=>c.id===id)).filter(c=>c&&this._isTargetableUnicorn(pid,c));
      if (picks.length<Math.min(2,player.stable.filter(c=>this._isTargetableUnicorn(pid,c)).length)) return {error:'Select 2 Unicorn cards to sacrifice'};
      for (const c of picks) this._sacrificeCard(pid,c.id);
      this._searchDeckPick(pid,{targetType:'unicorn'},false,true);
      this.addLog(`${player.name}: Nine-Tailed Foxicorn — sacrifices ${picks.length} Unicorn(s)`);
      return done();
    }

    // Time-Shifting Unicorn (enter): sacrifice 2 cards of any type.
    if (eff.type==='sacrifice_two_cards'&&eff.playerId===pid) {
      if (sel.length<Math.min(2,player.stable.length)) return {error:'Select 2 cards to sacrifice'};
      for (const cid of sel.slice(0,2)) if (player.stable.some(c=>c.id===cid)) this._sacrificeCard(pid,cid);
      this.addLog(`${player.name}: Time-Shifting Unicorn — sacrifices 2 cards`);
      return done();
    }

    // Nightmare Unicorn (enter): sacrifice N cards of any type. Select one at a time
    // (accumulating on the effect) so partial picks never dead-end the chain.
    if (eff.type==='sacrifice_n_cards'&&eff.playerId===pid) {
      const need=eff.amount||3;
      const ok=(id)=>player.stable.some(c=>c.id===id&&(!eff.unicornOnly||(IS_UNICORN(c.type)&&this._isTargetableUnicorn(pid,c))));
      if (!sel.length) return {error:`Select ${need} cards to sacrifice`};
      const doneN=(eff.sacrificed||[]).length;
      if (doneN>=need) return done();
      const cid=sel.slice(0, need-doneN).find(ok);
      if (!cid) return {error:eff.unicornOnly?'Select UNICORN cards in your own Stable':'Select cards in your own Stable'};
      const sacrificed=[...(eff.sacrificed||[])];
      for (const id of sel) {
        if (sacrificed.length>=need) break;
        if (ok(id)) { this._sacrificeCard(pid,id); sacrificed.push(id); }
      }
      if (sacrificed.length>=need || !player.stable.length) {
        this.addLog(`${player.name}: ${eff.source||'effect'} — sacrificed ${sacrificed.length} card(s)`);
        return done();
      }
      this.pendingEffect={...eff,sacrificed};
      return {ok:true};
    }

    // Grow Up: sacrifice a Baby Unicorn → search a Unicorn into Stable (deck auto-shuffled by _searchDeckPick).
    if (eff.type==='sacrifice_baby_search_unicorn'&&eff.playerId===pid) {
      if (!sel.length) return {error:'Select a Baby Unicorn to sacrifice'};
      if (!player.stable.some(c=>c.id===sel[0]&&c.type===CARD_TYPES.BABY_UNICORN)) return {error:'Select a Baby Unicorn'};
      this._sacrificeCard(pid,sel[0]);
      this._searchDeckPick(pid,{targetType:'unicorn'},false,true);
      return done();
    }

    // Unicorn Black Market step 1: actor picks 2 cards from the target's (revealed) hand.
    if (eff.type==='black_market'&&eff.playerId===pid) {
      if (!sel.length) return {error:'Choose up to 2 cards to pull'};
      const tp=this.players[eff.targetPlayerId]; if(!tp) return done();
      const chosen=[];
      for (const cid of sel.slice(0,2)) { const i=tp.hand.findIndex(c=>c.id===cid); if(i!==-1) chosen.push(tp.hand.splice(i,1)[0]); }
      player.hand.push(...chosen);
      this.addLog(`${player.name}: Unicorn Black Market — pulls ${chosen.length} card(s) from ${tp.name}`);
      if (player.hand.length>chosen.length) this._queueEffect({type:'black_market_counter',playerId:eff.targetPlayerId,actorId:pid,excludedIds:chosen.map(c=>c.id),optional:true,source:'Unicorn Black Market'});
      return done();
    }
    // Unicorn Black Market step 2: victim may pull a card at random from your hand.
    if (eff.type==='black_market_counter'&&eff.playerId===pid) {
      if (!extra?.skip) {
        const actor=this.players[eff.actorId];
        const eligible = actor ? actor.hand.filter(c => !eff.excludedIds.includes(c.id)) : [];
        if (eligible.length > 0) {
          const pick = eligible[Math.floor(Math.random()*eligible.length)];
          actor.hand.splice(actor.hand.findIndex(c=>c.id===pick.id),1);
          player.hand.push(pick);
          this.addLog(`${player.name} pulls a card back from ${actor.name}`);
        }
      }
      return done();
    }

    // Nine-Tailed Foxicorn leave-trigger: "you may search the deck for a Unicorn into your Stable".
    if (eff.type==='search_unicorn_on_leave'&&eff.playerId===pid) {
      if (!extra?.skip) this._searchDeckPick(pid,{targetType:'unicorn'},false,true);
      return eff.fromBeginning ? doneB() : done();
    }

    // Unicorns Forever: Unicorn into Stable → shuffle discard into deck → each other player may draw.
    if (eff.type==='unicorns_forever'&&eff.playerId===pid) {
      if (!sel.length) return {error:'Select a Unicorn card'};
      const chosen=eff.options.find(c=>c.id===sel[0]);
      if (chosen) { this._placeCard(pid,chosen,null,null); this.addLog(`${player.name}: Unicorns Forever — brings ${chosen.name} into your Stable`); }
      // Un-chosen searched cards were taken out of the deck — they must go back before the shuffle.
      this.deck=[...this.deck,...eff.options.filter(c=>c.id!==sel[0])];
      this.deck=shuffle([...this.deck,...this.discard]); this.discard=[];
      for (const p of this.playerOrder) if (p!==pid) this._queueEffect({type:'draw_n_optional',playerId:p,amount:1,optional:true,source:'Unicorns Forever'});
      return done();
    }

    // Double Agent Unicorn: sacrifice a Basic Unicorn → pull a random card from each other player.
    if (eff.type==='sacrifice_basic_pull_all'&&eff.playerId===pid) {
      if (extra?.skip) return eff.fromBeginning ? doneB() : done();
      if (!sel.length || !player.stable.some(c=>c.id===sel[0]&&c.type===CARD_TYPES.BASIC_UNICORN&&this._isTargetableUnicorn(pid,c))) return {error:'Select a Basic Unicorn to sacrifice'};
      this._sacrificeCard(pid,sel[0]);
      let pulled=0;
      for (const p of this.playerOrder) {
        if (p===pid) continue; const tp=this.players[p];
        if (tp.hand.length) { tp.hand.splice(Math.floor(Math.random()*tp.hand.length),1).forEach(c=>{player.hand.push(c);pulled++;}); }
      }
      this.addLog(`${player.name}: Double Agent Unicorn — pulls ${pulled} card(s)`);
      return eff.fromBeginning ? doneB() : done();
    }

    // Greener Pastures: discard 3 + sacrifice this, otherwise move a Unicorn to another player's Stable.
    if (eff.type==='greener_pastures'&&eff.playerId===pid) {
      if (extra?.skip || sel.length===0) {
        const si=player.stable.findIndex(c=>this._isTargetableUnicorn(pid,c));
        if (si===-1 || !this.playerOrder.some(p=>p!==pid)) { this.addLog(`${player.name}: Greener Pastures — nothing to move`); return eff.fromBeginning ? doneB() : done(); }
        this._queueEffect({type:'move_own_unicorn_to_opponent',playerId:pid,source:'Greener Pastures',fromBeginning:eff.fromBeginning===true});
        return done();
      }
      if (sel.length<3) return {error:'Select 3 cards to discard (or press Skip to move a Unicorn instead)'};
      for (const cid of sel.slice(0,3)) { const i=player.hand.findIndex(c=>c.id===cid); if(i!==-1)this.discard.push(player.hand.splice(i,1)[0]); }
      if (player.stable.some(c=>c.id===eff.sourceCardId)) this._sacrificeCard(pid,eff.sourceCardId);
      this.addLog(`${player.name}: Greener Pastures — discards 3, sacrifices it`);
      return eff.fromBeginning ? doneB() : done();
    }

    // Move-your-own-Unicorn-to-another-Stable (Greener Pastures fallback branch).
    if (eff.type==='move_own_unicorn_to_opponent'&&eff.playerId===pid) {
      if (!sel.length || !extra?.targetPlayerId) return {error:'Select a Unicorn in your Stable, then click the player to move it to'};
      if (extra.targetPlayerId===pid) return {error:'Choose another player'};
      const si=player.stable.findIndex(c=>c.id===sel[0]&&this._isTargetableUnicorn(pid,c));
      if (si===-1) return {error:'Select a Unicorn card in your Stable'};
      const card=this._liftFromStable(pid,si);
      this._placeCard(extra.targetPlayerId,card,null,null);
      this.addLog(`${player.name} moves ${card.emoji} ${card.name} to ${this.players[extra.targetPlayerId].name}'s Stable (${eff.source||''})`);
      return eff.fromBeginning ? doneB() : done();
    }

    // Unicorn Flatulence: return a Unicorn from your Stable to your hand.
    if (eff.type==='return_own_unicorn_hand'&&eff.playerId===pid) {
      if (!sel.length) return {error:'Select a Unicorn card to return to your hand'};
      const i=player.stable.findIndex(c=>c.id===sel[0]&&this._isTargetableUnicorn(pid,c));
      if (i===-1) return {error:'Select a Unicorn card in your Stable'};
      const c=player.stable.splice(i,1)[0];
      player.hand.push(c);
      this.addLog(`${player.name} returns ${c.name} to hand (${eff.source||'Unicorn Flatulence'})`);
      this._onUnicornLeft(pid, c);
      return eff.fromBeginning ? doneB() : done();
    }

    // Lady Justice Unicorn: move a Unicorn from the biggest Stable to the smallest.
    if (eff.type==='lady_justice'&&eff.playerId===pid) {
      const pickId=sel[0]||extra?.targetCardId;
      if (extra?.skip) return eff.fromBeginning ? doneB() : done();
      if (!pickId) return {error:'Select a Unicorn card from the largest Stable'};
      const sizes=this.playerOrder.map(p=>({p,n:this.players[p].stable.filter(c=>this._isTargetableUnicorn(p,c)).length}));
      const max=sizes.reduce((a,b)=>b.n>a.n?b:a); const min=sizes.reduce((a,b)=>b.n<a.n?b:a);
      const owner=this.playerOrder.find(p=>this.players[p].stable.some(c=>c.id===pickId));
      if (!owner) return {error:'Card is no longer in any Stable'};
      if (owner!==max.p) return {error:`Must come from ${this.players[max.p].name}'s Stable (most Unicorns)`};
      const si=this.players[owner].stable.findIndex(c=>c.id===pickId);
      if (!this._isTargetableUnicorn(owner,this.players[owner].stable[si])) return {error:'Select a Unicorn card'};
      const moved=this._liftFromStable(owner,si);
      this._placeCard(min.p,moved,null,null);
      this.addLog(`${player.name}: Lady Justice — moves ${moved.emoji} ${moved.name} from ${this.players[max.p].name} to ${this.players[min.p].name}`);
      return eff.fromBeginning ? doneB() : done();
    }

    // Nightmare: Existential Dread (the only card using this type) is a
    // beginning-phase trigger — must return to the Draw phase (doneB), not
    // end the action phase (done). Also was missing the "nobody has a
    // Downgrade to steal at all" auto-skip that this mandatory effect needs.
    if (eff.type==='steal_downgrade'&&eff.playerId===pid) {
      const finish = () => eff.fromBeginning ? doneB() : done();
      if (!this.playerOrder.some(p=>this.players[p].stable.some(c=>c.type===CARD_TYPES.DOWNGRADE))) {
        this.addLog(`${player.name}: no Downgrade anywhere to steal — skipped`);
        return finish();
      }
      if(!extra?.targetPlayerId||!extra?.targetCardId)return {error:'Click a Downgrade to steal'};
      const tp=this.players[extra.targetPlayerId];
      if(!tp?.stable.some(c=>c.id===extra.targetCardId&&c.type===CARD_TYPES.DOWNGRADE))return {error:'That isn\'t a Downgrade — click a Downgrade card in any Stable to steal it'};
      if(tp.stable.some(c=>c.id===extra.targetCardId&&c.type===CARD_TYPES.DOWNGRADE)){
        if (!this._maybeIntercept('steal', pid, extra.targetPlayerId, extra.targetCardId, false, {advance: eff.fromBeginning?'doneB':'done'})) {
          this._stealCard(pid,extra.targetPlayerId,extra.targetCardId);
        }
      }
      return finish();
    }

    if (eff.type==='steal_baby'&&eff.playerId===pid) {
      if (extra?.skip) return done();
      if (!this._stealTargetsOfType(pid, CARD_TYPES.BABY_UNICORN).length) { this.addLog(`${player.name}: no Baby Unicorn to steal`); return done(); }
      if(!extra?.targetPlayerId||!extra?.targetCardId)return {error:'Click a Baby Unicorn to steal'};
      const chk=this._checkStealPick(pid, extra, CARD_TYPES.BABY_UNICORN, 'Baby Unicorn'); if (chk.error) return chk;
      if (!this._maybeIntercept('steal', pid, extra.targetPlayerId, extra.targetCardId, false)) {
        this._stealCard(pid,extra.targetPlayerId,extra.targetCardId);
      }
      return done();
    }

    if (eff.type==='move_own_unicorn_steal_unicorn'&&eff.playerId===pid) {
      if(!sel.length||!extra?.targetPlayerId||!extra?.targetCardId)return {error:'Select your unicorn + target card'};
      const si=player.stable.findIndex(c=>c.id===sel[0]&&this._isTargetableUnicorn(pid,c));
      if(si===-1)return {error:'Select a Unicorn in your own stable to move'};
      const tp=this.players[extra.targetPlayerId];
      if(!tp)return {error:'Invalid target player'};
      if(extra.targetPlayerId===pid)return {error:"Choose ANOTHER player's Stable"};
      const tCard=tp.stable.find(c=>c.id===extra.targetCardId);
      if(!tCard||!this._isTargetableUnicorn(extra.targetPlayerId,tCard))return {error:'Select a Unicorn in the target stable to steal'};
      this._placeCard(extra.targetPlayerId,this._liftFromStable(pid,si),null,null);
      if (!this._maybeIntercept('steal', pid, extra.targetPlayerId, extra.targetCardId, false)) this._stealCard(pid,extra.targetPlayerId,extra.targetCardId);
      return done();
    }

    // Re-Target: "Move an Upgrade or Downgrade card from any player's Stable to any OTHER
    // player's Stable." Every way this can't be done is an ERROR the player can retry from — it
    // used to silently do nothing and still use up the card (a Unicorn picked as the source,
    // the same Stable chosen twice) and ignored Saved by the Sigil / Dragon's Blessing.
    if (eff.type==='move_upgrade_or_downgrade_between_stables'&&eff.playerId===pid) {
      if(extra?.skip)return eff.fromBeginning ? doneB() : done();
      const { sourcePlayerId, sourceCardId, targetPlayerId } = extra || {};
      if(!sourcePlayerId||!sourceCardId||!targetPlayerId) return {error:'Choose an Upgrade or Downgrade card, then the player whose Stable it moves to'};
      const sp=this.players[sourcePlayerId], tp=this.players[targetPlayerId];
      if(!sp||!tp) return {error:'Invalid player'};
      if(sourcePlayerId===targetPlayerId) return {error:'Choose a DIFFERENT Stable to move it to'};
      const si=sp.stable.findIndex(c=>c.id===sourceCardId);
      if(si===-1) return {error:'That card is not in that Stable'};
      const moving=sp.stable[si];
      if(moving.type!==CARD_TYPES.UPGRADE&&moving.type!==CARD_TYPES.DOWNGRADE) return {error:`${moving.name} is not an Upgrade or Downgrade card — only those can be moved`};
      const blocked=this._cardEntryBlocker(moving,targetPlayerId);
      if(blocked) return {error:blocked};
      const card=this._liftFromStable(sourcePlayerId,si);
      this._placeCard(targetPlayerId,card,null,null);
      this.addLog(`${player.name} moves ${card.emoji} ${card.name} from ${sp.name}'s Stable to ${tp.name}'s`);
      // Traffic Director: "If you do, skip your Action phase."
      if (eff.skipActionOnUse) this.skippedActionPlayers.add(eff.playerId);
      return eff.fromBeginning ? doneB() : done();
    }

    if (eff.type==='destroy_upgrade_or_sacrifice_downgrade'&&eff.playerId===pid) {
      if(extra?.skip||(!extra?.targetPlayerId&&!extra?.targetCardId&&eff.optional))return done();
      if(!extra?.targetPlayerId||!extra?.targetCardId)return {error:`Click an Upgrade to DESTROY or a Downgrade to SACRIFICE${eff.optional ? ' (or skip)' : ''}`};
      const tp=this.players[extra.targetPlayerId];if(!tp)return {error:'Invalid target player'};
      const ci=tp.stable.findIndex(c=>c.id===extra.targetCardId);
      if(ci===-1)return {error:'Card not found in stable'};
      const t=tp.stable[ci];
      if(t.type!==CARD_TYPES.UPGRADE&&t.type!==CARD_TYPES.DOWNGRADE)return {error:'Must target an Upgrade or Downgrade card'};
      if(t.type===CARD_TYPES.UPGRADE){
        { const _de = this._destroyTargetError(pid, extra.targetPlayerId); if (_de) return {error:_de}; }
        if (!this._maybeIntercept('destroy', pid, extra.targetPlayerId, extra.targetCardId, false)) this._destroyCard(extra.targetPlayerId,extra.targetCardId,pid);
      } else if(t.type===CARD_TYPES.DOWNGRADE){
        if (extra.targetPlayerId!==pid) return {error:'SACRIFICE a Downgrade in YOUR OWN Stable (or DESTROY an Upgrade in another player\'s)'};
        if (!this._maybeIntercept('destroy', pid, extra.targetPlayerId, extra.targetCardId, false, {resumeType:'sacrifice'})) this._sacrificeCard(extra.targetPlayerId,extra.targetCardId);
      }
      return done();
    }

    if (eff.type==='move_downgrade_to_opponent'&&eff.playerId===pid) {
      if (extra?.skip) return done();
      if(!sel.length||!extra?.targetPlayerId)return {error:'Select your downgrade + target player'};
      const si=player.stable.findIndex(c=>c.id===sel[0]&&c.type===CARD_TYPES.DOWNGRADE);
      if(si!==-1){const blk=this._cardEntryBlocker(player.stable[si],extra.targetPlayerId); if(blk) return {error:blk};}
      if(si!==-1){const card=player.stable.splice(si,1)[0];this._placeCard(extra.targetPlayerId,card,null,null);this.addLog(`${player.name} moves ${card.emoji} ${card.name} to ${this.players[extra.targetPlayerId].name}`);}
      return done();
    }

    if (eff.type==='move_downgrade_steal_upgrade'&&eff.playerId===pid) {
      if (extra?.skip) return done();
      if(!sel.length||!extra?.targetPlayerId)return {error:'Select your Downgrade + target player'};
      const si=player.stable.findIndex(c=>c.id===sel[0]&&c.type===CARD_TYPES.DOWNGRADE);
      if(si===-1) return {error:'Select a Downgrade card in YOUR Stable to move'};
      { const bad = this._moveThenStealCheck(pid, extra.targetPlayerId, extra, null, 'upgrade'); if (bad) return bad; }
      { const blk=this._cardEntryBlocker(player.stable[si],extra.targetPlayerId); if(blk) return {error:blk}; }
      this._placeCard(extra.targetPlayerId,player.stable.splice(si,1)[0],null,null);
      if (extra.targetCardId) {
        if (!this._maybeIntercept('steal', pid, extra.targetPlayerId, extra.targetCardId, false)) this._stealCard(pid, extra.targetPlayerId, extra.targetCardId);
      }
      return done();
    }

    if (eff.type==='play_upgrade_from_hand'&&eff.playerId===pid) {
      if (extra?.skip) return eff.fromBeginning ? doneB() : done();
      if (this._hasPassive(pid, 'cannot_play_upgrades')) return { error: 'Broken Stable prevents playing Upgrades' };
      if(!sel.length)return {error:'Select an Upgrade card from hand'};
      const di=player.hand.findIndex(c=>c.id===sel[0]&&c.type===CARD_TYPES.UPGRADE);
      if(di===-1)return {error:'That isn\'t an Upgrade — select an Upgrade card from your hand'};
      if(di!==-1){const card=player.hand.splice(di,1)[0];this._placeCard(pid,card,null,null);this.addLog(`${player.name} plays ${card.emoji} ${card.name} from hand`);}
      return eff.fromBeginning ? doneB() : done();
    }

    if (eff.type==='play_basic_from_hand'&&eff.playerId===pid) {
      if (extra?.skip) return eff.fromBeginning ? doneB() : done();
      if(!sel.length)return {error:'Select a Basic Unicorn card from hand'};
      const di=player.hand.findIndex(c=>c.id===sel[0]&&c.type===CARD_TYPES.BASIC_UNICORN);
      if(di===-1)return {error:'Select a Basic Unicorn'};
      const blk = this._stableEntryBlocker(player.hand[di], pid);
      if (blk) return { error: blk };
      const card=player.hand.splice(di,1)[0];this._placeCard(pid,card,null,null);this.addLog(`${player.name} plays ${card.emoji} ${card.name} from hand`);
      return eff.fromBeginning ? doneB() : done();
    }

    if (eff.type==='take_from_nursery'&&eff.playerId===pid) {
      const finish = () => eff.fromBeginning ? doneB() : done();
      if (extra?.skip) return finish();
      // Pied Pipercorn: another player holding one in their Stable (with a card to
      // pay) may take this Baby instead. The baby stays in the Nursery throughout —
      // whoever finally resolves just pops it — so no card is ever in limbo.
      if (!eff.pipercornChecked && this.nursery.length>0) {
        const poachers = [];
        for (const o of this.playerOrder) {
          if (o===pid || !this.players[o].hand.length) continue;
          const pc = this.players[o].stable.find(c => c.effect?.type==='poach_nursery_baby' && !(IS_UNICORN(c.type) && this._unicornsNeutralized(o)));
          if (pc) poachers.push(o);
        }
        if (poachers.length) {
          this._queueEffect({ type:'pipercorn_offer', playerId:poachers[0], fromPid:pid, source:'Pied Pipercorn',
            holdersLeft:poachers.slice(1), fromBeginning:eff.fromBeginning });
          this._queueEffect({ ...eff, pipercornChecked:true });
          return finish();
        }
      }
      if(this.nursery.length>0){this._placeCard(pid,this.nursery.pop(),null,null);this.addLog(`${player.name} takes Baby from Nursery`);}
      return finish();
    }

    // Pied Pipercorn offer: discard a card, then that Baby Unicorn is yours instead.
    if (eff.type==='pipercorn_offer'&&eff.playerId===pid) {
      const finish = () => eff.fromBeginning ? doneB() : done();
      if (extra?.use) {
        if (!player.hand.length) return { error:'You need a card to discard for Pied Pipercorn' };
        // unshift, not _queueEffect: the original taker's re-queued
        // take_from_nursery is already at the queue head — the poacher's
        // payment + baby grab must run BEFORE it or the taker snatches first.
        this.pendingEffectQueue.unshift(
          { type:'discard_choice', playerId:pid, amount:1, source:'Pied Pipercorn', fromBeginning:eff.fromBeginning },
          { type:'take_from_nursery', playerId:pid, pipercornChecked:true, fromBeginning:eff.fromBeginning, source:'Pied Pipercorn' }
        );
        this.addLog(`${player.name} plays Pied Pipercorn — poaching the Baby Unicorn!`);
        return finish();
      }
      for (const nx of (eff.holdersLeft||[])) {
        if (this.players[nx] && this.players[nx].stable.some(c=>c.effect?.type==='poach_nursery_baby') && this.players[nx].hand.length) {
          // unshift so the next holder still gets a shot before the original
          // taker's re-queued take_from_nursery at the queue head.
          this.pendingEffectQueue.unshift({ type:'pipercorn_offer', playerId:nx, fromPid:eff.fromPid, source:'Pied Pipercorn', holdersLeft:(eff.holdersLeft||[]).filter(h=>h!==nx), fromBeginning:eff.fromBeginning });
          return finish();
        }
      }
      this.addLog(`${player.name} declines to poach the Baby Unicorn`);
      return finish();
    }

    // ── Batch-5 alternate-base-deck multi-clause effects ──────────────────────
    // Spring Cleaning: choose any number of players → you DISCARD that many cards,
    // then DESTROY a Unicorn in each chosen player's Stable.
    if (eff.type==='spring_cleaning_players'&&eff.playerId===pid) {
      const chosen=(Array.isArray(extra?.chosenPlayerIds)?extra.chosenPlayerIds:sel).filter(p=>this.players[p]&&p!==pid);
      if(!chosen.length)return {error:'Select at least one player'};
      const disc=Math.min(chosen.length, player.hand.length);
      if (disc>0) this._queueEffect({type:'discard_choice',playerId:pid,amount:disc,source:'Spring Cleaning'});
      for (const p of chosen) this._queueEffect({type:'choose_destroy',playerId:pid,targetType:'unicorn',onlyPlayerId:p,
        optional:!this.players[p].stable.some(c=>IS_UNICORN(c.type)&&this._isTargetableUnicorn(p,c)),source:'Spring Cleaning'});
      this.addLog(`${player.name}: Spring Cleaning — chose ${chosen.map(p=>this.players[p].name).join(', ')}`);
      return done();
    }

    // Make it Rain / Make It Snow: discard a fixed number ('all' = whole hand), draw, extra turn.
    if (eff.type==='discard_fixed_draw_extra'&&eff.playerId===pid) {
      const all = eff.amount==='all';
      const need = all ? player.hand.length : (eff.amount||1);
      const want = Math.min(need, player.hand.length);
      if (!all && sel.length < want) return {error:`Select ${want} card(s) to discard`};
      const ids = all ? player.hand.map(c=>c.id) : sel.slice(0,need);
      for (const cid of ids){ const di=player.hand.findIndex(c=>c.id===cid); if(di!==-1)this.discard.push(player.hand.splice(di,1)[0]); }
      this._drawCards(pid, eff.draw||2);
      this.extraTurns[pid]=(this.extraTurns[pid]||0)+1;
      this.addLog(`${player.name}: ${eff.source||'effect'} — discarded ${ids.length}, drew ${eff.draw||2}, takes another turn`);
      return done();
    }

    // Academicorn: move YOUR Upgrade to another player's Stable, then STEAL an Upgrade from them.
    if (eff.type==='move_upgrade_steal_upgrade'&&eff.playerId===pid) {
      if (extra?.skip && eff.optional) return done();
      if(!sel.length||!extra?.targetPlayerId||!extra?.targetCardId)return {error:'Select YOUR Upgrade, then a target Upgrade'};
      const si=player.stable.findIndex(c=>c.id===sel[0]&&c.type===CARD_TYPES.UPGRADE);
      if(si===-1)return {error:'Select an Upgrade in your own Stable'};
      if(extra.targetPlayerId===pid)return {error:"Choose ANOTHER player's Stable"};
      const tp=this.players[extra.targetPlayerId];
      const tCard=tp?.stable.find(c=>c.id===extra.targetCardId);
      if(!tCard||tCard.type!==CARD_TYPES.UPGRADE)return {error:'Select an Upgrade in the target Stable to STEAL'};
      const moved=this._liftFromStable(pid,si); this._placeCard(extra.targetPlayerId,moved,null,null);
      if (!this._maybeIntercept('steal', pid, extra.targetPlayerId, extra.targetCardId, false)) this._stealCard(pid,extra.targetPlayerId,extra.targetCardId);
      this.addLog(`${player.name}: Academicorn — gave ${moved.name} to ${tp.name}, stole ${tCard.name} back`);
      return done();
    }

    // Unicorn Abduction: shuffle a Unicorn from your Stable into the deck, then draw 1.
    if (eff.type==='shuffle_unicorn_draw'&&eff.playerId===pid) {
      if(!sel.length)return {error:'Select a Unicorn in your Stable to shuffle into the deck'};
      const si=player.stable.findIndex(c=>c.id===sel[0]&&IS_UNICORN(c.type)&&this._isTargetableUnicorn(pid,c));
      if(si===-1)return {error:'Select a targetable Unicorn in your Stable'};
      const moved=player.stable.splice(si,1)[0];
      this._onUnicornLeft(pid,moved);
      const pos=Math.floor(Math.random()*(this.deck.length+1)); this.deck.splice(pos,0,moved);
      this.addLog(`${player.name}: Unicorn Abduction — shuffled ${moved.name} into the deck, draws 1`);
      this._drawCards(pid,1);
      return eff.fromBeginning ? doneB() : done();
    }

    // Controlled Chaos: after paying the discard — DESTROY a Unicorn OR search one into your hand.
    if (eff.type==='cc_destroy_or_search'&&eff.playerId===pid) {
      const finish=()=>eff.fromBeginning?doneB():done();
      if (extra?.skip) return finish();
      if (extra?.choice==='search') {
        this._searchDeckPick(pid,{targetType:'unicorn'},true,false);
        if (eff.fromBeginning) { const q=this._stampPickFromBeginning('search_deck_pick'); if(q)q.fromBeginning=true; }
        return finish();
      }
      if (extra?.choice==='destroy') {
        this._queueEffect({type:'choose_destroy',playerId:pid,targetType:'unicorn',optional:true,source:'Controlled Chaos',fromBeginning:eff.fromBeginning});
        return finish();
      }
      return {error:'Choose DESTROY or SEARCH'};
    }

    // Unicorn Mafia: after paying the discard — SACRIFICE (own Stable) or DESTROY (any Stable).
    if (eff.type==='mafia_sac_or_destroy'&&eff.playerId===pid) {
      const finish=()=>eff.fromBeginning?doneB():done();
      if (extra?.skip) return finish();
      const {targetPlayerId,targetCardId,choice}=extra||{};
      if(!targetPlayerId||!targetCardId)return {error:'Click a card in any Stable'};
      if(choice!=='destroy'&&choice!=='sacrifice')return {error:'Choose SACRIFICE or DESTROY'};
      const tcard=this.players[targetPlayerId]?.stable.find(c=>c.id===targetCardId);
      if(!tcard)return {error:'Card not found in that Stable'};
      if (choice==='sacrifice') {
        if (targetPlayerId!==pid) return {error:'You can only SACRIFICE cards from your own Stable'};
        if (!this._maybeIntercept('destroy', pid, pid, targetCardId, false, {resumeType:'sacrifice'})) {
          this.addLog(`${player.name}: Unicorn Mafia — sacrificed ${tcard.name}`);
          this._sacrificeCard(pid,targetCardId);
        }
      } else {
        if (!this._maybeIntercept('destroy', pid, targetPlayerId, targetCardId, false)) {
          this.addLog(`${player.name}: Unicorn Mafia — destroyed ${tcard.name}`);
          this._destroyCard(targetPlayerId,targetCardId,pid);
        }
      }
      return finish();
    }

    // Parallel Universicorn: discard → may draw instead (queued by _queueEffect).
    if (eff.type==='parallel_offer'&&eff.playerId===pid) {
      const finish=()=>eff.fromBeginning?doneB():done();
      const orig=eff.orig||{};
      if (extra?.use) {
        this._drawCards(pid,1);
        this.addLog(`${player.name}: Parallel Universicorn — DREW a card instead of discarding`);
        return finish();
      }
      this._queueEffect({...orig,_puAsked:true});
      return finish();
    }

    // Trapped Chest: a would-be DRAW is offered to Chest holders first.
    if (eff.type==='trapped_chest_offer'&&eff.playerId===pid) {
      const finish=()=>eff.fromBeginning?doneB():done();
      const target=this.players[eff.targetPid];
      if (extra?.use) {
        const hi=player.hand.findIndex(c=>c.id===eff.cardId); if(hi===-1)return {error:'Trapped Chest is no longer in your hand'};
        this.discard.push(player.hand.splice(hi,1)[0]);
        if (target && target.hand.length>0) this._queueEffect({type:'discard_choice',playerId:eff.targetPid,amount:1,source:'Trapped Chest'});
        this.addLog(`${player.name} plays 📦 Trapped Chest — ${target?.name} must DISCARD a card instead of drawing`);
        return finish();
      }
      for (const nx of (eff.holdersLeft||[])) {
        const np=this.players[nx.pid];
        if (np && np.hand.some(c=>c.id===nx.cardId)) {
          this._queueEffect({type:'trapped_chest_offer',playerId:nx.pid,cardId:nx.cardId,targetPid:eff.targetPid,count:eff.count,phaseDraw:eff.phaseDraw,holdersLeft:(eff.holdersLeft||[]).filter(h=>h.pid!==nx.pid),fromBeginning:eff.fromBeginning});
          return finish();
        }
      }
      if (eff.phaseDraw) {
        this._drawCards(eff.targetPid, eff.count, true);
        this.addLog(`${this.players[eff.targetPid]?.name} drew ${eff.count}`);
        if (this._hasPassive(eff.targetPid,'discard_after_draw')) this._queueEffect({type:'discard',playerId:eff.targetPid,amount:1});
      } else {
        this._drawCards(eff.targetPid, eff.count, true);
        this.addLog(`${this.players[eff.targetPid]?.name} drew instead of playing`);
      }
      return finish();
    }

    // Unicorn of Betrayal: the destroyer may STEAL this card instead of destroying it.
    if (eff.type==='betrayal_offer'&&eff.playerId===pid) {
      const finish=()=>eff.fromBeginning?doneB():done();
      if (extra?.use) {
        const tp=this.players[eff.tPid]; const idx=tp?.stable.findIndex(c=>c.id===eff.tCid)??-1;
        if (idx!==-1) {
          const targetCard = tp.stable[idx];
          const blk = this._stealBlockReason(pid, eff.tPid, targetCard);
          if (blk) return { error: blk };
          this._stealCard(pid, eff.tPid, eff.tCid, {
            logMessage: `${player.name} accepts the Betrayal — STEALS ${targetCard.name} instead of destroying it!`
          });
        } else this.addLog(`${eff.source||'Unicorn of Betrayal'}: nothing to steal — card already gone`);
        return finish();
      }
      this._destroyCard(eff.tPid, eff.tCid, pid, false, false, { noBetrayal:true });
      return finish();
    }

    if (eff.type==='draw_per_basic_in_stable'&&eff.playerId===pid) {
      if (extra?.skip) return done();
      this._drawCards(pid,eff.amount||0); this.addLog(`${player.name} draws ${eff.amount||0}`);
      return done();
    }

    if (eff.type==='choose_opponent_pull_random'&&eff.playerId===pid) {
      if (extra?.skip) return done();
      if (!extra?.targetPlayerId) return {error: eff.lookAndTake ? "Click a player to look at their hand" : 'Click a player to pull a random card from'};
      if (extra.targetPlayerId === pid) return {error:'You must target an opponent'};
      const tp = this.players[extra.targetPlayerId];
      if (eff.lookAndTake) {   // Winged Horrorcorn: "look at another player's hand. Choose a card and add it to your hand."
        if (!tp || tp.hand.length===0) return {error:'That player has no cards in hand'};
        if (eff.unicornOnly && !tp.hand.some(c=>IS_UNICORN(c.type))) return {error:'That player has no Unicorn cards'};
        this._queueEffect({type:'look_and_take',playerId:pid,targetPlayerId:extra.targetPlayerId,revealedHand:tp.hand.map(c=>({...c})),optional:eff.optional||undefined,peekOnly:eff.peekOnly===true,unicornOnly:eff.unicornOnly===true,toDiscard:eff.toDiscard===true,sourceName:eff.sourceName,sourceType:eff.sourceType});
        return done();
      }
      if (tp && tp.hand.length>0) {
        const ri = Math.floor(Math.random()*tp.hand.length);
        player.hand.push(tp.hand.splice(ri,1)[0]);
        this.addLog(`${player.name} pulls a random card from ${tp.name}`);
        this._emitEffectEvent({ kind:'spell', label:'🃏 PULL', actorId:pid, sourceCard:this._compactCard(this._srcCard), sourcePlayerId:pid, targetPlayerId:extra.targetPlayerId });
      }
      return done();
    }

    if (eff.type==='return_one_each_stable'&&eff.playerId===pid) {
      if(!eff.remaining || eff.remaining.length===0) return done();
      if(!extra?.targetPlayerId||!extra?.targetCardId) return {error:'Click a card in a remaining stable to return it to hand'};
      if(!eff.remaining.includes(extra.targetPlayerId)) return {error:'That player has already had a card returned'};
      const tp=this.players[extra.targetPlayerId];const si=tp.stable.findIndex(c=>c.id===extra.targetCardId);
      if(si===-1)return {error:'Card not found in that stable'};
      tp.hand.push(tp.stable.splice(si,1)[0]);
      const rem=eff.remaining.filter(p=>p!==extra.targetPlayerId);
      if(rem.length>0){this.pendingEffect={...eff,remaining:rem};return {ok:true};}
      return done();
    }

    if (eff.type==='discard_two_return_all_opponents_one'&&eff.playerId===pid) {
      if(!eff.discardDone){
        if (extra?.skip) return done();
        if (player.hand.length < 2) { this.addLog(`${player.name}: not enough cards to discard — skipped`); return done(); }
        if(sel.length<2)return {error:'Select 2 cards to discard'};
        for(const cid of sel.slice(0,2)){const di=player.hand.findIndex(c=>c.id===cid);if(di!==-1)this.discard.push(player.hand.splice(di,1)[0]);}
        const targets=this.playerOrder.filter(p=>p!==pid&&this.players[p].stable.length>0);
        // Once the discard is paid, the return-to-opponents step is mandatory — drop
        // `optional` so the client's generic Skip control doesn't reappear for it.
        this.pendingEffect={type:eff.type,playerId:pid,discardDone:true,remaining:targets};return {ok:true};
      }
      if(extra?.targetPlayerId&&extra?.targetCardId&&eff.remaining){
        this._returnToHand(extra.targetPlayerId,extra.targetCardId,pid);
        const rem=eff.remaining.filter(p=>p!==extra.targetPlayerId);
        if(rem.length>0){this.pendingEffect={...eff,remaining:rem};return {ok:true};}
      }
      return done();
    }

    if (eff.type==='discard_n_others_discard_n'&&eff.playerId===pid) {
      // "DISCARD any number of cards" genuinely includes zero (the client's
      // "Discard 0" button has always sent an empty selection for this type —
      // this check was blocking it).
      const n=sel.length;for(const cid of sel){const di=player.hand.findIndex(c=>c.id===cid);if(di!==-1)this.discard.push(player.hand.splice(di,1)[0]);}
      // Each other player chooses which of their own cards to discard — queue one
      // discard_choice effect per opponent (in turn order) rather than picking randomly.
      if (n>0) {
        const others = this.playerOrder.filter(p=>p!==pid && this.players[p].hand.length>0);
        for (const p of others) this._queueEffect({ type:'discard_choice', playerId:p, amount:n, source:'Unicorn of Pestilence' });
      }
      this.addLog(`${player.name} discards ${n}, all others must discard ${n}`);return done();
    }

    if (eff.type==='discard_remove_from_game'&&eff.playerId===pid) {
      if(!eff.discardDone){if (extra?.skip) return done(); if(!sel.length)return {error:'Select a card to discard'};const di=player.hand.findIndex(c=>c.id===sel[0]);if(di!==-1)this.discard.push(player.hand.splice(di,1)[0]);this.pendingEffect={type:eff.type,playerId:pid,discardDone:true};return {ok:true};}
      if (extra?.skip && eff.optional) return done();
      if(!extra?.targetPlayerId||!extra?.targetCardId)return {error:'Select a card to remove from game'};
      const tp=this.players[extra.targetPlayerId];const si=tp.stable.findIndex(c=>c.id===extra.targetCardId);
      if(si!==-1){this.removedFromGame.push(tp.stable.splice(si,1)[0]);this.addLog(`Card removed from game`);}
      return done();
    }

    if (eff.type==='discard_n_draw_n_extra_turn'&&eff.playerId===pid) {
      // "DISCARD any number of cards" genuinely includes zero — the extra turn
      // isn't conditioned on actually discarding anything. The client's
      // "Discard 0" button has always sent an empty selection for this type —
      // this check was blocking it from ever working.
      const n=sel.length;for(const cid of sel){const di=player.hand.findIndex(c=>c.id===cid);if(di!==-1)this.discard.push(player.hand.splice(di,1)[0]);}
      if (n>0) this._drawCards(pid,n);
      this.extraTurns[pid]=(this.extraTurns[pid]||0)+1;
      this.addLog(`${player.name} discards ${n}, draws ${n}, extra turn`);return done();
    }

    if (eff.type==='sacrifice_revive_upgrade_from_discard'&&eff.playerId===pid) {
      if(!eff.sacrificeDone){
        if(!sel.length)return {error:'Select a card to sacrifice'};
        const cid = sel[0];
        const intercepted = this._maybeIntercept('destroy', pid, pid, cid, false, {resumeType:'sacrifice', thenRequeue:{...eff,sacrificeDone:true}});
        if (!intercepted) {
          const r=this._sacrificeCard(pid,cid);if(r?.error)return r;
          this.pendingEffect={...eff,sacrificeDone:true};return {ok:true};
        }
        return done();
      }
      this._discardPick(pid,{targetType:'upgrade'},false,true);   // queued; closing this effect lets it become the active prompt
      return done();
    }

    if (eff.type==='move_unicorn_any_stable_not_own'&&eff.playerId===pid) {
      const finish = () => eff.fromBeginning ? doneB() : done();
      if (extra?.skip) return finish();
      if(!sel.length||!extra?.sourcePlayerId||!extra?.targetPlayerId)return {error:'Select unicorn + source + target stable'};
      if(extra.targetPlayerId===pid)return {error:'Cannot move to own stable'};
      const sp=this.players[extra.sourcePlayerId];const si=sp.stable.findIndex(c=>c.id===sel[0]&&this._isTargetableUnicorn(extra.sourcePlayerId,c));
      if(si===-1) return {error:'Select a Unicorn (that can be targeted) in the chosen source Stable'};
      if(extra.targetPlayerId===extra.sourcePlayerId) return {error:'Move it to a DIFFERENT Stable'};
      if(si!==-1){const card=this._liftFromStable(extra.sourcePlayerId,si);this._placeCard(extra.targetPlayerId,card,null,null);this.addLog(`${player.name} moves ${card.emoji} ${card.name} to ${this.players[extra.targetPlayerId].name}`);}
      return finish();
    }

    if (eff.type==='move_own_card_pull_from_that_player'&&eff.playerId===pid) {
      if(!sel.length||!extra?.targetPlayerId)return {error:'Select a card from your stable + target player'};
      const si=player.stable.findIndex(c=>c.id===sel[0]);if(si!==-1){const card=this._liftFromStable(pid,si);this._placeCard(extra.targetPlayerId,card,null,null);}
      const tp=this.players[extra.targetPlayerId];if(tp.hand.length>0){const ri=Math.floor(Math.random()*tp.hand.length);player.hand.push(tp.hand.splice(ri,1)[0]);this.addLog(`${player.name}: Gift Receipt`);}
      return done();
    }

    if (eff.type==='fuck_marry_kill'&&eff.playerId===pid) {
      // Three steps, in the order the card's own text lists them: (1) force
      // another player to DISCARD a card — their own choice, not the actor's —
      // (2) give a card from your hand to a player, (3) destroy a Unicorn.
      if(!eff.discardStepDone){
        const opponents = this.playerOrder.filter(p=>p!==pid && this.players[p].hand.length>0);
        if (opponents.length === 0) {
          // nobody has a card to discard — skip straight to the give-a-card step
          this.pendingEffect={...eff,discardStepDone:true}; return {ok:true};
        }
        if(!extra?.targetPlayerId) return {error:'Select a player to force a discard from'};
        if(!this.players[extra.targetPlayerId] || this.players[extra.targetPlayerId].hand.length===0) return {error:'That player has no cards to discard'};
        // Queue the victim's own discard_choice, then resume THIS flow (for the
        // acting player, still mid-give/mid-destroy) once they've picked their card.
        this._queueEffect({ type:'discard_choice', playerId:extra.targetPlayerId, amount:1, source:'Fuck. Marry. Kill', resumeEffect:{...eff, discardStepDone:true} });
        return done();
      }
      if(!eff.step1Done){
        if (player.hand.length === 0) { this.pendingEffect={...eff,step1Done:true}; return {ok:true}; }
        if(!sel.length||!extra?.targetPlayerId)return {error:'Select a card to give + a target player'};
        if(extra.targetPlayerId===pid||!this.players[extra.targetPlayerId]) return {error:'Give the card to ANOTHER player'};
        const di=player.hand.findIndex(c=>c.id===sel[0]); if(di===-1) return {error:'Select a card from your hand to give'};
        this.players[extra.targetPlayerId].hand.push(player.hand.splice(di,1)[0]);
        this.pendingEffect={...eff,step1Done:true};return {ok:true};}
      if(!extra?.targetPlayerId||!extra?.targetCardId)return {error:'Now select a unicorn to destroy'};
      { const de=this._destroyTargetError(pid,extra.targetPlayerId); if(de) return {error:de};
        const tc=this.players[extra.targetPlayerId]?.stable.find(c=>c.id===extra.targetCardId);
        if(!tc||!this._isTargetableUnicorn(extra.targetPlayerId,tc)) return {error:'DESTROY a Unicorn card in another player\'s Stable'}; }
      if (!this._maybeIntercept('destroy', pid, extra.targetPlayerId, extra.targetCardId, false)) this._destroyCard(extra.targetPlayerId,extra.targetCardId,pid);
      return done();
    }

    if (eff.type==='move_self_steal_and_draw'&&eff.playerId===pid) {
      if (extra?.skip) return doneB();
      { const bad = this._moveThenStealCheck(pid, extra?.targetPlayerId, extra, eff.sourceCardId, 'unicorn'); if (bad) return bad; }
      // Step 1: Move the Bardicorn itself to the target stable
      const sourceCardId = eff.sourceCardId;
      if (sourceCardId) {
        const si = player.stable.findIndex(c=>c.id===sourceCardId);
        if (si!==-1) {
          const bardicorn = this._liftFromStable(pid,si);
          this._placeCard(extra.targetPlayerId, bardicorn, null, null);
          this.addLog(`${player.name} moves ${bardicorn.emoji} ${bardicorn.name} to ${this.players[extra.targetPlayerId].name}'s stable`);
        }
      }
      // Step 2: Draw a card (happens regardless of whether the steal below is intercepted)
      this._drawCards(pid,1);
      this.addLog(`${player.name}: Charming Bardicorn`);
      // Step 3: Steal a unicorn from that player (if chosen)
      if(extra?.targetCardId) {
        if (!this._maybeIntercept('steal', pid, extra.targetPlayerId, extra.targetCardId, false, {advance:'doneB'})) {
          this._stealCard(pid, extra.targetPlayerId, extra.targetCardId);
        }
      }
      return doneB();
    }

    // ── discard_then_draw_beginning (Claw Machine) ────────────────────────────
    if (eff.type==='discard_then_draw_beginning' && eff.playerId===pid) {
      if (!eff.discardDone) {
        if (!sel.length) {
          if (eff.optional) return eff.fromBeginning ? doneB() : done();
          return {error:'Select a card from hand to discard'};
        }
        const di = player.hand.findIndex(c=>c.id===sel[0]);
        if (di!==-1) this.discard.push(player.hand.splice(di,1)[0]);
        this._drawCards(pid, eff.draw||1);
        this.addLog(`${player.name}: discard 1, draw ${eff.draw||1}`);
        return eff.fromBeginning ? doneB() : done();
      }
    }

    // ── choose_players_draw_each (Unicorn Rainbow Princess) ───────────────────
    // "choose any number of players. DRAW cards equal to the number of chosen
    // players [you]. Each chosen player MAY draw a card [them, optionally]."
    // Previously: nobody drew the actor's own count-based draw at all, and the
    // chosen players' draws were forced instead of optional.
    if (eff.type==='choose_players_draw_each'&&eff.playerId===pid) {
      const chosen = (Array.isArray(extra?.chosenPlayerIds) ? extra.chosenPlayerIds : sel).filter(p=>this.players[p]);
      const names = chosen.map(p=>this.players[p]?.name).filter(Boolean).join(', ');
      if (chosen.length > 0) this._drawCards(pid, chosen.length);
      this.addLog(`${player.name}: Unicorn Rainbow Princess — chose ${names||'nobody'}, draws ${chosen.length}`);
      for (const p of chosen) this._queueEffect({ type:'draw_n_optional', playerId:p, amount:1, optional:true, source:'Unicorn Rainbow Princess' });
      return done();
    }

    // ── discard_unicorn_revive_unicorn_end_turn (Zombie Unicorn) ──────────────
    if (eff.type==='discard_unicorn_revive_unicorn_end_turn'&&eff.playerId===pid) {
      if (!eff.discardDone) {
        const hasUnicornInHand = player.hand.some(c=>IS_UNICORN(c.type));
        if (!hasUnicornInHand) {
          // Nothing to discard — end the turn immediately rather than stalling forever
          // on a selection that can never be satisfied.
          this._endTurnNow(); return {ok:true};
        }
        if (!sel.length) return {error:'Select a Unicorn card from hand to discard'};
        const di = player.hand.findIndex(c=>c.id===sel[0]&&IS_UNICORN(c.type));
        if (di===-1) return {error:'Select a Unicorn card to discard'};
        this.discard.push(player.hand.splice(di,1)[0]);
        const found = this._discardPick(pid,{targetType:'unicorn'},false,true,0,true);
        if (!found) {
          // No unicorns to revive — end turn immediately
          this._endTurnNow(); return {ok:true};
        }
        // Success. _discardPick (with endTurnAfter) has queued the "which Unicorn do you bring
        // back?" prompt — present it now. Resolving that pick is what ends the turn (see
        // from_discard_pick → _endTurnNow). An earlier change here wiped the queue and ended
        // the turn immediately, so the Unicorn was never actually revived.
        const pi = this.pendingEffectQueue.findIndex(e => e?.type === 'from_discard_pick');
        if (pi > 0) this.pendingEffectQueue.unshift(...this.pendingEffectQueue.splice(pi, 1));
        this.pendingEffect = null;
        if (this.pendingEffectQueue.length > 0) this.pendingEffect = this.pendingEffectQueue.shift();
        return {ok:true};
      }
      return done();
    }

    // ── Dragon's Fortune: sacrifice self, take extra turn ─────────────────────
    if (eff.type==='sacrifice_self_take_extra_turn' && eff.playerId===pid) {
      if (extra?.skip) return doneB();
      if (eff.sourceCardId && player.stable.some(c=>c.id===eff.sourceCardId)) {
        if (!this._maybeIntercept('destroy', pid, pid, eff.sourceCardId, false, {resumeType:'sacrifice', advance:'doneB'})) {
          this._sacrificeCard(pid, eff.sourceCardId);
          this.extraTurns[pid]=(this.extraTurns[pid]||0)+1;
          this.addLog(`${player.name}: Dragon's Fortune — sacrifices itself, extra turn!`);
        }
      }
      return doneB();
    }

    // ── Dragon Skies: "move a Unicorn card from YOUR Stable to the bottom of
    // the deck, then DRAW a card" — a downgrade's drawback for its OWNER, not
    // a free choice of ANY player's stable (which the card's text never says,
    // and wouldn't make sense as a downgrade penalty if it let the owner
    // dump an opponent's unicorn instead of suffering their own loss). ──
    if (eff.type==='move_unicorn_to_deck_draw' && eff.playerId===pid) {
      if (extra?.skip) return doneB();
      if (!player.stable.some(c=>this._isTargetableUnicorn(pid,c))) { this.addLog(`${player.name}: no Unicorn to move — skipped`); return doneB(); }
      if (!extra?.targetCardId) return {error:'Click a Unicorn in your own Stable to move it to the deck'};
      const si=player.stable.findIndex(c=>c.id===extra.targetCardId&&this._isTargetableUnicorn(pid,c));
      if (si===-1) return {error:'Select a Unicorn in your own Stable'};
      const c=player.stable.splice(si,1)[0];this.deck.push(c);/* BOTTOM of the deck (cards are drawn from the front) */this._drawCards(pid,1);this.addLog(`${player.name}: Dragon Skies — ${c.name} to the bottom of the deck, draws 1`);
      this._emitEffectEvent({ kind:'return', actorId:pid, sourceCard:this._compactCard(this._srcCard), sourcePlayerId:pid, targetPlayerId:pid, targetCardId:c.id, targetCard:this._compactCard(c) });
      this._onUnicornLeft(pid, c); this._fireLeavesStableTrigger(pid, c);
      return doneB();
    }

    // ── Special Delivery: take baby from nursery, skip action phase ───────────
    if (eff.type==='nursery_skip_action' && eff.playerId===pid) {
      if (extra?.skip) return doneB();
      if(this.nursery.length>0){this._placeCard(pid,this.nursery.pop(),null,null);this.addLog(`${player.name}: Special Delivery — Baby from Nursery`);}
      this.skippedActionPlayers.add(pid);
      return doneB();
    }

    // ── Force opponent discard (Bitchiest Unicorn) ────────────────────────────
    if (eff.type==='force_opponent_discard' && eff.playerId===pid) {
      if (extra?.skip) return doneB();
      if (!extra?.targetPlayerId) return {error:'Select an opponent player to force discard'};
      // The targeted player chooses which of their own card(s) to discard —
      // not a random pick. fromBeginning:true so returning from the queue
      // goes back to the acting player's Draw Phase, not ends their turn.
      this._queueEffect({ type:'discard_choice', playerId:extra.targetPlayerId, amount:eff.amount||1, source:'The Bitchiest Unicorn', fromBeginning:true });
      this.addLog(`${player.name}: The Bitchiest Unicorn — ${this.players[extra.targetPlayerId].name} must discard ${eff.amount||1}`);
      return doneB();
    }

    // ── Move self (Polyamorous Unicorn) to target stable, steal a unicorn ─────
    if (eff.type==='move_self_steal_unicorn' && eff.playerId===pid) {
      if (extra?.skip) return doneB();
      { const bad = this._moveThenStealCheck(pid, extra?.targetPlayerId, extra, eff.sourceCardId, 'unicorn'); if (bad) return bad; }
      if (eff.sourceCardId) {
        const si=player.stable.findIndex(c=>c.id===eff.sourceCardId);
        if(si!==-1){this._placeCard(extra.targetPlayerId,this._liftFromStable(pid,si),null,null);}
      }
      if(extra?.targetCardId) {
        if (!this._maybeIntercept('steal', pid, extra.targetPlayerId, extra.targetCardId, false, {advance:'doneB'})) {
          this._stealCard(pid,extra.targetPlayerId,extra.targetCardId);
        }
      }
      this.addLog(`${player.name}: Polyamorous Unicorn moves, steals`);
      return doneB();
    }

    // ── Pony Play: pull random from target, target skips draw phase ───────────
    if (eff.type==='pull_random_skip_draw' && eff.playerId===pid) {
      if (extra?.skip) return doneB();
      if (!extra?.targetPlayerId) return {error:'Select a target player'};
      if(extra.targetPlayerId===pid) return {error:'Choose ANOTHER player'};
      const tp=this.players[extra.targetPlayerId];
      if(!tp) return {error:'Invalid target player'};
      if(tp.hand.length>0){
        const ri=Math.floor(Math.random()*tp.hand.length);player.hand.push(tp.hand.splice(ri,1)[0]);this.addLog(`${player.name}: Pony Play — pulls from ${tp.name}`);
        this.skippedDrawPlayers.add(pid);   // "If you do, skip YOUR Draw phase" (only when a card was actually pulled)
      } else this.addLog(`${player.name}: Pony Play — ${tp.name} has no cards, so the Draw phase is not skipped`);
      return doneB();
    }

    // ── Temp steal basic (Naked Narwhal) ──────────────────────────────────────
    if (eff.type==='steal_basic_temp' && eff.playerId===pid) {
      if (!this._stealTargetsOfType(pid, CARD_TYPES.BASIC_UNICORN).length) { this.addLog(`${player.name}: no Basic Unicorn to steal`); return done(); }
      if (!extra?.targetPlayerId||!extra?.targetCardId) return {error:'Click a Basic Unicorn to steal temporarily'};
      const chk=this._checkStealPick(pid, extra, CARD_TYPES.BASIC_UNICORN, 'Basic Unicorn'); if (chk.error) return chk;
      const tp=this.players[extra.targetPlayerId];
      const targetCard=tp.stable.find(c=>c.id===extra.targetCardId&&c.type===CARD_TYPES.BASIC_UNICORN);
      if (targetCard) {
        // Linked to the card that stole it: it goes back ONLY when that card leaves this Stable (see _reconcileLinkedSteals).
        this._stealCard(pid, extra.targetPlayerId, targetCard.id, {
          tempFrom: extra.targetPlayerId,
          tempStealEntry: { pid, cardId: targetCard.id, returnTo: extra.targetPlayerId, sourceCardId: eff.sourceCardId },
          logMessage: `${player.name}: Naked Narwhal steals ${targetCard.name} (returns if Naked Narwhal leaves their Stable)`
        });
      }
      return done();
    }

    // ── Temp steal baby (Free Candy Unicorn) ──────────────────────────────────
    if (eff.type==='steal_baby_temp' && eff.playerId===pid) {
      if (!this._stealTargetsOfType(pid, CARD_TYPES.BABY_UNICORN).length) { this.addLog(`${player.name}: no Baby Unicorn to steal`); return done(); }
      if (!extra?.targetPlayerId||!extra?.targetCardId) return {error:'Click a Baby Unicorn to steal temporarily'};
      const chk=this._checkStealPick(pid, extra, CARD_TYPES.BABY_UNICORN, 'Baby Unicorn'); if (chk.error) return chk;
      const tp=this.players[extra.targetPlayerId];
      const targetCard=tp.stable.find(c=>c.id===extra.targetCardId&&c.type===CARD_TYPES.BABY_UNICORN);
      if (targetCard) {
        // Linked to the card that stole it: it goes back ONLY when that card leaves this Stable (see _reconcileLinkedSteals).
        this._stealCard(pid, extra.targetPlayerId, targetCard.id, {
          tempFrom: extra.targetPlayerId,
          tempStealEntry: { pid, cardId: targetCard.id, returnTo: extra.targetPlayerId, sourceCardId: eff.sourceCardId },
          logMessage: `${player.name}: Free Candy Unicorn steals ${targetCard.name} (returns if Free Candy Unicorn leaves their Stable)`
        });
      }
      return done();
    }

    // ── No Strings Attached (beginning): steal ANY unicorn, returns at end of turn ──
    if (eff.type==='steal_unicorn_temp' && eff.playerId===pid) {
      if (extra?.skip && eff.optional) { this.addLog(`${player.name} declines the temp steal`); return doneB(); }
      if (!extra?.targetPlayerId||!extra?.targetCardId) return {error:"Click a Unicorn in another player's Stable to steal until end of turn"};
      const tp=this.players[extra.targetPlayerId];
      const card=tp?.stable.find(c=>c.id===extra.targetCardId);
      if (!tp || tp===player || !card || !IS_UNICORN(card.type)) return {error:"Pick a Unicorn in ANOTHER player's Stable"};
      if (!this._isTargetableUnicorn(extra.targetPlayerId, card)) return {error:`${card.name} can't be targeted right now`};
      const blk = this._stealBlockReason(pid, extra.targetPlayerId, card);
      if (blk) return { error: blk };
      this._stealCard(pid, extra.targetPlayerId, card.id, {
        tempFrom: extra.targetPlayerId,
        tempStealEntry: { pid, cardId: card.id, returnTo: extra.targetPlayerId, endOfTurnPid: pid },
        logMessage: `${player.name}: No Strings Attached steals ${card.name} until end of turn`
      });
      return doneB();
    }

    // ── Archangel's Blessing: sacrifice Unicorn+Upgrade+Downgrade, then search ──
    if (eff.type==='archangel_blessing' && eff.playerId===pid) {
      const wantTypeForStep = eff.step==='unicorn' ? null : eff.step;
      const hasStep = player.stable.some(c => wantTypeForStep ? c.type===wantTypeForStep : this._isTargetableUnicorn(pid,c));
      if (extra?.skip && !hasStep) { this.addLog(`${player.name}: Archangel's Blessing — no ${eff.step} left to sacrifice, effect ends`); return done(); }
      if (!sel.length) return {error:`Select a ${eff.step} to sacrifice`};
      const wantType = eff.step==='unicorn' ? null : eff.step;
      const si = player.stable.findIndex(c => c.id===sel[0] && (wantType ? c.type===wantType : this._isTargetableUnicorn(pid,c)));
      if (si===-1) return {error:`Select a ${eff.step} in your Stable`};
      this._sacrificeCard(pid, sel[0]);
      const nextStep = eff.step==='unicorn' ? 'upgrade' : eff.step==='upgrade' ? 'downgrade' : null;
      if (nextStep) return this._queueEffectReplacing({type:'archangel_blessing',playerId:pid,step:nextStep,committed:true,source:eff.source});
      const uMatches = this.deck.filter(c=>IS_UNICORN(c.type));
      const upMatches = this.deck.filter(c=>c.type===CARD_TYPES.UPGRADE);
      if (!uMatches.length && !upMatches.length) { this.addLog(`${player.name}: Archangel's Blessing — deck has nothing to find`); return done(); }
      const found=[...uMatches,...upMatches];
      const ids=new Set(found.map(c=>c.id));
      this.deck=this.deck.filter(c=>!ids.has(c.id));
      this.deck=shuffle(this.deck); // "shuffle your Deck" happens as part of the search
      this._queueEffectReplacing({type:'archangel_search',playerId:pid,options:found,count:(uMatches.length?1:0)+(upMatches.length?1:0),needUnicorn:uMatches.length>0,needUpgrade:upMatches.length>0,source:eff.source});
      return {ok:true};
    }
    if (eff.type==='archangel_search' && eff.playerId===pid) {
      if (!sel.length && (eff.needUnicorn||eff.needUpgrade)) return {error:'Pick a Unicorn and/or an Upgrade to add to your Stable'};
      const picked=[...new Set(sel)].map(id=>eff.options.find(c=>c.id===id)).filter(Boolean);
      if (picked.length !== [...new Set(sel)].length) return {error:'Invalid selection'};
      if (picked.filter(c=>IS_UNICORN(c.type)).length>1 || picked.filter(c=>c.type===CARD_TYPES.UPGRADE).length>1) return {error:'Pick at most one Unicorn and one Upgrade'};
      for (const c of picked) this._placeCard(pid,c,null,null);
      const rest=eff.options.filter(c=>!picked.some(p=>p.id===c.id));
      if (rest.length) this.deck.push(...rest);
      if (picked.length) this.addLog(`${player.name}: Archangel's Blessing finds ${picked.map(c=>c.name).join(' + ')}`);
      return done();
    }

    // ── Temporal Paradox: return a card in ANY Stable to owner's hand, draw 1 ──
    if (eff.type==='return_card_draw_one' && eff.playerId===pid) {
      if (!extra?.targetPlayerId||!extra?.targetCardId) return {error:"Click a card in any Stable to return to its owner's hand"};
      const tp=this.players[extra.targetPlayerId];
      if (!tp?.stable.some(c=>c.id===extra.targetCardId)) return {error:'Card not found in that Stable'};
      this._returnToHand(extra.targetPlayerId,extra.targetCardId,pid);
      this._drawCards(pid,1);
      this.addLog(`${player.name}: Temporal Paradox — card returned, draws 1`);
      return done();
    }

    // ── Nightmare Pact (enter): choose which card type the pact fetches ────────
    if (eff.type==='nightmare_pact_choose' && eff.playerId===pid) {
      const choice = sel[0] || extra?.choice;
      if (!['unicorn','upgrade','downgrade'].includes(choice)) return {error:'Choose Unicorn, Upgrade or Downgrade'};
      if (!this._nightmarePact) this._nightmarePact={};
      this._nightmarePact[pid]=choice;
      this.addLog(`${player.name}: Nightmare Pact — will fetch ${choice}s from the discard pile`);
      return done();
    }

    // ── Sex, Drugs, and Unicorns: victim discards 3 OR sacrifices a Unicorn ───
    if (eff.type==='sd_unicorns' && eff.playerId===pid) {
      const asSacrifice = sel.length && player.stable.some(c=>c.id===sel[0]&&this._isTargetableUnicorn(pid,c));
      if (asSacrifice) {
        this._sacrificeCard(pid,sel[0]);
        this.addLog(`${player.name}: Sex, Drugs, and Unicorns — sacrifices a Unicorn`);
        return done();
      }
      const need = Math.min(3, player.hand.length);
      if (player.hand.length>=3) {
        if (sel.length<3) return {error:'Discard 3 cards or sacrifice a Unicorn'};
        for (const cid of sel.slice(0,3)) { const i=player.hand.findIndex(c=>c.id===cid); if(i!==-1)this.discard.push(player.hand.splice(i,1)[0]); }
        this.addLog(`${player.name}: Sex, Drugs, and Unicorns — discards 3 cards`);
        return done();
      }
      if (player.stable.some(c=>this._isTargetableUnicorn(pid,c))) return {error:'You must sacrifice a Unicorn (not enough cards to discard 3)'};
      for (const cid of sel) { const i=player.hand.findIndex(c=>c.id===cid); if(i!==-1)this.discard.push(player.hand.splice(i,1)[0]); }
      this.addLog(`${player.name}: Sex, Drugs, and Unicorns — discards what they can`);
      return done();
    }

    // ── Ancient Ritual: sacrifice unicorn, draw 3 ─────────────────────────────
    if (eff.type==='sacrifice_unicorn_draw_three' && eff.playerId===pid) {
      if (extra?.skip) return doneB();
      if (!sel.length) return {error:'Select a unicorn to sacrifice'};
      const si=player.stable.findIndex(c=>c.id===sel[0]&&this._isTargetableUnicorn(pid,c));
      if(si===-1) return {error:'Select a Unicorn'};
      const cid = sel[0];
      if (!this._maybeIntercept('destroy', pid, pid, cid, false, {resumeType:'sacrifice', advance:'doneB', thenDraw:3})) {
        this._sacrificeCard(pid,cid); this._drawCards(pid,3);
        this.addLog(`${player.name}: Ancient Ritual — sacrifice, draw 3`);
      }
      return doneB();
    }

    // ── Pit Covered in Leaves: sacrifice self (upgrade), steal a unicorn ──────
    // ── Shark With a Horn: "you may SACRIFICE this card, then DESTROY a Unicorn
    // card." Single up-front decision — decline before anything happens; once
    // committed, the sacrifice happens and a mandatory choose_destroy follows. ──
    if (eff.type==='sacrifice_self_destroy_unicorn' && eff.playerId===pid) {
      if (extra?.skip) return done();
      if (eff.sourceCardId && player.stable.some(c=>c.id===eff.sourceCardId)) {
        const intercepted = this._maybeIntercept('destroy', pid, pid, eff.sourceCardId, false, {
          resumeType:'sacrifice', thenRequeue:{type:'choose_destroy',playerId:pid,targetType:'unicorn'}
        });
        if (intercepted) return done(); // safe: pops queue, surfaces the intercept_offer
        this._sacrificeCard(pid, eff.sourceCardId);
        this.addLog(`${player.name}: Shark With a Horn — sacrifices itself`);
      }
      this.pendingEffect = {type:'choose_destroy', playerId:pid, targetType:'unicorn'};
      return {ok:true};
    }

    // ── Stowaway Unicorn: "you may DRAW a card and reveal it..." — confirm/skip
    // before drawing, so a bad Downgrade can't be forced into the stable. ──
    if (eff.type==='draw_reveal_if_unicorn_upgrade_downgrade_into_stable' && eff.playerId===pid) {
      if (extra?.skip) return done();
      const drawn = this.deck.shift();
      if (drawn) {
        if ([CARD_TYPES.BASIC_UNICORN,CARD_TYPES.MAGICAL_UNICORN,CARD_TYPES.BABY_UNICORN,CARD_TYPES.UPGRADE,CARD_TYPES.DOWNGRADE].includes(drawn.type)) {
          this._placeCard(pid,drawn,null,null); this.addLog(`${player.name} places ${drawn.emoji} ${drawn.name} in stable`);
        } else { player.hand.push(drawn); this.addLog(`${player.name} draws ${drawn.emoji} ${drawn.name}`); }
      }
      return done();
    }

    // ── Dragon Turtle Unicorn / Paranormal Affection: "you may DRAW a card"
    // — confirm/skip before drawing, since a forced draw can force a
    // hand-limit discard the player never agreed to. ──
    if (eff.type==='draw_n_optional' && eff.playerId===pid) {
      const finish = () => eff.fromBeginning ? doneB() : done();
      if (extra?.skip) return finish();
      // Jack the Reapercorn: "you may draw a card. If that card is a Neigh
      // card, you may reveal it and draw a second card." Both draws are
      // optional — reuses this same prompt twice rather than a bespoke effect
      // type, so it gets the normal Draw/Skip UI for free.
      if (eff.revealIfNeighBonus) {
        const drawn = this.deck.shift();
        if (drawn) {
          player.hand.push(drawn);
          this.addLog(`${player.name} draws ${drawn.name}`);
          if (drawn.effect?.type===EFFECTS.NEIGH || drawn.effect?.type==='neigh_remove_from_game') {
            this._queueEffect({ type:'draw_n_optional', playerId:pid, amount:1, optional:true, fromBeginning:eff.fromBeginning, source:eff.source });
          }
        }
        return finish();
      }
      this._drawCards(pid, eff.amount||1);
      this.addLog(`${player.name} draws ${eff.amount||1}`);
      // Unicorn of Charity: "If you do, each other player may DRAW a card."
      if (eff.thenOthersDraw) {
        for (const p of this.playerOrder) if (p!==pid) this._queueEffect({ type:'draw_n_optional', playerId:p, amount:1, optional:true, fromBeginning:true, source:'Unicorn of Charity' });
      }
      return finish();
    }

    if (eff.type==='sacrifice_self_steal_unicorn' && eff.playerId===pid) {
      if (extra?.skip) return doneB();
      if (!eff.sacrificeDone) {
        if (eff.sourceCardId && player.stable.some(c=>c.id===eff.sourceCardId)) {
          const intercepted = this._maybeIntercept('destroy', pid, pid, eff.sourceCardId, false, {
            resumeType:'sacrifice', advance:'doneB', thenRequeue:{...eff,sacrificeDone:true}
          });
          if (intercepted) return doneB(); // safe: pops queue, surfaces the intercept_offer
          this._sacrificeCard(pid, eff.sourceCardId);
          this.addLog(`${player.name}: Pit — sacrifices itself`);
        }
        this.pendingEffect={...eff,sacrificeDone:true}; return {ok:true};
      }
      if(!extra?.targetPlayerId||!extra?.targetCardId) return {error:'Click a unicorn to STEAL'};
      if (!this._maybeIntercept('steal', pid, extra.targetPlayerId, extra.targetCardId, false, {advance:'doneB'})) {
        this._stealCard(pid,extra.targetPlayerId,extra.targetCardId);
      }
      return doneB();
    }

    // ── Royal Hooves: pull random from target instead of drawing ──────────────
    if (eff.type==='pull_random_instead_of_draw' && eff.playerId===pid) {
      if (extra?.skip) return doneB();
      if (!extra?.targetPlayerId) return {error:'Select a target player to pull from'};
      const tp=this.players[extra.targetPlayerId];
      if(tp.hand.length>0){const ri=Math.floor(Math.random()*tp.hand.length);player.hand.push(tp.hand.splice(ri,1)[0]);this.addLog(`${player.name}: Royal Hooves pulls from ${tp.name}`);}
      // Skip the draw phase for current player
      this.skippedDrawPlayers.add(pid);
      return doneB();
    }

    // ── Vagabond Unicorn: discard 1, pull random from opponent ────────────────
    if (eff.type==='discard_pull_random_from_opponent' && eff.playerId===pid) {
      if (extra?.skip) return doneB();
      if (!eff.discardDone) {
        if (!sel.length) return {error:'Select a card to discard'};
        const di=player.hand.findIndex(c=>c.id===sel[0]); if(di!==-1)this.discard.push(player.hand.splice(di,1)[0]);
        this.pendingEffect={...eff,discardDone:true}; return {ok:true};
      }
      if (!extra?.targetPlayerId) return {error:'Select a target player to pull from'};
      const tp=this.players[extra.targetPlayerId];
      if(tp.hand.length>0){const ri=Math.floor(Math.random()*tp.hand.length);player.hand.push(tp.hand.splice(ri,1)[0]);this.addLog(`${player.name}: Vagabond Unicorn pulls from ${tp.name}`);}
      return doneB();
    }

    // ── Survivalist Unicorn: discard 1, sacrifice opponent's downgrade ─────────
    if (eff.type==='discard_then_sacrifice_downgrade' && eff.playerId===pid) {
      if (extra?.skip) return doneB();
      if (!eff.discardDone) {
        if (!sel.length) return {error:'Select a card to discard'};
        const di=player.hand.findIndex(c=>c.id===sel[0]); if(di!==-1)this.discard.push(player.hand.splice(di,1)[0]);
        this.pendingEffect={...eff,discardDone:true}; return {ok:true};
      }
      if (!extra?.targetPlayerId||!extra?.targetCardId) return {error:'Click a Downgrade in any stable to sacrifice'};
      const tp=this.players[extra.targetPlayerId];
      const si=tp ? tp.stable.findIndex(c=>c.id===extra.targetCardId&&c.type===CARD_TYPES.DOWNGRADE) : -1;
      if(extra.targetPlayerId!==pid)return {error:'SACRIFICE only works on a Downgrade in YOUR OWN Stable'};
      if(si===-1)return {error:'That isn\'t a Downgrade — click a Downgrade card in your Stable to sacrifice it'};
      if(si!==-1){
        if (!this._maybeIntercept('destroy', pid, extra.targetPlayerId, extra.targetCardId, false, {resumeType:'sacrifice', advance:'doneB'})) {
          this._sacrificeCard(extra.targetPlayerId,extra.targetCardId);
          this.addLog(`${player.name}: Survivalist — sacrifices ${tp.name}'s downgrade`);
        }
      }
      return doneB();
    }

    // ── Adventures choice cards ────────────────────────────────────────────────
    if (eff.type==='choice_steal_baby_or_revive_basic' && eff.playerId===pid) {
      if (extra?.skip) return done();
      if (extra?.choice==='a') { // steal baby
        if(!extra?.targetPlayerId||!extra?.targetCardId) return {error:'Click a Baby Unicorn to steal'};
        const chk=this._checkStealPick(pid, extra, CARD_TYPES.BABY_UNICORN, 'Baby Unicorn'); if (chk.error) return chk;
        if (!this._maybeIntercept('steal', pid, extra.targetPlayerId, extra.targetCardId, false)) {
          this._stealCard(pid,extra.targetPlayerId,extra.targetCardId);
        }
      } else if (extra?.choice==='b') { // revive basic from discard
        this._discardPick(pid,{targetType:'basic'},false,true);
        return done();
      } else return {error:'Choose: [a] Steal Baby Unicorn  or  [b] Revive Basic from discard'};
      return done();
    }

    if (eff.type==='choice_discard_hand_draw3_or_trade_hands' && eff.playerId===pid) {
      if (extra?.skip) return done();
      if (extra?.choice==='a') { // discard hand, draw 3
        this.discard.push(...player.hand); player.hand=[]; this._drawCards(pid,3);
        this.addLog(`${player.name}: Hornswoggler — discard hand, draw 3`);
      } else if (extra?.choice==='b') { // trade hands with target
        if(!extra?.targetPlayerId) return {error:'Choose a player to trade hands with'};
        const tp=this.players[extra.targetPlayerId];
        [player.hand,tp.hand]=[tp.hand,player.hand];
        this.addLog(`${player.name}: Hornswoggler — trade hands with ${tp.name}`);
      } else return {error:'Choose: [a] Discard hand draw 3  or  [b] Trade hands with a player'};
      return done();
    }

    if (eff.type==='choice_steal_upgrade_or_move_downgrade' && eff.playerId===pid) {
      if (extra?.skip) return done();
      if (extra?.choice==='a') { // steal an upgrade
        if(!extra?.targetPlayerId||!extra?.targetCardId) return {error:'Click an Upgrade to steal'};
        const tp=this.players[extra.targetPlayerId];
        if(!tp?.stable.some(c=>c.id===extra.targetCardId&&c.type===CARD_TYPES.UPGRADE)) return {error:'That isn\'t an Upgrade — click an Upgrade card in any Stable to steal it'};
        if(tp.stable.some(c=>c.id===extra.targetCardId&&c.type===CARD_TYPES.UPGRADE)){
          if (!this._maybeIntercept('steal', pid, extra.targetPlayerId, extra.targetCardId, false)) {
            this._stealCard(pid,extra.targetPlayerId,extra.targetCardId);
          }
        }
      } else if (extra?.choice==='b') { // move downgrade
        if(!sel.length||!extra?.targetPlayerId) return {error:'Select your downgrade + target player'};
        const si=player.stable.findIndex(c=>c.id===sel[0]&&c.type===CARD_TYPES.DOWNGRADE);
        if(si!==-1){const blk=this._cardEntryBlocker(player.stable[si],extra.targetPlayerId); if(blk) return {error:blk};}
        if(si!==-1){const card=player.stable.splice(si,1)[0];this._placeCard(extra.targetPlayerId,card,null,null);this.addLog(`${player.name}: Pillaging Pirate — moves ${card.emoji} ${card.name}`);}
      } else return {error:'Choose: [a] Steal an Upgrade  or  [b] Move a Downgrade to opponent'};
      return done();
    }

    if (eff.type==='choice_force_all_discard_or_draw' && eff.playerId===pid) {
      if (extra?.skip) return done();
      if (extra?.choice==='a') { // each opponent chooses their own card to discard
        const opponents = this.playerOrder.filter(p=>p!==pid && this.players[p].hand.length>0);
        for (const p of opponents) this._queueEffect({ type:'discard_choice', playerId:p, amount:1, source:'Salty Seadogicorn' });
        this.addLog(`${player.name}: Salty Seadogicorn — all opponents must discard 1`);
      } else if (extra?.choice==='b') { // all players draw
        for(const p of this.playerOrder)this._drawCards(p,1);
        this.addLog(`${player.name}: Salty Seadogicorn — all players draw 1`);
      } else return {error:'Choose: [a] Force all opponents to discard 1  or  [b] All players draw 1'};
      return done();
    }

    if (eff.type==='choice_sacrifice_destroy_or_revive_from_discard' && eff.playerId===pid) {
      if (extra?.choice==='a') { // sacrifice then destroy
        this._queueEffect({type:'sacrifice_then_destroy_one',playerId:pid});
        return done();
      } else if (extra?.choice==='b') { // revive from discard
        this._discardPick(pid,{targetType:'stable_card'},false,true);   // "Bring a CARD from the discard pile into your Stable"
        return done();
      }
      return {error:'Choose: [a] Sacrifice a card then destroy a card  or  [b] Bring a card from the discard pile into your Stable'};
    }

    if (eff.type==='choice_draw3_discard1_or_add_from_discard' && eff.playerId===pid) {
      if (extra?.choice==='a') { // draw 3, discard 1
        this._drawCards(pid,3); this._queueEffect({type:'discard',playerId:pid,amount:1});
        return done();
      } else if (extra?.choice==='b') { // add card from discard to hand
        this._discardPick(pid,{},true,false);
        return done();
      }
      return {error:'Choose: [a] Draw 3 then discard 1  or  [b] Take a card from discard to hand'};
    }

    if (eff.type==='choice_discard3_extra_turn_or_move_steal_unicorn' && eff.playerId===pid) {
      if (extra?.choice==='a') { // discard 3, take extra turn
        this._queueEffect({type:'discard_for_extra_turn',playerId:pid,amount:3});   // DISCARD 3, then take another turn (no draw)
        return done();
      } else if (extra?.choice==='b') { // move own unicorn, steal one
        this._queueEffect({type:'move_own_unicorn_steal_unicorn',playerId:pid});
        return done();
      }
      return {error:'Choose: [a] Discard 3 take extra turn  or  [b] Move unicorn to opponent, steal one'};
    }

    if (eff.type==='discard_for_extra_turn' && eff.playerId===pid) {
      const n=eff.amount||3;
      if(sel.length<Math.min(n,player.hand.length))return {error:`Select ${n} cards to discard`};
      for(const cid of sel.slice(0,n)){const di=player.hand.findIndex(c=>c.id===cid);if(di!==-1)this.discard.push(player.hand.splice(di,1)[0]);}
      this.extraTurns[pid]=(this.extraTurns[pid]||0)+1;
      this.addLog(`${player.name}: Mysterious Compass — discards ${Math.min(sel.length,n)}, extra turn`);
      return done();
    }

    if (eff.type==='choice_reveal_all_hands_or_take_from_all' && eff.playerId===pid) {
      if (extra?.choice==='a') { // reveal all hands (already provided in effect)
        this.addLog(`${player.name}: Silver Tongue — all hands revealed`);
        return done();
      } else if (extra?.choice==='b') { // each other player GIVES you a card of THEIR choice
        for(const p of this.playerOrder){
          if(p!==pid&&this.players[p].hand.length>0) this._queueEffect({type:'target_discard',playerId:p,giveTo:pid,source:'Silver Tongue'});
        }
        this.addLog(`${player.name}: Silver Tongue — each other player must give a card`);
        return done();
      }
      return {error:'Choose: [a] Reveal all hands  or  [b] Take 1 card from each opponent'};
    }

    if (eff.type==='choice_revive_unicorn_or_two_unicorns_to_hand' && eff.playerId===pid) {
      if (extra?.choice==='a') { // revive unicorn from discard into stable
        this._discardPick(pid,{targetType:'unicorn'},false,true);
        return done();
      } else if (extra?.choice==='b') { // return 2 unicorns from discard to hand
        this._discardPick(pid,{targetType:'unicorn'},true,false,0,false,2);   // the player CHOOSES which 2
        return done();
      }
      return {error:'Choose: [a] Revive unicorn into stable  or  [b] Return 2 unicorns from discard to hand'};
    }

    // ── Poltergeist Swipe: skip draw phase, pull random from target ───────────
    if (eff.type==='skip_draw_pull_random' && eff.playerId===pid) {
      if (extra?.skip) return doneB();
      if (!extra?.targetPlayerId) return {error:'Select a target player to pull from'};
      const tp=this.players[extra.targetPlayerId];
      if(tp.hand.length>0){const ri=Math.floor(Math.random()*tp.hand.length);player.hand.push(tp.hand.splice(ri,1)[0]);this.addLog(`${player.name}: Poltergeist Swipe pulls from ${tp.name}`);}
      this.skippedDrawPlayers.add(pid); // skip own draw phase
      return doneB();
    }

    // ── Strange Craft Project: "you may DISCARD 3 cards, then remove a card
    // in ANY PLAYER'S STABLE from the game" — this was removing a card from
    // the DISCARD PILE instead, a completely different (and far less
    // impactful) target zone than the card's actual text. ─────────────────
    if (eff.type==='discard_three_remove_from_game' && eff.playerId===pid) {
      if (extra?.skip) return doneB();
      if (!eff.discardDone) {
        if (sel.length<Math.min(3,player.hand.length)) return {error:'Select 3 cards to discard'};
        for(const cid of sel.slice(0,3)){const di=player.hand.findIndex(c=>c.id===cid);if(di!==-1)this.discard.push(player.hand.splice(di,1)[0]);}
        this.pendingEffect={...eff,discardDone:true}; return {ok:true};
      }
      if(!extra?.targetPlayerId||!extra?.targetCardId) return {error:"Click a card in any player's Stable to remove from the game"};
      const tp=this.players[extra.targetPlayerId];
      if (!tp) return {error:'Invalid target player'};
      if (!this._maybeIntercept('destroy', pid, extra.targetPlayerId, extra.targetCardId, false, {advance:'doneB'})) {
        const si=tp.stable.findIndex(c=>c.id===extra.targetCardId);
        if(si!==-1){
          const c=tp.stable.splice(si,1)[0];
          this.removedFromGame.push(c);
          this.addLog(`${player.name}: Strange Craft Project — ${c.name} removed from the game`);
        }
      }
      return doneB();
    }

    // ── Nightmare: Buried Alive ───────────────────────────────────────────────
    // Ghost Guide: "you may DRAW a card and reveal it. If it is an Upgrade or
    // Downgrade card, bring it into your Stable." (otherwise it just stays in
    // hand, per the implementation's existing — and reasonable — reading of
    // an unstated case). Beginning-phase trigger: doneB(), not done().
    if (eff.type==='draw_reveal_if_upgrade_downgrade_into_stable' && eff.playerId===pid) {
      if (extra?.skip) return doneB();
      const drawn=this.deck.shift();
      if(drawn){
        if(drawn.type===CARD_TYPES.UPGRADE||drawn.type===CARD_TYPES.DOWNGRADE){
          this._placeCard(pid,drawn,null,null); this.addLog(`${player.name}: Ghost Guide → ${drawn.name} into stable`);
        } else { player.hand.push(drawn); this.addLog(`${player.name}: Ghost Guide → ${drawn.name} to hand`); }
      }
      return doneB();
    }

    if (eff.type==='sacrifice_unicorn_or_self_return' && eff.playerId===pid) {
      if (extra?.skip) return doneB();
      if (!eff.choiceMade) {
        if (extra?.choice==='a') { // sacrifice a unicorn
          if (!sel.length) return {error:'Select a unicorn to sacrifice'};
          const si=player.stable.findIndex(c=>c.id===sel[0]&&this._isTargetableUnicorn(pid,c));
          if(si===-1) return {error:'Select a Unicorn'};
          if (!this._maybeIntercept('destroy', pid, pid, sel[0], false, {resumeType:'sacrifice', advance:'doneB'})) {
            this._sacrificeCard(pid,sel[0]);
            this.addLog(`${player.name}: Buried Alive — sacrifices unicorn`);
          }
          return doneB();
        } else if (extra?.choice==='b') { // sacrifice itself (the downgrade), then return a card from discard
          if (eff.sourceCardId && player.stable.some(c=>c.id===eff.sourceCardId)) {
            const intercepted = this._maybeIntercept('destroy', pid, pid, eff.sourceCardId, false, {
              resumeType:'sacrifice', advance:'doneB',
              thenRequeue:{ type:'buried_alive_return_from_discard', playerId:pid }
            });
            if (intercepted) return doneB();
            this._sacrificeCard(pid, eff.sourceCardId);
            this.addLog(`${player.name}: Buried Alive sacrifices itself`);
          }
          this._discardPick(pid,{},true,false);
          return doneB();
        }
        return {error:'Choose: [a] Sacrifice a unicorn  or  [b] Sacrifice Buried Alive, return card from discard'};
      }
    }

    // Buried Alive choice b, resumed after a declined intercept on its own self-sacrifice
    if (eff.type==='buried_alive_return_from_discard' && eff.playerId===pid) {
      this._discardPick(pid,{},true,false);
      return doneB();
    }

    // ── Critical Hit: on_magic_play — optionally sacrifice to replay last magic ─
    if (eff.type==='critical_hit_optional' && eff.playerId===pid) {
      if (extra?.skip) return done();
      // Find Critical Hit upgrade in stable
      const ch = player.stable.find(c => c.effect?.type==='sacrifice_self_replay_magic');
      if (!ch) return done();
      // "return THE Magic card to your hand" — the one that was just played, not whatever Magic card happens to be on top of
      // the discard pile (its own effect may have discarded others, e.g. Good Deal's discard step).
      const playedIdx = eff.magicCardId ? this.discard.findIndex(c => c.id===eff.magicCardId)
                                        : this.discard.map(c=>c.type).lastIndexOf(CARD_TYPES.MAGIC);
      if (playedIdx === -1) return done();
      const lastMagicIdx = this.discard.length - 1 - playedIdx;
      // Check intercept BEFORE touching the discard pile, so a grabbed Critical Hit leaves
      // the pending magic card untouched (the whole replay never happens if its cost is intercepted).
      if (this._maybeIntercept('destroy', pid, pid, ch.id, false)) return done();
      const absIdx = this.discard.length - 1 - lastMagicIdx;
      const lastMagic = this.discard.splice(absIdx, 1)[0];
      // Sacrifice Critical Hit
      this._sacrificeCard(pid, ch.id);
      this.addLog(`${player.name}: Critical Hit — sacrifices itself to replay ${lastMagic.name}`);
      this.discard.push(lastMagic);
      return this._executeMagic(pid, lastMagic, null, null) || done();
    }

    // ── Unicorn Survival Kit: already handled in shield chain ─────────────────
    if (eff.type==='discard_two_instead' && eff.playerId===pid) { return done(); }

    // ── Angel Unicorn: sacrifice itself (beginning), revive unicorn from discard ─
    if (eff.type==='sacrifice_self_revive_unicorn' && eff.playerId===pid) {
      if (extra?.skip) return doneB();
      if (!eff.sacrificeDone && eff.sourceCardId && player.stable.some(c=>c.id===eff.sourceCardId)) {
        const intercepted = this._maybeIntercept('destroy', pid, pid, eff.sourceCardId, false, {
          resumeType:'sacrifice', advance:'doneB',
          thenRequeue:{...eff, sacrificeDone:true}
        });
        if (intercepted) return doneB();
        this._sacrificeCard(pid, eff.sourceCardId);
        this.addLog(`${player.name}: Angel Unicorn — sacrifices itself`);
      }
      const unis=this.discard.filter(c=>IS_UNICORN(c.type));
      if(unis.length===0) return doneB();
      const unisIds = new Set(unis.map(c=>c.id));
      this.discard = this.discard.filter(c=>!unisIds.has(c.id));
      this.pendingEffect={...eff,sacrificeDone:true,options:unis};
      this._queueEffect({type:'from_discard_pick',playerId:pid,options:unis,intoStable:true,targetType:'unicorn',fromBeginning:eff.fromBeginning});
      return doneB();
    }

    // ── Bungee Jumping Unicorn: on leave — sacrifice downgrade or return to hand
    if (eff.type==='choice_sacrifice_downgrade_or_return_hand' && eff.playerId===pid) {
      if (extra?.skip) return done();
      if (extra?.choice==='a') { // sacrifice a downgrade
        if(!extra?.targetCardId) return {error:'Click a Downgrade in your stable to sacrifice'};
        const si=player.stable.findIndex(c=>c.id===extra.targetCardId&&c.type===CARD_TYPES.DOWNGRADE);
        if(si===-1) return {error:'That isn\'t a Downgrade in your Stable — click one of your Downgrade cards'};
        if(si!==-1){
          if (!this._maybeIntercept('destroy', pid, pid, extra.targetCardId, false, {resumeType:'sacrifice'})) {
            this._sacrificeCard(pid,extra.targetCardId);
            this.addLog(`${player.name}: Bungee — sacrifices downgrade`);
          }
        }
      } else if (extra?.choice==='b') { // "Return THIS card to your hand" — the Bungee Jumping Unicorn itself, now in the discard pile
        const di=this.discard.findIndex(c=>c.id===eff.sourceCardId);
        if(di!==-1){player.hand.push(this.discard.splice(di,1)[0]);this.addLog(`${player.name}: Bungee Jumping Unicorn returns to their hand`);}
      } else return {error:'Choose: [a] Sacrifice a Downgrade  or  [b] Return this card to your hand'};
      return done();
    }

    // ── First Mer-mate Unicorn: on leave — draw 2 or play basic from hand ─────
    if (eff.type==='choice_draw_two_or_play_basic' && eff.playerId===pid) {
      if (extra?.skip) return done();
      if (extra?.choice==='a') { // draw 2
        this._drawCards(pid,2); this.addLog(`${player.name}: First Mer-mate — draws 2`);
      } else if (extra?.choice==='b') { // play a basic unicorn from hand free
        if(!sel.length) return {error:'Select a Basic Unicorn from your hand'};
        const di=player.hand.findIndex(c=>c.id===sel[0]&&c.type===CARD_TYPES.BASIC_UNICORN);
        if(di===-1) return {error:'Select a Basic Unicorn'};
        const blk = this._stableEntryBlocker(player.hand[di], pid);
        if (blk) return { error: blk };
        const basic=player.hand.splice(di,1)[0]; this._placeCard(pid,basic,null,null);
        this.addLog(`${player.name}: First Mer-mate — plays ${basic.emoji} ${basic.name} free`);
      } else return {error:'Choose: [a] Draw 2 cards  or  [b] Play a Basic Unicorn from hand'};
      return done();
    }

    // ── Unicorn Survival Kit: on_sac_or_destroy — discard 2 instead ──────────
    // (This is a shield passive checked in _sacrificeCard/_destroyCard; resolve_effect not needed)
    // But if somehow queued, skip it.
    if (eff.type==='discard_two_instead' && eff.playerId===pid) { return done(); }

    // ── choose_opponent_discard: current player picks who must discard (Annoying Flying Unicorn) ─
    if (eff.type==='choose_opponent_discard' && eff.playerId===pid) {
      if (extra?.skip) return done();
      if (!extra?.targetPlayerId) return {error:'Click a player to force them to discard'};
      if (extra.targetPlayerId === pid) return {error:'You must target an opponent'};
      if (!this.players[extra.targetPlayerId]) return {error:'Invalid target player'};
      // Queue target_discard for the chosen opponent — will fire after this resolves
      this._queueEffect({type:'target_discard',playerId:extra.targetPlayerId,amount:eff.amount||1,source:eff.source});
      return done();
    }

    return {error:'Cannot resolve that effect right now'};
  }

  _drawCards(pid, count, phaseDraw=false) {
    if (count>0 && !phaseDraw && this.players[pid] && this._hasPassive(pid,'discard_after_draw')) this._queueEffect({type:'discard',playerId:pid,amount:1,source:'Extremely Small Backpack'});   // "Each time you DRAW any number of cards, DISCARD a card"
    for (let i=0;i<count;i++) {
      if(this.deck.length===0){if(this.discard.length===0)return;this.deck=shuffle(this.discard);this.discard=[];this.addLog('Deck reshuffled');}
      if(this.deck.length>0)this.players[pid].hand.push(this.deck.shift());
    }
  }

  // ══ Reactions & replacement effects ═══════════════════════════════════════
  // Everything below used to be copy-pasted into _sacrificeCard, _destroyCard,
  // _stealCard, _placeCard and the play path (about twenty inline
  // _discardRandom calls between them). "DISCARD a card" with no "at random"
  // wording is the AFFECTED PLAYER'S choice — and these fire in the middle of
  // other effects, so they are always QUEUED (never resolved inline), marked
  // `reactive` so a turn-ending card (Rhinocorn, Zombie Unicorn, ...) still lets
  // them finish before the turn passes (see _endTurnNow).

  // Queue "<source> makes <pid> discard N cards (their choice)".
  _reactiveDiscard(pid, amount, source) {
    const p = this.players[pid];
    if (!p || p.hand.length === 0) return;
    this._queueEffect({ type:'discard_choice', playerId:pid, amount, source, reactive:true,
                        fromBeginning: this.phase === PHASES.BEGINNING });
    this.addLog(`${p.name}: ${source} — must discard ${amount}`);
  }

  // Name of the card providing a passive, for log lines/prompts.
  _passiveSource(pid, type, fallback) {
    return this._getPassives(pid).find(p => p.type === type)?.sourceCard?.name || fallback;
  }

  // A Unicorn card entered `pid`'s Stable (played, placed from deck/discard,
  // stolen, intercepted...). Barbed Wire, Tiny Stable, Gingerbread Stable.
  _onUnicornEntered(pid, card) {
    if (!card || !IS_UNICORN(card.type)) return;
    if (this._hasPassive(pid,'on_unicorn_enter_or_leave'))
      this._reactiveDiscard(pid, 1, this._passiveSource(pid,'on_unicorn_enter_or_leave','Barbed Wire'));
    if (this._hasPassive(pid,'tiny_stable_limit')) {
      const limit = this._getPassives(pid).find(p=>p.type==='tiny_stable_limit')?.limit||5;
      if (this._unicornCount(pid) > limit) this._queueEffect({ type:'sacrifice_unicorn_tiny_stable', playerId:pid, reactive:true });
    }
    // Gingerbread Stable: "you MAY draw a card"
    if (this._hasPassive(pid,'on_unicorn_enter'))
      this._queueEffect({ type:'draw_n_optional', playerId:pid, amount:1, optional:true, reactive:true,
                          source:this._passiveSource(pid,'on_unicorn_enter','Gingerbread Stable') });
  }

  // A Unicorn card left `pid`'s Stable by any route (sacrificed, destroyed,
  // stolen, returned to hand, moved). Barbed Wire.
  // "When this card LEAVES your Stable ..." (Dragon Unicorn) fires on EVERY way out — returned to hand, stolen, moved
  // (sacrifice/destroy fire it in their own paths). `card` has already been removed from `pid`'s Stable.
  _fireLeavesStableTrigger(pid, card) {
    if (!card || !/leaves your stable/i.test(card.description || '')) return;
    const fx = (IS_UNICORN(card.type) && this._unicornsNeutralized(pid)) ? null : card.effect;
    if (fx?.trigger === 'on_leave' && fx.type === EFFECTS.DESTROY)
      this._queueEffect({type:'choose_destroy',playerId:pid,targetType:fx.targetType||null,optional:true,sourceName:card.name,sourceType:card.type});
  }

  _onUnicornLeft(pid, card) {
    if (!card || !IS_UNICORN(card.type)) return;
    if (this._hasPassive(pid,'on_unicorn_enter_or_leave'))
      this._reactiveDiscard(pid, 1, this._passiveSource(pid,'on_unicorn_enter_or_leave','Barbed Wire'));
    // Unicorn Flatulence (NSFW base): "If at any time you have no Unicorn cards in your Stable, SACRIFICE this card."
    const t = this.players[pid];
    if (t && !t.stable.some(c=>IS_UNICORN(c.type)&&this._isTargetableUnicorn(pid,c))) {
      for (const sc of [...t.stable]) {
        if (sc.effect?.sacrificeSelfIfNoUnicorns) { this.addLog(`${t.name}: ${sc.name} — no Unicorns left in Stable`); this._sacrificeCard(pid, sc.id); }
      }
    }
  }

  // Take the card at stable index `si` out of `pid`'s Stable to MOVE it somewhere
  // (not a sacrifice/destroy). Fires the "leaves your Stable" reaction that the
  // inline `stable.splice(...)` at each move site used to skip.
  _liftFromStable(pid, si) {
    const card = this.players[pid].stable.splice(si, 1)[0];
    this._onUnicornLeft(pid, card);
    this._fireLeavesStableTrigger(pid, card);
    return card;
  }

  // Can `card` be moved into `toPid`'s Stable? Returns an error message, or null if it can.
  // A Downgrade can't be PLAYED onto a Stable protected by Saved by the Sigil or Dragon's
  // Blessing (see playCard) — and a MOVED Downgrade (Re-Target, Pillaging Pirate, Orcicorn Raider...)
  // used to walk straight past both. Checked BEFORE the card is lifted, so a refusal costs nothing.
  _cardEntryBlocker(card, toPid) {
    const t = this.players[toPid];
    if (!t) return 'Invalid target player';
    if (card.type !== CARD_TYPES.DOWNGRADE) return null;
    if (this._hasPassive(toPid,'block_downgrades_self_protected'))
      return `${t.name} is protected by Saved by the Sigil — Downgrades cannot be moved onto them`;
    if (this._hasPassive(toPid,'downgrades_have_no_effect'))
      return `${t.name} is protected by Dragon's Blessing — Downgrades have no effect there`;
    return null;
  }

  // Unified check for whether `card` is forbidden from entering `destPid`'s Stable
  // (via play-from-hand effect, search/revive into Stable, or steal).
  _stableEntryBlocker(card, destPid) {
    if (!card || !this.players[destPid]) return 'Invalid target player';
    if (card.type === CARD_TYPES.BABY_UNICORN && this.playerOrder.some(p => this._hasPassive(p, 'block_babies_all_stables')))
      return `Eunuchorn blocks Baby Unicorns from entering any Stable`;
    if (card.type === CARD_TYPES.BASIC_UNICORN) {
      for (const p of this.playerOrder) {
        if (p !== destPid && this._hasPassive(p, 'block_basic_to_others'))
          return `${this.players[p].name}'s Queen Bee Unicorn blocks Basic Unicorns`;
      }
      if (this._hasPassive(destPid, 'block_basic_unicorns_own_stable'))
        return `Extreme Adventurer Unicorn blocks Basic Unicorns from entering ${this.players[destPid].name}'s Stable`;
    }
    if (card.type === CARD_TYPES.MAGICAL_UNICORN && this._hasPassive(destPid, 'block_magical_unicorns'))
      return `Humbug blocks Magical Unicorn cards from entering ${this.players[destPid].name}'s Stable`;
    if (card.type === CARD_TYPES.DOWNGRADE) return this._cardEntryBlocker(card, destPid);
    return null;
  }

  // Unified check for whether `byPid` is forbidden from stealing `card` from `fromPid`.
  _stealBlockReason(byPid, fromPid, card) {
    if (!card || !this.players[fromPid] || !this.players[byPid]) return 'Invalid steal target';
    if (this._hasPassive(byPid, 'cannot_steal'))
      return `Paladin Unicorn prevents ${this.players[byPid].name} from stealing cards`;
    if (IS_UNICORN(card.type) && this._hasPassive(fromPid, 'unicorns_cannot_be_stolen'))
      return `${this.players[fromPid].name}'s Ugly Holiday Sweater prevents their Unicorns from being stolen`;
    if (this._babyShielded(fromPid, card))
      return `${card.name} is protected (Nutcrackercorn)`;
    return this._stableEntryBlocker(card, byPid);
  }

  // ── "Would this play be refused right now?" ─────────────────────────────────
  // Read-only preview of every card-PLAY restriction the engine enforces (see the
  // matching guards in _playCardImpl / playInstant / _resolveCardEffect):
  //   Broken Stable (cannot_play_upgrades) · Brain Freeze (cannot_play_instants) ·
  //   Anti-Magic Bubble (cannot_play_magic) · cannot_play_neigh ·
  //   Elusive Oceloticorn (others_cannot_play_neigh) · Queen Bee (block_basic_to_others) ·
  //   Extreme Adventurer (block_basic_unicorns_own_stable) · Humbug (block_magical_unicorns) ·
  //   Eunuchorn (block_babies_all_stables) · Saved by the Sigil / Dragon's Blessing
  //   (downgrade entry) · Unicornucopia-style requires_basic_in_stable.
  // bot.js consults this so bots never burn their action (and the whole table never
  // watches a fake play + reject cycle) on a card the rules forbid. Keep in sync
  // with those guards; a new play-restricting passive should be listed HERE too.
  // Returns an error string, or null when the play is not restricted.
  playBlockReason(pid, card, tPid) {
    if (!card || !this.players[pid]) return null;
    const player = this.players[pid];
    const isNeigh = card.effect?.type === EFFECTS.NEIGH || card.effect?.type === 'neigh_remove_from_game';
    // Instants are reactions, never action-phase plays.
    if (card.type === CARD_TYPES.INSTANT && !isNeigh) return `${card.name} is an Instant — it is played in response to something`;
    if (card.effect?.passive?.type === 'requires_basic_in_stable' && !player.stable.some(c => c.type === CARD_TYPES.BASIC_UNICORN))
      return `${card.name} can only be played with a Basic Unicorn in your Stable`;
    if (card.type === CARD_TYPES.BABY_UNICORN && this.playerOrder.some(p => this._hasPassive(p, 'block_babies_all_stables')))
      return `Eunuchorn blocks Baby Unicorns from entering any Stable`;
    if (card.type === CARD_TYPES.BASIC_UNICORN) {
      for (const p of this.playerOrder) {
        if (p !== pid && this._hasPassive(p, 'block_basic_to_others'))
          return `${this.players[p].name}'s Queen Bee Unicorn blocks Basic Unicorns`;
      }
      if (this._hasPassive(pid, 'block_basic_unicorns_own_stable'))
        return `Your own Extreme Adventurer Unicorn blocks Basic Unicorns from its Stable`;
    }
    if (card.type === CARD_TYPES.MAGICAL_UNICORN && this._hasPassive(pid, 'block_magical_unicorns'))
      return `Your own Humbug blocks Magical Unicorn cards`;
    if (card.type === CARD_TYPES.UPGRADE && this._hasPassive(pid, 'cannot_play_upgrades'))
      return 'Broken Stable prevents playing Upgrades';
    if (isNeigh) {
      if (this._hasPassive(pid, 'cannot_play_neigh')) return 'You cannot play Neigh cards right now';
      if (this.playerOrder.some(p => p !== pid && this._hasPassive(p, 'others_cannot_play_neigh')))
        return "An Elusive Oceloticorn prevents you from playing Neigh cards";
    }
    if (card.type === CARD_TYPES.MAGIC && this._hasPassive(pid, 'cannot_play_magic'))
      return 'Anti-Magic Bubble prevents playing Magic cards';
    if ((card.type === CARD_TYPES.INSTANT || isNeigh) && this._hasPassive(pid, 'cannot_play_instants'))
      return 'Brain Freeze prevents playing Instant cards';
    if (card.type === CARD_TYPES.DOWNGRADE && tPid && tPid !== pid && this._cardEntryBlocker(card, tPid))
      return this._cardEntryBlocker(card, tPid);
    return null;
  }

  // Anti-Magic Bubble / Restricted Area: "If a Downgrade card enters your Stable, SACRIFICE this card."
  // Glass Half Full: "Each time a Downgrade card enters your Stable, you may search the deck for an Upgrade."
  _onDowngradeEntered(pid, enteringCard) {
    const t = this.players[pid];
    if (!t) return;
    for (const c of [...t.stable]) {
      if (c.id === enteringCard.id) continue;
      if (c.type === CARD_TYPES.DOWNGRADE && c.effect?.onOtherDowngradeEnter === 'sacrifice_self')
        this._sacrificeCard(pid, c.id);
      if (c.effect?.onDowngradeEnter?.type === 'search_upgrade_into_stable') {
        const matches = this._searchDeckMatches({targetType:'upgrade'});
        if (matches.length) {
          const ids = new Set(matches.map(x=>x.id));
          this.deck = this.deck.filter(x=>!ids.has(x.id));
          this.deck = shuffle(this.deck);
          this._queueEffect({type:'search_deck_pick',playerId:pid,options:matches,addToHand:false,intoStable:true,optional:true,sourceName:c.name,sourceType:c.type});
        }
      }
    }
  }

  // "Each time you STEAL or DESTROY a card" — Naughty List. Only ever the ACTOR.
  _onStealOrDestroy(pid) {
    if (!pid || !this.players[pid]) return;
    for (const sc of this.players[pid].stable) {
      if (sc.effect?.trigger === 'on_steal_or_destroy' && sc.effect?.type === EFFECTS.DISCARD)
        this._reactiveDiscard(pid, sc.effect.amount||1, sc.name);
    }
  }

  // A card was removed from `ownerPid`'s Stable by being sacrificed or destroyed.
  // Called by BOTH _sacrificeCard and _destroyCard — previously two near-copies.
  _onCardRemoved(ownerPid, card, how, byPid) {
    this._onUnicornLeft(ownerPid, card);
    // Unicorn Overboard: "Each time one of your UNICORN cards is sacrificed or
    // destroyed, DISCARD a card." (It used to fire for any card at all.)
    if (IS_UNICORN(card.type)) {
      for (const sc of this.players[ownerPid].stable) {
        if (sc.effect?.trigger === 'on_sac_or_destroy' && sc.effect?.type === EFFECTS.DISCARD)
          this._reactiveDiscard(ownerPid, sc.effect.amount||1, sc.name);
      }
    }
    if (how === 'destroy') this._onStealOrDestroy(byPid);
  }

  // ── Shields ("if X would be destroyed/sacrificed, you MAY <cost> instead") ──
  // Returns { shield, cost } for the first applicable shield the owner hasn't
  // already declined for this removal, or null.
  _findShield(ownerPid, card, how, declined = [], actorPid = null) {
    const owner = this.players[ownerPid];
    // Hand-held reaction instants (Control/Chaos base): Bulletproof Vest and
    // Intervention — "play this card when ANOTHER PLAYER tries to destroy/sacrifice".
    if (actorPid && actorPid !== ownerPid) {
      for (const hc of owner.hand) {
        if (declined.includes(hc.id)) continue;
        const t = hc.effect?.type;
        if (how === 'destroy'   && t === 'vest_shield')         return { shield:hc, cost:{ kind:'vest_draw' },            fromHand:true };
        if (how === 'sacrifice' && t === 'intervention_shield') return { shield:hc, cost:{ kind:'intervention_destroy' }, fromHand:true };
      }
    }
    for (const sc of owner.stable) {
      const e = sc.effect;
      if (!e || declined.includes(sc.id)) continue;
      const rule = SHIELD_RULES.find(r => r.match(e));
      if (!rule || !rule.how.includes(how)) continue;
      if (IS_UNICORN(sc.type) && this._unicornsNeutralized(ownerPid)) continue; // Blinding Light etc.
      if (rule.scope === 'self'    && sc.id !== card.id) continue;
      if (rule.scope === 'unicorn' && (!IS_UNICORN(card.type) || sc.id === card.id)) continue;
      if (rule.cost.kind === 'discard' && owner.hand.length < rule.cost.n) continue; // can't pay
      if (rule.cost.kind === 'bribe_pay' && !owner.stable.some(c => c.type === CARD_TYPES.UPGRADE || c.type === CARD_TYPES.DOWNGRADE)) continue; // no Upgrade/Downgrade to pay with
      return { shield: sc, cost: rule.cost };
    }
    return null;
  }

  // If a shield applies, queue the owner's yes/no and return true — the caller
  // must then leave the card exactly where it is (it is resolved in the
  // 'shield_offer' case of resolvePendingEffect). Returns false if nothing applies.
  _offerShield(ownerPid, card, how, ctx = {}) {
    const found = this._findShield(ownerPid, card, how, ctx.declined || [], ctx.byPid);
    if (!found) return false;
    this._queueEffect({
      type:'shield_offer', playerId:ownerPid, how, optional:true,
      protectedCardId:card.id, protectedName:card.name,
      shieldCardId:found.shield.id, shieldName:found.shield.name, sourceName:found.shield.name, cost:found.cost,
      byPid:ctx.byPid, byMagic:!!ctx.byMagic, toRemovedFromGame:!!ctx.toRemovedFromGame,
      kittenProtects:this._kittenProtects, declined:[...(ctx.declined||[]), found.shield.id],
      origSourceCard: this._compactCard(this._srcCard),
      reactive:true, fromBeginning: this.phase === PHASES.BEGINNING,
    });
    return true;
  }

  // "...then immediately end your turn." Drops everything still queued for the
  // turn (salvaging any cards parked in those effects' options) EXCEPT
  // reactions — a Barbed Wire discard or a shield offer is a mandatory
  // consequence of something that already happened this turn, and must still
  // resolve; the turn then passes as soon as they have (_effectDone*).
  // Replaces six hand-copied "clear the queue and advance" blocks.
  _endTurnNow() {
    const reactions = [this.pendingEffect, ...this.pendingEffectQueue].filter(e => e?.reactive);
    this.pendingEffectQueue = this.pendingEffectQueue.filter(e => !e?.reactive);
    this._salvageQueuedOptions();
    this.pendingEffect = null; this.pendingEffectQueue = [];
    if (reactions.length > 0) {
      this.pendingEffect = reactions.shift();
      this.pendingEffectQueue = reactions;
      this._endTurnAfterEffects = true;
      return;
    }
    this._advanceTurn();
  }

  // ── Central _sacrificeCard: all sacrifice paths route through here ───────────
  // Returns { redirected:true } if an intercept absorbed the sacrifice,
  // { card } on normal sacrifice, { error } if card not found.
  // opts.declined: ids of shields the owner already said no to for THIS removal
  // (so the retry after a declined offer doesn't ask again, and a second,
  // different shield can still be offered).
  _sacrificeCard(...a) { const cardName = this.players[a[0]]?.stable?.find(c => c.id === a[1])?.name || null; const sourceCard = this._srcCard?.name || this._srcName || null; const r = this._sacrificeCardImpl(...a); this._reconcileLinkedSteals(); if (!r?.error) this.recordEvent('sacrifice', { byPid:a[0], cardId:a[1], cardName, sourceCard, redirected: !!r?.redirected }); return r; }

  _sacrificeCardImpl(pid, cid, opts = {}) {
    const player = this.players[pid];
    const idx = player.stable.findIndex(c => c.id === cid);
    if (idx === -1) return { error:'Card not in stable' };
    const card = player.stable[idx];
    // Blinding Light: a Unicorn here is a Basic Unicorn with NO EFFECTS — none of its own abilities (shields, return-to-hand, on-leave triggers) apply.
    const fx = (IS_UNICORN(card.type) && this._unicornsNeutralized(pid)) ? null : card.effect;

    if (this._babyShielded(pid, card)) { this.addLog(`${card.name} cannot be sacrificed (Nutcrackercorn)!`); return { redirected:true }; }
    // cannot_be_sacrificed_or_destroyed — indestructible; also Saved by the Sigil
    if (fx?.type === 'cannot_be_sacrificed_or_destroyed'
        || fx?.type === 'block_downgrades_self_protected') {
      this.addLog(`${card.name} cannot be sacrificed!`); return { redirected:true };
    }

    // on_leave return_to_hand_self — e.g. Festive Flying Unicorn, Flying Krampuscorn
    if (fx?.onLeave?.type === 'return_to_hand_self') {
      player.stable.splice(idx, 1);
      player.hand.push(card);
      this.addLog(`${card.name} returns to ${player.name}'s hand instead of being sacrificed`);
      this._onUnicornLeft(pid, card);
      return { redirected:true };
    }

    // on_sac_destroy_return_hand → return to Nursery (Nightmare baby unicorns)
    if (fx?.trigger === 'on_sac_destroy_return_hand' && fx?.type === 'return_to_nursery_instead') {
      player.stable.splice(idx, 1);
      this.nursery.unshift(card);
      this.addLog(`${card.name} returns to Nursery instead of being sacrificed`);
      this._onUnicornLeft(pid, card);
      return { redirected:true };
    }

    // Shields ("you MAY <cost> instead") — the owner is asked; the card stays put until they answer.
    if (this._offerShield(pid, card, 'sacrifice', { byPid:opts.byActor || pid, declined:opts.declined })) return { redirected:true, deferred:true };

    // Normal sacrifice
    player.stable.splice(idx, 1);
    this.discard.push(card);
    this.addLog(`${player.name} sacrifices their ${card.emoji} ${card.name}`);
    this._emitEffectEvent({ kind:'sacrifice', actorId:pid, sourceCard:this._compactCard(this._srcCard), sourcePlayerId:pid, targetPlayerId:pid, targetCardId:card.id, targetCard:this._compactCard(card) });
    this._onCardRemoved(pid, card, 'sacrifice', pid);

    // on_leave triggers on the sacrificed card
    if (fx?.trigger === 'on_leave') {
      // This is the sacrificed card's own ability firing, not whatever caused the
      // sacrifice — recompute the source from THIS card, not the outer context.
      this._kittenProtects = false;   // only MAGIC cards are blocked by Magical Kittencorn (set true in _executeMagic)
      if (fx.type === EFFECTS.DESTROY) this._queueEffect({type:'choose_destroy',playerId:pid,targetType:fx.targetType||null,optional:true,sourceName:card.name,sourceType:card.type});
      if ([EFFECTS.FROM_DISCARD,'from_discard'].includes(fx.type)) {
        this._discardPick(pid, fx, fx.addToHand!==false, fx.intoStable===true);
      }
      if (fx.type === 'choice_sacrifice_downgrade_or_return_hand') this._queueEffect({type:'choice_sacrifice_downgrade_or_return_hand',playerId:pid,sourceCardId:card.id,sourceName:card.name,sourceType:card.type});
      if (fx.type === 'look_hand_take_one' && this.playerOrder.some(p=>p!==pid&&this.players[p].hand.length>0)) this._queueEffect({type:'choose_opponent_pull_random',playerId:pid,lookAndTake:true,sourceName:card.name,sourceType:card.type});
      if (fx.type === 'pull_random_hand' && this.playerOrder.some(p=>p!==pid&&this.players[p].hand.length>0)) this._queueEffect({type:'choose_opponent_pull_random',playerId:pid,sourceName:card.name,sourceType:card.type});   // Pickpocket Unicorn
      if (fx.type === 'choice_draw_two_or_play_basic') this._queueEffect({type:'choice_draw_two_or_play_basic',playerId:pid,sourceName:card.name,sourceType:card.type});
    }
    if (fx?.onLeave?.type === 'sacrifice_a_card') this._queueEffect({type:'sacrifice_any',playerId:pid,source:card.name});
    if (fx?.onLeave?.type === 'search_unicorn_into_stable') this._queueEffect({type:'search_unicorn_on_leave',playerId:pid,optional:true,source:card.name});   // Nine-Tailed Foxicorn

    return { card };
  }

  // ── Route a card into its correct destination (stable/discard/execute) ───────
  // Used by search results and effects that place cards directly from deck/discard
  _placeCard(pid, card, tPid, tCid) {
    const player = this.players[pid];
    switch (card.type) {
      case CARD_TYPES.BABY_UNICORN:
      case CARD_TYPES.BASIC_UNICORN:
      case CARD_TYPES.MAGICAL_UNICORN:
        // Eunuchorn (NSFW base): "Baby Unicorn cards cannot enter any player's Stable" — back to the Nursery.
        if (card.type===CARD_TYPES.BABY_UNICORN && this.playerOrder.some(p=>this._hasPassive(p,'block_babies_all_stables'))) {
          this.nursery.push(card); this.addLog(`Eunuchorn blocks ${card.emoji} ${card.name} — back to the Nursery`); return;
        }
        // Queen Bee: block basics from entering other players' stables
        if (card.type===CARD_TYPES.BASIC_UNICORN) {
          for (const p of this.playerOrder) {
            if (p!==pid && this._hasPassive(p,'block_basic_to_others')) {
              this.discard.push(card); this.addLog(`Queen Bee blocks ${card.emoji} ${card.name}!`); return;
            }
          }
          // Extreme Adventurer: block basics entering own stable
          if (this._hasPassive(pid,'block_basic_unicorns_own_stable')) {
            this.discard.push(card); this.addLog(`${card.emoji} ${card.name} blocked from own stable`); return;
          }
        }
        // Humbug: Magical Unicorn cards cannot enter your Stable
        if (card.type===CARD_TYPES.MAGICAL_UNICORN && this._hasPassive(pid,'block_magical_unicorns')) {
          this.discard.push(card); this.addLog(`${card.emoji} ${card.name} blocked by Humbug`); return;
        }
        player.stable.push(card);
        this.recordEvent('enter_stable', { pid, cardId:card.id, cardName:card.name, cardType:card.type, fromPlayer:tPid||null });
        this.addLog(`${player.name} adds ${card.emoji} ${card.name} to stable`);
        this._onUnicornEntered(pid, card);
        this._enterTrigger(card, pid, tPid, tCid);
        if (!this.winner && !this._hasMandatoryPending()) {
          const w = this._checkWin();
          if (w) { this.winner = w; this.phase = PHASES.GAME_OVER; this.addLog(`🎉 ${this.players[w].name} wins!`); this.recordEvent('game_over', { winnerPid:w }); }
        }
        break;
      case CARD_TYPES.UPGRADE:
        player.stable.push({...card, isUpgrade:true});
        this.recordEvent('enter_stable', { pid, cardId:card.id, cardName:card.name, cardType:card.type, fromPlayer:tPid||null });
        this.addLog(`${player.name} adds ${card.emoji} ${card.name} to stable`);
        this._enterTrigger(card, pid, tPid, tCid);
        break;
      case CARD_TYPES.DOWNGRADE:
        player.stable.push({...card, isDowngrade:true});
        this.recordEvent('enter_stable', { pid, cardId:card.id, cardName:card.name, cardType:card.type, fromPlayer:tPid||null });
        this.addLog(`${player.name} adds ${card.emoji} ${card.name} to stable`);
        this._onDowngradeEntered(pid, card);   // Anti-Magic Bubble / Restricted Area
        break;
      case CARD_TYPES.MAGIC:
      case CARD_TYPES.INSTANT:
        this.discard.push(card);
        this.addLog(`${player.name} plays ${card.emoji} ${card.name}`);
        this._executeMagic(pid, card, tPid, tCid);
        break;
      default:
        // Safety net — never silently place unknown card types into stable
        this.discard.push(card);
        if (process.env.NODE_ENV !== 'production') {
          console.warn(`[UU] _placeCard: unknown card type '${card.type}' for '${card.name}' — sent to discard`);
        }
    }
  }

  // opts.declined: shield ids the owner already declined for THIS removal.
  // Returns { destroyed:true, card } when the card left the Stable, otherwise
  // { destroyed:false } (blocked) or { destroyed:false, deferred:true } (a shield
  // offer is waiting on the owner — the card has NOT moved yet).
  _destroyCard(...a) { const cardName = this.players[a[0]]?.stable?.find(c => c.id === a[1])?.name || null; const sourceCard = this._srcCard?.name || this._srcName || null; const r = this._destroyCardImpl(...a); this._reconcileLinkedSteals(); if (r?.destroyed) { this.recordEvent('destroy', { byPid:a[2], targetPid:a[0], cardId:a[1], cardName, sourceCard, removedFromGame: !!a[4] }); this._snowmancorn(a[2], a[1]); } else { this.recordEvent('destroy_blocked', { byPid:a[2], targetPid:a[0], cardId:a[1], cardName, sourceCard, deferred: !!r?.deferred }); } return r; }

  // Friendly Snowmancorn: "If you STEAL or DESTROY another card, SACRIFICE Friendly Snowmancorn."
  _snowmancorn(byPid, victimCardId) {
    if (!byPid || !this.players[byPid]) return;
    const sn = this._getPassiveCard(byPid, 'sacrifice_self_on_steal_or_destroy');
    if (sn && sn.id !== victimCardId && this.players[byPid].stable.some(c => c.id === sn.id)) {
      this.addLog(`${this.players[byPid].name} stole/destroyed a card — Friendly Snowmancorn is sacrificed`);
      const _pc = this._srcCard; this._srcCard = sn;
      try { this._sacrificeCard(byPid, sn.id); } finally { this._srcCard = _pc; }
    }
  }

  _destroyCardImpl(tPid, tCid, byPid, byMagic=false, toRemovedFromGame=false, opts={}) {
    const tp = this.players[tPid];
    if (this._hasPassive(tPid,'protect_from_destroy') && IS_UNICORN(tp.stable.find(c=>c.id===tCid)?.type)) { this.addLog(`Destroy blocked by Rainbow Aura!`); return { destroyed:false }; }
    // Magical Kittencorn: cannot be destroyed by Magic, Upgrade, or Downgrade cards —
    // but CAN be destroyed by a Unicorn card's own ability (its actual printed rule is
    // "cannot be destroyed by Magic cards"; this codebase extends that to Upgrade/
    // Downgrade-sourced destroys too, since those aren't a Unicorn's own ability either
    // — see the `_kittenProtects` field's doc comment in the constructor for why this
    // is a single dispatch-time flag rather than a parameter threaded through every
    // call site). The old `byMagic` parameter is intentionally NOT used for this check
    // anymore — many call sites (e.g. Stable Artillery, an Upgrade) hardcoded it to
    // `false`, which incorrectly let Kittencorn be destroyed by non-Magic protected
    // sources too; it's kept in the signature only because some callers still pass it
    // for clarity/documentation at the call site.
    // Check BEFORE the main idx lookup so we can identify the target card first.
    if ((byMagic || this._kittenProtects) && this._hasPassive(tPid,'protect_from_magic_destroy')) {
      const idx2 = tp.stable.findIndex(c => c.id === tCid);
      const cardAtIdx = idx2 !== -1 ? tp.stable[idx2] : null;
      // Only block if the card being targeted IS the Kittencorn itself (has the protection effect)
      if (cardAtIdx && cardAtIdx.effect?.type === 'protection' && cardAtIdx.effect?.protectsFrom === 'magic_destroy') {
        this.addLog(`${cardAtIdx.name} cannot be destroyed by Magic cards!`); return { destroyed:false };
      }
    }
    const idx = tp.stable.findIndex(c => c.id === tCid);
    if (idx === -1) return { destroyed:false };
    const card = tp.stable[idx];
    if (byPid && this._hasPassive(byPid,'cannot_destroy')) {   // Divine Peace: "You cannot DESTROY cards."
      this.addLog(`${this.players[byPid].name} cannot DESTROY cards (Divine Peace) — ${card.name} is safe`); return { destroyed:false };
    }
    if (card.type===CARD_TYPES.UPGRADE && this._hasPassive(tPid,'upgrades_cannot_be_destroyed')) {   // Paranormal Affection
      this.addLog(`${card.name} cannot be destroyed (Paranormal Affection)`); return { destroyed:false };
    }
    // The Tiniest Unicorn: "This card cannot be destroyed by effects of Unicorn or Upgrade cards."
    if (card.effect?.type==='protection_from_unicorn_upgrade_effects' && !this._unicornsNeutralized(tPid) && this._srcType && (IS_UNICORN(this._srcType) || this._srcType===CARD_TYPES.UPGRADE)) {
      this.addLog(`${card.name} cannot be destroyed by the effect of a ${this._srcType==='upgrade'?'Upgrade':'Unicorn'} card`); return { destroyed:false };
    }
    // Dragon Slayer Unicorn: "Your Unicorn cards cannot be destroyed by the effect of any card with 'Dragon' in its name."
    if (this._srcName && /dragon/i.test(this._srcName) && IS_UNICORN(card.type) && this._hasPassive(tPid,'protection_from_dragon_destroy')) {
      this.addLog(`Destroy blocked — Dragon Slayer Unicorn protects ${tp.name}'s Unicorns from ${this._srcName}!`); return { destroyed:false };
    }
    if (this._babyShielded(tPid, card)) { this.addLog(`${card.name} cannot be destroyed (Nutcrackercorn)!`); return { destroyed:false }; }
    // Blinding Light: a Unicorn here is a Basic Unicorn with NO EFFECTS — none of its own abilities (shields, return-to-hand, on-leave triggers) apply.
    const fx = (IS_UNICORN(card.type) && this._unicornsNeutralized(tPid)) ? null : card.effect;
    if (fx?.type==='cannot_be_sacrificed_or_destroyed' || fx?.type==='cannot_be_destroyed'
        || fx?.passive?.type==='cannot_be_destroyed'
        || fx?.type==='block_downgrades_self_protected') {
      this.addLog(`${card.name} cannot be destroyed!`); return { destroyed:false };
    }

    // on_leave return_to_hand_self — Festive Flying Unicorn, Flying Krampuscorn etc.
    if (fx?.onLeave?.type === 'return_to_hand_self') {
      tp.stable.splice(idx, 1); tp.hand.push(card);
      this.addLog(`${card.name} returns to ${tp.name}'s hand instead of being destroyed`);
      this._onUnicornLeft(tPid, card);
      return { destroyed:false };
    }

    // on_sac_destroy_return_hand → Nursery (Nightmare baby unicorns)
    if (fx?.trigger === 'on_sac_destroy_return_hand' && fx?.type === 'return_to_nursery_instead') {
      tp.stable.splice(idx, 1); this.nursery.unshift(card);
      this.addLog(`${card.name} returns to Nursery instead of being destroyed`);
      this._onUnicornLeft(tPid, card);
      return { destroyed:false };
    }

    // Shields ("you MAY <cost> instead") — Unicorn Phoenix, Black Knight, Dragon
    // Protection, Magic Elixir, Unicorn Survival Kit, Blow Up Unicorn. The owner is
    // asked; the card stays put until they answer.
    if (this._offerShield(tPid, card, 'destroy', { byPid, byMagic, toRemovedFromGame, declined:opts.declined }))
      return { destroyed:false, deferred:true };

    // Unicorn of Betrayal: "If this card would be destroyed by another player,
    // that player may STEAL it instead." The would-be destroyer is asked; the
    // card stays put until they answer.
    if (card.effect?.betrayal && byPid && byPid !== tPid && !opts.noBetrayal) {
      this._queueEffect({ type:'betrayal_offer', playerId:byPid, tPid, tCid:card.id,
        protectedName:card.name, reactive:true, fromBeginning: this.phase === PHASES.BEGINNING, source:'Unicorn of Betrayal' });
      return { destroyed:false, deferred:true };
    }

    // Normal destroy — sent to discard, unless this destroy is itself a "remove
    // from game" effect (e.g. HEEEEERE'S STABBY), in which case it goes to
    // removedFromGame instead. Either way, every protection check above still applies.
    tp.stable.splice(idx, 1);
    if (toRemovedFromGame) {
      this.removedFromGame.push(card);
      this.addLog(`${this.players[byPid]?.name||'?'} removes ${tp.name}'s ${card.emoji} ${card.name} from the game`);
      this._emitEffectEvent({ kind:'remove_from_game', actorId:byPid||tPid, sourceCard:this._compactCard(this._srcCard), sourcePlayerId:byPid||tPid, targetPlayerId:tPid, targetCardId:card.id, targetCard:this._compactCard(card) });
    } else {
      this.discard.push(card);
      this.addLog(`${this.players[byPid]?.name||'?'} destroys ${tp.name}'s ${card.emoji} ${card.name}`);
      this._emitEffectEvent({ kind:'destroy', actorId:byPid||tPid, sourceCard:this._compactCard(this._srcCard), sourcePlayerId:byPid||tPid, targetPlayerId:tPid, targetCardId:card.id, targetCard:this._compactCard(card) });
    }
    // Barbed Wire / Unicorn Overboard (victim) and Naughty List (the destroyer)
    this._onCardRemoved(tPid, card, 'destroy', byPid);

    // Wall of Horns: when own unicorn is destroyed by an opponent, pull random from attacker
    for (const sc of tp.stable) {
      if (sc.effect?.trigger === 'on_unicorn_destroyed' && sc.effect?.type === 'pull_random_from_attacker' &&
          IS_UNICORN(card.type) && byPid && byPid !== tPid) {
        // "you MAY pull a card at random" — an offer, not a forced pull (and not worth
        // asking when the attacker has nothing to pull).
        const attacker = this.players[byPid];
        if (attacker && attacker.hand.length > 0) {
          this._queueEffect({ type:'wall_of_horns_offer', playerId:tPid, attackerId:byPid, optional:true,
            source:sc.name, reactive:true, fromBeginning: this.phase === PHASES.BEGINNING });
        }
      }
    }

    if (fx?.trigger === 'on_leave') {
      // This is the just-destroyed card's own ability firing, not whatever destroyed
      // it — recompute the source from THIS card, not the outer context.
      this._kittenProtects = false;   // only MAGIC cards are blocked by Magical Kittencorn (set true in _executeMagic)
      if (fx.type === EFFECTS.DESTROY) this._queueEffect({type:'choose_destroy',playerId:tPid,targetType:fx.targetType||null,optional:true,sourceName:card.name,sourceType:card.type});
      if ([EFFECTS.FROM_DISCARD,'from_discard'].includes(fx.type)) {
        const found = this._discardPick(tPid, fx, fx.addToHand!==false, fx.intoStable===true);
        if (found) return { destroyed:true, card };
      }
      if (fx.type === 'choice_sacrifice_downgrade_or_return_hand') this._queueEffect({type:'choice_sacrifice_downgrade_or_return_hand',playerId:tPid,sourceCardId:card.id,sourceName:card.name,sourceType:card.type});
      if (fx.type === 'look_hand_take_one' && this.playerOrder.some(p=>p!==tPid&&this.players[p].hand.length>0)) this._queueEffect({type:'choose_opponent_pull_random',playerId:tPid,lookAndTake:true,sourceName:card.name,sourceType:card.type});
      if (fx.type === 'pull_random_hand' && this.playerOrder.some(p=>p!==tPid&&this.players[p].hand.length>0)) this._queueEffect({type:'choose_opponent_pull_random',playerId:tPid,sourceName:card.name,sourceType:card.type});   // Pickpocket Unicorn
      if (fx.type === 'choice_draw_two_or_play_basic') this._queueEffect({type:'choice_draw_two_or_play_basic',playerId:tPid,sourceName:card.name,sourceType:card.type});
    }
    if (fx?.onLeave?.type === 'sacrifice_a_card') this._queueEffect({type:'sacrifice_any',playerId:tPid,source:card.name});
    if (fx?.onLeave?.type === 'search_unicorn_into_stable') this._queueEffect({type:'search_unicorn_on_leave',playerId:tPid,optional:true,source:card.name});   // Nine-Tailed Foxicorn
    if (fx?.trigger === 'on_destroyed' && fx.type === 'remove_from_game')   // Demonicorn: "If this card is DESTROYED, you may remove a card in any player's Stable from the game."
      this._queueEffect({type:'discard_remove_from_game',playerId:tPid,discardDone:true,optional:true,sourceName:card.name,sourceType:card.type});
    if (fx?.onLeave?.type === 'sacrifice_unicorn_on_destroy') this._queueEffect({type:'sacrifice_unicorn',playerId:tPid,source:card.name});   // Berserkercorn: "If this card is destroyed, SACRIFICE a Unicorn card."
    if (fx && card.name === 'Dragon Unicorn') { this._kittenProtects = false; this._queueEffect({type:'choose_destroy',playerId:tPid,targetType:'unicorn',optional:true,sourceName:card.name,sourceType:card.type}); }
    return { destroyed:true, card };
  }

  // Reactive "Each time a Unicorn card in your Stable is stolen…" (Unicorn Cuckold).
  // Fires for the VICTIM of any steal: every on_stolen card left in their Stable — plus the
  // stolen card itself, since Cuckold also reacts when IT is the Unicorn taken — offers its
  // owner the discard-pile pick. Only UNICORN cards being stolen satisfy the printed text.
  _onStolenTriggers(victimPid, stolenCard) {
    const victim = this.players[victimPid];
    if (!victim || !stolenCard || !IS_UNICORN(stolenCard.type)) return;
    const triggered = victim.stable.filter(c => c.effect?.trigger === 'on_stolen');
    if (stolenCard.effect?.trigger === 'on_stolen') triggered.push(stolenCard);
    for (const c of triggered) {
      if (c.type === CARD_TYPES.MAGICAL_UNICORN && this._unicornsNeutralized(victimPid)) continue;
      const e = { ...c.effect, source: c.name };
      this.addLog(`${victim.name}: ${c.name} reacts to the theft!`);
      if (!this._discardPick(victimPid, e, e.addToHand !== false, e.intoStable === true) && e.optional !== false) {
        this._queueEffect({ type:'from_discard_pick', playerId:victimPid, options:[], addToHand:e.addToHand!==false, intoStable:e.intoStable===true, optional:true, source:c.name });
      }
    }
  }

  _stealCard(...a) { const cardName = this.players[a[1]]?.stable?.find(c => c.id === a[2])?.name || null; const sourceCard = this._srcCard?.name || this._srcName || null; const r = this._stealCardImpl(...a); this._reconcileLinkedSteals(); if (r?.stolen) { this.recordEvent('steal', { byPid:a[0], fromPid:a[1], cardId:a[2], cardName, sourceCard }); this._snowmancorn(a[0], a[2]); } return r; }

  _stealCardImpl(byPid, fromPid, cid, opts = {}) {
    const from=this.players[fromPid],to=this.players[byPid];
    const idx=from?.stable.findIndex(c=>c.id===cid) ?? -1;
    if(!from || !to || idx===-1)return { blocked:true };
    const targetCard = from.stable[idx];
    const blockReason = this._stealBlockReason(byPid, fromPid, targetCard);
    if (blockReason) { this.addLog(`Steal blocked — ${blockReason}`); return { blocked:true, reason:blockReason }; }
    const stolen=from.stable.splice(idx,1)[0];
    to.stable.push(opts.tempFrom ? { ...stolen, _tempFrom: opts.tempFrom } : stolen);
    if (opts.tempStealEntry) {
      if (!this.tempSteals) this.tempSteals = [];
      this.tempSteals.push(opts.tempStealEntry);
    }
    this.addLog(opts.logMessage || `${to.name} steals ${stolen.emoji} ${stolen.name} from ${from.name}`);
    this._emitEffectEvent({ kind:'steal', actorId:byPid, sourceCard:this._compactCard(opts.sourceCard || this._srcCard), sourcePlayerId:byPid, targetPlayerId:fromPid, targetCardId:stolen.id, targetCard:this._compactCard(stolen) });
    this._onUnicornLeft(fromPid, stolen);   // Barbed Wire on the victim (Unicorn cards only)
    this._fireLeavesStableTrigger(fromPid, stolen);
    this._onStealOrDestroy(byPid);          // Naughty List on the thief
    this._onUnicornEntered(byPid, stolen);  // ...and the thief's Stable just GAINED a Unicorn:
                                            // Barbed Wire / Tiny Stable / Gingerbread Stable
    if (stolen.type === CARD_TYPES.DOWNGRADE) this._onDowngradeEntered(byPid, stolen);
    // A card's "when this enters your Stable" effect fires whenever it enters ANY
    // stable, not just when originally played from hand — including via steal.
    this._enterTrigger(stolen, byPid, null, null);
    this._onStolenTriggers(fromPid, stolen);   // Unicorn Cuckold (victim side)
    return { stolen:true, card:stolen };
  }

  _returnToHand(...a) { const cardName = this.players[a[0]]?.stable?.find(c => c.id === a[1])?.name || null; const sourceCard = this._srcCard?.name || this._srcName || null; const r = this._returnToHandImpl(...a); this._reconcileLinkedSteals(); if (r?.returned) this.recordEvent('return_to_hand', { fromPid:a[0], cardId:a[1], byPid:a[2], cardName, sourceCard }); return r; }

  _returnToHandImpl(fromPid, cid, byPid) {
    const from=this.players[fromPid];const idx=from.stable.findIndex(c=>c.id===cid);if(idx===-1)return { returned:false };
    const card=from.stable.splice(idx,1)[0];
    if (card.effect?.trigger==='on_sac_destroy_return_hand' && card.effect?.type==='return_to_nursery_instead' && !this._unicornsNeutralized(fromPid)) {
      this.nursery.unshift(card); this.addLog(`${card.name} returns to the Nursery instead of ${from.name}'s hand`);
      this._onUnicornLeft(fromPid, card); return { returned:true, card, toNursery:true };
    }
    from.hand.push(card);
    this.addLog(`${this.players[byPid]?.name} returns ${card.name} to ${from.name}'s hand`);
    this._emitEffectEvent({ kind:'return', actorId:byPid||fromPid, sourceCard:this._compactCard(this._srcCard), sourcePlayerId:byPid||fromPid, targetPlayerId:fromPid, targetCardId:card.id, targetCard:this._compactCard(card) });
    this._onUnicornLeft(fromPid, card);
    this._fireLeavesStableTrigger(fromPid, card);
    return { returned:true, card };
  }

  // A player's hand limit, DERIVED from what is in play right now — never stored. The old
  // approach added/subtracted a counter once when the card was played, so the effect stayed behind
  // when the card left (destroyed, sacrificed, stolen, moved by Re-Target) and was ignored by
  // Dragon's Blessing, Blinding Light and server restarts.
  //   reduce_hand_limit / increase_hand_limit : the owner of the Stable the card sits in
  //   all_hand_limit_reduce                   : everyone, wherever the card sits (Unicorn of Famine)
  _handLimit(pid) {
    let limit = 7;
    for (const owner of this.playerOrder) {
      const stable = this.players[owner].stable;
      const downgradesNeutered = stable.some(c => c.effect?.trigger==='passive' && c.effect?.type==='downgrades_have_no_effect');
      const unicornsNeutral = this._unicornsNeutralized(owner);
      for (const c of stable) {
        if (downgradesNeutered && c.type === CARD_TYPES.DOWNGRADE) continue;   // Dragon's Blessing
        if (unicornsNeutral && IS_UNICORN(c.type)) continue;                   // Blinding Light
        for (const eff of [c.effect, c.effect?.passive]) {
          if (!eff) continue;
          if (eff.type === 'all_hand_limit_reduce') limit -= (eff.amount || 5);
          else if (owner === pid && eff.type === 'reduce_hand_limit')   limit -= (eff.amount || 4);
          else if (owner === pid && eff.type === 'increase_hand_limit') limit += (eff.amount || 3);
        }
      }
    }
    return Math.max(0, limit);
  }

  _endPhase() {
    // No Strings Attached: temp steals tagged endOfTurnPid return to their owner now.
    if (this.tempSteals && this.tempSteals.length) {
      const cur = this.currentPlayer;
      const due = this.tempSteals.filter(ts => ts.endOfTurnPid === cur);
      if (due.length) {
        this.tempSteals = this.tempSteals.filter(ts => ts.endOfTurnPid !== cur);
        for (const ts of due) {
          const holder = this.players[ts.pid];
          const i = holder?.stable.findIndex(c => c.id === ts.cardId);
          if (i !== undefined && i !== -1) {
            const card = holder.stable.splice(i, 1)[0];
            this._onUnicornLeft(ts.pid, card);
            const owner = this.players[ts.returnTo];
            if (owner) { owner.stable.push(card); delete card._tempFrom; this._onUnicornEntered(ts.returnTo, card); }
            else this.discard.push(card);
            this.addLog(`${card.name} returns to ${owner?.name || 'the discard pile'} (end of turn)`);
          }
        }
      }
    }
    // Check hand limits for every player, not just the current one.
    // Cards can accumulate in non-active players' hands from forced draws, pulls, etc.
    for (const pid of this.playerOrder) {
      const player = this.players[pid];
      const limit = this._handLimit(pid);
      if (player.hand.length > limit) {
        const excess = player.hand.length - limit;
        this.pendingEffect = { type:'end_discard', playerId:pid, amount:excess };
        this.addLog(`${player.name} must discard ${excess} card(s) (hand limit: ${limit})`);
        return; // re-enters _endPhase via _effectDone once that player discards
      }
    }
    this._advanceTurn();
  }

  flushPendingTurnAdvance() {
    if (!this._pendingTurnAdvance || this.winner) return false;
    this._pendingTurnAdvance = false;
    this._advancingTurnNow = true;
    try {
      this._advanceTurn();
    } finally {
      this._advancingTurnNow = false;
    }
    return true;
  }

  _advanceTurn() {
    if (this.deferAdvanceTurn && !this.winner && !this._advancingTurnNow) {
      this.phase = PHASES.END;
      this._pendingTurnAdvance = true;
      return;
    }
    const currentPid = this.currentPlayer;
    // ── Extra turn: current player gets another go before advancing ───────────
    if ((this.extraTurns[currentPid]||0) > 0) {
      this.extraTurns[currentPid]--;
      this._endTurnAfterEffects = false;
      this._salvageQueuedOptions();
      this.turnNumber = (this.turnNumber || 0) + 1;
      this._turnEffectCounts = Object.create(null);
      this.phase = PHASES.BEGINNING; this.pendingEffectQueue = [];
      this.addLog(`${this.players[currentPid].name} takes an extra turn!`);
      this.recordEvent('turn', { pid: this.currentPlayer, phase: this.phase, extraTurn: true });
      this._beginningPhase();
      return;
    }
    // (Naked Narwhal / Free Candy Unicorn no longer expire at the thief's next turn — their stolen Unicorn goes back
    //  only when the stealing card LEAVES the thief's Stable; see _reconcileLinkedSteals.)
    this._endTurnAfterEffects = false;
    this.currentPlayerIndex=(this.currentPlayerIndex+1)%this.playerOrder.length;
    this.turnNumber = (this.turnNumber || 0) + 1;
    this._turnEffectCounts = Object.create(null);
    this._salvageQueuedOptions();
    this.phase=PHASES.BEGINNING;this.pendingEffectQueue=[];
    const next=this.players[this.currentPlayer];
    if(next)this.addLog(`─── ${next.name}'s turn ───`);
    this.recordEvent('turn', { pid: this.currentPlayer, phase: this.phase });
    this._beginningPhase();
  }

  _hasMandatoryPending() {
    const isBlocking = (e) => e && !e.optional && e.type !== 'end_discard';
    if (isBlocking(this.pendingEffect)) return true;
    return this.pendingEffectQueue.some(isBlocking);
  }

  _unicornCount(pid) {
    const p = this.players[pid];
    if (!p) return 0;
    // Pandamonium: all Unicorns in your Stable are considered Pandas, not Unicorns.
    if (this._hasPassive(pid, 'unicorns_are_pandas')) return 0;
    // Blinding Light: all Unicorn cards in your Stable are Basic Unicorns with NO effects
    // (so 2-Unicorn cards like Ginormous Unicorn / Sweet Old Ladycorn only count as 1).
    const neutralized = this._unicornsNeutralized(pid);
    let n = 0;
    for (const card of p.stable) {
      if (!IS_UNICORN(card.type)) continue;
      if (!neutralized && (card.effect?.type === 'count_as_two' || card.effect?.type === 'count_double')) n += 2;
      else n += 1;
    }
    return n;
  }

  _checkWin() {
    const target=this.settings.winCondition||7;
    for(const pid of this.playerOrder){
      if(this._hasPassive(pid,'cannot_win'))continue;
      if(this._hasPassive(pid,'cannot_win_with_basic')&&this.players[pid].stable.some(c=>c.type===CARD_TYPES.BASIC_UNICORN))continue;
      // Pandamonium: unicorns are pandas (not unicorns) — can never win by unicorn count
      if(this._hasPassive(pid,'unicorns_are_pandas'))continue;
      // Imaginary Friendicorn (Control base): with a Baby Unicorn in your Stable, you need 1 fewer to win.
      let t=target;
      if(this._hasPassive(pid,'need_one_fewer_with_baby')&&this.players[pid].stable.some(c=>c.type===CARD_TYPES.BABY_UNICORN))t-=1;
      if(this._unicornCount(pid)>=t)return pid;
    }
    return null;
  }

  get currentPlayer(){return this.playerOrder[this.currentPlayerIndex];}

  addLog(msg){this.log.push({msg,ts:Date.now()});if(this.log.length>120)this.log.shift();}

  // opts.spectator: true reveals every player's hand (full "broadcast" view) regardless
  // of playerId — used for spectators, who have no player of their own to compare against.
  stateFor(playerId, opts={}) {
    const spectator = !!opts.spectator;
    const local=this.settings.localMode, debug=this.settings.debugMode;
    const revealAll = local || debug || spectator;
    const myEff = spectator
      ? this.pendingEffect
      : (this.pendingEffect&&(this.pendingEffect.playerId===playerId||this.pendingEffect.revealToPlayerId===playerId)?this.pendingEffect:null);
    return {
      phase:this.phase, currentPlayer:this.currentPlayer, playerOrder:this.playerOrder, winner:this.winner,
      deckCount:this.deck.length, discardCount:this.discard.length, discardTop:this.discard[this.discard.length-1]||null,
      discardPile:[...this.discard].reverse(), // full discard pile, most-recent first — lets players browse/search at any time
      nurseryCount:this.nursery.length, removedFromGameCount:this.removedFromGame.length, log:this.log.slice(-30),
      neighWindow:this.neighWindow, pendingCard:(this.neighWindow||this.superNeighWindow)?this.pendingCard?.card:null,
      pendingCardPlayerId:(this.neighWindow||this.superNeighWindow)?this.pendingCard?.playerId:null,
      superNeighWindow:this.superNeighWindow,
      superNeighCard:this.superNeighWindow?this.superNeighPendingCard?.card:null,
      superNeighPlayerId:this.superNeighWindow?this.superNeighPendingCard?.playerId:null,
      lastNeigh:this.lastNeigh,
      lastNeighSuccess:this.lastNeighSuccess || null,
      lastPlayed:this.lastPlayed || null,
      // Full audit trail for the Dev Toolkit — exposed while the in-game debug
      // switch is on (or a dev-authenticated socket asks via opts.dev).
      events:(debug || opts.dev) ? this.events.slice(-300) : undefined,
      effectEvents:this.effectEvents.slice(-15),
      activeEffect:this.pendingEffect ? {
        type:this.pendingEffect.type,
        playerId:this.pendingEffect.playerId,
        targetPlayerId:this.pendingEffect.targetPlayerId || null,
        sourceCardId:this.pendingEffect.sourceCardId || null,
        sourceCard:this.pendingEffect.sourceCard || null,
        source:this.pendingEffect.source || null,
        fromBeginning:!!this.pendingEffect.fromBeginning,
        // Lets OTHER players replay the pile-pick animation (they never see the
        // full pendingEffect) — they only need to know how big the pile is.
        optionsCount: Array.isArray(this.pendingEffect.options) ? this.pendingEffect.options.length : null,
      } : null,
      neighChainLength:this.superNeighWindow?this.neighChain.length:0,
      // Every opponent who could still Neigh this and hasn't yet passed or played
      // one — lets the client show "waiting on: X, Y" and knows when it can render
      // the actor's own resolve button as an actual no-op vs. a real fallback.
      neighPendingResponders:(this.neighWindow||this.superNeighWindow) ? this.neighPendingResponders() : [],
      neighIHavePassed:playerId?this.neighPassed.has(playerId):false,
      // Lets clients render a countdown and disable "Let it play"/"Let it stand"
      // until opponents have had a fair chance to Neigh.
      // Only meaningful while someone could still respond (the window has no grace period otherwise).
      neighWaitRemainingMs:((this.neighWindow||this.superNeighWindow) && this.neighPendingResponders().length>0)?this._neighWaitRemaining():0,
      neighBlocked:playerId?this._hasPassive(playerId,'cannot_play_neigh'):false,
      pendingEffect:myEff, settings:this.settings, winCondition:this.settings.winCondition||7,
      debugInfo:debug?{deckTop:this.deck.slice(0,10),fullDeck:[...this.deck],fullDiscard:this.discard,removedFromGame:this.removedFromGame}:null,
      isSpectator:spectator,
      players:Object.fromEntries(this.playerOrder.map(pid2=>{
        const p=this.players[pid2];
        // Show pid2's hand to the requesting player if:
        //  - it IS the requesting player (always see own hand)
        //  - local/debug/spectator mode (all reveal every hand)
        //  - pid2 has Nanny Cam (hand_visible) in their own stable — their hand is forced visible to everyone
        const pid2HasNannyCam = this._hasPassive(pid2,'hand_visible');
        const showHand = pid2===playerId || revealAll || pid2HasNannyCam;
        return [pid2,{id:pid2,name:p.name,isHost:p.isHost,connected:p.connected,
          handCount:p.hand.length, hand:showHand?p.hand:[],
          stable:p.stable, unicornCount:this._unicornCount(pid2),
          handLimit:this._handLimit(pid2),
          handVisible:pid2!==playerId&&(pid2HasNannyCam||revealAll),
          isBot:!!p.isBot, autoBot:!!p.autoBot, botDifficulty:p.isBot?p.botDifficulty:undefined}];
      })),
    };
  }
}

module.exports = { Game, PHASES, MIN_NEIGH_WAIT_MS, ENGINE_BUILD };

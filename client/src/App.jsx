import React, { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { motion } from 'motion/react';
import { AnimSettingsStore, AnimSettingsModal, useAnimSettings, isAnimEnabled } from './animations/AnimSettings';
import { AnimationOverlay, ARROW_STYLES } from './animations/AnimationOverlay';
export { shatterBox } from './animations/AnimationOverlay'; // re-exported for the DOM test harness
import { AudioSettingsStore, SoundEngine } from './audio/SoundEngine';
import { MusicManager } from './audio/MusicManager';

const API_BASE = (import.meta.env?.VITE_SERVER_URL || 'http://localhost:3001').replace(/\/$/, '');
const APP_VERSION = import.meta.env?.VITE_APP_VERSION || import.meta.env?.VITE_VERSION || 'GUI:3.3.1+API:3.5.1alpha';

// ─── Card art store (localStorage, persists across sessions) ─────────────────
const ArtStore = {
  KEY: 'uu_card_art',
  // Art that came from the SERVER's art/ folder: read-only and automatic (see server/art.js).
  folder: {},
  folderInfo: null,        // { matched, totalCards, unmatched, duplicates, folderFound }
  listeners: new Set(),
  load() { try { return JSON.parse(localStorage.getItem(this.KEY) || '{}'); } catch { return {}; } },
  // Returns false if the browser refused to store it (localStorage is only ~5 MB — a full set of
  // card images does not fit, which is what the server's art/ folder is for).
  save(d) { try { localStorage.setItem(this.KEY, JSON.stringify(d)); return true; } catch { return false; } },
  set(name, dataUrl) { const d = this.load(); d[name] = dataUrl; const ok = this.save(d); this._notify(); return ok; },
  get(name) { return this.load()[name] || this.folder[name] || null; },
  remove(name) { const d = this.load(); delete d[name]; this.save(d); this._notify(); },
  local() { return this.load(); },
  // What cards actually display: your own uploads win over the folder.
  all() { return { ...this.folder, ...this.load() }; },
  async loadFolder(refresh = false) {
    try {
      const r = await fetch(`${API_BASE}/api/art-manifest` + (refresh ? '?refresh=1' : ''));
      if (r.ok) {
        const j = await r.json();
        this.folder = j.art || {};
        this.folderInfo = { matched:j.matched||0, totalCards:j.totalCards||0, unmatched:j.unmatched||[], duplicates:j.duplicates||[], missing:j.missing||[], cardDecks:j.cardDecks||{}, folderFound:!!j.folderFound };
        this._retries = 0;
      } else this._scheduleRetry();
    } catch {
      // Server not up yet (the very first page load often beats it by a second):
      // retry a few times instead of silently staying at "Checking which cards have art…".
      this._scheduleRetry();
    }
    this._notify();
  },
  _retries: 0,
  _retryTimer: null,
  _scheduleRetry() {
    if (this._retryTimer || this._retries >= 10) return;
    this._retries++;
    clearTimeout(this._retryTimer);
    this._retryTimer = setTimeout(() => { this._retryTimer = null; this.loadFolder(); }, 2000);
  },
  subscribe(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); },
  _notify() { this.listeners.forEach(f => { try { f(); } catch {} }); },
  _preloaded: new Set(),
  preloadUrls(urls, onProgress) {
    if (typeof Image === 'undefined') { onProgress?.(1, 1); return Promise.resolve(); }
    const unique = [...new Set((urls || []).filter(u => u && !this._preloaded.has(u)))];
    if (unique.length === 0) { onProgress?.(1, 1); return Promise.resolve(); }
    let done = 0;
    const total = unique.length;
    onProgress?.(0, total);
    return new Promise((resolve) => {
      const finishOne = (u) => {
        this._preloaded.add(u);
        done++;
        onProgress?.(done, total);
        if (done >= total) resolve();
      };
      unique.forEach((u) => {
        try {
          const img = new Image();
          img.onload = () => finishOne(u);
          img.onerror = () => finishOne(u);
          img.src = u;
        } catch {
          finishOne(u);
        }
      });
    });
  },
};
// The card art map every board renders with — re-renders when the folder art arrives or you upload.
function useArtMap() {
  const [map, setMap] = useState(() => ArtStore.all());
  useEffect(() => {
    const update = () => setMap(ArtStore.all());
    update();                       // the folder may have finished loading before this subscribed
    // The very first page load can race the server starting up: re-fetch when a board or
    // the Art Manager mounts and the manifest still hasn't landed.
    if (!ArtStore.folderInfo) ArtStore.loadFolder();
    return ArtStore.subscribe(update);
  }, []);
  return map;
}
if (typeof window !== 'undefined') ArtStore.loadFolder();   // pick up the server's art/ folder automatically

// ─── Card size preference (localStorage, persists across sessions) ───────────
// A single CSS custom property (--card-scale) drives every card's size and
// internal font sizes proportionally (see GameCard / index.css), so this is
// the one knob that needs to be read/written/applied.
const CardSizeStore = {
  KEY: 'uu_card_scale',
  MIN: 0.39, MAX: 2, DEFAULT: 1.3, // 0.39 / 1.3 = 30%; bigger-by-default per user feedback
  load() {
    const v = parseFloat(localStorage.getItem(this.KEY));
    return Number.isFinite(v) ? Math.min(this.MAX, Math.max(this.MIN, v)) : this.DEFAULT;
  },
  save(v) { try { localStorage.setItem(this.KEY, String(v)); } catch {} },
};

// ─── Phone & Fullscreen helpers ─────────────────────────────────────────────
function isPhoneDevice() {
  if (typeof window === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const mobileUa = /Android|iPhone|iPod|Windows Phone|webOS|BlackBerry|IEMobile|Opera Mini/i.test(ua);
  const coarse = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  const shortSide = Math.min(window.innerWidth || 0, window.innerHeight || 0);
  const longSide = Math.max(window.innerWidth || 0, window.innerHeight || 0);
  return (mobileUa || coarse) && shortSide > 0 && shortSide <= 600 && longSide <= 1000;
}

function isFullscreenActive() {
  if (typeof document === 'undefined') return false;
  return !!(
    document.fullscreenElement ||
    document.webkitFullscreenElement ||
    document.mozFullScreenElement ||
    document.msFullscreenElement
  );
}

// iPhone Safari (and some iPad setups) has no element Fullscreen API at all. Detect that up
// front so the gate shows its "continue without fullscreen" path immediately, instead of
// making the user press a fullscreen button that can never react on those devices.
function isFullscreenCapable() {
  if (typeof document === 'undefined') return false;
  const el = document.documentElement;
  return !!(el.requestFullscreen || el.webkitRequestFullscreen || el.mozRequestFullScreen || el.msRequestFullscreen);
}

async function requestAppFullscreen() {
  if (typeof document === 'undefined') return false;
  const el = document.documentElement;
  const req = el.requestFullscreen || el.webkitRequestFullscreen || el.mozRequestFullScreen || el.msRequestFullscreen;
  if (!req) return false;
  try {
    await req.call(el);
    try {
      if (typeof screen !== 'undefined' && screen.orientation && typeof screen.orientation.lock === 'function') {
        await screen.orientation.lock('landscape');
      }
    } catch {}
    return true;
  } catch {
    return false;
  }
}

function MobileFullscreenGate() {
  const [isPhone, setIsPhone] = useState(() => isPhoneDevice());
  const [isFs, setIsFs] = useState(() => isFullscreenActive());
  const [isPortrait, setIsPortrait] = useState(() =>
    typeof window !== 'undefined' ? window.innerHeight > window.innerWidth : false
  );
  const [fsUnsupported, setFsUnsupported] = useState(false);
  const [dismissedNoFs, setDismissedNoFs] = useState(false);
  const wasFsRef = useRef(isFs);
  // iPhone Safari exposes no Fullscreen API at all — detect it up front so the "continue
  // without fullscreen" button is available immediately, not only after a dead-end click.
  const fsCapable = isFullscreenCapable();
  const showFallback = fsUnsupported || !fsCapable;

  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const sync = () => {
      const fs = isFullscreenActive();
      setIsPhone(isPhoneDevice());
      setIsFs(fs);
      setIsPortrait(window.innerHeight > window.innerWidth);
      if (wasFsRef.current && !fs) {
        // Exited fullscreen — always bring back the prompt
        setDismissedNoFs(false);
      }
      wasFsRef.current = fs;
    };
    const events = ['fullscreenchange', 'webkitfullscreenchange', 'mozfullscreenchange', 'MSFullscreenChange'];
    events.forEach(ev => document.addEventListener(ev, sync));
    window.addEventListener('resize', sync);
    window.addEventListener('orientationchange', sync);
    return () => {
      events.forEach(ev => document.removeEventListener(ev, sync));
      window.removeEventListener('resize', sync);
      window.removeEventListener('orientationchange', sync);
    };
  }, []);

  // On devices with no Fullscreen API (iOS), dismissing should stick even in portrait —
  // there is no path to fullscreen, so the user must be able to just continue playing.
  if (!isPhone || isFs || (dismissedNoFs && (!isPortrait || !fsCapable))) return null;

  const handleEnterFs = async () => {
    const ok = await requestAppFullscreen();
    if (!ok && !isFullscreenActive()) {
      setFsUnsupported(true);
    } else {
      setFsUnsupported(false);
    }
  };

  return (
    <div
      data-testid="mobile-fullscreen-gate"
      style={{
        position: 'fixed', inset: 0, zIndex: 10000,
        background: 'rgba(13, 6, 24, 0.94)',
        backdropFilter: 'blur(8px)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        padding: 16,
      }}
    >
      <div
        className="panel animate-bounce-in"
        style={{
          maxWidth: 380, width: '100%', padding: '22px 20px', textAlign: 'center',
          border: '2px solid rgba(180, 79, 255, 0.55)',
          boxShadow: '0 16px 48px rgba(0, 0, 0, 0.75)',
        }}
      >
        <div className="phone-rotate-icon" style={{ fontSize: 42, marginBottom: 10, display: 'inline-block' }}>
          {isPortrait ? '📱↻' : '⛶'}
        </div>
        <div className="font-title" style={{ fontSize: 19, color: 'var(--c-text)', marginBottom: 8 }}>
          Xoay ngang &amp; Toàn màn hình
        </div>
        <div style={{ fontSize: 13, color: 'var(--c-muted)', lineHeight: 1.55, marginBottom: 16 }}>
          {isPortrait
            ? 'Hãy xoay ngang điện thoại và bấm nút bên dưới để vào chế độ toàn màn hình khi chơi, giúp hiển thị đầy đủ bàn chơi không bị che khuất.'
            : 'Bấm nút bên dưới để vào chế độ toàn màn hình khi chơi. Nếu bạn thoát toàn màn hình, thông báo này sẽ hiện lại.'}
        </div>
        {fsCapable && (
          <button
            className="btn btn-primary"
            data-testid="enter-fullscreen-btn"
            style={{ width: '100%', justifyContent: 'center', fontSize: 14, padding: '11px 16px' }}
            onClick={handleEnterFs}
          >
            ⛶ Toàn màn hình để chơi
          </button>
        )}
        {showFallback && (
          <div style={{ marginTop: fsCapable ? 12 : 0 }}>
            <div style={{ fontSize: 11, color: 'var(--c-orange)', lineHeight: 1.45, marginBottom: 8 }}>
              {fsCapable
                ? 'Trình duyệt không cho vào toàn màn hình. Hãy xoay ngang màn hình hoặc thêm trang vào Màn hình chính.'
                : 'Trình duyệt trên thiết bị này không hỗ trợ toàn màn hình tự động (ví dụ iOS Safari). Hãy xoay ngang màn hình hoặc thêm trang vào Màn hình chính để chơi ở chế độ toàn màn hình.'}
            </div>
            <button
              className={`btn ${fsCapable ? 'btn-secondary' : 'btn-primary'}`}
              data-testid="dismiss-no-fs-btn"
              style={{ width: '100%', justifyContent: 'center', fontSize: fsCapable ? 12 : 14, padding: fsCapable ? undefined : '11px 16px' }}
              onClick={() => setDismissedNoFs(true)}
            >
              {isPortrait ? 'Tiếp tục chơi (không toàn màn hình)' : 'Tiếp tục chơi (đã xoay ngang)'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Clipboard fallback for non-secure contexts (navigator.clipboard is only
// defined on HTTPS/localhost) ──────────────────────────────────────────────
function legacyCopy(text) {
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    ta.style.top = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

// ─── Dev Toolkit store ────────────────────────────────────────────────────────
// Nothing in the Dev Toolkit renders unless a dev_auth succeeded at some point
// in this browser session (sessionStorage, not localStorage — closing the tab
// locks it again). Normal players never see any of it.
const DevStore = {
  _actions: [],
  unlocked() { try { return sessionStorage.getItem('uu_dev') === '1'; } catch { return false; } },
  creds() { try { return JSON.parse(sessionStorage.getItem('uu_dev_creds') || 'null'); } catch { return null; } },
  unlock(user, pass) {
    try {
      sessionStorage.setItem('uu_dev', '1');
      sessionStorage.setItem('uu_dev_creds', JSON.stringify({ user, pass }));
    } catch { /* private-mode etc. — unlocked for this render at least */ }
  },
  lock() { try { sessionStorage.removeItem('uu_dev'); sessionStorage.removeItem('uu_dev_creds'); } catch {} },
  // Ring of every WS message this client sent, for the DevConsole audit trail.
  logSend(msg) {
    if (!this.unlocked()) return;
    this._actions.push({ seq: this._actions.length + 1, t: Date.now(), src: 'client', kind: 'send:' + msg.type, ...msg });
    if (this._actions.length > 1000) this._actions.splice(0, 200);
  },
  actions() { return this._actions; },
};

// ─── Global UI interaction log (R30 standard) ────────────────────────────────
// Mirrors the server-side match log with the CLIENT's side of the story: every
// message the user triggers (button presses, confirmations, drags) and every
// notification the server pushes to them, plus local UI/animation moments.
// Relayed to the server as ui_event messages (folded into the same trail) and
// kept in a local ring that the 🐛 bug-report form attaches.
const UiRlog = {
  buf: [],
  sender: null,
  _last: {},
  setSender(fn) { this.sender = fn; },
  ev(name, d) {
    const t = Date.now();
    if (this._last[name] && t - this._last[name] < 200) return; // debounce identical bursts
    this._last[name] = t;
    const detail = d == null ? undefined : String(d).slice(0, 160);
    this.buf.push({ t, name, ...(detail != null ? { d: detail } : {}) });
    if (this.buf.length > 600) this.buf.shift();
    try { this.sender?.({ type: 'ui_event', ev: name, d: detail }); } catch { /* never break play */ }
  },
  logSend(msg) {
    if (!msg || msg.type === 'ui_event') return;
    const hint = msg.cardId || msg.action || msg.pct || msg.error || '';
    this.ev('send:' + msg.type, hint ? String(hint) : undefined);
  },
  logRecv(msg) {
    if (!msg || msg.type === 'state_update' || msg.type === 'ui_event') return;
    const hint = msg.error || msg.winner || msg.code || '';
    this.ev('recv:' + msg.type, hint ? String(hint).slice(0, 80) : undefined);
  },
  snapshot() { return this.buf.slice(-400); },
};

// ─── WebSocket hook ───────────────────────────────────────────────────────────
// Key fix: handlers are stored in a ref so they always see current closure state.
// The `on` function itself is stable (never changes), so useEffect([on]) only
// fires once — but the handler fn it stores is always the latest version.
function useGameSocket(serverUrl) {
  const wsRef    = useRef(null);
  const handlers = useRef({});
  const [connected, setConnected] = useState(false);

  // Stable: registers a handler by type (overwrites previous)
  const on = useCallback((type, fn) => { handlers.current[type] = fn; }, []);

  // Stable: sends a message if socket is open
  const send = useCallback((msg) => {
    try { DevStore.logSend(msg); } catch { /* dev logging must never break play */ }
    try { UiRlog.logSend(msg); } catch { /* ditto */ }
    if (wsRef.current?.readyState === WebSocket.OPEN)
      wsRef.current.send(JSON.stringify(msg));
  }, []);

  useEffect(() => {
    let retryTimer = null;

    function connect() {
      const ws = new WebSocket(serverUrl);
      wsRef.current = ws;
      ws.onopen  = () => setConnected(true);
      ws.onclose = () => {
        setConnected(false);
        retryTimer = setTimeout(connect, 2000);
      };
      ws.onerror = () => {};
      ws.onmessage = (e) => {
        try {
          const msg = JSON.parse(e.data);
          try { UiRlog.logRecv(msg); } catch { /* logging must never break play */ }
          // Always call the CURRENT handler (not a stale captured one)
          handlers.current[msg.type]?.(msg);
        } catch {}
      };
    }

    connect();
    return () => {
      clearTimeout(retryTimer);
      wsRef.current?.close();
    };
  }, [serverUrl]); // only reconnect if URL changes

  return { connected, send, on };
}

// ─── Constants ────────────────────────────────────────────────────────────────
const BASE_DECK_META = [
  { id: '2nd_edition', csvName: '2nd Edition Base Deck',             name: '🦄 2nd Edition Base Deck',     color: '#b44fff', ageRating: '14+', cardCount: 127, isDefault: true },
  { id: 'control',     csvName: 'Control Base Deck',                 name: '🛡️ Control Base Deck',         color: '#4fb8ff', ageRating: '14+', cardCount: 150, isDefault: false },
  { id: 'chaos',       csvName: 'Chaos Base Deck',                   name: '🔥 Chaos Base Deck',           color: '#ff9a3c', ageRating: '14+', cardCount: 150, isDefault: false },
  { id: 'nsfw_base',   csvName: 'NSFW Base Deck',                    name: '🔞 NSFW Base Deck',            color: '#ff4fa3', ageRating: '18+', cardCount: 130, adult: true, isDefault: false },
  { id: 'diamond',     csvName: 'Unstable Unicorns Diamond Edition', name: '💎 Diamond Edition Base Deck', color: '#4fffa0', ageRating: '14+', cardCount: 131, isDefault: false },
];
const BASE_DECK_BY_ID = Object.fromEntries(BASE_DECK_META.map(b => [b.id, b]));

const EXP_META = {
  dragons:            { name:'🐲 Dragons',            color:'#ff5533', ageRating:'14+', cardCount:29, desc:'Dragoncorns, Dragon\'s Curse, Dragon Protection, Dragon\'s Fortune, and more.' },
  unicorns_of_legend: { name:'⭐ Unicorns of Legend', color:'#4fb8ff', ageRating:'14+', cardCount:35, desc:'RPG hero unicorns — Paladins, Warlocks, Rogues. Chain Lightning, Fireball, Necromancy.' },
  rainbow_apocalypse: { name:'🌈 Rainbow Apocalypse', color:'#9b59b6', ageRating:'14+', cardCount:36, desc:'Four Unicorns of the Apocalypse (Pestilence, War, Famine, Death) vs Rainbow Sprinkles.' },
  adventures:         { name:'⚔️ Adventures',         color:'#f39c12', ageRating:'14+', cardCount:38, desc:'Pirates, fishermen, bungee jumping unicorns. Choice cards, instants that intercept steals.' },
  nsfw:               { name:'🔞 NSFW',               color:'#ff4fa3', ageRating:'18+', cardCount:32, desc:'Adults-only expansion. Raunchy unicorns with mature mechanics.', adult:true },
  christmas:          { name:'🎄 Christmas',          color:'#c0392b', ageRating:'14+', cardCount:24, desc:'Holiday unicorns — Krampuscorn, Carolers, Gingerbread Stable, and Uneaten Fruitcake.' },
  nightmares:         { name:'👻 Nightmares',         color:'#6c3483', ageRating:'14+', cardCount:35, desc:'Horror unicorns, Phantom that can\'t be destroyed, Nightmare Downgrades, Hex Neigh removes from game.' },
};

const TYPE_LABEL = { baby_unicorn:'Baby', basic_unicorn:'Basic', magical_unicorn:'Magical', magic:'Magic', instant:'Instant', upgrade:'Upgrade', downgrade:'Downgrade' };
const TYPE_BG    = { baby_unicorn:'#1e1a30', basic_unicorn:'#121e30', magical_unicorn:'#1a1030', magic:'#201e08', instant:'#201208', upgrade:'#081a10', downgrade:'#1a0808' };
const TYPE_CLR   = { baby_unicorn:'#b0d4ff', basic_unicorn:'#90bfff', magical_unicorn:'#d4b0ff', magic:'#ffe066', instant:'#ff9a3c', upgrade:'#4fffa0', downgrade:'#ff5555' };
// Every card dimension/font-size below is expressed through this so a single
// --card-scale CSS var (see CardSizeStore / CardSizeControl) resizes every card
// everywhere at once — hand, stable, discard pile, zoom preview, etc. — without
// needing to prop-drill a scale value through the whole render tree.
const sc = (px) => `calc(${px}px * var(--card-scale, 1))`;

// ─── GameCard component (no art controls - art is main-menu only) ─────────────
// ─── Zoom button — used on every card (hand, stable, Nanny Cam) to open the detail modal.
// Sized as a real touch target (not the old ~10x10px hitbox) since this was reported as
// very hard to tap, especially on mobile.
// Hand panel geometry. Presets (slim / normal / wide) and a free drag-resize range.
const HAND_PRESET_W = { min: 208, normal: 268, max: 480 };
const HAND_W_MIN = 180, HAND_W_MAX = 760;
const clampHandW = w => Math.max(HAND_W_MIN, Math.min(HAND_W_MAX, Math.round(w),
  Math.floor((typeof window !== 'undefined' && window.innerWidth ? window.innerWidth : 1280) * 0.6)));
// Own-stable panel height (pinned bottom panel): null = auto (fits content), otherwise a
// user-set pixel height with the panel scrolling. Drag the grip at the panel's top edge.
const STABLE_H_MIN = 120, STABLE_H_MAX = 700;
const clampStableH = h => Math.max(STABLE_H_MIN, Math.min(STABLE_H_MAX, Math.round(h),
  Math.floor((typeof window !== 'undefined' && window.innerHeight ? window.innerHeight : 800) * 0.85)));
const ZOOM_MIN = 0.5, ZOOM_MAX = 2.5;

function ZoomButton({ card, onZoom, small }) {
  const size = small ? 22 : 26;
  return (
    <div
      className="zoom-btn"
      onClick={e => { e.stopPropagation(); UiRlog.ev('ui', 'zoom:' + (card?.name || card?.id || '')); onZoom && onZoom(card); }}
      title="View card detail"
      style={{
        position: 'absolute', bottom: 1, right: 1, zIndex: 10,
        width: size, height: size,
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        background: 'rgba(0,0,0,0.65)', border: '1px solid rgba(255,255,255,0.25)',
        borderRadius: '50%', color: '#fff', fontSize: small ? 10 : 12,
        cursor: 'pointer', userSelect: 'none', lineHeight: 1,
        boxShadow: '0 1px 4px rgba(0,0,0,0.4)',
      }}
    >🔍</div>
  );
}

// Touch long-press → open card detail. Android fires contextmenu on long-press,
// iOS Safari often doesn't, so we time the press ourselves for touch pointers.
function LongPressShell({ onLongPress, children, style, ...rest }) {
  const timerRef = useRef(null);
  const firedRef = useRef(false);
  const startRef = useRef(null);
  const clear = () => { if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; } };
  useEffect(() => clear, []);
  return (
    <div
      {...rest}
      style={style}
      onPointerDown={e => {
        rest.onPointerDown?.(e);
        if (e.pointerType !== 'touch') return;
        firedRef.current = false;
        startRef.current = { x: e.clientX, y: e.clientY };
        clear();
        timerRef.current = setTimeout(() => {
          timerRef.current = null; firedRef.current = true;
          try { navigator.vibrate?.(30); } catch {}
          onLongPress?.();
        }, 500);
      }}
      onPointerMove={e => {
        const s = startRef.current;
        if (timerRef.current && s && Math.hypot(e.clientX - s.x, e.clientY - s.y) > 10) clear();
      }}
      onPointerUp={clear}
      onPointerCancel={clear}
      onClickCapture={e => { if (firedRef.current) { e.stopPropagation(); e.preventDefault(); firedRef.current = false; } }}
    >{children}</div>
  );
}

function GameCard({ card, selected, selectable, onClick, small, artMap }) {
  if (!card) return null;

  const art = artMap?.[card.name] || null;
  const bg  = TYPE_BG[card.type]  || '#1e1035';
  const clr = TYPE_CLR[card.type] || '#fff';
  const motionOn = isAnimEnabled(AnimSettingsStore.load(), 'cardMotion') && (typeof navigator === 'undefined' || !/jsdom/i.test(navigator.userAgent || ''));

  const CardTag = motionOn ? motion.div : 'div';
  const motionProps = motionOn
    ? {
        initial: { scale: 0.84, opacity: 0.5 },
        animate: { scale: selected ? 1.06 : 1, y: selected ? -10 : 0, opacity: 1 },
        transition: { type: 'spring', stiffness: 420, damping: 26 },
      }
    : {};

  return (
    <CardTag
      data-card-id={card.id}
      className={`game-card ${small ? 'game-card-sm' : 'game-card-lg'}${selectable ? ' game-card-selectable' : ''}`}
      onClick={selectable ? onClick : undefined}
      {...motionProps}
      style={{
        width: sc(small ? 58 : 88), height: sc(small ? 82 : 124),
        borderRadius: 10,
        background: bg,
        border: `2px solid ${selected ? '#ff4fa3' : selectable ? 'rgba(79,255,160,0.7)' : 'rgba(255,255,255,0.08)'}`,
        display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'space-between',
        padding: small ? sc(3) : `${sc(5)} ${sc(4)}`,
        cursor: selectable ? 'pointer' : 'default',
        touchAction: 'manipulation',
        transition: 'width 0.15s, height 0.15s, transform 0.15s, box-shadow 0.15s', flexShrink: 0, position: 'relative', overflow: 'hidden', userSelect: 'none',
        ...(motionOn ? {} : { transform: selected ? 'translateY(-10px) scale(1.06)' : 'none' }),
        boxShadow: selected ? '0 8px 24px rgba(255,79,163,0.5)' : selectable ? '0 0 10px rgba(79,255,160,0.25)' : 'none',
      }}
    >
      {/* Custom artwork */}
      {art && <img src={art} alt={card.name} style={{ position:'absolute', inset:0, width:'100%', height:'100%', objectFit:'cover', borderRadius:8 }} />}

      {/* Card content overlay */}
      <div style={{ position:'relative', zIndex:1, display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'space-between', width:'100%', height:'100%', padding: small ? sc(2) : `${sc(4)} ${sc(3)}` }}>
        <div style={{ fontSize: sc(small?5.5:8), color: art?'#fff':clr, fontWeight:800, textAlign:'center', lineHeight:1.1, textShadow: art?'0 1px 4px rgba(0,0,0,1)':'none', background: art?'rgba(0,0,0,0.55)':'transparent', borderRadius:3, padding:`0 ${sc(3)}` }}>
          {TYPE_LABEL[card.type]}
        </div>
        {!art && <div style={{ fontSize: sc(small?16:24) }}>{card.emoji}</div>}
        <div style={{ fontSize: sc(small?5:7), color: art?'#fff':clr, fontWeight:700, textAlign:'center', lineHeight:1.2, textShadow: art?'0 1px 4px rgba(0,0,0,1)':'none', background: art?'rgba(0,0,0,0.6)':'transparent', borderRadius:3, padding:`0 ${sc(3)}`, width:'100%' }}>
          {card.name}
        </div>
        {!small && !art && (
          <div style={{ fontSize: sc(5.5), color:'rgba(255,255,255,0.5)', textAlign:'center', lineHeight:1.3 }}>
            {card.description?.slice(0,60)}{card.description?.length > 60 ? '…' : ''}
          </div>
        )}
      </div>

      {/* Expansion dot */}
      {card.expansion && (
        <div style={{ position:'absolute', top:3, right:3, zIndex:2, width:5, height:5, borderRadius:'50%', background: EXP_META[card.expansion]?.color || '#888' }} />
      )}
    </CardTag>
  );
}

// ─── Card size control — compact +/- with a live percentage, used in the main
// menu and in-game header. Applies instantly via the --card-scale CSS var. ───
function CardSizeControl({ cardScale, setCardScale, compact }) {
  const pct = Math.round((cardScale / CardSizeStore.DEFAULT) * 100);
  const step = 0.1;
  return (
    <div style={{ display:'flex', alignItems:'center', gap:6 }}>
      <button className="btn btn-secondary" style={{ fontSize:12, padding: compact?'4px 9px':'6px 11px', lineHeight:1 }}
        onClick={()=>setCardScale(cardScale - step)} disabled={cardScale <= CardSizeStore.MIN} title="Smaller cards">
        A−
      </button>
      <span style={{ fontSize:11, color:'var(--c-muted)', minWidth:34, textAlign:'center' }} title="Card size">{pct}%</span>
      <button className="btn btn-secondary" style={{ fontSize:12, padding: compact?'4px 9px':'6px 11px', lineHeight:1 }}
        onClick={()=>setCardScale(cardScale + step)} disabled={cardScale >= CardSizeStore.MAX} title="Bigger cards">
        A+
      </button>
    </div>
  );
}

// ─── Card Detail (hover panel) — read-only in-game ───────────────────────────
function CardDetail({ card, artMap }) {
  if (!card) return null;
  const art = artMap?.[card.name] || null;
  return (
    <div className="panel animate-slide-in" style={{ padding:14, fontSize:12 }}>
      {art
        ? <img src={art} alt={card.name} style={{ width:'100%', borderRadius:8, marginBottom:8, maxHeight:120, objectFit:'cover' }} />
        : <div style={{ fontSize:28, textAlign:'center', marginBottom:6 }}>{card.emoji}</div>
      }
      <div style={{ fontWeight:800, fontSize:13, textAlign:'center', marginBottom:3 }}>{card.name}</div>
      <div style={{ fontSize:10, textAlign:'center', opacity:0.55, textTransform:'uppercase', letterSpacing:1, marginBottom:6 }}>
        {TYPE_LABEL[card.type]}{card.expansion ? ` · ${EXP_META[card.expansion]?.name}` : ''}
      </div>
      <div style={{ color:'var(--c-muted)', lineHeight:1.6 }}>{card.description}</div>
    </div>
  );
}

// ─── Art Manager (main menu only) ────────────────────────────────────────────
function normalizeCardNameForMatch(s) {
  return s
    .replace(/\.[a-zA-Z0-9]+$/, '')       // strip file extension
    .replace(/[_\-.]+/g, ' ')             // underscores/dashes/dots → spaces
    .replace(/[^a-zA-Z0-9 ]+/g, ' ')      // drop punctuation (parens, apostrophes, !, etc.)
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function ArtManager({ onClose }) {
  const arts = useArtMap();
  const localArts = ArtStore.local();      // what YOU uploaded (removable); the rest comes from the art/ folder
  const folderInfo = ArtStore.folderInfo;
  const [rescanning, setRescanning] = useState(false);
  const [filter, setFilter] = useState('');
  const [uploadFor, setUploadFor] = useState(null);  // card name to upload for
  const [customName, setCustomName] = useState('');  // manual card name entry
  const [bulkBusy, setBulkBusy]   = useState(false);
  const [bulkResult, setBulkResult] = useState(null); // { matched:[], unmatched:[] }
  const fileRef = useRef(null);
  const folderRef = useRef(null);

  const [view, setView] = useState('all');          // 'all' | 'have' | 'missing'
  const [deckFilter, setDeckFilter] = useState('all'); // 'all' | baseDeck id | 'expansions'
  const [copied, setCopied] = useState(null);       // expected file name just copied

  const refresh = () => {};   // the store notifies; useArtMap re-renders on its own
  const q = filter.trim().toLowerCase();
  const cardDecks = folderInfo?.cardDecks || {};
  const matchesDeck = (name, explicitBaseDeck, explicitExpansion) => {
    if (deckFilter === 'all') return true;
    const bd = explicitBaseDeck !== undefined ? explicitBaseDeck : (cardDecks[name] || null);
    if (deckFilter === 'expansions') return !!explicitExpansion || (!bd && !(name in cardDecks));
    return bd === deckFilter;
  };
  const artNames = Object.keys(arts).filter(n => n.toLowerCase().includes(q) && matchesDeck(n, cardDecks[n] || null, null));
  // Cards with NO art at all (neither the folder nor your uploads cover them) — shown so you can
  // see what's still needed, and exactly what to name the file.
  const missingAll = (folderInfo?.missing || []).filter(m => !(m.name in arts));
  const missingCards = missingAll.filter(m => (!q || m.name.toLowerCase().includes(q) || m.expected.toLowerCase().includes(q)) && matchesDeck(m.name, m.baseDeck, m.expansion));
  const showHave = view !== 'missing', showMissing = view !== 'have';
  const copyExpected = (text) => {
    const done = () => { setCopied(text); setTimeout(() => setCopied(c => c === text ? null : c), 1500); };
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(done, () => { if (legacyCopy(text)) done(); });
    else if (legacyCopy(text)) done();
  };

  const handleFile = (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const targetName = uploadFor || customName.trim();
    if (!targetName) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      ArtStore.set(targetName, ev.target.result);
      refresh();
      setUploadFor(null);
      setCustomName('');
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const triggerUpload = (name) => {
    setUploadFor(name);
    fileRef.current?.click();
  };

  const triggerNew = () => {
    if (!customName.trim()) return;
    setUploadFor(customName.trim());
    fileRef.current?.click();
  };

  // Bulk-import: pick a folder of images and, for every image whose filename
  // matches a real card name (ignoring punctuation/case/extension — e.g.
  // "baby_unicorn_red.png" or "Baby Unicorn (Red).jpg" both match "Baby Unicorn
  // (Red)"), set it as that card's art automatically. Cards the folder doesn't
  // contain images for, or files that don't match a card name, are left alone.
  const handleFolder = async (e) => {
    const files = Array.from(e.target.files || []).filter(f => f.type.startsWith('image/'));
    e.target.value = '';
    if (!files.length) return;
    setBulkBusy(true);
    setBulkResult(null);
    try {
      const res = await fetch(`${API_BASE}/api/card-names`);
      if (!res.ok) throw new Error('card-names fetch failed');
      const cardNames = await res.json(); // [{name, expansion}]
      const byNormalized = new Map();
      for (const { name } of cardNames) {
        const key = normalizeCardNameForMatch(name);
        // If two card names normalize to the same thing (rare), keep the first —
        // still far better than importing nothing for either.
        if (!byNormalized.has(key)) byNormalized.set(key, name);
      }

      const readAsDataUrl = (file) => new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = ev => resolve(ev.target.result);
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });

      const matched = [];
      const unmatched = [];
      const overflow = [];   // matched a card, but the browser had no room to keep it
      for (const file of files) {
        // webkitRelativePath preserves the filename even though we read a whole
        // folder; fall back to .name if the browser doesn't set it.
        const rawName = (file.webkitRelativePath || file.name).split('/').pop();
        const key = normalizeCardNameForMatch(rawName);
        const cardName = byNormalized.get(key);
        if (!cardName) { unmatched.push(rawName); continue; }
        try {
          const dataUrl = await readAsDataUrl(file);
          if (ArtStore.set(cardName, dataUrl)) matched.push(cardName);
          else overflow.push(rawName);
        } catch {
          unmatched.push(rawName);
        }
      }
      refresh();
      setBulkResult({ matched, unmatched, overflow });
    } catch (err) {
      setBulkResult({ matched:[], unmatched:[], error: 'Could not look up card names from the server — try again.' });
    } finally {
      setBulkBusy(false);
    }
  };

  return (
    <div style={{ position:'fixed', inset:0, background:'rgba(0,0,0,0.85)', zIndex:1000, display:'flex', alignItems:'center', justifyContent:'center', padding:10 }} onClick={onClose}>
      <div className="panel art-manager-modal" style={{ width:'100%', maxWidth:640, maxHeight:'92dvh', display:'flex', flexDirection:'column', overflow:'hidden' }} onClick={e=>e.stopPropagation()}>

      {/* Header */}
        <div className="art-manager-header" style={{ padding:'12px 16px', borderBottom:'1px solid var(--c-border)', display:'flex', justifyContent:'space-between', alignItems:'flex-start', flexShrink:0 }}>
          <div>
            <div style={{ fontWeight:800, fontSize:17 }}>🖼 Card Art Manager</div>
            <div className="art-manager-subtitle" style={{ fontSize:11, color:'var(--c-muted)', marginTop:3, lineHeight:1.5 }}>
              Upload custom artwork for any card. Art is saved in your browser and persists between sessions.<br/>
              Type the exact card name (e.g. <em>Narwhal Unicorn</em>, <em>Neigh!</em>, <em>Rainbow Mane</em>) then upload an image.
            </div>
          </div>
          <button className="btn btn-secondary" style={{ fontSize:12, flexShrink:0, marginLeft:12 }} onClick={onClose}>✕ Close</button>
        </div>

        {/* Scrollable body (upload tools + sticky search/filter chips + art grid) */}
        <div className="art-manager-scroll" style={{ flex:1, minHeight:0, overflowY:'auto', WebkitOverflowScrolling:'touch' }}>
        {/* Add new art */}
        <div style={{ padding:'12px 16px', borderBottom:'1px solid var(--c-border)', background:'rgba(180,79,255,0.05)' }}>
          <div style={{ background:'rgba(79,255,160,0.07)', border:'1px solid rgba(79,255,160,0.25)', borderRadius:8, padding:'8px 10px', marginBottom:12, fontSize:11, lineHeight:1.55 }}>
            <div style={{ display:'flex', alignItems:'center', gap:8, flexWrap:'wrap' }}>
              <strong>📁 Server art folder</strong>
              {!folderInfo ? <span style={{ color:'var(--c-muted)' }}>checking…</span>
                : !folderInfo.folderFound ? <span style={{ color:'var(--c-muted)' }}>no <code>art/</code> folder found on the server</span>
                : <span style={{ color:'var(--c-green)' }}>{folderInfo.matched} of {folderInfo.totalCards} cards have art, loaded automatically</span>}
              <button className="btn btn-secondary" style={{ fontSize:10, padding:'3px 8px', marginLeft:'auto' }} disabled={rescanning}
                onClick={async()=>{ setRescanning(true); await ArtStore.loadFolder(true); setRescanning(false); }}>
                {rescanning ? '⏳' : '🔄 Rescan'}
              </button>
            </div>
            <div style={{ color:'var(--c-muted)' }}>
              Drop images named after cards (e.g. <em>Alluring Narwhal.png</em>) into the project's <code>art/</code> folder — no importing needed.
              Anything you upload below overrides the folder.
            </div>
            {folderInfo?.unmatched?.length > 0 && (
              <div style={{ color:'var(--c-orange)', marginTop:3 }}>
                ⚠ {folderInfo.unmatched.length} file{folderInfo.unmatched.length===1?'':'s'} in the folder didn't match any card name: {folderInfo.unmatched.slice(0,6).join(', ')}{folderInfo.unmatched.length>6?`, +${folderInfo.unmatched.length-6} more`:''}
              </div>
            )}
          </div>
          <div style={{ fontSize:11, color:'var(--c-muted)', textTransform:'uppercase', letterSpacing:1, marginBottom:8 }}>Add Art for a Card</div>
          <div style={{ display:'flex', gap:8 }}>
            <input
              className="input"
              placeholder="Exact card name (e.g. Dragon Unicorn)…"
              value={customName}
              onChange={e => setCustomName(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && triggerNew()}
              style={{ flex:1 }}
            />
            <button className="btn btn-primary" style={{ fontSize:12, padding:'8px 14px' }} onClick={triggerNew} disabled={!customName.trim()}>
              📁 Upload Image
            </button>
          </div>

          <div style={{ display:'flex', alignItems:'center', gap:10, marginTop:12, paddingTop:12, borderTop:'1px dashed rgba(255,255,255,0.12)' }}>
            <button className="btn btn-secondary" style={{ fontSize:12, padding:'8px 14px', flexShrink:0 }}
              onClick={()=>folderRef.current?.click()} disabled={bulkBusy}>
              {bulkBusy ? '⏳ Importing…' : '📂 Bulk Import from Folder'}
            </button>
            <div style={{ fontSize:10.5, color:'var(--c-muted)', lineHeight:1.4 }}>
              Optional: pick a folder of images — any file named after a card (e.g. <em>Neigh.png</em>, <em>baby_unicorn_red.jpg</em>) is matched automatically and applied to every card at once.
            </div>
          </div>

          {bulkResult && (
            <div style={{ marginTop:10, fontSize:11, lineHeight:1.6, background:'rgba(0,0,0,0.25)', borderRadius:8, padding:'8px 10px' }}>
              {bulkResult.error ? (
                <div style={{ color:'var(--c-danger, #ff6b6b)' }}>{bulkResult.error}</div>
              ) : (
                <>
                  <div>✅ Imported art for <strong>{bulkResult.matched.length}</strong> card{bulkResult.matched.length===1?'':'s'}.</div>
                  {bulkResult.overflow?.length > 0 && (
                    <div style={{ color:'var(--c-orange)', marginTop:4 }}>
                      ⚠ {bulkResult.overflow.length} image{bulkResult.overflow.length===1?'':'s'} matched a card but did NOT fit in your browser's storage (~5 MB). For a full set, put the images in the server's <code>art/</code> folder instead — they load automatically with no size limit.
                    </div>
                  )}
                  {bulkResult.unmatched.length > 0 && (
                    <div style={{ color:'var(--c-muted)', marginTop:4 }}>
                      ⚠ {bulkResult.unmatched.length} file{bulkResult.unmatched.length===1?'':'s'} didn't match a card name and {bulkResult.unmatched.length===1?'was':'were'} skipped: {bulkResult.unmatched.slice(0,8).join(', ')}{bulkResult.unmatched.length>8?`, +${bulkResult.unmatched.length-8} more`:''}
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>

        {/* Search & filter chips (sticky inside scroll area so Has art / Missing art are always reachable) */}
        <div style={{ padding:'10px 16px', borderBottom:'1px solid var(--c-border)', display:'flex', flexDirection:'column', gap:8, position:'sticky', top:0, zIndex:2, background:'var(--c-surface)' }}>
          <input className="input" placeholder="Search cards or file names…" value={filter} onChange={e=>setFilter(e.target.value)} />
          <div style={{ display:'flex', gap:6, flexWrap:'wrap' }}>
            {[['all','All'], ['have',`✅ Has art (${Object.keys(arts).length})`], ['missing',`🚫 Missing art (${missingAll.length})`]].map(([k, label]) => (
              <button key={k} className={`btn ${view===k ? 'btn-primary' : 'btn-secondary'}`} style={{ fontSize:11, padding:'4px 10px' }} onClick={()=>setView(k)}>{label}</button>
            ))}
          </div>
          <div style={{ display:'flex', gap:5, flexWrap:'wrap', alignItems:'center' }}>
            <span style={{ fontSize:10, color:'var(--c-muted)', fontWeight:700 }}>Base / Deck:</span>
            {[['all','All Decks'], ...BASE_DECK_META.map(b => [b.id, b.name]), ['expansions','📦 Expansions']].map(([k, label]) => (
              <button key={k} className={`btn ${deckFilter===k ? 'btn-primary' : 'btn-secondary'}`} style={{ fontSize:10, padding:'3px 8px' }} onClick={()=>setDeckFilter(k)}>{label}</button>
            ))}
          </div>
        </div>

        {/* Art grid */}
        <div style={{ padding:16 }}>
          {showHave && (
            artNames.length === 0 ? (
              view === 'have' && (
                <div style={{ textAlign:'center', color:'var(--c-muted)', padding:'30px 20px', lineHeight:2 }}>
                  {Object.keys(arts).length === 0
                    ? <>No art yet.<br/>Drop images into the server's <code>art/</code> folder, or upload one above.</>
                    : 'No matches for that search.'}
                </div>
              )
            ) : (
              <>
                {view === 'all' && <div style={{ fontSize:11, color:'var(--c-green)', textTransform:'uppercase', letterSpacing:1, marginBottom:8 }}>✅ Has art ({artNames.length})</div>}
                <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fill, minmax(130px, 1fr))', gap:12, marginBottom:20 }}>
                  {artNames.map(name => (
                    <div key={name} style={{ background:'rgba(255,255,255,0.04)', borderRadius:10, padding:10, border:'1px solid rgba(255,255,255,0.08)' }}>
                      <img src={arts[name]} alt={name} style={{ width:'100%', height:80, objectFit:'cover', borderRadius:6, marginBottom:7, display:'block' }} />
                      <div style={{ fontSize:11, fontWeight:700, marginBottom:3, lineHeight:1.3, wordBreak:'break-word' }}>{name}</div>
                      {cardDecks[name] && BASE_DECK_BY_ID[cardDecks[name]] && (
                        <div style={{ fontSize:9, color: BASE_DECK_BY_ID[cardDecks[name]].color, marginBottom:3, fontWeight:700 }}>
                          {BASE_DECK_BY_ID[cardDecks[name]].csvName}
                        </div>
                      )}
                      <div style={{ fontSize:9.5, color: name in localArts ? 'var(--c-purple)' : 'var(--c-green)', marginBottom:5 }}>
                        {name in localArts ? (name in ArtStore.folder ? '🖼 your upload (overrides folder)' : '🖼 your upload') : '📁 from art folder'}
                      </div>
                      <div style={{ display:'flex', gap:5 }}>
                        <button className="btn btn-secondary" style={{ fontSize:10, padding:'4px 6px', flex:1 }} onClick={()=>triggerUpload(name)}>{name in localArts ? 'Replace' : 'Override'}</button>
                        {name in localArts && <button className="btn btn-danger" style={{ fontSize:10, padding:'4px 6px' }} title={name in ArtStore.folder ? 'Remove your upload (the folder art shows again)' : 'Remove'} onClick={()=>{ ArtStore.remove(name); refresh(); }}>✕</button>}
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )
          )}

          {showMissing && (
            !folderInfo ? (
              <div style={{ textAlign:'center', color:'var(--c-muted)', padding:'20px' }}>Checking which cards have art…</div>
            ) : missingCards.length === 0 ? (
              view === 'missing' && (
                <div style={{ textAlign:'center', color:'var(--c-muted)', padding:'30px 20px', lineHeight:2 }}>
                  {missingAll.length === 0 ? '🎉 Every card has art.' : 'No matches for that search.'}
                </div>
              )
            ) : (
              <>
                <div style={{ fontSize:11, color:'var(--c-orange)', textTransform:'uppercase', letterSpacing:1, marginBottom:4 }}>🚫 Missing art ({missingCards.length})</div>
                <div style={{ fontSize:10.5, color:'var(--c-muted)', marginBottom:8, lineHeight:1.5 }}>
                  Name the image file exactly like the <em>expected file</em> shown (any image type works; capital letters and punctuation are forgiven) and drop it in the <code>art/</code> folder, then press Rescan.
                </div>
                <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fill, minmax(170px, 1fr))', gap:12 }}>
                  {missingCards.map(m => (
                    <div key={m.name} style={{ background:'rgba(255,170,60,0.05)', borderRadius:10, padding:10, border:'1px dashed rgba(255,170,60,0.45)' }}>
                      <div style={{ width:'100%', height:80, borderRadius:6, marginBottom:7, display:'flex', alignItems:'center', justifyContent:'center', background:'rgba(0,0,0,0.25)', fontSize:26, opacity:0.7 }} aria-label="no art">🚫</div>
                      <div style={{ fontSize:11, fontWeight:700, marginBottom:2, lineHeight:1.3, wordBreak:'break-word' }}>{m.name}</div>
                      {(m.expansion || (m.baseDeck && BASE_DECK_BY_ID[m.baseDeck])) && (
                        <div style={{ fontSize:9, color: m.baseDeck ? BASE_DECK_BY_ID[m.baseDeck]?.color : 'var(--c-muted)', marginBottom:4, fontWeight: m.baseDeck ? 700 : 400 }}>
                          {m.expansion ? (EXP_META[m.expansion]?.name || m.expansion) : BASE_DECK_BY_ID[m.baseDeck]?.csvName}
                        </div>
                      )}
                      <div style={{ fontSize:9, color:'var(--c-muted)', textTransform:'uppercase', letterSpacing:0.5 }}>Expected file</div>
                      <button title="Click to copy" onClick={()=>copyExpected(m.expected)}
                        style={{ display:'block', width:'100%', textAlign:'left', fontFamily:'monospace', fontSize:10.5, color:'var(--c-yellow)', background:'rgba(0,0,0,0.3)', border:'1px solid rgba(255,255,255,0.1)', borderRadius:5, padding:'3px 6px', margin:'2px 0 5px', cursor:'pointer', wordBreak:'break-all' }}>
                        {copied === m.expected ? '✓ copied' : m.expected}
                      </button>
                      {m.nearMiss?.length > 0 && (
                        <div style={{ fontSize:9.5, color:'var(--c-orange)', lineHeight:1.4, marginBottom:5, wordBreak:'break-word' }}>
                          ⚠ Close match in the folder: <strong>{m.nearMiss.join(', ')}</strong> — rename it?
                        </div>
                      )}
                      <button className="btn btn-secondary" style={{ fontSize:10, padding:'4px 6px', width:'100%' }} onClick={()=>triggerUpload(m.name)}>Upload art</button>
                    </div>
                  ))}
                </div>
              </>
            )
          )}
        </div>
        </div>

        <div className="art-manager-footer" style={{ padding:'8px 16px', borderTop:'1px solid var(--c-border)', fontSize:11, color:'var(--c-muted)', display:'flex', justifyContent:'space-between', flexWrap:'wrap', gap:6, flexShrink:0 }}>
          <span>{Object.keys(arts).length} with art ({Object.keys(localArts).length} yours, {Object.keys(arts).length - Object.keys(localArts).filter(n=>n in arts).length} from the art folder){folderInfo ? ` · ${missingAll.length} missing` : ''}</span>
          <span>Your uploads live in this browser; folder art is shared by everyone</span>
        </div>
      </div>

      <input ref={fileRef} type="file" accept="image/*" style={{ display:'none' }} onChange={handleFile} />
      <input ref={folderRef} type="file" accept="image/*" multiple webkitdirectory="" directory="" style={{ display:'none' }} onChange={handleFolder} />
    </div>
  );
}

// ─── Stable component ─────────────────────────────────────────────────────────
function Stable({ player, isMe, isCurrentTurn, statusBadge, onCardSelect, selectedCardId, selectedCardIds, highlight, winCondition, artMap, onHover, onZoom, allowOwnClick, castingCard, castBlocked, castUnchain, castExploding, castTearing, heldCardIds, dragKind, dragValidIds, dragDim, dragArmedCid, dragArmedPanel, suggestIds, suggestDim, onZoomBoard, multiDrag, onCardDrag }) {
  const count = player.unicornCount || 0;
  const close = count >= (winCondition || 7) - 1;

  const castRef = useRef(null);
  useEffect(() => {
    if (castingCard && castRef.current) {
      castRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [castingCard]);

  const unicorns   = player.stable.filter(c => ['baby_unicorn','basic_unicorn','magical_unicorn'].includes(c.type));
  const modifiers  = player.stable.filter(c => c.type === 'upgrade' || c.type === 'downgrade');

  const renderCard = (card) => {
    const isHeld = !!heldCardIds?.has(card.id);
    // Purple pulse = legal target (suggestion layer: live drag OR an open pick prompt);
    // drop-armed flips the hovered one to green. Non-targets dim out.
    const glow = (dragKind === 'card' || dragKind === 'any') && !!dragValidIds?.has(card.id);
    const suggest = !glow && !!suggestIds?.has(card.id);
    const dim = (!!dragDim || !!suggestDim) && !glow && !suggest;
    return (
      <LongPressShell key={card.id} onLongPress={() => onZoom && onZoom(card)}
        className={`stable-card-shell${(glow || suggest) ? ' drag-target-card' : ''}${glow && dragArmedCid === card.id ? ' drop-armed' : ''}${dim ? ' drag-dim' : ''}`}
        style={{ position:'relative', display:'inline-block', opacity: isHeld ? 0.96 : 1, touchAction: (glow || multiDrag) ? 'none' : undefined }}
        onPointerDown={multiDrag ? (ev => onCardDrag?.(ev, card)) : undefined}
        onMouseEnter={()=>onHover&&onHover(card)}
        onMouseLeave={()=>onHover&&onHover(null)}
        onContextMenu={e=>{ e.preventDefault(); onZoom&&onZoom(card); }}>
        <GameCard card={card} small artMap={artMap}
          selectable={!isHeld && ((highlight && !isMe) || (allowOwnClick && isMe))}
          selected={selectedCardId === card.id || !!selectedCardIds?.includes(card.id)}
          onClick={isHeld ? undefined : (() => onCardSelect?.(player.id, card.id))}
        />
        <ZoomButton card={card} onZoom={onZoom} small />
      </LongPressShell>
    );
  };

  return (
    <div data-stable-pid={player.id} className={`stable-panel${highlight ? ' stable-target-highlight' : ''}${dragKind === 'panel' ? ' drag-target-panel' : ''}${dragKind === 'panel' && dragArmedPanel ? ' drop-armed' : ''}`} style={{
      border:`2px solid ${highlight ? 'rgba(180,79,255,0.8)' : isCurrentTurn ? '#ffe066' : isMe ? 'rgba(180,79,255,0.7)' : 'rgba(255,255,255,0.07)'}`,
      borderRadius:12, padding:'8px 10px',
      background: isMe ? 'rgba(180,79,255,0.05)' : isCurrentTurn ? 'rgba(255,224,102,0.04)' : 'rgba(255,255,255,0.015)',
      boxShadow: highlight ? '0 0 20px rgba(180,79,255,0.25)' : isCurrentTurn ? '0 0 18px rgba(255,224,102,0.35)' : 'none', transition:'all 0.2s',
    }}>
      <div style={{ display:'flex', alignItems:'center', gap:8, marginBottom:6, flexWrap:'wrap' }}>
        <span style={{ fontWeight:800, fontSize:13, color: isCurrentTurn ? 'var(--c-yellow)' : isMe ? 'var(--c-purple)' : 'var(--c-text)' }}>
          {player.isBot && (
            <span
              className={`bot-icon${isCurrentTurn ? ' bot-icon-turn' : ''}`}
              title={player.autoBot ? 'Player left — a bot is playing this seat' : 'Bot'}
              aria-label={player.autoBot ? 'Bot taking over a disconnected player' : 'Bot'}
            >🤖</span>
          )}{player.name}{isMe ? ' (you)' : ''}
        </span>
        {statusBadge && (
          <span style={{
            background: statusBadge.bg,
            color: statusBadge.color,
            border: `1px solid ${statusBadge.border}`,
            borderRadius: 20, padding: '1px 8px', fontSize: 10, fontWeight: 700,
          }}>
            {statusBadge.text}
          </span>
        )}
        <span style={{ background: close ? 'rgba(255,224,102,0.25)' : 'rgba(180,79,255,0.2)', borderRadius:20, padding:'1px 8px', fontSize:11, fontWeight:700, color: close ? 'var(--c-yellow)' : 'var(--c-purple)' }}>
          {count}/{winCondition || 7} 🦄
        </span>
        {/* Hand count badge */}
        {!isMe && (
          <span style={{ fontSize:10, color:'var(--c-muted)', background:'rgba(255,255,255,0.06)', borderRadius:20, padding:'1px 6px' }}>
            🃏{player.handCount}
          </span>
        )}
        {!player.connected && (player.autoBot
          ? <span style={{ fontSize:10, color:'var(--c-purple)' }}>● left · bot playing</span>
          : <span style={{ fontSize:10, color:'var(--c-red)' }}>● offline</span>)}
        {(player.handLimit || 7) < 7 && <span style={{ fontSize:10, color:'var(--c-red)', background:'rgba(255,85,85,0.15)', borderRadius:4, padding:'1px 5px' }}>hand≤{player.handLimit}</span>}
        {onZoomBoard && (
          <button title="Zoom this board (big cards, pinch-friendly)" aria-label="Zoom this player's board"
            onClick={onZoomBoard}
            style={{ marginLeft:'auto', background:'rgba(255,255,255,0.08)', border:'1px solid var(--c-border)', borderRadius:20, padding:'1px 8px', fontSize:10, cursor:'pointer', color:'var(--c-text)', fontWeight:700 }}>
            🔍⤢
          </button>
        )}
      </div>

      {/* Activating / casting card displayed directly in this player's area.
          While a Neigh against it is up for votes the chip stays, bound in red chains. */}
      {castingCard && (
        <div
          ref={castRef}
          data-cast-for={player.id}
          className={`cast-chip${castBlocked ? ' cast-blocked' : ''}${castExploding ? ' cast-exploding' : ''}${castTearing ? ' cast-tearing' : ''}`}
          onMouseEnter={()=>onHover&&onHover(castingCard)}
          onMouseLeave={()=>onHover&&onHover(null)}
          onClick={()=>onZoom&&onZoom(castingCard)}
          onContextMenu={e=>{ e.preventDefault(); onZoom&&onZoom(castingCard); }}
          title="Click to view card detail"
          style={{
            display:'inline-flex', alignItems:'center', gap:8, padding:'4px 10px', marginBottom:6,
            borderRadius:10, cursor: onZoom ? 'zoom-in' : 'default',
            background: (castBlocked || castExploding) ? 'rgba(255,45,45,0.13)' : 'rgba(255,224,102,0.14)',
            border: (castBlocked || castExploding) ? '1.5px solid rgba(255,45,45,0.85)' : '1.5px solid rgba(255,224,102,0.78)',
            boxShadow: (castBlocked || castExploding) ? '0 0 18px rgba(255,45,45,0.45)' : '0 0 18px rgba(255,224,102,0.35)',
          }}
        >
          <LongPressShell onLongPress={()=>onZoom&&onZoom(castingCard)}
            className="cast-card-face"
            style={{ position:'relative', display:'inline-block' }}>
            <GameCard card={castingCard} small artMap={artMap} />
            <ZoomButton card={castingCard} onZoom={onZoom} small />
          </LongPressShell>
          <div style={{ fontSize:10, lineHeight:1.35 }}>
            <div style={{ fontWeight:900, color: (castBlocked || castExploding) ? '#ff5555' : '#ffe066', textTransform:'uppercase', letterSpacing:0.5 }}>
              {castExploding ? '💥 Neighed!' : castBlocked ? '🚫 Neighed!' : '✨ Activating'}
            </div>
            <div style={{ fontWeight:800, color:'#fff' }}>{castingCard.emoji} {castingCard.name}</div>
            {castBlocked && !castExploding && <div style={{ color:'var(--c-muted)' }}>waiting for a counter-Neigh…</div>}
            {castExploding && <div style={{ color:'#ffb3b3' }}>Neigh succeeded!</div>}
          </div>
          {castBlocked && !castExploding && <div className="cast-chains" aria-hidden="true">⛓️⛓️⛓️</div>}
          {castUnchain && (
            <div className="cast-unchain-fx" aria-hidden="true">
              <span className="cu-l">⛓️</span><span className="cu-b">💥</span><span className="cu-r">⛓️</span>
            </div>
          )}
        </div>
      )}

      {/* Unicorn row */}
      <div className="card-row" style={{ display:'flex', flexWrap:'wrap', gap:4, minHeight:36 }}>
        {unicorns.length === 0 && modifiers.length === 0
          ? <div style={{ color:'var(--c-muted)', fontSize:11, fontStyle:'italic' }}>Empty stable</div>
          : unicorns.length === 0
            ? <div style={{ color:'var(--c-muted)', fontSize:11, fontStyle:'italic', alignSelf:'center' }}>No unicorns</div>
            : unicorns.map(renderCard)
        }
      </div>

      {/* Upgrades / Downgrades row — only shown when present */}
      {modifiers.length > 0 && (
        <div className="card-row" style={{ display:'flex', flexWrap:'wrap', gap:4, marginTop:5, paddingTop:5, borderTop:'1px solid rgba(255,255,255,0.07)' }}>
          {modifiers.map(renderCard)}
        </div>
      )}
      {/* Nanny Cam: show this player's hand to all viewers (server sends hand when handVisible) */}
      {!isMe && player.handVisible && player.hand && player.hand.length > 0 && (
        <div style={{ marginTop:8, borderTop:'1px solid rgba(255,200,0,0.2)', paddingTop:6 }}>
          <div style={{ fontSize:9, color:'rgba(255,200,0,0.7)', textTransform:'uppercase', letterSpacing:1, marginBottom:4 }}>
            📷 Nanny Cam — hand visible
          </div>
          <div style={{ display:'flex', flexWrap:'wrap', gap:3 }}>
            {player.hand.map(card => (
              <LongPressShell key={card.id} onLongPress={() => onZoom && onZoom(card)}
                style={{ position:'relative', display:'inline-block' }}
                onMouseEnter={()=>onHover&&onHover(card)}
                onMouseLeave={()=>onHover&&onHover(null)}
                onContextMenu={e=>{ e.preventDefault(); onZoom&&onZoom(card); }}>
                <GameCard card={card} small artMap={artMap} />
                <ZoomButton card={card} onZoom={onZoom} small />
              </LongPressShell>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Game Log ─────────────────────────────────────────────────────────────────
function GameLog({ log }) {
  const ref = useRef(null);
  useEffect(() => { if (ref.current) ref.current.scrollTop = ref.current.scrollHeight; }, [log]);
  return (
    <div ref={ref} className="game-log-box" style={{ height:120, overflowY:'auto', background:'rgba(0,0,0,0.3)', borderRadius:8, padding:'8px 10px', fontSize:11, lineHeight:1.9, color:'var(--c-muted)' }}>
      {log?.map((e, i) => (
        <div key={i} style={{ color: i === log.length-1 ? 'var(--c-text)' : undefined }}>{e.msg}</div>
      ))}
    </div>
  );
}

// ─── Expansion toggle card ────────────────────────────────────────────────────
function ExpCard({ id, enabled, onToggle, disabled }) {
  const m   = EXP_META[id];
  const hex = m.color.replace('#','');
  const rgb = [0,2,4].map(i => parseInt(hex.slice(i,i+2),16)).join(',');
  return (
    <div onClick={disabled ? undefined : onToggle} style={{
      border:`2px solid ${enabled ? m.color : 'rgba(255,255,255,0.1)'}`, borderRadius:12, padding:'11px 14px',
      cursor: disabled ? 'default' : 'pointer', transition:'all 0.2s', opacity: disabled ? 0.6 : 1,
      background: enabled ? `rgba(${rgb},0.08)` : 'rgba(255,255,255,0.02)',
      boxShadow: enabled ? `0 0 18px rgba(${rgb},0.12)` : 'none',
    }}>
      <div style={{ display:'flex', justifyContent:'space-between', alignItems:'flex-start', gap:8 }}>
        <div style={{ flex:1 }}>
          <div style={{ display:'flex', alignItems:'center', gap:8, marginBottom:3 }}>
            <span style={{ fontWeight:800, fontSize:14, color: enabled ? m.color : 'var(--c-text)' }}>{m.name}</span>
            <span style={{ fontSize:9, borderRadius:4, padding:'1px 5px', fontWeight:700, background: m.ageRating==='18+' ? 'rgba(255,85,85,0.2)' : 'rgba(255,255,255,0.1)', color: m.ageRating==='18+' ? 'var(--c-red)' : 'var(--c-muted)' }}>{m.ageRating}</span>
            <span style={{ fontSize:10, color:'var(--c-muted)' }}>{m.cardCount} cards</span>
          </div>
          <div style={{ fontSize:11, color:'var(--c-muted)', lineHeight:1.5 }}>{m.desc}</div>
          {m.adult && <div style={{ fontSize:10, color:'var(--c-red)', marginTop:3, fontWeight:700 }}>⚠ Adult content — 18+ only</div>}
        </div>
        <div style={{ width:22, height:22, borderRadius:'50%', flexShrink:0, border:`2px solid ${enabled ? m.color : 'rgba(255,255,255,0.2)'}`, background: enabled ? m.color : 'transparent', display:'flex', alignItems:'center', justifyContent:'center', color:'white', fontSize:12, fontWeight:800, transition:'all 0.2s' }}>
          {enabled ? '✓' : ''}
        </div>
      </div>
    </div>
  );
}

// ─── Card Zoom modal ──────────────────────────────────────────────────────────
function CardZoom({ card, artMap, onClose }) {
  useEffect(() => {
    if (!card) return;
    const onKey = (e) => { if (e.key === 'Escape') onClose?.(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [card, onClose]);
  if (!card) return null;
  const art = artMap?.[card.name] || null;
  const bg  = TYPE_BG[card.type]  || '#1e1035';
  const clr = TYPE_CLR[card.type] || '#fff';
  const motionOn = isAnimEnabled(AnimSettingsStore.load(), 'cardMotion') && (typeof navigator === 'undefined' || !/jsdom/i.test(navigator.userAgent || ''));
  return (
    <div onClick={onClose} style={{ position:'fixed', inset:0, background:'rgba(0,0,0,0.82)', zIndex:950,
      display:'flex', alignItems:'center', justifyContent:'center', cursor:'pointer', perspective: 1000 }}>
      <motion.div
        onClick={e=>e.stopPropagation()}
        initial={motionOn ? { rotateY: -80, scale: 0.72, opacity: 0 } : false}
        animate={{ rotateY: 0, scale: 1, opacity: 1 }}
        transition={{ type: 'spring', stiffness: 320, damping: 24 }}
        style={{ background:'var(--c-surface)', borderRadius:18, padding:20,
          maxWidth:340, width:'90vw', maxHeight:'92dvh', overflowY:'auto', boxShadow:'0 20px 60px rgba(0,0,0,0.8)', cursor:'default' }}
      >
        {/* Large card art / emoji */}
        <div style={{ width:'100%', aspectRatio:'3/4', maxHeight:260, borderRadius:12, overflow:'hidden',
          background:bg, display:'flex', alignItems:'center', justifyContent:'center',
          marginBottom:14, position:'relative', border:`3px solid ${clr}33` }}>
          {art
            ? <img src={art} alt={card.name} style={{ width:'100%', height:'100%', objectFit:'cover' }} />
            : <div style={{ fontSize:72 }}>{card.emoji}</div>
          }
          <div style={{ position:'absolute', top:8, left:8, fontSize:10, fontWeight:800,
            background:'rgba(0,0,0,0.7)', color:clr, borderRadius:6, padding:'2px 7px',
            textTransform:'uppercase', letterSpacing:1 }}>
            {TYPE_LABEL[card.type]}
          </div>
          {card.expansion && (
            <div style={{ position:'absolute', top:8, right:8, fontSize:10,
              background: EXP_META[card.expansion]?.color||'#888', color:'#fff',
              borderRadius:6, padding:'2px 7px', fontWeight:700 }}>
              {EXP_META[card.expansion]?.name||card.expansion}
            </div>
          )}
        </div>
        {/* Card info */}
        <div style={{ fontWeight:900, fontSize:18, marginBottom:6, textAlign:'center' }}>
          {card.emoji} {card.name}
        </div>
        <div style={{ fontSize:11, color:'var(--c-muted)', textAlign:'center', textTransform:'uppercase',
          letterSpacing:1, marginBottom:12 }}>
          {TYPE_LABEL[card.type]}{card.expansion ? ` · ${EXP_META[card.expansion]?.name||card.expansion}` : ''}
        </div>
        <div style={{ fontSize:13, color:'var(--c-text)', lineHeight:1.7,
          background:'rgba(0,0,0,0.25)', borderRadius:10, padding:'10px 14px' }}>
          {card.description || <span style={{color:'var(--c-muted)',fontStyle:'italic'}}>No description</span>}
        </div>
        <button className="btn btn-secondary" style={{ width:'100%', marginTop:14, justifyContent:'center' }}
          onClick={onClose}>Close</button>
      </motion.div>
    </div>
  );
}


function DiscardPileBrowser({ pile, deckPile = [], debugMode = false, initialTab = 'discard', artMap, onZoom, onClose }) {
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState(debugMode && initialTab === 'deck' ? 'deck' : 'discard');
  const activePile = tab === 'deck' ? deckPile : pile;
  const q = query.trim().toLowerCase();
  const filtered = !q ? activePile : activePile.filter(c =>
    c.name.toLowerCase().includes(q) ||
    (c.description||'').toLowerCase().includes(q) ||
    (TYPE_LABEL[c.type]||'').toLowerCase().includes(q)
  );
  return (
    <div onClick={onClose} style={{ position:'fixed', inset:0, background:'rgba(0,0,0,0.82)', zIndex:950,
      display:'flex', alignItems:'center', justifyContent:'center', cursor:'pointer' }}>
      <div onClick={e=>e.stopPropagation()} style={{ background:'var(--c-surface)', border:'1px solid var(--c-border)', borderRadius:18, padding:18,
        maxWidth:560, width:'92vw', maxHeight:'82vh', display:'flex', flexDirection:'column',
        boxShadow:'0 20px 60px rgba(0,0,0,0.8)', cursor:'default' }} className="animate-bounce-in">
        <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom:10, gap:8, flexWrap:'wrap' }}>
          <div style={{ fontWeight:900, fontSize:16 }}>
            {tab === 'deck' ? `📦 Pile Line (${deckPile.length})` : `🗑️ Discard Pile (${pile.length})`}
          </div>
          <button className="btn btn-secondary" style={{ padding:'4px 10px', fontSize:12 }} onClick={onClose}>✕</button>
        </div>
        {debugMode && (
          <div style={{ display:'flex', gap:6, marginBottom:10, flexWrap:'wrap' }}>
            <button
              className={`btn ${tab==='deck' ? 'btn-primary' : 'btn-secondary'}`}
              style={{ fontSize:11, padding:'5px 12px' }}
              onClick={()=>setTab('deck')}
            >
              📦 Pile Line ({deckPile.length})
            </button>
            <button
              className={`btn ${tab==='discard' ? 'btn-primary' : 'btn-secondary'}`}
              style={{ fontSize:11, padding:'5px 12px' }}
              onClick={()=>setTab('discard')}
            >
              🗑️ Discard Pile ({pile.length})
            </button>
          </div>
        )}
        <input
          autoFocus
          value={query}
          onChange={e=>setQuery(e.target.value)}
          placeholder="Search by name, type, or text…"
          style={{ width:'100%', padding:'8px 12px', borderRadius:10, border:'1px solid var(--c-border)',
            background:'rgba(0,0,0,0.3)', color:'var(--c-text)', fontSize:13, marginBottom:12, boxSizing:'border-box' }}
        />
        <div style={{ overflowY:'auto', flex:1, display:'flex', flexWrap:'wrap', gap:8, alignContent:'flex-start' }}>
          {filtered.length===0 && (
            <div style={{ color:'var(--c-muted)', fontSize:13, padding:'20px 0', width:'100%', textAlign:'center' }}>
              {activePile.length===0 ? (tab === 'deck' ? 'Pile line is empty.' : 'Discard pile is empty.') : 'No cards match your search.'}
            </div>
          )}
          {filtered.map((card,i) => (
            <div key={card.id+'-'+i} style={{ position:'relative', display:'inline-block', cursor:'pointer' }} onClick={()=>onZoom(card)} title={card.name}>
              <GameCard card={card} small artMap={artMap} />
              <ZoomButton card={card} onZoom={onZoom} small />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}


// ─── Debug deck picker — one button instead of a wall of top-10 chips ────────
function DeckPickerModal({ deck, artMap, onZoom, onTake, onClose }) {
  const [query, setQuery] = useState('');
  const [takenIds, setTakenIds] = useState(() => new Set());
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose?.(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const q = query.trim().toLowerCase();
  const filtered = !q ? deck : deck.filter(c =>
    c.name.toLowerCase().includes(q) ||
    (c.description||'').toLowerCase().includes(q) ||
    (TYPE_LABEL[c.type]||'').toLowerCase().includes(q)
  );
  return (
    <div onClick={onClose} style={{ position:'fixed', inset:0, background:'rgba(0,0,0,0.82)', zIndex:940,
      display:'flex', alignItems:'center', justifyContent:'center', cursor:'pointer' }}>
      <div onClick={e=>e.stopPropagation()} data-deck-picker-modal="true" style={{ background:'var(--c-surface)', border:'1px solid rgba(255,154,60,0.4)', borderRadius:18, padding:18,
        maxWidth:640, width:'94vw', maxHeight:'84vh', display:'flex', flexDirection:'column',
        boxShadow:'0 20px 60px rgba(0,0,0,0.8)', cursor:'default' }} className="animate-bounce-in">
        <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom:10, gap:8, flexWrap:'wrap' }}>
          <div style={{ fontWeight:900, fontSize:16, color:'var(--c-orange)' }}>🃏 Deck ({deck.length}) <span style={{ fontSize:11, fontWeight:600, color:'var(--c-muted)' }}>· top of deck first</span></div>
          <button className="btn btn-secondary" style={{ padding:'4px 10px', fontSize:12 }} onClick={onClose}>✕</button>
        </div>
        <input
          autoFocus
          value={query}
          onChange={e=>setQuery(e.target.value)}
          placeholder="Search by name, type, or text…"
          style={{ width:'100%', padding:'8px 12px', borderRadius:10, border:'1px solid var(--c-border)',
            background:'rgba(0,0,0,0.3)', color:'var(--c-text)', fontSize:13, marginBottom:12, boxSizing:'border-box' }}
        />
        <div style={{ overflowY:'auto', flex:1 }}>
          {filtered.length===0 && (
            <div style={{ color:'var(--c-muted)', fontSize:13, padding:'20px 0', textAlign:'center' }}>
              {deck.length===0 ? 'Deck is empty.' : 'No cards match your search.'}
            </div>
          )}
          {filtered.map((card,i) => {
            const taken = takenIds.has(card.id) || !deck.some(c=>c.id===card.id);
            return (
            <div key={card.id+'-'+i} data-deck-row={card.name} style={{ display:'flex', alignItems:'center', gap:10, padding:'6px 8px',
              borderRadius:10, borderBottom:'1px solid rgba(255,255,255,0.05)', opacity: taken ? 0.45 : 1 }}>
              <div style={{ fontSize:10, color:'var(--c-muted)', width:26, flexShrink:0, textAlign:'right' }}>#{i+1}</div>
              <div style={{ position:'relative', display:'inline-block', cursor:'pointer', flexShrink:0 }} onClick={()=>onZoom(card)} title={card.name}>
                <GameCard card={card} small artMap={artMap} />
                <ZoomButton card={card} onZoom={onZoom} small />
              </div>
              <div style={{ flex:1, minWidth:0 }}>
                <div style={{ fontWeight:700, fontSize:12 }}>{card.emoji} {card.name}</div>
                <div style={{ fontSize:10, color:'var(--c-muted)' }}>{TYPE_LABEL[card.type]||card.type}{card.expansion?` · ${card.expansion}`:''}</div>
              </div>
              <button className="btn btn-primary" data-take-card={card.id} style={{ fontSize:11, padding:'5px 10px', flexShrink:0 }} disabled={taken}
                onClick={()=>{ onTake(card.id); setTakenIds(s=>new Set(s).add(card.id)); }}>
                {taken ? '✓ Taken' : '✋ To Hand'}
              </button>
            </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function LeaveConfirm({ onConfirm, onCancel }) {
  return (
    <div style={{ position:'fixed', inset:0, background:'rgba(0,0,0,0.75)', zIndex:900, display:'flex', alignItems:'center', justifyContent:'center' }}>
      <div className="panel animate-bounce-in" style={{ padding:28, maxWidth:320, textAlign:'center' }}>
        <div style={{ fontSize:40, marginBottom:12 }}>🚪</div>
        <div style={{ fontWeight:800, fontSize:17, marginBottom:8 }}>Leave the game?</div>
        <div style={{ color:'var(--c-muted)', fontSize:13, marginBottom:20, lineHeight:1.6 }}>
          You'll return to the main menu. Your opponents will continue without you.
        </div>
        <div style={{ display:'flex', gap:10, justifyContent:'center' }}>
          <button className="btn btn-danger" onClick={onConfirm}>Leave Game</button>
          <button className="btn btn-secondary" onClick={onCancel}>Stay</button>
        </div>
      </div>
    </div>
  );
}

function JoinAnimSettingsButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="btn btn-secondary" style={{ fontSize:12 }} onClick={()=>setOpen(true)}>
        ✨ FX & 🎵 Sound Settings
      </button>
      {open && <AnimSettingsModal onClose={()=>setOpen(false)} />}
    </>
  );
}

// ─── Join / Main Menu ─────────────────────────────────────────────────────────
// ─── Dev Toolkit UI ───────────────────────────────────────────────────────────
function DevLoginModal({ onClose, onSubmit }) {
  const [user, setUser] = useState('');
  const [pass, setPass] = useState('');
  const submit = () => { if (user && pass) onSubmit(user, pass); };
  return (
    <div onClick={onClose} style={{ position:'fixed', inset:0, background:'rgba(0,0,0,0.7)', zIndex:2000, display:'flex', alignItems:'center', justifyContent:'center', padding:16 }}>
      <div onClick={e=>e.stopPropagation()} className="panel" style={{ width:320, padding:20 }}>
        <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:14 }}>
          <span style={{ fontWeight:800, color:'var(--c-purple)', fontSize:14 }}>🛠 Dev Access</span>
          <button className="btn btn-secondary" style={{ padding:'2px 8px', fontSize:12 }} onClick={onClose}>✕</button>
        </div>
        <div style={{ marginBottom:10 }}>
          <label style={{ fontSize:11, color:'var(--c-muted)', display:'block', marginBottom:4 }}>User</label>
          <input className="input" value={user} onChange={e=>setUser(e.target.value)} autoFocus maxLength={32} />
        </div>
        <div style={{ marginBottom:14 }}>
          <label style={{ fontSize:11, color:'var(--c-muted)', display:'block', marginBottom:4 }}>Password</label>
          <input className="input" type="password" value={pass} onChange={e=>setPass(e.target.value)} maxLength={64}
            onKeyDown={e=>e.key==='Enter'&&submit()} />
        </div>
        <button className="btn btn-primary" style={{ width:'100%', justifyContent:'center' }} onClick={submit}>🔓 Unlock Dev Toolkit</button>
      </div>
    </div>
  );
}

function DevSetupPanel({ onCreate, busy }) {
  const [botCount, setBotCount]   = useState(3);
  const [includeMe, setIncludeMe] = useState(true);
  const [difficulty, setDifficulty] = useState('easy');
  const [decks, setDecks]         = useState(['2nd_edition']);
  const [exps, setExps]           = useState([]);
  const [win, setWin]             = useState(7);
  const [debugMode, setDebugMode] = useState(true);
  const toggle = (arr, setArr, id) => setArr(arr.includes(id) ? arr.filter(x=>x!==id) : [...arr, id]);
  const chip = (on, color) => ({
    fontSize:10, padding:'4px 8px', borderRadius:6, cursor:'pointer', fontWeight:700,
    border:`1.5px solid ${on ? color : 'rgba(255,255,255,0.12)'}`,
    background: on ? color+'22' : 'transparent',
    color: on ? color : 'var(--c-muted)',
  });
  return (
    <div style={{ border:'1.5px solid rgba(255,154,60,0.4)', background:'rgba(255,154,60,0.06)', borderRadius:12, padding:12, marginBottom:14 }}>
      <div style={{ fontSize:11, color:'#ff9a3c', fontWeight:800, marginBottom:10 }}>🛠 DEV — quick table</div>
      <div style={{ display:'flex', gap:10, marginBottom:8, alignItems:'center', flexWrap:'wrap' }}>
        <label style={{ fontSize:11, color:'var(--c-muted)' }}>🤖 Bots</label>
        <input type="number" min="1" max="7" value={botCount} onChange={e=>setBotCount(Math.max(1, Math.min(7, +e.target.value||1)))}
          className="input" style={{ width:52, padding:'4px 6px', fontSize:12 }} />
        <label style={{ fontSize:11, color:'var(--c-muted)', display:'flex', alignItems:'center', gap:4, cursor:'pointer' }}>
          <input type="checkbox" checked={includeMe} onChange={e=>setIncludeMe(e.target.checked)} /> me at the table
        </label>
        <label style={{ fontSize:11, color:'#ff9a3c', display:'flex', alignItems:'center', gap:4, cursor:'pointer' }} title="Enable in-game Debug panel (draw specific card, skip turn, etc.)">
          <input type="checkbox" checked={debugMode} onChange={e=>setDebugMode(e.target.checked)} /> 🐛 debug
        </label>
        <label style={{ fontSize:11, color:'var(--c-muted)' }}>Win</label>
        <input type="number" min="4" max="9" value={win} onChange={e=>setWin(Math.max(4, Math.min(9, +e.target.value||7)))}
          className="input" style={{ width:52, padding:'4px 6px', fontSize:12 }} />
      </div>
      <div style={{ display:'flex', gap:4, marginBottom:8 }}>
        {['easy','medium','hard'].map(d => (
          <button key={d} onClick={()=>setDifficulty(d)} style={{ ...chip(difficulty===d,'#b44fff'), flex:1, textTransform:'capitalize' }}>{d}</button>
        ))}
      </div>
      <div style={{ display:'flex', gap:4, flexWrap:'wrap', marginBottom:6 }}>
        {BASE_DECK_META.map(b => (
          <button key={b.id} onClick={()=>toggle(decks,setDecks,b.id)} style={chip(decks.includes(b.id), b.color)}>{b.name}</button>
        ))}
      </div>
      <div style={{ display:'flex', gap:4, flexWrap:'wrap', marginBottom:10 }}>
        {Object.entries(EXP_META).map(([id,e]) => (
          <button key={id} onClick={()=>toggle(exps,setExps,id)} style={chip(exps.includes(id), e.color)}>{e.name}</button>
        ))}
      </div>
      <button className="btn" style={{ width:'100%', justifyContent:'center', background:'rgba(255,154,60,0.18)', border:'1.5px solid rgba(255,154,60,0.5)', color:'#ff9a3c', fontWeight:800 }}
        disabled={busy || !decks.length} onClick={()=>onCreate({ botCount, includeMe, difficulty, decks, exps, win, debugMode })}>
        {busy ? '⏳ Building table…' : `🎲 ${includeMe ? 'Play vs ' + botCount + (botCount === 1 ? ' bot' : ' bots') : botCount + (botCount === 1 ? ' bot' : ' bots') + ' vs each other (I watch)'}`}
      </button>
    </div>
  );
}

function DevConsole({ send, state, devEvents, reports, reportsOpen, reportDetail, onCloseDetail }) {
  const [open, setOpen]           = useState(false);
  const [tab, setTab]             = useState('events'); // 'events' | 'reports'
  const [filter, setFilter]       = useState('');
  const [catFilter, setCatFilter] = useState('all');
  const [hideUi, setHideUi]       = useState(true);
  const [expandedKey, setExpandedKey] = useState(null);
  const [autoScroll, setAutoScroll] = useState(true);
  const [rCopied, setRCopied]     = useState(false);
  const bodyRef = useRef(null);

  // Merge the live server trail (bundled with every state_update once dev is
  // unlocked), the on-demand dev_events fetch (fuller history), and this
  // client's own sent-message ring — deduped by source+seq, sorted by time.
  const merged = (() => {
    const rows = [
      ...(devEvents || []).map(e => ({ ...e, src: 'server' })),
      ...(state?.events || []).map(e => ({ ...e, src: 'server' })),
      ...DevStore.actions(),
    ];
    const byKey = new Map();
    for (const r of rows) byKey.set(r.src + ':' + r.seq, r);
    return [...byKey.values()].sort((a, b) => a.t - b.t);
  })();
  const kinds = [...new Set(merged.map(e => e.kind))];
  const fl = filter.trim().toLowerCase();
  const visible = merged.filter(e => {
    if (hideUi && (e.cat === 'ui' || e.kind === 'ui_event')) return false;
    if (catFilter !== 'all' && (e.cat || (e.src === 'client' ? 'ui' : 'flow')) !== catFilter) return false;
    if (fl && !(e.kind + ' ' + (e.cat || '') + ' ' + JSON.stringify(e)).toLowerCase().includes(fl)) return false;
    return true;
  });

  useEffect(() => {
    if (open && autoScroll && bodyRef.current) bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
  }, [open, autoScroll, merged.length]);

  const exportJsonl = () => {
    const blob = new Blob([merged.map(e => JSON.stringify(e)).join('\n') + '\n'], { type: 'application/x-ndjson' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `uu-events-${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };

  // Full plain-text dump of one report — header + complete match log + client
  // trail — so the dev can paste it straight into a chat or save it as a file.
  const reportText = (d) => {
    const L = [];
    L.push(`Unicorn card game — bug report ${d.code}`);
    L.push(`time: ${new Date(d.ts).toLocaleString()}`);
    L.push(`reporter: ${d.reporter?.name || '?'} · room ${d.roomId}`);
    if (d.cards?.length) L.push(`cards: ${d.cards.map(c => c.name || c.id).join(', ')}`);
    if (d.tags?.length) L.push(`tags: ${d.tags.join(' · ')}`);
    if (d.desc) L.push(`description: ${d.desc}`);
    if (d.meta) L.push(`state: phase=${d.meta.phase} current=${d.meta.currentPlayer} pending=${d.meta.pendingEffect || '—'} pendingCard=${d.meta.pendingCard || '—'}${d.meta.neighWindow ? ' NEIGH-WINDOW' : ''}${d.meta.superNeighWindow ? ' SUPER' : ''}`);
    for (const s of d.meta?.stables || []) L.push(`  ${s}`);
    L.push('', `── match log (${(d.events || []).length}) ──`);
    for (const e of d.events || []) { const { t, ...rest } = e; L.push(`${new Date(t).toISOString()} ${rest.cat || 'game'}:${rest.kind || ''} ${JSON.stringify(rest)}`); }
    L.push('', `── client trail (${(d.clientEvents || []).length}) ──`);
    for (const e of d.clientEvents || []) { const { t, ...rest } = e; L.push(`${new Date(t).toISOString()} ${e.name || ''} ${JSON.stringify(rest)}`); }
    return L.join('\n');
  };
  const copyReport = () => {
    const txt = reportText(reportDetail);
    const done = () => { setRCopied(true); setTimeout(() => setRCopied(false), 1500); };
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(txt).then(done, () => { if (legacyCopy(txt)) done(); });
    else if (legacyCopy(txt)) done();
  };
  const downloadReport = () => {
    const blob = new Blob([reportText(reportDetail) + '\n'], { type: 'text/plain' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `uu-report-${reportDetail.code}.txt`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };

  // Pull the report store whenever the Reports tab (or the console) opens.
  useEffect(() => { if (open && tab === 'reports') send({ type:'reports_list' }); }, [open, tab]);

  const fmt = e => {
    const time = new Date(e.t).toLocaleTimeString();
    const { seq, t, src, kind, cat, turn, phase, ...rest } = e;
    const full = JSON.stringify(rest, null, 2);
    let payload = JSON.stringify(rest);
    if (payload && payload.length > 140) payload = payload.slice(0, 140) + '…';
    const metaTag = (turn != null || phase) ? `T${turn ?? '?'}/${phase || '?'}` : '';
    return { time, kind, cat: cat || (src === 'client' ? 'ui' : ''), metaTag, payload, full };
  };

  return (
    <>
      <button onClick={()=>setOpen(o=>!o)} title="Dev event console"
        style={{ position:'fixed', bottom:14, right:14, zIndex:1500, width:44, height:44, borderRadius:'50%',
          background:'rgba(255,154,60,0.22)', border:'2px solid rgba(255,154,60,0.7)', color:'#ff9a3c',
          fontSize:20, cursor:'pointer', boxShadow:'0 2px 12px rgba(0,0,0,0.5)', lineHeight:1, overflow:'visible' }}>
        🐞
        {!!reportsOpen && <span data-report-badge style={{ position:'absolute', top:-6, right:-8, minWidth:18, height:18, borderRadius:9,
          background:'#ff3355', color:'#fff', fontSize:10, fontWeight:800, lineHeight:'18px', padding:'0 4px' }}>{reportsOpen}</span>}
      </button>
      {open && (
        <div style={{ position:'fixed', top:0, right:0, bottom:0, width:'min(560px, 92vw)', zIndex:1501,
          background:'rgba(12,8,20,0.97)', borderLeft:'2px solid rgba(255,154,60,0.5)', display:'flex', flexDirection:'column',
          color:'#e8e0f5', fontFamily:'monospace', fontSize:11 }}>
          <div style={{ padding:'10px 12px', borderBottom:'1px solid rgba(255,255,255,0.12)', display:'flex', gap:6, alignItems:'center', flexWrap:'wrap' }}>
            <button className="btn" data-dev-tab="events" style={{ padding:'2px 8px', fontSize:11, background: tab==='events' ? 'rgba(255,154,60,0.3)' : 'transparent', color:'#ff9a3c', border:'1px solid rgba(255,154,60,0.5)' }} onClick={()=>setTab('events')}>📡 Events</button>
            <button className="btn" data-dev-tab="reports" style={{ padding:'2px 8px', fontSize:11, background: tab==='reports' ? 'rgba(255,85,85,0.25)' : 'transparent', color:'#ff7a7a', border:'1px solid rgba(255,85,85,0.5)' }} onClick={()=>setTab('reports')}>
              📋 Reports{reportsOpen ? ` (${reportsOpen})` : ''}
            </button>
            {tab === 'events' && (<>
              <span style={{ opacity:0.6 }}>({visible.length}/{merged.length})</span>
              <button className="btn btn-secondary" style={{ padding:'2px 8px', fontSize:11 }} onClick={()=>send({ type:'dev_events' })}>⟳ Fetch full</button>
              <button className="btn btn-secondary" style={{ padding:'2px 8px', fontSize:11 }} onClick={exportJsonl}>⬇ .jsonl</button>
              <label style={{ display:'flex', alignItems:'center', gap:4, cursor:'pointer' }}>
                <input type="checkbox" checked={autoScroll} onChange={e=>setAutoScroll(e.target.checked)} /> auto-scroll
              </label>
            </>)}
            {tab === 'reports' && <button className="btn btn-secondary" style={{ padding:'2px 8px', fontSize:11 }} onClick={()=>send({ type:'reports_list' })}>⟳ Reload</button>}
            <button className="btn btn-secondary" style={{ padding:'2px 8px', fontSize:12, marginLeft:'auto' }} onClick={()=>setOpen(false)}>✕</button>
          </div>
          {tab === 'events' && (<>
          <div style={{ padding:'6px 12px', borderBottom:'1px solid rgba(255,255,255,0.08)', display:'flex', flexDirection:'column', gap:6 }}>
            <input placeholder={`filter… (${kinds.length} kinds)`} value={filter} onChange={e=>setFilter(e.target.value)}
              style={{ width:'100%', background:'rgba(255,255,255,0.06)', border:'1px solid rgba(255,255,255,0.15)',
                borderRadius:6, padding:'4px 8px', color:'#e8e0f5', fontSize:11, outline:'none' }} />
            <div style={{ display:'flex', gap:4, flexWrap:'wrap', alignItems:'center' }}>
              {['all','action','effect','prompt','neigh','block','bot','sys'].map(c => (
                <button key={c} type="button" onClick={()=>setCatFilter(c)}
                  style={{ padding:'1px 6px', fontSize:10, borderRadius:4, cursor:'pointer',
                    background: catFilter===c ? 'rgba(255,154,60,0.32)' : 'rgba(255,255,255,0.06)',
                    border: `1px solid ${catFilter===c ? 'rgba(255,154,60,0.7)' : 'rgba(255,255,255,0.12)'}`,
                    color: catFilter===c ? '#ffd09b' : '#c8bfe0' }}>
                  {c}
                </button>
              ))}
              <label style={{ display:'flex', alignItems:'center', gap:4, cursor:'pointer', marginLeft:'auto', fontSize:10, opacity:0.85 }}>
                <input type="checkbox" checked={hideUi} onChange={e=>setHideUi(e.target.checked)} /> hide ui
              </label>
            </div>
          </div>
          <div ref={bodyRef} style={{ flex:1, overflowY:'auto', padding:'4px 0' }}>
            {visible.map((e, i) => {
              const rowKey = e.src + ':' + e.seq + ':' + i;
              const isExp = expandedKey === rowKey;
              const { time, kind, cat, metaTag, payload, full } = fmt(e);
              const catColor = { block:'#ff5555', error:'#ff5555', neigh:'#ffe066', ui:'#4fb8ff', prompt:'#b44fff', net:'#ff9a3c', report:'#ff4fa3', bot:'#38e8ff', sys:'#9ea7ff' }[cat];
              const clr = e.src === 'client' ? '#4fb8ff' : (kind === 'game_over' || kind === 'action_error' || kind === 'error' ? '#ff5555' : (catColor || '#4fffa0'));
              return (
                <div key={rowKey} onClick={()=>setExpandedKey(isExp ? null : rowKey)} title="Click to expand/collapse full JSON"
                  style={{ padding:'2px 12px', borderBottom:'1px solid rgba(255,255,255,0.04)', cursor:'pointer', background: isExp ? 'rgba(255,154,60,0.08)' : 'transparent' }}>
                  <div style={{ display:'flex', gap:6, alignItems:'baseline' }}>
                    <span style={{ opacity:0.5, flexShrink:0 }}>{time}</span>
                    {metaTag && <span style={{ opacity:0.65, fontSize:10, flexShrink:0, color:'#b8b0d0' }}>{metaTag}</span>}
                    <span style={{ color:clr, fontWeight:700, flexShrink:0, minWidth:118 }}>{e.src === 'client' ? '⇡ ' : ''}{cat ? `${cat}:` : ''}{kind}</span>
                    <span style={{ opacity:0.85, wordBreak:'break-all' }}>{payload}</span>
                  </div>
                  {isExp && (
                    <div style={{ margin:'4px 0 4px 64px', position:'relative' }}>
                      <button type="button" className="btn btn-secondary"
                        onClick={ev => { ev.stopPropagation(); navigator.clipboard?.writeText?.(full); }}
                        style={{ position:'absolute', top:4, right:4, padding:'1px 6px', fontSize:9 }}>
                        📋 Copy
                      </button>
                      <pre style={{ margin:0, padding:'6px 8px', background:'rgba(0,0,0,0.45)', borderRadius:6, fontSize:10, color:'#d9f3ff', whiteSpace:'pre-wrap', wordBreak:'break-all' }}>{full}</pre>
                    </div>
                  )}
                </div>
              );
            })}
            {!visible.length && <div style={{ padding:16, opacity:0.5, textAlign:'center' }}>No events yet{fl || catFilter !== 'all' ? ' matching filter' : ''}.</div>}
          </div>
          </>)}
          {tab === 'reports' && (
            <div style={{ flex:1, overflowY:'auto', padding:'4px 0' }}>
              {reportDetail && (
                <div data-report-detail style={{ border:'1px solid rgba(255,85,85,0.4)', margin:'6px 10px', borderRadius:8, padding:10 }}>
                  <div style={{ display:'flex', alignItems:'center', gap:8, marginBottom:6 }}>
                    <b style={{ color:'#ff7a7a' }}>{reportDetail.code}</b>
                    <span style={{ opacity:0.6 }}>{new Date(reportDetail.ts).toLocaleString()}</span>
                    <button className="btn" data-report-copy style={{ marginLeft:'auto', padding:'2px 8px', fontSize:11, background:'rgba(255,154,60,0.2)', color:'#ff9a3c', border:'1px solid rgba(255,154,60,0.5)', cursor:'pointer' }}
                      onClick={copyReport} title="Copy toàn bộ báo cáo + log để dán vào chat">{rCopied ? '✓ Đã copy' : '📋 Copy'}</button>
                    <button className="btn" data-report-download style={{ padding:'2px 8px', fontSize:11, background:'rgba(79,184,255,0.18)', color:'#4fb8ff', border:'1px solid rgba(79,184,255,0.5)', cursor:'pointer' }}
                      onClick={downloadReport} title="Tải báo cáo kèm log về máy">⬇ .txt</button>
                    <button data-report-close style={{ background:'none', border:'none', color:'#ff9a3c', cursor:'pointer', fontSize:14 }}
                      title="Đóng chi tiết" onClick={()=>{ if (onCloseDetail) onCloseDetail(); }}>✕</button>
                  </div>
                  <div style={{ opacity:0.8, marginBottom:4 }}>👤 {reportDetail.reporter?.name} · room {reportDetail.roomId}</div>
                  {!!reportDetail.cards?.length && <div style={{ marginBottom:4 }}>🃏 {reportDetail.cards.map(c => c.name || c.id).join(', ')}</div>}
                  {!!reportDetail.tags?.length && <div style={{ marginBottom:4 }}>🏷 {reportDetail.tags.join(' · ')}</div>}
                  {reportDetail.desc && <div style={{ background:'rgba(255,255,255,0.06)', borderRadius:6, padding:'5px 8px', marginBottom:6, whiteSpace:'pre-wrap' }}>{reportDetail.desc}</div>}
                  {reportDetail.meta && (
                    <div style={{ opacity:0.65, marginBottom:6 }}>
                      phase={reportDetail.meta.phase} · current={reportDetail.meta.currentPlayer} · pending={reportDetail.meta.pendingEffect || '—'} · pendingCard={reportDetail.meta.pendingCard || '—'}
                      {reportDetail.meta.neighWindow ? ' · NEIGH WINDOW' : ''}{reportDetail.meta.superNeighWindow ? ' · SUPER' : ''}
                      <div>{(reportDetail.meta.stables || []).join(' | ')}</div>
                    </div>
                  )}
                  <div style={{ fontWeight:700, margin:'6px 0 2px' }}>Match log ({(reportDetail.events || []).length} events)</div>
                  {(reportDetail.events || []).slice(-200).map((e, i) => {
                    const { seq, t, cat, kind, ...rest } = e;
                    let p = JSON.stringify(rest); if (p && p.length > 160) p = p.slice(0, 160) + '…';
                    const cc = { block:'#ff5555', error:'#ff5555', neigh:'#ffe066', ui:'#4fb8ff', prompt:'#b44fff', net:'#ff9a3c', report:'#ff4fa3' }[cat] || '#4fffa0';
                    return (
                      <div key={i} style={{ display:'flex', gap:6, padding:'1px 4px', borderBottom:'1px solid rgba(255,255,255,0.04)' }}>
                        <span style={{ opacity:0.45, flexShrink:0 }}>{new Date(t).toLocaleTimeString()}</span>
                        <span style={{ color:cc, fontWeight:700, flexShrink:0, minWidth:84 }}>{cat}:{kind}</span>
                        <span style={{ opacity:0.85, wordBreak:'break-all' }}>{p}</span>
                      </div>
                    );
                  })}
                  {!!reportDetail.clientEvents?.length && (<>
                    <div style={{ fontWeight:700, margin:'6px 0 2px' }}>Client trail ({reportDetail.clientEvents.length})</div>
                    {reportDetail.clientEvents.slice(-120).map((e, i) => (
                      <div key={'c'+i} style={{ display:'flex', gap:6, padding:'1px 4px', borderBottom:'1px solid rgba(255,255,255,0.04)' }}>
                        <span style={{ opacity:0.45, flexShrink:0 }}>{new Date(e.t).toLocaleTimeString()}</span>
                        <span style={{ color:'#4fb8ff', fontWeight:700, flexShrink:0 }}>{e.name}</span>
                        <span style={{ opacity:0.8 }}>{e.d || ''}</span>
                      </div>
                    ))}
                  </>)}
                </div>
              )}
              {(reports || []).map(r => (
                <div key={r.code} data-report-row={r.code} style={{ display:'flex', gap:8, alignItems:'center', padding:'5px 12px', borderBottom:'1px solid rgba(255,255,255,0.07)', cursor:'pointer', background: reportDetail?.code === r.code ? 'rgba(255,85,85,0.12)' : undefined }}
                  onClick={()=>send({ type:'reports_get', code: r.code })}>
                  <input type="checkbox" checked={!!r.resolved} title={r.resolved ? 'Đã xử lý' : 'Chưa xử lý'}
                    onClick={e=>e.stopPropagation()}
                    onChange={e=>send({ type:'reports_resolve', code: r.code, resolved: e.target.checked })} />
                  <span style={{ minWidth:78, opacity:0.55, flexShrink:0 }}>{new Date(r.ts).toLocaleString([], { month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit' })}</span>
                  <span style={{ flexShrink:0, color: r.resolved ? '#4fffa0' : '#ff5555', fontWeight:800 }}>{r.resolved ? '✓' : '●'}</span>
                  <span style={{ flex:1, minWidth:0 }}>
                    <span style={{ color:'#ff9a3c' }}>{r.code}</span>
                    <span> · {(r.cards || []).slice(0,3).join(', ')}{r.cards?.length > 3 ? '…' : ''}</span>
                    {r.desc && <div style={{ opacity:0.6, whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis' }}>{r.desc}</div>}
                  </span>
                  <span style={{ opacity:0.5, flexShrink:0 }}>🗒{r.logLines} 💻{r.clientLines}</span>
                </div>
              ))}
              {!reports && <div style={{ padding:16, opacity:0.5, textAlign:'center' }}>Loading reports…</div>}
              {reports && !reports.length && <div style={{ padding:16, opacity:0.5, textAlign:'center' }}>No bug reports yet.</div>}
            </div>
          )}
        </div>
      )}
    </>
  );
}

// ─── Room browser (main menu) ─────────────────────────────────────────────────
// Lists every live room so people don't need a code pasted from the host: host
// name, chosen base decks/expansions, win condition, player count and whether the
// room is still open. Join is only offered while the room is waiting; a game in
// progress can still be watched.
function RoomBrowserModal({ initialName, onJoin, onWatch, onClose }) {
  const [rooms, setRooms]   = useState(null);
  const [err, setErr]       = useState('');
  const [name, setName]     = useState(initialName || '');
  const [busyId, setBusyId] = useState(null);

  const load = () => {
    fetch(`${API_BASE}/api/rooms`)
      .then(r => r.ok ? r.json() : Promise.reject(new Error('server')))
      .then(d => { setRooms(Array.isArray(d) ? d : []); setErr(''); })
      .catch(() => setErr('Could not load rooms — is the server running?'));
  };
  useEffect(() => {
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, []);

  const doJoin = (room) => {
    if (!name.trim()) { setErr('Enter your name first'); return; }
    setBusyId(room.roomId);
    localStorage.setItem('uu_name', name.trim());
    onJoin(name.trim(), room.roomId);
  };

  const statusMeta = (r) => r.status === 'waiting'
    ? { text: '🟢 Open — waiting for players', color: '#4fffa0', border: 'rgba(79,255,160,0.45)', bg: 'rgba(79,255,160,0.08)' }
    : r.status === 'playing'
      ? { text: '🎮 In progress', color: '#ff9a3c', border: 'rgba(255,154,60,0.45)', bg: 'rgba(255,154,60,0.08)' }
      : { text: '🏁 Finished', color: '#b44fff', border: 'rgba(180,79,255,0.45)', bg: 'rgba(180,79,255,0.08)' };

  const overlay = { position:'fixed', inset:0, zIndex:1500, background:'rgba(8,4,16,0.86)', display:'flex', alignItems:'center', justifyContent:'center', padding:12 };
  const panel   = { width:'min(680px, 96vw)', maxHeight:'88vh', display:'flex', flexDirection:'column', background:'#171025', border:'2px solid rgba(180,79,255,0.5)', borderRadius:16, padding:16, color:'#e8e0f5' };

  return (
    <div style={overlay} data-room-browser onClick={e=>{ if (e.target === e.currentTarget) onClose(); }}>
      <div style={panel}>
        <div style={{ display:'flex', alignItems:'center', gap:10, marginBottom:12 }}>
          <div style={{ flex:1 }}>
            <div className="font-title" style={{ fontSize:20, color:'var(--c-purple)' }}>🌐 Open Rooms</div>
            <div style={{ fontSize:11, color:'var(--c-muted)' }}>Join a table without a code, or watch one already in progress.</div>
          </div>
          <button className="btn btn-secondary" style={{ fontSize:12 }} onClick={load}>↻ Refresh</button>
          <button className="btn btn-secondary" style={{ fontSize:12 }} onClick={onClose}>✕</button>
        </div>

        <div style={{ display:'flex', gap:8, marginBottom:12 }}>
          <input className="input" placeholder="Your name…" value={name} maxLength={20}
            onChange={e=>setName(e.target.value)} style={{ flex:1 }} />
        </div>

        {err && <div style={{ color:'var(--c-red)', fontSize:12, marginBottom:10 }}>⚠ {err}</div>}

        <div style={{ overflowY:'auto', display:'flex', flexDirection:'column', gap:8, minHeight:60 }}>
          {rooms === null && <div style={{ padding:18, textAlign:'center', color:'var(--c-muted)' }}>Loading rooms…</div>}
          {rooms && rooms.length === 0 && (
            <div style={{ padding:24, textAlign:'center', color:'var(--c-muted)', fontSize:13 }}>
              No open rooms right now. Create one from the main menu!
            </div>
          )}
          {(rooms || []).map(r => {
            const sm = statusMeta(r);
            const exps = (r.expansions || []).map(id => EXP_META[id]?.name || id);
            const bases = (r.baseDecks || []).map(id => (BASE_DECK_BY_ID[id]?.name || id).replace(/^\S+\s/, ''));
            const canJoin = r.status === 'waiting' && r.playerCount < r.maxPlayers;
            return (
              <div key={r.roomId} data-room-row={r.roomId}
                style={{ border:`1.5px solid ${sm.border}`, background:sm.bg, borderRadius:12, padding:'10px 12px' }}>
                <div style={{ display:'flex', alignItems:'center', gap:8, flexWrap:'wrap' }}>
                  <span className="font-title" style={{ fontSize:18, letterSpacing:3, color:'var(--c-yellow)' }}>{r.roomId}</span>
                  <span style={{ fontSize:10, fontWeight:800, color:sm.color, border:`1px solid ${sm.border}`, borderRadius:999, padding:'1px 8px' }}>{sm.text}</span>
                  <span style={{ marginLeft:'auto', fontSize:11, color:'var(--c-muted)' }}>
                    👑 {r.host || '—'} · 👥 {r.playerCount}/{r.maxPlayers}{r.spectators ? ` · 👀 ${r.spectators}` : ''}
                  </span>
                </div>
                <div style={{ marginTop:6, fontSize:11, color:'var(--c-muted)', lineHeight:1.6 }}>
                  🃏 {bases.join(' + ') || 'Base deck'}{exps.length ? ` · ${exps.join(', ')}` : ''} · ~{r.totalCards || 0} cards · first to {r.winCondition} 🦄
                </div>
                <div style={{ display:'flex', gap:6, marginTop:8, justifyContent:'flex-end' }}>
                  <button className="btn btn-secondary" style={{ fontSize:11, padding:'4px 10px' }}
                    onClick={() => onWatch(r.roomId)}>👀 Watch</button>
                  <button className="btn btn-primary" style={{ fontSize:11, padding:'4px 12px' }}
                    disabled={!canJoin || busyId === r.roomId}
                    title={canJoin ? 'Join this room' : (r.status !== 'waiting' ? 'Game already started — watch instead' : 'Room is full')}
                    onClick={() => doJoin(r)}>
                    {busyId === r.roomId ? '⏳ Joining…' : 'Join →'}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

// ─── Match history (main menu) ────────────────────────────────────────────────
// Reads the server's finished-match log so players can look back at who won, with
// which decks and how long the match lasted. "Only mine" filters by the stored name.
function MatchHistoryModal({ onClose }) {
  const myName = (typeof localStorage !== 'undefined' && localStorage.getItem('uu_name')) || '';
  const [onlyMine, setOnlyMine] = useState(false);
  const [rows, setRows] = useState(null);
  const [err, setErr]   = useState('');

  useEffect(() => {
    let cancelled = false;
    setRows(null);
    const q = onlyMine && myName ? `&player=${encodeURIComponent(myName)}` : '';
    fetch(`${API_BASE}/api/history?limit=100${q}`)
      .then(r => r.ok ? r.json() : Promise.reject(new Error('server')))
      .then(d => { if (!cancelled) setRows(Array.isArray(d) ? d : []); })
      .catch(() => { if (!cancelled) setErr('Could not load match history.'); });
    return () => { cancelled = true; };
  }, [onlyMine]); // eslint-disable-line

  const overlay = { position:'fixed', inset:0, zIndex:1500, background:'rgba(8,4,16,0.86)', display:'flex', alignItems:'center', justifyContent:'center', padding:12 };
  const panel   = { width:'min(680px, 96vw)', maxHeight:'88vh', display:'flex', flexDirection:'column', background:'#171025', border:'2px solid rgba(255,224,102,0.45)', borderRadius:16, padding:16, color:'#e8e0f5' };

  return (
    <div style={overlay} data-match-history onClick={e=>{ if (e.target === e.currentTarget) onClose(); }}>
      <div style={panel}>
        <div style={{ display:'flex', alignItems:'center', gap:10, marginBottom:12 }}>
          <div style={{ flex:1 }}>
            <div className="font-title" style={{ fontSize:20, color:'var(--c-yellow)' }}>🏆 Match History</div>
            <div style={{ fontSize:11, color:'var(--c-muted)' }}>Finished games, newest first{myName ? ` · you are “${myName}”` : ''}.</div>
          </div>
          {myName && (
            <button className={`btn ${onlyMine ? 'btn-primary' : 'btn-secondary'}`} style={{ fontSize:11 }}
              aria-pressed={onlyMine} onClick={()=>setOnlyMine(v=>!v)}>
              {onlyMine ? '👤 Only mine' : '👥 Everyone'}
            </button>
          )}
          <button className="btn btn-secondary" style={{ fontSize:12 }} onClick={onClose}>✕</button>
        </div>

        {err && <div style={{ color:'var(--c-red)', fontSize:12, marginBottom:10 }}>⚠ {err}</div>}

        <div style={{ overflowY:'auto', display:'flex', flexDirection:'column', gap:8, minHeight:60 }}>
          {rows === null && !err && <div style={{ padding:18, textAlign:'center', color:'var(--c-muted)' }}>Loading history…</div>}
          {rows && rows.length === 0 && (
            <div style={{ padding:24, textAlign:'center', color:'var(--c-muted)', fontSize:13 }}>
              No finished matches yet{onlyMine ? ' for you' : ''}. Play a game to fill this in!
            </div>
          )}
          {(rows || []).map(m => {
            const winnerName = m.winner?.name || 'Unknown';
            const mine = myName && (m.winner?.name === myName || (m.players || []).some(p => p.name === myName));
            const date = m.ts ? new Date(m.ts) : null;
            const durMin = m.durationMs ? Math.max(1, Math.round(m.durationMs / 60000)) : null;
            return (
              <div key={m.id} style={{ border:`1.5px solid ${mine ? 'rgba(255,224,102,0.5)' : 'rgba(255,255,255,0.1)'}`, background: mine ? 'rgba(255,224,102,0.06)' : 'rgba(255,255,255,0.02)', borderRadius:12, padding:'10px 12px' }}>
                <div style={{ display:'flex', alignItems:'center', gap:8, flexWrap:'wrap' }}>
                  <span style={{ fontSize:20 }}>🏆</span>
                  <span style={{ fontWeight:800, fontSize:14, color:'var(--c-yellow)' }}>{winnerName}{m.winner?.isBot ? ' 🤖' : ''}</span>
                  <span style={{ fontSize:11, color:'var(--c-muted)' }}>won · first to {m.winCondition} 🦄</span>
                  <span style={{ marginLeft:'auto', fontSize:10, color:'var(--c-muted)' }}>
                    {date ? date.toLocaleString([], { month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit' }) : ''}
                    {durMin ? ` · ~${durMin} phút` : ''}
                  </span>
                </div>
                <div style={{ marginTop:6, display:'flex', flexWrap:'wrap', gap:6 }}>
                  {(m.players || []).slice().sort((a,b)=>(b.unicorns||0)-(a.unicorns||0)).map((p, i) => (
                    <span key={i} style={{ fontSize:10, color:'var(--c-text)', background:'rgba(255,255,255,0.06)', borderRadius:999, padding:'2px 8px', opacity: p.name === winnerName ? 1 : 0.8 }}>
                      {p.name}{p.isBot ? ' 🤖' : ''} · {p.unicorns || 0}🦄
                    </span>
                  ))}
                </div>
                <div style={{ marginTop:5, fontSize:10, color:'var(--c-muted)' }}>
                  🃏 {(m.baseDecks || []).map(id => (BASE_DECK_BY_ID[id]?.name || id).replace(/^\S+\s/, '')).join(' + ') || 'Base'}
                  {(m.expansions || []).length ? ` · ${(m.expansions || []).map(id => EXP_META[id]?.name || id).join(', ')}` : ''}
                  {m.roomId ? ` · room ${m.roomId}` : ''}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function JoinScreen({ onJoin, onWatch, onPlayVsBot, initialRoom, onOpenArtManager, cardScale, setCardScale,
                      devUnlocked, onDevAuth, onDevCreate, onDevLock, devBusy }) {
  const [name, setName]       = useState(() => localStorage.getItem('uu_name') || '');
  const [room, setRoom]       = useState(initialRoom || '');
  const [creating, setCreating] = useState(false);
  const [startingBotGame, setStartingBotGame] = useState(false);
  const [botDifficulty, setBotDifficulty] = useState('medium');
  const [error, setError]     = useState('');
  const [showDevLogin, setShowDevLogin] = useState(false);
  const [showTut, setShowTut] = useState(false);
  const [showRooms, setShowRooms] = useState(false);
  const [showHistory, setShowHistory] = useState(false);

  const doCreate = async () => {
    if (!name.trim()) { setError('Enter your name first'); return; }
    setCreating(true); setError('');
    try {
      const r = await fetch(`${API_BASE}/api/rooms`, { method:'POST' });
      if (!r.ok) throw new Error('Server error');
      const { roomId } = await r.json();
      localStorage.setItem('uu_name', name.trim());
      onJoin(name.trim(), roomId);
    } catch (e) {
      setError('Could not create room — is the server running?');
      setCreating(false);
    }
  };

  const doPlayVsBot = async () => {
    if (!name.trim()) { setError('Enter your name first'); return; }
    setStartingBotGame(true); setError('');
    await onPlayVsBot(name.trim(), botDifficulty);
    setStartingBotGame(false);
  };

  const doJoin = () => {
    if (!name.trim()) { setError('Enter your name first'); return; }
    if (!room.trim()) { setError('Enter a room code'); return; }
    setError('');
    localStorage.setItem('uu_name', name.trim());
    onJoin(name.trim(), room.trim().toUpperCase());
  };

  const doWatch = () => {
    if (!room.trim()) { setError('Enter a room code to watch'); return; }
    setError('');
    onWatch(room.trim().toUpperCase());
  };

  return (
    <div className="join-screen" style={{ maxWidth:420, margin:'80px auto', padding:'0 16px' }}>
      <div style={{ textAlign:'center', marginBottom:36 }}>
        <div className="animate-float" style={{ fontSize:68, marginBottom:10 }}>🦄</div>
        <h1 className="font-title" style={{ fontSize:38, background:'linear-gradient(135deg,#ff4fa3,#b44fff,#4fb8ff)', WebkitBackgroundClip:'text', WebkitTextFillColor:'transparent', marginBottom:6 }}>
          Unstable Unicorns
        </h1>
        <p style={{ color:'var(--c-muted)', fontSize:13 }}>Build a unicorn army. Betray your friends.</p>
      </div>

      <div className="panel" style={{ padding:24 }}>
        <div style={{ marginBottom:14 }}>
          <label style={{ fontSize:11, color:'var(--c-muted)', display:'block', marginBottom:5, textTransform:'uppercase', letterSpacing:1 }}>Your Name</label>
          <input className="input" placeholder="Unicorn Lord…" value={name} onChange={e=>setName(e.target.value)} maxLength={20} onKeyDown={e=>e.key==='Enter'&&doCreate()} autoFocus />
        </div>
        <div style={{ display:'flex', gap:8, marginBottom:10 }}>
          <button className="btn btn-primary" style={{ flex:1, justifyContent:'center' }} onClick={doCreate} disabled={creating}>
            {creating ? '⏳ Creating…' : '✨ Create New Game'}
          </button>
          <button className="btn btn-secondary" style={{ whiteSpace:'nowrap' }} onClick={()=>setShowRooms(true)}
            title="Browse open rooms and join without a code">
            🌐 Rooms
          </button>
        </div>

        {/* Play vs Bot quick-start */}
        <div style={{ border:'1.5px solid rgba(180,79,255,0.25)', background:'rgba(180,79,255,0.06)', borderRadius:12, padding:12, marginBottom:14 }}>
          <div style={{ fontSize:11, color:'var(--c-purple)', fontWeight:700, marginBottom:8 }}>🤖 PLAY VS BOT — jump right in, solo</div>
          <div style={{ display:'flex', gap:4, marginBottom:8 }}>
            {['easy','medium','hard'].map(d => (
              <button key={d} onClick={()=>setBotDifficulty(d)}
                style={{ flex:1, fontSize:11, padding:'6px 0', borderRadius:7, textTransform:'capitalize', cursor:'pointer',
                  border:`1.5px solid ${botDifficulty===d?'var(--c-purple)':'rgba(255,255,255,0.1)'}`,
                  background: botDifficulty===d?'rgba(180,79,255,0.18)':'transparent',
                  color: botDifficulty===d?'var(--c-purple)':'var(--c-muted)', fontWeight:700 }}>
                {d}
              </button>
            ))}
          </div>
          <button className="btn btn-secondary" style={{ width:'100%', justifyContent:'center' }} onClick={doPlayVsBot} disabled={startingBotGame}>
            {startingBotGame ? '⏳ Setting up…' : '🤖 Play vs Bot'}
          </button>
        </div>

        {devUnlocked && <DevSetupPanel onCreate={onDevCreate} busy={devBusy} />}

        <div style={{ display:'flex', alignItems:'center', gap:10, marginBottom:14 }}>
          <div style={{ flex:1, height:1, background:'var(--c-border)' }}/>
          <span style={{ color:'var(--c-muted)', fontSize:11, textTransform:'uppercase' }}>or join</span>
          <div style={{ flex:1, height:1, background:'var(--c-border)' }}/>
        </div>
        <div style={{ display:'flex', gap:8 }}>
          <input className="input" placeholder="Room code (e.g. AB12CD)…" value={room}
            onChange={e=>setRoom(e.target.value.toUpperCase())} maxLength={8}
            onKeyDown={e=>e.key==='Enter'&&doJoin()} style={{ flex:1 }} />
          <button className="btn btn-secondary" onClick={doJoin}>Join →</button>
        </div>
        <div style={{ textAlign:'center', marginTop:10 }}>
          <button className="btn btn-secondary" style={{ fontSize:11 }} onClick={doWatch}>
            👀 Watch this room (spectate, no name needed)
          </button>
        </div>
        {error && <div style={{ color:'var(--c-red)', fontSize:12, marginTop:10, fontWeight:600 }}>⚠ {error}</div>}
      </div>

      {/* Tutorial + Art Manager entries */}
      <div style={{ marginTop:16, textAlign:'center', display:'flex', gap:8, justifyContent:'center', flexWrap:'wrap' }}>
        <button className="btn btn-secondary" style={{ fontSize:12 }} onClick={() => setShowTut(true)}>
          📖 How to Play (Tutorial)
        </button>
        <button className="btn btn-secondary" style={{ fontSize:12 }} onClick={onOpenArtManager}>
          🖼 Manage Card Artwork
        </button>
        <button className="btn btn-secondary" style={{ fontSize:12 }} onClick={() => setShowHistory(true)}>
          🏆 Match History
        </button>
        {!devUnlocked && (
          <button className="btn btn-secondary" style={{ fontSize:12, opacity:0.45 }} title="Dev access"
            onClick={()=>setShowDevLogin(true)}>🛠</button>
        )}
        {devUnlocked && (
          <button className="btn btn-secondary" style={{ fontSize:12, color:'#ff9a3c', borderColor:'rgba(255,154,60,0.5)' }}
            onClick={()=>{ if (!window.confirm('Lock the Dev Toolkit for this session?')) return; DevStore.lock(); onDevLock && onDevLock(); }}>🛠 Dev unlocked — lock</button>
        )}
      </div>
      {showDevLogin && <DevLoginModal onClose={()=>setShowDevLogin(false)}
        onSubmit={(u,p)=>{ setShowDevLogin(false); onDevAuth(u,p); }} />}
      {showTut && <Tutorial onClose={()=>setShowTut(false)} />}
      {showRooms && <RoomBrowserModal initialName={name}
        onJoin={(n,r)=>{ setShowRooms(false); onJoin(n,r); }}
        onWatch={(r)=>{ setShowRooms(false); onWatch(r); }}
        onClose={()=>setShowRooms(false)} />}
      {showHistory && <MatchHistoryModal onClose={()=>setShowHistory(false)} />}

      {/* Card size preference — applies everywhere (hand, stable, in-game header) */}
      <div style={{ marginTop:12, display:'flex', alignItems:'center', justifyContent:'center', gap:10 }}>
        <span style={{ fontSize:11, color:'var(--c-muted)' }}>🔍 Card size:</span>
        <CardSizeControl cardScale={cardScale} setCardScale={setCardScale} />
      </div>
      <div style={{ marginTop:10, textAlign:'center' }}>
        <JoinAnimSettingsButton />
      </div>

      <div style={{ textAlign:'center', marginTop:12, fontSize:11, color:'var(--c-muted)', lineHeight:2 }}>
        2–8 players · Base game + 7 expansion packs · Self-hostable
      </div>
    </div>
  );
}

// ─── Tutorial ──────────────────────────────────────────────────────────────
// Redesigned interactive onboarding guide with persistent chapter tabs, real card
// names/artwork, accurate Unstable Unicorns rules, an interactive Effect Arrow
// Legend & Live Simulator (colors, tags, 3-step sequential flow), and step-by-step
// practice boards supporting Click, Drag-and-Drop, and 1-click Auto-Demo.
const TUT_CARDS = {
  ub1:    { id:'tu-ub1',    name:'Basic Unicorn (Blue)',   type:'basic_unicorn',   emoji:'🦄',  description:'Kỳ lân cơ bản — không có kỹ năng riêng, đưa vào Chuồng (Stable) để tích đủ số lượng chiến thắng.' },
  ubaby:  { id:'tu-baby',   name:'Baby Unicorn (Pink)',    type:'baby_unicorn',    emoji:'🐴',  description:'Kỳ lân con — khởi đầu mỗi người có 1 lá từ Nursery; nếu bị trả về tay sẽ quay lại Nursery.' },
  umag:   { id:'tu-umag',   name:'Magical Flying Unicorn', type:'magical_unicorn', emoji:'🔮',  description:'Kỳ lân phép thuật — mang kỹ năng đặc biệt (khi vào sân, đầu lượt, hoặc nội tại).' },
  upg:    { id:'tu-upg',    name:'Rainbow Aura',           type:'upgrade',         emoji:'🌈',  description:'Nâng cấp (Upgrade, viền xanh lá) — đặt vào Chuồng để mang lại hiệu ứng có lợi lâu dài.' },
  dgr:    { id:'tu-dgr',    name:'Barbed Wire',            type:'downgrade',       emoji:'💣',  description:'Bùa xấu (Downgrade, viền đỏ) — thả vào Chuồng đối thủ để gây bất lợi cho họ.' },
  blast:  { id:'tu-blast',  name:'Unicorn Poison',         type:'magic',           emoji:'🪄',  description:'Phép thuật (Magic, viền vàng) — phát huy hiệu ứng tức thời (như Phá hủy 1 Kỳ lân) rồi vào Discard Pile.' },
  neigh:  { id:'tu-neigh',  name:'Neigh',                  type:'instant',         emoji:'🙅',  description:'Phản đòn tức thời (Instant, viền cam) — đánh NGOÀI lượt để chặn đứng lá bài đối thủ vừa tung ra.' },
  sneigh: { id:'tu-sneigh', name:'Super Neigh',            type:'instant',         emoji:'⚡',  description:'Siêu phản đòn — chặn lá bài vừa đánh (kể cả Neigh!) và bản thân Super Neigh không thể bị Neigh lại.' },
};
const TUT_BY_ID = Object.values(TUT_CARDS).reduce((a, c) => (a[c.id] = c, a), {});
const TUT_OPP1 = { id:'tu-opp1', name:'Basic Unicorn (Red)',   type:'basic_unicorn', emoji:'🦄', description:'Kỳ lân cơ bản của Bob.' };
const TUT_OPP2 = { id:'tu-opp2', name:'Basic Unicorn (Green)', type:'basic_unicorn', emoji:'🦄', description:'Kỳ lân cơ bản của Bob.' };
const TUT_HAND = {
  play:  [TUT_CARDS.ub1, TUT_CARDS.upg, TUT_CARDS.blast],
  neigh: [TUT_CARDS.neigh, TUT_CARDS.sneigh, TUT_CARDS.ubaby],
};

const TUT_ARROW_KEYS = ['destroy', 'sacrifice', 'remove_from_game', 'steal', 'return', 'move', 'place_modifier', 'neigh', 'spell'];

const TUT_PLAY_STEPS = [
  {
    say: 'Chào mừng đến bàn tập! Phía trên là Chuồng (Stable) của Bob, phía dưới là Chuồng và Tay bài của bạn. Hiện đang là LƯỢT MÌNH — mỗi lượt trong pha Action bạn được đánh 1 lá (hoặc rút thêm 1 lá).',
    snap: { me: [], opp: [TUT_OPP1, TUT_OPP2], banner: null },
  },
  {
    say: 'Bước 1 — Triệu hồi Kỳ lân: Đưa Basic Unicorn (Blue) từ tay vào Chuồng của bạn.',
    drill: { card: TUT_CARDS.ub1, zone: 'own' },
    snap: { me: [], opp: [TUT_OPP1, TUT_OPP2], banner: null },
    nextSnap: { me: [TUT_CARDS.ub1], opp: [TUT_OPP1, TUT_OPP2], banner: null },
  },
  {
    say: 'Bước 2 — Trang bị Upgrade: Đưa Rainbow Aura vào Chuồng của bạn để bảo vệ mọi Kỳ lân khỏi bị phá hủy (thả vào bất kỳ vị trí nào trong Chuồng của bạn).',
    drill: { card: TUT_CARDS.upg, zone: 'own' },
    snap: { me: [TUT_CARDS.ub1], opp: [TUT_OPP1, TUT_OPP2], banner: null },
    nextSnap: { me: [TUT_CARDS.ub1, TUT_CARDS.upg], opp: [TUT_OPP1, TUT_OPP2], banner: null },
  },
  {
    say: 'Lượt của Bob: Bob vừa thả lá Downgrade 💣 Barbed Wire sang Chuồng của bạn! Từ giờ mỗi khi Kỳ lân ra/vào Chuồng bạn phải bỏ bài. Tới lượt bạn phản công ngay!',
    snap: { me: [TUT_CARDS.ub1, TUT_CARDS.upg, TUT_CARDS.dgr], opp: [TUT_OPP1, TUT_OPP2], banner: null },
  },
  {
    say: 'Bước 3 — Dùng Magic nhắm mục tiêu: Dùng 🪄 Unicorn Poison nhắm thẳng vào lá Basic Unicorn (Red) đang phát sáng trong Chuồng của Bob để phá hủy nó!',
    drill: { card: TUT_CARDS.blast, zone: 'opp', onCard: 'tu-opp1' },
    snap: { me: [TUT_CARDS.ub1, TUT_CARDS.upg, TUT_CARDS.dgr], opp: [TUT_OPP1, TUT_OPP2], banner: null },
    nextSnap: { me: [TUT_CARDS.ub1, TUT_CARDS.upg, TUT_CARDS.dgr], opp: [TUT_OPP2], banner: null },
  },
  {
    say: '🎉 Xuất sắc! Bạn đã nắm vững cả 3 thao tác cốt lõi: đưa Kỳ lân vào Chuồng, đặt Upgrade/Downgrade vào Chuồng, và nhắm lá bài mục tiêu trên sân đối thủ. Mọi vùng thả hợp lệ trong trận thật luôn phát sáng gợi ý!',
    snap: { me: [TUT_CARDS.ub1, TUT_CARDS.upg, TUT_CARDS.dgr], opp: [TUT_OPP2], banner: null },
  },
];

const TUT_NEIGH_STEPS = [
  {
    say: 'Tình huống: Bob vừa tung 🌈 Rainbow Aura để bảo vệ dàn Kỳ lân của anh ta. Ngay lập tức, thanh thông báo đẩy (màu vàng) trượt xuống báo hiệu cửa sổ phản đòn Neigh!',
    snap: { me: [], opp: [TUT_OPP1], banner: 'play' },
  },
  {
    say: 'Bước 1 — Đánh Neigh ngoài lượt: Chọn/kéo lá 🙅 Neigh trên tay thả vào thanh thông báo vàng phía trên để chặn Rainbow Aura của Bob.',
    drill: { card: TUT_CARDS.neigh, zone: 'banner' },
    snap: { me: [], opp: [TUT_OPP1], banner: 'play' },
    nextSnap: { me: [], opp: [TUT_OPP1], banner: 'neigh' },
  },
  {
    say: 'Kịch tính! Bob không chịu thua và tung một lá 🙅 Neigh khác để chặn ngược lại lá Neigh của bạn! Nếu dừng ở đây thì Rainbow Aura vẫn được vào sân… nhưng bạn đang giữ ⚡ Super Neigh!',
    snap: { me: [], opp: [TUT_OPP1], banner: 'neigh' },
  },
  {
    say: 'Bước 2 — Chốt hạ bằng Super Neigh: Đưa ⚡ Super Neigh lên thanh thông báo vàng để dập tắt hoàn toàn pha phản đòn của Bob!',
    drill: { card: TUT_CARDS.sneigh, zone: 'banner' },
    snap: { me: [], opp: [TUT_OPP1], banner: 'neigh' },
    nextSnap: { me: [], opp: [TUT_OPP1], banner: 'super' },
  },
  {
    say: '🎉 Chiến thắng chuỗi Neigh! Rainbow Aura của Bob đã bị chặn vĩnh viễn và rơi vào Discard Pile. Mẹo: Super Neigh không thể bị chặn lại, hãy để dành cho những lá bài quyết định trận đấu!',
    snap: { me: [], opp: [TUT_OPP1], banner: 'super' },
  },
];

const TUT_UI_STEPS = [
  { spot:'banner', label:'🔔 Thông báo đẩy', say:'Thanh thông báo đẩy (phong cách iPhone) tự trượt xuống ở phía trên mỗi khi có cửa sổ Neigh hoặc hiệu ứng cần bạn chọn/xác nhận. Có nút ▲ Ẩn tạm và ⤢ Mở rộng, luôn chừa trống vùng Hand bên phải.' },
  { spot:'hand',   label:'🃏 Ngăn Tay bài',  say:'Ngăn Tay bài + Last Played + Chat ở bên phải: tự động trượt mở khi tới lượt hoặc cần bỏ/chọn bài từ tay, và tự thu gọn để mở rộng bàn đấu khi chờ (bấm 📌 để ghim cố định).' },
  { spot:'own',    label:'🏠 Chuồng của bạn', say:'Chuồng (Stable) của bạn — nơi chứa Kỳ lân (hàng trên) và Upgrade / Downgrade (hàng dưới). Đủ 7 Kỳ lân (hoặc mốc host cài) là thắng ngay!' },
  { spot:'opp',    label:'⚔️ Chuồng đối thủ', say:'Chuồng của các đối thủ: hiển thị huy hiệu lượt đi (▶), vừa dùng Neigh (🙅), số Kỳ lân hiện có (🦄/7) và số lá trên tay họ (🃏).' },
  { spot:'deck',   label:'📦 Deck & 🗑️ Discard', say:'Nhấn vào 📦 hoặc 🗑️ trên thanh header bất kỳ lúc nào để xem danh sách bài trong Pile Line và Discard Pile (lọc All / Base / Expansion, tìm kiếm nhanh).' },
  { spot:'log',    label:'📜 Nhật ký trận',  say:'Nhật ký ghi lại chi tiết từng hành động (ai đánh lá gì, nhắm vào ai, chuỗi Neigh ra sao) giúp bạn dễ dàng theo dõi toàn cục.' },
  { spot:'zoom',   label:'🔍 Kính lúp & Cỡ bài', say:'Mỗi lá bài trên sân, trên tay, trên thông báo đẩy hay trong bộ chọn đều có nút 🔍 (hoặc nhấn giữ / chuột phải) để phóng to đọc rõ mô tả. Nút A−/A+ chỉnh cỡ bài từ 30%–154%.' },
  { spot:'grips',  label:'✨ FX & Âm thanh', say:'Nút ✨ FX trên thanh công cụ cho phép bật/tắt từng nhóm hoạt ảnh (Spotlight, Mũi tên cong, Rung màn hình, Xé bài, Hạt phép) và tùy chỉnh nhạc nền Lofi / âm thanh SFX.' },
];

const TUT_EVENTS = [
  { key:'cast',    emoji:'✨', name:'“Activating” — Xoay 360° & Spotlight lá đang thi triển', text:'Khi bất kỳ ai đánh bài hoặc kích hoạt kỹ năng trên sân, lá bài hiện Spotlight kèm mô tả và xoay 1 vòng 360° phát sáng trước khi bắn hiệu ứng.' },
  { key:'arrows',  emoji:'🏹', name:'Mũi tên cong chỉ thị mục tiêu & Nhãn Tag màu', text:'Mũi tên phát sáng bay từ nguồn tới đúng mục tiêu kèm nhãn hành động (💥 DESTROY, 🦄 STEAL, ↩️ RETURN, 🙅 NEIGH!...) và tự cuộn dọc màn hình theo mục tiêu.' },
  { key:'suggest', emoji:'🎯', name:'Viền sáng gợi ý mục tiêu hợp lệ', text:'Khi tới lượt bạn chọn mục tiêu hoặc kéo bài, chỉ những Chuồng / lá bài hợp lệ mới sáng viền nổi bật — giúp không bao giờ bấm nhầm.' },
  { key:'danger',  emoji:'💥', name:'Chớp báo hiệu 0.5s trước khi Nổ / Xé bài', text:'Trước khi bị Phá hủy hay Hiến tế, lá bài mục tiêu sẽ phập phồng phát sáng cảnh báo ~0.5s rồi mới xé đôi và bung hạt, đợi chạy xong hoàn toàn mới chuyển bước.' },
  { key:'neigh',   emoji:'🙅', name:'Đấu trí chuỗi Neigh & Super Neigh', text:'Bất kỳ ai cầm Neigh đều nhận được thanh thông báo đẩy để chặn hoặc bỏ qua (Let it play). Ai giữ Neigh có thể nối chuỗi liên hoàn.' },
  { key:'fly',     emoji:'💨', name:'Đường bay vòng cung khi Rút / Cướp / Trả bài', text:'Lá bài bay theo quỹ đạo vòng cung mượt mà từ Deck, Discard Pile hoặc giữa các Chuồng để mọi người thấy rõ bài đi từ đâu về đâu.' },
];

const TUT_CHAPTERS = [
  { id:'flow',   emoji:'🎯', badge:'Cơ bản',    name:'Luật chơi nhanh',          desc:'Mục tiêu chiến thắng, 4 pha trong 1 lượt và giới hạn bài trên tay.' },
  { id:'cards',  emoji:'🃏', badge:'6 Loại bài', name:'Các loại lá bài',          desc:'Baby / Basic / Magical Unicorn, Upgrade, Downgrade, Magic & Instant.' },
  { id:'arrows', emoji:'🏹', badge:'Trực quan',  name:'Mũi tên & Chuỗi hiệu ứng', desc:'Bảng màu, nhãn Tag của 9 loại mũi tên và quy trình 3 bước hoạt ảnh tuần tự.' },
  { id:'ui',     emoji:'🖥️', badge:'Tương tác',  name:'Thành phần giao diện',     desc:'Đèn spotlight chỉ dẫn thông báo đẩy, ngăn Hand tự trượt, Pile Line & FX.' },
  { id:'play',   emoji:'🎮', badge:'Thực hành',  name:'Cách chơi bài (thực hành)', desc:'Tự tay triệu hồi Kỳ lân, đặt Upgrade và dùng Magic phá bài đối thủ.' },
  { id:'neigh',  emoji:'🙅', badge:'Thực hành',  name:'Lá bài Neigh (thực hành)', desc:'Trải nghiệm chặn bài ngoài lượt và lật kèo chuỗi Neigh bằng Super Neigh.' },
  { id:'events', emoji:'✨', badge:'Mô phỏng',   name:'Hiệu ứng & sự kiện',       desc:'Bấm chạy thử trực tiếp các hiệu ứng kích hoạt, cảnh báo, xé bài và bay bài.' },
  { id:'tips',   emoji:'💡', badge:'Mẹo hay',    name:'Mẹo & tiện ích',           desc:'Tối ưu trên điện thoại, chọn nhiều Base Deck, xem Pile Line và luyện với Bot.' },
];

const TUT_FLOW = [
  ['🎯', 'Mục tiêu chiến thắng', 'Người đầu tiên tích lũy đủ 7 Kỳ lân (Unicorn) trong Chuồng (Stable) của mình sẽ giành chiến thắng ngay lập tức! (Chủ phòng có thể chỉnh mốc thắng từ 4–10 tùy số người chơi).'],
  ['🌅', 'Pha 1 — Đầu lượt (Beginning of Turn)', 'Các lá bài trong Chuồng của bạn có dòng "At the beginning of your turn…" sẽ đồng loạt kích hoạt (nếu có chữ "you may", bạn được tích chọn những lá muốn dùng).'],
  ['🎴', 'Pha 2 — Rút bài (Draw Phase)', 'Rút 1 lá từ chồng bài (Deck / Pile Line) lên tay.'],
  ['⚡', 'Pha 3 — Hành động (Action Phase)', 'Chọn 1 trong 2: Đánh 1 lá bài từ trên tay ra (Kỳ lân, Upgrade, Downgrade hoặc Magic) HOẶC Rút thêm 1 lá bài từ Deck.'],
  ['✋', 'Pha 4 — Cuối lượt (End of Turn)', 'Kiểm tra giới hạn tay bài (mặc định tối đa 7 lá) — nếu cầm nhiều hơn, bạn bỏ bớt xuống còn đúng 7 lá rồi nhường lượt cho người kế tiếp.'],
];

const TUT_TIPS = [
  ['📱', 'Chơi mượt trên Điện thoại', 'Xoay ngang màn hình và bấm Toàn màn hình để có tầm nhìn rộng nhất. Ngăn Tay bài sẽ tự trượt mở khi tới lượt bạn và tự thu gọn khi chờ để nhường chỗ cho bàn đấu!'],
  ['🖱️', 'Hỗ trợ cả Chạm/Click lẫn Kéo-thả', 'Bạn có thể chạm chọn lá bài trên tay rồi bấm nút Play / chọn mục tiêu, HOẶC nắm kéo thẳng lá bài thả vào Chuồng / mục tiêu đang phát sáng.'],
  ['🔔', 'Thanh thông báo đẩy thông minh', 'Khi cần chọn mục tiêu trong khi vẫn muốn nhìn toàn bàn, bấm "▲ Ẩn" trên thanh thông báo đẩy để trượt gọn lên trên, bấm lại pill thông báo để mở xuống bất cứ lúc nào.'],
  ['🃏', 'Tùy chọn nhiều bộ Base Deck & Expansion', 'Ở phòng chờ, chủ phòng có thể chọn kết hợp giữa 2nd Edition, Control Base Deck, Chaos Base Deck, NSFW Base Deck, Diamond Edition cùng 7 gói Expansion Packs.'],
  ['📦', 'Tra cứu Pile Line & Discard Pile', 'Bấm trực tiếp vào biểu tượng 📦 hoặc 🗑️ trên góc phải thanh công cụ để lọc xem còn/mất những lá bài nào theo All / Base / Expansion Packs.'],
  ['🤖', 'Đấu thử với Bot thông minh', 'Từ màn hình chính, bấm "Play vs Bot" (Easy / Medium / Hard) để vào ván ngay lập tức và làm quen với các combo phức tạp.'],
];

const TUT_CHAP_STEPS = { play: TUT_PLAY_STEPS, neigh: TUT_NEIGH_STEPS, ui: TUT_UI_STEPS };

function TutorialArrowStage({ arrowKey, onSelectKey, artMap }) {
  const [runSeq, setRunSeq] = useState(1);
  const st = ARROW_STYLES[arrowKey] || ARROW_STYLES.destroy;
  const triggerReplay = (k) => {
    onSelectKey(k);
    setRunSeq(s => s + 1);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {/* 3-Step Sequential Choreography Banner */}
      <div className="tut-block" style={{ background: 'linear-gradient(135deg, rgba(180,79,255,0.10), rgba(79,184,255,0.08))', borderColor: 'rgba(180,79,255,0.35)' }}>
        <div style={{ fontWeight: 800, fontSize: 13, marginBottom: 8, color: '#fff' }}>
          🎬 Quy trình 3 bước hoạt ảnh tuần tự trong trận đấu
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 8 }}>
          <div style={{ background: 'rgba(0,0,0,0.28)', borderRadius: 10, padding: '8px 10px', borderLeft: '3px solid #ffe066' }}>
            <div style={{ fontWeight: 800, fontSize: 12, color: '#ffe066' }}>① Kích hoạt nguồn (0.7s)</div>
            <div style={{ fontSize: 11, color: 'var(--c-muted)', marginTop: 2, lineHeight: 1.45 }}>Lá bài thi triển nổi Spotlight / phóng to & xoay 360° phát sáng để mọi người nhận diện.</div>
          </div>
          <div style={{ background: 'rgba(0,0,0,0.28)', borderRadius: 10, padding: '8px 10px', borderLeft: `3px solid ${st.color}` }}>
            <div style={{ fontWeight: 800, fontSize: 12, color: st.color }}>② Mũi tên & Tag (0.75s)</div>
            <div style={{ fontSize: 11, color: 'var(--c-muted)', marginTop: 2, lineHeight: 1.45 }}>Tự cuộn dọc tới mục tiêu, vẽ mũi tên cong kèm hạt sáng và nhãn <b>{st.label}</b>.</div>
          </div>
          <div style={{ background: 'rgba(0,0,0,0.28)', borderRadius: 10, padding: '8px 10px', borderLeft: '3px solid #ff4fa3' }}>
            <div style={{ fontWeight: 800, fontSize: 12, color: '#ff4fa3' }}>③ Tác động hoàn tất (~1s)</div>
            <div style={{ fontSize: 11, color: 'var(--c-muted)', marginTop: 2, lineHeight: 1.45 }}>Mục tiêu chớp cảnh báo ~0.5s rồi mới Xé bài / Nổ / Bay bài xong hẳn mới chuyển lượt.</div>
          </div>
        </div>
      </div>

      {/* Live Interactive SVG Arrow Simulator */}
      <div className="tut-stage" style={{ padding: '16px 14px' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ display: 'inline-block', padding: '3px 10px', borderRadius: 999, background: 'rgba(16,8,32,0.95)', border: `1.5px solid ${st.color}`, color: '#fff', fontSize: 11.5, fontWeight: 800, boxShadow: `0 0 12px ${st.color}66` }}>
              {st.label}
            </span>
            <b style={{ fontSize: 13.5, color: st.color }}>{st.viTitle}</b>
          </div>
          <button type="button" className="btn btn-secondary" style={{ fontSize: 11, padding: '4px 10px' }} onClick={() => setRunSeq(s => s + 1)}>
            ↻ Phát lại hiệu ứng
          </button>
        </div>
        <div style={{ fontSize: 12, color: 'var(--c-muted)', marginBottom: 12, lineHeight: 1.5 }}>{st.viDesc}</div>

        <div key={`${arrowKey}-${runSeq}`} style={{ position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'space-between', minHeight: 118, padding: '8px 12px', background: 'rgba(0,0,0,0.28)', borderRadius: 12 }}>
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, zIndex: 2 }}>
            <div style={{ animation: 'tut-spin-360 0.72s cubic-bezier(0.22,1,0.36,1)', borderRadius: 10, boxShadow: `0 0 20px ${st.color}88` }}>
              <GameCard card={arrowKey === 'neigh' ? TUT_CARDS.neigh : arrowKey === 'place_modifier' ? TUT_CARDS.dgr : TUT_CARDS.blast} small artMap={artMap} />
            </div>
            <span style={{ fontSize: 10, color: 'var(--c-muted)', fontWeight: 700 }}>Nguồn kích hoạt</span>
          </div>

          {/* Animated Curved SVG Arrow in the middle */}
          <svg viewBox="0 0 280 96" style={{ flex: 1, height: 96, overflow: 'visible', pointerEvents: 'none' }}>
            <circle cx="14" cy="58" r="7" fill="none" stroke={st.color} strokeWidth="2.5" opacity="0.7" />
            <path d="M 14 58 Q 140 6 266 58" fill="none" stroke={st.color} strokeWidth="9" strokeLinecap="round" opacity="0.2" />
            <path
              d="M 14 58 Q 140 6 266 58"
              fill="none"
              stroke={st.color}
              strokeWidth="3.8"
              strokeLinecap="round"
              strokeDasharray="280"
              style={{ filter: `drop-shadow(0 0 8px ${st.color})`, animation: 'tut-arrow-dash 0.75s cubic-bezier(0.22,1,0.36,1) forwards' }}
            />
            <path
              d="M 14 58 Q 140 6 266 58"
              fill="none"
              stroke="#ffffff"
              strokeWidth="1.4"
              strokeLinecap="round"
              strokeDasharray="280"
              opacity="0.85"
              style={{ animation: 'tut-arrow-dash 0.75s cubic-bezier(0.22,1,0.36,1) forwards' }}
            />
            <g transform="translate(266, 58) rotate(22)">
              <polygon points="0,0 -15,-7 -11,0 -15,7" fill={st.color} style={{ filter: `drop-shadow(0 0 6px ${st.color})` }} />
            </g>
            <circle cx="266" cy="58" r="14" fill="none" stroke={st.color} strokeWidth="2.2" opacity="0.75" strokeDasharray="5 4" />
            <g transform="translate(140, 22)">
              <rect x="-56" y="-12" width="112" height="22" rx="11" fill="rgba(16,8,32,0.95)" stroke={st.color} strokeWidth="1.5" />
              <text x="0" y="3" textAnchor="middle" fill="#fff" fontSize="10.5" fontWeight="800">{st.label}</text>
            </g>
          </svg>

          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, zIndex: 2 }}>
            <div style={{ borderRadius: 10, outline: `2.5px solid ${st.color}`, outlineOffset: 3, boxShadow: `0 0 22px ${st.color}77` }}>
              <GameCard card={TUT_OPP1} small artMap={artMap} />
            </div>
            <span style={{ fontSize: 10, color: st.color, fontWeight: 800 }}>Mục tiêu</span>
          </div>
        </div>
      </div>

      {/* All 9 Arrow Types Grid */}
      <div style={{ fontSize: 12, color: 'var(--c-muted)' }}>
        Nhấn vào bất kỳ thẻ nào bên dưới để xem mô phỏng trực tiếp màu sắc & nhãn Tag của mũi tên đó:
      </div>
      <div className="tut-arrow-grid">
        {TUT_ARROW_KEYS.map((k) => {
          const item = ARROW_STYLES[k];
          const active = arrowKey === k;
          return (
            <button
              key={k}
              type="button"
              className="tut-arrow-card"
              onClick={() => triggerReplay(k)}
              style={{
                borderColor: active ? item.color : 'rgba(255,255,255,0.09)',
                boxShadow: active ? `0 0 20px ${item.color}33` : 'none',
                background: active ? 'rgba(255,255,255,0.07)' : undefined,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, width: '100%' }}>
                <span style={{
                  display: 'inline-flex', alignItems: 'center', gap: 5,
                  padding: '3px 10px', borderRadius: 999,
                  background: 'rgba(16, 8, 32, 0.94)',
                  border: `1.5px solid ${item.color}`,
                  color: '#fff', fontSize: 11, fontWeight: 800,
                  boxShadow: `0 0 10px ${item.color}44`,
                }}>
                  {item.label}
                </span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 10.5, color: item.color, fontWeight: 800 }}>
                  <span style={{ width: 10, height: 10, borderRadius: '50%', background: item.color, boxShadow: `0 0 8px ${item.color}` }} />
                  {item.color.toUpperCase()}
                </span>
              </div>
              <div style={{ fontWeight: 800, fontSize: 13, color: '#fff', marginTop: 2 }}>{item.viTitle}</div>
              <div style={{ fontSize: 11.5, color: 'var(--c-muted)', lineHeight: 1.5 }}>{item.viDesc}</div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function Tutorial({ onClose }) {
  const artMap = useArtMap();
  const [chap, setChap]   = useState(null);           // null = chapter menu
  const [step, setStep]   = useState(0);
  const [mode, setModeState] = useState(() => { try { return localStorage.getItem('uu_tut_mode') === 'drag' ? 'drag' : 'click'; } catch { return 'click'; } });
  const setMode = m => { setModeState(m); try { localStorage.setItem('uu_tut_mode', m); } catch {} };
  const [sel, setSel]     = useState(null);           // picked-up card id (click mode)
  const [play, setPlay]   = useState(null);           // simulated board { me:[cards], opp:[cards], banner }
  const [bad, setBad]     = useState(null);           // { msg, n } wrong-action hint
  const [toast, setToast] = useState(null);           // { n } success flash
  const [demo, setDemo]   = useState(null);           // events chapter live demo { key, n }
  const [arrowDemoKey, setArrowDemoKey] = useState('destroy');
  const [tghost, setTghost] = useState(null);         // drag ghost { cardId, x, y }
  const tdragRef = useRef(null);

  const openChap = id => {
    setChap(id); setStep(0); setSel(null); setBad(null); setToast(null); setDemo(null);
    if (id === 'play')  setPlay(TUT_PLAY_STEPS[0].snap);
    if (id === 'neigh') setPlay(TUT_NEIGH_STEPS[0].snap);
  };
  const steps = TUT_CHAP_STEPS[chap] || [];
  const cur = steps[step];

  // auto-clear transient feedback
  useEffect(() => { if (!bad) return; const t = setTimeout(() => setBad(null), 2800); return () => clearTimeout(t); }, [bad]);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), 900); return () => clearTimeout(t); }, [toast]);
  useEffect(() => { if (!demo) return; const t = setTimeout(() => setDemo(null), 4200); return () => clearTimeout(t); }, [demo]);

  const syncStepSnap = (targetIdx) => {
    const s = steps[targetIdx];
    if (s?.snap) setPlay({ me: [...(s.snap.me || [])], opp: [...(s.snap.opp || [])], banner: s.snap.banner ?? null });
  };

  const completeDrill = () => {
    setSel(null); setBad(null); setToast({ n: Date.now() });
    if (cur?.nextSnap) {
      setPlay({ me: [...(cur.nextSnap.me || [])], opp: [...(cur.nextSnap.opp || [])], banner: cur.nextSnap.banner ?? null });
    }
    setTimeout(() => {
      setStep(s => {
        const nextIdx = Math.min(steps.length - 1, s + 1);
        const ns = steps[nextIdx];
        if (ns?.snap) setPlay({ me: [...(ns.snap.me || [])], opp: [...(ns.snap.opp || [])], banner: ns.snap.banner ?? null });
        return nextIdx;
      });
    }, 680);
  };

  const tryDrop = (cardId, zone, onCard) => {
    const d = cur?.drill;
    if (!d || !cardId) return;
    let why = null;
    if (cardId !== d.card.id) why = 'Lá này chưa dùng được ở bước này — hãy chọn lá đang sáng viền vàng trên tay bài.';
    else if (zone !== d.zone) why = d.zone === 'banner' ? 'Hãy thả lá Neigh lên THANH THÔNG BÁO VÀNG ở phía trên!'
      : d.zone === 'own' ? 'Hãy đặt lá bài này vào Chuồng (Stable) CỦA BẠN (vùng đang sáng viền xanh).'
      : 'Hãy nhắm vào Chuồng của BOB (đối thủ) ở phía trên!';
    else if (d.onCard && onCard !== d.onCard) why = 'Hãy nhắm ĐÚNG vào lá Kỳ lân đang phát sáng trong Chuồng của Bob.';
    if (why) { setBad({ msg: why, n: Date.now() }); return; }
    completeDrill();
  };

  // drag-mode engine: window listeners re-registered per render so tryDrop closes over the current step
  useEffect(() => {
    const mv = e => { if (tdragRef.current) setTghost(g => (g ? { ...g, x: e.clientX, y: e.clientY } : g)); };
    const up = e => {
      const d = tdragRef.current; if (!d) return;
      tdragRef.current = null; setTghost(null);
      const el = document.elementFromPoint(e.clientX, e.clientY);
      const zoneEl = el?.closest?.('[data-tzone]');
      if (!zoneEl) return;
      tryDrop(d.cardId, zoneEl.dataset.tzone, el?.closest?.('[data-card-id]')?.dataset?.cardId);
    };
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', up);
    return () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); };
  });
  const startTDrag = (e, card) => {
    if (e.button != null && e.button !== 0) return;
    try { e.preventDefault(); } catch {}
    tdragRef.current = { cardId: card.id };
    setTghost({ cardId: card.id, x: e.clientX, y: e.clientY });
  };
  const tapZone = zone => e => {
    if (mode !== 'click') return;
    tryDrop(sel, zone, e.target?.closest?.('[data-card-id]')?.dataset?.cardId);
  };
  const playedIds = new Set([...(play?.me || []), ...(play?.opp || [])].map(c => c.id));
  const handCards = (chap === 'play' || chap === 'neigh')
    ? TUT_HAND[chap].filter(c => !playedIds.has(c.id) && !(chap === 'neigh' && ((play?.banner === 'neigh' && c.id === 'tu-neigh') || (play?.banner === 'super' && (c.id === 'tu-neigh' || c.id === 'tu-sneigh')))))
    : [];
  const zoneHL = k => (cur?.drill?.zone === k) && !cur?.drill?.onCard && (mode === 'drag' || sel === cur?.drill?.card?.id);
  const tutPlayers = (key) => ({
    bob: { id:'bob', name:'Bob', stable: play?.opp || [], handCount:4, connected:true, isBot: key==='play',
           unicornCount: (play?.opp||[]).filter(c => ['baby_unicorn','basic_unicorn','magical_unicorn'].includes(c.type)).length },
    me:  { id:'me', name:'Bạn', stable: play?.me || [], handCount: handCards.length, connected:true,
           unicornCount: (play?.me||[]).filter(c => ['baby_unicorn','basic_unicorn','magical_unicorn'].includes(c.type)).length },
  });
  const goPrev = () => {
    const prevIdx = Math.max(0, step - 1);
    setStep(prevIdx); setSel(null); setBad(null);
    if (isPractice) syncStepSnap(prevIdx);
  };
  const goNext = () => {
    const nextIdx = Math.min(steps.length - 1, step + 1);
    setStep(nextIdx); setSel(null); setBad(null);
    if (isPractice) syncStepSnap(nextIdx);
  };

  const curChapIdx = TUT_CHAPTERS.findIndex(c => c.id === chap);
  const curChap = curChapIdx >= 0 ? TUT_CHAPTERS[curChapIdx] : null;
  const nextChap = curChapIdx >= 0 && curChapIdx < TUT_CHAPTERS.length - 1 ? TUT_CHAPTERS[curChapIdx + 1] : null;
  const isPractice = chap === 'play' || chap === 'neigh';

  return (
    <div className="tut-overlay" data-tut-overlay="true">
      <div className="tut-wrap">
        {/* Sticky Header */}
        <div className="tut-head">
          {chap && <button className="btn btn-secondary" style={{ fontSize:12, padding:'6px 10px' }} onClick={() => openChap(null)} title="Về trang danh mục">🏠 Danh mục</button>}
          <b style={{ fontSize:15, color:'#fff' }}>{curChap ? `${curChap.emoji} ${curChap.name}` : '📖 Cẩm nang & Hướng dẫn chơi — Unstable Unicorns'}</b>
          {isPractice && (
            <div data-tut-mode style={{ marginLeft:'auto', display:'flex', gap:4 }}>
              <button className={`btn ${mode==='click' ? 'btn-primary' : 'btn-secondary'}`} style={{ fontSize:11, padding:'5px 10px' }} aria-pressed={mode==='click'} onClick={() => setMode('click')}>🖱 Click</button>
              <button className={`btn ${mode==='drag' ? 'btn-primary' : 'btn-secondary'}`} style={{ fontSize:11, padding:'5px 10px' }} aria-pressed={mode==='drag'} onClick={() => setMode('drag')}>✋ Kéo-thả</button>
            </div>
          )}
          <button className="btn btn-secondary" style={{ fontSize:12, padding:'6px 12px', marginLeft: isPractice ? 6 : 'auto' }} onClick={onClose}>✕ Đóng</button>
        </div>

        {/* Persistent Quick-Switch Chapter Tabs when inside any chapter */}
        {chap && (
          <div className="tut-tabs" role="tablist" aria-label="Chuyển nhanh chương hướng dẫn">
            {TUT_CHAPTERS.map(c => (
              <button
                key={c.id}
                type="button"
                role="tab"
                aria-selected={chap === c.id}
                className={`tut-tab${chap === c.id ? ' active' : ''}`}
                onClick={() => openChap(c.id)}
              >
                <span>{c.emoji}</span>
                <span>{c.name}</span>
              </button>
            ))}
          </div>
        )}

        {/* Home Chapter Menu */}
        {!chap && (
          <div className="tut-menu" data-tut-menu="true">
            <div className="tut-block" style={{ marginBottom: 12, background: 'linear-gradient(135deg, rgba(180,79,255,0.14), rgba(255,79,163,0.08))', borderColor: 'rgba(180,79,255,0.4)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
              <div style={{ flex: '1 1 260px' }}>
                <div style={{ fontWeight: 900, fontSize: 15, color: '#fff', marginBottom: 4 }}>🦄 Mới chơi lần đầu? Chỉ mất 2 phút để nắm toàn bộ!</div>
                <div style={{ color: 'var(--c-muted)', fontSize: 12.5, lineHeight: 1.55 }}>
                  Xem nhanh luật cơ bản, giải mã <b>9 màu sắc &amp; nhãn Tag của mũi tên hiệu ứng</b>, hoặc nhảy thẳng vào <b>bàn tập thực hành</b> để tự tay đánh bài và phản đòn Neigh.
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button className="btn btn-primary" style={{ fontSize: 12 }} onClick={() => openChap('play')}>🎮 Thực hành ngay</button>
                <button className="btn btn-secondary" style={{ fontSize: 12 }} onClick={() => openChap('arrows')}>🏹 Xem bảng mũi tên</button>
              </div>
            </div>
            <div className="tut-menu-grid">
              {TUT_CHAPTERS.map(c => (
                <button key={c.id} className="tut-menu-card" onClick={() => openChap(c.id)}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                    <span style={{ fontSize: 28 }}>{c.emoji}</span>
                    <span style={{ fontSize: 10, fontWeight: 800, padding: '2px 8px', borderRadius: 999, background: 'rgba(180,79,255,0.18)', color: '#e0b0ff', border: '1px solid rgba(180,79,255,0.35)' }}>
                      {c.badge}
                    </span>
                  </div>
                  <div style={{ fontWeight:800, fontSize:14.5, marginBottom:5, color:'#fff' }}>{c.name}</div>
                  <div style={{ fontSize:12, color:'var(--c-muted)', lineHeight:1.55 }}>{c.desc}</div>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Chapter 1: Quick Rules */}
        {chap === 'flow' && (
          <div className="tut-static">
            {TUT_FLOW.map(([e, t, s]) => (
              <div key={t} className="tut-block" data-tut-block={t}>
                <b style={{ fontSize:14, color:'#fff' }}>{e} {t}</b>
                <div style={{ fontSize:13, color:'var(--c-muted)', marginTop:4, lineHeight:1.6 }}>{s}</div>
              </div>
            ))}
          </div>
        )}

        {/* Chapter 2: Card Types */}
        {chap === 'cards' && (
          <div className="tut-static">
            <div style={{ fontSize:12.5, color:'var(--c-muted)', marginBottom:4, lineHeight:1.6 }}>
              Mỗi lá bài có màu viền &amp; nhãn loại bài riêng. Nhấn <b>🔍</b> (hoặc chuột phải) trên lá bài khi chơi thật để đọc toàn văn hiệu ứng, hoặc bấm <b>🎮 Thực hành</b> để thử ngay trên bàn tập:
            </div>
            <div className="tut-cards-grid">
              {Object.values(TUT_CARDS).map(c => (
                <div key={c.id} className="tut-carditem" data-tut-card={c.type}>
                  <GameCard card={c} artMap={artMap} />
                  <div style={{ flex:1, minWidth:0 }}>
                    <div style={{ fontWeight:800, fontSize:13, color:'#fff' }}>{TYPE_LABEL[c.type]} · {c.name}</div>
                    <div style={{ fontSize:11.5, color:'var(--c-muted)', lineHeight:1.55, margin:'4px 0 8px' }}>{c.description}</div>
                    <button className="btn btn-secondary" style={{ fontSize:10.5, padding:'4px 10px' }}
                      onClick={() => openChap(c.id === TUT_CARDS.neigh.id || c.id === TUT_CARDS.sneigh.id ? 'neigh' : 'play')}>🎮 Thực hành</button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Chapter 3: Effect Arrows (Colors, Tags & 3-Phase Choreography) */}
        {chap === 'arrows' && (
          <TutorialArrowStage arrowKey={arrowDemoKey} onSelectKey={setArrowDemoKey} artMap={artMap} />
        )}

        {/* Chapter 4: UI Tour */}
        {chap === 'ui' && cur && (
          <>
            <div style={{ display:'flex', gap:6, flexWrap:'wrap' }}>
              {TUT_UI_STEPS.map((s, idx) => (
                <button
                  key={s.spot}
                  type="button"
                  className={`btn ${step === idx ? 'btn-primary' : 'btn-secondary'}`}
                  style={{ fontSize:11, padding:'4px 10px' }}
                  onClick={() => setStep(idx)}
                >
                  {s.label}
                </button>
              ))}
            </div>
            <div className="tut-board" data-tut-act={cur.spot || ''} data-tut-mock="true">
              <div className={`tut-region tut-banner${cur.spot==='banner' ? ' tut-spot':''}`} data-tut-region="banner" onClick={() => setStep(0)}>
                🔔 <b>Thông báo đẩy (iPhone style)</b> — Chọn 1 lá bài để BỎ (DISCARD): <span style={{ color:'#4fffa0' }}>Chạm lá bài hoặc bấm ▲ Ẩn / ⤢ Mở rộng</span>
              </div>
              <div className={`tut-region${cur.spot==='opp' ? ' tut-spot':''}`} data-tut-region="opp" onClick={() => setStep(3)}>
                <Stable player={{ id:'bob', name:'Bob', stable:[TUT_OPP1, TUT_OPP2], handCount:4, connected:true, unicornCount:2 }} winCondition={7} artMap={artMap}
                  statusBadge={{ text:'▶ Currently in turn', bg:'rgba(255,224,102,0.15)', color:'#ffe066', border:'rgba(255,224,102,0.4)' }} />
              </div>
              <div className={`tut-region${cur.spot==='own' ? ' tut-spot':''}`} data-tut-region="own" onClick={() => setStep(2)}>
                <Stable player={{ id:'me', name:'Bạn', stable:[TUT_CARDS.ub1, TUT_CARDS.upg], handCount:3, connected:true, unicornCount:1 }} isMe winCondition={7} artMap={artMap} />
              </div>
              <div className={`tut-region tut-handrow${cur.spot==='hand' ? ' tut-spot':''}`} data-tut-region="hand" onClick={() => setStep(1)}>
                <div style={{ width:'100%', display:'flex', justifyContent:'space-between', fontSize:10.5, color:'var(--c-muted)', marginBottom:2 }}>
                  <span>🃏 TAY BÀI CỦA BẠN (tự trượt mở khi tới lượt · bấm 📌 để ghim)</span>
                  <span>− / ▣ / ⤢ · A− · 📌 · ▶</span>
                </div>
                {[TUT_CARDS.blast, TUT_CARDS.dgr, TUT_CARDS.neigh].map(c => <GameCard key={c.id} card={c} small artMap={artMap} />)}
              </div>
              <div style={{ display:'flex', gap:8, flexWrap:'wrap' }}>
                <div className={`tut-region tut-mini${cur.spot==='deck' ? ' tut-spot':''}`} data-tut-region="deck" onClick={() => setStep(4)}>📦 Pile Line 42 · 🗑️ Discard 8</div>
                <div className={`tut-region tut-mini${cur.spot==='log' ? ' tut-spot':''}`} data-tut-region="log" onClick={() => setStep(5)}>📜 Nhật ký: Bạn đánh Rainbow Aura…</div>
                <div className={`tut-region tut-mini${cur.spot==='zoom' ? ' tut-spot':''}`} data-tut-region="zoom" onClick={() => setStep(6)}>🔍 Chi tiết lá · A−/A+ (30%–154%)</div>
                <div className={`tut-region tut-mini${cur.spot==='grips' ? ' tut-spot':''}`} data-tut-region="grips" onClick={() => setStep(7)}>✨ Cài đặt FX &amp; 🎵 Nhạc Lofi</div>
              </div>
            </div>
          </>
        )}

        {/* Chapters 5 & 6: Interactive Practice Boards (Play & Neigh) */}
        {isPractice && cur && (
          <>
            {/* Instruction Bubble on TOP of the board so users immediately read what to do */}
            <div className="tut-bubble" data-tut-bubble="true">
              <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', gap:8, marginBottom:4, flexWrap:'wrap' }}>
                <span style={{ fontSize:11, fontWeight:800, color:'#4fb8ff', textTransform:'uppercase', letterSpacing:0.6 }}>
                  Bước {step + 1} / {steps.length}
                </span>
                {cur.drill && (
                  <span style={{ fontSize:11, color:'#ffe066', fontWeight:700 }}>
                    {mode === 'drag' ? '✋ Giữ & kéo lá viền vàng thả vào vùng sáng xanh' : '🖱 Nhấp chọn lá viền vàng → nhấp vào vùng sáng xanh'}
                  </span>
                )}
              </div>
              <div>💬 {cur.say}</div>
            </div>

            <div className="tut-board" data-tut-board="true">
              {chap === 'neigh' && play?.banner && (
                <div data-tzone="banner" onClick={tapZone('banner')}
                  className={`tut-banner${zoneHL('banner') ? ' tut-zone-hl' : ''}${play.banner === 'super' ? ' tut-banner-ok' : ''}`}>
                  {play.banner === 'play' && <>⚡ <b>Bob</b> đang đánh: 🌈 <b>Rainbow Aura</b> — chọn/kéo 🙅 <b>Neigh</b> thả vào thanh này để chặn!</>}
                  {play.banner === 'neigh' && <>🙅 Bạn vừa Neigh! Nhưng <b>Bob</b> tung một lá <b>Neigh</b> phản đòn (cần <b>SUPER NEIGH</b> để chốt hạ!)</>}
                  {play.banner === 'super' && <>✅ <b>Super Neigh</b> thắng tuyệt đối — lá của Bob bị chặn vĩnh viễn!</>}
                </div>
              )}
              <div data-tzone="opp" onClick={tapZone('opp')} className={`tut-region${zoneHL('opp') ? ' tut-zone-hl' : ''}${bad && cur?.drill?.zone === 'opp' ? ' tut-bad-shake' : ''}`}>
                <Stable player={tutPlayers(chap).bob} winCondition={7} artMap={artMap} isCurrentTurn={chap === 'neigh' || (chap === 'play' && step === 3)}
                  highlight={!!cur?.drill?.onCard && cur.drill.zone === 'opp'}
                  dragKind={cur?.drill?.onCard && cur.drill.zone === 'opp' ? 'card' : undefined}
                  dragValidIds={cur?.drill?.onCard ? new Set([cur.drill.onCard]) : undefined} />
              </div>
              <div data-tzone="own" onClick={tapZone('own')} className={`tut-region${zoneHL('own') ? ' tut-zone-hl' : ''}${bad && cur?.drill?.zone === 'own' && !cur?.drill?.onCard ? ' tut-bad-shake' : ''}`}>
                <Stable player={tutPlayers(chap).me} isMe isCurrentTurn={chap === 'play' && step !== 3} winCondition={7} artMap={artMap}
                  allowOwnClick={!!cur?.drill?.onCard && cur.drill.zone === 'own'}
                  dragKind={cur?.drill?.onCard && cur.drill.zone === 'own' ? 'card' : undefined}
                  dragValidIds={cur?.drill?.onCard ? new Set([cur.drill.onCard]) : undefined} />
              </div>
              <div className="tut-handrow" data-tzone="hand">
                <span style={{ fontSize:10.5, color:'var(--c-muted)', fontWeight:800, marginRight:4 }}>🃏 TAY BÀI:</span>
                {handCards.map(card => (
                  <div key={card.id} data-tut-hand={card.id}
                    className={`tut-handcard${cur?.drill?.card?.id === card.id ? ' tut-card-hl' : ''}`}
                    style={{ touchAction:'none' }}
                    onClick={mode === 'click' ? (e) => { e.stopPropagation(); setSel(card.id); } : undefined}
                    onPointerDown={mode === 'drag' ? (e) => startTDrag(e, card) : undefined}>
                    <GameCard card={card} small artMap={artMap} selected={sel === card.id} selectable />
                  </div>
                ))}
              </div>
              {bad && <div key={bad.n} className="tut-bad" data-tut-bad="true">⚠ {bad.msg}</div>}
              {toast && <div key={toast.n} className="tut-toast" data-tut-toast="true">👍 Chính xác!</div>}
            </div>

            <div className="tut-nav" data-tut-nav="true">
              <button className="btn btn-secondary" style={{ fontSize:12 }} disabled={step === 0} onClick={goPrev}>‹ Quay lại</button>
              <div style={{ flex:1, height:6, borderRadius:999, background:'rgba(255,255,255,0.08)', overflow:'hidden', minWidth:80 }}>
                <div style={{ height:'100%', width:`${Math.round(((step + 1) / steps.length) * 100)}%`, background:'linear-gradient(90deg,#b44fff,#4fffa0)', transition:'width 0.25s ease' }} />
              </div>
              <span style={{ fontSize:11.5, color:'var(--c-muted)', minWidth:44, textAlign:'center' }}>{step + 1} / {steps.length}</span>
              {cur.drill ? (
                <>
                  <button className="btn btn-secondary" style={{ fontSize:12 }} onClick={() => { setSel(null); setBad(null); }}>↻ Thử lại</button>
                  <button className="btn btn-primary" style={{ fontSize:12 }} onClick={completeDrill} title="Tự động thực hiện mẫu bước này">✨ Làm mẫu</button>
                </>
              ) : (
                step < steps.length - 1
                  ? <button className="btn btn-primary" style={{ fontSize:12 }} onClick={goNext}>Tiếp ›</button>
                  : (nextChap
                      ? <button className="btn btn-primary" style={{ fontSize:12 }} onClick={() => openChap(nextChap.id)}>Qua: {nextChap.name} ›</button>
                      : <button className="btn btn-primary" style={{ fontSize:12 }} onClick={() => setChap(null)}>🏠 Về danh mục</button>)
              )}
            </div>
          </>
        )}

        {/* Chapter 7: Events & Live Effect Demos */}
        {chap === 'events' && (
          <div className="tut-static">
            <div className="tut-stage" data-tut-demo={demo?.key || ''} style={{ minHeight:152, padding:12, marginBottom:4, display:'flex', flexDirection:'column', justifyContent:'center' }}>
              {!demo && <div style={{ color:'var(--c-muted)', fontSize:12.5, padding:20, textAlign:'center' }}>Nhấn <b>▶ Chạy thử</b> ở bất kỳ mục nào bên dưới để xem mô phỏng trực tiếp ngay tại sân khấu này.</div>}
              {demo?.key === 'cast' && (
                <Stable player={{ id:'bob', name:'Bob', stable:[TUT_OPP1], handCount:4, connected:true, unicornCount:1 }} winCondition={7} artMap={artMap} castingCard={TUT_CARDS.upg} />
              )}
              {demo?.key === 'arrows' && (
                <div key={demo.n} style={{ display:'flex', alignItems:'center', justifyContent:'space-between', padding:'6px 14px' }}>
                  <GameCard card={TUT_CARDS.blast} small artMap={artMap} />
                  <svg viewBox="0 0 240 76" style={{ flex:1, height:76, overflow:'visible' }}>
                    <path d="M 12 52 Q 120 4 228 52" fill="none" stroke="#ff4d4f" strokeWidth="3.8" strokeLinecap="round" strokeDasharray="260" style={{ filter:'drop-shadow(0 0 8px #ff4d4f)', animation:'tut-arrow-dash 0.75s ease-out forwards' }} />
                    <g transform="translate(228, 52) rotate(22)"><polygon points="0,0 -14,-6 -10,0 -14,6" fill="#ff4d4f" /></g>
                    <g transform="translate(120, 18)">
                      <rect x="-52" y="-11" width="104" height="20" rx="10" fill="rgba(16,8,32,0.95)" stroke="#ff4d4f" strokeWidth="1.5" />
                      <text x="0" y="3" textAnchor="middle" fill="#fff" fontSize="10" fontWeight="800">💥 DESTROY</text>
                    </g>
                  </svg>
                  <GameCard card={TUT_OPP1} small artMap={artMap} />
                </div>
              )}
              {demo?.key === 'suggest' && (
                <>
                  <div className="tut-banner" style={{ marginBottom:8 }}>🎯 Click a Unicorn card in an opponent&apos;s stable to DESTROY it</div>
                  <Stable player={{ id:'bob', name:'Bob', stable:[TUT_OPP1, TUT_OPP2], handCount:4, connected:true, unicornCount:2 }} winCondition={7} artMap={artMap}
                    highlight dragKind="card" dragValidIds={new Set([TUT_OPP1.id])} dragDim />
                </>
              )}
              {demo?.key === 'danger' && (
                <div key={demo.n} className="tut-stage screen-shake" style={{ border:'1px solid rgba(255,85,85,0.5)', borderRadius:12, padding:18, background:'rgba(255,45,45,0.08)', fontSize:14 }}>
                  💥 <b>Unicorn Poison!</b> — Kỳ lân của bạn chớp đỏ cảnh báo 0.5s rồi bị phá hủy!
                  <div className="tut-danger-demo" />
                </div>
              )}
              {demo?.key === 'neigh' && (
                <div key={demo.n} className="tut-banner">🙅 <b>Bob</b> vừa đánh <b>Neigh</b> chặn lá Rainbow Aura của bạn — bạn có muốn dùng <b>Super Neigh</b> phản đòn không? <span style={{ fontSize:10, opacity:.75 }}>⏳ 5s</span></div>
              )}
              {demo?.key === 'fly' && (
                <div key={demo.n} style={{ position:'relative', height:112 }}>
                  <div className="tut-fly-card" style={{ position:'absolute', left:14, top:14 }}>
                    <GameCard card={TUT_OPP1} small artMap={artMap} />
                  </div>
                  <div style={{ position:'absolute', right:16, top:38, fontSize:13, fontWeight:800, color:'#4fffa0' }}>🦄 STEAL → Bay sang Chuồng mới!</div>
                </div>
              )}
            </div>
            {TUT_EVENTS.map(ev => (
              <div key={ev.key} className="tut-block" style={{ display:'flex', gap:12, alignItems:'flex-start', justifyContent:'space-between' }} data-tut-event={ev.key}>
                <div style={{ display:'flex', gap:10, alignItems:'flex-start', flex:1 }}>
                  <button className="btn btn-secondary" style={{ fontSize:11, padding:'5px 10px', flexShrink:0 }} onClick={() => setDemo({ key:ev.key, n:Date.now() })}>▶ Chạy thử</button>
                  <div>
                    <b style={{ fontSize:13.5, color:'#fff' }}>{ev.emoji} {ev.name}</b>
                    <div style={{ fontSize:12, color:'var(--c-muted)', lineHeight:1.55, marginTop:3 }}>{ev.text}</div>
                  </div>
                </div>
                {ev.key === 'arrows' && (
                  <button className="btn btn-primary" style={{ fontSize:11, padding:'5px 10px', flexShrink:0 }} onClick={() => openChap('arrows')}>
                    🏹 Xem đủ 9 mũi tên
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        {/* Chapter 8: Tips */}
        {chap === 'tips' && (
          <div className="tut-static">
            {TUT_TIPS.map(([e, t, s]) => (
              <div key={t} className="tut-block">
                <b style={{ fontSize:13.5, color:'#fff' }}>{e} {t}</b>
                <div style={{ fontSize:12.5, color:'var(--c-muted)', marginTop:4, lineHeight:1.6 }}>{s}</div>
              </div>
            ))}
          </div>
        )}

        {/* Footer Navigation for Static Chapters */}
        {(chap === 'flow' || chap === 'cards' || chap === 'arrows' || chap === 'events' || chap === 'tips') && (
          <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', gap:10, flexWrap:'wrap', marginTop:4 }}>
            <button className="btn btn-secondary" onClick={() => setChap(null)}>🏠 Về danh mục</button>
            {nextChap && (
              <button className="btn btn-primary" onClick={() => openChap(nextChap.id)}>
                Tiếp theo: {nextChap.emoji} {nextChap.name} ›
              </button>
            )}
          </div>
        )}

        {/* Footer Navigation for UI Tour */}
        {chap === 'ui' && cur && (
          <div className="tut-nav" data-tut-nav="true">
            <button className="btn btn-secondary" style={{ fontSize:12 }} disabled={step === 0} onClick={goPrev}>‹ Trước</button>
            <div className="tut-bubble" style={{ flex:1, padding:'8px 12px', fontSize:12.5 }}>💬 <b>{cur.label}:</b> {cur.say}</div>
            {step < steps.length - 1
              ? <button className="btn btn-primary" style={{ fontSize:12 }} onClick={goNext}>Sau ›</button>
              : <button className="btn btn-primary" style={{ fontSize:12 }} onClick={() => openChap('play')}>🎮 Thực hành ›</button>}
          </div>
        )}
      </div>
      {tghost && typeof document !== 'undefined' && createPortal(
        <div className="tut-ghost" style={{ left:tghost.x, top:tghost.y }}>
          <GameCard card={TUT_BY_ID[tghost.cardId]} small artMap={artMap} selected />
        </div>, document.body)}
    </div>
  );
}

// ─── Pre-game loading (card-art preload gate) ────────────────────────────────
// Downloads every card image (server art/ folder + local uploads, i.e. deck &
// expansion art) so nobody sees blank cards once the match begins.
function preloadAllArt(onProgress) {
  const srcs = Object.values(ArtStore.all()).filter(s => typeof s === 'string' && s);
  if (typeof window === 'undefined' || typeof window.Image !== 'function' || !srcs.length) {
    try { onProgress(100); } catch { /* reporting must never break the screen */ }
    return;
  }
  let i = 0, done = 0;
  const total = srcs.length, CONC = 12;
  const report = () => { try { onProgress(Math.round(done / total * 100)); } catch {} };
  const next = () => {
    if (i >= total) { report(); return; }
    const img = new window.Image();
    img.onload = img.onerror = () => { done++; report(); next(); };
    img.src = srcs[i++];
  };
  for (let k = 0; k < CONC; k++) next();
}

function LoadingScreen({ players, selfPid, ownPct }) {
  return (
    <div className="loading-wrap" data-loading-panel="true">
      <div className="loading-title">🦄 Loading the stables…</div>
      <div className="loading-sub">Downloading all card art (deck + expansions). The match begins when everyone is ready.</div>
      <div className="loading-list">
        {(players || []).map(p => {
          const pct = p.id === selfPid ? ownPct : p.pct;
          const ready = p.isBot || pct >= 100;
          return (
            <div key={p.id} className={`loading-row${p.id === selfPid ? ' me' : ''}`} data-load-player={p.id}>
              <div className="loading-row-top">
                <span className="loading-name">
                  {p.isBot ? '🤖 ' : ''}{p.name || 'Player'}{p.id === selfPid ? ' (you)' : ''}
                  {!p.connected && !p.isBot && <span className="loading-off"> · offline</span>}
                </span>
                <span className={`loading-pct${ready ? ' ok' : ''}`}>{ready ? 'Ready ✓' : pct + '%'}</span>
              </div>
              <div className="loading-bar">
                <div className={`loading-bar-fill${ready ? ' ok' : ''}`} style={{ width: (ready ? 100 : pct) + '%' }} />
              </div>
            </div>
          );
        })}
      </div>
      <div className="loading-hint">💡 Already-loaded cards (cached art) finish almost instantly</div>
    </div>
  );
}

// Game-show style kickoff shown once when the match actually begins.
function StartIntro({ winCondition, onDone }) {
  const [phase, setPhase] = useState('ready');
  useEffect(() => {
    try { SoundEngine.unlock(); SoundEngine.playSfx('start'); } catch { /* audio is best-effort */ }
    try {
      const S = typeof window !== 'undefined' ? window.speechSynthesis : null;
      if (S && typeof window.SpeechSynthesisUtterance === 'function') {
        S.cancel();
        const a = new window.SpeechSynthesisUtterance('Ready...');
        a.rate = 0.95; a.pitch = 1.15; a.volume = 1;
        const b = new window.SpeechSynthesisUtterance('Start!');
        b.rate = 0.9; b.pitch = 1.5; b.volume = 1;
        S.speak(a);
        setTimeout(() => { try { S.speak(b); } catch {} }, 1100);
      }
    } catch { /* speech is best-effort */ }
    const t1 = setTimeout(() => setPhase('go'), 1200);
    const t2 = setTimeout(() => { try { onDone && onDone(); } catch {} }, 3400);
    return () => { clearTimeout(t1); clearTimeout(t2); };
  }, []); // eslint-disable-line
  const wc = winCondition || 7;
  return (
    <div className="start-intro" data-start-intro={phase}>
      {phase === 'go' && <Confetti active />}
      {phase === 'ready'
        ? <div className="start-intro-ready">READY?</div>
        : (
          <div className="start-intro-go">
            <div className="start-intro-go-text">🎉 START!</div>
            <div className="start-intro-note">Collect {wc} unicorns in your stable to win the game!</div>
          </div>
        )}
    </div>
  );
}

// ─── Lobby ────────────────────────────────────────────────────────────────────
function LobbyScreen({ players, isHost, roomId, onStart, onSettings, settings, onLeave, onAddBot, onRemoveBot }) {
  const [exps, setExps]       = useState(settings?.expansions || []);
  const [baseDecks, setBaseDecks] = useState(settings?.baseDecks?.length ? settings.baseDecks : ['2nd_edition']);
  const [baseCatalog, setBaseCatalog] = useState(BASE_DECK_META);
  const [winCond, setWinCond] = useState(settings?.winCondition || 7);
  const [copied, setCopied]   = useState(false);
  const [nsfwPending, setNsfwPending] = useState(false); // NSFW age gate
  const [botDifficulty, setBotDifficulty] = useState('medium');
  const BOT_NAMES = ['Rainbow Rex','Sparkle Sam','Glitter Gus','Chaos Cassie','Neigh Nancy','Prism Pete'];

  useEffect(() => {
    fetch(`${API_BASE}/api/base-decks`).then(r => r.ok ? r.json() : null).then(d => {
      if (Array.isArray(d) && d.length > 0) setBaseCatalog(d);
    }).catch(() => {});
  }, []);

  // Keep in sync when host settings are broadcast to non-host players
  useEffect(() => {
    setExps(settings?.expansions || []);
    setBaseDecks(settings?.baseDecks?.length ? settings.baseDecks : ['2nd_edition']);
    setWinCond(settings?.winCondition || 7);
  }, [settings]);

  const [copyFailed, setCopyFailed] = useState(false);
  const shareUrl = `${window.location.origin}?room=${roomId}`;
  // navigator.clipboard is only defined in secure contexts (HTTPS/localhost). On a
  // plain-HTTP deployment (or some embedded/iframe contexts) it's `undefined`, so
  // calling .writeText on it throws synchronously — with no try/catch this silently
  // killed the click handler before setCopied(true) ever ran, making the button
  // appear to do nothing. Fall back to the legacy execCommand('copy') approach,
  // and show a visible failure state (with the link text selected) if both fail
  // so the user isn't left guessing.
  const copy = () => {
    const done = () => { setCopyFailed(false); setCopied(true); setTimeout(()=>setCopied(false),2000); };
    const fail = () => { setCopyFailed(true); setTimeout(()=>setCopyFailed(false),4000); };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(shareUrl).then(done).catch(() => {
        if (!legacyCopy(shareUrl)) fail(); else done();
      });
      return;
    }
    if (legacyCopy(shareUrl)) done(); else fail();
  };

  const toggleExp = (id) => {
    // NSFW expansion requires age confirmation before enabling
    if (id === 'nsfw' && !exps.includes('nsfw')) {
      setNsfwPending(true);
      return;
    }
    const next = exps.includes(id) ? exps.filter(e=>e!==id) : [...exps, id];
    setExps(next);
    onSettings({ expansions:next, baseDecks, winCondition:winCond });
  };

  const toggleBaseDeck = (id) => {
    if (!isHost) return;
    const exists = baseDecks.includes(id);
    if (exists && baseDecks.length <= 1) return; // keep at least 1 base deck checked
    const next = exists ? baseDecks.filter(b => b !== id) : [...baseDecks, id];
    setBaseDecks(next);
    onSettings({ expansions:exps, baseDecks:next, winCondition:winCond });
  };

  const confirmNsfw = () => {
    const next = [...exps, 'nsfw'];
    setExps(next);
    onSettings({ expansions:next, baseDecks, winCondition:winCond });
    setNsfwPending(false);
  };

  const changeWin = (n) => {
    setWinCond(n);
    onSettings({ expansions:exps, baseDecks, winCondition:n });
  };

  const baseTotal = baseDecks.reduce((a, id) => {
    const found = baseCatalog.find(b => b.id === id) || BASE_DECK_BY_ID[id];
    return a + (found?.cardCount || 0);
  }, 0);
  const totalCards = baseTotal + exps.reduce((a,id)=>a+(EXP_META[id]?.cardCount||0),0);

  return (
    <div style={{ maxWidth:760, margin:'0 auto', padding:'24px 16px', display:'flex', gap:20, flexWrap:'wrap' }}>

      {/* NSFW age confirmation gate */}
      {nsfwPending && (
        <div style={{ position:'fixed', inset:0, background:'rgba(0,0,0,0.82)', zIndex:900, display:'flex', alignItems:'center', justifyContent:'center' }}>
          <div className="panel animate-bounce-in" style={{ padding:32, maxWidth:360, textAlign:'center', border:'2px solid rgba(255,79,163,0.5)' }}>
            <div style={{ fontSize:44, marginBottom:10 }}>🔞</div>
            <div className="font-title" style={{ fontSize:20, color:'var(--c-pink)', marginBottom:8 }}>Adults Only</div>
            <div style={{ color:'var(--c-text)', fontSize:13, lineHeight:1.7, marginBottom:6 }}>
              The <strong>NSFW expansion</strong> contains sexually explicit content intended for adults aged <strong>18 and over</strong>.
            </div>
            <div style={{ color:'var(--c-muted)', fontSize:12, lineHeight:1.6, marginBottom:22 }}>
              By enabling this expansion, you confirm that <em>all players</em> at this table are 18 or older and consent to adult content.
            </div>
            <div style={{ display:'flex', gap:10, justifyContent:'center' }}>
              <button className="btn btn-primary" onClick={confirmNsfw} style={{ background:'linear-gradient(135deg,#ff4fa3,#b44fff)' }}>
                ✓ I'm 18+ — Enable
              </button>
              <button className="btn btn-secondary" onClick={()=>setNsfwPending(false)}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      {/* Left column */}
      <div style={{ flex:'1 1 280px' }}>
        <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom:20 }}>
          <div>
            <div className="animate-float" style={{ fontSize:42 }}>🦄</div>
            <h1 className="font-title" style={{ fontSize:24, background:'linear-gradient(135deg,#ff4fa3,#b44fff,#4fb8ff)', WebkitBackgroundClip:'text', WebkitTextFillColor:'transparent' }}>
              Unstable Unicorns
            </h1>
          </div>
          <button className="btn btn-secondary" style={{ fontSize:11, alignSelf:'flex-start' }} onClick={onLeave}>← Leave</button>
        </div>

        {/* Room code */}
        <div className="panel" style={{ padding:14, marginBottom:10 }}>
          <div style={{ fontSize:11, color:'var(--c-muted)', marginBottom:5 }}>ROOM CODE — share this with friends</div>
          <div style={{ display:'flex', alignItems:'center', gap:8 }}>
            <div className="font-title" style={{ fontSize:28, letterSpacing:6, color:'var(--c-yellow)', flex:1 }}>{roomId}</div>
            <button className="btn btn-secondary" onClick={copy} style={{ fontSize:11, padding:'6px 10px' }}>{copied?'✓ Copied':copyFailed?'⚠ Copy failed':'📋 Copy Link'}</button>
          </div>
          {copyFailed && (
            <input readOnly value={shareUrl} onFocus={e=>e.target.select()}
              style={{ marginTop:8, width:'100%', fontSize:11, padding:'6px 8px', boxSizing:'border-box' }} />
          )}
        </div>

        {/* Players */}
        <div className="panel" style={{ padding:14, marginBottom:10 }}>
          <div style={{ fontSize:11, color:'var(--c-muted)', marginBottom:8 }}>PLAYERS ({Object.keys(players).length}/8)</div>
          {Object.values(players).map(p => (
            <div key={p.id} style={{ display:'flex', alignItems:'center', gap:8, padding:'5px 0', borderBottom:'1px solid rgba(255,255,255,0.05)' }}>
              <div style={{ width:7, height:7, borderRadius:'50%', background: p.isBot?'var(--c-purple)':(p.connected?'var(--c-green)':'var(--c-red)'), flexShrink:0 }}/>
              <span style={{ fontWeight:700, fontSize:13 }}>{p.isBot ? '🤖 ' : ''}{p.name}</span>
              {p.isHost && <span style={{ fontSize:10, background:'rgba(255,224,102,0.15)', color:'var(--c-yellow)', borderRadius:4, padding:'1px 6px' }}>HOST</span>}
              {p.isBot && (
                <span style={{ fontSize:10, background:'rgba(180,79,255,0.15)', color:'var(--c-purple)', borderRadius:4, padding:'1px 6px', textTransform:'capitalize' }}>
                  {p.botDifficulty || 'medium'}
                </span>
              )}
              {p.isBot && isHost && (
                <button
                  onClick={() => onRemoveBot(p.id)}
                  title="Remove bot"
                  style={{ marginLeft:'auto', background:'none', border:'none', color:'var(--c-muted)', cursor:'pointer', fontSize:14, padding:'2px 6px', lineHeight:1 }}
                >✕</button>
              )}
            </div>
          ))}
          {isHost && Object.keys(players).length < 8 && (
            <div style={{ marginTop:10, paddingTop:10, borderTop:'1px solid rgba(255,255,255,0.06)' }}>
              <div style={{ fontSize:11, color:'var(--c-muted)', marginBottom:6 }}>ADD A BOT OPPONENT</div>
              <div style={{ display:'flex', gap:6, alignItems:'center', flexWrap:'wrap' }}>
                <div style={{ display:'flex', gap:4 }}>
                  {['easy','medium','hard'].map(d => (
                    <button key={d} onClick={()=>setBotDifficulty(d)}
                      style={{ fontSize:11, padding:'6px 10px', borderRadius:7, textTransform:'capitalize', cursor:'pointer',
                        border:`1.5px solid ${botDifficulty===d?'var(--c-purple)':'rgba(255,255,255,0.1)'}`,
                        background: botDifficulty===d?'rgba(180,79,255,0.18)':'transparent',
                        color: botDifficulty===d?'var(--c-purple)':'var(--c-muted)', fontWeight:700 }}>
                      {d}
                    </button>
                  ))}
                </div>
                <button className="btn btn-secondary" style={{ fontSize:11, padding:'6px 12px' }}
                  onClick={() => {
                    const used = new Set(Object.values(players).filter(p=>p.isBot).map(p=>p.name));
                    const name = BOT_NAMES.find(n => !used.has(n)) || `Bot ${Object.keys(players).length}`;
                    onAddBot(name, botDifficulty);
                  }}>
                  🤖 Add Bot
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Win condition + modes (host only) */}
        {isHost && (
          <div className="panel" style={{ padding:14, marginBottom:10 }}>
            <div style={{ fontSize:11, color:'var(--c-muted)', marginBottom:8 }}>WIN CONDITION</div>
            <div style={{ display:'flex', alignItems:'center', gap:8, flexWrap:'wrap', marginBottom:12 }}>
              <span style={{ fontSize:12 }}>First to</span>
              {[5,6,7,8].map(n => (
                <button key={n} onClick={()=>changeWin(n)} style={{ width:32, height:32, borderRadius:8, border:`2px solid ${winCond===n?'var(--c-purple)':'rgba(255,255,255,0.1)'}`, background: winCond===n?'rgba(180,79,255,0.2)':'transparent', color: winCond===n?'var(--c-purple)':'var(--c-muted)', cursor:'pointer', fontWeight:800, fontSize:13 }}>{n}</button>
              ))}
              <span style={{ fontSize:11, color:'var(--c-muted)' }}>unicorns · ~{totalCards} cards</span>
            </div>
            <div style={{ fontSize:11, color:'var(--c-muted)', marginBottom:8 }}>GAME MODES</div>
            <div style={{ display:'flex', flexDirection:'column', gap:6 }}>
              {[
                { key:'localMode', icon:'🖥️', label:'Local Mode', desc:'All hands visible — play on one screen, pass between players' },
                { key:'debugMode', icon:'🐛', label:'Debug Mode', desc:'Host can see all cards, skip turns, draw specific cards' },
              ].map(({ key, icon, label, desc }) => {
                const enabled = settings?.[key] || false;
                const toggleMode = () => onSettings({ expansions:exps, baseDecks, winCondition:winCond, [key]:!enabled, ...(key==='localMode'?{}:{localMode:settings?.localMode||false}), ...(key==='debugMode'?{}:{debugMode:settings?.debugMode||false}) });
                return (
                  <div key={key}
                    role="checkbox"
                    aria-checked={enabled}
                    tabIndex={0}
                    onClick={toggleMode}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleMode(); } }}
                    style={{ display:'flex', alignItems:'center', gap:10, padding:'8px 10px', borderRadius:8, cursor:'pointer',
                      background: enabled?'rgba(79,255,160,0.08)':'rgba(255,255,255,0.03)',
                      border:`1.5px solid ${enabled?'rgba(79,255,160,0.4)':'rgba(255,255,255,0.08)'}`,
                      transition:'all 0.15s' }}>
                    <span style={{ fontSize:16 }}>{icon}</span>
                    <div style={{ flex:1 }}>
                      <div style={{ fontSize:12, fontWeight:800, color: enabled?'var(--c-green)':'var(--c-text)' }}>{label}</div>
                      <div style={{ fontSize:10, color:'var(--c-muted)', marginTop:1 }}>{desc}</div>
                    </div>
                    <div style={{ width:20, height:20, borderRadius:'50%', border:`2px solid ${enabled?'var(--c-green)':'rgba(255,255,255,0.2)'}`, background:enabled?'var(--c-green)':'transparent', display:'flex', alignItems:'center', justifyContent:'center', fontSize:11, color:'white', fontWeight:800 }}>
                      {enabled?'✓':''}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Start button */}
        {isHost ? (
          <button className="btn btn-primary" style={{ width:'100%', justifyContent:'center', fontSize:15, padding:14 }}
            onClick={onStart} disabled={Object.keys(players).length < 2}>
            🚀 Start Game{Object.keys(players).length < 2 ? ' (need 2+ players)' : ` — ${Object.keys(players).length} players`}
          </button>
        ) : (
          <div style={{ textAlign:'center', color:'var(--c-muted)', fontSize:13, padding:14, background:'rgba(255,255,255,0.03)', borderRadius:12 }}>
            ⏳ Waiting for the host to start the game…
          </div>
        )}
      </div>

      {/* Right column — base decks & expansions */}
      <div style={{ flex:'1 1 300px' }}>
        <div style={{ fontSize:11, color:'var(--c-muted)', textTransform:'uppercase', letterSpacing:1, marginBottom:8 }}>
          {isHost ? '🃏 Base Decks — check 1+ (default: 2nd Edition)' : '🃏 Base Decks (set by host)'}
        </div>
        <div style={{ display:'flex', flexDirection:'column', gap:6, marginBottom:16 }}>
          {baseCatalog.map(b => {
            const checked = baseDecks.includes(b.id);
            const hex = (b.color || '#b44fff').replace('#', '');
            const rgb = [0,2,4].map(i => parseInt(hex.slice(i, i+2), 16) || 180).join(',');
            return (
              <div key={b.id}
                onClick={isHost ? () => toggleBaseDeck(b.id) : undefined}
                style={{
                  border: `1.5px solid ${checked ? b.color : 'rgba(255,255,255,0.1)'}`,
                  borderRadius: 10, padding: '8px 12px',
                  cursor: isHost ? 'pointer' : 'default',
                  opacity: isHost ? 1 : 0.7,
                  background: checked ? `rgba(${rgb},0.10)` : 'rgba(255,255,255,0.02)',
                  display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
                }}>
                <div>
                  <div style={{ display:'flex', alignItems:'center', gap:6, flexWrap:'wrap' }}>
                    <span style={{ fontWeight:800, fontSize:13, color: checked ? b.color : 'var(--c-text)' }}>{b.name}</span>
                    <span style={{ fontSize:9, borderRadius:4, padding:'1px 5px', fontWeight:700, background: b.ageRating==='18+' ? 'rgba(255,85,85,0.2)' : 'rgba(255,255,255,0.1)', color: b.ageRating==='18+' ? 'var(--c-red)' : 'var(--c-muted)' }}>{b.ageRating}</span>
                    <span style={{ fontSize:10, color:'var(--c-muted)' }}>{b.cardCount} cards</span>
                  </div>
                </div>
                <div style={{ width:20, height:20, borderRadius:5, flexShrink:0, border:`2px solid ${checked ? b.color : 'rgba(255,255,255,0.2)'}`, background: checked ? b.color : 'transparent', display:'flex', alignItems:'center', justifyContent:'center', color:'#fff', fontSize:12, fontWeight:800 }}>
                  {checked ? '✓' : ''}
                </div>
              </div>
            );
          })}
        </div>

        <div style={{ fontSize:11, color:'var(--c-muted)', textTransform:'uppercase', letterSpacing:1, marginBottom:10 }}>
          {isHost ? '⚙️ Expansion Packs — toggle on/off' : '📦 Expansion Packs (set by host)'}
        </div>
        <div style={{ display:'flex', flexDirection:'column', gap:7 }}>
          {Object.keys(EXP_META).map(id => (
            <ExpCard key={id} id={id} enabled={exps.includes(id)} onToggle={()=>toggleExp(id)} disabled={!isHost} />
          ))}
        </div>
        {!isHost && <div style={{ fontSize:11, color:'var(--c-muted)', textAlign:'center', marginTop:8 }}>Only the host can enable or disable expansions</div>}
      </div>
    </div>
  );
}

// ─── Game Over ────────────────────────────────────────────────────────────────
function Confetti({ active }) {
  const canvasRef = useRef(null);
  const rafRef    = useRef(null);
  const particles = useRef([]);

  useEffect(() => {
    if (!active) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext && canvas.getContext('2d');
    if (!ctx) return; // jsdom / canvas-less environments: skip the particle layer

    const resize = () => { canvas.width = window.innerWidth; canvas.height = window.innerHeight; };
    resize();
    window.addEventListener('resize', resize);

    const COLORS = ['#ffe066','#ff9a3c','#ff4fb0','#b44fff','#4fffb0','#4fb0ff','#ffffff'];
    const SHAPES = ['rect','circle','ribbon'];
    const COUNT  = 180;

    const spawn = () => ({
      x:     Math.random() * canvas.width,
      y:     -20 - Math.random() * 80,
      w:     6 + Math.random() * 8,
      h:     4 + Math.random() * 6,
      color: COLORS[Math.floor(Math.random() * COLORS.length)],
      shape: SHAPES[Math.floor(Math.random() * SHAPES.length)],
      vx:    (Math.random() - 0.5) * 2.5,
      vy:    2.5 + Math.random() * 4,
      spin:  (Math.random() - 0.5) * 0.25,
      angle: Math.random() * Math.PI * 2,
      alpha: 1,
      life:  1,
      decay: 0.003 + Math.random() * 0.004,
    });

    particles.current = Array.from({ length: COUNT }, spawn);

    const draw = () => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);

      particles.current.forEach(p => {
        p.x     += p.vx;
        p.y     += p.vy;
        p.vy    += 0.07;           // gravity
        p.angle += p.spin;
        p.life  -= p.decay;
        p.alpha  = Math.max(0, p.life);

        ctx.save();
        ctx.globalAlpha = p.alpha;
        ctx.translate(p.x, p.y);
        ctx.rotate(p.angle);
        ctx.fillStyle = p.color;

        if (p.shape === 'circle') {
          ctx.beginPath();
          ctx.arc(0, 0, p.w / 2, 0, Math.PI * 2);
          ctx.fill();
        } else if (p.shape === 'ribbon') {
          ctx.fillRect(-p.w / 2, -p.h / 4, p.w, p.h / 2);
        } else {
          ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        }
        ctx.restore();
      });

      // Respawn dead particles for 5 s, then let them drain
      particles.current = particles.current.map(p =>
        p.life <= 0 && p._age < 300 ? { ...spawn(), _age: (p._age || 0) + 1 } : p
      ).filter(p => p.life > 0 || !p._age || p._age < 300);

      if (particles.current.length > 0) rafRef.current = requestAnimationFrame(draw);
    };

    rafRef.current = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(rafRef.current);
      window.removeEventListener('resize', resize);
    };
  }, [active]);

  if (!active) return null;
  return (
    <canvas ref={canvasRef} style={{
      position: 'fixed', inset: 0, pointerEvents: 'none', zIndex: 999,
    }} />
  );
}

function GameOverScreen({ winner, players, winCondition, playerId, onBackToMenu, onBackToLobby, roomId }) {
  const isWinner   = playerId && playerId === winner;
  const winnerName = players?.[winner]?.name ?? 'Someone';
  const sorted     = Object.values(players ?? {}).sort((a, b) => (b.unicornCount || 0) - (a.unicornCount || 0));

  // Stagger the standings rows in
  const [visRows, setVisRows] = useState(0);
  useEffect(() => {
    SoundEngine.playSfx('win');
    let i = 0;
    const t = setInterval(() => { i++; setVisRows(i); if (i >= sorted.length) clearInterval(t); }, 180);
    return () => clearInterval(t);
  }, [sorted.length]);

  return (
    <>
      <Confetti active={isWinner} />

      <div className="animate-bounce-in" style={{
        textAlign: 'center', padding: '40px 24px',
        maxWidth: 520, margin: '60px auto',
        background: 'rgba(255,255,255,0.03)',
        border: '2px solid rgba(255,224,102,0.25)',
        borderRadius: 20,
        boxShadow: isWinner ? '0 0 60px rgba(255,224,102,0.15), 0 0 120px rgba(180,79,255,0.1)' : 'none',
      }}>

        {/* Trophy / sad emoji */}
        <div className="animate-float" style={{ fontSize: 90, lineHeight: 1, marginBottom: 8 }}>
          {isWinner ? '🏆' : '🦄'}
        </div>

        {/* Winner headline */}
        <h1 className="font-title" style={{
          fontSize: 42, margin: '8px 0 4px',
          background: 'linear-gradient(135deg,#ffe066,#ff9a3c,#ff4fb0)',
          WebkitBackgroundClip: 'text', WebkitTextFillColor: 'transparent',
          lineHeight: 1.1,
        }}>
          {isWinner ? 'You Win!' : `${winnerName} Wins!`}
        </h1>

        <p style={{ color: 'var(--c-muted)', fontSize: 14, marginBottom: 28 }}>
          {isWinner
            ? `You assembled ${winCondition || 7} unicorns and conquered the stable! 🎉`
            : `${winnerName} assembled ${winCondition || 7} unicorns first.`}
        </p>

        {/* Final standings */}
        <div className="panel" style={{ padding: '4px 0', marginBottom: 28, textAlign: 'left' }}>
          <div style={{ padding: '8px 16px 6px', fontSize: 10, color: 'var(--c-muted)', textTransform: 'uppercase', letterSpacing: 1 }}>
            Final Standings
          </div>
          {sorted.map((p, i) => (
            <div key={p.id} className={i < visRows ? 'animate-slide-in' : ''} style={{
              display: 'flex', alignItems: 'center', gap: 10,
              padding: '9px 16px',
              borderTop: '1px solid rgba(255,255,255,0.06)',
              opacity: i < visRows ? 1 : 0,
              transition: 'opacity 0.3s',
              background: p.id === winner ? 'rgba(255,224,102,0.06)' : 'transparent',
            }}>
              <span style={{ fontSize: 18, width: 28, textAlign: 'center' }}>
                {i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `${i+1}.`}
              </span>
              <span style={{
                flex: 1, fontWeight: p.id === winner ? 800 : 500,
                color: p.id === winner ? 'var(--c-yellow)' : 'var(--c-text)',
              }}>
                {p.isBot ? '🤖 ' : ''}{p.name}
                {p.id === playerId && p.id !== winner && <span style={{ color: 'var(--c-muted)', fontSize: 11, marginLeft: 6 }}>(you)</span>}
              </span>
              <span style={{ color: 'var(--c-purple)', fontWeight: 700 }}>{p.unicornCount || 0} 🦄</span>
            </div>
          ))}
        </div>

        {onBackToLobby && (
          <button className="btn btn-primary" style={{ width: '100%', justifyContent: 'center', fontSize: 15, marginBottom: 10 }}
            onClick={onBackToLobby}>
            🔁 Play Again — Back to Lobby
          </button>
        )}
        <button className="btn btn-secondary" style={{ width: '100%', justifyContent: 'center', fontSize: 13 }}
          onClick={onBackToMenu}>
          ← Leave Room
        </button>
        {roomId && (
          <div style={{ marginTop: 12, fontSize: 11, color: 'var(--c-muted)', lineHeight: 1.6 }}>
            Room <b style={{ color: 'var(--c-yellow)', letterSpacing: 2 }}>{roomId}</b> stays open while players remain —
            “Play Again” keeps everyone together on this same code.
          </div>
        )}
      </div>
    </>
  );
}

// ─── Game Board ───────────────────────────────────────────────────────────────
// ─── 🐛 Bug report wizard (R30) ──────────────────────────────────────────────
// Step 1 lists the cards that were played or are active right now (every Stable +
// the pending effect / pending card / Neigh chain) for multi-select; step 2 is the
// problem form (Vietnamese tag chips + free text). Submitting sends bug_report —
// the server stores the report PLUS the whole match log + this client's UiRlog
// trail under code ROOM-TIMESTAMP, viewable from the dev console.
const BUG_TAGS = ['Không hoạt động', 'Gây treo hệ thống', 'Mất hình ảnh', 'Hiệu ứng sai luật', 'Bị chặn/Neigh nhầm', 'Không bị chặn/Neigh', 'Hoạt ảnh lỗi', 'Âm thanh lỗi', 'Text sai', 'Khác'];
function BugReportModal({ state, send, savedCode, onClearCode, onClose, selfPid }) {
  const [step, setStep]         = useState(1);
  const [picked, setPicked]     = useState(() => new Set());
  const [q, setQ]               = useState('');
  const [tags, setTags]         = useState(() => new Set());
  const [desc, setDesc]         = useState('');
  const [sent, setSent]         = useState(false);
  const rows = useMemo(() => {
    const out = []; const seen = new Set();
    const push = (c, owner, where) => {
      if (!c || !c.name) return;
      const idk = c.id || c.name;           // one row per card INSTANCE, wherever it sits
      if (seen.has(idk)) return; seen.add(idk);
      out.push({ key: `${owner}:${where}:${idk}`, id: idk, name: c.name, type: c.type || '', owner, where });
    };
    const players = state?.players || {};
    const me = players[selfPid];
    for (const pid of state?.playerOrder || Object.keys(players)) {
      const p = players[pid]; if (!p) continue;
      for (const c of p.stable || []) push(c, p.name, 'stable');
    }
    if (state?.pendingCard) push(state.pendingCard, players[state.pendingCardPlayerId]?.name || me?.name || '?', 'đang chờ');
    const pe = state?.pendingEffect;
    if (pe?.sourceCard) push(pe.sourceCard, 'hiệu ứng', 'đang kích hoạt');
    else if (pe?.source) push({ id: String(pe.source).slice(0, 48), name: String(pe.source) }, 'hiệu ứng', 'đang kích hoạt');
    // The card just played — it can be BLOCKED and bounced back to hand, which is
    // exactly what needs reporting, so list it (and my whole hand) explicitly.
    if (state?.lastPlayed) push(state.lastPlayed, me?.name || 'tôi', 'vừa đánh');
    for (const c of me?.hand || []) push(c, me?.name || 'tôi', 'trên tay');
    for (const c of (state?.discardPile || []).slice(0, 150)) push(c, 'Bộ bài bỏ', 'discard');
    return out;
  }, [state, selfPid]);
  const fl = q.trim().toLowerCase();
  const shown = fl ? rows.filter(r => (r.name + ' ' + r.owner + ' ' + r.type).toLowerCase().includes(fl)) : rows;
  const toggle = (s, v) => { const n = new Set(s); n.has(v) ? n.delete(v) : n.add(v); return n; };
  const chosen = rows.filter(r => picked.has(r.key));
  const submit = () => {
    send({
      type: 'bug_report',
      cards: chosen.map(r => ({ id: r.id, name: r.name, owner: r.owner })),
      tags: [...tags], desc,
      clientEvents: UiRlog.snapshot(),
    });
    setSent(true);
  };
  const card = { position:'fixed', inset:0, zIndex:1400, background:'rgba(8,4,16,0.85)', display:'flex', alignItems:'center', justifyContent:'center', padding:10 };
  const panel = { width:'min(520px, 94vw)', maxHeight:'86vh', overflowY:'auto', background:'#171025', border:'2px solid rgba(255,85,85,0.55)', borderRadius:14, padding:14, color:'#e8e0f5' };
  if (sent && savedCode) {
    return (
      <div style={card} data-report-done>
        <div style={panel}>
          <div style={{ fontSize:22, textAlign:'center' }}>✅ Đã gửi báo cáo</div>
          <div style={{ textAlign:'center', margin:'10px 0', fontSize:13, opacity:0.85 }}>Log của trận đấu đã được lưu kèm báo cáo:</div>
          <div data-report-code style={{ fontFamily:'monospace', fontSize:15, textAlign:'center', background:'rgba(255,255,255,0.08)', border:'1px dashed rgba(255,255,255,0.3)', borderRadius:8, padding:'8px 10px', wordBreak:'break-all' }}>{savedCode}</div>
          <div style={{ display:'flex', gap:8, justifyContent:'center', marginTop:12 }}>
            <button className="btn btn-secondary" onClick={() => legacyCopy(savedCode)}>⧉ Copy mã</button>
            <button className="btn btn-primary" onClick={() => { onClearCode?.(); onClose(); }}>Đóng</button>
          </div>
        </div>
      </div>
    );
  }
  return (
    <div style={card} data-report-modal onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div style={panel}>
        <div style={{ display:'flex', alignItems:'center', gap:8, marginBottom:8 }}>
          <span style={{ fontWeight:800, color:'#ff5555' }}>🐛 Báo lỗi lá bài {step === 1 ? '(1/2)' : '(2/2)'}</span>
          <button className="btn btn-secondary" style={{ marginLeft:'auto', padding:'2px 8px' }} onClick={onClose}>✕</button>
        </div>
        {step === 1 ? (<>
          <div style={{ fontSize:11, opacity:0.7, marginBottom:6 }}>Chọn lá bài bị lỗi (stable, trên tay, vừa đánh, bài bỏ…). Có thể bỏ trống nếu là lỗi chung của ván:</div>
          <input data-report-search placeholder="🔍 Tìm lá bài…" value={q} onChange={e => setQ(e.target.value)}
            style={{ width:'100%', boxSizing:'border-box', background:'rgba(255,255,255,0.07)', border:'1px solid rgba(255,255,255,0.2)', borderRadius:8, padding:'6px 8px', color:'#e8e0f5', fontSize:12, marginBottom:6 }} />
          <div style={{ maxHeight:'44vh', overflowY:'auto', border:'1px solid rgba(255,255,255,0.12)', borderRadius:8 }}>
            {!shown.length && <div style={{ padding:10, fontSize:12, opacity:0.6 }}>{rows.length ? 'Không có lá nào khớp từ khóa — bấm Tiếp để bỏ qua.' : 'Chưa có lá bài nào trong ván này.'}</div>}
            {shown.map(r => (
              <label key={r.key} data-report-card={r.key} style={{ display:'flex', gap:8, alignItems:'center', padding:'5px 8px', borderBottom:'1px solid rgba(255,255,255,0.06)', fontSize:12, cursor:'pointer' }}>
                <input type="checkbox" checked={picked.has(r.key)} onChange={() => setPicked(s => toggle(s, r.key))} />
                <span style={{ flex:1 }}>{r.name}</span>
                <span style={{ opacity:0.55 }}>{r.owner}{r.where !== 'stable' ? ` · ${r.where}` : ''}</span>
              </label>
            ))}
          </div>
          <div style={{ display:'flex', gap:8, marginTop:10, justifyContent:'flex-end' }}>
            <span style={{ fontSize:11, opacity:0.6, alignSelf:'center', marginRight:'auto' }}>{picked.size} đã chọn</span>
            <button className="btn btn-primary" data-report-next onClick={() => setStep(2)}>Tiếp →</button>
          </div>
        </>) : (<>
          <div style={{ fontSize:11, opacity:0.7, marginBottom:4 }}>{chosen.length ? chosen.map(c => c.name).join(', ') : 'Không chọn lá nào — báo lỗi chung của ván.'}</div>
          <div style={{ display:'flex', flexWrap:'wrap', gap:5, margin:'6px 0 10px' }}>
            {BUG_TAGS.map(t => (
              <button key={t} data-report-tag={t} className={`btn ${tags.has(t) ? 'btn-primary' : 'btn-secondary'}`}
                style={{ fontSize:11, padding:'3px 8px' }} onClick={() => setTags(s => toggle(s, t))}>{tags.has(t) ? '✓ ' : ''}{t}</button>
            ))}
          </div>
          <textarea data-report-desc placeholder="Mô tả lỗi (xảy ra khi nào, bạn làm gì, lỗi ra sao)…" value={desc} onChange={e => setDesc(e.target.value)}
            style={{ width:'100%', boxSizing:'border-box', minHeight:84, background:'rgba(255,255,255,0.07)', border:'1px solid rgba(255,255,255,0.2)', borderRadius:8, padding:'6px 8px', color:'#e8e0f5', fontSize:12, resize:'vertical' }} />
          <div style={{ display:'flex', gap:8, marginTop:10 }}>
            <button className="btn btn-secondary" onClick={() => setStep(1)}>← Quay lại</button>
            <button className="btn btn-primary" data-report-submit style={{ marginLeft:'auto' }} onClick={submit}>📤 Gửi báo cáo + log</button>
          </div>
        </>)}
      </div>
    </div>
  );
}

function GameBoard({ state, playerId, send, onLeave, cardScale, setCardScale, justStarted, onIntroDone, reportCode, onClearCode }) {
  const [selCardId, setSelCardId]         = useState(null);
  const [multiSelIds, setMultiSelIds]     = useState([]);   // for multi-select effects
  const [chosenPlayerIds, setChosenPlayerIds] = useState([]); // for choose_players_draw_each
  const [moveUpgState, setMoveUpgState]   = useState(null); // {sourcePlayerId, sourceCardId} for move_upgrade_or_downgrade
  const [moveUpgNote, setMoveUpgNote] = useState('');   // feedback when a non-Upgrade/Downgrade is clicked
  const [swapState, setSwapState]         = useState(null); // {ownCardId} for move_own_unicorn_steal_unicorn (Unicorn Swap)
  const [dominatrixState, setDominatrixState] = useState(null); // {sourcePlayerId, sourceCardId} for move_unicorn_any_stable_not_own (Dominatrix Whip)
  const [choiceStep, setChoiceStep]       = useState(null); // null | 'a' | 'b' | 'b_pick_card' | {choice:'b',cardId} — follow-up target selection for choice_* cards whose A/B option needs a stable/hand/player target (Cutthroat Captain, Pillaging Pirate, Hornswoggler, Bungee Jumping, First Mer-mate)
  const [downgradeMoveState, setDowngradeMoveState] = useState(null); // {cardId, targetPlayerId?} for move_downgrade_to_opponent (White Elephantcorn/Playful Puppet), move_downgrade_steal_upgrade (Orcicorn Raider), move_own_card_pull_from_that_player (Gift Receipt)
  const [targetMode, setTargetMode]       = useState(null);
  const [tgtPid, setTgtPid]               = useState(null);
  const [tgtCid, setTgtCid]               = useState(null);
  const [hoverCard, setHoverCard]   = useState(null);
  const [zoomedCard, setZoomedCard] = useState(null); // click-to-enlarge modal
  const [showDiscardPile, setShowDiscardPile] = useState(false); // full discard pile browser modal
  const [chat, setChat]             = useState('');
  const [chatLog, setChatLog]       = useState([]);
  const [chatOpen, setChatOpen]     = useState(() =>
    typeof window !== 'undefined' ? !(isPhoneDevice() || window.innerHeight <= 520) : true
  );
  const [isPhone]                   = useState(() => isPhoneDevice());
  const [showLeave, setShowLeave]   = useState(false);
  const [showDebug, setShowDebug]   = useState(false);
  const [showDeckPicker, setShowDeckPicker] = useState(false);
  const [showAnimSettings, setShowAnimSettings] = useState(false);
  const [bgmOn, setBgmOn] = useState(() => AudioSettingsStore.load().bgmEnabled);
  useEffect(() => AudioSettingsStore.subscribe(() => setBgmOn(AudioSettingsStore.load().bgmEnabled)), []);
  const toggleBgmQuick = () => {
    const next = !bgmOn;
    AudioSettingsStore.set('bgmEnabled', next);
    SoundEngine.unlock();
    SoundEngine.syncVolumes();
  };
  const [liveTargetArrow, setLiveTargetArrow]   = useState(null);
  // ── Drag & drop targeting (pointer events: works with mouse AND touch) ──
  const [drag, setDrag] = useState(null);   // { card, from:'hand'|'effect', needs, glowMode, x, y, over:{pid,cid}|null, validPids:Set, inBoard }
  const dragSuppressClickRef = useRef(0);   // swallows the click that fires right after a drag release
  const [dangerKey, setDangerKey] = useState(0);     // bumps to (re)play the red edge-of-screen alert flash
  const [shakeKey, setShakeKey] = useState(0);       // bumps to (re)play the whole-screen damage shake
  const [boardZoomPid, setBoardZoomPid] = useState(null);   // mobile: full-screen zoom of a player's board
  const [boardZoomScale, setBoardZoomScaleState] = useState(() => { try { const n = parseFloat(localStorage.getItem('uu_board_zoom')); return Number.isFinite(n) ? Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, n)) : 1; } catch { return 1; } });
  const setBoardZoomScale = s => { const c = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, +(+s).toFixed(2))); setBoardZoomScaleState(c); try { localStorage.setItem('uu_board_zoom', String(c)); } catch {} };
  // Own stable panel: auto-collapses outside your turn, re-opens when something hits it; user can pin either way
  const [stableCollapsedUser, setStableCollapsedUser] = useState(null); // null = follow auto rules
  const [stableForcedOpen, setStableForcedOpen] = useState(false);      // temporary open while an effect animates on me
  const [stablePinned, setStablePinned] = useState(false);              // 📌 blocks every auto/manual collapse
  const stableForceTimerRef = useRef(null);
  // Mobile portrait: hide the deck/discard strip in the header while scrolling down
  const [deckStripHidden, setDeckStripHidden] = useState(false);
  const mainScrollYRef = useRef(0);
  // Game log now lives in a toggleable overlay (📜 button in the toolbar) instead of under the stable
  const [showLog, setShowLog] = useState(false);
  const [showBug, setShowBug] = useState(false);
  const { settings: animSettings } = useAnimSettings();
  const boardRef       = useRef(null);
  const animOverlayRef = useRef(null);
  const prevStateRef   = useRef(null);
  const cardRectsRef   = useRef({});
  const lastSpotlightIdRef = useRef(null);
  const pickKeyRef = useRef(null);        // which pile-pick prompt the pile animation is serving
  const pickLandedRef = useRef(null);     // where that pile is sitting (banner center + origin pile)
  const lastFieldSpinKeyRef = useRef(null);
  const lastEffectSeqRef = useRef(0);
  const lastLayoutSeqRef = useRef(0);
  const prevLayoutStateRef = useRef(null);
  const holdTokenRef = useRef(1);
  const batchTokensBySeqRef = useRef(new Map());
  const magicBatchTokensRef = useRef(new Map());
  const animTimersRef = useRef([]);
  const [neighArrowInFlight, setNeighArrowInFlight] = useState(false);
  const [neighPendingHold, setNeighPendingHold] = useState(false);
  const neighHoldTimerRef = useRef(null);
  const neighStageTimersRef = useRef([]);
  const [visualHold, setVisualHold] = useState({
    heldInStable: {},
    hiddenInStable: {},
    castCardByPid: {},
    discardOverride: null,
  });
  const visualHoldRef = useRef(visualHold);
  visualHoldRef.current = visualHold;
  useEffect(() => () => {
    animTimersRef.current.forEach((t) => clearTimeout(t));
    animTimersRef.current = [];
  }, []);
  // Local mode: which player's perspective we're viewing
  const [localViewPid, setLocalViewPid] = useState(playerId);
  const chatRef = useRef(null);
  const artMap = useArtMap();

  // In local mode, we view from localViewPid's perspective; otherwise always our own
  const localMode = state.settings?.localMode;
  const debugMode = state.settings?.debugMode;
  const effectivePid  = localMode ? localViewPid : playerId;
  const me            = state.players[effectivePid];
  const isMyTurn      = state.currentPlayer === effectivePid;
  const currentPlayer = state.players[state.currentPlayer];
  const { phase, pendingEffect, winCondition, neighWindow, neighBlocked, superNeighWindow } = state;
  const isMyEffect    = pendingEffect?.playerId === effectivePid; // true even on opponent's turn (e.g. AFU force-discard)
  // The card behind the pending effect, resolved to a full card face. Server stamps
  // sourceCard/sourceName/sourceType onto every queued effect (_queueEffect).
  let pendingSrcCard = null;
  if (pendingEffect) {
    pendingSrcCard = pendingEffect.sourceCard || null;
    if (!pendingSrcCard && pendingEffect.sourceCardId) {
      for (const p of Object.values(state.players || {})) {
        const f = (p.stable || []).find(c => c.id === pendingEffect.sourceCardId);
        if (f) { pendingSrcCard = f; break; }
      }
    }
    const srcNm = pendingEffect.sourceName || pendingEffect.source;
    if (!pendingSrcCard && srcNm) pendingSrcCard = { id: pendingEffect.sourceCardId || `src-${srcNm}`, name: srcNm, type: pendingEffect.sourceType || 'magic', emoji: '✨' };
    // _compactCard carries no description — enrich from any copy of the card we can see
    if (pendingSrcCard && !pendingSrcCard.description) {
      const srcPool = [];
      Object.values(state.players || {}).forEach(p => { srcPool.push(...(p.stable || []), ...(p.hand || [])); });
      srcPool.push(...(state.discardPile || []));
      const full = srcPool.find(c => c.name === pendingSrcCard.name || c.id === pendingSrcCard.id);
      if (full) pendingSrcCard = { ...full, ...pendingSrcCard, description: full.description };
    }
  }
  // Own-stable collapse: whenever the turn changes, go back to following the auto rules.
  // (stableForcedOpen is deliberately NOT cleared here — its own timer restores the
  // pre-animation state even if the turn advances while the effect is still playing.)
  useEffect(() => {
    setStableCollapsedUser(null);
  }, [isMyTurn]);
  // Focus assist: when a NEW player's turn begins, glide the board over to that player's
  // area so you can watch what they do (own stable+hand when it's you).
  const prevTurnPidRef = useRef(state?.currentPlayer);
  useEffect(() => {
    const pid = state?.currentPlayer;
    if (!pid || state?.winner || pid === prevTurnPidRef.current) return;
    prevTurnPidRef.current = pid;
    const t = setTimeout(() => {
      const el = pid === effectivePid
        ? document.querySelector('[data-stable-pin]')
        : document.querySelector(`[data-stable-pid="${pid}"]`);
      el?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
    }, 650);
    return () => clearTimeout(t);
  }, [state?.currentPlayer]);
  // When a prompt needs MY confirmation, jump back to the top so the banner is on screen —
  // and glide back to where you were looking once the prompt (and its animation) is done.
  const promptSig = pendingEffect && isMyEffect
    ? `${pendingEffect.type}|${pendingEffect.step || ''}|${pendingEffect.sourceCardId || ''}|${pendingEffect.options?.length ?? ''}|${pendingEffect.count ?? ''}|${pendingEffect.revealedHand?.length ?? ''}`
    : null;
  const prevPromptSigRef = useRef(null);
  const promptReturnRef = useRef(null);        // scroll spot to restore when the prompt clears
  const promptReturnTimerRef = useRef(null);
  useEffect(() => {
    const prev = prevPromptSigRef.current;
    const go = (top, win) => {
      const sc = document.querySelector('.game-board-main');
      try { sc?.scrollTo?.({ top, behavior: 'smooth' }); } catch { if (sc) sc.scrollTop = top; }
      try { window.scrollTo?.({ top: win, behavior: 'smooth' }); } catch {}
    };
    if (promptSig && promptSig !== prev) {
      clearTimeout(promptReturnTimerRef.current);
      if (!prev) {   // brand-new prompt: remember where the player was looking
        const sc = document.querySelector('.game-board-main');
        promptReturnRef.current = { top: sc ? sc.scrollTop : 0, win: window.scrollY || 0 };
      }
      go(0, 0);
    } else if (!promptSig && prev) {
      const back = promptReturnRef.current;
      promptReturnRef.current = null;
      if (back) promptReturnTimerRef.current = setTimeout(() => go(back.top, back.win), 800);
    }
    prevPromptSigRef.current = promptSig;
  }, [promptSig]);
  const [recentNeigh, setRecentNeigh] = useState(null);
  const lastNeighTsRef = useRef(null);
  useEffect(() => {
    if (state?.superNeighPlayerId) {
      setRecentNeigh({
        playerId: state.superNeighPlayerId,
        playerName: state.players?.[state.superNeighPlayerId]?.name || 'Someone',
        cardName: state.superNeighCard?.name || 'Neigh',
        targetCardName: state.pendingCard?.name || null,
      });
    }
  }, [state?.superNeighPlayerId, state?.superNeighCard?.name]);
  useEffect(() => {
    const ln = state?.lastNeigh;
    if (!ln || ln.ts === lastNeighTsRef.current) return;
    lastNeighTsRef.current = ln.ts;
    setRecentNeigh({
      playerId: ln.playerId,
      playerName: ln.playerName || state.players?.[ln.playerId]?.name || 'Someone',
      cardName: ln.cardName || 'Neigh',
      targetCardName: ln.targetCardName || null,
    });
  }, [state?.lastNeigh?.ts]);
  useEffect(() => {
    if (!recentNeigh) return;
    const t = setTimeout(() => setRecentNeigh(null), 8000);
    return () => clearTimeout(t);
  }, [recentNeigh]);
  const selCard       = me?.hand?.find(c => c.id === selCardId);
  // Tooltip for whatever card the mouse is over. A hand card that has since left the hand (just played) is ignored.
  const hoverShown = !!hoverCard && (!(me?.hand||[]).some(c => c.id === hoverCard.id) ? !hoverCard._fromHand : true);
  const hoverRight = () => { try { const r = sidebarRef.current && sidebarRef.current.getBoundingClientRect(); return r && r.left > 0 ? Math.round(window.innerWidth - r.left + 10) : 12; } catch { return 12; } };
  const hasNeigh      = !neighBlocked && me?.hand?.some(c => c.effect?.type === 'neigh' || c.effect?.type === 'neigh_remove_from_game');
  // "I can answer this Neigh window right now": same responder condition as the banner's 🙅
  // buttons, plus the engine rule that a Super Neigh sitting on top of the chain (game.js
  // rejects topCard.effect.super) can never be Neigh'd back — then nothing is valid.
  const neighDropOpen = hasNeigh && (
    (neighWindow && state.pendingCardPlayerId !== effectivePid) ||
    (superNeighWindow && state.superNeighPlayerId !== effectivePid && !state.superNeighCard?.effect?.super)
  );
  // ── Play restrictions — client mirror of game.js playBlockReason(). Keep the two in
  // sync: a new play-restricting passive belongs in BOTH. Powers the ⚠ badge on hand
  // cards and keeps the purple Neigh pulse off cards the engine would refuse.
  const passiveAt = (pid, type) => (((state.players || {})[pid]?.stable) || []).some(c =>
    (c.effect?.trigger === 'passive' && c.effect?.type === type) || c.effect?.passive?.type === type);
  const someoneElseHas = type => (state.playerOrder || []).some(p => p !== effectivePid && passiveAt(p, type));
  const handBlockReason = card => {
    if (!card) return null;
    const isNeighFx = card.effect?.type === 'neigh' || card.effect?.type === 'neigh_remove_from_game';
    if (card.type === 'instant' && !isNeighFx) return 'Instants are played in response to other cards, not as your action';
    if (card.effect?.passive?.type === 'requires_basic_in_stable' && !(me?.stable || []).some(c => c.type === 'basic_unicorn'))
      return 'Needs a Basic Unicorn in your Stable to be played';
    if (card.type === 'baby_unicorn' && someoneElseHas('block_babies_all_stables')) return "Eunuchorn blocks Baby Unicorns from every Stable";
    if (card.type === 'basic_unicorn') {
      if (someoneElseHas('block_basic_to_others')) return "An opponent's Queen Bee Unicorn blocks Basic Unicorns";
      if (passiveAt(effectivePid, 'block_basic_unicorns_own_stable')) return 'Your own Extreme Adventurer Unicorn blocks Basic Unicorns';
    }
    if (card.type === 'magical_unicorn' && passiveAt(effectivePid, 'block_magical_unicorns')) return 'Your own Humbug blocks Magical Unicorns';
    if (card.type === 'upgrade' && passiveAt(effectivePid, 'cannot_play_upgrades')) return 'Broken Stable prevents playing Upgrades';
    if (isNeighFx) {
      if (passiveAt(effectivePid, 'cannot_play_neigh')) return 'Neigh cards are unplayable for you right now';
      if (someoneElseHas('others_cannot_play_neigh')) return "An opponent's Elusive Oceloticorn blocks Neigh cards";
      if (passiveAt(effectivePid, 'cannot_play_instants')) return 'Brain Freeze prevents playing Instant cards';
    }
    if (card.type === 'magic' && passiveAt(effectivePid, 'cannot_play_magic')) return 'Anti-Magic Bubble prevents playing Magic cards';
    if (card.type === 'instant' && passiveAt(effectivePid, 'cannot_play_instants')) return 'Brain Freeze prevents playing Instant cards';
    return null;
  };
  // The acting player never presses anything to let their own card play: the server closes
  // the Neigh window by itself once every opponent holding a Neigh has played one or
  // answered "Let it play" — and immediately if nobody holds a Neigh. The countdown below only
  // exists for the stalled-opponent fallback: if someone who CAN Neigh never answers, the
  // acting player gets a "stop waiting" button once neighWaitRemainingMs (ticked down
  // locally between broadcasts) runs out.
  const [neighWaitLeft, setNeighWaitLeft] = useState(0);
  // Hand panel size: 'min' (slim sidebar, small cards) · 'normal' · 'max' (wide sidebar, room for the whole hand).
  const [handView, setHandViewState] = useState(() => { try { const v = localStorage.getItem('uu_hand_view'); return ['min','normal','max'].includes(v) ? v : 'normal'; } catch { return 'normal'; } });
  // Presets set BOTH the panel width and the card size; dragging the panel's left edge (or using the
  // card-size toggle) overrides them. null = "follow the preset".
  const [handWidth, setHandWidthState] = useState(() => { try { const n = parseInt(localStorage.getItem('uu_hand_width'), 10); return Number.isFinite(n) ? clampHandW(n) : null; } catch { return null; } });
  const [handCards, setHandCardsState] = useState(() => { try { const v = localStorage.getItem('uu_hand_cards'); return v === 'small' || v === 'regular' ? v : null; } catch { return null; } });
  const [resizingHand, setResizingHand] = useState(false);
  const handDragRef = useRef(null);
  const sidebarRef  = useRef(null);
  // Portal target for the prompt banners: iPhone-style top push notification drawer.
  const [notifyAnchor, setNotifyAnchor] = useState(null);
  const [notifyCollapsed, setNotifyCollapsed] = useState(false);
  const [notifyExpanded, setNotifyExpanded] = useState(false);
  const notifyKey = `${targetMode || ''}:${!!neighWindow}:${!!superNeighWindow}:${pendingEffect?.type || ''}:${pendingEffect?.playerId || ''}`;
  useEffect(() => {
    setNotifyCollapsed(false);
  }, [notifyKey]);

  // Collapsible & pinnable right sidebar (Hand + Last Played + Chat)
  const [sidebarPinned, setSidebarPinned] = useState(() => {
    try {
      const v = localStorage.getItem('uu_sidebar_pinned');
      return v === '1';
    } catch { return false; }
  });
  const toggleSidebarPin = () => {
    setSidebarPinned(prev => {
      const next = !prev;
      try { localStorage.setItem('uu_sidebar_pinned', next ? '1' : '0'); } catch {}
      if (next) setSidebarOpen(true);
      return next;
    });
  };
  const [sidebarOpen, setSidebarOpen] = useState(() => true);
  const needsHandForEffect = !!(isMyEffect && pendingEffect && [
    'discard', 'end_discard', 'discard_extra_turn_pending', 'target_discard',
    'discard_then_draw_beginning', 'discard_choice', 'discard_then_steal',
    'discard_remove_from_game', 'discard_then_nursery', 'discard_look_top_three_keep_one',
    'discard_then_search_upgrade_into_stable', 'discard_two_return_all_opponents_one',
    'discard_two_steal_any', 'discard_search_magic_play', 'discard_unicorn_revive_unicorn_end_turn',
    'play_upgrade_from_hand', 'play_basic_from_hand', 'move_hand_to_bottom_deck',
  ].includes(pendingEffect.type));
  const needsHandSidebar = !!(isMyTurn || needsHandForEffect);
  useEffect(() => {
    if (sidebarPinned) {
      setSidebarOpen(true);
    } else {
      setSidebarOpen(needsHandSidebar);
    }
  }, [needsHandSidebar, sidebarPinned]);
  const setHandView = v => {
    setHandViewState(v); setHandWidthState(null); setHandCardsState(null);
    try { localStorage.setItem('uu_hand_view', v); localStorage.removeItem('uu_hand_width'); localStorage.removeItem('uu_hand_cards'); } catch {}
  };
  const setHandWidth = w => { const c = clampHandW(w); setHandWidthState(c); try { localStorage.setItem('uu_hand_width', String(c)); } catch {} };
  const setHandCards = v => { setHandCardsState(v); try { localStorage.setItem('uu_hand_cards', v); } catch {} };
  const handSmall = handCards ? handCards === 'small' : handView === 'min';
  const handPx    = clampHandW(handWidth ?? HAND_PRESET_W[handView]);
  const handIsPreset = handWidth == null && handCards == null;
  // Drag the panel's left edge: width = width at drag start + how far the pointer moved LEFT.
  // Touch: must press-hold the grip for 2s first (so ordinary swipes over the divider
  // still scroll the page); mouse keeps the instant drag.
  const handArmTimerRef = useRef(null);
  const handPendingRef = useRef(null);
  const [handArming, setHandArming] = useState(false);
  const clearHandArm = () => {
    clearTimeout(handArmTimerRef.current);
    handArmTimerRef.current = null;
    handPendingRef.current = null;
    setHandArming(false);
  };
  const onHandResizeDown = e => {
    if (e.button != null && e.button !== 0) return;
    const touch = e.pointerType && e.pointerType !== 'mouse';
    try { e.currentTarget.setPointerCapture && e.currentTarget.setPointerCapture(e.pointerId); } catch {}
    if (touch) {
      handPendingRef.current = { x: e.clientX, y: e.clientY };
      setHandArming(true);
      handArmTimerRef.current = setTimeout(() => {
        handArmTimerRef.current = null;
        if (!handPendingRef.current) return;
        handDragRef.current = { x: handPendingRef.current.x, w: handPx };
        setHandArming(false);
        setResizingHand(true);
        try { navigator.vibrate?.(30); } catch {}
      }, 2000);
      e.preventDefault();
      return;
    }
    handDragRef.current = { x: e.clientX, w: handPx };
    setResizingHand(true);
    e.preventDefault();
  };
  const onHandResizeMove = e => {
    const d = handDragRef.current;
    if (d) { setHandWidth(d.w + (d.x - e.clientX)); return; }
    const p = handPendingRef.current;
    if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 12) clearHandArm();
  };
  const onHandResizeUp   = () => { clearHandArm(); handDragRef.current = null; setResizingHand(false); };
  const onHandResizeKey  = e => {
    const step = e.shiftKey ? 72 : 24;
    if (e.key === 'ArrowLeft')  { e.preventDefault(); setHandWidth(handPx + step); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); setHandWidth(handPx - step); }
    else if (e.key === 'Home') { e.preventDefault(); setHandWidth(HAND_W_MIN); }
    else if (e.key === 'End')  { e.preventDefault(); setHandWidth(HAND_W_MAX); }
  };
  // Own-stable HEIGHT resize: drag the grip along the pinned panel's top edge (up = taller).
  // Touch mirrors the hand grip — press-hold 2s first so normal swipes still scroll; double-click resets to auto.
  const [stableH, setStableHState] = useState(() => { try { const n = parseInt(localStorage.getItem('uu_stable_h'), 10); return Number.isFinite(n) ? clampStableH(n) : null; } catch { return null; } });
  const setStableH = h => { const c = clampStableH(h); setStableHState(c); try { localStorage.setItem('uu_stable_h', String(c)); } catch {} };
  const resetStableH = () => { setStableHState(null); try { localStorage.removeItem('uu_stable_h'); } catch {} };
  const [resizingStable, setResizingStable] = useState(false);
  const [stableArming, setStableArming] = useState(false);
  const stableWrapRef  = useRef(null);
  const stableDragRef  = useRef(null);
  const stableArmTimerRef = useRef(null);
  const stablePendingRef = useRef(null);
  const clearStableArm = () => { clearTimeout(stableArmTimerRef.current); stableArmTimerRef.current = null; stablePendingRef.current = null; setStableArming(false); };
  // jsdom (and pre-layout frames) report clientHeight 0 — fall back to a one-row baseline.
  const stableCurH = () => stableH ?? Math.max(STABLE_H_MIN, stableWrapRef.current?.clientHeight || 220);
  const onStableResizeDown = e => {
    if (e.button != null && e.button !== 0) return;
    const touch = e.pointerType && e.pointerType !== 'mouse';
    try { e.currentTarget.setPointerCapture && e.currentTarget.setPointerCapture(e.pointerId); } catch {}
    if (touch) {
      stablePendingRef.current = { x: e.clientX, y: e.clientY };
      setStableArming(true);
      stableArmTimerRef.current = setTimeout(() => {
        stableArmTimerRef.current = null;
        if (!stablePendingRef.current) return;
        stableDragRef.current = { y: stablePendingRef.current.y, h: stableCurH() };
        setStableArming(false);
        setResizingStable(true);
        try { navigator.vibrate?.(30); } catch {}
      }, 2000);
      e.preventDefault();
      return;
    }
    stableDragRef.current = { y: e.clientY, h: stableCurH() };
    setResizingStable(true);
    e.preventDefault();
  };
  const onStableResizeMove = e => {
    const d = stableDragRef.current;
    if (d) { setStableH(d.h + (d.y - e.clientY)); return; }
    const p = stablePendingRef.current;
    if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 12) clearStableArm();
  };
  const onStableResizeUp = () => { clearStableArm(); stableDragRef.current = null; setResizingStable(false); };
  const onStableResizeKey = e => {
    const step = e.shiftKey ? 60 : 20;
    if (e.key === 'ArrowUp')   { e.preventDefault(); setStableH(stableCurH() + step); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setStableH(stableCurH() - step); }
    else if (e.key === 'Home') { e.preventDefault(); setStableH(STABLE_H_MIN); }
    else if (e.key === 'End')  { e.preventDefault(); setStableH(STABLE_H_MAX); }
    else if (e.key === 'Backspace' || e.key === 'Delete') { e.preventDefault(); resetStableH(); }
  };
  // A hover tooltip must never be left behind by a card that has since been played/destroyed.
  useEffect(() => { setHoverCard(null); }, [state.phase, state.currentPlayer, state.pendingEffect?.type]);
  useEffect(() => {
    const ms = state.neighWaitRemainingMs || 0;
    setNeighWaitLeft(ms);
    if (ms <= 0) return;
    const start = Date.now();
    const iv = setInterval(() => {
      const left = Math.max(0, ms - (Date.now() - start));
      setNeighWaitLeft(left);
      if (left <= 0) clearInterval(iv);
    }, 250);
    return () => clearInterval(iv);
  }, [state.neighWaitRemainingMs, neighWindow, superNeighWindow]);
  const myNeigh       = me?.hand?.find(c => c.effect?.type === 'neigh' || c.effect?.type === 'neigh_remove_from_game');
  // Neigh, Super Neigh (cannot itself be Neighed), and Hex Neigh (removes from game
  // instead of discarding) are meaningfully different — dedupe by name so the player
  // can pick exactly which one to play instead of the game silently choosing for them.
  const myNeighOptions = (() => {
    const seen = new Set(); const opts = [];
    for (const c of (me?.hand || [])) {
      if (c.effect?.type !== 'neigh' && c.effect?.type !== 'neigh_remove_from_game') continue;
      if (seen.has(c.name)) continue;
      seen.add(c.name); opts.push(c);
    }
    return opts;
  })();

  // Sync localViewPid to current player in local mode
  useEffect(() => {
    if (localMode && state.currentPlayer) setLocalViewPid(state.currentPlayer);
  }, [localMode, state.currentPlayer]);

  // Effects that require clicking a stable card
  const STABLE_EFFECTS = new Set(['choose_destroy','choose_steal','choose_return',
    'sacrifice_unicorn_destroy_unicorn','sacrifice_n_destroy_n','discard_remove_from_game',
    'steal_downgrade','steal_baby','discard_two_destroy_unicorn','discard_n_steal_unicorn',
    'discard_two_steal_unicorn','discard_two_steal_any','discard_then_steal','fuck_marry_kill',
    'steal_basic_temp','steal_baby_temp','move_unicorn_to_deck_draw','sacrifice_unicorn_draw_three',
    'sacrifice_unicorn_or_self_return','sacrifice_self_steal_unicorn','sacrifice_then_destroy_one',
    'discard_then_sacrifice_downgrade','destroy_upgrade_or_sacrifice_downgrade','beginning_destroy_end_turn',
    'may_destroy_optional','all_may_destroy_unicorn','discard_two_return_all_opponents_one',
    'return_one_each_stable','discard_three_remove_from_game','lady_justice',
    'return_card_draw_one','steal_unicorn_temp',
    // Batch-5 alt base deck
    'mafia_sac_or_destroy','move_upgrade_steal_upgrade']);
  const needsStableClick  = pendingEffect && STABLE_EFFECTS.has(pendingEffect.type) && 
    (pendingEffect.discardDone || pendingEffect.sacrificeDone || pendingEffect.step1Done ||
     ['choose_destroy','choose_steal','choose_return','steal_downgrade','steal_baby',
      'steal_basic_temp','steal_baby_temp','steal_unicorn_temp','return_card_draw_one','move_unicorn_to_deck_draw',
      'destroy_upgrade_or_sacrifice_downgrade','beginning_destroy_end_turn',
      'may_destroy_optional','all_may_destroy_unicorn','return_one_each_stable','lady_justice'].includes(pendingEffect.type) ||
     (pendingEffect.type==='sacrifice_self_steal_unicorn'&&pendingEffect.sacrificeDone) ||
     (pendingEffect.type==='mafia_sac_or_destroy'&&choiceStep) ||
     (pendingEffect.type==='move_upgrade_steal_upgrade'&&swapState));
  const needsSacrifice    = ['sacrifice_unicorn','sacrifice_any','sacrifice_unicorn_tiny_stable',
    'sacrifice_unicorn_then_draw','sacrifice_basic_draw_three','sacrifice_n_cards','sd_unicorns','archangel_blessing',
    'nine_tailed','sacrifice_two_cards','sacrifice_baby_search_unicorn','sacrifice_basic_pull_all','return_own_unicorn_hand',
    'sacrifice_magical_search_basic','sacrifice_unicorn_search_unicorn','shuffle_unicorn_draw'].includes(pendingEffect?.type) ||
    (pendingEffect?.type === 'sacrifice_unicorn_destroy_unicorn' && !pendingEffect.sacrificeDone) ||
    (pendingEffect?.type === 'sacrifice_then_revive' && pendingEffect.step==='sacrifice') ||
    (pendingEffect?.type === 'sacrifice_then_destroy_two' && pendingEffect.step==='sacrifice') ||
    (pendingEffect?.type === 'sacrifice_then_destroy_one' && !pendingEffect.sacrificeDone) ||
    (pendingEffect?.type === 'sacrifice_n_destroy_n' && !pendingEffect.sacrificeDone) ||
    (pendingEffect?.type === 'sacrifice_revive_upgrade_from_discard' && !pendingEffect.sacrificeDone);
  const needsDestroyStep  = (pendingEffect?.type === 'sacrifice_unicorn_destroy_unicorn' && pendingEffect.sacrificeDone) ||
    (pendingEffect?.type === 'sacrifice_n_destroy_n' && pendingEffect.sacrificeDone);

  useEffect(() => { if (chatRef.current) chatRef.current.scrollTop = chatRef.current.scrollHeight; }, [chatLog]);

  // Reset multi-select state when pending effect changes
  useEffect(() => {
    setMultiSelIds([]);
    setChosenPlayerIds([]);
    setMoveUpgState(null);
    setMoveUpgNote('');
    setChoiceStep(null);
    setDowngradeMoveState(null);
    setSwapState(null);
  }, [pendingEffect?.type]);

  // Effects where the player can select MULTIPLE hand cards before confirming
  const MULTI_SEL_EFFECTS = new Set([
    'sacrifice_n_destroy_n','sacrifice_four_search_four',
    'discard_n_others_discard_n','discard_n_draw_n_extra_turn','discard_up_to_two_force_sacrifice',
    'discard_two_steal_any','discard_two_destroy_unicorn','discard_n_steal_unicorn',
    'discard_two_steal_unicorn','discard_two_unicorns_revive','discard_two_return_all_opponents_one',
    'discard_extra_turn_pending','discard_three_remove_from_game','discard_for_extra_turn',
    'discard_two_bring_two_babies',
    // Alt base decks: multi-pick from your stable / hand
    'nine_tailed','sacrifice_two_cards','greener_pastures','sacrifice_n_cards','sd_unicorns',
    'discard_fixed_draw_extra',
  ]);
  // Also treat plain 'discard' as multi-select when amount > 1
  const effectNeedsMulti = pendingEffect && (
    MULTI_SEL_EFFECTS.has(pendingEffect.type) ||
    (['discard','end_discard','target_discard','discard_choice'].includes(pendingEffect.type) && (pendingEffect.amount||1) > 1) ||
    (pendingEffect.type === 'discard_then_nursery' && (pendingEffect.amount||1) > 1 && !pendingEffect.discardDone)
  );
  const isMultiSelEffect = effectNeedsMulti && !pendingEffect.sacrificeDone && !pendingEffect.discardDone;

  const toggleMultiSel = (id) => {
    setMultiSelIds(prev => prev.includes(id) ? prev.filter(x=>x!==id) : [...prev,id]);
  };

  const selectCard = (id) => {
    if (Date.now() - dragSuppressClickRef.current < 300) return;   // the click synthesized at the end of a drag
    if (isMultiSelEffect) { toggleMultiSel(id); return; }
    if (selCardId === id) { setSelCardId(null); setTargetMode(null); return; }
    setSelCardId(id); setTargetMode(null); setTgtPid(null); setTgtCid(null);
  };

  const getCardTargetNeeds = (card) => {
    if (!card) return null;
    // Downgrades always need a player target
    if (card.type === 'downgrade') return 'player';
    const t = card.effect?.type;
    // Unicorn cards whose effect fires on 'enter' or 'beginning' resolve their target
    // interactively via a pendingEffect once they're already in the stable (e.g.
    // Americorn's pull_random_hand → choose_opponent_pull_random, Rhinocorn's destroy →
    // beginning_destroy_end_turn) — they never need an upfront stable target just to
    // play the card. Matches server's playCard() isEnterTrigger exemption for
    // mustHaveStable exactly. (mustHavePlayer has no such exemption — e.g. Fisherman
    // Unicorn's look_hand_take_one still needs the player picked before playing — so
    // that branch below is intentionally left unaffected.)
    const isEnterOrBeginningUnicorn = ['baby_unicorn','basic_unicorn','magical_unicorn'].includes(card.type) &&
      (card.effect?.trigger === 'enter' || card.effect?.trigger === 'beginning');
    // Must have a specific card in a specific stable
    if (!isEnterOrBeginningUnicorn && ['steal','destroy','return_to_hand','return_to_deck',
         'sacrifice_self_destroy_unicorn',
         'destroy_then_target_may_destroy','remove_from_game','pull_random_hand'].includes(t)) return 'stable';
    // Must have a player (but not necessarily a specific card)
    if (['skip_turn','trade_hands','force_discard',
         'force_discard_give_card_destroy_unicorn',
         'look_hand_take_one','look_and_take','sd_unicorns',
         'time_rift','pull_random_from_hand','destroy_all_upgrades_one_player','black_market',
         'search_nightmare_downgrade_into_stable',   // The Cornjuring: pick whose Stable first, then the card
         'destroy_all_basics_one_player'].includes(t)) return 'player';
    return null;
  };

  // In 2-player mode: the only valid opponent
  const opponents = state.playerOrder.filter(p => p !== effectivePid);
  const soloOpponent = opponents.length === 1 ? opponents[0] : null;

  const handlePlayCard = () => {
    if (!selCardId) return;
    const needs = getCardTargetNeeds(selCard);
    // 2-player shortcut: auto-select the only opponent for player-target cards
    if (needs === 'player' && !tgtPid) {
      if (soloOpponent) {
        send({ type:'play_card', cardId:selCardId, targetPlayerId:soloOpponent, targetCardId:tgtCid });
        setSelCardId(null); setTargetMode(null); setTgtPid(null); setTgtCid(null);
        return;
      }
      setTargetMode('player'); return;
    }
    if (needs === 'stable' && (!tgtPid || !tgtCid)) { setTargetMode('stable'); return; }
    send({ type:'play_card', cardId:selCardId, targetPlayerId:tgtPid, targetCardId:tgtCid });
    setSelCardId(null); setTargetMode(null); setTgtPid(null); setTgtCid(null);
  };

  const handleStableClick = (pid, cid) => {
    if (Date.now() - dragSuppressClickRef.current < 300) return;   // the click synthesized at the end of a drag
    if (targetMode === 'stable') { setTgtPid(pid); setTgtCid(cid); return; }

    // ── move_downgrade_to_opponent / move_downgrade_steal_upgrade / move_own_card_pull_from_that_player:
    //    step 1 — click your own stable card to move (Downgrade-only for the first two, any card for Gift Receipt) ──
    if (['move_downgrade_to_opponent','move_downgrade_steal_upgrade','move_own_card_pull_from_that_player','move_own_unicorn_to_opponent'].includes(pendingEffect?.type)
        && pendingEffect.playerId === effectivePid) {
      if (!downgradeMoveState && pid === effectivePid) {
        setDowngradeMoveState({ cardId: cid });
        return;
      }
      // step 2 (Orcicorn Raider only) — after a target player is chosen, optionally click
      // a card in THEIR stable to also steal it as part of the same move.
      if (pendingEffect.type === 'move_downgrade_steal_upgrade' && downgradeMoveState?.targetPlayerId && pid === downgradeMoveState.targetPlayerId) {
        send({ type:'resolve_effect', selectedCardIds:[downgradeMoveState.cardId], extra:{ targetPlayerId:downgradeMoveState.targetPlayerId, targetCardId:cid } });
        setDowngradeMoveState(null);
        return;
      }
    }

    // ── move_upgrade_or_downgrade_between_stables: two-step pick ──────────────
    if (pendingEffect?.type === 'move_upgrade_or_downgrade_between_stables' && pendingEffect.playerId === effectivePid) {
      // Step 2 (choosing the destination) is done with the player buttons in the prompt panel,
      // so a destination can be an EMPTY stable too — clicking cards does nothing once a card is picked.
      if (moveUpgState) return;
      // Step 1: only an Upgrade or Downgrade can be moved — say so rather than silently burning the card.
      const clicked = state.players[pid]?.stable.find(c => c.id === cid);
      if (clicked?.type !== 'upgrade' && clicked?.type !== 'downgrade') {
        setMoveUpgNote(`${clicked?.name || 'That card'} isn't an Upgrade or Downgrade — pick a green Upgrade or a red Downgrade.`);
        return;
      }
      setMoveUpgNote('');
      setMoveUpgState({ sourcePlayerId: pid, sourceCardId: cid, sourceName: clicked.name });
      return;
    }

    // ── move_unicorn_any_stable_not_own (Dominatrix Whip): step 1 of 2 ─────────
    if (pendingEffect?.type === 'move_unicorn_any_stable_not_own' && pendingEffect.playerId === effectivePid && !dominatrixState) {
      setDominatrixState({ sourcePlayerId: pid, sourceCardId: cid });
      return;
    }

    // ── move_own_unicorn_steal_unicorn (Unicorn Swap): two-step pick ──────────
    if (pendingEffect?.type === 'move_own_unicorn_steal_unicorn' && pendingEffect.playerId === effectivePid) {
      if (!swapState) {
        // Step 1: must click a Unicorn in YOUR OWN stable
        if (pid !== effectivePid) return;
        setSwapState({ ownCardId: cid });
        return;
      } else {
        // Step 2: must click a Unicorn in ANOTHER player's stable
        if (pid === effectivePid) return;
        send({ type:'resolve_effect', selectedCardIds:[swapState.ownCardId], extra:{ targetPlayerId:pid, targetCardId:cid } });
        setSwapState(null);
        return;
      }
    }

    // ── move_upgrade_steal_upgrade (Academicorn): two-step pick (reuses swapState) ──
    if (pendingEffect?.type === 'move_upgrade_steal_upgrade' && pendingEffect.playerId === effectivePid) {
      if (!swapState) {
        if (pid !== effectivePid) return;
        setSwapState({ ownCardId: cid });
        return;
      } else {
        if (pid === effectivePid) return;
        send({ type:'resolve_effect', selectedCardIds:[swapState.ownCardId], extra:{ targetPlayerId:pid, targetCardId:cid } });
        setSwapState(null);
        return;
      }
    }

    // ── mafia_sac_or_destroy (Unicorn Mafia): choice button first, then stable click ──
    if (pendingEffect?.type === 'mafia_sac_or_destroy' && pendingEffect.playerId === effectivePid && (choiceStep==='destroy'||choiceStep==='sacrifice')) {
      send({ type:'resolve_effect', selectedCardIds:[], extra:{ choice:choiceStep, targetPlayerId:pid, targetCardId:cid } });
      setChoiceStep(null); return;
    }

    // ── move_self_steal_and_draw: pick a unicorn to steal from chosen player ──
    if (pendingEffect?.type === 'move_self_steal_and_draw' && pendingEffect.playerId === effectivePid) {
      if (tgtPid && pid === tgtPid) {
        // Already picked the target player; now pick the unicorn card to steal
        send({ type:'resolve_effect', selectedCardIds:[], extra:{ targetPlayerId:tgtPid, targetCardId:cid } });
        setTgtPid(null); setTgtCid(null);
        return;
      }
    }

    // ── move_self_steal_unicorn (Polyamorous Unicorn): pick a unicorn to also steal ──
    if (pendingEffect?.type === 'move_self_steal_unicorn' && pendingEffect.playerId === effectivePid) {
      if (tgtPid && pid === tgtPid) {
        send({ type:'resolve_effect', selectedCardIds:[], extra:{ targetPlayerId:tgtPid, targetCardId:cid } });
        setTgtPid(null); setTgtCid(null);
        return;
      }
    }

    // ── Choice-card follow-up target selection (cards whose A/B option needs a
    //    stable-card target that the generic Choice A/B buttons can't supply) ──
    if (pendingEffect?.type === 'choice_steal_baby_or_revive_basic' && pendingEffect.playerId === effectivePid && choiceStep === 'a') {
      send({ type:'resolve_effect', selectedCardIds:[], extra:{ choice:'a', targetPlayerId:pid, targetCardId:cid } });
      setChoiceStep(null); return;
    }
    if (pendingEffect?.type === 'choice_steal_upgrade_or_move_downgrade' && pendingEffect.playerId === effectivePid) {
      if (choiceStep === 'a') {
        send({ type:'resolve_effect', selectedCardIds:[], extra:{ choice:'a', targetPlayerId:pid, targetCardId:cid } });
        setChoiceStep(null); return;
      }
      if (choiceStep === 'b_pick_card' && pid === effectivePid) {
        setChoiceStep({ choice:'b', cardId:cid }); return;
      }
    }
    if (pendingEffect?.type === 'choice_sacrifice_downgrade_or_return_hand' && pendingEffect.playerId === effectivePid && pid === effectivePid && (choiceStep === 'a' || choiceStep === 'b')) {
      send({ type:'resolve_effect', selectedCardIds:[], extra:{ choice:choiceStep, targetCardId:cid } });
      setChoiceStep(null); return;
    }

    if (needsStableClick || needsDestroyStep) {
      send({ type:'resolve_effect', selectedCardIds:[], extra:{ targetPlayerId:pid, targetCardId:cid } });
      setTgtPid(null); setTgtCid(null); return;
    }
    if (needsSacrifice && pid === effectivePid) {
      // sacrifice_n_destroy_n (Warlock Unicorn, etc.) allows sacrificing ANY number
      // of unicorns — route it through the same multi-select toggle + Confirm flow
      // used elsewhere, instead of resolving instantly on the first card clicked.
      if (isMultiSelEffect) { toggleMultiSel(cid); return; }
      send({ type:'resolve_effect', selectedCardIds:[cid] }); return;
    }
  };

  // ─── Per-CARD drop validity for the current drag ──────────────────────────────────
  // So the purple pulse matches the cards you may actually pick (a unicorn sacrifice
  // doesn't light up Upgrades; a Downgrade payment doesn't light up the whole stable;
  // player-only targets pulse the panel, never the cards).
  const isUnicornCard = (c) => ['baby_unicorn','basic_unicorn','magical_unicorn'].includes(c.type);
  // Client mirror of server _matchesTargetType (game.js): a pendingEffect (or played card)
  // carrying targetType may only pick cards of that kind — e.g. Alluring Narwhal queues
  // choose_steal with targetType:'upgrade', so Downgrades and Unicorns are NOT suggestions.
  const matchTargetType = (c, tt) => {
    if (!tt || tt === 'any') return true;
    if (tt === 'unicorn') return isUnicornCard(c);
    if (tt === 'basic') return c.type === 'basic_unicorn';
    if (tt === 'stable_card') return isUnicornCard(c) || c.type === 'upgrade' || c.type === 'downgrade';
    if (tt === 'upgrade_or_downgrade') return c.type === 'upgrade' || c.type === 'downgrade';
    if (tt === 'neigh') return c.effect?.type === 'neigh';
    return c.type === tt;
  };
  const TT_NOUN = { upgrade:'an Upgrade', downgrade:'a Downgrade', unicorn:'a Unicorn', basic:'a Basic Unicorn',
    stable_card:'a Unicorn, Upgrade or Downgrade', upgrade_or_downgrade:'an Upgrade or Downgrade',
    neigh:'a Neigh', magic:'a Magic', instant:'an Instant' };
  // Panels whose stable holds nothing of the pending effect's targetType (or that aren't the
  // effect's onlyPlayerId) are never suggested.
  const panelTypeOk = (pid) => {
    if (pendingEffect?.onlyPlayerId && pid !== pendingEffect.onlyPlayerId) return false;
    const tt = pendingEffect?.targetType;
    if (!tt || tt === 'any') return true;
    return (((getDisplayPlayer(pid) || {}).stable) || []).some(c => matchTargetType(c, tt));
  };
  // Type-aware wording for the choose_* banner headings ("Click an Upgrade card …").
  const peCardHint = pendingEffect?.targetType
    ? `${TT_NOUN[pendingEffect.targetType] || pendingEffect.targetType} card`
    : 'any card';
  const peStableWho = pendingEffect?.onlyPlayerId
    ? `${state?.players?.[pendingEffect.onlyPlayerId]?.name || 'that player'}'s stable`
    : 'any stable';
  // Pending effects whose next input is picking card(s) from YOUR HAND (Neigh, Motherfucker!
  // discard, Fairy Godmother…): dragging the banner card onto a hand card = clicking it.
  const HAND_PICK_EFFECTS = new Set(['discard','end_discard','discard_choice','target_discard','discard_extra_turn_pending',
    'discard_then_nursery','discard_then_draw_beginning','discard_then_steal','discard_remove_from_game',
    'discard_look_top_three_keep_one','discard_then_search_upgrade_into_stable','discard_search_magic_play',
    'discard_unicorn_revive_unicorn_end_turn','discard_pull_random_from_opponent','discard_then_sacrifice_downgrade',
    'move_hand_to_bottom_deck','play_upgrade_from_hand','play_basic_from_hand']);
  // Some of those prompts NAME a card kind ("Select an UPGRADE from your hand") — the
  // server validates it (game.js:3667), so the purple pulse and the drop must honour it
  // too instead of lighting the whole hand. Mirrors the same guard both directions.
  const HAND_PICK_TYPE = { play_upgrade_from_hand: 'upgrade', play_basic_from_hand: 'basic' };
  const handPickCardOk = (c) => {
    const tt = HAND_PICK_TYPE[pendingEffect?.type] || pendingEffect?.targetType;
    return tt ? matchTargetType(c, tt) : true;
  };
  const handPickPrompt = !!pendingEffect && isMyEffect && HAND_PICK_EFFECTS.has(pendingEffect.type)
    && !pendingEffect.discardDone && !pendingEffect.sacrificeDone && !pendingEffect.step1Done
    && !neighWindow && !superNeighWindow;
  // ─── The "pick a PLAYER" step of my pending effect ─────────────────────────────
  // Mirrors the player buttons the banner renders for each effect below. While this is
  // set, the next input is a player: their stable panel glows as a suggestion, and
  // dragging the banner's source card onto that panel does exactly what clicking that
  // player's banner button does. noCards:true ⇒ card drops are not (yet) a legal input.
  const pendingPlayerPick = (() => {
    if (!pendingEffect || !isMyEffect) return null;
    const t = pendingEffect.type;
    const opp = state.playerOrder.filter(p => p !== effectivePid);
    const sendTarget = (p, extra, ids) =>
      send({ type: 'resolve_effect', selectedCardIds: ids || [], extra: { targetPlayerId: p, ...(extra || {}) } });
    if (t === 'choose_opponent_pull_random' || t === 'choose_opponent_discard' || t === 'give_card_to_player'
        || t === 'destroy_three_add_three_babies' || t === 'destroy_all_basics_one_player'
        || ['force_opponent_discard','pull_random_skip_draw','pull_random_instead_of_draw','skip_draw_pull_random'].includes(t)
        || (t === 'discard_pull_random_from_opponent' && pendingEffect.discardDone)) {
      return { pids: new Set(opp), noCards: true, onPick: p => sendTarget(p) };
    }
    if (t === 'fuck_marry_kill' && !pendingEffect.discardStepDone) {
      return { pids: new Set(opp), noCards: true, onPick: p => sendTarget(p) };
    }
    if (t === 'fuck_marry_kill' && pendingEffect.discardStepDone && !pendingEffect.step1Done && selCardId) {
      return { pids: new Set(opp), noCards: true, onPick: p => { sendTarget(p, null, [selCardId]); setSelCardId(null); } };
    }
    if (t === 'choice_steal_upgrade_or_move_downgrade' && choiceStep?.choice === 'b' && choiceStep?.cardId) {
      return { pids: new Set(opp), noCards: true, onPick: p => { sendTarget(p, { choice: 'b' }, [choiceStep.cardId]); setChoiceStep(null); } };
    }
    if (t === 'choice_discard_hand_draw3_or_trade_hands' && choiceStep === 'b') {
      return { pids: new Set(opp), noCards: true, onPick: p => { sendTarget(p, { choice: 'b' }); setChoiceStep(null); } };
    }
    if (['move_downgrade_to_opponent','move_own_card_pull_from_that_player','move_own_unicorn_to_opponent'].includes(t)
        && downgradeMoveState && !downgradeMoveState.targetPlayerId) {
      return { pids: new Set(opp), noCards: true, onPick: p => { sendTarget(p, null, [downgradeMoveState.cardId]); setDowngradeMoveState(null); } };
    }
    if (t === 'move_downgrade_steal_upgrade' && downgradeMoveState && !downgradeMoveState.targetPlayerId) {
      return { pids: new Set(opp), noCards: true, onPick: p => setDowngradeMoveState(s => ({ ...s, targetPlayerId: p })) };
    }
    if (t === 'move_unicorn_any_stable_not_own' && dominatrixState) {
      return { pids: new Set(opp), noCards: true, onPick: p => {
        send({ type: 'resolve_effect', selectedCardIds: [dominatrixState.sourceCardId],
          extra: { sourcePlayerId: dominatrixState.sourcePlayerId, targetPlayerId: p } });
        setDominatrixState(null);
      } };
    }
    if (t === 'move_upgrade_or_downgrade_between_stables' && moveUpgState) {
      return { pids: new Set(state.playerOrder.filter(p => p !== moveUpgState.sourcePlayerId)), noCards: true, onPick: p => {
        sendTarget(p, { sourcePlayerId: moveUpgState.sourcePlayerId, sourceCardId: moveUpgState.sourceCardId });
        setMoveUpgState(null);
      } };
    }
    if (t === 'move_self_steal_and_draw' && !tgtPid) {
      return { pids: new Set(opp), noCards: true, onPick: p => setTgtPid(p) };
    }
    if (t === 'move_self_steal_unicorn' && !tgtPid) {
      // Only suggest stables that actually hold a unicorn worth stealing
      return { pids: new Set(opp.filter(p => ((state.players[p]?.stable) || []).some(c => isUnicornCard(c)))), noCards: false, onPick: p => setTgtPid(p) };
    }
    return null;
  })();
  // From-hand plays whose stable target must be a Unicorn card (server-side rules)
  const PLAY_UNICORN_TARGETS = new Set(['steal','return_to_hand','return_to_deck','sacrifice_self_destroy_unicorn',
    'destroy_then_target_may_destroy','remove_from_game']);
  const SAC_ANY     = new Set(['sacrifice_any','sacrifice_n_cards','sacrifice_two_cards']);
  const SAC_BASIC   = new Set(['sacrifice_basic_draw_three','sacrifice_basic_pull_all']);
  const SAC_MAGICAL = new Set(['sacrifice_magical_search_basic']);
  const effectCardOk = (d, pid, c) => {
    if (!d.validPids.has(pid)) return false;
    if (d.pickNoCards) return false; // player-pick step: cards are not a legal drop yet
    const own = pid === effectivePid;
    const t = pendingEffect?.type;
    // A pending effect that names a targetType (Alluring Narwhal → 'upgrade') only suggests
    // cards of that kind. Skip during a sacrifice step — there the card is the COST, not the target.
    const tt = pendingEffect?.targetType;
    if (!needsSacrifice && tt && tt !== 'any' && !matchTargetType(c, tt)) return false;
    // "DESTROY in EACH stable" queues one instance per opponent — only that stable is legal (game.js:2724)
    if (pendingEffect?.onlyPlayerId && pid !== pendingEffect.onlyPlayerId) return false;
    if (needsSacrifice) {
      if (!own) return false;
      if (SAC_ANY.has(t)) return true;
      if (SAC_BASIC.has(t)) return c.type === 'basic_unicorn';
      if (SAC_MAGICAL.has(t)) return c.type === 'magical_unicorn';
      if (t === 'sacrifice_baby_search_unicorn') return c.type === 'baby_unicorn';
      return isUnicornCard(c);
    }
    if (needsDestroyStep) return tt ? matchTargetType(c, tt) : isUnicornCard(c);
    switch (t) {
      case 'discard_then_sacrifice_downgrade': return own && c.type === 'downgrade';
      case 'bribe_pay_pick': return own && (c.type === 'upgrade' || c.type === 'downgrade');
      case 'choice_sacrifice_downgrade_or_return_hand': return own && (choiceStep === 'a' || choiceStep === 'b') && c.type === 'downgrade';
      case 'destroy_upgrade_or_sacrifice_downgrade': return own ? c.type === 'downgrade' : c.type === 'upgrade';
      case 'move_upgrade_or_downgrade_between_stables': return own && !moveUpgState && (c.type === 'upgrade' || c.type === 'downgrade');
      case 'move_upgrade_steal_upgrade': return swapState ? (!own && c.type === 'upgrade') : (own && c.type === 'upgrade');
      case 'move_own_unicorn_steal_unicorn': return swapState ? (!own && isUnicornCard(c)) : (own && isUnicornCard(c));
      case 'move_unicorn_any_stable_not_own': return !dominatrixState && !own && isUnicornCard(c);
      case 'move_unicorn_to_deck_draw': case 'shuffle_unicorn_draw': return own && isUnicornCard(c);
      case 'move_downgrade_to_opponent': case 'move_downgrade_steal_upgrade': case 'move_own_card_pull_from_that_player': case 'move_own_unicorn_to_opponent': {
        if (!downgradeMoveState) {
          if (!own) return false;
          if (t === 'move_own_card_pull_from_that_player') return true;
          if (t === 'move_own_unicorn_to_opponent') return isUnicornCard(c);
          return c.type === 'downgrade';
        }
        return t === 'move_downgrade_steal_upgrade' && downgradeMoveState.targetPlayerId === pid && c.type === 'upgrade';
      }
      case 'steal_downgrade': return !own && c.type === 'downgrade';
      case 'steal_baby': case 'steal_baby_temp': return !own && c.type === 'baby_unicorn';
      case 'steal_basic_temp': return !own && c.type === 'basic_unicorn';
      case 'choice_steal_baby_or_revive_basic': return choiceStep === 'a' && !own && c.type === 'baby_unicorn';
      case 'choice_steal_upgrade_or_move_downgrade':
        return choiceStep === 'a' ? (!own && c.type === 'upgrade') : (choiceStep === 'b_pick_card' && own && c.type === 'downgrade');
      case 'move_self_steal_and_draw': return !!tgtPid && pid === tgtPid && isUnicornCard(c);
      case 'move_self_steal_unicorn': return tgtPid ? (pid === tgtPid && isUnicornCard(c)) : (!own && isUnicornCard(c));
      case 'choose_steal': return !own && (tt ? matchTargetType(c, tt) : true);
      case 'steal_unicorn_temp': case 'discard_two_steal_unicorn': case 'discard_n_steal_unicorn':
      case 'discard_then_steal': case 'sacrifice_self_steal_unicorn': return !own && isUnicornCard(c);
      case 'choose_destroy': case 'choose_return': case 'return_one_each_stable': case 'discard_two_return_all_opponents_one':
      case 'discard_two_steal_any': case 'fuck_marry_kill': case 'return_card_draw_one': return true;
      case 'beginning_destroy_end_turn': return tt ? matchTargetType(c, tt) : isUnicornCard(c);
      case 'discard_two_destroy_unicorn': case 'may_destroy_optional': case 'all_may_destroy_unicorn':
      case 'lady_justice': case 'discard_remove_from_game': case 'discard_three_remove_from_game':
        return isUnicornCard(c);
      case 'mafia_sac_or_destroy': return choiceStep === 'sacrifice' ? own : (choiceStep === 'destroy' ? !own : false);
      default: return true; // highlighted panel without a known card filter — server still validates the drop
    }
  };
  const dragCardOk = (d, pid, c) => {
    if (!d || d.glowMode !== 'card' || !pid || !d.validPids?.has(pid)) return false;
    if (d.from === 'hand') {
      // A card whose effect names a targetType (game.js:1089-1093) only accepts those cards as targets.
      const htt = d.card?.effect?.targetType;
      if (htt && htt !== 'any' && !matchTargetType(c, htt)) return false;
      return PLAY_UNICORN_TARGETS.has(d.card?.effect?.type) ? isUnicornCard(c) : true;
    }
    return effectCardOk(d, pid, c);
  };

  // ─── Drag & drop: press-hold a card, drag onto a glowing valid target, release ────
  // from='hand'   → drag a hand card to PLAY it with a target (stable card / player).
  // from='effect' → drag the pending-effect's source card (in the banner) onto a stable
  //                 card to resolve it, exactly like clicking that card does.
  // from='pick'   → drag a card from a "take it?" reveal list (opponent hand / discard /
  //                 top of deck) onto YOUR HAND panel — resolves exactly like clicking it.
  // during a Neigh window, from='hand' with a Neigh card → drag it onto the 🙅 banner
  //                 to play it, exactly like clicking the banner's "🙅 Neigh!" button.
  const beginCardDrag = (e, card, from) => {
    if (e.button !== undefined && e.button !== 0) return;
    // Multi/single-select effects (discard N, discard 1, sacrifice N…): dragging a hand
    // card onto the pending banner does exactly what clicking it does — toggle in the
    // multi flow, select in the "Discard Selected Card" flow. Stable drags: multi only.
    const selectMode = !!pendingEffect && isMyEffect && (isMultiSelEffect || HAND_PICK_EFFECTS.has(pendingEffect.type));
    // …and the reverse: dragging the BANNER card onto one of your hand cards picks it too.
    const handPickMode = from === 'effect' && handPickPrompt;
    const pickMode = from === 'pick';
    if (pickMode && !(pendingEffect && isMyEffect)) return;
    const neighMode = from === 'hand' && neighDropOpen &&
      (card.effect?.type === 'neigh' || card.effect?.type === 'neigh_remove_from_game');
    if (from === 'hand' && !neighMode) {
      if (neighWindow || superNeighWindow) return;
      if (pendingEffect && !selectMode) return;
      if (!pendingEffect && (!isMyTurn || (phase !== 'action' && phase !== 'end'))) return;
    }
    if (from === 'stable' && !(!!pendingEffect && isMyEffect && isMultiSelEffect)) return;
    if (from === 'effect' && !isMyEffect) return;
    const start = { x: e.clientX, y: e.clientY };
    const needs = (neighMode || pickMode || selectMode || handPickMode) ? null : from === 'hand' ? getCardTargetNeeds(card) : 'resolve';
    const glowMode = pickMode ? 'hand' : neighMode ? 'neigh' : handPickMode ? 'handpick' : selectMode ? 'banner' : from === 'effect' ? 'card' : needs === 'player' ? 'panel' : needs === 'stable' ? 'card' : 'none';
    let active = false;
    let validPids = new Set();
    let srcCenter = { x: start.x, y: start.y };
    // Edge auto-scroll: push the view up/down while the pointer sits near a screen edge
    let scrollSpeed = 0, scrollRaf = null, scroller = null, lastPos = { x: start.x, y: start.y };
    const canScrollY = (n) => !!n && n.scrollHeight > n.clientHeight + 4;
    const findScroller = (x, y) => {
      let node = (typeof document.elementFromPoint === 'function') ? document.elementFromPoint(x, y) : null;
      while (node && node !== document.body && node !== document.documentElement) {
        if (canScrollY(node)) return node;
        node = node.parentElement;
      }
      // Pointer sits over fixed chrome (header, screen edges): fall back to the board/hand
      // scroll regions themselves, then the page — otherwise edge-scroll silently did nothing.
      const regions = [document.querySelector('.game-board-main'), document.querySelector('.hand-panel-scroll')];
      return regions.find(canScrollY) || (canScrollY(document.scrollingElement) ? document.scrollingElement : null);
    };

    const computeValid = () => {
      validPids = new Set();
      if (selectMode || neighMode || handPickMode) return;
      document.querySelectorAll('.stable-panel').forEach(el => {
        const pid = el.dataset.stablePid;
        if (!pid) return;
        if (from === 'effect') { if (el.classList.contains('stable-target-highlight')) validPids.add(pid); }
        else if (needs && pid !== effectivePid) validPids.add(pid);
      });
    };

    const hitTest = (x, y) => {
      const el = (typeof document.elementFromPoint === 'function' ? document.elementFromPoint(x, y) : null);
      const overMine = !!(el?.closest?.('[data-stable-pin]'));
      if (neighMode) {
        const onBanner = !!(el?.closest?.('[data-neigh-banner]'));
        return { pid: null, cid: null, inBoard: onBanner, valid: onBanner, neigh: onBanner, overMine };
      }
      if (pickMode) {
        const onHand = !!(el?.closest?.('[data-hand-drop]'));
        return { pid: null, cid: null, inBoard: onHand, valid: onHand, hand: onHand, overMine };
      }
      if (handPickMode) {
        // banner card → one of YOUR hand cards = pick it for the effect (same as clicking it).
        // A typed prompt ("Select an UPGRADE from your hand") accepts ONLY that kind.
        const hel = el?.closest?.('.hand-grid [data-card-id]');
        const hcid = hel?.dataset?.cardId || null;
        const hcard = hcid ? ((me?.hand || []).find((x) => x.id === hcid) || null) : null;
        const okPick = !!hcard && handPickCardOk(hcard);
        return { pid: null, cid: null, inBoard: !!hcid, valid: okPick, handPick: okPick ? hcid : null, overMine };
      }
      if (selectMode) {
        const onBanner = !!(el?.closest?.('[data-pending-banner]'));
        return { pid: null, cid: null, inBoard: onBanner, valid: onBanner, banner: onBanner, overMine };
      }
      const cardEl = el?.closest?.('[data-card-id]');
      const stableEl = el?.closest?.('[data-stable-pid]');
      const pid = stableEl?.dataset?.stablePid || null;
      const cid = cardEl?.dataset?.cardId || null;
      const inBoard = !!(el?.closest?.('.game-board-main'));
      const dropOnOwnCard = from === 'hand' && cid && cid === card.id;
      const cardObj = (pid && cid) ? (state.players[pid]?.stable || []).find(x => x.id === cid) : null;
      const d = { card, from, needs, glowMode, validPids, pickNoCards: !!(pendingPlayerPick && pendingPlayerPick.noCards) };
      let valid = false;
      if (from === 'effect') {
        if (pendingPlayerPick && pendingPlayerPick.pids.has(pid)) {
          // Player-pick step: anywhere on this player's stable counts as "them" — cards
          // included, so a slightly-off drop still lands. Polyamorous (noCards:false)
          // additionally allows a precise Unicorn-card drop = move + steal in one shot.
          valid = pendingPlayerPick.noCards || !cardObj || dragCardOk(d, pid, cardObj);
        } else valid = !!cardObj && dragCardOk(d, pid, cardObj);
      }
      else if (needs === 'stable') valid = !!cardObj && dragCardOk(d, pid, cardObj);
      else if (needs === 'player') valid = !!pid && validPids.has(pid);
      else valid = inBoard && !dropOnOwnCard;
      return { pid, cid, inBoard, valid, overMine };
    };

    const paint = (x, y) => {
      lastPos = { x, y };
      const h = hitTest(x, y);
      // Player-pick step: the PLAYER is the target — a hit that happened to land on one of
      // their cards still arms the whole panel, not that (unselectable) card.
      if (h.valid && pendingPlayerPick?.noCards) h.cid = null;
      setDrag({ card, from, needs, glowMode, selectMode, pickMode, neighMode, x, y,
        pickNoCards: !!(pendingPlayerPick && pendingPlayerPick.noCards),
        over: h.valid && h.hand ? { hand: true }
          : h.valid && h.neigh ? { neigh: true }
          : h.valid && h.handPick ? { pid: null, cid: h.handPick, handPick: h.handPick }
          : h.valid && h.cid ? { pid: h.pid, cid: h.cid }
          : h.valid && h.banner ? { pid: null, cid: null, banner: true }
          : h.valid && h.pid ? { pid: h.pid, cid: null } : null,
        inBoard: h.inBoard, overMine: h.overMine, validPids });
      // Purple arrow = "still looking"; the instant the pointer sits on a legal target
      // it (and the target) go green — the standard's confirm color.
      setLiveTargetArrow({ from: srcCenter, to: { x, y }, color: h.valid ? '#4fffa0' : '#b44fff' });
    };
    const scrollStep = () => {
      if (!scrollSpeed) { scrollRaf = null; return; }
      if (!scroller || !canScrollY(scroller)) scroller = findScroller(lastPos.x, lastPos.y);
      if (scroller) scroller.scrollTop += scrollSpeed; else window.scrollBy?.(0, scrollSpeed);
      paint(lastPos.x, lastPos.y);   // targets slide under a still finger — keep glow/arrow in sync
      scrollRaf = window.requestAnimationFrame(scrollStep);
    };
    const onMove = (ev) => {
      if (!active) {
        if (Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < 8) return;
        active = true;
        const srcEl = document.querySelector(`[data-card-id="${card.id}"]`);
        const r = srcEl?.getBoundingClientRect();
        if (r) srcCenter = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        computeValid();
        document.body.classList.add('dragging-cards');
      }
      const vh = window.innerHeight || 800;
      const EDGE = 72;
      if (ev.clientY < EDGE) scrollSpeed = -(2 + 13 * (1 - Math.max(0, ev.clientY) / EDGE));
      else if (ev.clientY > vh - EDGE) scrollSpeed = (2 + 13 * (1 - Math.max(0, vh - ev.clientY) / EDGE));
      else scrollSpeed = 0;
      if (scrollSpeed) {
        if (!scrollRaf) {
          scroller = findScroller(ev.clientX, ev.clientY);
          scrollRaf = window.requestAnimationFrame(scrollStep);
        }
      } else if (scrollRaf) {
        window.cancelAnimationFrame?.(scrollRaf);
        scrollRaf = null;
      }
      paint(ev.clientX, ev.clientY);
    };

    const detach = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      if (scrollRaf) { window.cancelAnimationFrame?.(scrollRaf); scrollRaf = null; }
      scrollSpeed = 0;
      document.body.classList.remove('dragging-cards');
      setDrag(null);
      setLiveTargetArrow(null);
    };

    const onUp = (ev) => {
      const wasActive = active;
      const h = wasActive ? hitTest(ev.clientX, ev.clientY) : null;
      detach();
      if (!wasActive) return;
      if (h?.valid) {
        if (neighMode) {
          // drop a Neigh card on the 🙅 banner = play it, same message as clicking the banner button
          send({ type: 'play_neigh', cardId: card.id });
        } else if (handPickMode) {
          // banner card dropped on a hand card = select/deselect it, exactly like clicking that card
          if (h.handPick) { dragSuppressClickRef.current = 0; selectCard(h.handPick); }
        } else if (pickMode) {
          // drop on your hand = take it, same resolve the card's click sends
          send({ type: 'resolve_effect', selectedCardIds: [card.id] });
        } else if (selectMode) {
          if (from === 'stable') toggleMultiSel(card.id);
          // An explicit banner drop is a real pick — never let the PREVIOUS drag's
          // synthesized-click suppression window swallow it (same guard as the handPick path).
          else if (!handPickPrompt || handPickCardOk(card)) { dragSuppressClickRef.current = 0; selectCard(card.id); }   // routes: multi → toggle, single → selCardId for the confirm button
        } else if (from === 'effect') {
          const pick = pendingPlayerPick;
          if (pick && pick.pids.has(h.pid) && (!h.cid || pick.noCards)) {
            pick.onPick(h.pid);   // exactly what clicking that player's banner button does
          } else if (h.cid) {
            if (pendingEffect?.type === 'move_self_steal_unicorn' && !tgtPid) {
              // Polyamorous step 1 done by drag: pick the player AND the unicorn in one drop
              send({ type:'resolve_effect', selectedCardIds:[], extra:{ targetPlayerId:h.pid, targetCardId:h.cid } });
            } else {
              // An explicit drop is a real resolve — never let the PREVIOUS drag's
              // synthesized-click suppression window swallow it (rapid back-to-back drags).
              dragSuppressClickRef.current = 0;
              handleStableClick(h.pid, h.cid);
            }
          }
        } else if (needs === 'stable' && h.cid) {
          send({ type: 'play_card', cardId: card.id, targetPlayerId: h.pid, targetCardId: h.cid });
          setSelCardId(null); setTargetMode(null); setTgtPid(null); setTgtCid(null);
        } else if (needs === 'player' && h.pid) {
          send({ type: 'play_card', cardId: card.id, targetPlayerId: h.pid });
          setSelCardId(null); setTargetMode(null); setTgtPid(null); setTgtCid(null);
        } else if (!needs && h.inBoard) {
          send({ type: 'play_card', cardId: card.id });
          setSelCardId(null); setTargetMode(null); setTgtPid(null); setTgtCid(null);
        }
      }
      // Swallow any synthesized click on the source card itself
      dragSuppressClickRef.current = Date.now();
    };

    const onCancel = () => detach();

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  };

  const sendChat = () => {
    if (!chat.trim()) return;
    send({ type:'chat', text:chat });
    setChatLog(p => [...p.slice(-50), { name:me?.name, text:chat }]);
    setChat('');
  };

  const phaseLabel = { beginning:'Beginning', draw:'Draw ↓', action:'Action ▶', end:'End', game_over:'Game Over' }[phase] || phase;
  const isHost = state.players[playerId]?.isHost;

  const isTargetingActive = !!(
    targetMode === 'stable' ||
    targetMode === 'player' ||
    needsStableClick ||
    needsDestroyStep
  );

  useEffect(() => {
    if (!isTargetingActive) setLiveTargetArrow(null);
  }, [isTargetingActive]);

  const handleBoardMouseMove = (e) => {
    if (!isTargetingActive || !isAnimEnabled(animSettings, 'targetingArrow')) return;
    let srcEl = selCardId ? document.querySelector(`[data-card-id="${selCardId}"]`) : null;
    if (!srcEl) srcEl = document.querySelector(`[data-stable-pid="${effectivePid}"]`) || sidebarRef.current;
    if (!srcEl) return;
    const r = srcEl.getBoundingClientRect();
    // Same purple→green arming rule as the drag arrow: green only over a legal target
    const overEl = (typeof document.elementFromPoint === 'function') ? document.elementFromPoint(e.clientX, e.clientY) : null;
    const overCid = overEl?.closest?.('[data-card-id]')?.dataset?.cardId || null;
    const overPid = overEl?.closest?.('[data-stable-pid]')?.dataset?.stablePid || null;
    const overValid = (!!overCid && !!suggestIds?.has(overCid)) ||
      (targetMode === 'player' && !!overPid && overPid !== effectivePid);
    setLiveTargetArrow({
      from: { x: r.left + r.width / 2, y: r.top + r.height / 2 },
      to: { x: e.clientX, y: e.clientY },
      color: overValid ? '#4fffa0' : '#b44fff',
    });
  };

  // Mobile portrait: the deck/discard strip in the header hides while you scroll the board
  // down (more room for the opponents) and comes back when you scroll up. Desktop unaffected.
  const handleMainScroll = (e) => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    if (!window.matchMedia('(max-width: 700px) and (orientation: portrait)').matches) return;
    const y = e.currentTarget.scrollTop;
    const dy = y - mainScrollYRef.current;
    if (Math.abs(dy) < 6) return;
    mainScrollYRef.current = y;
    setDeckStripHidden(dy > 0);
  };

  // Pre-paint visual hold: keeps targeted cards in their original stable & holds "Last Played"
  // until the activating-card -> arrow -> impact animation sequence completes, preventing
  // premature disappearance, position jumps, or premature top-right discard placement.
  useLayoutEffect(() => {
    const prev = prevLayoutStateRef.current;
    prevLayoutStateRef.current = state;
    if (!prev) {
      if (state.effectEvents?.length) {
        lastLayoutSeqRef.current = state.effectEvents[state.effectEvents.length - 1].seq || 0;
      }
      return;
    }

    const isNeigh = (c) => c?.effect?.type === 'neigh' || c?.effect?.type === 'neigh_remove_from_game';
    const incomingEvents = (state.effectEvents || []).filter((ev) => ev.seq > lastLayoutSeqRef.current);
    const magicPlayed = !!(
      state.lastPlayed?.card &&
      state.lastPlayed.card.type === 'magic' &&
      !isNeigh(state.lastPlayed.card) &&
      state.lastPlayed.ts !== prev.lastPlayed?.ts
    );

    // Damage alert the moment the state arrives — siren + red vignette + screen shake —
    // even with animations turned off. Covers destroy/steal/return/move/downgrade and
    // spell effects pushed onto my cards by someone else's card.
    if (incomingEvents.length > 0) {
      const ADVERSE_KINDS = ['destroy','remove_from_game','sacrifice','steal','return','place_modifier','move'];
      const hitMe = incomingEvents.some(ev => {
        const caster = ev.sourcePlayerId || ev.actorId;
        return ev.targetPlayerId === effectivePid && caster !== effectivePid &&
          (ADVERSE_KINDS.includes(ev.kind) || ev.kind === 'spell');
      });
      if (hitMe) {
        SoundEngine.playSfx('danger');
        setDangerKey(k => k + 1);
        setShakeKey(k => k + 1);
        // Pop the stable open (even a manually collapsed one) BEFORE the arrow animation
        // measures target rects; when the timer runs out the pre-animation state returns.
        setStableForcedOpen(true);
        clearTimeout(stableForceTimerRef.current);
        stableForceTimerRef.current = setTimeout(() => setStableForcedOpen(false), 6500);
      }
    }

    if (incomingEvents.length === 0 && !magicPlayed) return;
    if (!animSettings?.master) {
      if (incomingEvents.length > 0) {
        lastLayoutSeqRef.current = incomingEvents[incomingEvents.length - 1].seq;
      }
      return;
    }

    const prevStableMap = {};
    const curStableMap = {};
    Object.entries(prev.players || {}).forEach(([pid, p]) => {
      (p.stable || []).forEach((c) => { prevStableMap[c.id] = { pid, card: c }; });
    });
    Object.entries(state.players || {}).forEach(([pid, p]) => {
      (p.stable || []).forEach((c) => { curStableMap[c.id] = { pid, card: c }; });
    });

    const addHeld = {};
    const addHidden = {};
    const addCast = {};
    const batchEndToken = holdTokenRef.current++;

    if (incomingEvents.length > 0) {
      lastLayoutSeqRef.current = incomingEvents[incomingEvents.length - 1].seq;
      incomingEvents.forEach((ev) => {
        const evToken = holdTokenRef.current++;
        batchTokensBySeqRef.current.set(ev.seq, { evToken, batchEndToken });

        const tgtCid = ev.targetCardId;
        const srcPid = ev.sourcePlayerId || ev.actorId;
        const srcCard = ev.sourceCard || null;

        if (tgtCid && ['destroy', 'remove_from_game', 'sacrifice', 'steal', 'return', 'move'].includes(ev.kind)) {
          const was = prevStableMap[tgtCid];
          const cur = curStableMap[tgtCid];
          if (was && (!cur || cur.pid !== was.pid)) {
            if (!addHeld[was.pid]) addHeld[was.pid] = [];
            addHeld[was.pid].push({ card: was.card, token: evToken });
          }
          if ((ev.kind === 'steal' || ev.kind === 'move') && cur && (!was || was.pid !== cur.pid)) {
            if (!addHidden[cur.pid]) addHidden[cur.pid] = [];
            addHidden[cur.pid].push({ cardId: tgtCid, token: evToken });
          }
        }

        if (srcCard && srcPid && ev.kind !== 'activate') {
          const inCurStable = (state.players?.[srcPid]?.stable || []).some((c) => c.id === srcCard.id);
          const inHeld = (addHeld[srcPid] || []).some((x) => x.card.id === srcCard.id) ||
            (visualHoldRef.current.heldInStable[srcPid] || []).some((x) => x.card.id === srcCard.id);
          if (!inCurStable && !inHeld && !isNeigh(srcCard)) {
            addCast[srcPid] = { card: srcCard, token: batchEndToken };
          }
        }
      });
    } else if (magicPlayed) {
      const lp = state.lastPlayed;
      const inCurStable = (state.players?.[lp.playerId]?.stable || []).some((c) => c.id === lp.card.id);
      if (!inCurStable) {
        addCast[lp.playerId] = { card: lp.card, token: batchEndToken };
      }
      magicBatchTokensRef.current.set(lp.ts, batchEndToken);
    }

    const discardChanged = state.discardTop?.id !== prev.discardTop?.id || state.discardCount !== prev.discardCount;
    const prevTopShown = visualHoldRef.current.discardOverride ? visualHoldRef.current.discardOverride.top : prev.discardTop;
    const prevCountShown = visualHoldRef.current.discardOverride ? visualHoldRef.current.discardOverride.count : prev.discardCount;

    if (Object.keys(addHeld).length || Object.keys(addHidden).length || Object.keys(addCast).length || discardChanged) {
      setVisualHold((vh) => {
        const nextHeld = { ...vh.heldInStable };
        Object.entries(addHeld).forEach(([pid, list]) => {
          nextHeld[pid] = [...(nextHeld[pid] || []), ...list];
        });
        const nextHidden = { ...vh.hiddenInStable };
        Object.entries(addHidden).forEach(([pid, list]) => {
          nextHidden[pid] = [...(nextHidden[pid] || []), ...list];
        });
        const nextCast = { ...vh.castCardByPid, ...addCast };
        const nextDiscard = discardChanged
          ? { top: prevTopShown, count: prevCountShown, token: batchEndToken }
          : vh.discardOverride;
        return {
          heldInStable: nextHeld,
          hiddenInStable: nextHidden,
          castCardByPid: nextCast,
          discardOverride: nextDiscard,
        };
      });
    }
  }, [state, effectivePid, animSettings?.master]);

  // Automatic state-diff animation engine (draw, enter/leave stable, shatter, return-to-hand, spells, neigh, win)
  useEffect(() => {
    // Every animation this engine launches is mirrored into the global UI log,
    // so a report shows whether the animation even fired (R30).
    const raw = animOverlayRef.current;
    const ov = raw && new Proxy(raw, {
      get(t, k) {
        const v = t[k];
        return typeof v === 'function' ? (...a) => { UiRlog.ev('anim', String(k)); return v.apply(t, a); } : v;
      },
    });
    const prev = prevStateRef.current;
    const getCenter = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      if (!r || (r.width === 0 && r.height === 0)) return null;
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    };
    const isValidRect = (r) => !!(r && (r.width > 0 || r.height > 0));
    const getRectCenter = (r) => (isValidRect(r) ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null);
    const getStableEl = (pid) => (pid ? document.querySelector(`[data-stable-pid="${pid}"]`) : null);
    const getStableCenter = (pid) => getCenter(getStableEl(pid));
    const getDeckCenter = () => getCenter(document.querySelector('[data-deck-badge="true"]'));
    const getDiscardCenter = () => getCenter(document.querySelector('[data-discard-badge="true"]')) || getDeckCenter();
    const getHandCenter = () => getCenter(sidebarRef.current);
    const getLiveCardRect = (cid, pid = null) => {
      if (!cid) return null;
      const scope = pid ? getStableEl(pid) : document.querySelector('.game-board-main');
      const el = scope?.querySelector(`[data-card-id="${cid}"]`) || document.querySelector(`.game-board-main [data-card-id="${cid}"]`);
      const r = el?.getBoundingClientRect();
      return isValidRect(r) ? r : null;
    };
    const getCastRect = (pid) => {
      if (!pid) return null;
      const el = document.querySelector(`[data-cast-for="${pid}"]`);
      const r = el?.getBoundingClientRect();
      return isValidRect(r) ? r : null;
    };
    const stableFallbackRect = (pid) => {
      const c = getStableCenter(pid);
      return c ? { left: c.x - 32, top: c.y - 45, width: 64, height: 90 } : null;
    };
    const getSourceRect = (card, pid) => {
      if (card?.id) {
        const liveInStable = getLiveCardRect(card.id, pid);
        if (liveInStable) return liveInStable;
      }
      const castR = getCastRect(pid);
      if (castR) return castR;
      if (card?.id) {
        const liveBoard = getLiveCardRect(card.id);
        if (liveBoard) return liveBoard;
        const cached = cardRectsRef.current[card.id];
        if (isValidRect(cached)) return cached;
      }
      return stableFallbackRect(pid);
    };
    const isNeighCard = (c) => c?.effect?.type === 'neigh' || c?.effect?.type === 'neigh_remove_from_game';
    const NON_ACTIVATED_EFFECT_TYPES = new Set([
      'beginning_optional_choices',
      'flare_gun_offer',
      'shield_offer',
      'wall_of_horns_offer',
      'intercept_offer',
      'critical_hit_optional',
      'trojan_offer',
      'sticky_situation',
      'bribe_pay_pick',
    ]);
    // Every animation scheduled after the Neigh clash is pushed back by `animLead`, so a
    // successful Neigh plays strictly first: spin → arrow → chains → explode → the rest.
    let animLead = 0;
    const scheduleAnim = (fn, delay) => {
      delay = (delay || 0) + animLead;
      if (delay <= 0) { fn(); return; }
      const t = setTimeout(() => {
        animTimersRef.current = animTimersRef.current.filter((x) => x !== t);
        fn();
      }, delay);
      animTimersRef.current.push(t);
    };
    const scheduleScrollTo = (rect, delay) => {
      if (!rect) return;
      const t = setTimeout(() => {
        animTimersRef.current = animTimersRef.current.filter((x) => x !== t);
        const el = document.querySelector('.game-board-main');
        if (!el) return;
        const r = el.getBoundingClientRect();
        const targetY = rect.top + rect.height / 2;
        if (targetY >= r.top + 32 && targetY <= r.bottom - 32) return;
        const scrollTop = targetY - r.top - el.clientHeight / 2;
        el.scrollBy({ left: 0, top: scrollTop, behavior: 'smooth' });
      }, delay);
      animTimersRef.current.push(t);
    };
    const releaseHoldToken = (token) => {
      if (!token) return;
      setVisualHold((vh) => {
        const nextHeld = {};
        Object.entries(vh.heldInStable).forEach(([pid, list]) => {
          const filtered = list.filter((x) => x.token !== token);
          if (filtered.length) nextHeld[pid] = filtered;
        });
        const nextHidden = {};
        Object.entries(vh.hiddenInStable).forEach(([pid, list]) => {
          const filtered = list.filter((x) => x.token !== token);
          if (filtered.length) nextHidden[pid] = filtered;
        });
        const nextCast = {};
        Object.entries(vh.castCardByPid).forEach(([pid, entry]) => {
          if (entry && entry.token !== token) nextCast[pid] = entry;
        });
        const nextDiscard = vh.discardOverride && vh.discardOverride.token === token ? null : vh.discardOverride;
        return {
          heldInStable: nextHeld,
          hiddenInStable: nextHidden,
          castCardByPid: nextCast,
          discardOverride: nextDiscard,
        };
      });
    };

    if (!prev && state.effectEvents?.length) {
      lastEffectSeqRef.current = state.effectEvents[state.effectEvents.length - 1].seq || 0;
    }

    if (prev && ov) {
      const prevLogLen = prev.log?.length || 0;
      const newLogs = (state.log || []).slice(prevLogLen).map((l) => (typeof l === 'string' ? l : l?.msg || l?.text || '')).join(' ').toLowerCase();
      let justSpotlightedId = null;

      // 3. Neigh / Super Neigh clash — runs FIRST and gates everything else.
      //    Neigh card spins → arrow flies to the contested Activating chip → the chip is
      //    bound in red chains → (if the Neigh stood) it explodes → only then the follow-up
      //    effects (destroy events, effect source spin, choose-a-card prompts) start.
      const neighSuccessNew = !!(state.lastNeighSuccess?.seq && state.lastNeighSuccess.seq !== prev.lastNeighSuccess?.seq);
      const neighActor = state.superNeighPlayerId || (state.lastNeigh?.ts && state.lastNeigh.ts !== prev.lastNeigh?.ts ? state.lastNeigh.playerId : null);
      const neighArrowNew = !!(neighActor && (neighActor !== prev.superNeighPlayerId || (state.lastNeigh?.ts && state.lastNeigh.ts !== prev.lastNeigh?.ts)));
      let neighLead = 0;
      let neighImpactDelay = 0;
      if (neighArrowNew) {
        const neighCard = state.superNeighCard || state.lastNeigh?.card || (state.lastNeigh?.cardName ? { id: null, name: state.lastNeigh.cardName, emoji: '🙅', type: 'instant' } : null);
        const neighRect = getSourceRect(neighCard, neighActor);
        const tgtPidN = state.lastNeigh?.targetPlayerId || state.pendingCardPlayerId || state.lastNeighSuccess?.ownerPid || state.currentPlayer;
        const chainLenN = neighSuccessNew ? (state.lastNeighSuccess.chainLen || 1) : (state.neighChainLength || 1);
        // The Neigh that hits the ORIGINAL card points at its Activating chip; a counter-Neigh
        // points at the previous Neigher's board.
        const aimAtChip = chainLenN <= 1 || (neighSuccessNew && tgtPidN === state.lastNeighSuccess?.ownerPid && chainLenN % 2 === 1 && !state.superNeighWindow);
        const liveNeighTarget = () => {
          const chipEl = aimAtChip ? document.querySelector(`[data-cast-for="${tgtPidN}"] .cast-card-face`) : null;
          const r = chipEl?.getBoundingClientRect() || getStableEl(tgtPidN)?.getBoundingClientRect() || null;
          return { rect: r, center: getRectCenter(r) || getStableCenter(tgtPidN) };
        };
        const from = getRectCenter(neighRect) || getStableCenter(neighActor);
        if (from) {
          const showSpin = isAnimEnabled(animSettings, 'cardActivateSpotlight') && !!neighCard && !!neighRect;
          if (showSpin) {
            ov.launchFieldSpin(neighRect, neighCard, { color: ARROW_STYLES.neigh.color, badge: ARROW_STYLES.neigh.label, particleTheme: 'neigh', holdMs: 600 });
          }
          const arrowDelay = showSpin ? 620 : 0;
          const travelMs = isAnimEnabled(animSettings, 'targetingArrow') ? 720 : 0;
          neighImpactDelay = arrowDelay + travelMs;
          // Hold the red-chain state until the Neigh arrow actually lands on the chip.
          if (state.superNeighWindow && ((state.neighChainLength || 1) % 2) === 1 && neighImpactDelay > 0) {
            setNeighArrowInFlight(true);
            scheduleAnim(() => setNeighArrowInFlight(false), neighImpactDelay);
          }
          scheduleAnim(() => {
            const { rect, center } = liveNeighTarget();
            if (rect) scheduleScrollTo(rect, 0);
            if (center) ov.launchArrow(getRectCenter(getSourceRect(neighCard, neighActor)) || from, center, ARROW_STYLES.neigh.color, ARROW_STYLES.neigh.label);
          }, arrowDelay);
          scheduleAnim(() => {
            const { center } = liveNeighTarget();
            ov.triggerShake(1.15);
            if (center) ov.burstParticles(center.x, center.y, 'neigh', 26);
            SoundEngine.playSfx('neigh');
          }, neighImpactDelay);
          neighLead = neighImpactDelay + 220;
        }
      }
      if (neighSuccessNew) {
        // Chains hold for a beat after the arrow lands, then the chip tears apart:
        // 480ms windup + ~900ms shatter. Follow-up effects (discard/destroy) wait until done.
        const boomDelay = neighArrowNew ? neighImpactDelay + 620 : 0;
        neighLead = Math.max(neighLead, boomDelay + 480 + 900);
      }
      animLead = neighLead;

      const incomingEvents = (state.effectEvents || []).filter((ev) => ev.seq > lastEffectSeqRef.current);
      const magicPlayed = !!(
        state.lastPlayed?.card &&
        state.lastPlayed.card.type === 'magic' &&
        !isNeighCard(state.lastPlayed.card) &&
        state.lastPlayed.ts !== prev.lastPlayed?.ts
      );

      // 0a. Played card spotlight (skip Neigh cards & skip when a Magic spell is already animating in caster's box)
      // While a neigh VOTE is open the pending card is already shown in the vote banner —
      // the top-center announcement would just duplicate it, so it only plays for un-contested plays.
      const neighVoteOpen = !!(state.neighWindow || state.superNeighWindow);
      const skipSpotlightForCasterBox = magicPlayed && (incomingEvents.length > 0 || state.lastPlayed.playerId !== effectivePid);
      if (!neighVoteOpen && !skipSpotlightForCasterBox && state.lastPlayed?.card && !isNeighCard(state.lastPlayed.card) && state.lastPlayed.ts !== prev.lastPlayed?.ts && state.lastPlayed.card.id !== lastSpotlightIdRef.current) {
        lastSpotlightIdRef.current = state.lastPlayed.card.id;
        justSpotlightedId = state.lastPlayed.card.id;
        ov.launchCardSpotlight(state.lastPlayed.card, state.players?.[state.lastPlayed.playerId]?.name || '');
        SoundEngine.playSfx('activate');
      } else if (!neighVoteOpen && state.pendingCard && !isNeighCard(state.pendingCard) && state.pendingCard.id !== prev.pendingCard?.id && state.pendingCard.id !== lastSpotlightIdRef.current) {
        lastSpotlightIdRef.current = state.pendingCard.id;
        justSpotlightedId = state.pendingCard.id;
        ov.launchCardSpotlight(state.pendingCard, state.players?.[state.pendingCardPlayerId]?.name || '');
        SoundEngine.playSfx('activate');
      } else if (
        !neighVoteOpen &&
        !magicPlayed &&
        incomingEvents.length === 0 &&
        !neighSuccessNew &&
        state.discardTop &&
        !isNeighCard(state.discardTop) &&
        state.discardTop.id !== prev.discardTop?.id &&
        (state.discardCount || 0) > (prev.discardCount || 0) &&
        state.discardTop.id !== lastSpotlightIdRef.current &&
        (newLogs.includes('plays ') || newLogs.includes('played') || newLogs.includes('casts'))
      ) {
        lastSpotlightIdRef.current = state.discardTop.id;
        justSpotlightedId = state.discardTop.id;
        ov.launchCardSpotlight(state.discardTop, state.players?.[state.currentPlayer]?.name || '');
        SoundEngine.playSfx('activate');
      }

      // 2. Stable card diffs (built early so hand/discard collection knows what entered a stable)
      const prevStableMap = {};
      const curStableMap = {};
      Object.entries(prev.players || {}).forEach(([pid, p]) => {
        (p.stable || []).forEach((c) => { prevStableMap[c.id] = { pid, card: c }; });
      });
      Object.entries(state.players || {}).forEach(([pid, p]) => {
        (p.stable || []).forEach((c) => { curStableMap[c.id] = { pid, card: c }; });
      });

      // ── Pile-pick prompts: ONE stack flies to the banner, then home ────────────
      // The engine EXTRACTS all pick options from the deck/discard when it asks,
      // so the raw per-card diff made every option card fly out of the pile —
      // which reads as cards being stolen. A single pile moving says "the pile
      // came over for you to choose", then it returns to the top-right corner.
      const PICK_ANIM_TYPES = ['from_discard_pick','search_deck_pick','look_top_keep_one','discard_look_top_three_keep_one',
        'look_deck_return_order','look_top_return_any_order','look_top_return_same_order','take_one_from_list',
        'take_from_nursery','archangel_search','unicorns_forever','look_hand_take_one','choose_opponent_pull_random'];
      const selfPick = state.pendingEffect && PICK_ANIM_TYPES.includes(state.pendingEffect.type) ? state.pendingEffect : null;
      // Observers never receive the full pendingEffect, but activeEffect carries
      // type/playerId/optionsCount — so the SAME pile flight plays on every screen.
      const watchPick = !selfPick && state.activeEffect && PICK_ANIM_TYPES.includes(state.activeEffect.type) ? state.activeEffect : null;
      const curPick = selfPick || watchPick;
      const pickCount = selfPick ? (selfPick.options || []).length : Math.max(watchPick?.optionsCount || 1, 1);
      const pickKey = curPick ? `${curPick.type}|${curPick.playerId}|${pickCount}` : null;
      if (pickKey !== pickKeyRef.current) {
        if (pickKeyRef.current && pickLandedRef.current) {
          const home = pickLandedRef.current.fromDiscard ? getDiscardCenter() : getDeckCenter();
          if (home) ov.launchPile({ x: pickLandedRef.current.x, y: pickLandedRef.current.y }, home, { back: true });
          pickLandedRef.current = null;
        }
        if (curPick) {
          const fromDiscard = curPick.type === 'from_discard_pick';
          const from = fromDiscard ? getDiscardCenter() : getDeckCenter();
          // Own screen: land on the pick banner row. Other screens have no banner —
          // the pile lands on the choosing player's stable area instead.
          const to = getCenter(document.querySelector('[data-pick-pile-target="true"]'))
            || (curPick.playerId === effectivePid ? getHandCenter() : getStableCenter(curPick.playerId));
          if (from && to) {
            ov.launchPile(from, to, { count: pickCount });
            pickLandedRef.current = { x: to.x, y: to.y, fromDiscard };
          }
        }
        pickKeyRef.current = pickKey;
      } else if (curPick && pickLandedRef.current) {
        const c = getCenter(document.querySelector('[data-pick-pile-target="true"]'));
        if (c) pickLandedRef.current = { ...pickLandedRef.current, x: c.x, y: c.y };
      }

      // 1a. Cards collected from Discard Pile into a player's hand
      const curDiscardIds = new Set((state.discardPile || []).map((c) => c.id));
      const curDeckIncreased = (state.deckCount ?? 0) > (prev.deckCount ?? 0);
      const takenFromDiscard = !curDeckIncreased
        ? (prev.discardPile || []).filter((c) => !curDiscardIds.has(c.id) && !curStableMap[c.id])
        : [];
      const takenDiscardIds = new Set(takenFromDiscard.map((c) => c.id));
      if (takenFromDiscard.length > 0 && !curPick) {
        const collectorPid =
          state.playerOrder?.find((pid) => {
            const pCnt = state.players?.[pid]?.handCount ?? state.players?.[pid]?.hand?.length ?? 0;
            const prevCnt = prev.players?.[pid]?.handCount ?? prev.players?.[pid]?.hand?.length ?? 0;
            return pCnt > prevCnt;
          }) ||
          (prev.activeEffect || prev.pendingEffect)?.playerId ||
          (state.activeEffect || state.pendingEffect)?.playerId ||
          state.currentPlayer;
        const from = getDiscardCenter();
        const to = collectorPid === effectivePid ? getHandCenter() : getStableCenter(collectorPid);
        takenFromDiscard.forEach((takenCard, idx) => {
          if (from && to) {
            scheduleAnim(() => {
              ov.launchFlight(from, to, takenCard, 'draw');
              ov.burstParticles(to.x, to.y, 'steal', 16);
              SoundEngine.playSfx('draw');
            }, idx * 140);
          }
          if (idx === 0 && takenCard.id !== lastSpotlightIdRef.current) {
            lastSpotlightIdRef.current = takenCard.id;
            justSpotlightedId = takenCard.id;
            ov.launchCardSpotlight(takenCard, state.players?.[collectorPid]?.name || '');
          }
        });
      }

      // 1b. Draw / collect from Deck or Nursery -> fly from deck to hand (self & opponents)
      const prevEffForDraw = prev.activeEffect || prev.pendingEffect;
      const deckOrNurseryShrank =
        (state.deckCount ?? 0) < (prev.deckCount ?? 0) ||
        (state.nurseryCount ?? 0) < (prev.nurseryCount ?? 0);
      const fromDeckPickEffect = (pid) =>
        prevEffForDraw?.playerId === pid &&
        ['look_top_keep_one', 'discard_look_top_three_keep_one', 'search_deck_pick', 'take_one_from_list', 'take_from_nursery'].includes(prevEffForDraw?.type);

      const prevHand = prev.players?.[effectivePid]?.hand || [];
      const curHand = state.players?.[effectivePid]?.hand || [];
      if (curHand.length > prevHand.length && !curPick && (deckOrNurseryShrank || fromDeckPickEffect(effectivePid))) {
        const addedList = curHand.filter(
          (c) => !prevHand.some((p) => p.id === c.id) && !takenDiscardIds.has(c.id) && prevStableMap[c.id]?.pid !== effectivePid
        );
        const from = getDeckCenter();
        const to = getHandCenter();
        if (from && to && addedList.length > 0) {
          addedList.forEach((added, idx) => {
            scheduleAnim(() => {
              ov.launchFlight(from, to, added, 'draw');
              ov.burstParticles(to.x, to.y, 'magic', 10);
              SoundEngine.playSfx('draw');
            }, idx * 120);
          });
        }
      }
      // Opponents drawing / collecting from deck or nursery
      (state.playerOrder || []).forEach((pid) => {
        if (pid === effectivePid) return;
        const prevCnt = prev.players?.[pid]?.handCount ?? prev.players?.[pid]?.hand?.length ?? 0;
        const curCnt = state.players?.[pid]?.handCount ?? state.players?.[pid]?.hand?.length ?? 0;
        const returnedOwn = Object.entries(prevStableMap).some(([cid, was]) => was.pid === pid && !curStableMap[cid] && newLogs.includes('return'));
        if (curCnt > prevCnt && !returnedOwn && (deckOrNurseryShrank || fromDeckPickEffect(pid)) && takenFromDiscard.length === 0) {
          const from = getDeckCenter();
          const to = getStableCenter(pid);
          if (from && to) {
            ov.launchFlight(from, to, { id: `deck-${pid}`, name: 'Card', emoji: '🃏' }, 'draw');
            ov.burstParticles(to.x, to.y, 'magic', 10);
            SoundEngine.playSfx('draw');
          }
        }
      });

      // 0b. Sequential Effect Events (live DOM measurement at each step — zero premature vanish/jump)
      const handledCardIds = new Set();
      const spunSourceKeys = new Set();
      if (incomingEvents.length > 0) {
        lastEffectSeqRef.current = incomingEvents[incomingEvents.length - 1].seq;

        let timelineCursor = justSpotlightedId ? 340 : 0;
        let maxFinishDelay = 0;
        let lastBatchEndToken = null;

        incomingEvents.forEach((ev) => {
          const tokens = batchTokensBySeqRef.current.get(ev.seq);
          batchTokensBySeqRef.current.delete(ev.seq);
          const evToken = tokens?.evToken || null;
          if (tokens?.batchEndToken) lastBatchEndToken = tokens.batchEndToken;

          const st = ARROW_STYLES[ev.kind] || ARROW_STYLES.spell;
          const label = ev.label || st.label;
          const color = st.color;
          const particleTheme = st.particle;
          const srcCard = ev.sourceCard || null;
          const srcPid = ev.sourcePlayerId || ev.actorId;
          const tgtPid = ev.targetPlayerId;
          const tgtCid = ev.targetCardId;
          if (tgtCid) handledCardIds.add(tgtCid);

          const srcKey = `${srcCard?.id || srcCard?.name || srcPid || 'src'}:${srcPid}`;
          const canActivate = isAnimEnabled(animSettings, 'cardActivateSpotlight') && !!srcCard;
          const isSelfSacrifice = ev.kind === 'sacrifice' && srcCard?.id && tgtCid && srcCard.id === tgtCid;
          const hasTarget = ev.kind !== 'activate' && !isSelfSacrifice && (!!tgtCid || (!!tgtPid && tgtPid !== srcPid));
          const isShatterKind = ev.kind === 'destroy' || ev.kind === 'remove_from_game' || ev.kind === 'sacrifice';

          // Step 1: Source card activation spin (once per source card in chain)
          if (canActivate && !spunSourceKeys.has(srcKey)) {
            spunSourceKeys.add(srcKey);
            if (srcCard.id) lastFieldSpinKeyRef.current = `${srcCard.id}:${ev.kind}:${ev.seq}`;
            const activateDelay = timelineCursor;
            scheduleAnim(() => {
              const liveSrcRect = getSourceRect(srcCard, srcPid);
              if (liveSrcRect) {
                ov.launchFieldSpin(liveSrcRect, srcCard, { color, badge: label, particleTheme });
                SoundEngine.playSfx('activate');
              }
            }, activateDelay);
            timelineCursor += 720;
          }

          // Step 2: Scroll to target & launch curved arrow
          const arrowDelay = timelineCursor;
          const arrowTravelMs = hasTarget && isAnimEnabled(animSettings, 'targetingArrow') ? 740 : 0;
          const impactDelay = arrowDelay + arrowTravelMs;

          if (hasTarget) {
            scheduleAnim(() => {
              scheduleScrollTo(getLiveCardRect(tgtCid, tgtPid) || getStableEl(tgtPid)?.getBoundingClientRect(), 0);
            }, Math.max(0, arrowDelay - 150));
            scheduleAnim(() => {
              const srcCenter = getRectCenter(getSourceRect(srcCard, srcPid)) || getStableCenter(srcPid);
              const tgtCenter = (tgtCid ? getRectCenter(getLiveCardRect(tgtCid, tgtPid)) : null) || getStableCenter(tgtPid);
              if (srcCenter && tgtCenter && (Math.hypot(tgtCenter.x - srcCenter.x, tgtCenter.y - srcCenter.y) > 12 || tgtPid !== srcPid)) {
                ov.launchArrow(srcCenter, tgtCenter, color, label);
                scheduleScrollTo(getLiveCardRect(tgtCid, tgtPid) || getStableEl(tgtPid)?.getBoundingClientRect(), 600);
              }
            }, arrowDelay);
          }

          // Step 3: Target impact (windup + shatter, or steal/return flight)
          scheduleAnim(() => {
            const liveTgtRect = (tgtCid ? getLiveCardRect(tgtCid, tgtPid) : null) || getStableEl(tgtPid)?.getBoundingClientRect();
            const liveTgtCenter = getRectCenter(liveTgtRect) || getStableCenter(tgtPid);
            const liveDestCenter = ev.kind === 'steal'
              ? getStableCenter(ev.actorId)
              : ev.kind === 'return'
                ? (tgtPid === effectivePid ? getHandCenter() : getStableCenter(tgtPid))
                : null;

            // Release the held/hidden card right at impact time so it vanishes/moves into shatter or flight
            if (evToken) releaseHoldToken(evToken);

            if (isShatterKind) {
              if (liveTgtRect) {
                const windupMs = hasTarget ? 280 : 420;
                ov.launchShatter(liveTgtRect, ev.targetCard || { name: 'Card', emoji: '🦄' }, ev.kind === 'sacrifice' ? 'sacrifice' : 'destroy', { windupMs });
                scheduleAnim(() => {
                  ov.triggerShake(0.95);
                  SoundEngine.playSfx('destroy');
                }, windupMs);
              }
            } else if (ev.kind === 'steal') {
              if (liveTgtCenter && liveDestCenter) ov.launchFlight(liveTgtCenter, liveDestCenter, ev.targetCard, 'enter');
              if (liveTgtCenter) ov.burstParticles(liveTgtCenter.x, liveTgtCenter.y, 'steal', 18);
              if (liveDestCenter) ov.burstParticles(liveDestCenter.x, liveDestCenter.y, 'steal', 16);
              SoundEngine.playSfx('steal');
            } else if (ev.kind === 'return') {
              if (liveTgtCenter && liveDestCenter) ov.launchFlight(liveTgtCenter, liveDestCenter, ev.targetCard, 'return');
              if (liveTgtCenter) ov.burstParticles(liveTgtCenter.x, liveTgtCenter.y, 'magic', 16);
              SoundEngine.playSfx('return');
            } else if (ev.kind !== 'activate') {
              if (liveTgtCenter) ov.burstParticles(liveTgtCenter.x, liveTgtCenter.y, particleTheme, 20);
              ov.triggerShake(0.75);
              SoundEngine.playSfx('magic');
            }
          }, impactDelay);

          // Advance sequential cursor so subsequent targets / triggers wait cleanly
          const stepSettleMs = isShatterKind ? 900 : (ev.kind === 'activate' ? 120 : 560);
          timelineCursor = impactDelay + stepSettleMs;
          maxFinishDelay = Math.max(maxFinishDelay, impactDelay + (isShatterKind ? 1100 : 640));
        });

        if (lastBatchEndToken) {
          scheduleAnim(() => {
            releaseHoldToken(lastBatchEndToken);
            const activeEl = getStableEl(state.currentPlayer || effectivePid);
            if (activeEl) scheduleScrollTo(activeEl.getBoundingClientRect(), 0);
          }, maxFinishDelay);
        }
      } else if (magicPlayed) {
        const lp = state.lastPlayed;
        const magicToken = magicBatchTokensRef.current.get(lp.ts);
        magicBatchTokensRef.current.delete(lp.ts);
        const eff = state.activeEffect || state.pendingEffect;
        const hasPendingArrow = !!(eff?.targetPlayerId && eff.targetPlayerId !== (eff.playerId || lp.playerId));
        if (lp.card && isAnimEnabled(animSettings, 'cardActivateSpotlight')) {
          const r = getSourceRect(lp.card, lp.playerId);
          if (r) {
            ov.launchFieldSpin(r, lp.card, { color: '#ffe066', badge: '✨ ACTIVATE' });
            SoundEngine.playSfx('activate');
          }
        }
        if (magicToken) {
          scheduleAnim(() => releaseHoldToken(magicToken), hasPendingArrow ? 1450 : 950);
        }
      }

      // Hand → discard tear: opponent hands are hidden, but handCount and the
      // public discard pile are not — discard grew AND one hand shrank by that
      // many, so those cards were discarded and EVERY client shatters them.
      const discardGrew = (state.discardPile || []).length - (prev.discardPile || []).length;
      if (discardGrew > 0 && !curPick && state.phase !== 'game_over' && !state.winner) {
        const handCnt = (p) => p?.handCount ?? (p?.hand || []).length;
        let discPid = null; let discDrop = 0;
        (state.playerOrder || Object.keys(state.players || {})).forEach((pid) => {
          const drop = handCnt(prev.players?.[pid]) - handCnt(state.players?.[pid]);
          if (drop > discDrop) { discPid = pid; discDrop = drop; }
        });
        if (discPid) {
          const prevDiscardIds = new Set((prev.discardPile || []).map((c) => c.id));
          // The Neighed card is torn apart by its own chip sequence — never by the hand→discard tear.
          const playedIds = new Set([state.lastPlayed?.card?.id, state.pendingCard?.id, state.lastNeigh?.card?.id, prev.pendingCard?.id, neighSuccessNew ? state.lastNeighSuccess?.cardId : null].filter(Boolean));
          const torn = (state.discardPile || [])
            .filter((c) => !handledCardIds.has(c.id) && !playedIds.has(c.id) && !prevStableMap[c.id] && !prevDiscardIds.has(c.id))
            .slice(0, Math.min(discardGrew, discDrop, 3));
          torn.forEach((c, idx) => {
            handledCardIds.add(c.id);
            scheduleAnim(() => {
              const rect = cardRectsRef.current[c.id] || getLiveCardRect(c.id, discPid)
                || getStableEl(discPid)?.getBoundingClientRect() || stableFallbackRect(discPid);
              if (!rect) return;
              ov.launchShatter(rect, c, 'discard');
              scheduleAnim(() => {
                ov.triggerShake(0.55);
                SoundEngine.playSfx('destroy');
              }, 480);
            }, idx * 320);
          });
        }
      }

      // Moved / Stolen between stables (fallback for un-evented moves like temp-steal return)
      Object.entries(curStableMap).forEach(([cid, cur]) => {
        if (handledCardIds.has(cid)) return;
        const was = prevStableMap[cid];
        if (was && was.pid !== cur.pid) {
          const from = getRectCenter(cardRectsRef.current[cid]) || getStableCenter(was.pid);
          const to = getStableCenter(cur.pid);
          if (from && to) {
            ov.launchArrow(from, to, ARROW_STYLES.steal.color, ARROW_STYLES.steal.label);
            scheduleScrollTo(getStableEl(cur.pid)?.getBoundingClientRect(), 600);
            scheduleAnim(() => {
              ov.burstParticles(to.x, to.y, 'steal', 18);
              SoundEngine.playSfx('steal');
            }, 720);
          }
        } else if (!was) {
          const cameFromDiscard = (prev.discardPile || []).some((c) => c.id === cid) || (state.discardCount ?? 0) < (prev.discardCount ?? 0);
          const cameFromDeckOrNursery = (state.deckCount ?? 0) < (prev.deckCount ?? 0) || (state.nurseryCount ?? 0) < (prev.nurseryCount ?? 0);
          const to = getStableCenter(cur.pid);
          let from = getRectCenter(cardRectsRef.current[cid])
            || (cameFromDiscard ? getDiscardCenter() : null)
            || (cameFromDeckOrNursery ? getDeckCenter() : null)
            || (cur.pid === effectivePid ? getHandCenter() : getDeckCenter());
          if (from && to && Math.hypot(to.x - from.x, to.y - from.y) < 20) {
            from = { x: to.x, y: Math.max(40, to.y - 90) };
          }
          if (from && to) {
            ov.launchFlight(from, to, cur.card, 'enter');
            ov.burstParticles(to.x, to.y, 'magic', 16);
            SoundEngine.playSfx('place');
          }
          if (cur.card && !isNeighCard(cur.card) && cur.card.id !== lastSpotlightIdRef.current) {
            const isPlayed = newLogs.includes('plays ') || newLogs.includes('played') || newLogs.includes('casts');
            lastSpotlightIdRef.current = cur.card.id;
            justSpotlightedId = cur.card.id;
            ov.launchCardSpotlight(cur.card, state.players?.[cur.pid]?.name || '');
            if (isPlayed) {
              SoundEngine.playSfx('activate');
            } else {
              // Card was brought into the stable by an effect (deck/discard/nursery/hand)
              scheduleAnim(() => {
                const liveR = getLiveCardRect(cid, cur.pid);
                if (liveR) ov.launchFieldSpin(liveR, cur.card, { color: '#4fffa0', badge: '✨ ENTER STABLE' });
              }, 300);
            }
          }
        }
      });

      // Left stable (fallback when no effectEvent handled this card)
      Object.entries(prevStableMap).forEach(([cid, was]) => {
        if (curStableMap[cid] || handledCardIds.has(cid)) return;
        const ownerHand = state.players?.[was.pid]?.hand || [];
        const returnedToHand = ownerHand.some((c) => c.id === cid) || newLogs.includes('return') || newLogs.includes('hand');
        if (returnedToHand) {
          const from = getRectCenter(cardRectsRef.current[cid]) || getStableCenter(was.pid);
          const to = was.pid === effectivePid ? getHandCenter() : getStableCenter(was.pid);
          if (from && to) { ov.launchFlight(from, to, was.card, 'return'); SoundEngine.playSfx('return'); }
        } else {
          const rect = cardRectsRef.current[cid] || getStableEl(was.pid)?.getBoundingClientRect();
          if (rect) {
            const isSac = newLogs.includes('sacrific');
            ov.launchShatter(rect, was.card, isSac ? 'sacrifice' : 'destroy');
            scheduleAnim(() => {
              ov.triggerShake(0.95);
              SoundEngine.playSfx('destroy');
            }, 480);
          }
        }
      });

      // (3. Neigh clash runs at the top of this effect — see neighLead.)

      // 4. Spell / Effect targeting another player + Field card activation spin (skip un-activated offer/choice menus)
      const eff = state.activeEffect || state.pendingEffect;
      const prevEff = prev.activeEffect || prev.pendingEffect;
      if (eff && !NON_ACTIVATED_EFFECT_TYPES.has(eff.type) && (
        !prevEff ||
        eff.type !== prevEff.type ||
        eff.playerId !== prevEff.playerId ||
        eff.sourceCardId !== prevEff.sourceCardId ||
        eff.source !== prevEff.source
      )) {
        const effPid = eff.playerId || state.currentPlayer;
        const srcCid = eff.sourceCardId || null;
        let spinEntry = srcCid ? (curStableMap[srcCid] || prevStableMap[srcCid]) : null;
        if (!spinEntry && eff.sourceCard) {
          spinEntry = { pid: effPid, card: eff.sourceCard };
        }
        if (!spinEntry && eff.source) {
          const found = (state.players?.[effPid]?.stable || prev.players?.[effPid]?.stable || []).find(c => c.name === eff.source);
          if (found) spinEntry = { pid: effPid, card: found };
        }

        const spinKey = spinEntry?.card ? `${spinEntry.card.id || spinEntry.card.name}:${eff.type}:${state.log?.length || 0}` : null;
        const shouldSpin = !!(
          spinEntry?.card &&
          spinEntry.card.id !== justSpotlightedId &&
          !magicPlayed &&
          !spunSourceKeys.has(`${spinEntry.card.id || spinEntry.card.name}:${effPid}`) &&
          (prevStableMap[spinEntry.card.id] || eff.fromBeginning || state.phase === 'beginning' || eff.sourceCard) &&
          spinKey &&
          lastFieldSpinKeyRef.current !== spinKey
        );

        let spinRect = null;
        if (shouldSpin) {
          lastFieldSpinKeyRef.current = spinKey;
          spinRect = getSourceRect(spinEntry.card, spinEntry.pid || effPid);
          const spinCard = spinEntry.card; const spinPid = spinEntry.pid || effPid;
          scheduleAnim(() => {
            ov.launchFieldSpin(getSourceRect(spinCard, spinPid) || spinRect, spinCard, { color: '#ffe066', badge: '✨ ACTIVATE' });
            SoundEngine.playSfx('activate');
          }, 0);
        }

        const tgt = eff.targetPlayerId;
        const src = eff.playerId || state.currentPlayer;
        if (tgt && src && tgt !== src && incomingEvents.length === 0) {
          const from = getRectCenter(spinRect || getSourceRect(spinEntry?.card, src)) || getStableCenter(src);
          const to = getStableCenter(tgt);
          if (from && to) {
            const arrowDelay = (shouldSpin || magicPlayed) && isAnimEnabled(animSettings, 'cardActivateSpotlight') ? 740 : 0;
            scheduleAnim(() => {
              ov.launchArrow(from, to, ARROW_STYLES.spell.color, ARROW_STYLES.spell.label);
              scheduleScrollTo(getStableEl(tgt)?.getBoundingClientRect(), 600);
            }, arrowDelay);
            scheduleAnim(() => {
              ov.triggerShake(0.75);
              ov.burstParticles(to.x, to.y, 'magic', 20);
              SoundEngine.playSfx('magic');
            }, arrowDelay + 720);
          }
        }
      }

      // 4b. Auto-resolved MANDATORY beginning-of-turn stable card activations (never optional cards!)
      if ((state.phase === 'beginning' || prev.phase === 'beginning') && newLogs && !state.activeEffect && !state.pendingEffect) {
        const curP = state.players?.[state.currentPlayer];
        const autoTrig = (curP?.stable || []).find(c =>
          c.effect?.trigger === 'beginning' &&
          !c.effect?.optional &&
          prevStableMap[c.id] &&
          newLogs.includes((c.name || '').toLowerCase())
        );
        if (autoTrig) {
          const spinKey = `${autoTrig.id}:auto:${state.log?.length || 0}`;
          if (lastFieldSpinKeyRef.current !== spinKey) {
            lastFieldSpinKeyRef.current = spinKey;
            const rect = getSourceRect(autoTrig, state.currentPlayer);
            ov.launchFieldSpin(rect, autoTrig, { color: '#ffe066', badge: '✨ ACTIVATE' });
            SoundEngine.playSfx('activate');
          }
        }
      }

      // 5. Winner fireworks
      if (state.winner && !prev.winner && typeof window !== 'undefined') {
        const w = window.innerWidth || 1000;
        const h = window.innerHeight || 700;
        SoundEngine.playSfx('win');
        ov.burstParticles(w * 0.5, h * 0.35, 'victory', 34);
        setTimeout(() => ov.burstParticles(w * 0.28, h * 0.45, 'victory', 28), 260);
        setTimeout(() => ov.burstParticles(w * 0.72, h * 0.45, 'victory', 28), 520);
      }

      // 6. Turn transition banner + sound
      if (!state.winner && state.currentPlayer && (state.currentPlayer !== prev.currentPlayer || (prev.phase === 'end' && state.phase !== 'end'))) {
        const isMine = state.currentPlayer === effectivePid;
        const turnName = state.players?.[state.currentPlayer]?.name || 'Player';
        ov.launchTurnBanner(turnName, isMine);
        if (isMine) SoundEngine.playSfx('turn');
      }
    }

    prevStateRef.current = state;
    let rafId = null;
    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(() => {
        try {
          const nextRects = {};
          document.querySelectorAll('.game-board-main [data-card-id], .hand-grid [data-card-id]').forEach((el) => {
            const id = el.getAttribute('data-card-id');
            if (id) nextRects[id] = el.getBoundingClientRect();
          });
          cardRectsRef.current = nextRects;
        } catch {}
      });
    }
    return () => { if (rafId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId); };
  }, [state, effectivePid]);

  const isNeighCardDisplay = (c) => c?.effect?.type === 'neigh' || c?.effect?.type === 'neigh_remove_from_game';
  const displayDiscardTop = visualHold.discardOverride ? visualHold.discardOverride.top : state.discardTop;
  const displayDiscardCount = visualHold.discardOverride ? visualHold.discardOverride.count : state.discardCount;
  const getDisplayPlayer = (pid) => {
    const p = state.players[pid];
    if (!p) return p;
    const hiddenSet = new Set((visualHold.hiddenInStable[pid] || []).map((x) => x.cardId));
    const heldList = (visualHold.heldInStable[pid] || []).map((x) => x.card);
    const baseStable = (p.stable || []).filter((c) => !hiddenSet.has(c.id));
    const existingIds = new Set(baseStable.map((c) => c.id));
    return { ...p, stable: [...baseStable, ...heldList.filter((c) => !existingIds.has(c.id))] };
  };
  // Transient "the Neigh won" state: keeps the Activating chip on the caster's board
  // while its card face tears apart, instead of silently deleting it. Set from the
  // server's `lastNeighSuccess` cue, because an unanswered Neigh can open and close
  // between two broadcasts (no counter-Neigh to react, Yay, Elusive Oceloticorn…).
  const [castBoom, setCastBoom] = useState(null);
  const [castTearingPid, setCastTearingPid] = useState(null);
  const castBoomTimerRef = useRef(null);
  const getHeldCardIdsFor = (pid) => {
    const list = visualHold.heldInStable[pid] || [];
    return list.length ? new Set(list.map((x) => x.card.id)) : null;
  };
  const getCastingCardFor = (pid) => {
    // When a Neigh succeeds the pending card is already gone from `state`, but the
    // Activating chip stays mounted for one last beat so it can visibly explode.
    if (castBoom && castBoom.pid === pid) return castBoom.card;
    if (visualHold.castCardByPid[pid]?.card) return visualHold.castCardByPid[pid].card;
    // A played card is "activating" from the moment it hits the table until the Neigh
    // window settles — including the very first plain Neigh vote. Show the gold chip on
    // the caster's own board for EVERYONE (not just the caster), so the whole table can
    // see who played what and that it is still waiting to be Neighed. Once a Neigh lands
    // the same chip turns red and is bound in chains; a counter-Neigh frees it again.
    if ((state.neighWindow || state.superNeighWindow) && state.pendingCardPlayerId === pid && state.pendingCard && !isNeighCardDisplay(state.pendingCard)) {
      return state.pendingCard;
    }
    return null;
  };
  // Odd chain length = the top Neigh is pointed AT the pending card → it sits bound in
  // red chains; a counter-Neigh (even) frees it, and the chains visibly snap off once.
  const rawCastBlocked = !!(state.superNeighWindow && ((state.neighChainLength || 1) % 2) === 1);
  const castBlocked = (rawCastBlocked && !neighArrowInFlight) || (castBoom?.stage === 'chained');
  const castBlockedPrevRef = useRef(false);
  const [unchainFxPid, setUnchainFxPid] = useState(null);
  useEffect(() => {
    const was = castBlockedPrevRef.current;
    castBlockedPrevRef.current = castBlocked;
    if (was && !castBlocked && (state.neighWindow || state.superNeighWindow) && state.pendingCardPlayerId) {
      setUnchainFxPid(state.pendingCardPlayerId);
      SoundEngine.playSfx('activate');
      const t = setTimeout(() => setUnchainFxPid(null), 1100);
      return () => clearTimeout(t);
    }
  }, [castBlocked, state.neighWindow, state.superNeighWindow, state.pendingCardPlayerId]);

  // The server announces every Neigh that actually STOOD (odd chain) via
  // `lastNeighSuccess`. Sequential order when a new Neigh arrow lands:
  //   1. 'incoming' (gold Activating while Neigh card spins + arrow flies)
  //   2. 'chained'  (at impactDelay: red + ⛓️⛓️⛓️ chains lock the card)
  //   3. 'exploding'(620ms later: 💥 Neighed! + shatter tear apart)
  //   4. Follow-up pendingEffect (discard/destroy prompts) released after shatter completes.
  const lastNeighSuccessSeenRef = useRef(undefined);
  useLayoutEffect(() => {
    const ev = state.lastNeighSuccess;
    const seq = ev?.seq || null;
    if (lastNeighSuccessSeenRef.current === undefined) { lastNeighSuccessSeenRef.current = seq; return; }
    if (!seq || seq === lastNeighSuccessSeenRef.current) return;
    lastNeighSuccessSeenRef.current = seq;
    if (!ev.card || !ev.ownerPid) return;
    if (state.phase === 'waiting' || state.winner) return;

    neighStageTimersRef.current.forEach(clearTimeout);
    neighStageTimersRef.current = [];
    clearTimeout(neighHoldTimerRef.current);

    const prev = prevStateRef.current;
    const neighActor = state.superNeighPlayerId || (state.lastNeigh?.ts && state.lastNeigh.ts !== prev?.lastNeigh?.ts ? state.lastNeigh.playerId : null);
    const hasNewArrow = !!(prev && neighActor && (neighActor !== prev.superNeighPlayerId || (state.lastNeigh?.ts && state.lastNeigh.ts !== prev.lastNeigh?.ts)));

    if (!hasNewArrow) {
      // Chains were already on from superNeighWindow (or synthetic state): explode now.
      setCastBoom({ pid: ev.ownerPid, card: ev.card, key: seq, stage: 'exploding' });
      if (state.pendingEffect && !state.neighWindow && !state.superNeighWindow) {
        setNeighPendingHold(true);
        neighHoldTimerRef.current = setTimeout(() => setNeighPendingHold(false), 1400);
      }
      return;
    }

    const neighCard = state.superNeighCard || state.lastNeigh?.card || (state.lastNeigh?.cardName ? { id: null, name: state.lastNeigh.cardName, emoji: '🙅', type: 'instant' } : null);
    const hasSpin = !!(isAnimEnabled(animSettings, 'cardActivateSpotlight') && neighCard);
    const hasArrow = !!isAnimEnabled(animSettings, 'targetingArrow');
    const impactDelay = (hasSpin ? 620 : 0) + (hasArrow ? 720 : 0);
    const boomDelay = impactDelay + 620;

    setCastBoom({ pid: ev.ownerPid, card: ev.card, key: seq, stage: impactDelay > 0 ? 'incoming' : 'chained' });
    if (state.pendingEffect && !state.neighWindow && !state.superNeighWindow) {
      setNeighPendingHold(true);
    }

    if (impactDelay > 0) {
      neighStageTimersRef.current.push(setTimeout(() => {
        setCastBoom((cb) => (cb && cb.key === seq ? { ...cb, stage: 'chained' } : cb));
      }, impactDelay));
    }
    neighStageTimersRef.current.push(setTimeout(() => {
      setCastBoom((cb) => (cb && cb.key === seq ? { ...cb, stage: 'exploding' } : cb));
    }, boomDelay));
    neighHoldTimerRef.current = setTimeout(() => {
      setNeighPendingHold(false);
    }, boomDelay + 1400);
  }, [state.lastNeighSuccess?.seq]);

  // Once stage reaches 'exploding', puff the card face up then tear it in half.
  useLayoutEffect(() => {
    if (!castBoom || castBoom.stage !== 'exploding') return;
    const ov = animOverlayRef.current;
    const faceEl = typeof document !== 'undefined'
      ? document.querySelector(`[data-cast-for="${castBoom.pid}"] .cast-card-face`)
      : null;
    const rect = faceEl?.getBoundingClientRect() || cardRectsRef.current[castBoom.card?.id] || null;
    const windupMs = 480;
    if (ov && rect) {
      const started = ov.launchShatter(rect, castBoom.card, 'destroy', { windupMs });
      if (started) {
        setCastTearingPid(castBoom.pid);
        const shakeT = setTimeout(() => {
          ov.triggerShake(1.15);
          SoundEngine.playSfx('destroy');
        }, windupMs);
        clearTimeout(castBoomTimerRef.current);
        castBoomTimerRef.current = setTimeout(() => { setCastBoom(null); setCastTearingPid(null); }, windupMs + 1100);
        return () => { clearTimeout(shakeT); clearTimeout(castBoomTimerRef.current); };
      }
    }
    clearTimeout(castBoomTimerRef.current);
    castBoomTimerRef.current = setTimeout(() => { setCastBoom(null); setCastTearingPid(null); }, 1500);
    return () => clearTimeout(castBoomTimerRef.current);
  }, [castBoom?.key, castBoom?.stage]);
  useEffect(() => () => {
    clearTimeout(castBoomTimerRef.current);
    clearTimeout(neighHoldTimerRef.current);
    neighStageTimersRef.current.forEach(clearTimeout);
  }, []);

  const runTestEffects = () => {
    const ov = animOverlayRef.current;
    if (!ov || typeof window === 'undefined') return;
    const w = window.innerWidth || 1000;
    const h = window.innerHeight || 700;
    ov.launchArrow({ x: w * 0.25, y: h * 0.7 }, { x: w * 0.65, y: h * 0.3 }, '#ffe066', '✨ SPELL!');
    SoundEngine.playSfx('magic');
    setTimeout(() => {
      ov.triggerShake(1.0);
      ov.burstParticles(w * 0.65, h * 0.3, 'magic', 26);
    }, 320);
  };

  // Which stable PANEL the current prompt suggests for pid (purple pulse). Shared by
  // the Stable `highlight` prop and the idle per-card suggestion layer below, so a
  // panel can never glow without its cards being evaluated and vice versa.
  const panelSuggested = (pid) => pid === effectivePid ? (
    needsSacrifice || (!!pendingPlayerPick && pendingPlayerPick.pids.has(effectivePid)) || ((pendingEffect?.type==='destroy_upgrade_or_sacrifice_downgrade' || pendingEffect?.type==='move_unicorn_to_deck_draw') && pendingEffect?.playerId===effectivePid) || (pendingEffect?.type==='beginning_destroy_end_turn' && pendingEffect?.playerId===effectivePid && panelTypeOk(effectivePid)) || (pendingEffect?.type==='move_upgrade_or_downgrade_between_stables' && !moveUpgState && pendingEffect?.playerId===effectivePid) || (pendingEffect?.type==='move_own_unicorn_steal_unicorn' && !swapState && pendingEffect?.playerId===effectivePid) || (pendingEffect?.type==='move_unicorn_any_stable_not_own' && !dominatrixState && pendingEffect?.playerId===effectivePid) || (['move_downgrade_to_opponent','move_downgrade_steal_upgrade','move_own_card_pull_from_that_player','move_own_unicorn_to_opponent'].includes(pendingEffect?.type) && !downgradeMoveState && pendingEffect?.playerId===effectivePid) || (pendingEffect?.type==='move_upgrade_steal_upgrade' && !swapState && pendingEffect?.playerId===effectivePid) || (pendingEffect?.type==='mafia_sac_or_destroy' && choiceStep && pendingEffect?.playerId===effectivePid) || (pendingEffect?.type==='return_one_each_stable' && pendingEffect?.remaining?.includes(effectivePid))
  ) : (
    targetMode==='stable' || (needsStableClick && pendingEffect?.type!=='move_unicorn_to_deck_draw' && panelTypeOk(pid)) || (needsDestroyStep && panelTypeOk(pid)) ||
    (['steal_downgrade','steal_baby','beginning_destroy_end_turn','may_destroy_optional',
     'all_may_destroy_unicorn','choose_destroy','choose_steal',
     'destroy_upgrade_or_sacrifice_downgrade',
     'move_self_steal_and_draw'].includes(pendingEffect?.type) && panelTypeOk(pid)) ||
    (pendingEffect?.type==='move_upgrade_or_downgrade_between_stables' && !moveUpgState) ||
    (pendingEffect?.type==='move_self_steal_and_draw' && pid===tgtPid) ||
    (pendingEffect?.type==='move_self_steal_unicorn' && pid===tgtPid) ||
    (pendingEffect?.type==='move_self_steal_unicorn' && pendingEffect.playerId===effectivePid && !tgtPid && (getDisplayPlayer(pid).stable||[]).some(c=>isUnicornCard(c))) ||
    (!!pendingPlayerPick && pendingPlayerPick.pids.has(pid)) ||
    (pendingEffect?.type==='move_downgrade_steal_upgrade' && pid===downgradeMoveState?.targetPlayerId) ||
    (pendingEffect?.type==='move_own_unicorn_steal_unicorn' && !!swapState) ||
    (pendingEffect?.type==='move_unicorn_any_stable_not_own' && !dominatrixState) ||
    (pendingEffect?.type==='return_one_each_stable' && pendingEffect?.remaining?.includes(pid))
  );

  // ─── R39 standard: the suggestion layer is LIVE whenever a target prompt is open,
  // not only mid-drag. Same per-card validity rules as the drop path (dragCardOk), so
  // the cards that pulse purple are EXACTLY the ones a drop would accept; the rest dim.
  const suggestIds = (() => {
    if (drag) return null;
    let d = null;
    if (!pendingEffect && targetMode === 'stable' && selCardId) {
      // Click-to-target a card from hand: the selected card's own target rules
      const hc = (me?.hand || []).find(c => c.id === selCardId);
      if (hc) d = { from:'hand', card:hc, validPids:new Set(state.playerOrder.filter(p => p!==effectivePid)), pickNoCards:false };
    } else if (pendingEffect && isMyEffect) {
      const pids = new Set(state.playerOrder.filter(p => panelSuggested(p)));
      if (!pids.size) return null;
      d = { from:'effect', card:null, validPids:pids,
        pickNoCards: !!(pendingPlayerPick && pendingPlayerPick.noCards && !needsStableClick && !needsSacrifice && !needsDestroyStep) };
    }
    if (!d) return null;
    const dd = { ...d, glowMode:'card' };
    const ids = state.playerOrder.flatMap(pid =>
      ((getDisplayPlayer(pid) || {}).stable || []).filter(c => dragCardOk(dd, pid, c)).map(c => c.id));
    return ids.length ? new Set(ids) : null;
  })();
  // While the card-suggestion layer is live, non-matching cards fade back — same as mid-drag.
  const suggestDim = !!suggestIds;
  // Player-pick step (the PLAYER is the target, no cards pulse): idle screens fade the
  // non-target panels exactly like a live panel drag does.
  const suggestPanelPick = !drag && !suggestIds && (
    targetMode === 'player' ||
    (!!pendingEffect && isMyEffect && !!(pendingPlayerPick && pendingPlayerPick.noCards && !needsStableClick && !needsSacrifice && !needsDestroyStep))
  );

  // Which stable CARDS light up during the current drag (per-card validity,
  // not the whole panel), and which panels glow instead (player-only targets).
  const dragCardSet = drag ? new Set(state.playerOrder.flatMap(pid =>
    ((getDisplayPlayer(pid) || {}).stable || []).filter(c => dragCardOk(drag, pid, c)).map(c => c.id))) : null;
  const dragKindFor = (pid) => !drag ? null : drag.glowMode === 'panel' ? (drag.validPids.has(pid) ? 'panel' : null)
    : drag.glowMode === 'card' ? ((drag.over?.pid === pid && !drag.over?.cid) ? 'panel' : 'card') : null;
  const dragDimFor = (pid) => !!drag && (drag.glowMode === 'card' || (drag.glowMode === 'panel' && !drag.validPids.has(pid)));

  // Own stable collapse precedence: 📌 pin (never collapses) > transient opens — a target
  // effect currently animating onto it, or a drag hovering the (you) area (these pop open
  // even a manually collapsed stable, then fall back to exactly the state they found) >
  // manual ▲/▼ > auto rules (turn / pending-on-my-stable).
  const pendingTargetsMyStable = !!pendingEffect && isMyEffect && (needsSacrifice || needsStableClick || needsDestroyStep || (!!pendingPlayerPick && pendingPlayerPick.pids.has(effectivePid)));
  const stableCollapsed = stablePinned
    ? false
    : (stableForcedOpen || (drag && drag.overMine))
      ? false
      : stableCollapsedUser !== null
        ? stableCollapsedUser
        : (!isMyTurn && !pendingTargetsMyStable);

  return (
    <div ref={boardRef} onMouseMove={handleBoardMouseMove}
      className={shakeKey > 0 ? 'screen-shake' : ''}
      onAnimationEnd={(e) => { if (e.target === e.currentTarget) setShakeKey(0); }}
      style={{ display:'flex', height:'100%', overflow:'hidden', flexDirection:'column' }}>
      <AnimationOverlay ref={animOverlayRef} settings={animSettings} boardRef={boardRef} artMap={artMap} liveTargetArrow={liveTargetArrow} />
      {justStarted && <StartIntro winCondition={state.winCondition} onDone={onIntroDone} />}
      {showAnimSettings && <AnimSettingsModal onClose={()=>setShowAnimSettings(false)} onTestBurst={runTestEffects} />}
      {recentNeigh && !superNeighWindow && (
        <div className="animate-bounce-in" style={{
          position: 'fixed', top: 56, left: '50%', transform: 'translateX(-50%)', zIndex: 9600,
          background: 'rgba(30, 16, 53, 0.95)', border: '1.5px solid #ff4fa3',
          boxShadow: '0 8px 28px rgba(255,79,163,0.45)', borderRadius: 999,
          padding: '6px 16px', fontSize: 12, fontWeight: 800, color: '#fff',
          display: 'flex', alignItems: 'center', gap: 8, pointerEvents: 'none', whiteSpace: 'nowrap',
        }}>
          <span>🙅</span>
          <span><span style={{ color: '#ff4fa3' }}>{recentNeigh.playerName}</span> played <span style={{ color: '#ffe066' }}>{recentNeigh.cardName}</span>{recentNeigh.targetCardName ? ` on ${recentNeigh.targetCardName}` : ''}!</span>
        </div>
      )}
      {showLeave && <LeaveConfirm onConfirm={onLeave} onCancel={()=>setShowLeave(false)} />}
      {zoomedCard && <CardZoom card={zoomedCard} artMap={artMap} onClose={()=>setZoomedCard(null)} />}
      {/* Danger vignette: red blotchy edge flash when someone pushes an adverse effect onto you */}
      {dangerKey > 0 && <div key={dangerKey} className="danger-vignette" onAnimationEnd={()=>setDangerKey(0)} />}
      {/* Game log overlay — toggled with the 📜 button in the toolbar */}
      {showLog && (
        <div className="log-overlay panel" style={{ position:'fixed', top:52, right:8, width:'min(430px, 94vw)', zIndex:970, display:'flex', flexDirection:'column', gap:6, padding:10, boxShadow:'0 12px 40px rgba(0,0,0,0.6)' }}>
          <div style={{ display:'flex', alignItems:'center' }}>
            <span style={{ fontSize:10, color:'var(--c-muted)', textTransform:'uppercase', letterSpacing:1 }}>Game Log</span>
            <button className="btn btn-secondary" style={{ marginLeft:'auto', fontSize:10, padding:'2px 9px' }} onClick={()=>setShowLog(false)}>✕ Close</button>
          </div>
          <GameLog log={state.log} />
        </div>
      )}
      {/* Drag ghost: the card following your finger/cursor while drag-targeting */}
      {drag && typeof document !== 'undefined' && createPortal(
        <div className={`drag-ghost${drag.over ? ' is-valid-drop' : ''}`} style={{ left: drag.x, top: drag.y }}>
          <GameCard card={drag.card} small artMap={artMap} selected />
        </div>, document.body)}
      {/* Mobile: full-screen zoomed view of a player's board with +/- controls */}
      {boardZoomPid && state.players[boardZoomPid] && typeof document !== 'undefined' && createPortal(
        <div className="board-zoom-overlay" onClick={() => setBoardZoomPid(null)}>
          <div onClick={e => e.stopPropagation()} style={{ display:'flex', flexDirection:'column', width:'100%', maxWidth:980, gap:10 }}>
            <div style={{ display:'flex', alignItems:'center', gap:8, flexWrap:'wrap' }}>
              <span style={{ fontWeight:900, fontSize:15 }}>
                {state.players[boardZoomPid].isBot && (
                  <span className={`bot-icon${state.currentPlayer === boardZoomPid ? ' bot-icon-turn' : ''}`}
                    title={state.players[boardZoomPid].autoBot ? 'Player left — a bot is playing this seat' : 'Bot'}>🤖</span>
                )}{state.players[boardZoomPid].name}&apos;s Stable
                <span style={{ marginLeft:6, fontSize:12, color:'var(--c-muted)' }}>
                  {state.players[boardZoomPid].unicornCount || 0}/{winCondition || 7} 🦄 · 🃏{state.players[boardZoomPid].handCount ?? state.players[boardZoomPid].hand?.length ?? 0}
                </span>
              </span>
              <div style={{ marginLeft:'auto', display:'flex', gap:4, alignItems:'center' }}>
                <button className="btn btn-secondary" style={{ padding:'6px 12px', fontSize:14, lineHeight:1 }}
                  onClick={() => setBoardZoomScale(boardZoomScale - 0.2)}>➖</button>
                <span style={{ fontSize:11, color:'var(--c-muted)', minWidth:42, textAlign:'center' }}>{Math.round(boardZoomScale * 100)}%</span>
                <button className="btn btn-secondary" style={{ padding:'6px 12px', fontSize:14, lineHeight:1 }}
                  onClick={() => setBoardZoomScale(boardZoomScale + 0.2)}>➕</button>
                <button className="btn btn-primary" style={{ padding:'6px 12px', fontSize:12 }} onClick={() => setBoardZoomPid(null)}>✕ Close</button>
              </div>
            </div>
            <div style={{ '--card-scale': (cardScale * boardZoomScale) }}>
              <Stable player={getDisplayPlayer(boardZoomPid)} isMe={boardZoomPid === effectivePid}
                isCurrentTurn={state.currentPlayer === boardZoomPid}
                statusBadge={null} artMap={artMap} winCondition={winCondition}
                castingCard={getCastingCardFor(boardZoomPid)} heldCardIds={getHeldCardIdsFor(boardZoomPid)}
                castBlocked={castBlocked && state.pendingCardPlayerId === boardZoomPid}
                castExploding={castBoom?.pid === boardZoomPid && castBoom?.stage === 'exploding'}
                castTearing={castTearingPid === boardZoomPid}
                castUnchain={unchainFxPid === boardZoomPid}
                highlight={panelSuggested(boardZoomPid)}
                suggestIds={suggestIds}
                suggestDim={suggestDim || (suggestPanelPick && !panelSuggested(boardZoomPid))}
                onHover={setHoverCard} onZoom={setZoomedCard}
              />
            </div>
            <div style={{ fontSize:11, color:'var(--c-muted)', textAlign:'center' }}>Tap 🔍 on any card for its full detail · tap outside to close</div>
          </div>
        </div>, document.body)}
      {showBug && (
        <BugReportModal state={state} send={send} savedCode={reportCode} onClearCode={onClearCode} selfPid={playerId} onClose={()=>{ setShowBug(false); UiRlog.ev('ui','close-bug-report'); }} />
      )}
      {showDiscardPile && (
        <DiscardPileBrowser
          pile={state.discardPile||[]}
          deckPile={state.debugInfo?.fullDeck || state.debugInfo?.deckTop || []}
          debugMode={!!debugMode}
          initialTab={showDiscardPile === 'deck' ? 'deck' : 'discard'}
          artMap={artMap}
          onZoom={c=>{ setZoomedCard(c); }}
          onClose={()=>setShowDiscardPile(false)}
        />
      )}

      {/* iPhone-style Top Push Notification Drawer (target picker, Neigh, pending effect) */}
      {(() => {
        const hasNotify = !!(
          (targetMode === 'player' && opponents.length > 1) ||
          neighWindow ||
          superNeighWindow ||
          (pendingEffect && !neighPendingHold && (isMyEffect || pendingEffect.revealToPlayerId === effectivePid))
        );
        const isSideBySide = sidebarOpen && (typeof window === 'undefined' || window.innerWidth > 700 || window.innerHeight <= 520);
        const notifyLeft = isSideBySide
          ? `calc((100vw - ${handPx}px - 24px) / 2)`
          : '50%';
        const notifyWidth = isSideBySide
          ? `min(500px, calc(100vw - ${handPx}px - 32px))`
          : 'min(540px, 94vw)';
        return (
          <>
            <div
              data-testid="notify-expand-pill"
              style={{
                position: 'fixed',
                top: 8,
                left: notifyLeft,
                transform: (hasNotify && notifyCollapsed) ? 'translate(-50%, 0)' : 'translate(-50%, -140%)',
                opacity: (hasNotify && notifyCollapsed) ? 1 : 0,
                pointerEvents: (hasNotify && notifyCollapsed) ? 'auto' : 'none',
                zIndex: 9701,
                transition: 'left 0.28s cubic-bezier(0.22, 1, 0.36, 1), transform 0.28s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.22s ease',
              }}
            >
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setNotifyCollapsed(false)}
                style={{
                  borderRadius: 999,
                  padding: '6px 16px',
                  fontSize: 12,
                  boxShadow: '0 8px 24px rgba(0,0,0,0.65), 0 0 18px rgba(180,79,255,0.45)',
                }}
              >
                🔔 Action / Notification — Click to open ▼
              </button>
            </div>
            <div
              data-testid="top-push-notify"
              style={{
                position: 'fixed',
                top: 8,
                left: notifyLeft,
                transform: (hasNotify && !notifyCollapsed) ? 'translate(-50%, 0)' : 'translate(-50%, -125%)',
                opacity: (hasNotify && !notifyCollapsed) ? 1 : 0,
                pointerEvents: (hasNotify && !notifyCollapsed) ? 'auto' : 'none',
                zIndex: 9700,
                width: notifyWidth,
                transition: 'left 0.28s cubic-bezier(0.22, 1, 0.36, 1), width 0.28s cubic-bezier(0.22, 1, 0.36, 1), transform 0.32s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.24s ease',
              }}
            >
              <div
                style={{
                  background: 'rgba(18, 9, 36, 0.94)',
                  backdropFilter: 'blur(12px)',
                  border: '1.5px solid rgba(180, 79, 255, 0.55)',
                  borderRadius: 18,
                  boxShadow: '0 16px 42px rgba(0, 0, 0, 0.72), 0 0 24px rgba(180, 79, 255, 0.22)',
                  overflow: 'hidden',
                  display: 'flex',
                  flexDirection: 'column',
                }}
              >
                {hasNotify && (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '5px 12px',
                      background: 'rgba(255,255,255,0.04)',
                      borderBottom: '1px solid rgba(255,255,255,0.08)',
                      fontSize: 10,
                      color: 'var(--c-muted)',
                    }}
                  >
                    <span style={{ fontWeight: 800, letterSpacing: 0.6, textTransform: 'uppercase' }}>🔔 Thông báo</span>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        style={{ fontSize: 10, padding: '2px 8px', lineHeight: 1.3 }}
                        onClick={() => setNotifyExpanded(e => !e)}
                        title={notifyExpanded ? 'Thu gọn chiều cao' : 'Mở rộng chiều cao'}
                      >
                        {notifyExpanded ? '⤡ Thu' : '⤢ Mở rộng'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        data-testid="notify-collapse-btn"
                        style={{ fontSize: 10, padding: '2px 8px', lineHeight: 1.3 }}
                        onClick={() => setNotifyCollapsed(true)}
                        title="Trượt lên tạm ẩn"
                      >
                        ▲ Ẩn
                      </button>
                    </div>
                  </div>
                )}
                <div
                  ref={setNotifyAnchor}
                  style={{
                    maxHeight: notifyExpanded ? '82dvh' : '64dvh',
                    overflowY: 'auto',
                    overscrollBehavior: 'contain',
                    padding: hasNotify ? '8px 10px' : 0,
                    transition: 'max-height 0.24s ease',
                  }}
                />
              </div>
            </div>
          </>
        );
      })()}

      {/* Header */}
      <div className="game-header" style={{ display:'flex', alignItems:'center', justifyContent:'space-between', flexWrap:'wrap', rowGap:6, padding:'7px 14px', background:'rgba(0,0,0,0.5)', borderBottom:'1px solid var(--c-border)', flexShrink:0 }}>
        <div style={{ display:'flex', alignItems:'center', gap:8, flexWrap:'wrap', rowGap:6 }}>
          <button className="btn btn-secondary" style={{ fontSize:11, padding:'5px 10px' }} onClick={()=>setShowLeave(true)}>← Menu</button>
          <span style={{ fontSize:18 }}>🦄</span>
          <span className="font-title game-header-title" style={{ fontSize:15, color:'var(--c-purple)' }}>Unstable Unicorns</span>
          {localMode && <span style={{ fontSize:10, background:'rgba(79,255,160,0.15)', color:'var(--c-green)', borderRadius:4, padding:'2px 6px', fontWeight:700 }}>🖥️ LOCAL</span>}
          {debugMode && <button className="btn btn-secondary" style={{ fontSize:10, padding:'3px 8px', color:'var(--c-orange)' }} onClick={()=>setShowDebug(v=>!v)}>🐛 DEBUG</button>}
          {debugMode && state.debugInfo?.deckTop?.length > 0 && (
            <button className="btn btn-secondary" style={{ fontSize:10, padding:'3px 8px', color:'var(--c-orange)', borderColor:'rgba(255,154,60,0.4)' }} onClick={()=>setShowDeckPicker(true)} title="Open full deck picker">🃏 Deck</button>
          )}
          <CardSizeControl cardScale={cardScale} setCardScale={setCardScale} compact />
          <button className="btn btn-secondary" style={{ fontSize:11, padding:'4px 9px' }} onClick={()=>setShowAnimSettings(true)} title="Animation & 8-bit Sound Settings">✨ FX</button>
          <button className="btn btn-secondary" style={{ fontSize:11, padding:'4px 8px', opacity: bgmOn ? 1 : 0.55 }} onClick={toggleBgmQuick} title={bgmOn ? 'Mute 8-bit music' : 'Play 8-bit music'}>{bgmOn ? '🎵' : '🔇'}</button>
          <button className="btn btn-secondary" style={{ fontSize:11, padding:'4px 8px', opacity: showLog ? 1 : 0.55, border: showLog ? '1.5px solid var(--c-purple)' : undefined }} onClick={()=>{ setShowLog(v=>!v); UiRlog.ev('ui','toggle-log'); }} title="Toggle game log">📜</button>
          <button className="btn btn-secondary" data-bug-report-open style={{ fontSize:11, padding:'4px 8px', color:'#ff5555' }} onClick={()=>{ setShowBug(true); UiRlog.ev('ui','open-bug-report'); }} title="Report a card problem (attaches the match log)">🐛 Report</button>
          {isPhone && (
            <button className="btn btn-secondary" style={{ fontSize:11, padding:'4px 8px' }} onClick={()=>{ if (isFullscreenActive()) { try { document.exitFullscreen?.(); } catch {} } else { requestAppFullscreen(); } }} title="Toggle fullscreen">⛶</button>
          )}
        </div>
        <div style={{ display:'flex', alignItems:'center', gap:8, flexWrap:'wrap', rowGap:6 }}>
          <div className={`deck-strip${deckStripHidden ? ' deck-strip-hidden' : ''}`} style={{display:'flex',alignItems:'center',gap:8,flexWrap:'wrap',rowGap:6}}>
            <span data-deck-badge="true" style={{ fontSize:11, color:'var(--c-muted)' }}>
              <span
                style={debugMode ? { cursor:'pointer', textDecoration:'underline dotted' } : undefined}
                onClick={debugMode ? ()=>setShowDiscardPile('deck') : undefined}
                title={debugMode ? 'Debug: Browse Pile Line & Discard Pile' : undefined}
              >📦{state.deckCount}</span>{' '}
              <span data-discard-badge="true" style={{cursor:'pointer',textDecoration:'underline dotted'}} onClick={()=>setShowDiscardPile('discard')} title="Browse discard pile">🗑{displayDiscardCount}</span>{state.removedFromGameCount>0?` 🚫${state.removedFromGameCount}`:''}
            </span>
            {displayDiscardTop && (
              <div style={{display:'flex',alignItems:'center',gap:5,cursor:'pointer'}}
                onMouseEnter={()=>setHoverCard(displayDiscardTop)}
                onMouseLeave={()=>setHoverCard(h=>h?.id===displayDiscardTop?.id?null:h)}
                onClick={()=>setZoomedCard(displayDiscardTop)}>
                <span className="game-header-topLabel" style={{fontSize:9,color:'var(--c-muted)'}}>top:</span>
                <GameCard card={displayDiscardTop} small artMap={artMap} />
              </div>
            )}
          </div>
          <span style={{ background: isMyTurn?'rgba(79,255,160,0.15)':'rgba(180,79,255,0.12)', color: isMyTurn?'var(--c-green)':'var(--c-purple)', borderRadius:6, padding:'3px 10px', fontWeight:700, textTransform:'uppercase', fontSize:10, whiteSpace:'nowrap' }}>
            {isMyTurn ? '👑 Your Turn' : `${currentPlayer?.name||'?'}'s Turn`} — {phaseLabel}
          </span>
        </div>
      </div>

      {/* Local mode: player switcher */}
      {localMode && (
        <div style={{ display:'flex', alignItems:'center', gap:6, padding:'6px 14px', background:'rgba(79,255,160,0.06)', borderBottom:'1px solid rgba(79,255,160,0.15)', flexShrink:0 }}>
          <span style={{ fontSize:11, color:'var(--c-green)', fontWeight:700 }}>🖥️ Viewing as:</span>
          {state.playerOrder.map(pid => (
            <button key={pid} onClick={()=>{ setLocalViewPid(pid); setSelCardId(null); setTargetMode(null); setTgtPid(null); setTgtCid(null); }}
              style={{ fontSize:11, padding:'3px 10px', borderRadius:6, border:`2px solid ${pid===effectivePid?'var(--c-green)':'rgba(255,255,255,0.1)'}`,
                background: pid===effectivePid?'rgba(79,255,160,0.2)':'transparent',
                color: pid===effectivePid?'var(--c-green)':'var(--c-muted)',
                cursor:'pointer', fontWeight: pid===effectivePid?800:400,
                outline: state.currentPlayer===pid?'2px solid rgba(255,224,102,0.5)':'none' }}>
              {state.players[pid].name}{state.currentPlayer===pid?' 👑':''}
            </button>
          ))}
        </div>
      )}

      {/* Debug panel */}
      {debugMode && showDebug && (
        <div style={{ background:'rgba(255,154,60,0.08)', borderBottom:'1px solid rgba(255,154,60,0.3)', padding:'8px 14px', flexShrink:0 }}>
          <div style={{ fontSize:11, color:'var(--c-orange)', fontWeight:800, marginBottom:8 }}>🐛 Debug Panel (host only)</div>
          <div style={{ display:'flex', gap:6, flexWrap:'wrap', alignItems:'center' }}>
            <button className="btn btn-secondary" style={{ fontSize:10 }} onClick={()=>send({type:'debug_action',action:'skip_turn',payload:{}})}>⏭ Skip Turn</button>
            <button className="btn btn-secondary" style={{ fontSize:10 }} onClick={()=>send({type:'debug_action',action:'set_phase',payload:{phase:'action'}})}>→ Force Action Phase</button>
            <button className="btn btn-secondary" style={{ fontSize:10 }} onClick={()=>send({type:'debug_action',action:'clear_pending',payload:{}})}>✕ Clear Pending</button>
            <button className="btn btn-danger" style={{ fontSize:10 }} onClick={()=>{ if(window.confirm('Win the game now?')) send({type:'debug_action',action:'win_now',payload:{playerId:effectivePid}}); }}>🏆 Win Now</button>
          </div>
          {state.debugInfo?.deckTop?.length > 0 && (
            <div style={{ marginTop:8 }}>
              <button className="btn btn-secondary" data-deck-picker-open="true" style={{ fontSize:10, color:'var(--c-orange)', borderColor:'rgba(255,154,60,0.4)' }}
                onClick={()=>setShowDeckPicker(true)}>
                🃏 View full deck & take a card to hand ({(state.debugInfo.fullDeck || state.debugInfo.deckTop).length})
              </button>
            </div>
          )}
        </div>
      )}

      {/* Debug deck picker */}
      {debugMode && showDeckPicker && (
        <DeckPickerModal
          deck={state.debugInfo?.fullDeck || state.debugInfo?.deckTop || []}
          artMap={artMap}
          onZoom={c=>{ setZoomedCard(c); }}
          onTake={(cid)=>send({type:'debug_action',action:'draw_specific',payload:{cardId:cid,targetPlayerId:effectivePid}})}
          onClose={()=>setShowDeckPicker(false)}
        />
      )}

      <div className="game-board-inner" style={{ display:'flex', flex:1, overflow:'hidden' }}>
        {/* Board area */}
        <div className="game-board-main" onScroll={handleMainScroll} style={{ flex:1, overflowY:'auto', padding:10, display:'flex', flexDirection:'column', gap:8 }}>

          {/* Prompt/notification banners (target picker, Neigh vote, Neigh-war, pending effect)
              are portaled into the hand sidebar so they sit BELOW the hand, over the Last Played
              area. React tree, handlers, drag & drop logic are unchanged — only DOM position moves. */}
          {notifyAnchor && createPortal(<>
          {/* Player target picker banner — hidden in 2-player (auto-selects above) */}
          {targetMode === 'player' && opponents.length > 1 && (
            <div style={{ background:'rgba(255,224,102,0.1)', border:'2px solid rgba(255,224,102,0.4)', borderRadius:12, padding:'10px 14px' }}>
              <div style={{ fontWeight:800, color:'var(--c-yellow)', marginBottom:8, fontSize:13 }}>🎯 Choose a player to target:</div>
              <div style={{ display:'flex', gap:8, flexWrap:'wrap' }}>
                {opponents.map(pid => (
                  <button key={pid} className="btn btn-danger" style={{ fontSize:12 }} onClick={()=>{ setTgtPid(pid); setTargetMode(null); }}>
                    {state.players[pid].name}
                  </button>
                ))}
                <button className="btn btn-secondary" style={{ fontSize:12 }} onClick={()=>{ setTargetMode(null); setSelCardId(null); }}>Cancel</button>
              </div>
            </div>
          )}

          {/* Neigh window */}
          {neighWindow && (
            <div data-neigh-banner="true" className={`animate-bounce-in${drag?.glowMode === 'neigh' ? ' drag-target-panel' : ''}${drag?.over?.neigh ? ' drop-armed' : ''}`} style={{ background:'linear-gradient(135deg,rgba(255,154,60,0.15),rgba(255,85,85,0.15))', border:'2px solid rgba(255,154,60,0.5)', borderRadius:12, padding:'12px 16px', display:'flex', alignItems:'center', justifyContent:'space-between', gap:12 }}>
              <div>
                <div style={{ fontWeight:800, fontSize:13, marginBottom:4 }}>
                  {state.players[state.pendingCardPlayerId]?.name} is playing…
                </div>
                {state.pendingCard && (
                  <div style={{ display:'flex', alignItems:'center', gap:8 }}>
                    <div style={{ position:'relative', display:'inline-block', flexShrink:0 }} onContextMenu={e=>{ e.preventDefault(); setZoomedCard(state.pendingCard); }}>
                      <GameCard card={state.pendingCard} small artMap={artMap} />
                      <ZoomButton card={state.pendingCard} onZoom={setZoomedCard} small />
                    </div>
                    <div>
                      <div style={{ fontWeight:700, fontSize:12 }}>{state.pendingCard.emoji} {state.pendingCard.name}</div>
                      <div style={{ fontSize:10, color:'var(--c-muted)', marginTop:2, maxWidth:240 }}>{state.pendingCard.description}</div>
                    </div>
                  </div>
                )}
              </div>
              <div style={{ display:'flex', flexDirection:'column', gap:6, flexShrink:0 }}>
                {hasNeigh && state.pendingCardPlayerId !== effectivePid && (
                  <>
                    {myNeighOptions.length > 1
                      ? myNeighOptions.map(c => (
                          <button key={c.id} className="btn btn-neigh" style={{fontSize:11}} onClick={()=>send({ type:'play_neigh', cardId:c.id })}>
                            🙅 {c.name}!
                          </button>
                        ))
                      : <button className="btn btn-neigh" onClick={()=>send({ type:'play_neigh', cardId:myNeigh.id })}>🙅 Neigh!</button>
                    }
                    <div style={{ fontSize:9, color:'var(--c-green)', textAlign:'center', opacity:0.8 }}>or drag a glowing 🙅 card onto this banner</div>
                    {state.neighIHavePassed
                      ? <div style={{ fontSize:10, color:'var(--c-muted)', textAlign:'center' }}>You passed</div>
                      : <button className="btn btn-secondary" style={{ fontSize:11 }} onClick={()=>send({ type:'pass_neigh' })}>✓ Let it play</button>
                    }
                  </>
                )}
                {neighBlocked && state.pendingCardPlayerId !== effectivePid && (
                  <div style={{ fontSize:10, color:'var(--c-muted)', textAlign:'center', maxWidth:120 }}>🚫 Ginormous Unicorn — can't play Neigh cards</div>
                )}
                {state.pendingCardPlayerId === effectivePid
                  ? (state.neighPendingResponders?.length > 0
                      ? <>
                          <div style={{ fontSize:11, color:'var(--c-muted)', textAlign:'center', maxWidth:150 }}>⏳ Waiting on {state.neighPendingResponders.map(id=>state.players[id]?.name).join(', ')}…</div>
                          {neighWaitLeft <= 0 && <button className="btn btn-secondary" style={{ fontSize:11 }} onClick={()=>send({ type:'resolve_neigh' })}>⏭ Stop waiting</button>}
                        </>
                      : <div style={{ fontSize:11, color:'var(--c-muted)', textAlign:'center' }}>Playing…</div>)
                  : !hasNeigh && !neighBlocked && <div style={{ fontSize:11, color:'var(--c-muted)', textAlign:'center' }}>Waiting for {currentPlayer?.name}…</div>
                }
              </div>
            </div>
          )}

          {/* Neigh-war window — the Neigh that was just played can itself be Neighed, and so on */}
          {superNeighWindow && (
            <div data-neigh-banner="true" className={`animate-bounce-in${drag?.glowMode === 'neigh' ? ' drag-target-panel' : ''}${drag?.over?.neigh ? ' drop-armed' : ''}`} style={{ background:'linear-gradient(135deg,rgba(180,79,255,0.18),rgba(255,85,85,0.15))', border:'2px solid rgba(180,79,255,0.5)', borderRadius:12, padding:'12px 16px', display:'flex', alignItems:'center', justifyContent:'space-between', gap:12 }}>
              <div>
                <div style={{ fontWeight:800, fontSize:13, marginBottom:4 }}>
                  {state.neighChainLength > 1
                    ? `${state.players[state.superNeighPlayerId]?.name} Neighed that Neigh right back!`
                    : `${state.players[state.superNeighPlayerId]?.name} Neighed ${state.players[state.pendingCardPlayerId]?.name}'s ${state.pendingCard?.name}!`}
                </div>
                {state.superNeighCard && (
                  <div style={{ display:'flex', alignItems:'center', gap:8 }}>
                    <div style={{ position:'relative', display:'inline-block', flexShrink:0 }} onContextMenu={e=>{ e.preventDefault(); setZoomedCard(state.superNeighCard); }}>
                      <GameCard card={state.superNeighCard} small artMap={artMap} />
                      <ZoomButton card={state.superNeighCard} onZoom={setZoomedCard} small />
                    </div>
                    <div>
                      <div style={{ fontWeight:700, fontSize:12 }}>{state.superNeighCard.emoji} {state.superNeighCard.name}</div>
                      <div style={{ fontSize:10, color:'var(--c-muted)', marginTop:2, maxWidth:220 }}>Can this Neigh itself be Neighed?</div>
                    </div>
                  </div>
                )}
              </div>
              <div style={{ display:'flex', flexDirection:'column', gap:6, flexShrink:0 }}>
                {hasNeigh && state.superNeighPlayerId !== effectivePid && (
                  <>
                    {myNeighOptions.length > 1
                      ? myNeighOptions.map(c => (
                          <button key={c.id} className="btn btn-neigh" style={{fontSize:11}} onClick={()=>send({ type:'play_neigh', cardId:c.id })}>
                            🙅 {c.name}!
                          </button>
                        ))
                      : (
                        <button className="btn btn-neigh" onClick={()=>send({ type:'play_neigh', cardId:myNeigh.id })}>
                          🙅 Neigh it back!
                        </button>
                      )
                    }
                    <div style={{ fontSize:9, color:'var(--c-green)', textAlign:'center', opacity:0.8 }}>or drag a glowing 🙅 card onto this banner</div>
                    {state.neighIHavePassed
                      ? <div style={{ fontSize:10, color:'var(--c-muted)', textAlign:'center' }}>You passed</div>
                      : <button className="btn btn-secondary" style={{ fontSize:11 }} onClick={()=>send({ type:'pass_neigh' })}>✓ Let it stand</button>
                    }
                  </>
                )}
                {neighBlocked && state.superNeighPlayerId !== effectivePid && (
                  <div style={{ fontSize:10, color:'var(--c-muted)', textAlign:'center', maxWidth:130 }}>🚫 Ginormous Unicorn — can't play Neigh cards</div>
                )}
                {state.superNeighPlayerId === effectivePid
                  ? (state.neighPendingResponders?.length > 0
                      ? <>
                          <div style={{ fontSize:11, color:'var(--c-muted)', textAlign:'center', maxWidth:150 }}>⏳ Waiting on {state.neighPendingResponders.map(id=>state.players[id]?.name).join(', ')}…</div>
                          {neighWaitLeft <= 0 && <button className="btn btn-secondary" style={{ fontSize:11 }} onClick={()=>send({ type:'resolve_neigh' })}>⏭ Stop waiting</button>}
                        </>
                      : <div style={{ fontSize:11, color:'var(--c-muted)', textAlign:'center' }}>Resolving…</div>)
                  : !hasNeigh && !neighBlocked && <div style={{ fontSize:11, color:'var(--c-muted)', textAlign:'center' }}>Waiting for {state.players[state.superNeighPlayerId]?.name}…</div>
                }
              </div>
            </div>
          )}

          {/* Pending effect banner */}
          {pendingEffect && !neighPendingHold && !neighWindow && !superNeighWindow && (
            <div data-pending-banner className={`animate-bounce-in${drag?.glowMode === 'banner' ? ' drag-target-panel' : ''}${drag?.over?.banner ? ' drop-armed' : ''}`} style={{ background: isMyEffect ? 'rgba(255,224,102,0.07)' : 'rgba(180,79,255,0.07)', border:`2px solid ${isMyEffect ? 'rgba(255,224,102,0.35)' : 'rgba(180,79,255,0.35)'}`, borderRadius:12, padding:'12px 16px' }}>
              <div style={{ display:'flex', alignItems:'flex-start', gap:10, marginBottom:8 }}>
                {(() => {
                  const src = pendingSrcCard;
                  if (!src) return null;
                  const canDrag = isMyEffect && (needsStableClick || needsDestroyStep || needsSacrifice || !!pendingPlayerPick || handPickPrompt ||
                    ['move_self_steal_unicorn','move_self_steal_and_draw'].includes(pendingEffect?.type) || pendingEffect?.type === 'move_unicorn_any_stable_not_own');
                  return (
                    <LongPressShell onLongPress={() => setZoomedCard(src)}
                      data-pending-src="true"
                      title={canDrag ? 'Tip: press-hold this card and drag it onto a glowing target to choose it' : undefined}
                      style={{ position:'relative', flexShrink:0, cursor: canDrag ? 'grab' : 'default', touchAction: canDrag ? 'none' : undefined }}
                      onPointerDown={canDrag ? (ev => beginCardDrag(ev, src, 'effect')) : undefined}
                      onContextMenu={ev => { ev.preventDefault(); setZoomedCard(src); }}>
                      <GameCard card={src} small artMap={artMap} />
                      <ZoomButton card={src} onZoom={setZoomedCard} small />
                    </LongPressShell>
                  );
                })()}
                <div style={{ fontWeight:800, color: isMyEffect ? 'var(--c-yellow)' : 'var(--c-purple)', fontSize:13, flex:1, minWidth:0 }}>
                {isMyEffect ? '⚡' : `⏳ ${state.players[pendingEffect.playerId]?.name||'?'} must:`} {
                  pendingEffect.type==='search_deck_pick'             ? `Choose a card from the deck to ${pendingEffect.placeInPlayer ? "put into " + (state.players[pendingEffect.placeInPlayer]?.name || 'the other player') + "'s stable" : pendingEffect.intoStable?'add to stable':'add to hand'}:` :
                  pendingEffect.type==='from_discard_pick'            ? `Choose from discard pile to ${pendingEffect.intoStable?'revive into stable':'add to hand'}:` :
                  pendingEffect.type==='end_discard'                  ? `Discard ${pendingEffect.amount} card(s) to hand limit` :
                  pendingEffect.type==='discard'                      ? `Discard ${pendingEffect.amount} card(s)` :
                  pendingEffect.type==='discard_choice'                ? `${pendingEffect.source||'Effect'} — choose ${pendingEffect.amount} card(s) to DISCARD (drag this card onto it, or drag it onto this banner):` :
                  // ── Batch-5 alt base deck ──
                  pendingEffect.type==='discard_fixed_draw_extra'      ? (pendingEffect.amount==='all'
                      ? `Make It Snow — DISCARD your ENTIRE hand, then draw ${pendingEffect.draw||3} and take another turn:`
                      : `${pendingEffect.source||'Make it Rain'} — select ${pendingEffect.amount||2} cards to DISCARD, then draw ${pendingEffect.draw||2} and take another turn:`) :
                  pendingEffect.type==='spring_cleaning_players'       ? 'Spring Cleaning — check players: you DISCARD 1 card per chosen player, then DESTROY a Unicorn in each of their stables:' :
                  pendingEffect.type==='cc_destroy_or_search'          ? 'Controlled Chaos — paid the discard: DESTROY a Unicorn OR SEARCH the deck for one into your hand:' :
                  pendingEffect.type==='mafia_sac_or_destroy'          ? (choiceStep==='sacrifice' ? 'Unicorn Mafia — click a card in YOUR stable to SACRIFICE:' : choiceStep==='destroy' ? 'Unicorn Mafia — click a card in ANY stable to DESTROY:' : 'Unicorn Mafia — paid the discard: choose SACRIFICE (your stable) or DESTROY (any stable), then click the card:') :
                  pendingEffect.type==='move_upgrade_steal_upgrade'    ? (!swapState ? 'Academicorn — Step 1: Click an Upgrade in YOUR stable to move to another player:' : 'Academicorn — Step 2: Click an Upgrade in that player\'s stable to STEAL:') :
                  pendingEffect.type==='shuffle_unicorn_draw'          ? 'Unicorn Abduction — click a Unicorn in YOUR stable to shuffle into the deck (then draw 1):' :
                  pendingEffect.type==='parallel_offer'                ? `⛏ Parallel Universicorn — DRAW a card instead of discarding for ${pendingEffect.orig?.source||'this effect'}?` :
                  pendingEffect.type==='trapped_chest_offer'           ? `📦 Play Trapped Chest on ${state.players[pendingEffect.targetPid]?.name||'the drawing player'}? They must DISCARD a card instead of drawing.` :
                  pendingEffect.type==='betrayal_offer'                ? `🗡 Unicorn of Betrayal — STEAL it into your stable instead of destroying it?` :
                  pendingEffect.type==='pipercorn_offer'               ? `🎵 Pied Pipercorn — DISCARD a card to take ${state.players[pendingEffect.fromPid]?.name||'the other player'}'s Baby Unicorn from the Nursery for yourself?` :
                  pendingEffect.type==='discard_extra_turn_pending'   ? `Discard ${pendingEffect.amount} cards to take an extra turn` :
                  pendingEffect.type==='choose_destroy'               ? `Click ${peCardHint} in ${peStableWho} to DESTROY it` :
                  pendingEffect.type==='choose_steal'                 ? `Click ${peCardHint} in an opponent's stable to STEAL it` :
                  pendingEffect.type==='choose_return'                ? `Click ${peCardHint} in ${peStableWho} to RETURN to hand` :
                  needsSacrifice                                      ? 'Click a unicorn in YOUR stable to SACRIFICE it' :
                  needsDestroyStep                                    ? `Now click ${peCardHint} in any stable to DESTROY` :
                  pendingEffect.type==='beginning_optional_choices'   ? 'Beginning phase — choose effects to activate:' :
                  pendingEffect.type==='beginning_destroy_end_turn'   ? `DESTROY ${peCardHint} to end your turn early (or skip):` :
                  pendingEffect.type==='look_top_keep_one'            ? (pendingEffect.giveRest ? 'Add one of these cards to your hand (the other goes to another player):' : 'Pick 1 card to keep from top of deck (click, or drag it onto your hand):') :
                  pendingEffect.type==='give_card_to_player'          ? 'Not-So-Secret Santacorn \u2014 give the other card to another player (or drag this card onto their stable):' :
                  pendingEffect.type==='look_deck_return_order'       ? 'Click cards in order you want them on top:' :
                  pendingEffect.type==='look_and_take'                ? (pendingEffect.peekOnly
                      ? `👀 ${state.players[pendingEffect.targetPlayerId]?.name}'s hand — just looking:`
                      : pendingEffect.toDiscard
                      ? `Viewing ${state.players[pendingEffect.targetPlayerId]?.name}'s hand — click a Unicorn to move it to the discard pile (or skip):`
                      : pendingEffect.unicornOnly
                      ? `Viewing ${state.players[pendingEffect.targetPlayerId]?.name}'s hand — click a Unicorn to take it (or drag it onto your hand) (or skip):`
                      : `Viewing ${state.players[pendingEffect.targetPlayerId]?.name}'s hand — click to take or skip (or drag a card onto your hand):`) :
                  pendingEffect.type==='take_one_from_list'           ? 'Choose one of the discarded cards to keep (click, or drag it onto your hand):' :
                  pendingEffect.type==='sacrifice_then_revive'        ? (pendingEffect.step==='sacrifice'?'Click a unicorn in YOUR stable to SACRIFICE:':'Pick a unicorn from discard to revive:') :
                  pendingEffect.type==='discard_two_unicorns_revive'  ? '💀 Necromancer Unicorn — select 2 Unicorn cards in your HAND to DISCARD, then Confirm (or Skip):' :
                  pendingEffect.type==='sacrifice_then_destroy_two'   ? 'Click a card in YOUR stable to SACRIFICE (then destroy 2):' :
                  pendingEffect.type==='sacrifice_then_destroy_one'   ? (pendingEffect.sacrificeDone?`Now click ${peCardHint} in any stable to DESTROY`:'Click a card in YOUR stable to SACRIFICE (then destroy 1):') :
                  pendingEffect.type==='archangel_blessing'           ? `Archangel's Blessing — click a ${pendingEffect.step} in YOUR stable to SACRIFICE (${pendingEffect.step==='unicorn'?'1':pendingEffect.step==='upgrade'?'2':'3'} of 3):` :
                  pendingEffect.type==='sacrifice_n_cards'            ? `Click ${pendingEffect.amount||3} cards in YOUR stable to SACRIFICE, then Confirm:` :
                  pendingEffect.type==='sd_unicorns'                  ? 'Sex, Drugs, and Unicorns — select 3 cards from your hand to DISCARD, or click a Unicorn in your stable to SACRIFICE, then Confirm:' :
                  pendingEffect.type==='return_card_draw_one'         ? 'Temporal Paradox — click a card in ANY stable to return it to its owner\'s hand (then you draw 1):' :
                  pendingEffect.type==='steal_unicorn_temp'           ? 'No Strings Attached — click a Unicorn to steal until end of your turn (or skip):' :
                  pendingEffect.type==='nightmare_pact_choose'        ? 'Nightmare Pact — choose which card type you may fetch from the discard each turn:' :
                  pendingEffect.type==='sacrifice_unicorn_destroy_unicorn' ? (pendingEffect.sacrificeDone?'Now click a unicorn to DESTROY':'Click a unicorn in YOUR stable to SACRIFICE:') :
                  pendingEffect.type==='sacrifice_n_destroy_n'        ? (pendingEffect.sacrificeDone?`Now click ${pendingEffect.destroyCount} card(s) to DESTROY`:'Click unicorns in YOUR stable to select (multi-select), then Confirm:') :
                  pendingEffect.type==='discard_then_steal'           ? (pendingEffect.discardDone?'Now click a card in any stable to STEAL':'Select a card to DISCARD first:') :
                  pendingEffect.type==='discard_n_steal_unicorn'      ? (pendingEffect.discardDone?'Now click a unicorn to STEAL':`Select ${pendingEffect.needed||2} cards to DISCARD:`) :
                  pendingEffect.type==='discard_two_steal_any'        ? (pendingEffect.discardDone?'Now click any card to STEAL':'Select 2 cards to DISCARD:') :
                  pendingEffect.type==='discard_two_destroy_unicorn'  ? (pendingEffect.discardDone?'Now click a unicorn to DESTROY':'Select 2 cards to DISCARD:') :
                  pendingEffect.type==='discard_then_nursery'         ? `Select ${(pendingEffect.amount||1)>1?pendingEffect.amount:'a'} card${(pendingEffect.amount||1)>1?'s':''} to DISCARD, then receive a Baby Unicorn:` :
                  pendingEffect.type==='discard_two_bring_two_babies' ? (pendingEffect.discardDone?'Getting 2 babies…':'Select 2 cards to DISCARD:') :
                  pendingEffect.type==='discard_remove_from_game'     ? (pendingEffect.discardDone?'Now click any card to REMOVE FROM GAME':'Select a card to DISCARD first:') :
                  pendingEffect.type==='discard_look_top_three_keep_one' ? (pendingEffect.discardDone?'Pick 1 card to keep:':'Select a card to DISCARD first:') :
                  pendingEffect.type==='discard_then_search_upgrade_into_stable' ? (pendingEffect.discardDone?'Choose an Upgrade from the deck:':'Select a card to DISCARD:') :
                  pendingEffect.type==='discard_search_magic_play'    ? (pendingEffect.discardDone?'Choose a Magic card to play:':'Select a card to DISCARD:') :
                  pendingEffect.type==='move_downgrade_to_opponent'   ? 'Select a Downgrade from YOUR stable + click target player button:' :
                  pendingEffect.type==='move_downgrade_steal_upgrade' ? 'Orcicorn Raider — move a Downgrade to another player, then you must steal an Upgrade from that player:' :
                  pendingEffect.type==='move_own_card_pull_from_that_player' ? 'Gift Receipt — give a card from your stable, then pull a random card from their hand:' :
                  pendingEffect.type==='destroy_upgrade_or_sacrifice_downgrade' ? `Click any Upgrade to DESTROY or any Downgrade to SACRIFICE${pendingEffect.optional?' (or skip)':''}:` :
                  pendingEffect.type==='move_upgrade_or_downgrade_between_stables' ? (moveUpgState ? `Step 2: Choose whose Stable to move ${moveUpgState.sourceName||'it'} to:` : 'Step 1: Click an Upgrade or Downgrade in ANY stable (yours too) to pick it up:') :
                  pendingEffect.type==='move_own_unicorn_steal_unicorn' ? (!swapState ? 'Unicorn Swap — Step 1: Click a Unicorn in YOUR stable to move away:' : 'Unicorn Swap — Step 2: Click a Unicorn in the TARGET stable to STEAL:') :
                  pendingEffect.type==='move_unicorn_any_stable_not_own' ? (!dominatrixState ? `Dominatrix Whip — Step 1: Drag this card onto a Unicorn in ANY stable to move${pendingEffect.optional?' (or skip below)':''}:` : 'Dominatrix Whip — Step 2: Drag this card onto the player who receives it:') :
                  pendingEffect.type==='steal_downgrade'              ? 'Click a Downgrade in any stable to STEAL it:' :
                  pendingEffect.type==='steal_baby'                   ? 'Click a Baby Unicorn in any stable to STEAL it:' :
                  pendingEffect.type==='move_hand_to_bottom_deck'     ? 'Select a card from your hand to move to bottom of deck:' :
                  pendingEffect.type==='play_upgrade_from_hand'       ? 'Select an Upgrade from your hand to play free:' :
                  pendingEffect.type==='return_one_each_stable'       ? `Glitter Tornado — click a highlighted card in any remaining stable (${(pendingEffect.remaining||[]).map(p=>state.players[p]?.name).join(', ')}) to return it to hand:` :
                  pendingEffect.type==='all_may_destroy_unicorn'      ? 'Optionally click a unicorn to DESTROY (or skip):' :
                  pendingEffect.type==='may_destroy_optional'         ? 'Optionally click a card to DESTROY (or skip):' :
                  pendingEffect.type==='sacrifice_four_search_four'   ? (pendingEffect.sacrificeDone?'Getting unicorns from deck…':'Select up to 4 unicorns from YOUR stable to SACRIFICE:') :
                  pendingEffect.type==='sacrifice_revive_upgrade_from_discard' ? (pendingEffect.sacrificeDone?'Choose an Upgrade from discard:':'Select a card from YOUR stable to SACRIFICE:') :
                  pendingEffect.type==='destroy_three_add_three_babies'? 'Click a player to A Cute Attack (destroy 3 unicorns, give 3 babies):' :
                  pendingEffect.type==='destroy_all_basics_one_player'? 'Click a player to DESTROY all their Basic Unicorns:' :
                  pendingEffect.type==='sacrifice_magical_search_basic'? 'Select a Magical Unicorn from YOUR stable to SACRIFICE:' :
                  pendingEffect.type==='sacrifice_unicorn_search_unicorn'? 'Ancestor Unicorn — Select a Unicorn from YOUR stable to SACRIFICE:' :
                  pendingEffect.type==='target_discard'               ? (pendingEffect.giveTo ? `Select a card from your hand to GIVE to ${state.players[pendingEffect.giveTo]?.name || 'the other player'}:` : 'Select a card from your hand to DISCARD:') :
                  pendingEffect.type==='discard_n_others_discard_n'   ? 'Select any number of cards to DISCARD (opponents discard same):' :
                  pendingEffect.type==='discard_n_draw_n_extra_turn'  ? 'Select any number of cards to DISCARD (draw same + extra turn):' :
                  pendingEffect.type==='fuck_marry_kill'              ? (!pendingEffect.discardStepDone?'Fuck. Marry. Kill. — choose who you Force to DISCARD (above):':!pendingEffect.step1Done?'Select a card from hand to GIVE to a player:':'Now click a unicorn to DESTROY:') :
                  pendingEffect.type==='sacrifice_n_destroy_n'        ? 'Select cards from YOUR stable to sacrifice:' :
                  pendingEffect.type==='choose_players_draw_each'     ? 'Choose which players each draw 1 card (Unicorn Rainbow Princess):' :
                  pendingEffect.type==='choose_players_force_sacrifice' ? `Prismatic Bray — choose up to ${pendingEffect.maxPlayers} player${pendingEffect.maxPlayers===1?'':'s'} to SACRIFICE a Unicorn:` :
                  pendingEffect.type==='discard_unicorn_revive_unicorn_end_turn' ? (!pendingEffect.discardDone?'Select a Unicorn from hand to DISCARD, then revive one (Zombie Unicorn — ends your turn):':'Pick a unicorn from discard to REVIVE into your stable:') :
                  pendingEffect.type==='sacrifice_self_take_extra_turn'       ? "Dragon's Fortune — Sacrifice this upgrade for an EXTRA TURN? (or skip):" :
                  pendingEffect.type==='move_unicorn_to_deck_draw'             ? 'Dragon Skies — Click a unicorn in YOUR stable to move to the bottom of the deck (you draw 1):' :
                  pendingEffect.type==='nursery_skip_action'                   ? 'Special Delivery — Take Baby from nursery + skip Action phase? (or skip):' :
                  pendingEffect.type==='force_opponent_discard'                ? 'Bitchiest Unicorn — Click an opponent (or drag this card onto their stable) to force discard 1:' :
                  pendingEffect.type==='move_self_steal_unicorn'               ? 'Polyamorous Unicorn — drag this card onto a Unicorn in a glowing stable (or click a target player below — you must then steal one of their Unicorns):' :
                  pendingEffect.type==='pull_random_skip_draw'                 ? 'Pony Play — Click a target player (or drag this card onto their stable) to pull random (they skip draw):' :
                  pendingEffect.type==='steal_basic_temp'                      ? 'Naked Narwhal — Click a Basic Unicorn to steal until your next turn:' :
                  pendingEffect.type==='steal_baby_temp'                       ? 'Free Candy Unicorn — Click a Baby Unicorn to steal until your next turn:' :
                  pendingEffect.type==='sacrifice_unicorn_draw_three'          ? 'Ancient Ritual — Select a Unicorn in YOUR stable to SACRIFICE, then draw 3:' :
                  pendingEffect.type==='sacrifice_self_steal_unicorn'          ? (!pendingEffect.sacrificeDone ? 'Pit Covered in Leaves — sacrificing itself...' : 'Now click a unicorn to STEAL:') :
                  pendingEffect.type==='pull_random_instead_of_draw'           ? 'Royal Hooves — Click a target player (or drag this card onto their stable) to pull random (skips your draw phase):' :
                  pendingEffect.type==='discard_pull_random_from_opponent'     ? (!pendingEffect.discardDone ? 'Vagabond Unicorn — Select a card to DISCARD:' : 'Now click a target player (or drag this card onto their stable) to pull random from:') :
                  pendingEffect.type==='discard_then_sacrifice_downgrade'      ? (!pendingEffect.discardDone ? 'Survivalist Unicorn — Select a card to DISCARD:' : 'Click a Downgrade in any stable to SACRIFICE:') :
                  pendingEffect.type==='choice_steal_baby_or_revive_basic'     ? 'Cutthroat Captain — Choose [a] Steal Baby Unicorn  or  [b] Revive Basic from discard:' :
                  pendingEffect.type==='choice_discard_hand_draw3_or_trade_hands' ? 'Hornswoggler — Choose [a] Discard hand draw 3  or  [b] Trade hands with a player:' :
                  pendingEffect.type==='choice_steal_upgrade_or_move_downgrade'? 'Pillaging Pirate — Choose [a] Steal Upgrade  or  [b] Move Downgrade to opponent:' :
                  pendingEffect.type==='choice_force_all_discard_or_draw'      ? 'Salty Seadogicorn — Choose [a] Force all opponents discard 1  or  [b] All draw 1:' :
                  pendingEffect.type==='choice_sacrifice_destroy_or_revive_from_discard' ? 'Glowing Horn — Choose [a] Sacrifice+Destroy  or  [b] Revive unicorn from discard:' :
                  pendingEffect.type==='choice_draw3_discard1_or_add_from_discard' ? 'Metal Detector — Choose [a] Draw 3 discard 1  or  [b] Take card from discard:' :
                  pendingEffect.type==='choice_discard3_extra_turn_or_move_steal_unicorn' ? 'Mysterious Compass — Choose [a] Discard 3 + extra turn  or  [b] Move unicorn + steal one:' :
                  pendingEffect.type==='choice_reveal_all_hands_or_take_from_all' ? 'Silver Tongue — Choose [a] Reveal all hands  or  [b] Take 1 from each opponent:' :
                  pendingEffect.type==='choice_revive_unicorn_or_two_unicorns_to_hand' ? 'Unicorn Shovel — Choose [a] Revive unicorn into stable  or  [b] 2 unicorns to hand:' :
                  pendingEffect.type==='choice_sacrifice_downgrade_or_return_hand' ? 'Bungee Jumping — Choose [a] Sacrifice Downgrade  or  [b] Return card to hand:' :
                  pendingEffect.type==='choice_draw_two_or_play_basic'         ? 'First Mer-mate — Choose [a] Draw 2  or  [b] Play Basic Unicorn free:' :
                  pendingEffect.type==='skip_draw_pull_random'                 ? 'Poltergeist Swipe — Click a target player (or drag this card onto their stable) to pull random (you skip draw phase):' :
                  pendingEffect.type==='discard_three_remove_from_game'        ? (!pendingEffect.discardDone ? 'Strange Craft Project — Select 3 cards to DISCARD:' : "Click a card in any player's Stable to remove from the game:") :
                  pendingEffect.type==='sacrifice_unicorn_or_self_return'      ? 'Buried Alive — Choose [a] Sacrifice unicorn  or  [b] Sacrifice Buried Alive + return card from discard:' :
                  pendingEffect.type==='discard_for_extra_turn'                ? 'Select cards to DISCARD for an extra turn:' :
                  pendingEffect.type==='choose_opponent_discard'               ? `Annoying Flying Unicorn — Click an opponent (or drag this card onto their stable) to force them to DISCARD ${pendingEffect.amount||1} card (or skip):` :
                  pendingEffect.type==='choose_opponent_pull_random'           ? (pendingEffect.lookAndTake ? 'Choose a player to look at their hand and take a card (or drag this card onto their stable, or skip):' : 'Americorn — Choose a player to pull a random card from their hand (or drag this card onto their stable, or skip):') :
                  pendingEffect.type==='take_from_nursery'                     ? 'Mother Goose Unicorn — Bring a Baby Unicorn from the Nursery into your Stable?' :
                  pendingEffect.type==='play_basic_from_hand'                  ? 'Rainbow Unicorn — Choose a Basic Unicorn from your hand to bring into your Stable (or skip):' :
                  pendingEffect.type==='draw_per_basic_in_stable'              ? `Chainsaw Massicorn — Draw ${pendingEffect.amount} card${pendingEffect.amount===1?'':'s'} (1 per Basic Unicorn in your Stable)?` :
                  pendingEffect.type==='discard_then_draw_beginning'        ? (me?.hand?.length ? 'Claw Machine — Select a card to DISCARD (then draw 1):' : 'Claw Machine — no cards to discard, skipping:') :
                  pendingEffect.type==='critical_hit_optional'                 ? '⚔️ Critical Hit — Sacrifice this card to replay the last Magic card? (or skip):' :
                  pendingEffect.type==='sacrifice_self_destroy_unicorn'        ? '🦈 Shark With a Horn — Sacrifice this card, then DESTROY a Unicorn card? (or skip):' :
                  pendingEffect.type==='draw_reveal_if_unicorn_upgrade_downgrade_into_stable' ? '🎒 Stowaway Unicorn — Draw a card and reveal it? (or skip):' :
                  pendingEffect.type==='draw_reveal_if_upgrade_downgrade_into_stable' ? '👻 Ghost Guide — Draw a card and reveal it? (or skip):' :
                  pendingEffect.type==='draw_n_optional'                       ? `Draw ${pendingEffect.amount||1} card${(pendingEffect.amount||1)===1?'':'s'}? (or skip):` :
                  pendingEffect.type==='wall_of_horns_offer'                   ? `🧱 ${pendingEffect.source||'Wall of Horns'} — pull a random card from ${state.players[pendingEffect.attackerId]?.name||'the attacker'}'s hand?` :
                  pendingEffect.type==='shield_offer'                          ? `🛡️ ${pendingEffect.protectedName} is about to be ${pendingEffect.how==='sacrifice'?'sacrificed':'destroyed'} — use ${pendingEffect.shieldName}? (or let it go):` :
                  pendingEffect.type==='flare_gun_offer'                       ? `🔫 ${state.players[pendingEffect.targetId]?.name||'A player'}'s turn is about to start — play Flare Gun so they skip their Beginning and Draw phases? (or let it go):` :
                  pendingEffect.type==='intercept_offer'                       ? `🎣 Intercept! Someone is about to ${pendingEffect.kind==='steal'?'STEAL':'SACRIFICE/DESTROY'} a card — play your counter-instant? (or let it happen):` :
                  pendingEffect.type==='trojan_offer'                          ? `🐴 Trojan Unicorn — ${state.players[pendingEffect.victimPid]?.name||'a player'} just played ${state.players[pendingEffect.victimPid]?.stable?.find(c=>c.id===pendingEffect.victimCardId)?.name||'a Unicorn'}: sacrifice your Trojan Unicorn to STEAL it? (or let it go):` :
                  pendingEffect.type==='sticky_situation'                      ? '🍯 Sticky Situation — which phase do you skip?' :
                  pendingEffect.type==='bribe_pay_pick'                        ? `💸 ${pendingEffect.shieldName||'Unicorn Bribe'} — click an Upgrade or Downgrade in YOUR stable to sacrifice instead:` :
                  pendingEffect.type==='nine_tailed'                   ? '🦊 Nine-Tailed Foxicorn — click 2 Unicorns in YOUR stable to SACRIFICE:' :
                  pendingEffect.type==='sacrifice_two_cards'           ? '⏳ Time-Shifting Unicorn — click 2 cards in YOUR stable to SACRIFICE:' :
                  pendingEffect.type==='sacrifice_baby_search_unicorn' ? '🌱 Grow Up — click a Baby Unicorn in YOUR stable to SACRIFICE (then search a Unicorn):' :
                  pendingEffect.type==='sacrifice_basic_pull_all'      ? '🕵️ Double Agent Unicorn — sacrifice a Basic Unicorn, then pull a random card from every other player (or skip):' :
                  pendingEffect.type==='return_own_unicorn_hand'       ? '💨 Unicorn Flatulence — click a Unicorn in YOUR stable to return it to your hand:' :
                  pendingEffect.type==='lady_justice'                  ? '⚖️ Lady Justice — click a Unicorn in the Stable with the MOST Unicorns (moves it to the fewest):' :
                  pendingEffect.type==='black_market'                  ? '🃏 Unicorn Black Market — choose up to 2 cards from their hand:' :
                  pendingEffect.type==='black_market_counter'          ? `🃏 Unicorn Black Market — you may pull a random card from ${state.players[pendingEffect.actorId]?.name||'the other player'}'s hand (or skip):` :
                  pendingEffect.type==='unicorns_forever'              ? '🌈 Unicorns Forever — choose a Unicorn from the deck for your Stable:' :
                  pendingEffect.type==='greener_pastures'              ? '🌿 Greener Pastures — select 3 cards to DISCARD (then it sacrifices itself), or Skip to move a Unicorn instead:' :
                  pendingEffect.type==='look_deck_discard_or_return'   ? '🔮 Fortune Teller — click cards to return to the top (the rest go to the discard pile):' :
                  pendingEffect.type==='search_unicorn_on_leave'       ? '🦊 Nine-Tailed Foxicorn left your Stable — search the deck for a Unicorn? (or skip):' :
                  'Resolve effect'

                }
                {pendingSrcCard?.description && (
                  <div data-pending-src-desc="true" style={{ fontSize:10, fontWeight:600, color:'var(--c-muted)', marginTop:4, lineHeight:1.45 }}>
                    {pendingSrcCard.description}
                  </div>
                )}
                </div>
              </div>

              {/* Search deck pick */}
              {['search_deck_pick','unicorns_forever','archangel_search'].includes(pendingEffect.type) && pendingEffect.options && (() => {
                const need = pendingEffect.count>1 ? Math.min(pendingEffect.count, pendingEffect.options.length) : 1, multi = pendingEffect.count>1;
                return (
                <div>
                  <div style={{fontSize:11,color:'var(--c-muted)',marginBottom:6}}>{multi ? `Choose exactly ${need} (${multiSelIds.length}/${need} selected):` : `${pendingEffect.options.length} card${pendingEffect.options.length!==1?'s':''} found — click one to take it (or drag it onto your hand):`}</div>
                  <div data-pick-pile-target="true" className="card-row" style={{display:'flex',flexWrap:'wrap',gap:5,marginBottom:8,maxHeight:200,overflowY:'auto'}}>
                    {pendingEffect.options.map(c=>(
                      <div key={c.id} onMouseEnter={()=>setHoverCard(c)} onMouseLeave={()=>setHoverCard(null)}
                        onContextMenu={e=>{ e.preventDefault(); setZoomedCard(c); }}
                        style={{position:'relative',display:'inline-block',cursor:'pointer',touchAction:'pan-y'}}
                        onPointerDown={!multi ? (ev=>beginCardDrag(ev, c, 'pick')) : undefined}
                        onClick={()=>multi ? setMultiSelIds(prev=>prev.includes(c.id)?prev.filter(x=>x!==c.id):(prev.length<need?[...prev,c.id]:prev)) : send({type:'resolve_effect',selectedCardIds:[c.id]})}>
                        <GameCard card={c} small artMap={artMap} selectable selected={multi && multiSelIds.includes(c.id)} />
                        <ZoomButton card={c} onZoom={setZoomedCard} small />
                      </div>
                    ))}
                  </div>
                  {multi
                    ? <button className="btn btn-primary" style={{fontSize:11}} disabled={multiSelIds.length!==need} onClick={()=>{send({type:'resolve_effect',selectedCardIds:multiSelIds});setMultiSelIds([]);}}>✓ Take {need}</button>
                    : <button className="btn btn-secondary" style={{fontSize:11}} onClick={()=>send({type:'resolve_effect',selectedCardIds:[]})}>Skip</button>}
                </div>
              );})()}

              {/* From discard pick */}
              {pendingEffect.type==='from_discard_pick' && pendingEffect.options && (() => {
                const need = pendingEffect.count>1 ? Math.min(pendingEffect.count, pendingEffect.options.length) : 1, multi = pendingEffect.count>1;
                return (
                <div>
                  <div style={{fontSize:11,color:'var(--c-muted)',marginBottom:6}}>{multi ? `Choose exactly ${need} (${multiSelIds.length}/${need} selected):` : `${pendingEffect.options.length} card${pendingEffect.options.length!==1?'s':''} in discard — click one (or drag it onto your hand):`}</div>
                  <div data-pick-pile-target="true" className="card-row" style={{display:'flex',flexWrap:'wrap',gap:5,marginBottom:8,maxHeight:200,overflowY:'auto'}}>
                    {pendingEffect.options.map(c=>(
                      <div key={c.id} onMouseEnter={()=>setHoverCard(c)} onMouseLeave={()=>setHoverCard(null)}
                        onContextMenu={e=>{ e.preventDefault(); setZoomedCard(c); }}
                        style={{position:'relative',display:'inline-block',cursor:'pointer',touchAction:'pan-y'}}
                        onPointerDown={!multi ? (ev=>beginCardDrag(ev, c, 'pick')) : undefined}
                        onClick={()=>multi ? setMultiSelIds(prev=>prev.includes(c.id)?prev.filter(x=>x!==c.id):(prev.length<need?[...prev,c.id]:prev)) : send({type:'resolve_effect',selectedCardIds:[c.id]})}>
                        <GameCard card={c} small artMap={artMap} selectable selected={multi && multiSelIds.includes(c.id)} />
                        <ZoomButton card={c} onZoom={setZoomedCard} small />
                      </div>
                    ))}
                  </div>
                  {multi
                    ? <button className="btn btn-primary" style={{fontSize:11}} disabled={multiSelIds.length!==need} onClick={()=>{send({type:'resolve_effect',selectedCardIds:multiSelIds});setMultiSelIds([]);}}>✓ Take {need}</button>
                    : <button className="btn btn-secondary" style={{fontSize:11}} onClick={()=>send({type:'resolve_effect',selectedCardIds:[]})}>Skip</button>}
                </div>
              );})()}

              {/* Beginning optional choices */}
              {pendingEffect.type==='beginning_optional_choices' && pendingEffect.choices && (() => {
                const choices = pendingEffect.choices;
                const isMulti = choices.length > 1;
                return (
                  <div>
                    <div style={{fontSize:11,color:'var(--c-muted)',marginBottom:6}}>
                      {isMulti ? 'Click cards to toggle activation (✓), then confirm:' : 'Choose whether to activate this beginning-of-turn effect:'}
                    </div>
                    <div style={{display:'flex',flexWrap:'wrap',gap:8,marginBottom:10}}>
                      {choices.map(ch => {
                        const stableCard = me?.stable?.find(c => c.id === ch.cardId);
                        const checked = multiSelIds.includes(ch.cardId);
                        return (
                          <button
                            key={ch.cardId}
                            type="button"
                            onClick={() => toggleMultiSel(ch.cardId)}
                            onMouseEnter={() => stableCard && setHoverCard(stableCard)}
                            onMouseLeave={() => setHoverCard(null)}
                            style={{
                              position:'relative', textAlign:'left', flex:'1 1 200px', maxWidth:280,
                              padding:'9px 34px 9px 10px', borderRadius:10, cursor:'pointer', color:'var(--c-text)',
                              background: checked ? 'rgba(79,255,160,0.14)' : 'rgba(255,255,255,0.04)',
                              border: checked ? '2px solid var(--c-green)' : '1.5px solid rgba(255,255,255,0.14)',
                              boxShadow: checked ? '0 0 14px rgba(79,255,160,0.22)' : 'none',
                              transition:'all 0.15s ease',
                            }}
                          >
                            <span
                              aria-hidden="true"
                              style={{
                                position:'absolute', top:6, right:6, width:20, height:20, borderRadius:'50%',
                                display:'flex', alignItems:'center', justifyContent:'center',
                                fontSize:12, fontWeight:900,
                                background: checked ? 'var(--c-green)' : 'rgba(255,255,255,0.08)',
                                color: checked ? '#0d0618' : 'rgba(255,255,255,0.35)',
                                border: checked ? '1.5px solid var(--c-green)' : '1.5px solid rgba(255,255,255,0.25)',
                              }}
                            >
                              ✓
                            </span>
                            <div style={{fontWeight:800,fontSize:12,color: checked ? 'var(--c-green)' : '#fff',marginBottom:2}}>
                              {stableCard?.emoji || '✨'} {ch.cardName}
                            </div>
                            <div style={{fontSize:11,color:'var(--c-muted)',lineHeight:1.4}}>
                              {ch.description?.slice(0,95)}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                    <div style={{display:'flex',gap:6,flexWrap:'wrap'}}>
                      {isMulti ? (
                        <>
                          <button
                            className="btn btn-primary"
                            style={{fontSize:11}}
                            disabled={multiSelIds.length === 0}
                            onClick={() => {
                              const ids = [...multiSelIds];
                              setMultiSelIds([]);
                              send({type:'resolve_effect',selectedCardIds:ids});
                            }}
                          >
                            ✓ Activate Selected ({multiSelIds.length})
                          </button>
                          <button className="btn btn-success" style={{fontSize:11}}
                            onClick={() => { setMultiSelIds([]); send({type:'resolve_effect',selectedCardIds:choices.map(c=>c.cardId)}); }}>
                            ✓ Activate All
                          </button>
                        </>
                      ) : (
                        <button className="btn btn-primary" style={{fontSize:11}}
                          onClick={() => { setMultiSelIds([]); send({type:'resolve_effect',selectedCardIds:[choices[0].cardId]}); }}>
                          ✓ Activate {choices[0].cardName}
                        </button>
                      )}
                      <button className="btn btn-secondary" style={{fontSize:11}}
                        onClick={() => { setMultiSelIds([]); send({type:'resolve_effect',selectedCardIds:[]}); }}>
                        {isMulti ? 'Skip All' : 'Skip'}
                      </button>
                    </div>
                  </div>
                );
              })()}

              {/* Rhinocorn: beginning destroy end turn */}
              {pendingEffect.type==='beginning_destroy_end_turn' && (
                <button className="btn btn-secondary" style={{fontSize:11}} onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{skip:true}})}>Skip</button>
              )}

              {/* Look top keep one */}
              {pendingEffect.type==='look_top_keep_one' && pendingEffect.options && (
                <div>
                  <div className="card-row" style={{display:'flex',flexWrap:'wrap',gap:5,marginBottom:8}}>
                    {pendingEffect.options.map(c=>(
                      <div key={c.id} onMouseEnter={()=>setHoverCard(c)} onMouseLeave={()=>setHoverCard(null)}
                        onContextMenu={e=>{ e.preventDefault(); setZoomedCard(c); }}
                        style={{position:'relative',display:'inline-block',cursor:'pointer',touchAction:'pan-y'}}
                        onPointerDown={ev=>beginCardDrag(ev, c, 'pick')}
                        onClick={()=>send({type:'resolve_effect',selectedCardIds:[c.id]})}>
                        <GameCard card={c} small artMap={artMap} selectable />
                        <ZoomButton card={c} onZoom={setZoomedCard} small />
                      </div>
                    ))}
                  </div>
                  <button className="btn btn-secondary" style={{fontSize:11}} onClick={()=>send({type:'resolve_effect',selectedCardIds:[]})}>Return all</button>
                </div>
              )}

              {/* Look deck return order */}
              {(pendingEffect.type==='look_deck_return_order'||pendingEffect.type==='look_deck_return_same') && pendingEffect.options && (
                <div>
                  <div className="card-row" style={{display:'flex',flexWrap:'wrap',gap:5,marginBottom:8}}>
                    {pendingEffect.options.map((c,i)=>(
                      <div key={c.id} onMouseEnter={()=>setHoverCard(c)} onMouseLeave={()=>setHoverCard(null)}
                        onContextMenu={e=>{ e.preventDefault(); setZoomedCard(c); }}
                        style={{cursor:'pointer',position:'relative',display:'inline-block'}}
                        onClick={()=>{
                          if(pendingEffect.type!=='look_deck_return_same'){
                            const cur=selCardId?selCardId.split(',').filter(Boolean):[];
                            if(!cur.includes(c.id)) setSelCardId([...cur,c.id].join(','));
                          }
                        }}>
                        <GameCard card={c} small artMap={artMap} selectable={pendingEffect.type!=='look_deck_return_same'} selected={selCardId?.includes(c.id)} />
                        <ZoomButton card={c} onZoom={setZoomedCard} small />
                        {selCardId?.includes(c.id) && (
                          <div style={{position:'absolute',top:2,left:2,background:'var(--c-purple)',color:'white',borderRadius:'50%',width:14,height:14,fontSize:8,display:'flex',alignItems:'center',justifyContent:'center',fontWeight:800}}>
                            {selCardId.split(',').indexOf(c.id)+1}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                  {pendingEffect.type==='look_deck_return_same'
                    ? <button className="btn btn-primary" style={{fontSize:11}} onClick={()=>send({type:'resolve_effect',selectedCardIds:[]})}>OK (return as-is)</button>
                    : <div style={{display:'flex',gap:6}}>
                        <button className="btn btn-primary" style={{fontSize:11}}
                          disabled={(selCardId?.split(',').filter(Boolean).length||0)!==pendingEffect.options.length}
                          onClick={()=>{send({type:'resolve_effect',selectedCardIds:selCardId?.split(',').filter(Boolean)||[]});setSelCardId(null);}}>
                          ✓ Confirm Order
                        </button>
                        <button className="btn btn-secondary" style={{fontSize:11}} onClick={()=>send({type:'resolve_effect',selectedCardIds:[]})}>Return as-is</button>
                      </div>
                  }
                </div>
              )}

              {/* Fortune Teller: return a chosen subset to the top, rest to discard */}
              {pendingEffect.type==='look_deck_discard_or_return' && pendingEffect.options && (
                <div>
                  <div className="card-row" style={{display:'flex',flexWrap:'wrap',gap:5,marginBottom:8}}>
                    {pendingEffect.options.map(c=>(
                      <div key={c.id} onMouseEnter={()=>setHoverCard(c)} onMouseLeave={()=>setHoverCard(null)}
                        onContextMenu={e=>{ e.preventDefault(); setZoomedCard(c); }}
                        style={{position:'relative',display:'inline-block',cursor:'pointer'}}
                        onClick={()=>toggleMultiSel(c.id)}>
                        <GameCard card={c} small artMap={artMap} selectable selected={multiSelIds.includes(c.id)} />
                        <ZoomButton card={c} onZoom={setZoomedCard} small />
                      </div>
                    ))}
                  </div>
                  <button className="btn btn-primary" style={{fontSize:11}}
                    onClick={()=>{ send({type:'resolve_effect',selectedCardIds:multiSelIds}); setMultiSelIds([]); }}>
                    ✓ {multiSelIds.length ? `Return ${multiSelIds.length} to top, discard ${pendingEffect.options.length-multiSelIds.length}` : 'Discard all'}
                  </button>
                </div>
              )}

              {/* Black Market (step 1): choose up to 2 cards from the revealed hand */}
              {pendingEffect.type==='black_market' && pendingEffect.revealedHand && (
                <div>
                  <div className="card-row" style={{display:'flex',flexWrap:'wrap',gap:5,marginBottom:8}}>
                    {pendingEffect.revealedHand.map(c=>(
                      <div key={c.id} onMouseEnter={()=>setHoverCard(c)} onMouseLeave={()=>setHoverCard(null)}
                        onContextMenu={e=>{ e.preventDefault(); setZoomedCard(c); }}
                        style={{position:'relative',display:'inline-block',cursor:'pointer'}}
                        onClick={()=>toggleMultiSel(c.id)}>
                        <GameCard card={c} small artMap={artMap} selectable selected={multiSelIds.includes(c.id)} />
                        <ZoomButton card={c} onZoom={setZoomedCard} small />
                      </div>
                    ))}
                  </div>
                  <button className="btn btn-danger" style={{fontSize:11}} disabled={!multiSelIds.length}
                    onClick={()=>{ send({type:'resolve_effect',selectedCardIds:multiSelIds.slice(0,2)}); setMultiSelIds([]); }}>
                    Pull {Math.min(multiSelIds.length,2)} card{Math.min(multiSelIds.length,2)===1?'':'s'} ({Math.min(multiSelIds.length,2)}/2)
                  </button>
                </div>
              )}

              {/* No-selection action buttons for alt-base-deck pendings */}
              {['black_market_counter','search_unicorn_on_leave'].includes(pendingEffect.type) && (
                <button className="btn btn-primary" style={{fontSize:11,marginTop:4}}
                  onClick={()=>send({type:'resolve_effect',selectedCardIds:[]})}>
                  {pendingEffect.type==='black_market_counter' ? '🃏 Pull a random card back' : '🦊 Search the deck for a Unicorn'}
                </button>
              )}

              {/* Look and take */}
              {pendingEffect.type==='look_and_take' && pendingEffect.revealedHand && (
                <div>
                  <div className="card-row" style={{display:'flex',flexWrap:'wrap',gap:5,marginBottom:8}}>
                    {pendingEffect.revealedHand.map(c=>(
                      <div key={c.id} onMouseEnter={()=>setHoverCard(c)} onMouseLeave={()=>setHoverCard(null)}
                        onContextMenu={e=>{ e.preventDefault(); setZoomedCard(c); }}
                        style={{position:'relative',display:'inline-block',cursor:'pointer',touchAction:'pan-y'}}
                        onPointerDown={ev=>beginCardDrag(ev, c, 'pick')}
                        onClick={()=>send({type:'resolve_effect',selectedCardIds:[c.id]})}>
                        <GameCard card={c} small artMap={artMap} selectable />
                        <ZoomButton card={c} onZoom={setZoomedCard} small />
                      </div>
                    ))}
                  </div>
                  <button className="btn btn-secondary" style={{fontSize:11}} onClick={()=>send({type:'resolve_effect',selectedCardIds:[]})}>Skip</button>
                </div>
              )}

              {/* Take one from list */}
              {pendingEffect.type==='take_one_from_list' && pendingEffect.options && (
                <div>
                  <div className="card-row" style={{display:'flex',flexWrap:'wrap',gap:5,marginBottom:8}}>
                    {pendingEffect.options.map(c=>(
                      <div key={c.id} onMouseEnter={()=>setHoverCard(c)} onMouseLeave={()=>setHoverCard(null)}
                        onContextMenu={e=>{ e.preventDefault(); setZoomedCard(c); }}
                        style={{position:'relative',display:'inline-block',cursor:'pointer',touchAction:'pan-y'}}
                        onPointerDown={ev=>beginCardDrag(ev, c, 'pick')}
                        onClick={()=>send({type:'resolve_effect',selectedCardIds:[c.id]})}>
                        <GameCard card={c} small artMap={artMap} selectable />
                        <ZoomButton card={c} onZoom={setZoomedCard} small />
                      </div>
                    ))}
                  </div>
                  <button className="btn btn-secondary" style={{fontSize:11}} onClick={()=>send({type:'resolve_effect',selectedCardIds:[]})}>Skip</button>
                </div>
              )}

              {/* Hand discard (select from hand then confirm) — single card only */}
              {(['discard','end_discard','discard_extra_turn_pending','target_discard',
                'discard_then_draw_beginning','discard_choice'].includes(pendingEffect.type) ||
                (['discard_then_steal','discard_remove_from_game','discard_then_nursery',
                  'discard_look_top_three_keep_one','discard_then_search_upgrade_into_stable',
                  'discard_search_magic_play','discard_unicorn_revive_unicorn_end_turn',
                  'discard_pull_random_from_opponent','discard_then_sacrifice_downgrade',
                  'move_hand_to_bottom_deck','play_upgrade_from_hand',
                 ].includes(pendingEffect.type) && !pendingEffect.discardDone)
              ) && !isMultiSelEffect && (
                <>
                  <button className="btn btn-danger" disabled={!selCardId} style={{marginTop:4}}
                    onClick={()=>{ send({type:'resolve_effect',selectedCardIds:[selCardId]}); setSelCardId(null); }}>
                    {pendingEffect.type==='move_hand_to_bottom_deck' ? 'Move Selected Card to Bottom of Deck'
                      : pendingEffect.type==='play_upgrade_from_hand' ? 'Play Selected Card'
                      : 'Discard Selected Card'}
                  </button>
                  {pendingEffect.type==='discard_then_draw_beginning' && (
                    <button className="btn btn-secondary" style={{fontSize:11,marginTop:4}}
                      onClick={()=>send({type:'resolve_effect',selectedCardIds:[]})}>
                      Skip (hand empty)
                    </button>
                  )}
                  {pendingEffect.optional && pendingEffect.type!=='discard_then_draw_beginning' && (
                    <button className="btn btn-secondary" style={{fontSize:11,marginTop:4}}
                      onClick={()=>{ send({type:'resolve_effect',selectedCardIds:[],extra:{skip:true}}); setSelCardId(null); }}>
                      Skip
                    </button>
                  )}
                </>
              )}

              {/* Multi-discard: confirm selection from hand */}
              {isMultiSelEffect && !pendingEffect.sacrificeDone && !pendingEffect.discardDone && (
                <div style={{display:'flex',gap:6,flexWrap:'wrap',marginTop:4}}>
                  <button className="btn btn-danger" disabled={multiSelIds.length===0}
                    onClick={()=>{ send({type:'resolve_effect',selectedCardIds:multiSelIds}); setMultiSelIds([]); }}>
                    Confirm Selection ({multiSelIds.length}{pendingEffect.amount ? ` / ${pendingEffect.amount}` : ''} selected)
                  </button>
                  {/* 'discard'/'end_discard' are always a fixed, mandatory amount
                      (never "any number") — offering a 0 shortcut for those is
                      misleading, since it just errors unless nothing is actually
                      owed. The three below are genuine "discard any number,
                      including zero" effects. */}
                  {['discard_n_others_discard_n','discard_n_draw_n_extra_turn','discard_up_to_two_force_sacrifice'].includes(pendingEffect.type) && (
                    <button className="btn btn-secondary" style={{fontSize:11}} onClick={()=>{send({type:'resolve_effect',selectedCardIds:[]});setMultiSelIds([]);}}>Discard 0</button>
                  )}
                  {pendingEffect.optional && (
                    <button className="btn btn-secondary" style={{fontSize:11}}
                      onClick={()=>{ send({type:'resolve_effect',selectedCardIds:[],extra:{skip:true}}); setMultiSelIds([]); }}>
                      Skip
                    </button>
                  )}
                </div>
              )}

              {/* Optional destroy/skip */}
              {(pendingEffect.type==='all_may_destroy_unicorn'||pendingEffect.type==='may_destroy_optional') && (
                <button className="btn btn-secondary" style={{fontSize:11,marginTop:4}}
                  onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{}})}>Skip (don't destroy)</button>
              )}

              {/* Player target buttons */}
              {['destroy_three_add_three_babies','destroy_all_basics_one_player'].includes(pendingEffect.type) && (
                <div style={{display:'flex',gap:6,flexWrap:'wrap',marginTop:4}}>
                  {opponents.map(p=>(
                    <button key={p} className="btn btn-danger" style={{fontSize:11}}
                      onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{targetPlayerId:p}})}>
                      Target {state.players[p].name}
                    </button>
                  ))}
                </div>
              )}

              {/* choose_players_draw_each: multi-checkbox player picker (Unicorn Rainbow Princess) */}
              {(pendingEffect.type==='choose_players_draw_each' || pendingEffect.type==='choose_players_force_sacrifice' || pendingEffect.type==='spring_cleaning_players') && (
                <div>
                  <div style={{fontSize:11,color:'var(--c-muted)',marginBottom:6}}>{pendingEffect.type==='choose_players_force_sacrifice' ? `Check up to ${pendingEffect.maxPlayers} player${pendingEffect.maxPlayers===1?'':'s'} who must sacrifice a Unicorn:` : pendingEffect.type==='spring_cleaning_players' ? 'Check players — you DISCARD 1 card per chosen player, then DESTROY a Unicorn in each of their stables:' : 'Check players who will draw 1 card:'}</div>
                  <div style={{display:'flex',flexDirection:'column',gap:5,marginBottom:8}}>
                    {state.playerOrder.filter(p=>pendingEffect.type!=='choose_players_force_sacrifice' || pendingEffect.candidates.includes(p)).map(p=>(
                      <label key={p} style={{display:'flex',alignItems:'center',gap:8,cursor:'pointer',fontSize:12,padding:'4px 8px',borderRadius:6,background:chosenPlayerIds.includes(p)?'rgba(180,79,255,0.18)':'rgba(255,255,255,0.04)',border:`1px solid ${chosenPlayerIds.includes(p)?'rgba(180,79,255,0.5)':'rgba(255,255,255,0.08)'}`}}>
                        <input type="checkbox" checked={chosenPlayerIds.includes(p)} disabled={pendingEffect.type==='choose_players_force_sacrifice' && !chosenPlayerIds.includes(p) && chosenPlayerIds.length>=pendingEffect.maxPlayers} onChange={()=>setChosenPlayerIds(prev=>prev.includes(p)?prev.filter(x=>x!==p):[...prev,p])} />
                        {state.players[p].name}{p===effectivePid?' (you)':''}
                      </label>
                    ))}
                  </div>
                  <div style={{display:'flex',gap:6}}>
                    <button className="btn btn-primary" style={{fontSize:11}}
                      onClick={()=>{send({type:'resolve_effect',selectedCardIds:[],extra:{chosenPlayerIds}});setChosenPlayerIds([]);}}>
                      ✓ Confirm ({chosenPlayerIds.length} {pendingEffect.type==='choose_players_force_sacrifice' ? 'sacrifice' : pendingEffect.type==='spring_cleaning_players' ? 'target'+(chosenPlayerIds.length===1?'':'s') : 'draw'})
                    </button>
                    {pendingEffect.type!=='spring_cleaning_players' && (
                    <button className="btn btn-secondary" style={{fontSize:11}}
                      onClick={()=>{send({type:'resolve_effect',selectedCardIds:[],extra:{chosenPlayerIds:[]}});setChosenPlayerIds([]);}}>
                      {pendingEffect.type==='choose_players_force_sacrifice' ? 'Choose nobody' : 'Skip (none draw)'}
                    </button>
                    )}
                  </div>
                </div>
              )}

              {/* ── Choice card A/B buttons ───────────────────────────────────── */}
              {[
                'choice_steal_baby_or_revive_basic',
                'choice_discard_hand_draw3_or_trade_hands',
                'choice_steal_upgrade_or_move_downgrade',
                'choice_force_all_discard_or_draw',
                'choice_sacrifice_destroy_or_revive_from_discard',
                'choice_draw3_discard1_or_add_from_discard',
                'choice_discard3_extra_turn_or_move_steal_unicorn',
                'choice_reveal_all_hands_or_take_from_all',
                'choice_revive_unicorn_or_two_unicorns_to_hand',
                'choice_sacrifice_downgrade_or_return_hand',
                'choice_draw_two_or_play_basic',
              ].includes(pendingEffect?.type) && !choiceStep && (() => {
                const labelMap = {
                  choice_steal_baby_or_revive_basic:['Steal Baby Unicorn','Revive Basic from Discard'],
                  choice_discard_hand_draw3_or_trade_hands:['Discard Hand, Draw 3','Trade Hands with Player'],
                  choice_steal_upgrade_or_move_downgrade:['Steal an Upgrade','Move a Downgrade to Opponent'],
                  choice_force_all_discard_or_draw:['Force All Opponents Discard 1','All Players Draw 1'],
                  choice_sacrifice_destroy_or_revive_from_discard:['Sacrifice + Destroy Unicorn','Revive Unicorn from Discard'],
                  choice_draw3_discard1_or_add_from_discard:['Draw 3, Discard 1','Take Card from Discard'],
                  choice_discard3_extra_turn_or_move_steal_unicorn:['Discard 3, Extra Turn','Move Own Unicorn + Steal One'],
                  choice_reveal_all_hands_or_take_from_all:['Reveal All Hands','Take 1 from Each Opponent'],
                  choice_revive_unicorn_or_two_unicorns_to_hand:['Revive Unicorn into Stable','Return 2 Unicorns to Hand'],
                  choice_sacrifice_downgrade_or_return_hand:['Sacrifice a Downgrade','Return a Card to Hand'],
                  choice_draw_two_or_play_basic:['Draw 2 Cards','Play Basic Unicorn Free'],
                };
                const [labelA, labelB] = labelMap[pendingEffect.type] || ['Option A','Option B'];
                // Options that need a stable/hand/player target beyond the button
                // click itself are routed into a follow-up picker (choiceStep) —
                // see the "Choice-card follow-up" block below and the matching
                // cases in handleStableClick — instead of sending an incomplete
                // resolve_effect that the server can only ever reject.
                const followupA = ['choice_steal_baby_or_revive_basic','choice_steal_upgrade_or_move_downgrade','choice_sacrifice_downgrade_or_return_hand'].includes(pendingEffect.type);
                const followupB = ['choice_discard_hand_draw3_or_trade_hands','choice_steal_upgrade_or_move_downgrade','choice_sacrifice_downgrade_or_return_hand','choice_draw_two_or_play_basic'].includes(pendingEffect.type);
                return (
                  <div style={{display:'flex',gap:6,flexWrap:'wrap',marginTop:8}}>
                    <button className="btn btn-primary" style={{fontSize:12}}
                      onClick={()=> followupA
                        ? setChoiceStep('a')
                        : send({type:'resolve_effect',selectedCardIds:multiSelIds.length?multiSelIds:selCardId?[selCardId]:[],extra:{choice:'a',targetPlayerId:tgtPid}})}>
                      A: {labelA}
                    </button>
                    <button className="btn btn-secondary" style={{fontSize:12}}
                      onClick={()=> followupB
                        ? setChoiceStep(pendingEffect.type==='choice_steal_upgrade_or_move_downgrade' ? 'b_pick_card' : 'b')
                        : send({type:'resolve_effect',selectedCardIds:[],extra:{choice:'b',targetPlayerId:tgtPid}})}>
                      B: {labelB}
                    </button>
                    <button className="btn btn-secondary" style={{fontSize:11,opacity:0.6}}
                      onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{skip:true}})}>
                      Skip
                    </button>
                  </div>
                );
              })()}

              {/* ── Choice-card follow-up target selection ──────────────────────
                  Cutthroat Captain (A: steal a Baby Unicorn from any stable) */}
              {choiceStep === 'a' && pendingEffect?.type === 'choice_steal_baby_or_revive_basic' && (
                <div style={{marginTop:6}}>
                  <div style={{fontSize:11,color:'var(--c-yellow)',marginBottom:6}}>👆 Click a Baby Unicorn in any stable to STEAL</div>
                  <button className="btn btn-secondary" style={{fontSize:11}} onClick={()=>setChoiceStep(null)}>✕ Cancel</button>
                </div>
              )}

              {/* Pillaging Pirate (A: steal an Upgrade from any stable) */}
              {choiceStep === 'a' && pendingEffect?.type === 'choice_steal_upgrade_or_move_downgrade' && (
                <div style={{marginTop:6}}>
                  <div style={{fontSize:11,color:'var(--c-yellow)',marginBottom:6}}>👆 Click an Upgrade in any stable to STEAL</div>
                  <button className="btn btn-secondary" style={{fontSize:11}} onClick={()=>setChoiceStep(null)}>✕ Cancel</button>
                </div>
              )}
              {/* Pillaging Pirate (B step 1: click your own Downgrade to move) */}
              {choiceStep === 'b_pick_card' && pendingEffect?.type === 'choice_steal_upgrade_or_move_downgrade' && (
                <div style={{marginTop:6}}>
                  <div style={{fontSize:11,color:'var(--c-yellow)',marginBottom:6}}>👆 Click a Downgrade in YOUR stable to move</div>
                  <button className="btn btn-secondary" style={{fontSize:11}} onClick={()=>setChoiceStep(null)}>✕ Cancel</button>
                </div>
              )}
              {/* Pillaging Pirate (B step 2: pick which opponent receives it) */}
              {choiceStep?.choice === 'b' && choiceStep?.cardId && pendingEffect?.type === 'choice_steal_upgrade_or_move_downgrade' && (
                <div style={{display:'flex',gap:6,flexWrap:'wrap',marginTop:6}}>
                  {opponents.map(p=>(
                    <button key={p} className="btn btn-danger" style={{fontSize:11}}
                      onClick={()=>{ send({type:'resolve_effect',selectedCardIds:[choiceStep.cardId],extra:{choice:'b',targetPlayerId:p}}); setChoiceStep(null); }}>
                      Move downgrade to {state.players[p]?.name}
                    </button>
                  ))}
                  <button className="btn btn-secondary" style={{fontSize:11}} onClick={()=>setChoiceStep(null)}>✕ Cancel</button>
                </div>
              )}

              {/* Hornswoggler (B: pick a player to trade hands with) */}
              {choiceStep === 'b' && pendingEffect?.type === 'choice_discard_hand_draw3_or_trade_hands' && (
                <div style={{display:'flex',gap:6,flexWrap:'wrap',marginTop:6}}>
                  {opponents.map(p=>(
                    <button key={p} className="btn btn-danger" style={{fontSize:11}}
                      onClick={()=>{ send({type:'resolve_effect',selectedCardIds:[],extra:{choice:'b',targetPlayerId:p}}); setChoiceStep(null); }}>
                      Trade hands with {state.players[p]?.name}
                    </button>
                  ))}
                  <button className="btn btn-secondary" style={{fontSize:11}} onClick={()=>setChoiceStep(null)}>✕ Cancel</button>
                </div>
              )}

              {/* Bungee Jumping (A: sacrifice own Downgrade / B: return own card to hand) */}
              {(choiceStep === 'a' || choiceStep === 'b') && pendingEffect?.type === 'choice_sacrifice_downgrade_or_return_hand' && (
                <div style={{marginTop:6}}>
                  <div style={{fontSize:11,color:'var(--c-yellow)',marginBottom:6}}>
                    👆 {choiceStep==='a' ? 'Click a Downgrade in YOUR stable to SACRIFICE' : 'Click any card in YOUR stable to return to hand'}
                  </div>
                  <button className="btn btn-secondary" style={{fontSize:11}} onClick={()=>setChoiceStep(null)}>✕ Cancel</button>
                </div>
              )}

              {/* First Mer-mate (B: select a Basic Unicorn from hand, then confirm) */}
              {choiceStep === 'b' && pendingEffect?.type === 'choice_draw_two_or_play_basic' && (
                <div style={{marginTop:6}}>
                  <div style={{fontSize:11,color:'var(--c-yellow)',marginBottom:6}}>Select a Basic Unicorn from your hand, then confirm:</div>
                  <button className="btn btn-danger" disabled={!selCardId}
                    onClick={()=>{ send({type:'resolve_effect',selectedCardIds:[selCardId],extra:{choice:'b'}}); setSelCardId(null); setChoiceStep(null); }}>
                    Play Selected Card
                  </button>
                  <button className="btn btn-secondary" style={{fontSize:11,marginLeft:6}} onClick={()=>setChoiceStep(null)}>✕ Cancel</button>
                </div>
              )}

              {/* ── Opponent-picker for single-target beginning effects ──────────
                  The Bitchiest Unicorn / Pony Play / Royal Hooves / Poltergeist Swipe:
                  each needs exactly one target player and nothing else. */}
              {['force_opponent_discard','pull_random_skip_draw','pull_random_instead_of_draw','skip_draw_pull_random']
                .includes(pendingEffect?.type) && (
                <div style={{display:'flex',gap:6,flexWrap:'wrap',marginTop:6}}>
                  {opponents.map(p=>(
                    <button key={p} className="btn btn-danger" style={{fontSize:11}}
                      onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{targetPlayerId:p}})}>
                      Target {state.players[p]?.name}
                    </button>
                  ))}
                </div>
              )}

              {/* Polyamorous Unicorn: pick which player's stable to move to, then optionally steal a unicorn from them */}
              {pendingEffect?.type==='move_self_steal_unicorn' && !tgtPid && (
                <div style={{marginTop:6}}>
                  <div style={{display:'flex',gap:6,flexWrap:'wrap'}}>
                    {opponents.map(p=>(
                      <button key={p} className="btn btn-primary" style={{fontSize:11}}
                        onClick={()=>setTgtPid(p)}>
                        → {state.players[p]?.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {pendingEffect?.type==='move_self_steal_unicorn' && tgtPid && (
                <div style={{fontSize:11,color:'var(--c-yellow)',marginTop:6}}>
                  👆 Click a unicorn in {state.players[tgtPid]?.name}'s stable to STEAL it (required){!state.players[tgtPid]?.stable.some(c=>['baby_unicorn','basic_unicorn','magical_unicorn'].includes(c.type) && c.id!==pendingEffect.sourceCardId) && <> — nothing to steal there: <button className="btn btn-secondary" style={{fontSize:10,padding:'2px 6px',display:'inline'}} onClick={()=>{ send({type:'resolve_effect',selectedCardIds:[],extra:{targetPlayerId:tgtPid}}); setTgtPid(null); }}>just move</button></>}
                </div>
              )}

              {/* White Elephantcorn / Playful Puppet Unicorn / Orcicorn Raider / Gift Receipt:
                  step 1 prompt + step 2 opponent picker (+ step 3 for Orcicorn Raider's optional steal) */}
              {['move_downgrade_to_opponent','move_downgrade_steal_upgrade','move_own_card_pull_from_that_player','move_own_unicorn_to_opponent'].includes(pendingEffect?.type) && !downgradeMoveState && (
                <div style={{fontSize:11,color:'var(--c-yellow)',marginTop:6}}>
                  👆 Click a {['move_own_card_pull_from_that_player','move_own_unicorn_to_opponent'].includes(pendingEffect.type) ? (pendingEffect.type==='move_own_unicorn_to_opponent'?'Unicorn':'card') : 'Downgrade'} in YOUR stable to move
                </div>
              )}
              {['move_downgrade_to_opponent','move_own_card_pull_from_that_player','move_own_unicorn_to_opponent'].includes(pendingEffect?.type) && downgradeMoveState && !downgradeMoveState.targetPlayerId && (
                <div style={{display:'flex',gap:6,flexWrap:'wrap',marginTop:6}}>
                  {opponents.map(p=>(
                    <button key={p} className="btn btn-danger" style={{fontSize:11}}
                      onClick={()=>{ send({type:'resolve_effect',selectedCardIds:[downgradeMoveState.cardId],extra:{targetPlayerId:p}}); setDowngradeMoveState(null); }}>
                      Move to {state.players[p]?.name}
                    </button>
                  ))}
                  <button className="btn btn-secondary" style={{fontSize:11}} onClick={()=>setDowngradeMoveState(null)}>✕ Cancel</button>
                </div>
              )}
              {pendingEffect?.type==='move_downgrade_steal_upgrade' && downgradeMoveState && !downgradeMoveState.targetPlayerId && (
                <div style={{display:'flex',gap:6,flexWrap:'wrap',marginTop:6}}>
                  {opponents.map(p=>(
                    <button key={p} className="btn btn-primary" style={{fontSize:11}}
                      onClick={()=>setDowngradeMoveState(s=>({...s,targetPlayerId:p}))}>
                      → {state.players[p]?.name}
                    </button>
                  ))}
                  <button className="btn btn-secondary" style={{fontSize:11}} onClick={()=>setDowngradeMoveState(null)}>✕ Cancel</button>
                </div>
              )}
              {pendingEffect?.type==='move_downgrade_steal_upgrade' && downgradeMoveState?.targetPlayerId && (
                <div style={{fontSize:11,color:'var(--c-yellow)',marginTop:6}}>
                  👆 Click an Upgrade in {state.players[downgradeMoveState.targetPlayerId]?.name}'s stable to STEAL it (required){!state.players[downgradeMoveState.targetPlayerId]?.stable.some(c=>c.type==='upgrade') && <> — nothing to steal there: <button className="btn btn-secondary" style={{fontSize:10,padding:'2px 6px',display:'inline'}} onClick={()=>{ send({type:'resolve_effect',selectedCardIds:[downgradeMoveState.cardId],extra:{targetPlayerId:downgradeMoveState.targetPlayerId}}); setDowngradeMoveState(null); }}>just move</button></>}
                </div>
              )}

              {/* ── Skip buttons for optional beginning effects ───────────────── */}
              {['sacrifice_self_take_extra_turn','move_unicorn_to_deck_draw',
                'nursery_skip_action','force_opponent_discard','move_self_steal_unicorn',
                'pull_random_skip_draw','sacrifice_unicorn_draw_three','sacrifice_self_steal_unicorn',
                'pull_random_instead_of_draw','discard_pull_random_from_opponent',
                'discard_then_sacrifice_downgrade','skip_draw_pull_random',
                'discard_three_remove_from_game','sacrifice_unicorn_or_self_return',
                'choose_opponent_discard',
              ].includes(pendingEffect?.type) && (
                <button className="btn btn-secondary" style={{fontSize:11,marginTop:6}}
                  onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{skip:true}})}>
                  Skip
                </button>
              )}

              {/* ── Annoying Flying Unicorn: pick opponent to force discard ─── */}
              {pendingEffect?.type==='choose_opponent_discard' && (
                <div style={{display:'flex',gap:6,flexWrap:'wrap',marginTop:6}}>
                  {opponents.map(p=>(
                    <button key={p} className="btn btn-danger" style={{fontSize:11}}
                      onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{targetPlayerId:p}})}>
                      Force {state.players[p]?.name} to discard
                    </button>
                  ))}
                </div>
              )}

              {/* ── Vagabond Unicorn: pick opponent to pull a random card from (after discard) ── */}
              {pendingEffect?.type==='discard_pull_random_from_opponent' && pendingEffect.discardDone && (
                <div style={{display:'flex',gap:6,flexWrap:'wrap',marginTop:6}}>
                  {opponents.map(p=>(
                    <button key={p} className="btn btn-danger" style={{fontSize:11}}
                      onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{targetPlayerId:p}})}>
                      Pull random from {state.players[p]?.name}
                    </button>
                  ))}
                </div>
              )}

              {/* ── Americorn: pick opponent to pull a random card from ──────── */}
              {pendingEffect?.type==='give_card_to_player' && isMyEffect && (
                <div style={{display:'flex',gap:6,flexWrap:'wrap',alignItems:'center',marginTop:6}}>
                  {pendingEffect.card && (
                    <div style={{position:'relative',display:'inline-block'}} onContextMenu={e=>{ e.preventDefault(); setZoomedCard(pendingEffect.card); }}>
                      <GameCard card={pendingEffect.card} artMap={artMap} small />
                      <ZoomButton card={pendingEffect.card} onZoom={setZoomedCard} small />
                    </div>
                  )}
                  {opponents.map(p=>(
                    <button key={p} className="btn btn-primary" style={{fontSize:11}}
                      onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{targetPlayerId:p}})}>
                      Give to {state.players[p]?.name}
                    </button>
                  ))}
                </div>
              )}
              {pendingEffect?.type==='choose_opponent_pull_random' && (
                <div style={{display:'flex',gap:6,flexWrap:'wrap',marginTop:6}}>
                  {opponents.map(p=>(
                    <button key={p} className="btn btn-danger" style={{fontSize:11}}
                      onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{targetPlayerId:p}})}>
                      Pull random from {state.players[p]?.name}
                    </button>
                  ))}
                  <button className="btn btn-secondary" style={{fontSize:11}}
                    onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{skip:true}})}>
                    Skip
                  </button>
                </div>
              )}

              {/* ── Mother Goose Unicorn: confirm/skip, no selection needed ──── */}
              {pendingEffect?.type==='take_from_nursery' && (
                <div style={{display:'flex',gap:6,flexWrap:'wrap',marginTop:6}}>
                  <button className="btn btn-primary" style={{fontSize:11}}
                    onClick={()=>send({type:'resolve_effect',selectedCardIds:[]})}>
                    🍼 Bring a Baby Unicorn from the Nursery
                  </button>
                  <button className="btn btn-secondary" style={{fontSize:11}}
                    onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{skip:true}})}>
                    Skip
                  </button>
                </div>
              )}

              {/* ── Chainsaw Massicorn: confirm/skip, no selection needed ────── */}
              {pendingEffect?.type==='draw_per_basic_in_stable' && (
                <div style={{display:'flex',gap:6,flexWrap:'wrap',marginTop:6}}>
                  <button className="btn btn-primary" style={{fontSize:11}}
                    onClick={()=>send({type:'resolve_effect',selectedCardIds:[]})}>
                    🎴 Draw {pendingEffect.amount} card{pendingEffect.amount===1?'':'s'}
                  </button>
                  <button className="btn btn-secondary" style={{fontSize:11}}
                    onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{skip:true}})}>
                    Skip
                  </button>
                </div>
              )}

              {/* ── Rainbow Unicorn: pick a Basic Unicorn from hand, then confirm ── */}
              {pendingEffect?.type==='play_basic_from_hand' && (
                <div style={{display:'flex',gap:6,flexWrap:'wrap',marginTop:6}}>
                  <button className="btn btn-danger" disabled={!selCardId} style={{fontSize:11}}
                    onClick={()=>{ send({type:'resolve_effect',selectedCardIds:[selCardId]}); setSelCardId(null); }}>
                    Play Selected Basic Unicorn
                  </button>
                  <button className="btn btn-secondary" style={{fontSize:11}}
                    onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{skip:true}})}>
                    Skip
                  </button>
                </div>
              )}

              {/* ── Dominatrix Whip: step 1 skip (optional effect, no valid/desired move) ── */}
              {pendingEffect?.type==='move_unicorn_any_stable_not_own' && !dominatrixState && pendingEffect.optional && (
                <div style={{marginTop:6}}>
                  <button className="btn btn-secondary" style={{fontSize:11}}
                    onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{skip:true}})}>
                    Skip
                  </button>
                </div>
              )}

              {/* ── Dominatrix Whip: step 2 — pick destination player (any stable but your own) ── */}
              {pendingEffect?.type==='move_unicorn_any_stable_not_own' && dominatrixState && (
                <div style={{display:'flex',gap:6,flexWrap:'wrap',marginTop:6}}>
                  {opponents.map(p=>(
                    <button key={p} className="btn btn-danger" style={{fontSize:11}}
                      onClick={()=>{
                        send({type:'resolve_effect',selectedCardIds:[dominatrixState.sourceCardId],
                          extra:{sourcePlayerId:dominatrixState.sourcePlayerId,targetPlayerId:p}});
                        setDominatrixState(null);
                      }}>
                      Move to {state.players[p]?.name}
                    </button>
                  ))}
                  <button className="btn btn-secondary" style={{fontSize:11}} onClick={()=>setDominatrixState(null)}>
                    ✕ Cancel
                  </button>
                </div>
              )}

              {/* ── Critical Hit: activate or skip ───────────────────────────── */}
              {pendingEffect?.type==='critical_hit_optional' && isMyEffect && (
                <div style={{display:'flex',gap:6,flexWrap:'wrap',marginTop:8}}>
                  <button className="btn btn-primary" style={{fontSize:12}}
                    onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{}})}>
                    ⚔️ Activate — Sacrifice Critical Hit, replay last Magic
                  </button>
                  <button className="btn btn-secondary" style={{fontSize:11}}
                    onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{skip:true}})}>
                    Skip
                  </button>
                </div>
              )}

              {/* ── Shark With a Horn: activate (sacrifice, then destroy) or skip ── */}
              {pendingEffect?.type==='sacrifice_self_destroy_unicorn' && isMyEffect && (
                <div style={{display:'flex',gap:6,flexWrap:'wrap',marginTop:8}}>
                  <button className="btn btn-primary" style={{fontSize:12}}
                    onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{}})}>
                    🦈 Activate — Sacrifice this card, then DESTROY a Unicorn
                  </button>
                  <button className="btn btn-secondary" style={{fontSize:11}}
                    onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{skip:true}})}>
                    Skip
                  </button>
                </div>
              )}

              {/* ── Stowaway Unicorn: activate (draw + reveal) or skip ─────────── */}
              {pendingEffect?.type==='draw_reveal_if_unicorn_upgrade_downgrade_into_stable' && isMyEffect && (
                <div style={{display:'flex',gap:6,flexWrap:'wrap',marginTop:8}}>
                  <button className="btn btn-primary" style={{fontSize:12}}
                    onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{}})}>
                    🎒 Activate — Draw and reveal a card
                  </button>
                  <button className="btn btn-secondary" style={{fontSize:11}}
                    onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{skip:true}})}>
                    Skip
                  </button>
                </div>
              )}

              {/* ── Ghost Guide: optional draw + reveal (Upgrade/Downgrade goes straight into the Stable) ── */}
              {pendingEffect?.type==='draw_reveal_if_upgrade_downgrade_into_stable' && isMyEffect && (
                <div style={{display:'flex',gap:6,flexWrap:'wrap',marginTop:8}}>
                  <button className="btn btn-primary" style={{fontSize:12}}
                    onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{}})}>
                    👻 Draw and reveal a card
                  </button>
                  <button className="btn btn-secondary" style={{fontSize:11}}
                    onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{skip:true}})}>
                    Skip
                  </button>
                </div>
              )}

              {/* ── Dragon Turtle Unicorn / Paranormal Affection: optional draw ── */}
              {pendingEffect?.type==='draw_n_optional' && isMyEffect && (
                <div style={{display:'flex',gap:6,flexWrap:'wrap',marginTop:8}}>
                  <button className="btn btn-primary" style={{fontSize:12}}
                    onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{}})}>
                    🃏 Draw {pendingEffect.amount||1} card{(pendingEffect.amount||1)>1?'s':''}
                  </button>
                  <button className="btn btn-secondary" style={{fontSize:11}}
                    onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{skip:true}})}>
                    Skip
                  </button>
                </div>
              )}

              {/* ── Chainsaw Unicorn / Targeted Destruction etc: optional skip ── */}
              {pendingEffect?.type==='destroy_upgrade_or_sacrifice_downgrade' && pendingEffect.optional && isMyEffect && (
                <div style={{marginTop:6}}>
                  <button className="btn btn-secondary" style={{fontSize:11}}
                    onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{skip:true}})}>
                    Skip
                  </button>
                </div>
              )}

              {/* ── choose_destroy / choose_steal / choose_return: "you may" skip ──
                  (e.g. Stabby the Unicorn, Dragon Unicorn, Berserkercorn, Paladin
                  Unicorn, Alluring Narwhal, Shark With a Horn) — these previously had
                  no way to decline at all, forcing a target pick even on cards whose
                  text says "you may". ──────────────────────────────────────────── */}
              {['choose_destroy','choose_steal','choose_return'].includes(pendingEffect?.type) && pendingEffect.optional && isMyEffect && (
                <div style={{marginTop:6}}>
                  <button className="btn btn-secondary" style={{fontSize:11}}
                    onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{skip:true}})}>
                    Skip
                  </button>
                </div>
              )}

              {/* ── move_upgrade_or_downgrade_between_stables: optional skip ──── */}
              {pendingEffect?.type==='move_upgrade_or_downgrade_between_stables' && pendingEffect.optional && isMyEffect && !moveUpgState && (
                <div style={{marginTop:6}}>
                  <button className="btn btn-secondary" style={{fontSize:11}}
                    onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{skip:true}})}>
                    Skip
                  </button>
                </div>
              )}

              {/* ── Generic fallback: any other optional ("you may") pendingEffect
                  that doesn't already render its own skip control above. Sending
                  extra:{skip:true} is safe even for types that don't recognize it —
                  the server just returns an error, which surfaces as a toast rather
                  than corrupting any state — so this is a safety net for the long
                  tail of "you may" cards rather than a promise every one has been
                  individually verified. ─────────────────────────────────────────── */}
              {pendingEffect?.optional && isMyEffect && ![
                'search_deck_pick','from_discard_pick','beginning_optional_choices','beginning_destroy_end_turn',
                'look_top_keep_one','look_deck_return_order','look_deck_return_same','look_and_take','take_one_from_list',
                'discard','end_discard','discard_extra_turn_pending','target_discard','discard_then_draw_beginning','discard_choice',
                'discard_n_others_discard_n','discard_n_draw_n_extra_turn','discard_up_to_two_force_sacrifice',
                'all_may_destroy_unicorn','may_destroy_optional','choose_players_draw_each','choose_players_force_sacrifice',
                'choice_steal_baby_or_revive_basic','choice_discard_hand_draw3_or_trade_hands','choice_steal_upgrade_or_move_downgrade',
                'choice_force_all_discard_or_draw','choice_sacrifice_destroy_or_revive_from_discard','choice_draw3_discard1_or_add_from_discard',
                'choice_discard3_extra_turn_or_move_steal_unicorn','choice_reveal_all_hands_or_take_from_all',
                'choice_revive_unicorn_or_two_unicorns_to_hand','choice_sacrifice_downgrade_or_return_hand','choice_draw_two_or_play_basic',
                'sacrifice_self_take_extra_turn','move_unicorn_to_deck_draw','nursery_skip_action','force_opponent_discard',
                'move_self_steal_unicorn','pull_random_skip_draw','sacrifice_unicorn_draw_three','sacrifice_self_steal_unicorn',
                'pull_random_instead_of_draw','discard_pull_random_from_opponent','discard_then_sacrifice_downgrade',
                'skip_draw_pull_random','discard_three_remove_from_game','sacrifice_unicorn_or_self_return','choose_opponent_discard',
                'critical_hit_optional','destroy_upgrade_or_sacrifice_downgrade','intercept_offer','move_self_steal_and_draw',
                'sacrifice_self_destroy_unicorn','draw_reveal_if_unicorn_upgrade_downgrade_into_stable','draw_n_optional',
                'choose_destroy','choose_steal','choose_return','move_upgrade_or_downgrade_between_stables','choose_opponent_pull_random',
                'greener_pastures',
              ].includes(pendingEffect.type) && (
                <div style={{marginTop:6}}>
                  <button className="btn btn-secondary" style={{fontSize:11}}
                    onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{skip:true}})}>
                    Skip
                  </button>
                </div>
              )}

              {/* ── Wall of Horns: "you MAY pull a card at random from that player's hand" ── */}
              {pendingEffect?.type==='wall_of_horns_offer' && isMyEffect && (
                <div style={{display:'flex',gap:6,flexWrap:'wrap',marginTop:8}}>
                  <button className="btn btn-primary" style={{fontSize:12}}
                    onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{use:true}})}>
                    🧱 Pull a random card from {state.players[pendingEffect.attackerId]?.name}
                  </button>
                  <button className="btn btn-secondary" style={{fontSize:11}}
                    onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{skip:true}})}>
                    No thanks
                  </button>
                </div>
              )}

              {/* ── Shield offer: "you may <cost> instead" (Unicorn Phoenix, Black Knight, Dragon Protection...) ── */}
              {pendingEffect?.type==='shield_offer' && isMyEffect && (() => {
                const c = pendingEffect.cost;
                const price = c.kind==='discard'
                  ? `discard ${c.n} card${c.n===1?'':'s'} of your choice`
                  : c.kind==='vest_draw'
                  ? 'DRAW a card instead'
                  : c.kind==='intervention_destroy'
                  ? 'DESTROY a card in the attacker\'s Stable instead'
                  : `sacrifice ${pendingEffect.shieldName}`;
                const canPay = c.kind!=='discard' || (me?.hand?.length||0) >= c.n;
                return (
                  <div style={{display:'flex',gap:6,flexWrap:'wrap',marginTop:8}}>
                    <button className="btn btn-primary" style={{fontSize:12}} disabled={!canPay}
                      onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{use:true}})}>
                      🛡️ Use {pendingEffect.shieldName} — {price} instead
                    </button>
                    <button className="btn btn-secondary" style={{fontSize:11}}
                      onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{use:false}})}>
                      Let it {pendingEffect.how==='sacrifice'?'be sacrificed':'be destroyed'}
                    </button>
                  </div>
                );
              })()}

              {/* ── Trojan Unicorn offer: sacrifice the Trojan to steal the Unicorn just played ── */}
              {pendingEffect?.type==='trojan_offer' && isMyEffect && (
                <div style={{display:'flex',gap:6,flexWrap:'wrap',marginTop:8}}>
                  <button className="btn btn-primary" style={{fontSize:12}}
                    disabled={!me?.stable?.some(c=>c.id===pendingEffect.cardId)}
                    onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{use:true}})}>
                    🐴 Sacrifice Trojan Unicorn → STEAL it
                  </button>
                  <button className="btn btn-secondary" style={{fontSize:11}}
                    onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{use:false}})}>
                    Let them keep it
                  </button>
                </div>
              )}

              {/* ── Sticky Situation: mandatory skip of Draw or Action phase ── */}
              {pendingEffect?.type==='sticky_situation' && isMyEffect && (
                <div style={{display:'flex',gap:6,flexWrap:'wrap',marginTop:8}}>
                  <button className="btn btn-danger" style={{fontSize:12}}
                    onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{choice:'draw'}})}>
                    🚫 Skip your Draw phase
                  </button>
                  <button className="btn btn-secondary" style={{fontSize:12}}
                    onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{choice:'action'}})}>
                    🚫 Skip your Action phase
                  </button>
                </div>
              )}

              {/* ── Unicorn Bribe payment: pick the Upgrade/Downgrade to sacrifice ── */}
              {pendingEffect?.type==='bribe_pay_pick' && isMyEffect && (
                <div style={{display:'flex',gap:6,flexWrap:'wrap',marginTop:8}}>
                  {(me?.stable||[]).filter(c=>c.type==='upgrade'||c.type==='downgrade').map(c=>(
                    <button key={c.id} className="btn btn-primary" style={{fontSize:12}}
                      onClick={()=>send({type:'resolve_effect',selectedCardIds:[c.id],extra:{}})}>
                      💸 Sacrifice {c.emoji||''} {c.name}
                    </button>
                  ))}
                </div>
              )}

              {/* ── Batch-5 offers: Parallel Universicorn / Trapped Chest / Betrayal / Pied Pipercorn ── */}
              {pendingEffect?.type==='parallel_offer' && isMyEffect && (
                <div style={{display:'flex',gap:6,flexWrap:'wrap',marginTop:8}}>
                  <button className="btn btn-primary" style={{fontSize:12}}
                    onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{use:true}})}>
                    ⛏ DRAW a card instead
                  </button>
                  <button className="btn btn-secondary" style={{fontSize:11}}
                    onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{use:false}})}>
                    Just discard
                  </button>
                </div>
              )}
              {pendingEffect?.type==='trapped_chest_offer' && isMyEffect && (
                <div style={{display:'flex',gap:6,flexWrap:'wrap',marginTop:8}}>
                  <button className="btn btn-primary" style={{fontSize:12}} disabled={!me?.hand?.some(c=>c.id===pendingEffect.cardId)}
                    onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{use:true}})}>
                    📦 Play Trapped Chest on {state.players[pendingEffect.targetPid]?.name||'them'}
                  </button>
                  <button className="btn btn-secondary" style={{fontSize:11}}
                    onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{use:false}})}>
                    Let them draw
                  </button>
                </div>
              )}
              {pendingEffect?.type==='betrayal_offer' && isMyEffect && (
                <div style={{display:'flex',gap:6,flexWrap:'wrap',marginTop:8}}>
                  <button className="btn btn-primary" style={{fontSize:12}}
                    onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{use:true}})}>
                    🗡 STEAL it into your Stable
                  </button>
                  <button className="btn btn-secondary" style={{fontSize:11}}
                    onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{use:false}})}>
                    Just DESTROY it
                  </button>
                </div>
              )}
              {pendingEffect?.type==='pipercorn_offer' && isMyEffect && (
                <div style={{display:'flex',gap:6,flexWrap:'wrap',marginTop:8}}>
                  <button className="btn btn-primary" style={{fontSize:12}} disabled={(me?.hand?.length||0)<1}
                    onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{use:true}})}>
                    🎵 DISCARD a card and take the Baby Unicorn
                  </button>
                  <button className="btn btn-secondary" style={{fontSize:11}}
                    onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{use:false}})}>
                    Let them have it
                  </button>
                </div>
              )}

              {/* ── Batch-5 choice pendings ── */}
              {pendingEffect?.type==='cc_destroy_or_search' && isMyEffect && (
                <div style={{display:'flex',gap:6,flexWrap:'wrap',marginTop:8}}>
                  <button className="btn btn-danger" style={{fontSize:12}}
                    onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{choice:'destroy'}})}>
                    DESTROY a Unicorn
                  </button>
                  <button className="btn btn-primary" style={{fontSize:12}}
                    onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{choice:'search'}})}>
                    SEARCH deck for a Unicorn (into hand)
                  </button>
                </div>
              )}
              {pendingEffect?.type==='mafia_sac_or_destroy' && isMyEffect && !choiceStep && (
                <div style={{display:'flex',gap:6,flexWrap:'wrap',marginTop:8}}>
                  <button className="btn btn-secondary" style={{fontSize:12}}
                    onClick={()=>setChoiceStep('sacrifice')}>
                    SACRIFICE (your Stable)
                  </button>
                  <button className="btn btn-danger" style={{fontSize:12}}
                    onClick={()=>setChoiceStep('destroy')}>
                    DESTROY (any Stable)
                  </button>
                </div>
              )}
              {pendingEffect?.type==='mafia_sac_or_destroy' && isMyEffect && choiceStep && (
                <div style={{marginTop:6}}>
                  <button className="btn btn-secondary" style={{fontSize:11}} onClick={()=>setChoiceStep(null)}>
                    ← Change choice
                  </button>
                </div>
              )}
              {pendingEffect?.type==='discard_fixed_draw_extra' && isMyEffect && pendingEffect.amount==='all' && (
                <div style={{marginTop:6}}>
                  <button className="btn btn-danger" style={{fontSize:12}}
                    onClick={()=>send({type:'resolve_effect',selectedCardIds:(me?.hand||[]).map(c=>c.id)})}>
                    ❄ Discard ENTIRE Hand ({me?.hand?.length||0})
                  </button>
                </div>
              )}

              {/* ── Intercept offer: play counter-instant (Fishing Rod / Unicorn Net) or decline ── */}
              {pendingEffect?.type==='flare_gun_offer' && isMyEffect && (
                <div style={{display:'flex',gap:6,flexWrap:'wrap',marginTop:8}}>
                  <button className="btn btn-primary" style={{fontSize:12}}
                    onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{use:true}})}>
                    🔫 Play Flare Gun on {state.players[pendingEffect.targetId]?.name}
                  </button>
                  <button className="btn btn-secondary" style={{fontSize:11}}
                    onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{use:false}})}>
                    Let their turn start
                  </button>
                </div>
              )}

              {pendingEffect?.type==='intercept_offer' && isMyEffect && (() => {
                const cardName = pendingEffect.kind==='steal' ? 'Fishing Rod' : 'Unicorn Net';
                const cardEmoji = me?.hand?.find(c=>c.id===pendingEffect.interceptCardId)?.emoji || '🎣';
                const actionLabel = pendingEffect.kind==='steal'
                  ? 'move it into YOUR stable instead'
                  : 'add it to YOUR hand instead';
                return (
                  <div style={{display:'flex',gap:6,flexWrap:'wrap',marginTop:8}}>
                    <button className="btn btn-primary" style={{fontSize:12}}
                      onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{intercept:true}})}>
                      {cardEmoji} Play {cardName} — {actionLabel}
                    </button>
                    <button className="btn btn-secondary" style={{fontSize:11}}
                      onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{intercept:false}})}>
                      Let it happen
                    </button>
                  </div>
                );
              })()}

              {/* ── Buried Alive A/B ─────────────────────────────────────────── */}
              {pendingEffect?.type==='sacrifice_unicorn_or_self_return' && (
                <div style={{display:'flex',gap:6,flexWrap:'wrap',marginTop:8}}>
                  <button className="btn btn-danger" style={{fontSize:12}}
                    onClick={()=>send({type:'resolve_effect',selectedCardIds:selCardId?[selCardId]:[],extra:{choice:'a'}})}>
                    A: Sacrifice Unicorn
                  </button>
                  <button className="btn btn-secondary" style={{fontSize:12}}
                    onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{choice:'b'}})}>
                    B: Sacrifice Buried Alive
                  </button>
                </div>
              )}

              {/* ── Temp steal confirm buttons ────────────────────────────────── */}
              {(pendingEffect?.type==='steal_basic_temp'||pendingEffect?.type==='steal_baby_temp'||pendingEffect?.type==='steal_unicorn_temp') && (
                <div style={{fontSize:11,color:'var(--c-muted)',marginTop:6}}>
                  👆 Click a {pendingEffect.type==='steal_basic_temp'?'Basic':pendingEffect.type==='steal_baby_temp'?'Baby':''} Unicorn in an opponent's stable
                </div>
              )}

              {/* ── Nightmare Pact type chooser (enter) ───────────────────────── */}
              {pendingEffect?.type==='nightmare_pact_choose' && (
                <div style={{display:'flex',gap:6,flexWrap:'wrap',marginTop:6}}>
                  {(pendingEffect.options||[{id:'unicorn',name:'🦄 Unicorns'},{id:'upgrade',name:'✨ Upgrades'},{id:'downgrade',name:'💣 Downgrades'}]).map(o=>(
                    <button key={o.id} className="btn btn-primary" style={{fontSize:11}}
                      onClick={()=>send({type:'resolve_effect',selectedCardIds:[o.id]})}>
                      {o.name}
                    </button>
                  ))}
                </div>
              )}

              {/* fuck_marry_kill step 0: force a discard — pick who, no hand-card selection needed (they pick their own card) */}
              {pendingEffect.type==='fuck_marry_kill' && !pendingEffect.discardStepDone && (
                <div style={{marginTop:8}}>
                  {soloOpponent ? (
                    (() => { setTimeout(()=>{ send({type:'resolve_effect',selectedCardIds:[],extra:{targetPlayerId:soloOpponent}}); },0); return null; })()
                  ) : (
                    <>
                      <div style={{fontSize:11,color:'var(--c-muted)',marginBottom:5}}>Force who to discard a card (their choice)?</div>
                      <div style={{display:'flex',gap:5,flexWrap:'wrap'}}>
                        {opponents.map(p=>(
                          <button key={p} className="btn btn-primary" style={{fontSize:11}}
                            onClick={()=>send({type:'resolve_effect',selectedCardIds:[],extra:{targetPlayerId:p}})}>
                            {state.players[p].name}
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              )}

              {/* fuck_marry_kill step 1: give a card — show player picker below hand selection */}

              {pendingEffect.type==='fuck_marry_kill' && pendingEffect.discardStepDone && !pendingEffect.step1Done && selCardId && (
                <div style={{marginTop:8}}>
                  {soloOpponent ? (
                    // 2-player: auto-fire immediately
                    (() => { setTimeout(()=>{ send({type:'resolve_effect',selectedCardIds:[selCardId],extra:{targetPlayerId:soloOpponent}}); setSelCardId(null); },0); return null; })()
                  ) : (
                    <>
                      <div style={{fontSize:11,color:'var(--c-muted)',marginBottom:5}}>Now choose who to give it to:</div>
                      <div style={{display:'flex',gap:5,flexWrap:'wrap'}}>
                        {opponents.map(p=>(
                          <button key={p} className="btn btn-primary" style={{fontSize:11}}
                            onClick={()=>{ send({type:'resolve_effect',selectedCardIds:[selCardId],extra:{targetPlayerId:p}}); setSelCardId(null); }}>
                            Give to {state.players[p].name}
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              )}

              {/* fuck_marry_kill step 2: destroy a unicorn — prompt is via needsDestroyStep / stable click */}
              {pendingEffect.type==='fuck_marry_kill' && pendingEffect.step1Done && (
                <div style={{fontSize:11,color:'var(--c-yellow)',marginTop:6}}>
                  👆 Click a unicorn in any stable to DESTROY it
                </div>
              )}

              {/* move_upgrade_or_downgrade_between_stables: two-step status */}
              {pendingEffect.type==='move_upgrade_or_downgrade_between_stables' && (
                <div style={{marginTop:6}}>
                  {moveUpgState ? (
                    <div>
                      <div style={{fontSize:11,color:'var(--c-green)',marginBottom:5}}>✓ {moveUpgState.sourceName||'Card'} selected — move it to which player's Stable? (must be a different one)</div>
                      <div style={{display:'flex',alignItems:'center',gap:6,flexWrap:'wrap'}}>
                        {state.playerOrder.filter(p => p !== moveUpgState.sourcePlayerId).map(p => (
                          <button key={p} className="btn btn-primary" style={{fontSize:11}}
                            onClick={()=>{ send({ type:'resolve_effect', selectedCardIds:[], extra:{ sourcePlayerId:moveUpgState.sourcePlayerId, sourceCardId:moveUpgState.sourceCardId, targetPlayerId:p } }); setMoveUpgState(null); }}>
                            {state.players[p].name}{p===effectivePid?' (you)':''}
                          </button>
                        ))}
                        <button className="btn btn-secondary" style={{fontSize:10}} onClick={()=>setMoveUpgState(null)}>✕ Pick a different card</button>
                      </div>
                    </div>
                  ) : (
                    <div style={{fontSize:11,color:'var(--c-muted)'}}>Click any Upgrade (green) or Downgrade (red) card in any stable — including your own — to pick it up</div>
                  )}
                  {moveUpgNote && !moveUpgState && <div style={{fontSize:11,color:'var(--c-orange)',marginTop:4}}>⚠ {moveUpgNote}</div>}
                </div>
              )}

              {/* move_own_unicorn_steal_unicorn (Unicorn Swap): two-step status */}
              {pendingEffect.type==='move_own_unicorn_steal_unicorn' && (
                <div style={{marginTop:6}}>
                  {swapState ? (
                    <div style={{display:'flex',alignItems:'center',gap:8,flexWrap:'wrap'}}>
                      <div style={{fontSize:11,color:'var(--c-green)'}}>✓ Your Unicorn selected — now click a Unicorn in the TARGET stable to steal</div>
                      <button className="btn btn-secondary" style={{fontSize:10}} onClick={()=>setSwapState(null)}>✕ Cancel</button>
                    </div>
                  ) : (
                    <div style={{fontSize:11,color:'var(--c-muted)'}}>Click a Unicorn in your own stable to move it to another player</div>
                  )}
                </div>
              )}

              {/* move_self_steal_and_draw: player picker then unicorn picker */}
              {pendingEffect.type==='move_self_steal_and_draw' && !tgtPid && (
                <div style={{marginTop:6}}>
                  <div style={{fontSize:11,color:'var(--c-muted)',marginBottom:5}}>Choose which player's stable to move to (then pick a unicorn to steal):</div>
                  <div style={{display:'flex',gap:5,flexWrap:'wrap'}}>
                    {opponents.map(p=>(
                      <button key={p} className="btn btn-primary" style={{fontSize:11}}
                        onClick={()=>setTgtPid(p)}>
                        → {state.players[p].name}
                      </button>
                    ))}
                    <button className="btn btn-secondary" style={{fontSize:11}}
                      onClick={()=>{ send({type:'resolve_effect',selectedCardIds:[],extra:{targetPlayerId:opponents[0],skip:true}}); }}>
                      Skip
                    </button>
                  </div>
                </div>
              )}
              {pendingEffect.type==='move_self_steal_and_draw' && tgtPid && (
                <div style={{fontSize:11,color:'var(--c-yellow)',marginTop:6}}>
                  👆 Now click a unicorn in {state.players[tgtPid]?.name}'s stable to STEAL (required){!state.players[tgtPid]?.stable.some(c=>['baby_unicorn','basic_unicorn','magical_unicorn'].includes(c.type) && c.id!==pendingEffect.sourceCardId) && <> — nothing to steal there: <button className="btn btn-secondary" style={{fontSize:10,padding:'2px 6px',display:'inline'}} onClick={()=>{ send({type:'resolve_effect',selectedCardIds:[],extra:{targetPlayerId:tgtPid}}); setTgtPid(null); }}>just move (and draw)</button></>}
                </div>
              )}
            </div>
          )}
          </>, notifyAnchor)}

          {/* Opponents' stables */}
          <div>
            <div style={{ fontSize:10, color:'var(--c-muted)', textTransform:'uppercase', letterSpacing:1, marginBottom:6 }}>Opponents</div>
            {/* auto-FIT, not auto-fill: auto-fill keeps empty column tracks, so a lone opponent was squeezed into one 240px column (cards wrapping needlessly) instead of getting the full row. */}
            <div className="game-board-opponents" style={{ display:'grid', gridTemplateColumns:'repeat(auto-fit, minmax(240px, 1fr))', gap:8 }}>
              {state.playerOrder.filter(pid=>pid!==effectivePid).map(pid => {
                const isTurn = state.currentPlayer === pid;
                const usedNeigh = state.superNeighPlayerId === pid ? (state.superNeighCard?.name || 'Neigh') : (recentNeigh?.playerId === pid ? recentNeigh.cardName : null);
                const statusBadge = usedNeigh
                  ? { text: `🙅 Used ${usedNeigh}!`, bg: 'rgba(255,79,163,0.24)', color: '#ff4fa3', border: 'rgba(255,79,163,0.65)' }
                  : state.pendingEffect?.playerId === pid
                  ? { text: '⚙️ Processing…', bg: 'rgba(79,200,255,0.18)', color: '#4fc8ff', border: 'rgba(79,200,255,0.45)' }
                  : isTurn
                  ? { text: '▶ Currently in turn', bg: 'rgba(255,224,102,0.15)', color: '#ffe066', border: 'rgba(255,224,102,0.4)' }
                  : null;
                return (
                <Stable key={pid} player={getDisplayPlayer(pid)} isMe={false} isCurrentTurn={isTurn} statusBadge={statusBadge} artMap={artMap}
                  castingCard={getCastingCardFor(pid)}
                  castBlocked={castBlocked && state.pendingCardPlayerId === pid}
                  castExploding={castBoom?.pid === pid && castBoom?.stage === 'exploding'}
                  castTearing={castTearingPid === pid}
                  castUnchain={unchainFxPid === pid}
                  heldCardIds={getHeldCardIdsFor(pid)}
                  highlight={panelSuggested(pid)}
                  onCardSelect={handleStableClick} selectedCardId={tgtCid}
                  dragKind={dragKindFor(pid)}
                  dragValidIds={dragCardSet}
                  dragDim={dragDimFor(pid)}
                  suggestIds={drag ? null : suggestIds}
                  suggestDim={suggestDim || (suggestPanelPick && !panelSuggested(pid))}
                  dragArmedCid={drag?.over?.pid === pid && dragCardSet?.has(drag.over.cid) ? drag.over.cid : null}
                  dragArmedPanel={!!(drag?.over && drag.over.pid === pid && !drag.over.cid)}
                  onZoomBoard={()=>{ setBoardZoomPid(pid); }}
                  winCondition={winCondition}
                  onHover={setHoverCard}
                  onZoom={setZoomedCard}
                />
                );
              })}
            </div>
          </div>

          {/* My stable */}
          {me && (
            <div className="stable-pin-wrap" data-stable-pin="true">
              {!stableCollapsed && (
                <div className={`stable-resize-handle${resizingStable ? ' dragging' : ''}${stableArming ? ' arming' : ''}`}
                  data-stable-resize="true"
                  role="separator" aria-orientation="horizontal" aria-label="Resize stable panel height"
                  aria-valuemin={STABLE_H_MIN} aria-valuemax={STABLE_H_MAX} aria-valuenow={stableH ?? stableCurH()} tabIndex={0}
                  title="Resize your stable panel — mouse: drag up/down; touch: press-hold 2s then drag (double-click = back to auto height)"
                  onPointerDown={onStableResizeDown} onPointerMove={onStableResizeMove}
                  onPointerUp={onStableResizeUp} onPointerCancel={onStableResizeUp} onLostPointerCapture={onStableResizeUp}
                  onDoubleClick={resetStableH} onKeyDown={onStableResizeKey} />
              )}
              <div style={{ display:'flex', alignItems:'center', gap:8, marginBottom:6 }}>
                <div style={{ fontSize:10, color:'var(--c-muted)', textTransform:'uppercase', letterSpacing:1 }}>
                  🦄 {me.name}'s Stable {localMode && effectivePid!==playerId ? '(viewing)' : '(you)'}
                </div>
                <button className="btn btn-secondary" style={{ marginLeft:'auto', fontSize:10, padding:'2px 9px', lineHeight:'16px', opacity: stablePinned ? 0.4 : 1 }}
                  disabled={stablePinned}
                  title={stablePinned ? 'Unpin to collapse the stable manually' : 'Collapse your stable (auto re-opens on your turn or when something hits it)'}
                  onClick={() => setStableCollapsedUser(!stableCollapsed)}>
                  {stableCollapsed ? '▲' : '▼'}
                </button>
                <button className={`btn ${stablePinned ? 'btn-primary' : 'btn-secondary'}`} style={{ fontSize:10, padding:'2px 9px', lineHeight:'16px' }}
                  aria-pressed={stablePinned}
                  title={stablePinned ? 'Pinned: the stable stays open — unpin to allow collapsing' : 'Pin the stable open (blocks all auto/manual collapse)'}
                  onClick={() => setStablePinned(v => !v)}>
                  📌
                </button>
              </div>
              <div ref={stableWrapRef} className={`stable-collapse-wrap${stableCollapsed ? ' collapsed' : ''}`}
                style={!stableCollapsed && stableH ? { height: stableH, overflowY: 'auto', transition: resizingStable ? 'none' : undefined } : undefined}>
              <Stable player={getDisplayPlayer(effectivePid)} isMe={true}
                castingCard={getCastingCardFor(effectivePid)}
                castBlocked={castBlocked && state.pendingCardPlayerId === effectivePid}
                castExploding={castBoom?.pid === effectivePid && castBoom?.stage === 'exploding'}
                castTearing={castTearingPid === effectivePid}
                castUnchain={unchainFxPid === effectivePid}
                heldCardIds={getHeldCardIdsFor(effectivePid)}
                isCurrentTurn={state.currentPlayer === effectivePid}
                statusBadge={
                  (state.superNeighPlayerId === effectivePid || recentNeigh?.playerId === effectivePid)
                    ? { text: `🙅 Used ${state.superNeighPlayerId === effectivePid ? (state.superNeighCard?.name || 'Neigh') : recentNeigh.cardName}!`, bg: 'rgba(255,79,163,0.24)', color: '#ff4fa3', border: 'rgba(255,79,163,0.65)' }
                    : state.pendingEffect?.playerId === effectivePid
                    ? { text: '⚙️ Processing…', bg: 'rgba(79,200,255,0.18)', color: '#4fc8ff', border: 'rgba(79,200,255,0.45)' }
                    : state.currentPlayer === effectivePid
                    ? { text: '▶ Currently in turn', bg: 'rgba(255,224,102,0.15)', color: '#ffe066', border: 'rgba(255,224,102,0.4)' }
                    : null
                }
                artMap={artMap} winCondition={winCondition}
                highlight={panelSuggested(effectivePid)}
                onCardSelect={handleStableClick}
                selectedCardId={tgtCid}
                dragKind={dragKindFor(effectivePid)}
                dragValidIds={dragCardSet}
                dragDim={dragDimFor(effectivePid)}
                suggestIds={drag ? null : suggestIds}
                suggestDim={suggestDim || (suggestPanelPick && !panelSuggested(effectivePid))}
                dragArmedCid={drag?.over?.pid === effectivePid && dragCardSet?.has(drag.over.cid) ? drag.over.cid : null}
                dragArmedPanel={!!(drag?.over && drag.over.pid === effectivePid && !drag.over.cid)}
                onZoomBoard={()=>{ setBoardZoomPid(effectivePid); }}
                selectedCardIds={needsSacrifice && isMultiSelEffect ? multiSelIds : undefined}
                onHover={setHoverCard}
                onZoom={setZoomedCard}
                multiDrag={isMultiSelEffect && isMyEffect}
                onCardDrag={(ev, c) => beginCardDrag(ev, c, 'stable')}
                allowOwnClick={needsSacrifice||(pendingEffect?.type==='return_card_draw_one')||((pendingEffect?.type==='move_upgrade_or_downgrade_between_stables'||pendingEffect?.type==='destroy_upgrade_or_sacrifice_downgrade'||pendingEffect?.type==='beginning_destroy_end_turn')&&pendingEffect?.playerId===effectivePid)||(pendingEffect?.type==='move_own_unicorn_steal_unicorn'&&!swapState&&pendingEffect?.playerId===effectivePid)||(pendingEffect?.type==='move_unicorn_any_stable_not_own'&&!dominatrixState&&pendingEffect?.playerId===effectivePid)||(['move_downgrade_to_opponent','move_downgrade_steal_upgrade','move_own_card_pull_from_that_player','move_own_unicorn_to_opponent'].includes(pendingEffect?.type)&&!downgradeMoveState&&pendingEffect?.playerId===effectivePid)||(pendingEffect?.type==='move_upgrade_steal_upgrade'&&!swapState&&pendingEffect?.playerId===effectivePid)||(pendingEffect?.type==='mafia_sac_or_destroy'&&choiceStep&&pendingEffect?.playerId===effectivePid)||(pendingEffect?.type==='return_one_each_stable'&&pendingEffect?.remaining?.includes(effectivePid))}
              />
              </div>
            </div>
          )}
        </div>

        {/* Floating button to slide Hand sidebar back in when collapsed */}
        {!sidebarOpen && (
          <button
            type="button"
            className="btn btn-primary"
            data-testid="open-sidebar-btn"
            onClick={() => setSidebarOpen(true)}
            title="Mở bảng bài trên tay"
            style={{
              position: 'fixed',
              right: 8,
              top: '50%',
              transform: 'translateY(-50%)',
              zIndex: 900,
              padding: '8px 10px',
              borderRadius: '12px 0 0 12px',
              fontSize: 12,
              boxShadow: '0 6px 20px rgba(0,0,0,0.6)',
            }}
          >
            ◀ 🃏{me?.hand?.length || 0}
          </button>
        )}

        {/* Right sidebar — hand + actions + chat (collapsible & pinnable) */}
        <div
          ref={sidebarRef}
          className={`game-board-sidebar hand-view-${handView}${sidebarOpen ? '' : ' sidebar-collapsed'}`}
          style={{
            position: 'relative',
            width: sidebarOpen ? handPx : 0,
            minWidth: sidebarOpen ? undefined : 0,
            transform: sidebarOpen ? 'translateX(0)' : 'translateX(100%)',
            opacity: sidebarOpen ? 1 : 0,
            pointerEvents: sidebarOpen ? 'auto' : 'none',
            transition: resizingHand ? 'none' : 'width 0.28s cubic-bezier(0.22, 1, 0.36, 1), transform 0.28s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.22s ease',
            flexShrink: 0,
            borderLeft: sidebarOpen ? '1px solid var(--c-border)' : 'none',
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
            background: 'rgba(0,0,0,0.25)',
          }}
        >
          {/* Drag this edge (or focus it and use ←/→) to make the hand panel any width you like */}
          <div className={`hand-resize-handle${resizingHand ? ' dragging' : ''}${handArming ? ' arming' : ''}`}
            role="separator" aria-orientation="vertical" aria-label="Resize hand panel"
            aria-valuemin={HAND_W_MIN} aria-valuemax={HAND_W_MAX} aria-valuenow={handPx} tabIndex={0}
            title="Resize the two areas side by side — mouse: drag; touch: press-hold 2s then drag (double-click resets)"
            onPointerDown={onHandResizeDown} onPointerMove={onHandResizeMove}
            onPointerUp={onHandResizeUp} onPointerCancel={onHandResizeUp} onLostPointerCapture={onHandResizeUp}
            onDoubleClick={()=>setHandView('normal')} onKeyDown={onHandResizeKey} />
          <div className="hand-panel-wrap" style={{ flex:1, minHeight:0, position:'relative', display:'flex', flexDirection:'column' }}>
          <div className={`hand-panel-scroll${drag?.glowMode === 'hand' ? ' drag-target-panel' : ''}${drag?.over?.hand ? ' drop-armed' : ''}`}
            data-hand-drop="true"
            style={{ flex:1, overflowY:'auto', scrollbarGutter:'stable', padding:10 }}>
            <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', flexWrap:'wrap', gap:6, marginBottom:7 }}>
              <div style={{ fontSize:10, color:'var(--c-muted)', textTransform:'uppercase', letterSpacing:1, minWidth:90, flex:1, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>
                {me?.name}'s Hand ({me?.hand?.length||0}){(me?.handLimit||7)<7?` · limit ${me.handLimit}`:''}
              </div>
              <div role="group" aria-label="Hand panel size" style={{ display:'flex', gap:3, flexShrink:0 }}>
                {[['min','−','Shrink the hand panel'], ['normal','▣','Normal size'], ['max','⤢','Expand the hand panel']].map(([k, icon, tip]) => (
                  <button key={k} title={tip} aria-label={tip} aria-pressed={handIsPreset && handView===k}
                    className={`btn ${handIsPreset && handView===k ? 'btn-primary' : 'btn-secondary'}`}
                    style={{ fontSize:12, padding:'1px 7px', lineHeight:'18px', minWidth:24 }} onClick={()=>setHandView(k)}>{icon}</button>
                ))}
                <button title={handSmall ? 'Use full-size cards in hand' : 'Use smaller cards in hand'}
                  aria-label={handSmall ? 'Use full-size cards in hand' : 'Use smaller cards in hand'} aria-pressed={handSmall}
                  className={`btn ${handSmall ? 'btn-primary' : 'btn-secondary'}`}
                  style={{ fontSize:11, padding:'1px 7px', lineHeight:'18px', minWidth:24, marginLeft:3 }}
                  onClick={()=>setHandCards(handSmall ? 'regular' : 'small')}>A−</button>
                <button
                  type="button"
                  data-testid="pin-sidebar-btn"
                  title={sidebarPinned ? 'Bỏ ghim bảng tay bài' : 'Ghim bảng tay bài cố định'}
                  aria-pressed={sidebarPinned}
                  className={`btn ${sidebarPinned ? 'btn-primary' : 'btn-secondary'}`}
                  style={{ fontSize:11, padding:'1px 6px', lineHeight:'18px', minWidth:24, marginLeft:3 }}
                  onClick={toggleSidebarPin}
                >
                  📌
                </button>
                <button
                  type="button"
                  data-testid="close-sidebar-btn"
                  title="Trượt ẩn bảng tay bài để mở rộng sân"
                  className="btn btn-secondary"
                  style={{ fontSize:11, padding:'1px 6px', lineHeight:'18px', minWidth:22 }}
                  onClick={()=>{ if (sidebarPinned) toggleSidebarPin(); setSidebarOpen(false); }}
                >
                  ▶
                </button>
              </div>
            </div>

            {/* Hand cards */}
            <div className="hand-grid" style={{ gridTemplateColumns:`repeat(auto-fill, minmax(calc(${handSmall?68:92}px * var(--card-scale, 1)), 1fr))` }}>
              {(me?.hand||[]).map(card => {
                const br = handBlockReason(card);
                return (
                <LongPressShell key={card.id} onLongPress={() => setZoomedCard(card)}
                  data-block-reason={br || undefined}
                  className={[
                    neighDropOpen && !br && (card.effect?.type === 'neigh' || card.effect?.type === 'neigh_remove_from_game') ? 'neigh-ready' : '',
                    // typed prompts pulse ONLY the matching kind; the rest stand out red and shake
                    handPickPrompt && handPickCardOk(card) ? 'hand-pick-ready' : '',
                    handPickPrompt && !handPickCardOk(card) ? 'hand-pick-reject' : '',
                    drag?.glowMode === 'handpick' && handPickCardOk(card) ? 'hand-pick-drag' : '',
                    drag?.glowMode === 'handpick' && drag?.over?.handPick === card.id ? 'drop-armed' : '',
                  ].filter(Boolean).join(' ') || undefined}
                  style={{ position:'relative', display:'inline-block', touchAction:'none' }}
                  onMouseEnter={()=>setHoverCard({ ...card, _fromHand:true })}
                  onMouseLeave={()=>setHoverCard(h=>h?.id===card.id?null:h)}
                  onContextMenu={e=>{ e.preventDefault(); setZoomedCard(card); }}
                  onPointerDown={e => beginCardDrag(e, card, 'hand')}
                >
                  <GameCard card={card} artMap={artMap} small={handSmall}
                    selectable={(isMyTurn || isMyEffect) && (phase==='action' || phase==='end' || !!pendingEffect) && !neighWindow && !superNeighWindow && (!handPickPrompt || handPickCardOk(card))}
                    selected={isMultiSelEffect ? multiSelIds.includes(card.id) : selCardId === card.id}
                    onClick={() => { if (handPickPrompt && !handPickCardOk(card)) return; selectCard(card.id); }}
                  />
                  {br && <div className="hand-block-badge" title={br}>⚠</div>}
                  {/* Zoom button — proper touch-target size, not the old ~10x10px hitbox */}
                  <ZoomButton card={card} onZoom={setZoomedCard} />
                </LongPressShell>
                );
              })}
              {!me?.hand?.length && <div style={{ gridColumn:'1 / -1', color:'var(--c-muted)', fontSize:11, fontStyle:'italic' }}>No cards in hand</div>}
            </div>

            {/* Card detail on hover — a floating tooltip, NOT part of the sidebar's layout, so hovering a card
                can never push the hand (or the Play button) around and make the card slip out from under the cursor. */}
            {hoverShown && typeof document !== 'undefined' && createPortal(
              <div className="hand-hover-detail" style={{ '--hover-right': `${hoverRight()}px` }}>
                <CardDetail card={hoverCard} artMap={artMap} />
              </div>, document.body)}

            {/* Action buttons */}
            {isMyTurn && !neighWindow && !superNeighWindow && !pendingEffect && (
              <div style={{ marginTop:10, display:'flex', flexDirection:'column', gap:7 }}>
                {phase === 'draw' && (
                  <button className="btn btn-primary" style={{ justifyContent:'center' }} onClick={()=>send({ type:'draw_card' })}>
                    🎴 Draw Card
                  </button>
                )}
                {phase === 'action' && (
                  <>
                    {targetMode === 'stable' ? (
                      <>
                        <div style={{ fontSize:11, color:'var(--c-yellow)', background:'rgba(255,224,102,0.08)', borderRadius:8, padding:'7px 10px', lineHeight:1.5 }}>
                          🎯 Click a card in an opponent's stable to target it
                        </div>
                        <div style={{ display:'flex', gap:6 }}>
                          <button className="btn btn-primary" disabled={!tgtCid} onClick={handlePlayCard}>✓ Confirm Target</button>
                          <button className="btn btn-secondary" onClick={()=>{ setTargetMode(null); setSelCardId(null); setTgtPid(null); setTgtCid(null); }}>✕ Cancel</button>
                        </div>
                      </>
                    ) : (
                      <>
                        <button className="btn btn-primary" disabled={!selCardId} onClick={handlePlayCard} style={{ justifyContent:'center' }}>
                          {selCard ? `▶ Play ${selCard.emoji} ${selCard.name}` : '▶ Select a card from hand'}
                        </button>
                        <button className="btn btn-secondary" onClick={()=>send({ type:'action_draw' })} style={{ justifyContent:'center' }}>
                          🎴 Draw instead
                        </button>
                      </>
                    )}
                  </>
                )}
              </div>
            )}

            {/* Waiting indicator */}
            {(!isMyTurn || neighWindow) && !superNeighWindow && !pendingEffect && (
              <div style={{ marginTop:10, fontSize:11, color:'var(--c-muted)', textAlign:'center', background:'rgba(255,255,255,0.03)', borderRadius:8, padding:10 }}>
                {neighWindow && state.pendingCardPlayerId !== effectivePid
                  ? `${state.players[state.pendingCardPlayerId]?.name} is playing a card…`
                  : neighWindow
                    ? `Waiting to see if your card gets Neighed…`
                    : `Waiting for ${currentPlayer?.name}…`}
              </div>
            )}
            {/* Last played card — distinct from the full discard pile below */}
            {displayDiscardTop && (
              <div style={{marginTop:12,marginBottom:6,padding:'8px 10px',background:'rgba(255,255,255,0.04)',borderRadius:10,border:'1px solid var(--c-border)'}}>
                <div style={{fontSize:9,color:'var(--c-muted)',textTransform:'uppercase',letterSpacing:1,marginBottom:5}}>Last Played</div>
                <div style={{display:'flex',gap:10,alignItems:'flex-start'}}>
                  <GameCard card={displayDiscardTop} artMap={artMap} />
                  <div style={{flex:1,minWidth:0}}>
                    <div style={{fontWeight:800,fontSize:12,marginBottom:2}}>{displayDiscardTop.emoji} {displayDiscardTop.name}</div>
                    <div style={{fontSize:9,color:'var(--c-muted)',textTransform:'uppercase',letterSpacing:0.5,marginBottom:4}}>
                      {TYPE_LABEL[displayDiscardTop.type]}{displayDiscardTop.expansion ? ` · ${EXP_META[displayDiscardTop.expansion]?.name||displayDiscardTop.expansion}` : ''}
                    </div>
                    <div style={{fontSize:10,color:'var(--c-muted)',lineHeight:1.5}}>{displayDiscardTop.description}</div>
                  </div>
                </div>
              </div>
            )}

            {/* Full discard pile browser — always available, not tied to any card effect */}
            <button className="btn btn-secondary" style={{ width:'100%', justifyContent:'center', fontSize:11, marginBottom:10 }}
              onClick={()=>setShowDiscardPile(true)}>
              🗑️ Browse Discard Pile ({displayDiscardCount||0})
            </button>



          </div>
          </div>

          {/* Chat */}
          <div className="game-chat-box" style={{ borderTop:'1px solid var(--c-border)', padding: chatOpen ? 8 : '4px 8px', flexShrink:0 }}>
            <button
              type="button"
              onClick={()=>setChatOpen(o=>!o)}
              style={{ width:'100%', display:'flex', alignItems:'center', justifyContent:'space-between', background:'transparent', border:'none', color:'var(--c-muted)', fontSize:10, textTransform:'uppercase', letterSpacing:1, cursor:'pointer', padding:0, marginBottom: chatOpen ? 5 : 0 }}
            >
              <span>💬 Chat{!chatOpen && chatLog.length > 0 ? ` (${chatLog.length})` : ''}</span>
              <span>{chatOpen ? '▼' : '▲'}</span>
            </button>
            {chatOpen && (
              <>
                <div ref={chatRef} style={{ height:68, overflowY:'auto', fontSize:11, lineHeight:1.7, marginBottom:6, color:'var(--c-muted)' }}>
                  {chatLog.map((m,i) => <div key={i}><strong style={{ color:'var(--c-text)' }}>{m.name}:</strong> {m.text}</div>)}
                </div>
                <div style={{ display:'flex', gap:5 }}>
                  <input className="input" style={{ fontSize:11, padding:'6px 8px' }} placeholder="Say something…"
                    value={chat} onChange={e=>setChat(e.target.value)}
                    onKeyDown={e=>{ if(e.key==='Enter') sendChat(); }}
                  />
                  <button className="btn btn-secondary" style={{ padding:'6px 8px', fontSize:11 }} onClick={sendChat}>↵</button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Root App ─────────────────────────────────────────────────────────────────
// ─── Spectator view (read-only, full hand reveal) ────────────────────────────
function SpectatorBoard({ state, onLeave, cardScale, setCardScale }) {
  const artMap = useArtMap();
  const { players, playerOrder, currentPlayer, phase, log, discardTop, discardCount, deckCount,
          spectatorCount, winner, winCondition, pendingEffect, neighWindow, superNeighWindow,
          pendingCard, pendingCardPlayerId, superNeighCard, superNeighPlayerId, neighChainLength } = state;
  const isUnicorn = t => t==='baby_unicorn' || t==='basic_unicorn' || t==='magical_unicorn';
  const isModifier = t => t==='upgrade' || t==='downgrade';

  return (
    <div style={{ maxWidth:1100, margin:'20px auto', padding:'0 16px 40px' }}>
      <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:16, flexWrap:'wrap', gap:10 }}>
        <div>
          <div style={{ fontWeight:800, fontSize:20 }}>👀 Spectating</div>
          <div style={{ fontSize:12, color:'var(--c-muted)' }}>
            Phase: {phase} · Turn: {players[currentPlayer]?.name || '—'}
            {spectatorCount != null && ` · ${spectatorCount} watching`}
          </div>
        </div>
        <div style={{ display:'flex', alignItems:'center', gap:10, flexWrap:'wrap' }}>
          {setCardScale && <CardSizeControl cardScale={cardScale} setCardScale={setCardScale} compact />}
          <button className="btn btn-secondary" onClick={onLeave}>← Stop Watching</button>
        </div>
      </div>

      {winner && (
        <div className="panel animate-bounce-in" style={{ padding:16, marginBottom:16, textAlign:'center', fontWeight:800, fontSize:15 }}>
          🎉 {players[winner]?.name} wins! (first to {winCondition} unicorns)
        </div>
      )}

      {neighWindow && (
        <div className="panel" style={{ padding:'10px 14px', marginBottom:16, fontSize:12, border:'1.5px solid rgba(255,154,60,0.5)' }}>
          🙅 {players[pendingCardPlayerId]?.name} is playing {pendingCard?.emoji} {pendingCard?.name} — waiting to see if it's Neighed…
        </div>
      )}
      {superNeighWindow && (
        <div className="panel" style={{ padding:'10px 14px', marginBottom:16, fontSize:12, border:'1.5px solid rgba(180,79,255,0.5)' }}>
          {neighChainLength > 1
            ? `🙅 ${players[superNeighPlayerId]?.name} Neighed that Neigh right back with ${superNeighCard?.name} — waiting to see if it's Neighed again…`
            : `🙅 ${players[superNeighPlayerId]?.name} Neighed ${players[pendingCardPlayerId]?.name}'s ${pendingCard?.name} with ${superNeighCard?.name} — waiting to see if it's Neighed again…`}
        </div>
      )}
      {pendingEffect && !neighWindow && !superNeighWindow && (
        <div className="panel" style={{ padding:'10px 14px', marginBottom:16, fontSize:12, border:'1.5px solid rgba(255,224,102,0.35)' }}>
          ⏳ {players[pendingEffect.playerId]?.name} must resolve: <span style={{ opacity:0.7 }}>{pendingEffect.type}</span>
        </div>
      )}

      <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fit,minmax(260px,1fr))', gap:16, marginBottom:16 }}>
        {playerOrder.map(pid => {
          const p = players[pid];
          const isTurn = pid === currentPlayer;
          const unicorns = p.stable.filter(c => isUnicorn(c.type));
          const modifiers = p.stable.filter(c => isModifier(c.type));
          return (
            <div key={pid} className="panel" style={{ padding:12, border: isTurn ? '2px solid var(--c-purple)' : undefined }}>
              <div style={{ fontWeight:800, marginBottom:8, display:'flex', justifyContent:'space-between', alignItems:'center' }}>
                <span>
                  {p.isBot && <span className={`bot-icon${isTurn ? ' bot-icon-turn' : ''}`} title="Bot">🤖</span>}
                  {p.name}{isTurn ? ' 🎯' : ''}
                </span>
                <span style={{ fontSize:11, color:'var(--c-muted)' }}>{p.unicornCount}/{winCondition} 🦄</span>
              </div>
              <div style={{ fontSize:10, color:'var(--c-muted)', marginBottom:4, letterSpacing:0.5 }}>STABLE</div>
              <div style={{ display:'flex', flexWrap:'wrap', gap:4, marginBottom:8, minHeight:40 }}>
                {unicorns.length === 0 && <span style={{ fontSize:11, opacity:0.4 }}>(empty)</span>}
                {unicorns.map(c => <GameCard key={c.id} card={c} small artMap={artMap} />)}
              </div>
              {modifiers.length > 0 && (
                <>
                  <div style={{ fontSize:10, color:'var(--c-muted)', marginBottom:4, letterSpacing:0.5 }}>UPGRADES / DOWNGRADES</div>
                  <div style={{ display:'flex', flexWrap:'wrap', gap:4, marginBottom:8 }}>
                    {modifiers.map(c => <GameCard key={c.id} card={c} small artMap={artMap} />)}
                  </div>
                </>
              )}
              <div style={{ fontSize:10, color:'var(--c-muted)', marginBottom:4, letterSpacing:0.5 }}>HAND ({p.handCount})</div>
              <div style={{ display:'flex', flexWrap:'wrap', gap:4 }}>
                {(p.hand||[]).map(c => <GameCard key={c.id} card={c} small artMap={artMap} />)}
              </div>
            </div>
          );
        })}
      </div>

      <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:16 }}>
        <div className="panel" style={{ padding:12 }}>
          <div style={{ fontWeight:800, marginBottom:8, fontSize:12, letterSpacing:0.5 }}>DECK & DISCARD</div>
          <div style={{ fontSize:12, color:'var(--c-muted)', marginBottom:8 }}>Deck: {deckCount} cards · Discard: {discardCount} cards</div>
          {discardTop && <GameCard card={discardTop} small artMap={artMap} />}
        </div>
        <div className="panel" style={{ padding:12, maxHeight:220, overflowY:'auto' }}>
          <div style={{ fontWeight:800, marginBottom:8, fontSize:12, letterSpacing:0.5 }}>LOG</div>
          {[...(log||[])].reverse().map((entry, i) => (
            <div key={i} style={{ fontSize:11, color:'var(--c-muted)', marginBottom:4, lineHeight:1.4 }}>{entry.msg}</div>
          ))}
        </div>
      </div>
    </div>
  );
}

export default function App() {
  const [screen, setScreen]         = useState('join');
  const [playerId, setPlayerId]     = useState(null);
  const [roomId, setRoomId]         = useState(null);
  const [gameState, setGameState]   = useState(null);
  const [error, setError]           = useState('');
  const [showArtMgr, setShowArtMgr] = useState(false);
  const [isSpectating, setIsSpectating] = useState(false);
  const [cardScale, setCardScaleState] = useState(() => CardSizeStore.load());
  const [devUnlocked, setDevUnlocked] = useState(() => DevStore.unlocked());
  const [devBusy, setDevBusy]       = useState(false);
  const [devEvents, setDevEvents]   = useState(null);
  // Server said "Dev access required" on a socket that used to be authenticated
  // (reconnect lost the session / creds expired) → pop the login form to renew.
  const [devRelogin, setDevRelogin] = useState(false);
  const [reportCode, setReportCode]     = useState(null);
  const [reports, setReports]           = useState(null);
  const [reportsOpen, setReportsOpen]   = useState(0);
  const [reportDetail, setReportDetail] = useState(null);

  // Unlock 8-bit Web Audio on first user interaction + play soft UI click blips
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onUnlock = () => { SoundEngine.unlock(); MusicManager.unlock(); };
    const onClick = (e) => {
      SoundEngine.unlock();
      MusicManager.unlock();
      const target = e.target?.closest?.('button, .btn, .game-card-selectable');
      if (target && !target.disabled) SoundEngine.playSfx('click');
    };
    document.addEventListener('pointerdown', onUnlock, { passive: true });
    document.addEventListener('keydown', onUnlock, { passive: true });
    document.addEventListener('click', onClick, { passive: true });
    const unsubMusic = AudioSettingsStore.subscribe(() => MusicManager.sync());
    return () => {
      unsubMusic();
      document.removeEventListener('pointerdown', onUnlock);
      document.removeEventListener('keydown', onUnlock);
      document.removeEventListener('click', onClick);
    };
  }, []);

  // Applies globally via CSS var — every GameCard picks this up automatically,
  // wherever in the tree it's rendered, with no prop drilling needed.
  useEffect(() => {
    document.documentElement.style.setProperty('--card-scale', cardScale);
  }, [cardScale]);
  const setCardScale = (v) => {
    const rounded = Math.round(v * 100) / 100;
    const clamped = Math.min(CardSizeStore.MAX, Math.max(CardSizeStore.MIN, rounded));
    setCardScaleState(clamped);
    CardSizeStore.save(clamped);
  };

  // Use refs to avoid stale closures in WS handlers
  const screenRef    = useRef(screen);
  const playerIdRef  = useRef(playerId);
  const roomIdRef    = useRef(roomId);
  const pendingBotDifficulty = useRef(null); // set by "Play vs Bot" quick-start
  const pendingDevPlan = useRef(null);  // dev quick-table plan, applied after 'joined'
  const winHoldRef     = useRef(null);  // pending delayed switch to the game-over screen
  const devCredsTry    = useRef(null);  // creds awaiting a dev_ready ok from the server
  const [loadingPlayers, setLoadingPlayers] = useState(null); // roster during the pre-game art-loading gate (null = not loading)
  const [ownPct, setOwnPct] = useState(0);
  const [justStarted, setJustStarted] = useState(false);      // play the READY…START! intro once, on a genuine start
  const sentPctRef = useRef(-1);
  useEffect(() => { screenRef.current   = screen;    }, [screen]);
  useEffect(() => { playerIdRef.current = playerId;  }, [playerId]);
  useEffect(() => { roomIdRef.current   = roomId;    }, [roomId]);

  // Wait for the winning unicorn to finish its "enter stable" flight / spotlight
  // (and the victory fireworks) before covering the board with the game-over
  // panel. Without this every other player got the result screen while the winner
  // was still watching their 7th unicorn land, which looked like a skipped turn.
  const WIN_ANIM_HOLD_MS = 3200;
  const enterGameOver = () => {
    if (winHoldRef.current) return;
    if (screenRef.current !== 'game') { setScreen('gameover'); return; }
    winHoldRef.current = setTimeout(() => {
      winHoldRef.current = null;
      setScreen('gameover');
    }, WIN_ANIM_HOLD_MS);
  };
  const cancelWinHold = () => {
    if (winHoldRef.current) { clearTimeout(winHoldRef.current); winHoldRef.current = null; }
  };

  const initialRoom = new URLSearchParams(window.location.search).get('room');

  const wsUrl = API_BASE.replace(/^http/, 'ws');

  const { connected, send, on } = useGameSocket(wsUrl);
  // R30: the UI trail flows through THIS socket; report stores land in the dev console.
  useEffect(() => { UiRlog.setSender(send); return () => UiRlog.setSender(null); }, [send]);
  on('bug_report_saved', (msg) => { setReportCode(msg.code); });
  on('reports_list', (msg) => { setReports(msg.reports || []); setReportsOpen(msg.open || 0); });
  on('reports_get', (msg) => setReportDetail(msg.report || null));
  on('reports_resolve_done', (msg) => {
    setReports(rs => (rs || []).map(r => r.code === msg.code ? { ...r, resolved: !!msg.resolved } : r));
    setReportsOpen(msg.open || 0);
    setReportDetail(d => (d && d.code === msg.code ? { ...d, resolved: !!msg.resolved } : d));
  });

  // ── Register WS message handlers ──────────────────────────────────────────
  // These are re-registered on every render so they always see fresh state.
  // The handlers object in useGameSocket is a ref, so the latest fn is always called.
  on('joined', (msg) => {
    setPlayerId(msg.playerId);
    setRoomId(msg.roomId);
    setIsSpectating(false);
    setScreen('lobby');
    setError('');
    localStorage.setItem('uu_pid',  msg.playerId);
    localStorage.setItem('uu_room', msg.roomId);
    if (pendingBotDifficulty.current) {
      send({ type:'add_bot', difficulty: pendingBotDifficulty.current });
      pendingBotDifficulty.current = null;
    }
    if (pendingDevPlan.current) {
      const plan = pendingDevPlan.current; pendingDevPlan.current = null;
      send({ type:'update_settings', settings: { baseDecks: plan.decks, expansions: plan.exps, winCondition: plan.win, debugMode: !!plan.debugMode } });
      for (let i = 0; i < plan.botCount; i++) send({ type:'add_bot', difficulty: plan.difficulty });
      setTimeout(() => send({ type:'start_game' }), 400);
      setDevBusy(false);
    }
  });

  on('dev_ready', (msg) => {
    if (msg.ok) {
      if (devCredsTry.current) { DevStore.unlock(devCredsTry.current.user, devCredsTry.current.pass); devCredsTry.current = null; }
      setDevUnlocked(true);
      setDevBusy(false);
      setDevRelogin(false);
      send({ type: 'reports_list' }); // badge count appears without opening the console
    } else {
      devCredsTry.current = null;
      setDevBusy(false);
      // A previously-good session just failed to re-auth (server restarted with new
      // credentials, sessionStorage was purged…) — offer the renew form immediately.
      if (devUnlocked || DevStore.unlocked()) setDevRelogin(true);
      setError('⛔ Dev login failed — wrong user or password.');
      setTimeout(() => setError(''), 5000);
    }
  });

  on('dev_events', (msg) => setDevEvents(msg.events || []));

  on('joined_spectator', (msg) => {
    setRoomId(msg.roomId);
    setPlayerId(null);
    setIsSpectating(true);
    setScreen('spectate');
    setError('');
  });

  on('state_update', (msg) => {
    setGameState(msg.state);
    if (isSpectating) return; // spectator screen doesn't change based on phase
    const p = msg.state.phase;
    if      (p === 'waiting')   { cancelWinHold(); setScreen(loadingPlayers ? 'loading' : 'lobby'); } // a roster refresh must not eject us from the loading gate
    else if (p === 'game_over' || msg.state.winner) enterGameOver();
    else                        setScreen('game');
  });

  on('loading_started', (msg) => {
    if (isSpectating) return;
    setLoadingPlayers(msg.players || []);
    const wasLoading = screenRef.current === 'loading';
    setScreen('loading');
    if (!wasLoading) { // roster re-broadcasts (join/bot changes) must not restart the download
      setOwnPct(0); sentPctRef.current = -1;
      preloadAllArt(pct => {
        setOwnPct(pct);
        if (pct > sentPctRef.current && (pct - sentPctRef.current >= 5 || pct >= 100)) {
          sentPctRef.current = pct;
          send({ type:'art_progress', pct });
        }
      });
    }
  });
  on('art_progress', (msg) => {
    setLoadingPlayers(list => (list || []).map(p => p.id === msg.playerId ? { ...p, pct: msg.pct } : p));
  });
  on('loading_cancelled', (msg) => {
    setLoadingPlayers(null);
    setScreen('lobby');
    setError(msg.error || 'Could not start the game');
    setTimeout(() => setError(''), 6000);
  });

  on('game_started', () => { cancelWinHold(); setLoadingPlayers(null); setJustStarted(true); setScreen('game'); });
  on('game_over',    () => enterGameOver());
  on('error', (msg) => {
    // Dev session dropped (per-socket flag lost on a silent reconnect, or the token
    // expired) → bring back the login form so the user can renew, don't just toast it.
    if (/dev access required/i.test(msg.error || '')) {
      setDevRelogin(true);
      setError('🔒 Dev access expired — re-enter your credentials to continue.');
      setTimeout(() => setError(''), 6000);
      return;
    }
    // Detect stale-session errors (room gone after server restart)
    const isStaleSession = /room not found|unknown room|player not found/i.test(msg.error || '');
    if (isStaleSession) {
      localStorage.removeItem('uu_pid');
      localStorage.removeItem('uu_room');
      setPlayerId(null); setRoomId(null); setGameState(null); setScreen('join');
      setError('⚠ Session expired (server may have restarted). Please create or join a new room.');
    } else {
      setError(msg.error);
    }
    setTimeout(() => setError(''), 6000);
  });

  // ── Auto-reconnect after page refresh OR a dropped WebSocket ─────────────
  // The SERVER associates playerId/roomId with a specific WebSocket connection
  // (not with the browser session) — see index.js, where those are per-connection
  // closure variables reset to null on every new socket. So whenever the
  // underlying WebSocket drops and reconnects (flaky wifi, mobile network
  // handoff, phone backgrounding the tab, etc.), the server has completely
  // forgotten who this new connection belongs to, even though the CLIENT still
  // has playerId/roomId in React state from before the drop. Every subsequent
  // action would silently fail server-side ('Not in a game'), and the server
  // keeps broadcasting to the old, now-dead socket — leaving the game looking
  // frozen until the page was manually refreshed (which reset playerId to null,
  // letting this effect's guard pass again).
  //
  // Fix: re-send 'join' with the known playerId every time the socket
  // (re)connects — not only the very first time — so a reconnect mid-game
  // re-attaches to the existing player rather than requiring a hard refresh.
  useEffect(() => {
    if (!connected) return;
    // Re-auth dev on every (re)connect — the server tracks dev per socket, so a
    // dropped connection silently drops the audit-event stream until re-verified.
    const creds = DevStore.creds();
    if (creds) { devCredsTry.current = creds; send({ type:'dev_auth', user:creds.user, pass:creds.pass }); }
    const pid  = playerId || localStorage.getItem('uu_pid');
    const room = roomId   || localStorage.getItem('uu_room');
    const name = localStorage.getItem('uu_name');
    if (pid && room && name) {
      send({ type:'join', name, room, playerId:pid });
    }
  }, [connected]); // eslint-disable-line

  const handleBackToLobby = () => {
    cancelWinHold();
    setJustStarted(false);
    send({ type: 'back_to_lobby' });
  };

  // Pass the stored playerId so re-joining a room we already had a seat in
  // reclaims THAT seat (and its host flag) instead of minting a fresh player —
  // without it the rejoining human lands on a brand-new, non-host seat and the
  // server refuses to start the game ("Only host can start").
  const handleJoin     = (name, room) => send({ type:'join', name, room, playerId: playerId || localStorage.getItem('uu_pid') || null });
  const handleWatch    = (room) => send({ type:'join_spectator', room });
  const handlePlayVsBot = async (name, difficulty) => {
    localStorage.setItem('uu_name', name);
    try {
      const r = await fetch(`${API_BASE}/api/rooms`, { method:'POST' });
      if (!r.ok) throw new Error('Server error');
      const { roomId: newRoomId } = await r.json();
      pendingBotDifficulty.current = difficulty || 'medium';
      send({ type:'join', name, room: newRoomId });
    } catch (e) {
      setError('Could not create room — is the server running?');
      setTimeout(() => setError(''), 6000);
    }
  };
  const handleStart    = () => send({ type:'start_game' });
  const handleDevAuth  = (user, pass) => { devCredsTry.current = { user, pass }; send({ type:'dev_auth', user, pass }); };
  const handleDevLock  = () => { setDevUnlocked(false); setDevEvents(null); };
  const handleDevCreate = async (plan) => {
    try {
      setDevBusy(true);
      const creds = DevStore.creds();
      if (!plan.includeMe) {
        // Bots-only table: the server seeds bots + settings and starts the game;
        // we come in as a spectator.
        const r = await fetch(`${API_BASE}/api/rooms`, {
          method:'POST', headers:{ 'Content-Type':'application/json' },
          body: JSON.stringify({ dev: { pass: creds?.pass, botCount: Math.max(2, plan.botCount), difficulty: plan.difficulty,
                                         baseDecks: plan.decks, expansions: plan.exps, winCondition: plan.win, human: false } }),
        });
        if (!r.ok) throw new Error('Server error');
        const { roomId: newRoomId } = await r.json();
        send({ type:'join_spectator', room: newRoomId });
        setDevBusy(false);
        return;
      }
      const r = await fetch(`${API_BASE}/api/rooms`, { method:'POST' });
      if (!r.ok) throw new Error('Server error');
      const { roomId: newRoomId } = await r.json();
      const name = (localStorage.getItem('uu_name') || 'Dev').slice(0, 24);
      pendingDevPlan.current = plan;
      send({ type:'join', name, room: newRoomId });
    } catch (e) {
      setDevBusy(false);
      setError('Could not create dev room — is the server running?');
      setTimeout(() => setError(''), 6000);
    }
  };
  const handleSettings = (settings) => send({ type:'update_settings', settings });
  const handleAddBot   = (name, difficulty) => send({ type:'add_bot', name, difficulty });
  const handleRemoveBot = (botId) => send({ type:'remove_bot', botId });
  const handleLeave    = () => {
    cancelWinHold();
    // Release the seat immediately — otherwise the socket stays registered and a
    // mid-game table would keep waiting on a player who already left the screen.
    // The server turns the abandoned seat into a bot when another human remains.
    if (!isSpectating && playerId) send({ type: 'leave_room' });
    // Clear session
    localStorage.removeItem('uu_pid');
    localStorage.removeItem('uu_room');
    setScreen('join');
    setGameState(null);
    setPlayerId(null);
    setRoomId(null);
    setIsSpectating(false);
    setLoadingPlayers(null);
    setReportCode(null);
    setJustStarted(false);
    window.history.replaceState({}, '', window.location.pathname);
  };

  return (
    <div style={screen === 'game' ? { height: '100%' } : undefined}>
      <MobileFullscreenGate />
      {/* Connection indicator + version (hidden in-game so it never overlaps the header Menu button) */}
      {screen !== 'game' && (
        <div style={{ position:'fixed', top:10, left:10, zIndex:999, display:'flex', alignItems:'center', gap:6, pointerEvents:'none', userSelect:'none' }}>
          <div
            style={{ width:8, height:8, borderRadius:'50%', background: connected?'var(--c-green)':'var(--c-red)', boxShadow: connected?'0 0 8px rgba(79,255,160,0.6)':'0 0 8px rgba(255,85,85,0.6)', transition:'background 0.3s' }}
            title={connected ? 'Connected' : 'Reconnecting…'}
          />
          <span style={{ fontSize:10, color:'var(--c-muted)', opacity:0.45, fontWeight:300, letterSpacing:0.3 }}>
            version {APP_VERSION}
          </span>
        </div>
      )}

      {/* Error toast */}
      {error && (
        <div onClick={()=>setError('')} style={{ position:'fixed', top:16, left:'50%', transform:'translateX(-50%)', background:'rgba(255,85,85,0.18)', border:'1.5px solid rgba(255,85,85,0.5)', borderRadius:10, padding:'10px 20px', fontSize:13, zIndex:1000, color:'var(--c-red)', fontWeight:700, cursor:'pointer', maxWidth:'90vw', textAlign:'center', lineHeight:1.5 }}>
          {error} <span style={{opacity:0.6,fontSize:11,marginLeft:8}}>(click to dismiss)</span>
        </div>
      )}

      {/* Art Manager (only from main menu) */}
      {showArtMgr && <ArtManager onClose={()=>setShowArtMgr(false)} />}

      {screen === 'join' && (
        <JoinScreen
          onJoin={handleJoin}
          onWatch={handleWatch}
          onPlayVsBot={handlePlayVsBot}
          initialRoom={initialRoom}
          onOpenArtManager={() => setShowArtMgr(true)}
          cardScale={cardScale}
          setCardScale={setCardScale}
          devUnlocked={devUnlocked}
          onDevAuth={handleDevAuth}
          onDevCreate={handleDevCreate}
          onDevLock={handleDevLock}
          devBusy={devBusy}
        />
      )}

      {screen === 'spectate' && gameState && (
        <SpectatorBoard state={gameState} onLeave={handleLeave} cardScale={cardScale} setCardScale={setCardScale} />
      )}

      {screen === 'loading' && (
        <LoadingScreen players={loadingPlayers || []} selfPid={playerId} ownPct={ownPct} />
      )}

      {screen === 'lobby' && gameState && (
        <LobbyScreen
          players={gameState.players}
          isHost={gameState.players[playerId]?.isHost}
          roomId={roomId}
          onStart={handleStart}
          onSettings={handleSettings}
          settings={gameState.settings}
          onLeave={handleLeave}
          onAddBot={handleAddBot}
          onRemoveBot={handleRemoveBot}
        />
      )}

      {screen === 'game' && gameState && playerId && (
        <GameBoard
          state={gameState}
          playerId={playerId}
          send={send}
          onLeave={handleLeave}
          cardScale={cardScale}
          setCardScale={setCardScale}
          justStarted={justStarted}
          onIntroDone={() => setJustStarted(false)}
          reportCode={reportCode}
          onClearCode={() => setReportCode(null)}
        />
      )}

      {screen === 'gameover' && gameState && (
        <GameOverScreen
          winner={gameState.winner}
          players={gameState.players}
          winCondition={gameState.winCondition}
          playerId={playerId}
          onBackToMenu={handleLeave}
          onBackToLobby={handleBackToLobby}
          roomId={roomId}
        />
      )}

      {/* Dev Toolkit console — fixed overlay, only ever mounted once dev_auth passed.
          Mounted on every screen (reports are reviewable from the menu too). */}
      {devUnlocked && (
        <DevConsole send={send} state={gameState} devEvents={devEvents}
          reports={reports} reportsOpen={reportsOpen} reportDetail={reportDetail}
          onCloseDetail={() => { setReportDetail(null); UiRlog.ev('ui', 'close-report-detail'); }} />
      )}

      {/* Renew form — pops when the server rejects a dev action ("Dev access required")
          so the user can re-authenticate without hunting for the 🛠 button. */}
      {devRelogin && (
        <div data-dev-relogin>
          <DevLoginModal
            onClose={() => setDevRelogin(false)}
            onSubmit={(u, p) => { setDevRelogin(false); handleDevAuth(u, p); }}
          />
        </div>
      )}
    </div>
  );
}

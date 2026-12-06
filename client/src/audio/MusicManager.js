// ─── Theme Music Manager (MP3 playlist with crossfade + preload) ───────────────
// Discovers every audio file dropped into ./musics (recursively) at build time via
// Vite's import.meta.glob, so adding a new .mp3 to that folder is all it takes —
// no code changes needed. Handles continuous playback, sequential/random order,
// gapless-ish crossfade, and preloading the next track before the current ends.
import { useEffect, useState } from 'react';
import { AudioSettingsStore } from './SoundEngine';

// Eagerly resolve every supported audio asset under ./musics to its hashed URL.
const AUDIO_URLS = import.meta.glob('./musics/**/*.{mp3,wav,ogg,m4a,flac,aac,opus}', {
  eager: true,
  query: '?url',
  import: 'default',
});

const AUDIO_EXT = /\.(mp3|wav|ogg|m4a|flac|aac|opus)$/i;

function prettyTitleFromPath(p) {
  // p looks like "./musics/zephiramusic-lofi-chill-612445.mp3"
  let name = p.split('/').pop().replace(AUDIO_EXT, '');
  const tokens = name.split('-').filter(Boolean);
  // Drop a trailing numeric id (e.g. 612445) if present.
  if (tokens.length > 1 && /^\d+$/.test(tokens[tokens.length - 1])) tokens.pop();
  let artist = '';
  if (tokens.length >= 3 && /^[a-z]+$/i.test(tokens[0])) {
    artist = tokens.shift();
  }
  const title = tokens
    .map((t) => t.charAt(0).toUpperCase() + t.slice(1))
    .join(' ');
  return { title: title || name, artist: artist ? artist.replace(/([a-z])([A-Z])/g, '$1 $2') : '' };
}

function buildPlaylist() {
  return Object.entries(AUDIO_URLS)
    .map(([path, url]) => {
      const { title, artist } = prettyTitleFromPath(path);
      return { id: path, path, url, title, artist };
    })
    .sort((a, b) => a.title.localeCompare(b.title));
}

const CROSSFADE_MS = 1400;

class ThemeMusicManager {
  constructor() {
    this.tracks = buildPlaylist();
    this.index = 0;
    this.current = null; // HTMLAudioElement now playing
    this.preloaded = null; // { index, el } for the upcoming track
    this.playing = false;
    this.unlocked = false;
    this._fadeRaf = null;
    this._listeners = new Set();
    this._volume = 0.25;
    this._onEnded = () => this._advance();
    this._restoreIndex();
  }

  // ── subscriptions ───────────────────────────────────────────────────────────
  subscribe(fn) {
    this._listeners.add(fn);
    return () => this._listeners.delete(fn);
  }
  _notify() {
    for (const fn of this._listeners) {
      try { fn(this.snapshot()); } catch { /* ignore */ }
    }
  }
  snapshot() {
    const s = AudioSettingsStore.load();
    return {
      tracks: this.tracks,
      index: this.index,
      current: this.tracks[this.index] || null,
      playing: this.playing,
      random: !!s.musicRandom,
      repeatOne: !!s.musicRepeatOne,
      enabled: s.bgmEnabled !== false,
      volume: s.bgmVolume,
      unlocked: this.unlocked,
      count: this.tracks.length,
    };
  }

  // ── settings persistence ────────────────────────────────────────────────────
  _restoreIndex() {
    const s = AudioSettingsStore.load();
    const id = s.musicTrackId;
    const i = this.tracks.findIndex((t) => t.id === id);
    if (i >= 0) this.index = i;
  }
  _persistIndex() {
    const t = this.tracks[this.index];
    if (t) AudioSettingsStore.set('musicTrackId', t.id);
  }

  _makeEl(url) {
    const el = new Audio();
    el.preload = 'auto';
    el.src = url;
    el.volume = 0;
    el.addEventListener('ended', this._onEnded);
    return el;
  }

  // ── unlock (must follow a user gesture for autoplay policies) ────────────────
  unlock() {
    this.unlocked = true;
    const s = AudioSettingsStore.load();
    this._volume = s.bgmVolume;
    if (s.bgmEnabled !== false && this.tracks.length && !this.current) {
      this._startIndex(this.index);
    }
    this._notify();
  }

  sync() {
    const s = AudioSettingsStore.load();
    this._volume = s.bgmVolume;
    if (s.bgmEnabled === false) {
      this.pause();
    } else if (this.unlocked && !this.current && this.tracks.length) {
      this._startIndex(this.index);
    } else if (this.current) {
      this._applyVolume();
    }
    this._notify();
  }

  // ── playback ────────────────────────────────────────────────────────────────
  _startIndex(i) {
    if (!this.tracks.length) return;
    this.index = (i + this.tracks.length) % this.tracks.length;
    const track = this.tracks[this.index];
    const el = this._makeEl(track.url);
    this.current = el;
    this.playing = true;
    el.volume = 0;
    const p = el.play();
    if (p && typeof p.catch === 'function') p.catch(() => { this.playing = false; this._notify(); });
    this._fadeTo(el, this._volume, CROSSFADE_MS);
    this._persistIndex();
    this._preloadNext();
    this._notify();
  }

  _advance() {
    const s = AudioSettingsStore.load();
    if (s.musicRepeatOne) {
      // Loop only the current track (gapless replay of the same index).
      this._crossfadeTo(this.index);
      return;
    }
    let next;
    if (s.musicRandom && this.tracks.length > 1) {
      do { next = Math.floor(Math.random() * this.tracks.length); } while (next === this.index);
    } else {
      next = (this.index + 1) % this.tracks.length;
    }
    this._crossfadeTo(next);
  }

  _crossfadeTo(i) {
    if (!this.tracks.length) return;
    const old = this.current;
    let el = this.preloaded && this.preloaded.index === i ? this.preloaded.el : null;
    if (el) {
      el.removeEventListener('ended', this._onEnded);
      el.addEventListener('ended', this._onEnded);
    } else {
      el = this._makeEl(this.tracks[i].url);
    }
    this.preloaded = null;
    this.index = i;
    this.current = el;
    this.playing = true;
    el.volume = 0;
    const p = el.play();
    if (p && typeof p.catch === 'function') p.catch(() => { this.playing = false; this._notify(); });

    if (old) {
      this._fadeTo(old, 0, CROSSFADE_MS, () => {
        try { old.pause(); old.currentTime = 0; old.removeEventListener('ended', this._onEnded); } catch { /* ignore */ }
      });
    }
    this._fadeTo(el, this._volume, CROSSFADE_MS);
    this._persistIndex();
    this._preloadNext();
    this._notify();
  }

  _preloadNext() {
    if (!this.tracks.length) return;
    let ni;
    const s = AudioSettingsStore.load();
    if (s.musicRepeatOne) {
      ni = this.index; // preload the same track for a gapless loop
    } else if (s.musicRandom && this.tracks.length > 1) {
      do { ni = Math.floor(Math.random() * this.tracks.length); } while (ni === this.index);
    } else {
      ni = (this.index + 1) % this.tracks.length;
    }
    // Already preloaded for this index? keep it.
    if (this.preloaded && this.preloaded.index === ni) return;
    if (this.preloaded) {
      try { this.preloaded.el.pause(); this.preloaded.el.removeEventListener('ended', this._onEnded); } catch { /* ignore */ }
    }
    const el = this._makeEl(this.tracks[ni].url);
    try { el.load(); } catch { /* ignore */ }
    this.preloaded = { index: ni, el };
  }

  // ── public controls ─────────────────────────────────────────────────────────
  next() { this._crossfadeTo(this._nextIndex()); }
  prev() { this._crossfadeTo(this._prevIndex()); }
  _nextIndex() {
    const s = AudioSettingsStore.load();
    if (s.musicRandom && this.tracks.length > 1) {
      let n; do { n = Math.floor(Math.random() * this.tracks.length); } while (n === this.index); return n;
    }
    return (this.index + 1) % this.tracks.length;
  }
  _prevIndex() { return (this.index - 1 + this.tracks.length) % this.tracks.length; }

  playTrackById(id) {
    const i = this.tracks.findIndex((t) => t.id === id);
    if (i >= 0) this._crossfadeTo(i);
  }

  togglePlay() {
    if (this.playing) this.pause();
    else if (this.current) {
      this.playing = true;
      const p = this.current.play();
      if (p && typeof p.catch === 'function') p.catch(() => { this.playing = false; this._notify(); });
      this._fadeTo(this.current, this._volume, 500);
      this._notify();
    } else if (this.tracks.length) {
      this.unlocked = true;
      this._startIndex(this.index);
    }
  }

  pause() {
    if (this._fadeRaf) { cancelAnimationFrame(this._fadeRaf); this._fadeRaf = null; }
    if (this.current) {
      try { this.current.pause(); } catch { /* ignore */ }
    }
    this.playing = false;
    this._notify();
  }

  setRandom(v) {
    AudioSettingsStore.set('musicRandom', !!v);
    this._preloadNext();
    this._notify();
  }

  setRepeatOne(v) {
    AudioSettingsStore.set('musicRepeatOne', !!v);
    this._preloadNext();
    this._notify();
  }

  // ── volume / fade helpers ───────────────────────────────────────────────────
  _applyVolume() {
    if (this.current) this.current.volume = Math.max(0, Math.min(1, this._volume));
  }
  _fadeTo(el, target, ms, onDone) {
    if (!el) { onDone && onDone(); return; }
    const start = el.volume;
    const t0 = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    const dur = Math.max(1, ms);
    const step = (now) => {
      const k = Math.min(1, (now - t0) / dur);
      el.volume = Math.max(0, Math.min(1, start + (target - start) * k));
      if (k < 1) {
        this._fadeRaf = requestAnimationFrame(step);
      } else {
        this._fadeRaf = null;
        onDone && onDone();
      }
    };
    this._fadeRaf = requestAnimationFrame(step);
  }
}

export const MusicManager = new ThemeMusicManager();

// React hook to read the manager's reactive snapshot.
export function useMusic() {
  const [snap, setSnap] = useState(() => MusicManager.snapshot());
  useEffect(() => {
    setSnap(MusicManager.snapshot());
    return MusicManager.subscribe(setSnap);
  }, []);
  return snap;
}
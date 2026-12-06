// ─── 8-Bit Chiptune Web Audio Engine (Zero external assets) ───────────────────
// Nintendo-style BGM: composed melodies with varied rhythm, a harmony/arpeggio
// channel, a triangle bass, and light noise percussion. Multiple ~1-minute
// themes are chosen at random and cycled so the music never feels repetitive.

export const DEFAULT_AUDIO_SETTINGS = {
  bgmEnabled: true,
  bgmVolume: 0.25,
  sfxEnabled: true,
  sfxVolume: 0.6,
  uiClick: true,
  musicRandom: false,
  musicRepeatOne: false,
  musicTrackId: null,
};

export const AudioSettingsStore = {
  KEY: 'uu_audio_settings',
  listeners: new Set(),
  load() {
    try {
      const raw = JSON.parse(localStorage.getItem(this.KEY) || '{}');
      return { ...DEFAULT_AUDIO_SETTINGS, ...raw };
    } catch {
      return { ...DEFAULT_AUDIO_SETTINGS };
    }
  },
  save(settings) {
    try {
      localStorage.setItem(this.KEY, JSON.stringify(settings));
    } catch {}
    this._notify();
  },
  set(key, value) {
    const cur = this.load();
    cur[key] = value;
    this.save(cur);
  },
  reset() {
    this.save({ ...DEFAULT_AUDIO_SETTINGS });
  },
  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  },
  _notify() {
    this.listeners.forEach((fn) => {
      try { fn(); } catch {}
    });
  },
};

// ─── Note name → frequency ────────────────────────────────────────────────────
const NOTE_INDEX = { C: 0, 'C#': 1, D: 2, 'D#': 3, E: 4, F: 5, 'F#': 6, G: 7, 'G#': 8, A: 9, 'A#': 10, B: 11 };
function noteFreq(name) {
  if (!name || name === '-' || name === '.') return 0; // rest / hold
  const m = /^([A-G]#?)(-?\d)$/.exec(name);
  if (!m) return 0;
  const semis = NOTE_INDEX[m[1]] + (parseInt(m[2], 10) + 1) * 12;
  return 440 * Math.pow(2, (semis - 69) / 12);
}

// Parse a space-separated score into [freq, steps] pairs.
// Token grammar: NOTE[:duration]  e.g. "C5:2 E5:2 G5:4 -:2"  (default duration 2)
function parseScore(str) {
  const out = [];
  for (const tok of str.trim().split(/\s+/)) {
    const [n, d] = tok.split(':');
    out.push([noteFreq(n), d ? parseInt(d, 10) : 2]);
  }
  return out;
}

// Expand [freq,steps] pairs into a flat per-step frequency array (0 = nothing new).
function expandPairs(pairs) {
  const arr = [];
  for (const [f, d] of pairs) {
    arr.push(f);
    for (let i = 1; i < d; i++) arr.push(0); // sustain handled by gain envelope
  }
  return arr;
}

// ─── Composed Nintendo-style themes ───────────────────────────────────────────
// Each theme provides melody / harmony / bass scores (same total length) plus a
// noise pattern and tempo. ~1 minute is achieved by looping the composed phrase.
const THEMES = [
  {
    name: 'Meadow Parade',
    tickMs: 135,
    melody: parseScore(`
      E5:2 G5:2 C6:2 G5:2 E5:2 C5:2 D5:2 E5:2
      F5:2 A5:2 C6:2 A5:2 F5:2 D5:2 E5:4
      E5:2 G5:2 C6:2 E6:2 D6:2 C6:2 G5:2 E5:2
      F5:2 E5:2 D5:2 C5:2 D5:2 E5:2 C5:4`),
    harmony: parseScore(`
      C5:2 E5:2 G5:2 E5:2 C5:2 E5:2 G5:2 E5:2
      A4:2 C5:2 F5:2 C5:2 A4:2 C5:2 F5:2 C5:2
      C5:2 E5:2 G5:2 C6:2 G5:2 E5:2 C5:2 E5:2
      A4:2 C5:2 F5:2 A5:2 G5:2 F5:2 E5:4`),
    bass: parseScore(`
      C3:4 G3:4 C3:4 G3:4
      F2:4 C3:4 F2:4 C3:4
      C3:4 G3:4 C3:4 G3:4
      F2:4 G2:4 C3:4 C3:4`),
    noise: 'x.x.x.x.',
  },
  {
    name: 'Starlight Woods',
    tickMs: 150,
    melody: parseScore(`
      A4:2 C5:2 E5:4 D5:2 C5:2 B4:4
      A4:2 C5:2 E5:4 G5:2 E5:2 D5:4
      C5:2 E5:2 A5:4 G5:2 E5:2 D5:4
      E5:2 D5:2 C5:2 B4:2 A4:6 -:2`),
    harmony: parseScore(`
      E4:2 A4:2 C5:4 B4:2 A4:2 G4:4
      E4:2 A4:2 C5:4 E5:2 C5:2 B4:4
      A4:2 C5:2 E5:4 D5:2 C5:2 B4:4
      C5:2 B4:2 A4:2 G4:2 A4:6 -:2`),
    bass: parseScore(`
      A2:4 E3:4 A2:4 E3:4
      F2:4 C3:4 F2:4 C3:4
      C3:4 G3:4 C3:4 G3:4
      A2:4 E3:4 A2:4 A2:4`),
    noise: '..x...x.',
  },
  {
    name: 'Cozy Cottage',
    tickMs: 160,
    melody: parseScore(`
      C5:2 E5:2 G5:2 E5:2 F5:2 A5:2 G5:4
      E5:2 G5:2 C6:2 G5:2 A5:2 F5:2 E5:4
      D5:2 F5:2 A5:2 F5:2 G5:2 B5:2 A5:4
      G5:2 E5:2 C5:2 D5:2 C5:6 -:2`),
    harmony: parseScore(`
      E5:2 G5:2 C6:2 G5:2 A5:2 C6:2 B5:4
      C6:2 G5:2 E5:2 G5:2 A5:2 C6:2 G5:4
      F5:2 A5:2 D6:2 A5:2 G5:2 B5:2 D6:4
      B5:2 G5:2 E5:2 F5:2 E5:6 -:2`),
    bass: parseScore(`
      C3:4 G3:4 F2:4 C3:4
      C3:4 G3:4 F2:4 C3:4
      D3:4 A3:4 G2:4 D3:4
      C3:4 G2:4 C3:4 C3:4`),
    noise: 'x..x..x.',
  },
  {
    name: 'Petal Breeze',
    tickMs: 145,
    melody: parseScore(`
      G5:2 E5:2 C5:2 E5:2 G5:4 A5:2 G5:2
      E5:4 D5:2 C5:2 D5:4 -:2 E5:2
      G5:2 A5:2 C6:2 A5:2 G5:2 E5:2 D5:4
      E5:2 G5:2 E5:2 D5:2 C5:6 -:2`),
    harmony: parseScore(`
      C5:2 G4:2 E4:2 G4:2 C5:4 E5:2 D5:2
      C5:4 B4:2 A4:2 B4:4 -:2 C5:2
      E5:2 F5:2 A5:2 F5:2 E5:2 C5:2 B4:4
      C5:2 E5:2 C5:2 B4:2 A4:6 -:2`),
    bass: parseScore(`
      C3:4 G2:4 A2:4 E2:4
      F2:4 G2:4 C3:4 C3:4
      C3:4 G2:4 A2:4 E2:4
      F2:4 G2:4 C3:4 C3:4`),
    noise: '..x..x..',
  },
  {
    name: 'Twilight Lake',
    tickMs: 170,
    melody: parseScore(`
      D5:4 F5:2 A5:2 G5:4 F5:2 E5:2
      D5:4 F5:2 A5:2 C6:4 A5:2 F5:2
      E5:4 G5:2 Bb5:2 A5:4 G5:2 F5:2
      E5:2 D5:2 C5:2 D5:2 A4:6 -:2`),
    harmony: parseScore(`
      A4:4 D5:2 F5:2 E5:4 D5:2 C#5:2
      A4:4 D5:2 F5:2 A5:4 F5:2 D5:2
      C5:4 E5:2 G5:2 F5:4 E5:2 D5:2
      C#5:2 D5:2 E5:2 D5:2 A4:6 -:2`),
    bass: parseScore(`
      D3:4 A3:4 D3:4 A3:4
      Bb2:4 F3:4 Bb2:4 F3:4
      C3:4 G3:4 C3:4 G3:4
      A2:4 E3:4 D3:4 D3:4`),
    noise: 'x...x...',
  },
  {
    name: 'Sunrise Festival',
    tickMs: 130,
    melody: parseScore(`
      C5:2 C5:2 G5:2 G5:2 A5:2 A5:2 G5:4
      F5:2 F5:2 E5:2 E5:2 D5:2 D5:2 C5:4
      G5:2 G5:2 F5:2 F5:2 E5:2 E5:2 D5:4
      G5:2 G5:2 F5:2 F5:2 E5:2 E5:2 D5:4`),
    harmony: parseScore(`
      E5:2 E5:2 C5:2 C5:2 F5:2 F5:2 E5:4
      D5:2 D5:2 C5:2 C5:2 B4:2 B4:2 C5:4
      E5:2 E5:2 D5:2 D5:2 C5:2 C5:2 B4:4
      E5:2 E5:2 D5:2 D5:2 C5:2 C5:2 B4:4`),
    bass: parseScore(`
      C3:4 C3:4 F2:4 G2:4
      C3:4 C3:4 G2:4 C3:4
      C3:4 G2:4 A2:4 E2:4
      C3:4 G2:4 A2:4 G2:4`),
    noise: 'x.x.xx..',
  },
];

// Pre-expand each theme into per-step channel arrays + total length.
const BGM_TRACKS = THEMES.map((t) => {
  const melody = expandPairs(t.melody);
  const harmony = expandPairs(t.harmony);
  const bass = expandPairs(t.bass);
  const len = Math.max(melody.length, harmony.length, bass.length);
  return { name: t.name, tickMs: t.tickMs, melody, harmony, bass, noise: t.noise, len };
});

class ChiptuneEngine {
  constructor() {
    this.ctx = null;
    this.bgmGain = null;
    this.sfxGain = null;
    this.bgmFilter = null;
    this.bgmTimer = null;
    this.step = 0;
    this.bgmRunning = false;
    this.unlocked = false;
    this.trackIndex = Math.floor(Math.random() * BGM_TRACKS.length);
    this._noiseBuf = null;
    this.useChiptuneBgm = false; // MP3 ThemeMusicManager owns background music now
  }

  _ensureCtx() {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      this.ctx = new AC();
      this.bgmFilter = this.ctx.createBiquadFilter();
      this.bgmFilter.type = 'lowpass';
      this.bgmFilter.frequency.value = 2600; // warm but bright enough for chiptune sparkle

      this.bgmGain = this.ctx.createGain();
      this.sfxGain = this.ctx.createGain();

      this.bgmFilter.connect(this.bgmGain);
      this.bgmGain.connect(this.ctx.destination);
      this.sfxGain.connect(this.ctx.destination);
      this.syncVolumes();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  unlock() {
    const ctx = this._ensureCtx();
    if (!ctx) return;
    this.unlocked = true;
    const s = AudioSettingsStore.load();
    if (s.bgmEnabled && !this.bgmRunning) {
      this.startBgm();
    }
  }

  syncVolumes() {
    const s = AudioSettingsStore.load();
    if (this.bgmGain && this.ctx) {
      this.bgmGain.gain.setTargetAtTime(s.bgmEnabled ? s.bgmVolume * 0.35 : 0, this.ctx.currentTime, 0.04);
    }
    if (this.sfxGain && this.ctx) {
      this.sfxGain.gain.setTargetAtTime(s.sfxEnabled ? s.sfxVolume * 0.5 : 0, this.ctx.currentTime, 0.02);
    }
    if (!s.bgmEnabled && this.bgmRunning) {
      this.stopBgm();
    } else if (s.bgmEnabled && this.unlocked && !this.bgmRunning) {
      this.startBgm();
    }
  }

  _playTone(freq, duration, { type = 'square', gain = 0.25, dest = 'sfx', delay = 0, slideTo = null } = {}) {
    const ctx = this._ensureCtx();
    if (!ctx || !freq) return;
    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (slideTo) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), now + duration);
    }
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(gain, now + 0.012);
    g.gain.exponentialRampToValueAtTime(0.001, now + duration);

    osc.connect(g);
    if (dest === 'bgm' && this.bgmFilter) {
      g.connect(this.bgmFilter);
    } else if (this.sfxGain) {
      g.connect(this.sfxGain);
    }
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  _getNoiseBuffer(ctx) {
    if (this._noiseBuf) return this._noiseBuf;
    const len = Math.floor(ctx.sampleRate * 0.5);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    this._noiseBuf = buf;
    return buf;
  }

  // Short noise burst for BGM percussion (hi-hat-ish), routed through bgmGain.
  _playHat(gain = 0.05, delay = 0) {
    const ctx = this._ensureCtx();
    if (!ctx || !this.bgmGain) return;
    const src = ctx.createBufferSource();
    src.buffer = this._getNoiseBuffer(ctx);
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 6000;
    const g = ctx.createGain();
    const now = ctx.currentTime + delay;
    g.gain.setValueAtTime(gain, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
    src.connect(hp);
    hp.connect(g);
    g.connect(this.bgmGain);
    src.start(now);
    src.stop(now + 0.06);
  }

  _playNoise(duration, { gain = 0.25, delay = 0 } = {}) {
    const ctx = this._ensureCtx();
    if (!ctx || !this.sfxGain) return;
    const sampleRate = ctx.sampleRate;
    const length = Math.max(1, Math.floor(sampleRate * duration));
    const buffer = ctx.createBuffer(1, length, sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = (Math.random() * 2 - 1) * (1 - i / length);
    }
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 600;
    const g = ctx.createGain();
    const now = ctx.currentTime + delay;
    g.gain.setValueAtTime(gain, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + duration);
    src.connect(filter);
    filter.connect(g);
    g.connect(this.sfxGain);
    src.start(now);
  }

  startBgm() {
    if (!this.useChiptuneBgm) return; // MP3 manager handles BGM
    if (this.bgmRunning) return;
    const s = AudioSettingsStore.load();
    if (!s.bgmEnabled) return;
    const ctx = this._ensureCtx();
    if (!ctx) return;

    this.bgmRunning = true;
    this.step = 0;

    const tick = () => {
      if (!this.bgmRunning) return;
      const cur = AudioSettingsStore.load();
      if (!cur.bgmEnabled) {
        this.stopBgm();
        return;
      }
      const track = BGM_TRACKS[this.trackIndex];
      const i = this.step;
      const mel = track.melody[i];
      const har = track.harmony[i];
      const bas = track.bass[i];
      const stepDur = track.tickMs / 1000;

      if (mel) this._playTone(mel, stepDur * 1.6, { type: 'square', gain: 0.10, dest: 'bgm' });
      if (har) this._playTone(har, stepDur * 1.3, { type: 'square', gain: 0.045, dest: 'bgm' });
      if (bas) this._playTone(bas, stepDur * 1.8, { type: 'triangle', gain: 0.16, dest: 'bgm' });

      // Percussion: light hat on the pattern's 'x' hits.
      const pat = track.noise;
      if (pat && pat[i % pat.length] === 'x') this._playHat(0.05);

      this.step++;
      if (this.step >= track.len) {
        this.step = 0;
        // Cycle to a different random theme so it never feels repetitive.
        let next = this.trackIndex;
        while (next === this.trackIndex && BGM_TRACKS.length > 1) {
          next = Math.floor(Math.random() * BGM_TRACKS.length);
        }
        this.trackIndex = next;
        this._restartTimer();
        return;
      }
    };

    this._tickRef = tick;
    this._restartTimer();
    tick();
  }

  _restartTimer() {
    if (this.bgmTimer) clearInterval(this.bgmTimer);
    const track = BGM_TRACKS[this.trackIndex];
    this.bgmTimer = setInterval(() => this._tickRef && this._tickRef(), track.tickMs);
  }

  stopBgm() {
    this.bgmRunning = false;
    if (this.bgmTimer) {
      clearInterval(this.bgmTimer);
      this.bgmTimer = null;
    }
  }

  playSfx(kind) {
    const s = AudioSettingsStore.load();
    if (!s.sfxEnabled) return;
    if (kind === 'click' && !s.uiClick) return;
    const ctx = this._ensureCtx();
    if (!ctx) return;

    switch (kind) {
      case 'click':
        this._playTone(660, 0.045, { type: 'square', gain: 0.12, slideTo: 880 });
        break;
      case 'draw':
        this._playTone(392, 0.07, { type: 'triangle', gain: 0.22, slideTo: 587 });
        this._playTone(659, 0.09, { type: 'square', gain: 0.14, delay: 0.05 });
        break;
      case 'place':
        this._playTone(261.63, 0.08, { type: 'triangle', gain: 0.28, slideTo: 196 });
        this._playTone(392.00, 0.09, { type: 'square', gain: 0.16, delay: 0.04 });
        this._playTone(523.25, 0.12, { type: 'square', gain: 0.16, delay: 0.09 });
        break;
      case 'magic':
        [523.25, 659.25, 783.99, 987.77, 1046.5].forEach((f, i) => {
          this._playTone(f, 0.11, { type: 'square', gain: 0.14, delay: i * 0.055 });
        });
        break;
      case 'neigh':
        this._playTone(440, 0.1, { type: 'sawtooth', gain: 0.22, slideTo: 311 });
        this._playTone(311, 0.18, { type: 'square', gain: 0.24, delay: 0.08, slideTo: 220 });
        break;
      case 'destroy':
        this._playNoise(0.22, { gain: 0.3 });
        this._playTone(220, 0.2, { type: 'sawtooth', gain: 0.2, slideTo: 75 });
        break;
      case 'steal':
        this._playTone(493.88, 0.08, { type: 'square', gain: 0.15 });
        this._playTone(659.25, 0.08, { type: 'square', gain: 0.15, delay: 0.06 });
        this._playTone(987.77, 0.14, { type: 'square', gain: 0.16, delay: 0.12 });
        break;
      case 'return':
        this._playTone(784, 0.08, { type: 'triangle', gain: 0.2, slideTo: 392 });
        this._playTone(392, 0.1, { type: 'triangle', gain: 0.18, delay: 0.06, slideTo: 262 });
        break;
      case 'activate':
        this._playTone(587.33, 0.07, { type: 'triangle', gain: 0.22 });
        this._playTone(783.99, 0.08, { type: 'square', gain: 0.14, delay: 0.05 });
        this._playTone(1046.5, 0.12, { type: 'square', gain: 0.16, delay: 0.1 });
        this._playTone(1318.5, 0.18, { type: 'triangle', gain: 0.2, delay: 0.16 });
        break;
      case 'turn':
        this._playTone(523.25, 0.09, { type: 'triangle', gain: 0.22 });
        this._playTone(659.25, 0.09, { type: 'square', gain: 0.15, delay: 0.07 });
        this._playTone(783.99, 0.11, { type: 'square', gain: 0.16, delay: 0.14 });
        this._playTone(1046.5, 0.22, { type: 'triangle', gain: 0.22, delay: 0.22 });
        break;
      case 'danger': {
        // Danger siren: rising + falling sweep over a low rumble, aimed-at-you alerts
        this._playTone(330, 0.26, { type: 'sawtooth', gain: 0.24, slideTo: 660 });
        this._playTone(660, 0.28, { type: 'sawtooth', gain: 0.22, delay: 0.26, slideTo: 300 });
        this._playTone(110, 0.6, { type: 'triangle', gain: 0.12 });
        break;
      }
      case 'start': {
        // Game-show kickoff: suspense riser + drum roll into a big fanfare punch (~1.2 s, syncs with READY→START!)
        this._playTone(146.83, 0.95, { type: 'triangle', gain: 0.16, slideTo: 440 });
        this._playNoise(0.7, { gain: 0.1, delay: 0.4 });
        [523.25, 659.25, 783.99].forEach((f, i) =>
          this._playTone(f, 0.09, { type: 'square', gain: 0.16, delay: 0.95 + i * 0.08 }));
        this._playTone(1046.5, 0.5, { type: 'square', gain: 0.24, delay: 1.2 });
        this._playTone(1318.5, 0.45, { type: 'triangle', gain: 0.18, delay: 1.2 });
        this._playNoise(0.3, { gain: 0.2, delay: 1.2 });
        break;
      }
      case 'win':
        [
          { f: 523.25, d: 0.12, t: 0 },
          { f: 659.25, d: 0.12, t: 0.12 },
          { f: 783.99, d: 0.12, t: 0.24 },
          { f: 1046.5, d: 0.38, t: 0.36 },
        ].forEach((n) => this._playTone(n.f, n.d, { type: 'square', gain: 0.2, delay: n.t }));
        break;
      default:
        break;
    }
  }
}

export const SoundEngine = new ChiptuneEngine();
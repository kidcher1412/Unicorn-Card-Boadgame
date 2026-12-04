// ─── 8-Bit Chiptune Web Audio Engine (Zero external assets) ───────────────────

export const DEFAULT_AUDIO_SETTINGS = {
  bgmEnabled: true,
  bgmVolume: 0.25,
  sfxEnabled: true,
  sfxVolume: 0.6,
  uiClick: true,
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

// Gentle whimsical 8-bit melody (frequencies in Hz, 0 = rest)
// 16-bar loop in C major / A minor pentatonic at ~112 BPM (eighth note ~ 268ms)
const BGM_MELODY = [
  523.25, 0, 659.25, 783.99, 659.25, 0, 587.33, 523.25,
  440.00, 0, 523.25, 659.25, 587.33, 0, 392.00, 0,
  523.25, 0, 659.25, 783.99, 880.00, 0, 783.99, 659.25,
  587.33, 659.25, 523.25, 0, 392.00, 0, 523.25, 0,
];

const BGM_BASS = [
  130.81, 196.00, 130.81, 196.00, 130.81, 196.00, 130.81, 196.00,
  110.00, 164.81, 110.00, 164.81, 196.00, 146.83, 196.00, 146.83,
  174.61, 220.00, 174.61, 220.00, 130.81, 196.00, 130.81, 196.00,
  196.00, 146.83, 130.81, 196.00, 130.81, 0, 130.81, 0,
];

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
  }

  _ensureCtx() {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      this.ctx = new AC();
      this.bgmFilter = this.ctx.createBiquadFilter();
      this.bgmFilter.type = 'lowpass';
      this.bgmFilter.frequency.value = 1800; // keep 8-bit BGM warm and gentle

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
    if (this.bgmRunning) return;
    const s = AudioSettingsStore.load();
    if (!s.bgmEnabled) return;
    const ctx = this._ensureCtx();
    if (!ctx) return;

    this.bgmRunning = true;
    const tickMs = 265;
    const tick = () => {
      if (!this.bgmRunning) return;
      const cur = AudioSettingsStore.load();
      if (!cur.bgmEnabled) {
        this.stopBgm();
        return;
      }
      const idx = this.step % BGM_MELODY.length;
      const mel = BGM_MELODY[idx];
      const bass = BGM_BASS[idx];
      if (mel) {
        this._playTone(mel, 0.19, { type: 'square', gain: 0.11, dest: 'bgm' });
      }
      if (bass) {
        this._playTone(bass, 0.22, { type: 'triangle', gain: 0.18, dest: 'bgm' });
      }
      this.step++;
    };
    tick();
    this.bgmTimer = setInterval(tick, tickMs);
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


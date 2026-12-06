import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { AudioSettingsStore, SoundEngine } from '../audio/SoundEngine';
import { MusicManager, useMusic } from '../audio/MusicManager';

export const DEFAULT_ANIM_SETTINGS = {
  master: true,
  cardMotion: true,
  cardPlayDraw: true,
  targetingArrow: true,
  screenShake: true,
  destroyShatter: true,
  particles: true,
  cardActivateSpotlight: true,
};

export const ANIM_OPTION_META = [
  {
    key: 'cardMotion',
    icon: '✨',
    label: 'Card Spring & 3D Flip (Motion)',
    desc: 'Smooth GPU spring physics when selecting, hovering, or revealing cards.',
  },
  {
    key: 'cardPlayDraw',
    icon: '🃏',
    label: 'Draw, Enter Stable & Return to Hand',
    desc: 'Cards fly from deck to hand, pop into stables, and shrink back when returned to hand.',
  },
  {
    key: 'targetingArrow',
    icon: '🏹',
    label: 'Curved Spell & Targeting Arrows (Anime.js)',
    desc: 'Glowing curved SVG arrows fly from caster to target and fade out on impact.',
  },
  {
    key: 'screenShake',
    icon: '💥',
    label: 'Impact Screen Shake (Anime.js)',
    desc: 'Subtle camera shake when spells hit, cards are destroyed, or Neighs clash.',
  },
  {
    key: 'destroyShatter',
    icon: '💔',
    label: 'Destroy & Sacrifice Tear/Shatter (Anime.js)',
    desc: 'Cards split in half and shatter into fragments when destroyed or sacrificed.',
  },
  {
    key: 'particles',
    icon: '🎆',
    label: 'Magic Sparks & Particles (tsParticles)',
    desc: 'Particle bursts for spells, Neighs, steals, sacrifices, and victory fireworks.',
  },
  {
    key: 'cardActivateSpotlight',
    icon: '🌟',
    label: 'Card Play Spotlight & Field Spin',
    desc: 'Display played cards with description on top of screen, and zoom + 360° glow spin when stable cards activate.',
  },
];

export const AnimSettingsStore = {
  KEY: 'uu_anim_settings',
  listeners: new Set(),
  load() {
    try {
      const raw = JSON.parse(localStorage.getItem(this.KEY) || '{}');
      return { ...DEFAULT_ANIM_SETTINGS, ...raw };
    } catch {
      return { ...DEFAULT_ANIM_SETTINGS };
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
    cur[key] = !!value;
    this.save(cur);
  },
  reset() {
    this.save({ ...DEFAULT_ANIM_SETTINGS });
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

export function useAnimSettings() {
  const [settings, setSettings] = useState(() => AnimSettingsStore.load());
  useEffect(() => {
    const sync = () => setSettings(AnimSettingsStore.load());
    return AnimSettingsStore.subscribe(sync);
  }, []);
  const toggle = (key) => AnimSettingsStore.set(key, !settings[key]);
  const reset = () => AnimSettingsStore.reset();
  return { settings, toggle, reset };
}

export function isAnimEnabled(settings, key) {
  if (!settings?.master) return false;
  return settings[key] !== false;
}

function ToggleSwitch({ checked, onChange, disabled }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={onChange}
      style={{
        width: 42,
        height: 24,
        borderRadius: 999,
        border: '1px solid rgba(255,255,255,0.18)',
        background: checked ? 'linear-gradient(135deg, #ff4fa3, #b44fff)' : 'rgba(255,255,255,0.1)',
        position: 'relative',
        cursor: disabled ? 'not-allowed' : 'pointer',
        opacity: disabled ? 0.45 : 1,
        transition: 'background 0.2s',
        flexShrink: 0,
        padding: 0,
      }}
    >
      <span
        style={{
          position: 'absolute',
          top: 2,
          left: checked ? 20 : 2,
          width: 18,
          height: 18,
          borderRadius: '50%',
          background: '#fff',
          boxShadow: '0 1px 4px rgba(0,0,0,0.4)',
          transition: 'left 0.18s cubic-bezier(0.34, 1.56, 0.64, 1)',
        }}
      />
    </button>
  );
}

function ThemeMusicPanel({ audio, setAudioVal }) {
  const music = useMusic();
  const [listOpen, setListOpen] = useState(false);
  const cur = music.current;
  const fmt = (s) => {
    if (!s || !isFinite(s)) return '0:00';
    const m = Math.floor(s / 60);
    const ss = Math.floor(s % 60).toString().padStart(2, '0');
    return `${m}:${ss}`;
  };
  if (!music.count) {
    return (
      <div style={{ fontSize: 11, color: 'var(--c-muted)', padding: '8px 12px' }}>
        No theme music found. Drop .mp3 files into <code>client/src/audio/musics</code>.
      </div>
    );
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {/* Now playing + transport */}
      <div style={{ padding: '10px 12px', borderRadius: 10, background: 'rgba(180,79,255,0.08)', border: '1px solid rgba(180,79,255,0.28)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <div style={{ fontSize: 22, flexShrink: 0 }}>{music.playing ? '🎶' : '🎵'}</div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontWeight: 800, fontSize: 12, color: '#fff', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {cur ? cur.title : '—'}
            </div>
            <div style={{ fontSize: 10, color: 'var(--c-muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {cur?.artist ? `${cur.artist} · ` : ''}Track {music.index + 1} / {music.count}
            </div>
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 8 }}>
          <button className="btn btn-secondary" style={{ padding: '4px 10px', fontSize: 13 }} title="Previous track"
            onClick={() => { MusicManager.unlock(); MusicManager.prev(); }}>⏮</button>
          <button className="btn btn-primary" style={{ padding: '4px 14px', fontSize: 13, minWidth: 64 }} title={music.playing ? 'Pause' : 'Play current track'}
            onClick={() => { MusicManager.unlock(); MusicManager.togglePlay(); }}>
            {music.playing ? '⏸ Pause' : '▶ Play'}
          </button>
          <button className="btn btn-secondary" style={{ padding: '4px 10px', fontSize: 13 }} title="Next track"
            onClick={() => { MusicManager.unlock(); MusicManager.next(); }}>⏭</button>
          <div style={{ flex: 1 }} />
          <button
            className="btn"
            style={{
              padding: '4px 10px', fontSize: 11,
              borderColor: music.random ? 'rgba(255,79,163,0.6)' : 'rgba(255,255,255,0.12)',
              color: music.random ? 'var(--c-yellow)' : 'var(--c-muted)',
              background: music.random ? 'rgba(255,79,163,0.12)' : 'transparent',
            }}
            title="Toggle random order"
            onClick={() => { MusicManager.unlock(); MusicManager.setRandom(!music.random); }}>
            🔀 Random {music.random ? 'ON' : 'OFF'}
          </button>
          <button
            className="btn"
            style={{
              padding: '4px 10px', fontSize: 11,
              borderColor: music.repeatOne ? 'rgba(255,224,102,0.6)' : 'rgba(255,255,255,0.12)',
              color: music.repeatOne ? 'var(--c-yellow)' : 'var(--c-muted)',
              background: music.repeatOne ? 'rgba(255,224,102,0.12)' : 'transparent',
            }}
            title="Repeat only the current track"
            onClick={() => { MusicManager.unlock(); MusicManager.setRepeatOne(!music.repeatOne); }}>
            🔂 Repeat {music.repeatOne ? 'ON' : 'OFF'}
          </button>
        </div>
      </div>

      {/* Playlist toggle */}
      <button className="btn btn-secondary" style={{ fontSize: 11, padding: '6px 12px', justifyContent: 'space-between' }}
        onClick={() => setListOpen((v) => !v)}>
        <span>📜 Playlist ({music.count} tracks)</span>
        <span>{listOpen ? '▲' : '▼'}</span>
      </button>
      {listOpen && (
        <div style={{ maxHeight: 240, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4, padding: 2 }}>
          {music.tracks.map((t, i) => {
            const active = i === music.index;
            return (
              <button
                key={t.id}
                onClick={() => { MusicManager.unlock(); MusicManager.playTrackById(t.id); }}
                style={{
                  display: 'flex', alignItems: 'center', gap: 8, textAlign: 'left',
                  padding: '7px 10px', borderRadius: 8, cursor: 'pointer',
                  background: active ? 'rgba(255,224,102,0.14)' : 'rgba(255,255,255,0.03)',
                  border: `1px solid ${active ? 'rgba(255,224,102,0.5)' : 'rgba(255,255,255,0.07)'}`,
                }}>
                <span style={{ fontSize: 12, width: 16, flexShrink: 0 }}>{active && music.playing ? '🔊' : active ? '🎵' : '•'}</span>
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span style={{ display: 'block', fontWeight: 700, fontSize: 11, color: active ? 'var(--c-yellow)' : 'var(--c-text)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {t.title}
                  </span>
                  {t.artist && <span style={{ display: 'block', fontSize: 9, color: 'var(--c-muted)' }}>{t.artist}</span>}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function AnimSettingsModal({ onClose, onTestBurst }) {
  const { settings, toggle, reset } = useAnimSettings();
  const [audio, setAudio] = useState(() => AudioSettingsStore.load());
  useEffect(() => AudioSettingsStore.subscribe(() => setAudio(AudioSettingsStore.load())), []);
  const setAudioVal = (key, val) => {
    AudioSettingsStore.set(key, val);
    SoundEngine.unlock();
    SoundEngine.syncVolumes();
  };

  return (
    <AnimatePresence>
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        onClick={onClose}
        style={{
          position: 'fixed',
          inset: 0,
          zIndex: 9990,
          background: 'rgba(8, 4, 18, 0.78)',
          backdropFilter: 'blur(6px)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 16,
        }}
      >
        <motion.div
          initial={{ scale: 0.9, opacity: 0, y: 16 }}
          animate={{ scale: 1, opacity: 1, y: 0 }}
          exit={{ scale: 0.92, opacity: 0, y: 12 }}
          transition={{ type: 'spring', stiffness: 360, damping: 28 }}
          onClick={(e) => e.stopPropagation()}
          className="panel"
          style={{
            width: '100%',
            maxWidth: 480,
            maxHeight: '88vh',
            overflowY: 'auto',
            padding: 20,
            border: '1px solid rgba(180,79,255,0.45)',
            boxShadow: '0 20px 60px rgba(0,0,0,0.65), 0 0 40px rgba(180,79,255,0.18)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
            <div>
              <div className="font-title" style={{ fontSize: 18, color: 'var(--c-purple)' }}>
                ✨ FX & 8-bit Sound Settings
              </div>
              <div style={{ fontSize: 11, color: 'var(--c-muted)', marginTop: 2 }}>
                Toggle animations (Motion, Anime.js, tsParticles) & 8-bit chiptune audio
              </div>
            </div>
            <button className="btn btn-secondary" style={{ padding: '5px 10px', fontSize: 12 }} onClick={onClose}>
              ✕
            </button>
          </div>

          {/* Master toggle */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              padding: '12px 14px',
              borderRadius: 12,
              background: settings.master ? 'rgba(180,79,255,0.14)' : 'rgba(255,255,255,0.04)',
              border: `1px solid ${settings.master ? 'rgba(255,79,163,0.45)' : 'rgba(255,255,255,0.1)'}`,
              marginBottom: 12,
            }}
          >
            <div>
              <div style={{ fontWeight: 800, fontSize: 13, color: '#fff' }}>🎬 Enable Game Animations</div>
              <div style={{ fontSize: 11, color: 'var(--c-muted)', marginTop: 2 }}>
                Master switch for all card, arrow, shake, shatter, and particle effects
              </div>
            </div>
            <ToggleSwitch checked={settings.master} onChange={() => toggle('master')} />
          </div>

          {/* Individual toggles */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {ANIM_OPTION_META.map((opt) => (
              <div
                key={opt.key}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                  padding: '10px 12px',
                  borderRadius: 10,
                  background: 'rgba(255,255,255,0.03)',
                  border: '1px solid rgba(255,255,255,0.07)',
                  opacity: settings.master ? 1 : 0.5,
                }}
              >
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 700, fontSize: 12, color: 'var(--c-text)' }}>
                    {opt.icon} {opt.label}
                  </div>
                  <div style={{ fontSize: 10, color: 'var(--c-muted)', marginTop: 2, lineHeight: 1.4 }}>
                    {opt.desc}
                  </div>
                </div>
                <ToggleSwitch
                  checked={!!settings[opt.key]}
                  disabled={!settings.master}
                  onChange={() => toggle(opt.key)}
                />
              </div>
            ))}
          </div>

          {/* 8-bit Audio & BGM Section */}
          <div style={{ marginTop: 16, paddingTop: 14, borderTop: '1px solid rgba(255,255,255,0.1)' }}>
            <div style={{ fontWeight: 800, fontSize: 13, color: 'var(--c-yellow)', marginBottom: 8 }}>
              🎵 8-Bit Music & Sound Effects
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '10px 12px', borderRadius: 10, background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.07)' }}>
                <div style={{ flex: 1 }}>
                  <div style={{ fontWeight: 700, fontSize: 12, color: 'var(--c-text)' }}>🎶 Theme Background Music</div>
                  <div style={{ fontSize: 10, color: 'var(--c-muted)', marginTop: 2 }}>Lo-fi / chiptune themes from the musics folder</div>
                </div>
                <ToggleSwitch checked={!!audio.bgmEnabled} onChange={() => setAudioVal('bgmEnabled', !audio.bgmEnabled)} />
              </div>

              {audio.bgmEnabled && (
                <>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '4px 12px' }}>
                    <span style={{ fontSize: 11, color: 'var(--c-muted)', minWidth: 85 }}>Music Volume</span>
                    <input type="range" min="0" max="1" step="0.05" value={audio.bgmVolume}
                      onChange={(e) => setAudioVal('bgmVolume', parseFloat(e.target.value))}
                      style={{ flex: 1, accentColor: '#ff4fa3' }} />
                    <span style={{ fontSize: 11, color: 'var(--c-text)', minWidth: 34, textAlign: 'right' }}>{Math.round(audio.bgmVolume * 100)}%</span>
                  </div>
                  <ThemeMusicPanel audio={audio} setAudioVal={setAudioVal} />
                </>
              )}

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '10px 12px', borderRadius: 10, background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.07)' }}>
                <div style={{ flex: 1 }}>
                  <div style={{ fontWeight: 700, fontSize: 12, color: 'var(--c-text)' }}>🔊 Game Sound Effects</div>
                  <div style={{ fontSize: 10, color: 'var(--c-muted)', marginTop: 2 }}>Draw, place card, spells, Neigh, destroy, win</div>
                </div>
                <ToggleSwitch checked={!!audio.sfxEnabled} onChange={() => setAudioVal('sfxEnabled', !audio.sfxEnabled)} />
              </div>

              {audio.sfxEnabled && (
                <>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '4px 12px' }}>
                    <span style={{ fontSize: 11, color: 'var(--c-muted)', minWidth: 85 }}>SFX Volume</span>
                    <input type="range" min="0" max="1" step="0.05" value={audio.sfxVolume}
                      onChange={(e) => setAudioVal('sfxVolume', parseFloat(e.target.value))}
                      style={{ flex: 1, accentColor: '#b44fff' }} />
                    <span style={{ fontSize: 11, color: 'var(--c-text)', minWidth: 34, textAlign: 'right' }}>{Math.round(audio.sfxVolume * 100)}%</span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '8px 12px', borderRadius: 10, background: 'rgba(255,255,255,0.02)', border: '1px solid rgba(255,255,255,0.06)' }}>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontWeight: 700, fontSize: 12, color: 'var(--c-text)' }}>🖱️ Button Click Blips</div>
                      <div style={{ fontSize: 10, color: 'var(--c-muted)', marginTop: 2 }}>Soft 8-bit blip on UI buttons & cards</div>
                    </div>
                    <ToggleSwitch checked={!!audio.uiClick} onChange={() => setAudioVal('uiClick', !audio.uiClick)} />
                  </div>
                </>
              )}
            </div>
          </div>

          {/* Footer actions */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 16 }}>
            <button className="btn btn-secondary" style={{ fontSize: 11, padding: '6px 12px' }} onClick={() => { reset(); AudioSettingsStore.reset(); SoundEngine.syncVolumes(); }}>
              ↺ Reset Defaults
            </button>
            <div style={{ display: 'flex', gap: 8 }}>
              {onTestBurst && (
                <button
                  className="btn btn-secondary"
                  style={{ fontSize: 11, padding: '6px 12px', borderColor: 'rgba(255,224,102,0.4)', color: 'var(--c-yellow)' }}
                  onClick={onTestBurst}
                >
                  🎆 Test Effects
                </button>
              )}
              <button className="btn btn-primary" style={{ fontSize: 12, padding: '6px 16px' }} onClick={onClose}>
                Done
              </button>
            </div>
          </div>
        </motion.div>
      </motion.div>
    </AnimatePresence>
  );
}


import React, { useEffect, useRef, useState, useCallback, useImperativeHandle, forwardRef } from 'react';
import { animate } from 'animejs';
import Particles, { ParticlesProvider } from '@tsparticles/react';
import { loadSlim } from '@tsparticles/slim';
import { isAnimEnabled } from './AnimSettings';

const isBrowserEnv =
  typeof window !== 'undefined' &&
  typeof navigator !== 'undefined' &&
  !/jsdom/i.test(navigator.userAgent || '');

const PARTICLE_PALETTES = {
  magic: ['#ffe066', '#b44fff', '#ff4fa3', '#ffffff'],
  destroy: ['#ff4d4f', '#ff9a3c', '#ffe066', '#ff2222'],
  sacrifice: ['#b44fff', '#ff4fa3', '#ff5555', '#d4b0ff'],
  neigh: ['#ff9a3c', '#ff4fa3', '#ffe066', '#ffffff'],
  steal: ['#4fffa0', '#4fb8ff', '#ff4fa3', '#ffe066'],
  victory: ['#ffe066', '#ff4fa3', '#4fffa0', '#4fb8ff', '#b44fff'],
};

export const ARROW_STYLES = {
  destroy:          { color: '#ff4d4f', label: '💥 DESTROY',   particle: 'destroy',   viTitle: 'Phá hủy (Destroy)',       viDesc: 'Bắn tới lá bài trên sân đối thủ, chớp đỏ cảnh báo ~0.5s rồi xé đôi đưa vào Discard Pile.' },
  sacrifice:        { color: '#b44fff', label: '🔥 SACRIFICE', particle: 'sacrifice', viTitle: 'Hiến tế (Sacrifice)',      viDesc: 'Tự hiến tế lá bài trên sân của mình (hào quang tím) để trả giá hoặc kích hoạt kỹ năng.' },
  remove_from_game: { color: '#ff2e93', label: '🚫 REMOVE',    particle: 'destroy',   viTitle: 'Loại khỏi trận (Remove)',  viDesc: 'Xóa vĩnh viễn lá bài khỏi ván đấu (Removed from game), không thể hồi sinh.' },
  steal:            { color: '#4fffa0', label: '🦄 STEAL',     particle: 'steal',     viTitle: 'Cướp bài (Steal)',        viDesc: 'Khóa mục tiêu bằng tia xanh ngọc rồi kéo lá bài bay sang chuồng của người cướp.' },
  return:           { color: '#4fb8ff', label: '↩️ RETURN',    particle: 'magic',     viTitle: 'Trả về tay (Return)',     viDesc: 'Đẩy lá bài trên sân bay ngược về lại trên tay chủ sở hữu.' },
  move:             { color: '#38bdf8', label: '🔀 MOVE',      particle: 'magic',     viTitle: 'Dịch chuyển (Move)',      viDesc: 'Chuyển lá Upgrade / Downgrade / Kỳ lân từ chuồng này sang chuồng khác.' },
  place_modifier:   { color: '#ff7a3c', label: '😈 DOWNGRADE', particle: 'destroy',   viTitle: 'Gắn bùa xấu (Downgrade)', viDesc: 'Thả lá bài bất lợi (Downgrade) sang chuồng đối thủ để kìm hãm.' },
  neigh:            { color: '#ff9a3c', label: '🙅 NEIGH!',    particle: 'neigh',     viTitle: 'Phản đòn (Neigh!)',       viDesc: 'Bắn tia cam từ người đánh Neigh / Super Neigh để chặn đứng lá bài đang thi triển.' },
  spell:            { color: '#ffe066', label: '✨ EFFECT',    particle: 'magic',     viTitle: 'Hiệu ứng phép (Effect)',  viDesc: 'Kỹ năng nhắm vào người chơi (ép bỏ bài, xem tay bài, tráo tay bài, mất lượt...).' },
  activate:         { color: '#ffe066', label: '✨ ACTIVATE',  particle: 'magic',     viTitle: 'Kích hoạt (Activate)',    viDesc: 'Lá bài trên sân phóng to & xoay 360° báo hiệu bắt đầu chuỗi hiệu ứng.' },
};

const BASE_PARTICLE_OPTIONS = {
  fullScreen: { enable: false },
  fpsLimit: 60,
  detectRetina: true,
  particles: {
    number: { value: 0 },
    shape: { type: ['circle', 'star'] },
    opacity: {
      value: { min: 0.2, max: 1 },
      animation: { enable: true, speed: 2.2, startValue: 'max', destroy: 'min' },
    },
    size: {
      value: { min: 2, max: 6 },
      animation: { enable: true, speed: 4, startValue: 'max', destroy: 'min' },
    },
    move: {
      enable: true,
      speed: { min: 4, max: 14 },
      direction: 'none',
      random: true,
      straight: false,
      outModes: { default: 'destroy' },
      gravity: { enable: true, acceleration: 6 },
      decay: 0.04,
    },
    life: {
      count: 1,
      duration: { value: { min: 0.45, max: 0.95 } },
    },
  },
};

function computeCurvePath(from, to) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dist = Math.hypot(dx, dy) || 1;
  const arc = Math.min(130, Math.max(45, dist * 0.28));
  const mx = (from.x + to.x) / 2;
  const my = (from.y + to.y) / 2;
  // Curve upward/sideways for a natural spell arc
  const nx = -dy / dist;
  const ny = dx / dist;
  const sign = ny <= 0 ? 1 : -1;
  const cx = mx + nx * arc * 0.45 * sign;
  const cy = my - Math.abs(arc * 0.75) + ny * arc * 0.2 * sign;
  return {
    d: `M ${from.x} ${from.y} Q ${cx} ${cy} ${to.x} ${to.y}`,
    cx,
    cy,
    angle: (Math.atan2(to.y - cy, to.x - cx) * 180) / Math.PI,
  };
}

function CardGhostFace({ card, artMap }) {
  const art = artMap?.[card?.name] || null;
  return (
    <div
      style={{
        width: '100%',
        height: '100%',
        borderRadius: 10,
        background: '#1e1035',
        border: '2px solid rgba(255,79,163,0.85)',
        boxShadow: '0 8px 24px rgba(0,0,0,0.55)',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 4,
        overflow: 'hidden',
        position: 'relative',
        color: '#fff',
      }}
    >
      {art && (
        <img
          src={art}
          alt={card?.name || ''}
          style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover' }}
        />
      )}
      {!art && <div style={{ fontSize: 22, position: 'relative', zIndex: 1 }}>{card?.emoji || '🦄'}</div>}
      <div
        style={{
          position: 'relative',
          zIndex: 1,
          fontSize: 8,
          fontWeight: 800,
          textAlign: 'center',
          background: art ? 'rgba(0,0,0,0.65)' : 'transparent',
          borderRadius: 4,
          padding: '1px 4px',
          marginTop: 2,
          maxWidth: '100%',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        }}
      >
        {card?.name || 'Card'}
      </div>
    </div>
  );
}

function SpellArrowItem({ item, onDone }) {
  const pathRef = useRef(null);
  const coreRef = useRef(null);
  const headRef = useRef(null);
  const wrapRef = useRef(null);
  const reticleRef = useRef(null);
  const originRef = useRef(null);
  const orbRef = useRef(null);
  const badgeRef = useRef(null);
  const drawMs = item.drawMs || 740;
  const holdMs = item.holdMs || 1520;

  useEffect(() => {
    const pathEl = pathRef.current;
    const coreEl = coreRef.current;
    const headEl = headRef.current;
    const wrapEl = wrapRef.current;
    const reticleEl = reticleRef.current;
    const originEl = originRef.current;
    const orbEl = orbRef.current;
    const badgeEl = badgeRef.current;
    if (!pathEl || !wrapEl) {
      onDone(item.id);
      return;
    }

    let len = 300;
    try {
      len = pathEl.getTotalLength() || 300;
    } catch {}
    pathEl.style.strokeDasharray = `${len}`;
    pathEl.style.strokeDashoffset = `${len}`;
    if (coreEl) {
      coreEl.style.strokeDasharray = `${len}`;
      coreEl.style.strokeDashoffset = `${len}`;
    }

    const a1 = animate(pathEl, {
      strokeDashoffset: [len, 0],
      duration: drawMs,
      ease: 'outCubic',
    });
    const aCore = coreEl
      ? animate(coreEl, {
          strokeDashoffset: [len, 0],
          duration: drawMs,
          ease: 'outCubic',
        })
      : null;

    const aOrigin = originEl
      ? animate(originEl, {
          r: [4, 18],
          opacity: [0.95, 0],
          duration: Math.min(520, drawMs),
          ease: 'outQuad',
        })
      : null;

    // Travelling energy comet along the bezier curve
    let rafId = null;
    const startTs = performance.now();
    const stepOrb = (now) => {
      const t = Math.min(1, (now - startTs) / drawMs);
      const eased = 1 - Math.pow(1 - t, 3);
      if (orbEl && typeof pathEl.getPointAtLength === 'function') {
        try {
          const pt = pathEl.getPointAtLength(eased * len);
          orbEl.setAttribute('cx', String(pt.x));
          orbEl.setAttribute('cy', String(pt.y));
          orbEl.setAttribute('opacity', t < 0.98 ? '1' : '0');
        } catch {}
      }
      if (t < 1) rafId = requestAnimationFrame(stepOrb);
    };
    if (orbEl && typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(stepOrb);
    }

    const a2 = headEl
      ? animate(headEl, {
          opacity: [0, 0.35, 1, 1],
          scale: [0.5, 1.32, 1.05],
          duration: drawMs,
          ease: 'outBack',
        })
      : null;

    const aBadge = badgeEl
      ? animate(badgeEl, {
          opacity: [0, 1],
          scale: [0.72, 1.06, 1],
          duration: 320,
          delay: Math.round(drawMs * 0.35),
          ease: 'outBack',
        })
      : null;

    let a3 = null;
    const reticleTimer = setTimeout(() => {
      if (reticleEl) {
        a3 = animate(reticleEl, {
          r: [8, 28, 20, 26],
          opacity: [0, 1, 0.45, 0.85, 0],
          duration: Math.max(550, holdMs - drawMs * 0.7),
          ease: 'outQuad',
        });
      }
    }, Math.round(drawMs * 0.78));

    const timer = setTimeout(() => {
      animate(wrapEl, {
        opacity: [1, 0],
        duration: 360,
        ease: 'inQuad',
        onComplete: () => onDone(item.id),
      });
    }, holdMs);

    return () => {
      clearTimeout(reticleTimer);
      clearTimeout(timer);
      if (rafId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
      try { a1?.pause(); aCore?.pause(); aOrigin?.pause(); a2?.pause(); aBadge?.pause(); a3?.pause(); } catch {}
    };
  }, [item.id, drawMs, holdMs, onDone]);

  const { d, angle } = computeCurvePath(item.from, item.to);
  const vw = typeof window !== 'undefined' ? window.innerWidth || 1000 : 1000;
  const labelW = item.label ? Math.max(62, item.label.length * 8.2 + 20) : 0;
  const labelX = Math.max(labelW / 2 + 10, Math.min(vw - labelW / 2 - 10, item.to.x));
  const labelY = Math.max(26, item.to.y - 28);

  return (
    <g ref={wrapRef}>
      <circle
        ref={originRef}
        cx={item.from.x}
        cy={item.from.y}
        r={6}
        fill="none"
        stroke={item.color}
        strokeWidth={2.5}
        opacity={0.8}
      />
      <path
        d={d}
        fill="none"
        stroke={item.color}
        strokeWidth={11}
        strokeLinecap="round"
        opacity={0.22}
      />
      <path
        ref={pathRef}
        d={d}
        fill="none"
        stroke={item.color}
        strokeWidth={4.2}
        strokeLinecap="round"
        style={{ filter: `drop-shadow(0 0 10px ${item.color})` }}
      />
      <path
        ref={coreRef}
        d={d}
        fill="none"
        stroke="#ffffff"
        strokeWidth={1.5}
        strokeLinecap="round"
        opacity={0.85}
      />
      <circle
        ref={orbRef}
        cx={item.from.x}
        cy={item.from.y}
        r={5.5}
        fill="#ffffff"
        stroke={item.color}
        strokeWidth={2.5}
        opacity={0}
        style={{ filter: `drop-shadow(0 0 10px ${item.color})` }}
      />
      <circle
        ref={reticleRef}
        cx={item.to.x}
        cy={item.to.y}
        r={10}
        fill="none"
        stroke={item.color}
        strokeWidth={3}
        opacity={0}
        style={{ filter: `drop-shadow(0 0 10px ${item.color})` }}
      />
      <g
        ref={headRef}
        transform={`translate(${item.to.x}, ${item.to.y}) rotate(${angle})`}
        style={{ transformOrigin: '0 0' }}
      >
        <polygon points="0,0 -18,-8 -13,0 -18,8" fill={item.color} style={{ filter: `drop-shadow(0 0 8px ${item.color})` }} />
      </g>
      {item.label && (
        <g ref={badgeRef} style={{ transformOrigin: `${labelX}px ${labelY - 4}px`, opacity: 0 }}>
          <rect
            x={labelX - labelW / 2}
            y={labelY - 15}
            width={labelW}
            height={22}
            rx={11}
            fill="rgba(16, 8, 32, 0.94)"
            stroke={item.color}
            strokeWidth={1.6}
            style={{ filter: `drop-shadow(0 4px 10px rgba(0,0,0,0.65))` }}
          />
          <text
            x={labelX}
            y={labelY}
            textAnchor="middle"
            fill="#fff"
            fontSize="11.5"
            fontWeight="800"
            style={{ textShadow: '0 1px 4px rgba(0,0,0,0.9)' }}
          >
            {item.label}
          </text>
        </g>
      )}
    </g>
  );
}

// Anchors can be whole zones (opponent stable panel etc.) — the tear must
// always read as ONE card: portrait 5:7, card-sized, centered on the anchor.
export function shatterBox(rect) {
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const w = Math.min(Math.max(rect.width, 56), 96);
  const h = Math.round(w * 1.4);
  return { left: cx - w / 2, top: cy - h / 2, width: w, height: h };
}

function ShatterItem({ item, artMap, onDone }) {
  const wholeRef = useRef(null);
  const leftRef = useRef(null);
  const rightRef = useRef(null);
  const flashRef = useRef(null);
  const blinkRef = useRef(null);

  const windupMs = item.windupMs ?? 480;

  useEffect(() => {
    const w = wholeRef.current;
    const l = leftRef.current;
    const r = rightRef.current;
    const f = flashRef.current;
    const b = blinkRef.current;
    if (!l || !r) {
      onDone(item.id);
      return;
    }

    // Phase 1: telegraph / wind-up — card pulses & emits light before shattering
    if (w) {
      animate(w, {
        scale: [1, 1.24, 1.06, 1.22, 1.05],
        duration: Math.max(160, windupMs - 20),
        ease: 'inOutQuad',
      });
    }
    if (f) {
      animate(f, {
        scale: [0.85, 1.28, 1.05, 1.38],
        opacity: [0.35, 0.95, 0.55, 1],
        duration: Math.max(160, windupMs - 20),
        ease: 'inOutQuad',
      });
    }
    // Red warning light flickers over the card while it "tears open"
    if (b) {
      animate(b, {
        opacity: [0.15, 0.95, 0.2, 1, 0.25, 0.95, 0.3],
        duration: Math.max(160, windupMs - 20),
        ease: 'linear',
      });
    }

    // Phase 2 (after windupMs): tear & shatter
    const shatterTimer = setTimeout(() => {
      if (w) w.style.opacity = '0';
      l.style.opacity = '1';
      r.style.opacity = '1';

      if (f) {
        animate(f, {
          scale: [1.1, 2.0],
          opacity: [1, 0],
          duration: 380,
          ease: 'outExpo',
        });
      }
      if (b) {
        animate(b, {
          opacity: [1, 0.2, 0.9, 0],
          duration: 460,
          ease: 'linear',
        });
      }

      animate(l, {
        translateX: [0, -34],
        translateY: [0, 56],
        rotate: [0, -24],
        opacity: [1, 0],
        duration: 620,
        ease: 'outCubic',
      });

      animate(r, {
        translateX: [0, 36],
        translateY: [0, 62],
        rotate: [0, 26],
        opacity: [1, 0],
        duration: 620,
        ease: 'outCubic',
        onComplete: () => onDone(item.id),
      });
    }, windupMs);

    return () => {
      clearTimeout(shatterTimer);
    };
  }, [item.id, windupMs, onDone]);

  const { rect, card, mode } = item;
  const glowColor = mode === 'sacrifice' ? '#b44fff' : mode === 'discard' ? '#ff9f43' : '#ff5555';
  const box = shatterBox(rect);

  return (
    <div
      data-shatter-card={mode}
      style={{
        position: 'fixed',
        left: box.left,
        top: box.top,
        width: box.width,
        height: box.height,
        pointerEvents: 'none',
        zIndex: 9992,
      }}
    >
      {/* Wind-up & impact glow ring */}
      <div
        ref={flashRef}
        style={{
          position: 'absolute',
          inset: -12,
          borderRadius: 16,
          border: `3px solid ${glowColor}`,
          background: `radial-gradient(circle, ${glowColor}55 0%, transparent 72%)`,
          boxShadow: `0 0 28px ${glowColor}, 0 0 48px ${glowColor}88`,
        }}
      />
      {/* Red warning flicker bleeding through the tear line */}
      <div
        ref={blinkRef}
        style={{
          position: 'absolute',
          inset: -8,
          borderRadius: 14,
          opacity: 0,
          background:
            'radial-gradient(ellipse 60% 45% at 50% 50%, rgba(255,45,45,0.9) 0%, rgba(255,45,45,0.35) 45%, transparent 75%)',
          boxShadow: '0 0 22px rgba(255,40,40,0.8), inset 0 0 18px rgba(255,60,60,0.6)',
        }}
      />
      {/* Intact card pulsing during 0.5s wind-up */}
      <div
        ref={wholeRef}
        style={{
          position: 'absolute',
          inset: 0,
          borderRadius: 10,
          boxShadow: `0 0 22px ${glowColor}`,
        }}
      >
        <CardGhostFace card={card} artMap={artMap} />
      </div>
      {/* Left torn half (hidden until 0.5s shatter) */}
      <div
        ref={leftRef}
        style={{
          position: 'absolute',
          inset: 0,
          opacity: 0,
          clipPath: 'polygon(0 0, 55% 0, 44% 34%, 57% 66%, 46% 100%, 0 100%)',
        }}
      >
        <CardGhostFace card={card} artMap={artMap} />
      </div>
      {/* Right torn half (hidden until 0.5s shatter) */}
      <div
        ref={rightRef}
        style={{
          position: 'absolute',
          inset: 0,
          opacity: 0,
          clipPath: 'polygon(55% 0, 100% 0, 100% 100%, 46% 100%, 57% 66%, 44% 34%)',
        }}
      >
        <CardGhostFace card={card} artMap={artMap} />
      </div>
    </div>
  );
}

function FlyCardItem({ item, artMap, onDone }) {
  const elRef = useRef(null);

  useEffect(() => {
    const el = elRef.current;
    if (!el) {
      onDone(item.id);
      return;
    }
    const dx = item.to.x - item.from.x;
    const dy = item.to.y - item.from.y;
    const dist = Math.hypot(dx, dy) || 1;
    const arcLift = Math.min(68, Math.max(22, dist * 0.16));
    const isReturn = item.kind === 'return';

    animate(el, {
      translateX: [0, dx * 0.5, dx],
      translateY: [0, dy * 0.5 - arcLift, dy],
      scale: isReturn ? [1, 0.92, 0.36] : [0.48, 1.08, 0.95],
      rotate: isReturn ? [0, -8, -14] : [-10, 3, 0],
      opacity: isReturn ? [1, 0.95, 0] : [0.25, 1, 1, 0],
      duration: isReturn ? 540 : 500,
      ease: 'outCubic',
      onComplete: () => onDone(item.id),
    });
  }, [item, onDone]);

  const glow = item.kind === 'enter' ? '#4fffa0' : item.kind === 'return' ? '#4fb8ff' : '#ffe066';

  return (
    <div
      ref={elRef}
      style={{
        position: 'fixed',
        left: item.from.x - 32,
        top: item.from.y - 45,
        width: 64,
        height: 90,
        borderRadius: 10,
        boxShadow: `0 8px 24px rgba(0,0,0,0.6), 0 0 18px ${glow}88`,
        pointerEvents: 'none',
        zIndex: 9990,
      }}
    >
      <CardGhostFace card={item.card} artMap={artMap} />
    </div>
  );
}

// A CARDS-PILE flight: one isometric stack (a "cube" seen from the side) instead of
// many individual cards, used when a pile asks the player to pick from it
// (discard / deck search). `back` flies it home and shrinks it away.
function PileFlightItem({ item, onDone }) {
  const elRef = useRef(null);

  useEffect(() => {
    const el = elRef.current;
    if (!el) {
      onDone(item.id);
      return;
    }
    const dx = item.to.x - item.from.x;
    const dy = item.to.y - item.from.y;
    animate(el, {
      translateX: [0, dx],
      translateY: [0, dy],
      scale: item.back ? [1, 0.3] : [0.5, 1.05, 0.96],
      rotate: item.back ? [0, -10] : [-6, 0],
      opacity: item.back ? [1, 0.85, 0] : [0.3, 1, 1],
      duration: item.back ? 520 : 460,
      ease: 'outCubic',
      onComplete: () => onDone(item.id),
    });
  }, [item, onDone]);

  const layers = item.back ? 5 : 4;
  return (
    <div
      ref={elRef}
      style={{
        position: 'fixed',
        left: item.from.x - 37,
        top: item.from.y - 50,
        width: 74,
        height: 100,
        pointerEvents: 'none',
        zIndex: 9991,
        filter: 'drop-shadow(0 6px 14px rgba(0,0,0,0.55))',
      }}
    >
      {Array.from({ length: layers }).map((_, i) => (
        <div key={i} style={{
          position: 'absolute', left: 0, top: 0, width: 62, height: 86,
          transform: `translate(${i * 2.6}px, ${-i * 3.2}px) skewY(-7deg)`,
          borderRadius: 8,
          background: i === layers - 1
            ? 'linear-gradient(150deg,#c9a1ff 0%,#8a5ce0 55%,#6d3fc4 100%)'
            : 'linear-gradient(160deg,#fdf9ff,#e9e2f5)',
          border: '1.5px solid rgba(40,16,70,0.5)',
          boxShadow: i === layers - 1 ? 'inset 0 0 10px rgba(255,255,255,0.45)' : 'none',
        }} />
      ))}
      {!!item.count && !item.back && (
        <div style={{
          position: 'absolute', right: -4, top: -10, minWidth: 22, padding: '1px 5px',
          borderRadius: 10, background: '#ff9a3c', color: '#2a1040', fontWeight: 800,
          fontSize: 11, textAlign: 'center', border: '1.5px solid #2a1040',
        }}>{item.count > 99 ? '99+' : item.count}</div>
      )}
    </div>
  );
}

const SPOTLIGHT_TYPE_COLOR = {
  baby_unicorn: '#ffffff',
  basic_unicorn: '#b0d4ff',
  magical_unicorn: '#e0b0ff',
  magic: '#ffe066',
  instant: '#ff9a3c',
  upgrade: '#4fffa0',
  downgrade: '#ff5555',
};

const SPOTLIGHT_TYPE_LABEL = {
  baby_unicorn: 'Baby Unicorn',
  basic_unicorn: 'Basic Unicorn',
  magical_unicorn: 'Magical Unicorn',
  magic: 'Magic',
  instant: 'Instant',
  upgrade: 'Upgrade',
  downgrade: 'Downgrade',
};

function SpotlightItem({ item, artMap, onDone }) {
  const wrapRef = useRef(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) {
      onDone(item.id);
      return;
    }

    const enterAnim = animate(el, {
      opacity: [0, 1],
      scale: [0.76, 1.03, 1],
      translateY: [22, 0],
      duration: 340,
      ease: 'outBack',
    });

    const holdTimer = setTimeout(() => {
      animate(el, {
        opacity: [1, 0],
        scale: [1, 1.05],
        translateY: [0, -14],
        duration: 380,
        ease: 'inQuad',
        onComplete: () => onDone(item.id),
      });
    }, 1350);

    return () => {
      clearTimeout(holdTimer);
      try { enterAnim?.pause(); } catch {}
    };
  }, [item.id, onDone]);

  const card = item.card || {};
  const art = artMap?.[card.name] || null;
  const clr = SPOTLIGHT_TYPE_COLOR[card.type] || '#e0b0ff';
  const typeLabel = SPOTLIGHT_TYPE_LABEL[card.type] || card.type || 'Card';

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'center',
        pointerEvents: 'none',
        zIndex: 9985,
        padding: 'min(12vh, 68px) 16px 16px',
      }}
    >
      <div
        ref={wrapRef}
        style={{
          opacity: 0,
          display: 'flex',
          alignItems: 'center',
          gap: 14,
          maxWidth: 'min(440px, 92vw)',
          background: 'rgba(18, 9, 36, 0.94)',
          border: `2px solid ${clr}`,
          borderRadius: 16,
          padding: '12px 16px',
          boxShadow: `0 18px 50px rgba(0,0,0,0.78), 0 0 36px ${clr}55`,
          backdropFilter: 'blur(8px)',
        }}
      >
        <div
          style={{
            width: 82,
            height: 114,
            flexShrink: 0,
            borderRadius: 10,
            background: '#1e1035',
            border: `2px solid ${clr}aa`,
            overflow: 'hidden',
            position: 'relative',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            boxShadow: `0 6px 20px ${clr}33`,
          }}
        >
          {art ? (
            <img src={art} alt={card.name || ''} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
          ) : (
            <div style={{ fontSize: 38 }}>{card.emoji || '🦄'}</div>
          )}
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          {item.playerName && (
            <div style={{ fontSize: 10, fontWeight: 800, color: '#ff4fa3', textTransform: 'uppercase', letterSpacing: 0.8, marginBottom: 3 }}>
              ✨ {item.playerName} activated
            </div>
          )}
          <div style={{ fontWeight: 900, fontSize: 15, color: '#fff', lineHeight: 1.25, marginBottom: 3 }}>
            {card.emoji} {card.name}
          </div>
          <div style={{ fontSize: 10, fontWeight: 700, color: clr, textTransform: 'uppercase', letterSpacing: 0.7, marginBottom: 6 }}>
            {typeLabel}
          </div>
          <div style={{ fontSize: 12, color: '#e6daf8', lineHeight: 1.45, maxHeight: 96, overflow: 'hidden' }}>
            {card.description || 'Card played.'}
          </div>
        </div>
      </div>
    </div>
  );
}

function FieldSpinItem({ item, artMap, onDone }) {
  const cardRef = useRef(null);
  const haloRef = useRef(null);
  const ringRef = useRef(null);
  const flashRef = useRef(null);
  const color = item.color || '#ffe066';
  const holdMs = item.holdMs || 740;

  useEffect(() => {
    const cardEl = cardRef.current;
    const haloEl = haloRef.current;
    const ringEl = ringRef.current;
    const flashEl = flashRef.current;
    if (!cardEl) {
      onDone(item.id);
      return;
    }

    const spinAnim = animate(cardEl, {
      scale: [1, 1.62, 1.38, 1.56, 1.44],
      rotate: [0, 360],
      opacity: [0.92, 1, 1],
      duration: 680,
      ease: 'outCubic',
    });

    const ringAnim = ringEl
      ? animate(ringEl, {
          scale: [0.95, 1.38, 1.06, 1.44, 1.15],
          opacity: [0.3, 1, 0.15, 1, 0.25, 1],
          duration: 680,
          ease: 'inOutQuad',
        })
      : null;

    const flashAnim = flashEl
      ? animate(flashEl, {
          opacity: [0, 0.88, 0.08, 0.8, 0.08, 0.65, 0],
          duration: 680,
          ease: 'linear',
        })
      : null;

    const haloAnim = haloEl
      ? animate(haloEl, {
          scale: [0.75, 2.35],
          opacity: [0.95, 0.45, 0.95, 0],
          duration: holdMs,
          ease: 'outQuad',
        })
      : null;

    const timer = setTimeout(() => {
      animate(cardEl, {
        scale: [1.44, 0.95],
        opacity: [1, 0],
        duration: 320,
        ease: 'inQuad',
        onComplete: () => onDone(item.id),
      });
      if (ringEl) {
        animate(ringEl, { opacity: [1, 0], duration: 240, ease: 'inQuad' });
      }
    }, holdMs);

    return () => {
      clearTimeout(timer);
      try { spinAnim?.pause(); haloAnim?.pause(); ringAnim?.pause(); flashAnim?.pause(); } catch {}
    };
  }, [item.id, holdMs, onDone]);

  const { rect, card, badge } = item;
  const w = Math.max(58, rect.width || 64);
  const h = Math.max(82, rect.height || 90);
  const left = rect.left + (rect.width - w) / 2;
  const top = rect.top + (rect.height - h) / 2;

  return (
    <div
      style={{
        position: 'fixed',
        left,
        top,
        width: w,
        height: h,
        pointerEvents: 'none',
        zIndex: 9996,
      }}
    >
      <div
        ref={haloRef}
        style={{
          position: 'absolute',
          inset: -12,
          borderRadius: '50%',
          background: `radial-gradient(circle, ${color}d9 0%, rgba(180,79,255,0.45) 52%, transparent 72%)`,
          boxShadow: `0 0 34px ${color}`,
        }}
      />
      <div
        ref={ringRef}
        style={{
          position: 'absolute',
          inset: -7,
          borderRadius: 14,
          border: `3px solid ${color}`,
          boxShadow: `0 0 22px ${color}, inset 0 0 14px ${color}88`,
        }}
      />
      <div
        ref={cardRef}
        style={{
          position: 'relative',
          width: '100%',
          height: '100%',
          borderRadius: 10,
          boxShadow: `0 0 28px ${color}, 0 0 54px ${color}aa`,
          overflow: 'hidden',
        }}
      >
        <CardGhostFace card={card} artMap={artMap} />
        <div
          ref={flashRef}
          style={{
            position: 'absolute',
            inset: 0,
            opacity: 0,
            background: `radial-gradient(circle, #ffffff 10%, ${color}cc 70%, transparent 100%)`,
            mixBlendMode: 'screen',
          }}
        />
      </div>
      {badge && (
        <div
          style={{
            position: 'absolute',
            left: '50%',
            top: -26,
            transform: 'translateX(-50%)',
            background: 'rgba(16, 8, 32, 0.94)',
            border: `1.5px solid ${color}`,
            color: '#fff',
            fontSize: 10,
            fontWeight: 900,
            padding: '2px 8px',
            borderRadius: 999,
            whiteSpace: 'nowrap',
            boxShadow: `0 4px 14px ${color}66`,
          }}
        >
          {badge}
        </div>
      )}
    </div>
  );
}

function TurnBannerItem({ item, onDone }) {
  const wrapRef = useRef(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) {
      onDone(item.id);
      return;
    }

    const enterAnim = animate(el, {
      opacity: [0, 1],
      scale: [0.82, 1.05, 1],
      translateY: [-18, 0],
      duration: 280,
      ease: 'outBack',
    });

    const holdTimer = setTimeout(() => {
      animate(el, {
        opacity: [1, 0],
        scale: [1, 0.96],
        translateY: [0, -12],
        duration: 340,
        ease: 'inQuad',
        onComplete: () => onDone(item.id),
      });
    }, 1050);

    return () => {
      clearTimeout(holdTimer);
      try { enterAnim?.pause(); } catch {}
    };
  }, [item.id, onDone]);

  const accent = item.isMyTurn ? '#4fffa0' : '#ffe066';

  return (
    <div
      style={{
        position: 'fixed',
        top: '14%',
        left: 0,
        right: 0,
        display: 'flex',
        justifyContent: 'center',
        pointerEvents: 'none',
        zIndex: 9997,
        padding: '0 16px',
      }}
    >
      <div
        ref={wrapRef}
        style={{
          opacity: 0,
          padding: '10px 24px',
          borderRadius: 999,
          background: 'rgba(18, 9, 36, 0.94)',
          border: `2px solid ${accent}`,
          boxShadow: `0 12px 36px rgba(0,0,0,0.72), 0 0 28px ${accent}55`,
          backdropFilter: 'blur(6px)',
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          color: '#fff',
          fontWeight: 900,
          fontSize: 16,
          letterSpacing: 0.4,
        }}
      >
        <span style={{ fontSize: 20 }}>{item.isMyTurn ? '👑' : '▶'}</span>
        <span style={{ color: accent }}>
          {item.isMyTurn ? 'Your Turn!' : `${item.playerName}'s Turn`}
        </span>
      </div>
    </div>
  );
}

export const AnimationOverlay = forwardRef(function AnimationOverlay(
  { settings, boardRef, artMap, liveTargetArrow },
  ref
) {
  const particleContainerRef = useRef(null);
  const [arrows, setArrows] = useState([]);
  const [shatters, setShatters] = useState([]);
  const [flights, setFlights] = useState([]);
  const [piles, setPiles] = useState([]);
  const [spotlights, setSpotlights] = useState([]);
  const [fieldSpins, setFieldSpins] = useState([]);
  const [turnBanners, setTurnBanners] = useState([]);
  const idSeq = useRef(1);

  const removeArrow = useCallback((id) => {
    setArrows((prev) => prev.filter((x) => x.id !== id));
  }, []);
  const removeShatter = useCallback((id) => {
    setShatters((prev) => prev.filter((x) => x.id !== id));
  }, []);
  const removeFlight = useCallback((id) => {
    setFlights((prev) => prev.filter((x) => x.id !== id));
  }, []);
  const removePile = useCallback((id) => {
    setPiles((prev) => prev.filter((x) => x.id !== id));
  }, []);
  const removeSpotlight = useCallback((id) => {
    setSpotlights((prev) => prev.filter((x) => x.id !== id));
  }, []);
  const removeFieldSpin = useCallback((id) => {
    setFieldSpins((prev) => prev.filter((x) => x.id !== id));
  }, []);
  const removeTurnBanner = useCallback((id) => {
    setTurnBanners((prev) => prev.filter((x) => x.id !== id));
  }, []);

  const burstParticles = useCallback(
    (x, y, theme = 'magic', count = 22) => {
      if (!isBrowserEnv || !isAnimEnabled(settings, 'particles')) return;
      const container = particleContainerRef.current;
      if (!container?.particles) return;
      const colors = PARTICLE_PALETTES[theme] || PARTICLE_PALETTES.magic;
      try {
        for (let i = 0; i < count; i++) {
          const color = colors[i % colors.length];
          container.particles.addParticle(
            { x, y },
            {
              color: { value: color },
              size: { value: { min: 2.5, max: 6.5 } },
              move: {
                speed: { min: 4, max: 15 },
                direction: 'none',
                random: true,
              },
            }
          );
        }
      } catch {}
    },
    [settings]
  );

  const triggerShake = useCallback(
    (intensity = 1) => {
      if (!isBrowserEnv || !isAnimEnabled(settings, 'screenShake')) return;
      const el = boardRef?.current;
      if (!el) return;
      const amp = Math.min(14, Math.max(4, 6 * intensity));
      try {
        animate(el, {
          translateX: [0, -amp, amp, -amp * 0.65, amp * 0.65, -amp * 0.3, 0],
          translateY: [0, amp * 0.45, -amp * 0.45, amp * 0.25, -amp * 0.2, 0],
          rotate: [0, -0.5 * intensity, 0.5 * intensity, -0.25 * intensity, 0],
          duration: 360,
          ease: 'outQuad',
        });
      } catch {}
    },
    [settings, boardRef]
  );

  const launchArrow = useCallback(
    (from, to, color = '#ffe066', label = '', opts = {}) => {
      if (!isBrowserEnv || !isAnimEnabled(settings, 'targetingArrow')) return;
      if (!from || !to) return;
      const id = idSeq.current++;
      setArrows((prev) => [...prev.slice(-8), { id, from, to, color, label, ...opts }]);
    },
    [settings]
  );

  const launchShatter = useCallback(
    (rect, card, mode = 'destroy', opts = {}) => {
      if (!isBrowserEnv || !isAnimEnabled(settings, 'destroyShatter')) return false;
      if (!rect) return false;
      const windupMs = opts.windupMs ?? 480;
      const id = idSeq.current++;
      setShatters((prev) => [...prev.slice(-8), { id, rect, card, mode, windupMs }]);
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      setTimeout(() => {
        burstParticles(cx, cy, mode === 'sacrifice' ? 'sacrifice' : mode === 'discard' ? 'magic' : 'destroy', mode === 'discard' ? 18 : 26);
      }, windupMs);
      return true;
    },
    [settings, burstParticles]
  );

  const launchFlight = useCallback(
    (from, to, card, kind = 'draw') => {
      if (!isBrowserEnv || !isAnimEnabled(settings, 'cardPlayDraw')) return;
      if (!from || !to) return;
      const id = idSeq.current++;
      setFlights((prev) => [...prev.slice(-10), { id, from, to, card, kind }]);
    },
    [settings]
  );

  // One stack flies instead of N loose cards (pile-pick prompts).
  const launchPile = useCallback(
    (from, to, opts = {}) => {
      if (!isBrowserEnv || !isAnimEnabled(settings, 'cardPlayDraw')) return;
      if (!from || !to) return;
      const id = idSeq.current++;
      setPiles((prev) => [...prev.slice(-4), { id, from, to, count: opts.count, back: !!opts.back }]);
    },
    [settings]
  );

  const launchCardSpotlight = useCallback(
    (card, playerName = '') => {
      if (!isBrowserEnv || !isAnimEnabled(settings, 'cardActivateSpotlight')) return;
      if (!card) return;
      const id = idSeq.current++;
      setSpotlights((prev) => [...prev.slice(-2), { id, card, playerName }]);
    },
    [settings]
  );

  const launchFieldSpin = useCallback(
    (rect, card, opts = {}) => {
      if (!isBrowserEnv || !isAnimEnabled(settings, 'cardActivateSpotlight')) return;
      if (!card) return;
      const fallbackRect =
        rect ||
        (typeof window !== 'undefined'
          ? {
              left: window.innerWidth / 2 - 32,
              top: window.innerHeight / 2 - 45,
              width: 64,
              height: 90,
            }
          : null);
      if (!fallbackRect) return;
      const id = idSeq.current++;
      const color = opts.color || '#ffe066';
      setFieldSpins((prev) => [...prev.slice(-4), { id, rect: fallbackRect, card, color, badge: opts.badge || '', holdMs: opts.holdMs || 740 }]);
      const cx = fallbackRect.left + (fallbackRect.width || 64) / 2;
      const cy = fallbackRect.top + (fallbackRect.height || 90) / 2;
      burstParticles(cx, cy, opts.particleTheme || 'magic', 22);
    },
    [settings, burstParticles]
  );

  const launchTurnBanner = useCallback(
    (playerName, isMyTurn = false) => {
      if (!isBrowserEnv || !isAnimEnabled(settings, 'cardActivateSpotlight')) return;
      const id = idSeq.current++;
      setTurnBanners((prev) => [...prev.slice(-1), { id, playerName, isMyTurn }]);
    },
    [settings]
  );

  useImperativeHandle(
    ref,
    () => ({
      burstParticles,
      triggerShake,
      launchArrow,
      launchShatter,
      launchFlight,
      launchPile,
      launchCardSpotlight,
      launchFieldSpin,
      launchTurnBanner,
    }),
    [burstParticles, triggerShake, launchArrow, launchShatter, launchFlight, launchPile, launchCardSpotlight, launchFieldSpin, launchTurnBanner]
  );

  const initParticles = useCallback(async (engine) => {
    await loadSlim(engine);
  }, []);

  const particlesLoaded = useCallback(async (container) => {
    particleContainerRef.current = container;
  }, []);

  if (!isBrowserEnv) return null;

  const liveCurve =
    liveTargetArrow && isAnimEnabled(settings, 'targetingArrow')
      ? computeCurvePath(liveTargetArrow.from, liveTargetArrow.to)
      : null;

  return (
    <div
      aria-hidden="true"
      style={{
        position: 'fixed',
        inset: 0,
        pointerEvents: 'none',
        zIndex: 9980,
        overflow: 'hidden',
      }}
    >
      {/* tsParticles canvas */}
      {isAnimEnabled(settings, 'particles') && (
        <ParticlesProvider init={initParticles}>
          <Particles
            id="uu-tsparticles-overlay"
            options={BASE_PARTICLE_OPTIONS}
            particlesLoaded={particlesLoaded}
            style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}
          />
        </ParticlesProvider>
      )}

      {/* SVG layer for live targeting arrow + animated spell arrows */}
      <svg
        width="100%"
        height="100%"
        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none', zIndex: 9994 }}
      >
        {liveCurve && (
          <g>
            <path
              d={liveCurve.d}
              fill="none"
              stroke={liveTargetArrow.color || '#4fffa0'}
              strokeWidth={3}
              strokeDasharray="8 6"
              strokeLinecap="round"
              style={{ filter: `drop-shadow(0 0 6px ${liveTargetArrow.color || '#4fffa0'})` }}
            />
            <g transform={`translate(${liveTargetArrow.to.x}, ${liveTargetArrow.to.y}) rotate(${liveCurve.angle})`}>
              <polygon points="0,0 -14,-6 -10,0 -14,6" fill={liveTargetArrow.color || '#4fffa0'} />
            </g>
          </g>
        )}

        {arrows.map((item) => (
          <SpellArrowItem key={item.id} item={item} onDone={removeArrow} />
        ))}
      </svg>

      {/* Torn-in-half / shatter cards */}
      {shatters.map((item) => (
        <ShatterItem key={item.id} item={item} artMap={artMap} onDone={removeShatter} />
      ))}

      {/* Flying draw / return-to-hand cards */}
      {flights.map((item) => (
        <FlyCardItem key={item.id} item={item} artMap={artMap} onDone={removeFlight} />
      ))}

      {/* One pile-stack flies to the pick prompt and back */}
      {piles.map((item) => (
        <PileFlightItem key={item.id} item={item} onDone={removePile} />
      ))}

      {/* Field / stable card activation spin + glow */}
      {fieldSpins.map((item) => (
        <FieldSpinItem key={item.id} item={item} artMap={artMap} onDone={removeFieldSpin} />
      ))}

      {/* Played card spotlight (card + description on top of UI) */}
      {spotlights.map((item) => (
        <SpotlightItem key={item.id} item={item} artMap={artMap} onDone={removeSpotlight} />
      ))}

      {/* Turn notification banner */}
      {turnBanners.map((item) => (
        <TurnBannerItem key={item.id} item={item} onDone={removeTurnBanner} />
      ))}
    </div>
  );
});


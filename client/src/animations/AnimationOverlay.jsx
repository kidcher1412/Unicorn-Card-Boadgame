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
  destroy: ['#ff5555', '#ff9a3c', '#ffe066', '#ff2222'],
  sacrifice: ['#b44fff', '#ff4fa3', '#ff5555', '#d4b0ff'],
  neigh: ['#ff9a3c', '#ff4fa3', '#ffe066', '#ffffff'],
  steal: ['#4fffa0', '#4fb8ff', '#ff4fa3', '#ffe066'],
  victory: ['#ffe066', '#ff4fa3', '#4fffa0', '#4fb8ff', '#b44fff'],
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
  const headRef = useRef(null);
  const wrapRef = useRef(null);

  useEffect(() => {
    const pathEl = pathRef.current;
    const headEl = headRef.current;
    const wrapEl = wrapRef.current;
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

    const a1 = animate(pathEl, {
      strokeDashoffset: [len, 0],
      duration: 360,
      ease: 'outCubic',
    });

    const a2 = headEl
      ? animate(headEl, {
          opacity: [0, 1, 1],
          scale: [0.6, 1.25, 1],
          duration: 360,
          ease: 'outBack',
        })
      : null;

    const timer = setTimeout(() => {
      animate(wrapEl, {
        opacity: [1, 0],
        duration: 320,
        ease: 'inQuad',
        onComplete: () => onDone(item.id),
      });
    }, 390);

    return () => {
      clearTimeout(timer);
      try { a1?.pause(); a2?.pause(); } catch {}
    };
  }, [item.id, onDone]);

  const { d, angle } = computeCurvePath(item.from, item.to);

  return (
    <g ref={wrapRef}>
      <path
        d={d}
        fill="none"
        stroke={item.color}
        strokeWidth={8}
        strokeLinecap="round"
        opacity={0.22}
      />
      <path
        ref={pathRef}
        d={d}
        fill="none"
        stroke={item.color}
        strokeWidth={3.5}
        strokeLinecap="round"
        style={{ filter: `drop-shadow(0 0 8px ${item.color})` }}
      />
      <g
        ref={headRef}
        transform={`translate(${item.to.x}, ${item.to.y}) rotate(${angle})`}
        style={{ transformOrigin: '0 0' }}
      >
        <polygon points="0,0 -16,-7 -12,0 -16,7" fill={item.color} />
      </g>
      {item.label && (
        <text
          x={item.to.x}
          y={item.to.y - 18}
          textAnchor="middle"
          fill="#fff"
          fontSize="13"
          fontWeight="800"
          style={{ textShadow: '0 2px 8px rgba(0,0,0,0.9)' }}
        >
          {item.label}
        </text>
      )}
    </g>
  );
}

function ShatterItem({ item, artMap, onDone }) {
  const leftRef = useRef(null);
  const rightRef = useRef(null);
  const flashRef = useRef(null);

  useEffect(() => {
    const l = leftRef.current;
    const r = rightRef.current;
    const f = flashRef.current;
    if (!l || !r) {
      onDone(item.id);
      return;
    }

    if (f) {
      animate(f, {
        scale: [0.4, 1.7],
        opacity: [0.95, 0],
        duration: 420,
        ease: 'outExpo',
      });
    }

    animate(l, {
      translateX: [0, -34],
      translateY: [0, 56],
      rotate: [0, -24],
      opacity: [1, 0],
      duration: 650,
      ease: 'outCubic',
    });

    animate(r, {
      translateX: [0, 36],
      translateY: [0, 62],
      rotate: [0, 26],
      opacity: [1, 0],
      duration: 650,
      ease: 'outCubic',
      onComplete: () => onDone(item.id),
    });
  }, [item.id, onDone]);

  const { rect, card, mode } = item;
  const glowColor = mode === 'sacrifice' ? '#b44fff' : '#ff5555';

  return (
    <div
      style={{
        position: 'fixed',
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
        pointerEvents: 'none',
        zIndex: 9950,
      }}
    >
      {/* Impact flash ring */}
      <div
        ref={flashRef}
        style={{
          position: 'absolute',
          inset: -10,
          borderRadius: 14,
          border: `3px solid ${glowColor}`,
          boxShadow: `0 0 24px ${glowColor}`,
        }}
      />
      {/* Left torn half */}
      <div
        ref={leftRef}
        style={{
          position: 'absolute',
          inset: 0,
          clipPath: 'polygon(0 0, 55% 0, 44% 34%, 57% 66%, 46% 100%, 0 100%)',
        }}
      >
        <CardGhostFace card={card} artMap={artMap} />
      </div>
      {/* Right torn half */}
      <div
        ref={rightRef}
        style={{
          position: 'absolute',
          inset: 0,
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
    const isReturn = item.kind === 'return';

    animate(el, {
      translateX: [0, dx],
      translateY: [0, dy],
      scale: isReturn ? [1, 0.32] : [0.45, 1.04, 0.92],
      rotate: isReturn ? [0, -14] : [-8, 0],
      opacity: isReturn ? [1, 0.9, 0] : [0.2, 1, 0],
      duration: isReturn ? 480 : 420,
      ease: 'outCubic',
      onComplete: () => onDone(item.id),
    });
  }, [item, onDone]);

  return (
    <div
      ref={elRef}
      style={{
        position: 'fixed',
        left: item.from.x - 32,
        top: item.from.y - 45,
        width: 64,
        height: 90,
        pointerEvents: 'none',
        zIndex: 9940,
      }}
    >
      <CardGhostFace card={item.card} artMap={artMap} />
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
    (from, to, color = '#ffe066', label = '') => {
      if (!isBrowserEnv || !isAnimEnabled(settings, 'targetingArrow')) return;
      if (!from || !to) return;
      const id = idSeq.current++;
      setArrows((prev) => [...prev.slice(-8), { id, from, to, color, label }]);
    },
    [settings]
  );

  const launchShatter = useCallback(
    (rect, card, mode = 'destroy') => {
      if (!isBrowserEnv || !isAnimEnabled(settings, 'destroyShatter')) return;
      if (!rect) return;
      const id = idSeq.current++;
      setShatters((prev) => [...prev.slice(-8), { id, rect, card, mode }]);
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      burstParticles(cx, cy, mode === 'sacrifice' ? 'sacrifice' : 'destroy', 26);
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

  useImperativeHandle(
    ref,
    () => ({
      burstParticles,
      triggerShake,
      launchArrow,
      launchShatter,
      launchFlight,
    }),
    [burstParticles, triggerShake, launchArrow, launchShatter, launchFlight]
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
        zIndex: 9900,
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
        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}
      >
        {liveCurve && (
          <g>
            <path
              d={liveCurve.d}
              fill="none"
              stroke={liveTargetArrow.color || '#ff4fa3'}
              strokeWidth={3}
              strokeDasharray="8 6"
              strokeLinecap="round"
              style={{ filter: `drop-shadow(0 0 6px ${liveTargetArrow.color || '#ff4fa3'})` }}
            />
            <g transform={`translate(${liveTargetArrow.to.x}, ${liveTargetArrow.to.y}) rotate(${liveCurve.angle})`}>
              <polygon points="0,0 -14,-6 -10,0 -14,6" fill={liveTargetArrow.color || '#ff4fa3'} />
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
    </div>
  );
});


import type { DesktopWindowState } from './desktop-bridge';
import { useLayoutEffect, useRef } from 'react';
import { createPaMotion, paBackingSize, paStates } from '../../shared/pa-motion.mjs';

export type PaVisualState = (typeof paStates)[number];
type Props = {
  state: PaVisualState;
  activity?: number;
  foreground: boolean;
  quality?: 'auto' | 'low' | 'static';
};

// Precomputed elliptical star-lattice coordinates (64 desktop / 28 mobile / 12 low)
function buildLattice(cols: number, rows: number, limit: number) {
  const pts: Array<{ nx: number; ny: number; dist: number; bucket: number }> = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const nx = cols === 1 ? 0 : (c / (cols - 1)) * 2 - 1;
      const ny = rows === 1 ? 0 : (r / (rows - 1)) * 2 - 1;
      const dist = Math.hypot(nx, ny);
      if (dist <= 1.04) pts.push({ nx, ny, dist, bucket: (r + c) % 3 });
    }
  }
  pts.sort((a, b) => a.dist - b.dist);
  return pts.slice(0, limit);
}

const LATTICE_BY_TIER = {
  desktop: buildLattice(9, 9, 64),
  mobile: buildLattice(7, 5, 28),
  low: buildLattice(4, 3, 12),
} as const;

export default function PaParticles({
  state,
  activity = 0.6,
  foreground,
  quality = 'auto',
}: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const props = useRef({ state, activity, foreground, quality });
  const syncProps = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    props.current = { state, activity, foreground, quality };
    syncProps.current();
  }, [state, activity, foreground, quality]);

  useLayoutEffect(() => {
    const el = canvas.current!;
    const field = el.parentElement!;
    const ctx = el.getContext('2d', { alpha: true });
    if (!ctx) return;
    const reduce = matchMedia('(prefers-reduced-motion: reduce)');
    const compact = matchMedia('(max-width: 768px), (pointer: coarse)');
    const colors = ['#7398ff', '#b38afc', '#40c8dc'];
    let onscreen = false;
    let shown = true;
    let nativeVisible = true;
    let windowRevision = -1;
    let painted = false;
    let width = 0;
    let height = 0;
    let backingTier: string | undefined;
    let backingDpr = 0;
    el.style.visibility = 'hidden';

    const motion = createPaMotion({
      request: (callback: FrameRequestCallback) => requestAnimationFrame(callback),
      cancel: (id: number) => cancelAnimationFrame(id),
      now: () => performance.now(),
      setActive: () => {
        // Reveal on the first actual paint so a resumed field cannot flash old pixels.
        painted = false;
        el.style.visibility = 'hidden';
      },
      draw: (
        mode: PaVisualState,
        elapsed: number,
        count: number,
        tier: 'desktop' | 'mobile' | 'low',
      ) => {
        if (backingTier !== tier || backingDpr !== devicePixelRatio) {
          const size = paBackingSize(width, height, devicePixelRatio, tier);
          if (el.width !== size.width) el.width = size.width;
          if (el.height !== size.height) el.height = size.height;
          backingTier = tier;
          backingDpr = devicePixelRatio;
        }
        const t = elapsed / 1000;
        const cx = el.width / 2;
        const cy = el.height / 2;
        const span = Math.min(el.width, el.height) * 0.43;
        const baseDot = Math.max(1.2, span / 26);
        const pts = LATTICE_BY_TIER[tier];
        const limit = Math.min(count, pts.length);
        const intensity = Math.max(0, Math.min(1, props.current.activity));

        ctx.clearRect(0, 0, el.width, el.height);

        // Exactly 3 batched fill() calls per frame (preserves profiler & GPU batching contract)
        for (let bucket = 0; bucket < 3; bucket++) {
          ctx.beginPath();
          ctx.fillStyle = colors[bucket];
          ctx.globalAlpha =
            mode === 'proactive'
              ? Math.max(0.24, 0.94 - t * 1.15)
              : mode === 'thinking'
                ? 0.86
                : 0.78;
          for (let i = 0; i < limit; i++) {
            const pt = pts[i];
            if (pt.bucket !== bucket) continue;
            let scale = 1;
            let dot = baseDot * (1.12 - pt.dist * 0.38);

            if (mode === 'listening') {
              const pulse = 0.5 + 0.5 * Math.sin(t * 5.2);
              const ring = Math.exp(-Math.pow((pt.dist - 0.52) / 0.25, 2));
              scale = 0.88 - 0.05 * pulse;
              dot *= 0.85 + ring * 0.65;
            } else if (mode === 'thinking') {
              const breath = 0.5 + 0.5 * Math.sin(t * 4.2 - pt.dist * 1.6);
              const core = Math.exp(-Math.pow(pt.dist / 0.5, 2));
              scale = 0.76 - 0.07 * breath;
              dot *= 0.75 + core * 0.9;
            } else if (mode === 'speaking') {
              const phase = (t * 1.1) % 1;
              const w1 = Math.exp(-Math.pow((pt.dist - phase) / 0.2, 2));
              const w2 = Math.exp(-Math.pow((pt.dist - ((phase + 0.5) % 1)) / 0.2, 2));
              const wave = Math.max(w1, w2);
              scale = 1 + wave * 0.08 * intensity;
              dot *= 0.82 + wave * 0.72;
            } else if (mode === 'proactive') {
              const p = Math.min(t / 0.55, 1);
              const band = Math.exp(-Math.pow((pt.dist - p * 1.12) / 0.22, 2));
              scale = 1 + band * 0.06;
              dot *= 0.82 + band * 0.95;
            }

            const x = cx + pt.nx * span * scale;
            const y = cy + pt.ny * span * scale * 0.94;
            ctx.moveTo(x + dot, y);
            ctx.arc(x, y, dot, 0, Math.PI * 2);
          }
          ctx.fill();
        }
        if (!painted) {
          el.style.visibility = 'visible';
          painted = true;
        }
      },
    });
    const sync = () => {
      const { state, foreground, quality } = props.current;
      const tier = quality === 'low' ? 'low' : compact.matches ? 'mobile' : 'desktop';
      if (
        width &&
        height &&
        shown &&
        nativeVisible &&
        !document.hidden &&
        onscreen &&
        foreground &&
        !reduce.matches &&
        quality !== 'static' &&
        document.documentElement.dataset.motion !== 'reduced'
      ) {
        motion.update(state, true, tier);
      } else {
        motion.update(state, false, tier);
      }
    };
    syncProps.current = sync;
    const bridge = window.astralDesktop?.windowControls;
    const updateWindow = (snapshot: DesktopWindowState | null) => {
      if (!snapshot || snapshot.revision < windowRevision) return;
      windowRevision = snapshot.revision;
      nativeVisible = snapshot.visible !== false;
      sync();
    };
    const removeWindowListener = bridge?.onChange(updateWindow);
    void bridge
      ?.status()
      .then(updateWindow)
      .catch(() => {});
    const resize = new ResizeObserver(([entry]) => {
      ({ width, height } = entry.contentRect);
      backingTier = undefined;
      sync();
    });
    // A zero-area edge contact can already be intersecting at the default threshold.
    const visibleRatio = 0.000001;
    const intersect = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        onscreen = entry.isIntersecting && entry.intersectionRatio >= visibleRatio;
        sync();
      },
      { threshold: visibleRatio },
    );
    const attribute = new MutationObserver(sync);
    const pageHide = () => {
      shown = false;
      sync();
    };
    const pageShow = () => {
      shown = true;
      sync();
    };
    resize.observe(el);
    intersect.observe(field);
    attribute.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-motion'],
    });
    document.addEventListener('visibilitychange', sync);
    window.addEventListener('pagehide', pageHide);
    window.addEventListener('pageshow', pageShow);
    reduce.addEventListener('change', sync);
    compact.addEventListener('change', sync);
    return () => {
      syncProps.current = () => {};
      motion.dispose();
      removeWindowListener?.();
      resize.disconnect();
      intersect.disconnect();
      attribute.disconnect();
      document.removeEventListener('visibilitychange', sync);
      window.removeEventListener('pagehide', pageHide);
      window.removeEventListener('pageshow', pageShow);
      reduce.removeEventListener('change', sync);
      compact.removeEventListener('change', sync);
    };
  }, []);

  return (
    <div className="pa-field" data-state={state} aria-hidden="true">
      <div className="pa-orb" />
      <canvas ref={canvas} />
    </div>
  );
}

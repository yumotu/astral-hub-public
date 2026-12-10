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
    const seeds = Array.from({ length: 64 }, (_, i) => ({
      angle: i * 2.3999632,
      orbit: 0.32 + ((i * 37) % 64) / 105,
      size: 0.75 + (i % 8) / 7,
    }));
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
        const radius = Math.min(el.width, el.height) / 2;
        ctx.clearRect(0, 0, el.width, el.height);
        const pulse = Math.sin(t * 4);
        const intensity = Math.max(0, Math.min(1, props.current.activity));
        const turn = mode === 'thinking' ? t * 0.8 : t * 0.23;
        const spread =
          mode === 'listening'
            ? 0.65 + pulse * 0.07
            : mode === 'speaking'
              ? 0.9 + pulse * intensity * 0.16
              : mode === 'proactive'
                ? 0.65 + Math.min(t / 0.6, 1) * 0.47
                : 0.85;
        for (let color = 0; color < colors.length; color++) {
          ctx.beginPath();
          ctx.fillStyle = colors[color];
          ctx.globalAlpha = mode === 'proactive' ? Math.max(0.22, 0.95 - t) : 0.8;
          for (let i = color; i < count; i += colors.length) {
            const { angle, orbit, size } = seeds[i];
            const a = angle + turn + 0.09 * Math.sin(t * 2 + i);
            const r = radius * orbit * spread;
            const x = el.width / 2 + Math.cos(a) * r;
            const y = el.height / 2 + Math.sin(a) * r * 0.92;
            const dot = (size * radius) / 64;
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

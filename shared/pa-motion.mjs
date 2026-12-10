export const paStates = Object.freeze(
  /** @type {const} */ (['idle', 'listening', 'thinking', 'speaking', 'proactive']),
);
export const paQuality = Object.freeze({
  desktop: Object.freeze({ fps: 60, count: 64, dpr: 2 }),
  mobile: Object.freeze({ fps: 30, count: 28, dpr: 1.5 }),
  low: Object.freeze({ fps: 16, count: 12, dpr: 1.5 }),
});

export function paBackingSize(width, height, dpr, quality) {
  const scale = Math.min(dpr, paQuality[quality].dpr, 512 / Math.max(width, height, 1));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

export function createPaMotion({ request, cancel, now, draw, setActive }) {
  let frame = null;
  let state = 'idle';
  let enabled = false;
  let disposed = false;
  let active = false;
  let base = 'desktop';
  let quality = base;
  let start = 0;
  let due = 0;
  let last = null;
  let slow = 0;
  let stable = 0;

  function sync() {
    const wantsFrames =
      enabled && state !== 'idle' && (state !== 'proactive' || now() - start < 600);
    if (active !== wantsFrames) {
      active = wantsFrames;
      last = null;
      due = now();
      setActive(active);
    }
    if (active && frame === null) frame = request(tick);
    if (!active && frame !== null) {
      cancel(frame);
      frame = null;
    }
  }

  function tick(time) {
    if (!active) return;
    frame = null;
    if (state === 'proactive' && time - start >= 600) {
      sync();
      return;
    }
    if (time + 1 >= due) {
      const { fps, count } = paQuality[quality];
      const interval = 1000 / fps;
      const before = now();
      draw(state, Math.max(0, time - start), count, quality);
      const late =
        (last !== null && time - last > interval * 1.5) ||
        now() - before > (quality === 'desktop' ? 2 : 3);
      slow = late ? slow + 1 : 0;
      stable = late ? 0 : stable + 1;
      if (slow >= 5) {
        quality = quality === 'desktop' ? 'mobile' : 'low';
        slow = 0;
      } else if (stable >= 120 && quality !== base) {
        quality = base === 'desktop' && quality === 'low' ? 'mobile' : base;
        stable = 0;
      }
      const nextInterval = 1000 / paQuality[quality].fps;
      // Keep the cadence through normal refresh jitter. Drop missed slots after a stall.
      due = last === null || nextInterval !== interval || time >= due + interval
        ? time + nextInterval
        : due + interval;
      last = time;
    }
    sync();
  }

  return {
    update(next, foreground, tier = 'desktop') {
      if (disposed) return;
      if (next !== state) {
        state = next;
        start = now();
        due = start;
        last = null;
      }
      if (base !== tier) {
        base = quality = tier;
        slow = stable = 0;
        due = now();
        last = null;
      }
      enabled = foreground;
      sync();
    },
    stop() {
      enabled = false;
      sync();
    },
    dispose() {
      disposed = true;
      enabled = false;
      sync();
    },
  };
}

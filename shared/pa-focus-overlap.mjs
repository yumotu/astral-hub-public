import { eventEffort, firstFit, minutes, wallTime } from './pa-day-planner.mjs';
import { focusMinutes } from './pa-focus-time.mjs';

export const focusChanged = {
  code: 'AGENDA_FOCUS_CHANGED',
  error: '其他安排已变化，请重新核对时段。',
};

// Only a move of a timed PA block needs a decision. Editing an existing memo
// must not force the user to resolve an old, intentional overlap.
export function focusScheduleChanged(before, target) {
  return !!(
    target.date &&
    target.time &&
    focusMinutes(target) &&
    (before.time !== target.time ||
      before.date !== target.date ||
      focusMinutes(before) !== focusMinutes(target))
  );
}

export function checkFocusMove(entries, target) {
  const length = focusMinutes(target);
  const start = minutes(target.time);
  const end = start + length;
  const blocks = [];
  let unscheduled = 0;
  // Unclipped local calendar minutes keep a single identity for a block
  // spanning midnight and avoid host timezone / DST changes to calendar dates.
  for (const item of entries) {
    if (item.kind !== 'event' || item.id === target.id || item.done || !item.date) continue;
    if (!item.time) {
      if (item.date === target.date) unscheduled++;
      continue;
    }
    const offset = (Date.parse(item.date) - Date.parse(target.date)) / 60000;
    const at = offset + minutes(item.time);
    if (at >= Math.max(end, 1440)) continue;
    const { cost, estimated } = eventEffort(item);
    if (at + cost <= start) continue;
    const { id, title, revision, date, time } = item;
    blocks.push({ id, title, revision, date, time, cost, estimated, start: at, end: at + cost });
  }
  blocks.sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const hits = blocks.filter((b) => b.start < end);
  const next = hits.length ? firstFit(start, 1440, length, blocks) : null;
  return {
    hits,
    next: next === null ? null : wallTime(next),
    unscheduled,
    proof: hits.map((b) => [b.id, b.revision]),
  };
}

// Bind the user's decision to a precise slot and the ordered, versioned
// entries. A fixed-size digest fits the same PATCH budget even with 499 peers.
export function moveIdentity(target, proof) {
  return JSON.stringify([
    target.id,
    target.revision,
    target.date,
    target.time,
    focusMinutes(target),
    proof,
  ]);
}

export async function moveDigest(identity) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(identity));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

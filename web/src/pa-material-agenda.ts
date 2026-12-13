import type { AgendaItem } from './SuperAgentAgenda.tsx';
import { localDay } from './pa-hub.ts';
import { focusMinutes } from '../../shared/pa-focus-time.mjs';

export type MaterialAgendaItem = Pick<
  AgendaItem,
  'id' | 'date' | 'time' | 'kind' | 'title' | 'done'
> & { revision?: number; focusMinutes?: number };

// Do not let a malformed row masquerade as a missing receipt or an empty day.
export function readAgendaItems(items: unknown): MaterialAgendaItem[] {
  if (!Array.isArray(items)) throw Error('日程列表不可用');
  const seen = new Set<string>();
  return items.map((item) => {
    if (
      !item ||
      typeof item.id !== 'string' ||
      !item.id ||
      seen.has(item.id) ||
      typeof item.title !== 'string' ||
      !item.title.trim() ||
      typeof item.done !== 'boolean' ||
      (item.kind !== 'event' && item.kind !== 'todo') ||
      (item.date === null
        ? item.kind !== 'todo' || item.time !== null
        : typeof item.date !== 'string' ||
          !/^\d{4}-\d{2}-\d{2}$/.test(item.date) ||
          !Number.isFinite(Date.parse(item.date)) ||
          new Date(item.date).toISOString().slice(0, 10) !== item.date) ||
      (item.time !== null &&
        (typeof item.time !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(item.time)))
    )
      throw Error('日程内容不完整');
    seen.add(item.id);
    const { id, title, kind, date, time, done } = item;
    const duration = focusMinutes(item);
    return {
      id,
      title,
      kind,
      date,
      time,
      done,
      ...(duration ? { focusMinutes: duration } : {}),
      ...(Number.isSafeInteger(item.revision) && item.revision > 0
        ? { revision: item.revision }
        : {}),
    };
  });
}

// The agenda stores local wall times, with no time zone or end timestamp.
// A start passing is not evidence that an event has finished.
export function agendaWindow(
  items: readonly MaterialAgendaItem[],
  scheduledIds: readonly string[],
  now: Date,
) {
  const day = localDay(now);
  const minute = [now.getHours(), now.getMinutes()]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');
  const byId = new Map(items.map((item) => [item.id, item]));
  const receipt = new Set(scheduledIds);
  const own: MaterialAgendaItem[] = [];
  const upcoming: MaterialAgendaItem[] = [];
  const earlier: MaterialAgendaItem[] = [];
  const overdue: MaterialAgendaItem[] = [];
  const today: MaterialAgendaItem[] = [];
  const undated: MaterialAgendaItem[] = [];
  for (const id of receipt) {
    const item = byId.get(id);
    if (item) own.push(item);
  }
  const order = (a: MaterialAgendaItem, b: MaterialAgendaItem) =>
    (a.date ?? '').localeCompare(b.date ?? '') ||
    (a.time ?? '').localeCompare(b.time ?? '') ||
    a.id.localeCompare(b.id);
  let next: MaterialAgendaItem | undefined;
  for (const item of byId.values()) {
    if (item.done) continue;
    const { date, time } = item;
    const past = date && (date < day || (date === day && time && time < minute));
    if (date && time && !past && (!next || order(item, next) < 0)) next = item;
    if (receipt.has(item.id)) continue;
    if (!date) {
      if (item.kind === 'todo') undated.push(item);
    } else if (past) {
      if (item.kind === 'todo') overdue.push(item);
      else if (date === day) earlier.push(item);
    } else if (date === day && !time) today.push(item);
    else upcoming.push(item);
  }
  return {
    day,
    minute,
    next,
    own,
    missing: receipt.size - own.length,
    upcoming: upcoming.sort(order),
    earlier: earlier.sort((a, b) => order(b, a)),
    // A date-only todo stays valid throughout its day, including 23:59.
    overdue: overdue.sort(
      (a, b) =>
        b.date!.localeCompare(a.date!) ||
        (b.time ?? '24:00').localeCompare(a.time ?? '24:00') ||
        a.id.localeCompare(b.id),
    ),
    today: today.sort(order),
    undated,
  };
}

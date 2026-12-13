import type { AgendaDraft } from './agenda-draft';
import type { AgendaItem } from './SuperAgentAgenda';
import { displayNotes, focusMinutes } from '../../shared/pa-focus-time.mjs';

const encoder = new TextEncoder();

function validEvent(item: AgendaItem) {
  const { date, time } = item;
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date < '0001-01-01')
    return false;
  const day = new Date(date + 'T00:00:00Z');
  return (
    Number.isFinite(day.getTime()) &&
    day.toISOString().slice(0, 10) === date &&
    (time === null || (typeof time === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time))) &&
    item.kind === 'event' &&
    Number.isSafeInteger(item.revision) &&
    item.revision > 0 &&
    typeof item.id === 'string' &&
    !!item.id &&
    typeof item.createdAt === 'string' &&
    !!item.createdAt &&
    typeof item.title === 'string' &&
    !!item.title.trim() &&
    typeof item.notes === 'string'
  );
}

// Compare raw inputs, including whitespace. Never serialize a form or fall back
// to its original snapshot if the current list no longer confirms that revision.
export function savedCalendarEvent(draft: AgendaDraft, items: AgendaItem[]) {
  const original = draft.original;
  if (!original || draft.kind !== 'event' || !draft.revision) return;
  const matches = items.filter((item) => item.id === draft.id);
  const item = matches[0];
  if (matches.length !== 1 || !validEvent(item)) return;
  if (
    original.id !== item.id ||
    original.createdAt !== item.createdAt ||
    original.revision !== item.revision ||
    original.kind !== item.kind ||
    original.title !== item.title ||
    original.notes !== item.notes ||
    original.date !== item.date ||
    original.time !== item.time ||
    draft.revision !== item.revision ||
    draft.title !== item.title ||
    draft.notes !== item.notes ||
    draft.date !== item.date ||
    draft.time !== (item.time ?? '')
  )
    return;
  return item;
}

function escapeText(value: string) {
  // Never allow an embedded line break to start another property.
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value)) throw new Error('不支持的控制字符');
  return value.replace(/[\\,;]/g, '\\$&').replace(/\r\n|\r|\n/g, '\\n');
}

// RFC 5545 counts octets, including the space introducing a continuation line.
function fold(line: string) {
  let result = '';
  let used = 0;
  for (const character of line) {
    const size = encoder.encode(character).length;
    if (used + size > 75) {
      result += '\r\n ';
      used = 1;
    }
    result += character;
    used += size;
  }
  return result;
}

export type CalendarEntry = Pick<AgendaItem, 'id' | 'createdAt' | 'title' | 'time' | 'revision'> & {
  date: string;
  focusMinutes?: number;
};

async function eventLines(item: CalendarEntry, stamp: string, notes?: string) {
  // Do not expose the internal record ID. Edits and the notes option keep the same UID.
  const seed = JSON.stringify(['astral-agenda', item.id, item.createdAt]);
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(seed));
  const uid = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join(
    '',
  );
  const date = item.date.replaceAll('-', '');
  // Timed focus events have an explicit duration. Ordinary timestamps and
  // all-day dates retain their existing floating calendar semantics.
  const duration = item.time && item.focusMinutes;
  const start = item.time
    ? 'DTSTART:' + date + 'T' + item.time.replace(':', '') + '00'
    : 'DTSTART;VALUE=DATE:' + date;
  return [
    'BEGIN:VEVENT',
    'UID:' + uid,
    'DTSTAMP:' + stamp,
    start,
    ...(duration ? ['DURATION:PT' + duration + 'M'] : []),
    'SUMMARY:' + escapeText(item.title),
    ...(notes ? ['DESCRIPTION:' + escapeText(notes)] : []),
    'END:VEVENT',
  ];
}

function calendarText(lines: string[][]) {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Astral Hub//Agenda//ZH',
    ...lines.flat(),
    'END:VCALENDAR',
    '',
  ]
    .map(fold)
    .join('\r\n');
}
const utcStamp = (now: Date) => now.toISOString().slice(0, 19).replace(/[-:]/g, '') + 'Z';

export async function agendaCalendarText(item: AgendaItem, includeNotes = false, now = new Date()) {
  if (!validEvent(item)) throw new Error('请选择已保存的有效日程');
  const entry = { ...item, date: item.date!, focusMinutes: focusMinutes(item) };
  return calendarText([
    await eventLines(entry, utcStamp(now), includeNotes ? displayNotes(item) : undefined),
  ]);
}

// A receipt is all or nothing. Keep the same UID and floating calendar
// semantics as a single export but never accept an option to include notes.
export async function calendarBatchText(items: readonly CalendarEntry[], now = new Date()) {
  if (
    !items.length ||
    items.length > 12 ||
    new Set(items.map((item) => item.id)).size !== items.length ||
    items.some(
      (item) =>
        !validEvent({
          ...item,
          kind: 'event',
          done: false,
          notes: '',
          updatedAt: item.createdAt,
        }) ||
        !Number.isFinite(Date.parse(item.createdAt)) ||
        (item.focusMinutes !== undefined &&
          (!Number.isInteger(item.focusMinutes) ||
            item.focusMinutes < 1 ||
            item.focusMinutes > 999)),
    )
  ) {
    throw new Error('请重新核对本轮日程');
  }
  const stamp = utcStamp(now);
  return calendarText(await Promise.all(items.map((item) => eventLines(item, stamp))));
}

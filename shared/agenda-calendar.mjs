import { z } from 'zod';
import { displayNotes, focusMinutes } from './pa-focus-time.mjs';

// Mirrors the account agenda into the phone calendar. These rules are pure: they take the agenda
// items, the settings and what the phone already holds, and return what to write. Nothing here
// talks to a phone or a server, so the behaviour can be checked without a device.
export const agendaCalendarPastDays = 30;
export const agendaCalendarFutureDays = 180;
export const agendaCalendarEventHours = 1;
// Written into every event so that the app can tell its own events from everyone else's.
export const agendaCalendarMarker = '由星屿同步';
export const agendaCalendarStateKey = 'astral.agenda.calendar.v1';
export const agendaCalendarAccountsKey = 'astral.agenda.calendar.v1:accounts';

const dayMs = 86_400_000;
const uuid = z.string().uuid();
const eventIdSchema = z.string().regex(/^\d{1,20}$/);
const fingerprintSchema = z.string().max(400);
const calendarSchema = z.object({ id: eventIdSchema, name: z.string().max(200), local: z.boolean() });

export const agendaCalendarSettingsSchema = z.object({
  enabled: z.boolean(),
  includeNotes: z.boolean(),
  reminderMinutes: z.number().int().min(1).max(43_200).nullable(),
  revision: z.number().int().nonnegative(),
});
const itemSchema = z.object({
  id: uuid,
  kind: z.enum(['event', 'todo']),
  title: z.string().min(1).max(160),
  date: z.iso.date().nullable(),
  time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/).nullable(),
  notes: z.string().max(2000),
  done: z.boolean(),
  revision: z.number().int().positive(),
});

// What this phone remembers for one account. Stored on the phone, so it is parsed strictly.
export const agendaCalendarStateSchema = z.object({
  version: z.literal(1),
  calendarId: eventIdSchema.nullable().default(null),
  mapping: z.record(uuid, z.object({ eventId: eventIdSchema, fingerprint: fingerprintSchema, calendarId: eventIdSchema.nullable().default(null) }).strict()).default({}),
  // Items whose event the user deleted in the calendar app, with how the item looked at that time.
  hidden: z.record(uuid, fingerprintSchema).default({}),
  prompted: z.boolean().default(false),
  denied: z.boolean().default(false),
  fallback: z.boolean().default(false),
  manual: z.array(uuid).max(1000).default([]),
  syncedAt: z.number().int().nonnegative().nullable().default(null),
});

/** @typedef {import('zod').infer<typeof agendaCalendarSettingsSchema>} AgendaCalendarSettings */
/** @typedef {import('zod').infer<typeof agendaCalendarStateSchema>} AgendaCalendarState */
/** @typedef {{ key: string, title: string, begin: number, end: number, allDay: boolean, notes: string, reminderMinutes: number | null, fingerprint: string }} AgendaCalendarEvent */
/** @typedef {{ id: string, name: string, local: boolean }} AgendaCalendarNativeCalendar */
/** @typedef {{ status: () => Promise<{ granted: boolean, calendars: AgendaCalendarNativeCalendar[] }>, requestPermission: () => Promise<{ granted: boolean }>, existing: (input: { ids: string[] }) => Promise<{ ids: string[] }>, insert: (input: { calendarId: string, event: Omit<AgendaCalendarEvent, 'key' | 'fingerprint'> }) => Promise<{ id: string }>, update: (input: { eventId: string, event: Omit<AgendaCalendarEvent, 'key' | 'fingerprint'> }) => Promise<unknown>, remove: (input: { ids: string[] }) => Promise<unknown> }} AgendaCalendarNative */
/** @typedef {{ status: 'off' | 'denied' | 'unsupported' | 'failed' | 'fallback' | 'synced', count: number, notices: string[], state: AgendaCalendarState }} AgendaCalendarSyncResult */

export function emptyAgendaCalendarState() {
  return { version: /** @type {const} */ (1), calendarId: null, mapping: {}, hidden: {}, prompted: false, denied: false, fallback: false, manual: [], syncedAt: null };
}

export function parseAgendaCalendarState(value) {
  const parsed = agendaCalendarStateSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function agendaCalendarWindow(now = new Date()) {
  const day = (offset) => {
    const date = new Date(now);
    date.setHours(0, 0, 0, 0);
    date.setDate(date.getDate() + offset);
    const two = (part) => String(part).padStart(2, '0');
    return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
  };
  return { from: day(-agendaCalendarPastDays), to: day(agendaCalendarFutureDays) };
}

// Dated, unfinished items inside the window become events. An item without a time is an all-day event.
export function agendaCalendarEvents(items, settings, now = new Date()) {
  const { from, to } = agendaCalendarWindow(now);
  const events = new Map();
  for (const value of items) {
    const item = itemSchema.safeParse(value);
    if (!item.success || !item.data.date || item.data.done || item.data.date < from || item.data.date > to) continue;
    const [year, month, day] = item.data.date.split('-').map(Number);
    const allDay = item.data.time === null;
    const begin = allDay ? Date.UTC(year, month - 1, day) : new Date(year, month - 1, day, ...item.data.time.split(':').map(Number)).getTime();
    const notes = settings.includeNotes ? item.data.notes.trim() : '';
    const duration = focusMinutes(item.data) ?? agendaCalendarEventHours * 60;
    events.set(item.data.id, {
      key: item.data.id,
      title: item.data.title,
      begin,
      end: begin + (allDay ? dayMs : duration * 60_000),
      allDay,
      notes: settings.includeNotes ? displayNotes(item.data).trim() : '',
      reminderMinutes: settings.reminderMinutes,
      // Keep the original revision fingerprint. A new display format must not
      // reinsert a previously deleted event or rewrite a phone on upgrade.
      fingerprint: JSON.stringify([item.data.revision, notes, settings.reminderMinutes]),
    });
  }
  return events;
}

/**
 * Decides what to write. `existing` lists the mapped events that are still in the phone calendar.
 * An event the user deleted there is not written back until the item changes. The returned
 * mapping describes what the phone is known to hold, so it only changes after a write succeeds.
 * With `calendarId`, an event that sits in another calendar is listed in `move` to be written again.
 */
export function planAgendaCalendarSync(desired, state, existing, calendarId = null) {
  const insert = [];
  const update = [];
  const remove = [];
  const move = [];
  const mapping = {};
  const hidden = {};
  const present = new Set(existing.map(String));
  // An event stays in the calendar it was written to.
  const elsewhere = (entry) => calendarId !== null && !!entry && entry.calendarId !== calendarId;
  for (const [key, entry] of Object.entries(state.mapping)) {
    if (!present.has(entry.eventId)) continue;
    if (!desired.has(key)) remove.push(entry.eventId);
    else if (elsewhere(entry)) move.push(entry.eventId);
  }
  for (const [key, event] of desired) {
    const entry = state.mapping[key];
    if (entry && present.has(entry.eventId) && !elsewhere(entry)) {
      mapping[key] = entry;
      if (entry.fingerprint !== event.fingerprint) update.push({ key, eventId: entry.eventId, event });
    } else if (entry && !present.has(entry.eventId)) hidden[key] = event.fingerprint;
    else if (state.hidden[key] !== event.fingerprint || elsewhere(entry)) insert.push({ key, event });
  }
  return { insert, update, remove, move, mapping, hidden };
}

export function agendaCalendarNotices({ inserted, updated, removed }) {
  const notices = [];
  if (inserted) notices.push(`已写入手机日历 ${inserted} 项`);
  if (updated) notices.push('手机日历已更新');
  if (removed) notices.push(`已从手机日历删除 ${removed} 项`);
  return notices;
}

/**
 * Brings the phone calendar in line with the agenda. Each record advances only after its write
 * succeeded, so when a write fails halfway the next run finishes the work instead of skipping it
 * or duplicating events.
 */
export async function runAgendaCalendarSync({ settings: value, items, state: saved, native, now = Date.now() }) {
  const state = parseAgendaCalendarState(saved) ?? emptyAgendaCalendarState();
  const settings = agendaCalendarSettingsSchema.safeParse(value);
  const finish = (status, notices, next) => ({ status, count: Object.keys(next.mapping).length, notices, state: next });
  if (!settings.success || !settings.data.enabled) {
    const ids = Object.values(state.mapping).map((entry) => entry.eventId);
    if (ids.length) await native.remove({ ids });
    return finish('off', agendaCalendarNotices({ removed: ids.length }), { ...state, mapping: {}, hidden: {}, manual: [], syncedAt: null });
  }
  if (state.fallback) return finish('fallback', [], state);
  let access = await native.status();
  // Permission is asked for once on its own; after that only the person using the app can bring the prompt back.
  if (!access.granted && !state.prompted) {
    access = { ...access, ...(await native.requestPermission()) };
    state.prompted = true;
  }
  if (!access.granted) return finish('denied', [], { ...state, denied: true });
  const calendars = agendaCalendarNativeCalendars.safeParse(access.calendars);
  const calendarId = calendars.success ? pickCalendar(calendars.data, state.calendarId) : null;
  if (!calendarId) return finish('unsupported', [], { ...state, denied: false });
  const next = { ...state, denied: false, calendarId };
  const mapped = Object.values(state.mapping).map((entry) => entry.eventId);
  const present = mapped.length ? await native.existing({ ids: mapped }) : { ids: [] };
  const plan = planAgendaCalendarSync(agendaCalendarEvents(items, settings.data, new Date(now)), state, present.ids, calendarId);
  const fields = ({ key, fingerprint, ...event }) => event;
  let stage = 'move';
  try {
    if (plan.move.length) await native.remove({ ids: plan.move });
    stage = 'insert';
    for (const entry of plan.insert) {
      const { id } = await native.insert({ calendarId, event: fields(entry.event) });
      plan.mapping[entry.key] = { eventId: id, fingerprint: entry.event.fingerprint, calendarId };
    }
    stage = 'update';
    for (const entry of plan.update) {
      await native.update({ eventId: entry.eventId, event: fields(entry.event) });
      plan.mapping[entry.key] = { eventId: entry.eventId, fingerprint: entry.event.fingerprint, calendarId };
    }
    stage = 'remove';
    if (plan.remove.length) await native.remove({ ids: plan.remove });
  } catch (cause) {
    // The phone still holds what this run failed to change, so the records say so.
    const kept = stage === 'move' ? { mapping: state.mapping, hidden: state.hidden }
      : stage === 'remove' ? { mapping: Object.fromEntries(Object.entries(state.mapping).filter(([, entry]) => plan.remove.includes(entry.eventId))), hidden: plan.hidden }
        : { mapping: {}, hidden: plan.hidden };
    return finish(cause?.code === 'unsupported' ? 'unsupported' : 'failed', [],
      { ...next, mapping: { ...kept.mapping, ...plan.mapping }, hidden: kept.hidden });
  }
  return finish('synced', [
    ...(plan.move.length ? agendaCalendarNotices({ removed: plan.move.length }) : []),
    ...agendaCalendarNotices({ inserted: plan.insert.length, updated: plan.update.length, removed: plan.remove.length }),
  ], { ...next, mapping: plan.mapping, hidden: plan.hidden, syncedAt: now });
}

const agendaCalendarNativeCalendars = z.array(calendarSchema).max(200);

function pickCalendar(calendars, remembered) {
  return calendars.find((calendar) => calendar.id === remembered)?.id
    ?? calendars.find((calendar) => calendar.local)?.id
    ?? calendars[0]?.id
    ?? null;
}

// 「刚刚」, then minutes; longer gaps show the clock time instead of a growing number.
export function agendaCalendarSyncedWord(syncedAt, now = Date.now()) {
  if (syncedAt === null || syncedAt > now) return '';
  const minutes = Math.floor((now - syncedAt) / 60_000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  const date = new Date(syncedAt);
  const two = (part) => String(part).padStart(2, '0');
  return `${two(date.getHours())}:${two(date.getMinutes())}`;
}

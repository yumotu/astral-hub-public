import { Capacitor, registerPlugin } from '@capacitor/core';
import { z } from 'zod';
import {
  agendaCalendarAccountsKey,
  agendaCalendarEvents,
  agendaCalendarSettingsSchema,
  agendaCalendarStateKey,
  emptyAgendaCalendarState,
  parseAgendaCalendarState,
  runAgendaCalendarSync,
  type AgendaCalendarEvent,
  type AgendaCalendarNative,
  type AgendaCalendarNativeCalendar,
  type AgendaCalendarSettings,
  type AgendaCalendarState,
  type AgendaCalendarSyncResult,
} from '../../shared/agenda-calendar.mjs';

type EventFields = Omit<AgendaCalendarEvent, 'key' | 'fingerprint'>;
export type AgendaCalendarPlugin = AgendaCalendarNative & {
  openAppSettings(): Promise<unknown>;
  openEditor(input: { event: EventFields }): Promise<{ saved: boolean }>;
};
export type AgendaCalendarStatus = 'never' | 'off' | 'syncing' | 'synced' | 'empty' | 'denied' | 'unsupported' | 'failed' | 'fallback';
export type AgendaCalendarSnapshot = {
  status: AgendaCalendarStatus;
  count: number;
  syncedAt: number | null;
  calendars: AgendaCalendarNativeCalendar[];
  calendarId: string | null;
  settings: AgendaCalendarSettings;
  manual: string[];
};
// The same fields the account's settings route accepts for a change.
export type AgendaCalendarPatch = { revision: number; enabled?: boolean; includeNotes?: boolean; reminderMinutes?: number | null };
type Request = (path: string, body?: unknown, method?: 'GET' | 'POST' | 'PATCH') => Promise<unknown>;
type Storage = { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void };
type AgendaItem = Parameters<typeof agendaCalendarEvents>[0][number];
// Results a phone reports to the account. "off" and the fallback are phone-side states only.
const reported = new Set(['synced', 'denied', 'unsupported', 'failed']);
const accountList = z.array(z.string().uuid()).max(50);
const calendarList = z.array(z.object({ id: z.string(), name: z.string(), local: z.boolean() }));
const remoteSettings = z.object({ settings: z.unknown() });
const itemList = z.object({ items: z.array(z.unknown()) });

export function agendaCalendarNative(): AgendaCalendarPlugin | null {
  if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== 'android') return null;
  return registerPlugin<AgendaCalendarPlugin>('AgendaCalendar');
}

/**
 * Keeps one account's agenda and the phone calendar in step. Everything it needs is handed in
 * (the calendar plugin, the account's API and local storage), so the whole flow can run against fakes.
 */
export function createAgendaCalendarSync({ native, request, storage, now = Date.now }: {
  native: AgendaCalendarPlugin; request: Request; storage: Storage; now?: () => number;
}) {
  let account: string | null = null;
  let settings: AgendaCalendarSettings = { enabled: false, includeNotes: false, reminderMinutes: null, revision: 0 };
  let state: AgendaCalendarState = emptyAgendaCalendarState();
  let calendars: AgendaCalendarNativeCalendar[] = [];
  let status: AgendaCalendarStatus = 'never';
  let syncedAt: number | null = null;
  let running: Promise<AgendaCalendarSyncResult | null> | null = null;
  let cached: AgendaCalendarSnapshot | null = null;
  const listeners = new Set<() => void>();
  const stateKey = (id: string) => `${agendaCalendarStateKey}:${id}`;

  const readJson = (key: string): unknown => { try { return JSON.parse(storage.getItem(key) ?? 'null'); } catch { return null; } };
  const accounts = () => { const parsed = accountList.safeParse(readJson(agendaCalendarAccountsKey)); return parsed.success ? parsed.data : []; };
  const save = () => {
    if (!account) return;
    storage.setItem(stateKey(account), JSON.stringify(state));
    if (!accounts().includes(account)) storage.setItem(agendaCalendarAccountsKey, JSON.stringify([...accounts(), account]));
  };
  const publish = () => { cached = null; for (const listener of listeners) listener(); };
  const remember = (value: unknown) => { const parsed = calendarList.safeParse(value); calendars = parsed.success ? parsed.data : []; };

  // Removes what this app wrote for an account that is not signed in on this phone any more.
  async function forget(id: string) {
    const saved = parseAgendaCalendarState(readJson(stateKey(id)));
    try { if (saved) await native.remove({ ids: Object.values(saved.mapping).map((entry) => entry.eventId) }); }
    catch { /* the record is kept, so a later run tries again */ return; }
    storage.removeItem(stateKey(id));
    storage.setItem(agendaCalendarAccountsKey, JSON.stringify(accounts().filter((value) => value !== id)));
  }

  async function sync(): Promise<AgendaCalendarSyncResult | null> {
    if (running) return running;
    const id = account;
    if (!id) return null;
    if (settings.enabled) { status = 'syncing'; publish(); }
    running = (async () => {
      try {
        const remote = remoteSettings.safeParse(await request('/superagent/agenda/calendar-sync'));
        const next = agendaCalendarSettingsSchema.safeParse(remote.success ? remote.data.settings : null);
        if (!next.success) throw new Error('settings');
        settings = next.data;
        for (const other of accounts().filter((value) => value !== id)) await forget(other);
        const items = settings.enabled ? itemList.parse(await request('/superagent/agenda')).items : [];
        if (settings.enabled) {
          const access = await native.status();
          if (access.granted) remember(access.calendars);
        }
        const result = await runAgendaCalendarSync({ settings, items, state, native, now: now() });
        state = result.state;
        save();
        if (account !== id) return null;
        syncedAt = result.state.syncedAt;
        status = result.status === 'off' ? (state.denied ? 'denied' : settings.revision === 0 ? 'never' : 'off')
          : result.status === 'synced' ? (result.count ? 'synced' : 'empty') : result.status;
        publish();
        if (settings.enabled && reported.has(result.status))
          void request('/superagent/agenda/calendar-sync/report',
            { status: result.status, ...(result.status === 'synced' ? { count: result.count } : {}) }, 'POST').catch(() => {});
        return result;
      } catch {
        // Without the account's settings nothing can be decided, so the row says that the sync failed.
        if (account === id) { status = 'failed'; publish(); }
        return null;
      } finally {
        running = null;
      }
    })();
    return running;
  }

  async function configure(patch: AgendaCalendarPatch) {
    const remote = remoteSettings.safeParse(await request('/superagent/agenda/calendar-sync', patch, 'PATCH'));
    const next = agendaCalendarSettingsSchema.safeParse(remote.success ? remote.data.settings : null);
    if (!next.success) throw new Error('同步设置没有保存成功，请重试。');
    settings = next.data;
    publish();
    return settings;
  }

  return {
    use(id: string) {
      if (account === id) return;
      account = id;
      state = parseAgendaCalendarState(readJson(stateKey(id))) ?? emptyAgendaCalendarState();
      settings = { enabled: false, includeNotes: false, reminderMinutes: null, revision: 0 };
      calendars = [];
      syncedAt = null;
      status = 'never';
      publish();
    },
    sync,
    async requestPermission() {
      const { granted } = await native.requestPermission();
      state = { ...state, prompted: true, denied: !granted };
      if (granted) remember((await native.status()).calendars);
      // With sync still off the row would otherwise fall back to "not started" after a refusal.
      status = granted ? (status === 'denied' ? 'never' : status) : 'denied';
      save();
      publish();
      return granted;
    },
    // The calendar is chosen once per phone; syncing then starts without any further question.
    async enable(calendarId?: string) {
      await configure({ revision: settings.revision, enabled: true });
      if (calendarId !== undefined && calendarId !== state.calendarId) {
        state = { ...state, calendarId };
        save();
      }
      return sync();
    },
    async configure(patch: AgendaCalendarPatch) { return configure(patch); },
    async chooseCalendar(calendarId: string) {
      state = { ...state, calendarId };
      save();
      publish();
      return sync();
    },
    async setFallback(on: boolean) {
      state = { ...state, fallback: on };
      status = on ? 'fallback' : 'never';
      save();
      publish();
      return sync();
    },
    // Used instead of writing when a phone refuses direct access; the system calendar editor saves the event.
    async addToCalendar(item: AgendaItem) {
      const found = agendaCalendarEvents([item], settings, new Date(now())).get(item.id);
      if (!found) return false;
      const { saved } = await native.openEditor({ event: {
        title: found.title, begin: found.begin, end: found.end, allDay: found.allDay, notes: found.notes, reminderMinutes: found.reminderMinutes,
      } });
      if (saved) { state = { ...state, manual: [...new Set([...state.manual, item.id])] }; save(); publish(); }
      return saved;
    },
    // Removes everything this app wrote for the account. The agenda itself is not touched.
    async clearEvents() {
      const ids = Object.values(state.mapping).map((entry) => entry.eventId);
      if (ids.length) await native.remove({ ids });
      state = { ...state, mapping: {}, hidden: {}, manual: [], syncedAt: null };
      syncedAt = null;
      save();
      publish();
    },
    forget: async () => { if (account) await forget(account); },
    openAppSettings: () => native.openAppSettings(),
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    getSnapshot() {
      return cached ??= { status, count: Object.keys(state.mapping).length, syncedAt, calendars, calendarId: state.calendarId, settings, manual: state.manual };
    },
  };
}

export type AgendaCalendarSync = ReturnType<typeof createAgendaCalendarSync>;
export type { AgendaCalendarSyncResult };

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { api } from './data';
import type { Settings } from './types';
import {
  agendaCalendarNative,
  createAgendaCalendarSync,
  type AgendaCalendarSnapshot,
  type AgendaCalendarSync,
  type AgendaCalendarSyncResult,
} from './agenda-calendar';

// One synchroniser per app. It exists only in the Android app; elsewhere everything here is inert.
let instance: AgendaCalendarSync | null = null;
let current: Settings | null = null;
let notifier: ((text: string) => void) | null = null;

function calendar(): AgendaCalendarSync | null {
  const native = agendaCalendarNative();
  if (!native) return null;
  return instance ??= createAgendaCalendarSync({
    native,
    storage: window.localStorage,
    request: (path, body, method) => {
      if (!current?.sessionToken) return Promise.reject(new Error('请先登录账号。'));
      return api(current, path, body, method, false, { fresh: true });
    },
  });
}

// Starts a sync from anywhere in the app and reports what changed as one notice.
export async function runAgendaCalendar(): Promise<AgendaCalendarSyncResult | null> {
  const result = (await calendar()?.sync()) ?? null;
  if (result?.notices.length) notifier?.(result.notices.join('；'));
  return result;
}

export function notifyAgendaCalendar(text: string) { notifier?.(text); }

// The synchroniser itself, for the agenda panel's own actions (permission, settings, per-item fallback).
export function agendaCalendarSync() { return calendar(); }

export function useAgendaCalendar(): AgendaCalendarSnapshot | null {
  const sync = calendar();
  return useSyncExternalStore(
    useCallback((listener: () => void) => {
      const stop = sync?.subscribe(listener);
      return () => { stop?.(); };
    }, [sync]),
    useCallback(() => sync?.getSnapshot() ?? null, [sync]),
  );
}

// Keeps the signed-in account's agenda mirrored into the phone calendar while the app is open.
export function useAgendaCalendarSync(settings: Settings, accountId: string | undefined) {
  const sync = calendar();
  current = settings;
  const previous = useRef<string | undefined>(undefined);
  const [notice, setNotice] = useState('');
  const timer = useRef<number | undefined>(undefined);
  const notify = useCallback((text: string) => {
    window.clearTimeout(timer.current);
    setNotice(text);
    if (text) timer.current = window.setTimeout(() => setNotice(''), 4500);
  }, []);
  useEffect(() => {
    notifier = notify;
    return () => { window.clearTimeout(timer.current); if (notifier === notify) notifier = null; };
  }, [notify]);

  useEffect(() => {
    // Signing out or changing accounts removes what the previous account wrote to the calendar.
    if (previous.current && previous.current !== accountId) void sync?.forget();
    previous.current = accountId;
    if (!accountId || !sync) return;
    sync.use(accountId);
    let last = 0;
    const run = () => {
      if (Date.now() - last < 1500) return;
      last = Date.now();
      void runAgendaCalendar();
    };
    run();
    const visible = () => { if (document.visibilityState === 'visible') run(); };
    // The butler reporting back (for example after adding an item) and a periodic check while the
    // app is in front cover changes made in the chat or on another device.
    const reported = () => run();
    const clock = window.setInterval(() => { if (sync.getSnapshot().settings.enabled) run(); }, 60_000);
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('astral:task-report', reported);
    return () => {
      window.clearInterval(clock);
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('astral:task-report', reported);
    };
  }, [accountId, sync]);

  return { notice, dismiss: useCallback(() => notify(''), [notify]) };
}

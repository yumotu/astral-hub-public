import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { Capacitor } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import { z } from 'zod';
import { createAgendaReminderLedger } from '../../shared/agenda-reminder-ledger.mjs';
import { createAgendaReminderController } from '../../shared/agenda-reminder-controller.mjs';
import { createAndroidAgendaReminderAdapter } from '../../shared/agenda-reminder-android.mjs';
import { api } from './data';
import { serverIdentity } from './session';
import type { Settings } from './types';
import type { AgendaReminderSnapshot } from './AgendaReminderRow';

const agendaResponse = z.object({ items: z.array(z.unknown()) });
let instance: ReturnType<typeof createAgendaReminderController> | null = null;

export function agendaReminderController() {
  if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== 'android') return null;
  return instance ??= createAgendaReminderController({
    storage: window.localStorage,
    ledger: createAgendaReminderLedger(window.localStorage),
    native: createAndroidAgendaReminderAdapter(LocalNotifications),
  });
}

export function useAgendaReminder(): AgendaReminderSnapshot | null {
  const controller = agendaReminderController();
  return useSyncExternalStore(
    useCallback((listener: () => void) => controller?.subscribe(listener) ?? (() => {}), [controller]),
    useCallback(() => controller?.getSnapshot() as AgendaReminderSnapshot ?? null, [controller]),
  );
}

export function useAgendaReminderLifecycle(settings: Settings, accountId: string | undefined) {
  const controller = agendaReminderController();
  useEffect(() => {
    if (!controller) return;
    const context = { ...settings };
    const scope = accountId && context.sessionToken ? { server: serverIdentity(context), account: accountId } : null;
    const loadAgenda = async () => agendaResponse.parse(await api(context, '/superagent/agenda', undefined, 'GET', false, { fresh: true })).items;
    const storageKey = `astral.notifications:${context.url}:${accountId || 'guest'}`;
    let globalPreview = false;
    try { globalPreview = JSON.parse(localStorage.getItem(storageKey) || 'null')?.preview === true; } catch {}
    let revoked = false;
    void controller.activate(scope, loadAgenda, globalPreview).catch(() => {});
    const refresh = () => { if (document.visibilityState === 'visible') void controller.refresh(); };
    const reset = () => { revoked = true; void controller.activate(null, loadAgenda).catch(() => {}); };
    const previewChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ storageKey: string; preview: boolean }>).detail;
      if (revoked || !scope || detail?.storageKey !== storageKey || typeof detail.preview !== 'boolean' || detail.preview === globalPreview) return;
      globalPreview = detail.preview;
      void controller.activate(scope, loadAgenda, globalPreview).catch(() => {});
    };
    const timer = window.setInterval(refresh, 60_000);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('online', refresh);
    window.addEventListener('astral:task-report', refresh);
    window.addEventListener('astral:agenda-changed', refresh);
    window.addEventListener('astral:account-reset', reset);
    window.addEventListener('astral:notification-preview', previewChanged);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('online', refresh);
      window.removeEventListener('astral:task-report', refresh);
      window.removeEventListener('astral:agenda-changed', refresh);
      window.removeEventListener('astral:account-reset', reset);
      window.removeEventListener('astral:notification-preview', previewChanged);
      void controller.activate(null, loadAgenda).catch(() => {});
    };
  }, [controller, accountId, settings.url, settings.sessionToken]);
}

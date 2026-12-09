import { z } from 'zod';
import { createAgendaReminderSync } from './agenda-reminder-sync.mjs';

const scopeSchema = z.object({ server: z.string().min(1).max(2048), account: z.string().uuid() }).strict();
const prefsSchema = z.object({ enabled: z.boolean(), preview: z.boolean(), clearRequired: z.boolean(), globalPreview: z.boolean().default(true) }).strict();
const defaultPrefs = { enabled: false, preview: false, clearRequired: false, globalPreview: false };
const key = (scope) => `astral.agenda.reminder.preferences.v1:${JSON.stringify([scope.server, scope.account])}`;

export function createAgendaReminderController({ storage, ledger, native, now = () => new Date() }) {
  const engine = createAgendaReminderSync({ ledger, native });
  let generation = 0;
  let requestNumber = 0;
  let current = null;
  let intended = null;
  let recovery = null;
  let snapshot = { status: 'off', enabled: false, preview: false, globalPreview: false, count: 0, syncedAt: null, display: 'unknown', exact: 'unknown', error: '' };
  const listeners = new Set();
  const publish = (patch) => { snapshot = { ...snapshot, ...patch }; for (const listener of listeners) listener(); };
  const isCurrent = (version) => version === generation && current !== null;
  const prefsFor = (scope) => {
    const raw = storage.getItem(key(scope));
    return raw === null ? { ...defaultPrefs } : prefsSchema.parse(JSON.parse(raw));
  };
  const save = (scope, prefs) => storage.setItem(key(scope), JSON.stringify(prefsSchema.parse(prefs)));
  const count = (scope) => ledger.list(scope).length;

  async function refresh() {
    if (recovery) {
      const pending = recovery;
      try { save(pending.context.scope, pending.prefs); }
      catch (error) { publish({ status: 'failed', error: error instanceof Error ? error.message : '设置保存失败。' }); return; }
      recovery = null;
      try { await activate(pending.context.scope, pending.context.loadAgenda, pending.prefs.globalPreview); } catch {}
      return;
    }
    const version = generation;
    const request = ++requestNumber;
    const context = current;
    if (!context) { if (intended) { try { await activate(intended.scope, intended.loadAgenda, intended.globalPreview); } catch {} } return; }
    publish({ status: context.prefs.enabled ? 'syncing' : 'off', error: '' });
    try {
      const permissions = await native.permissions();
      if (!isCurrent(version) || request !== requestNumber) return;
      publish({ display: permissions.display, exact: permissions.exact });
      if (!context.prefs.enabled) { publish({ status: 'off' }); return; }
      if (permissions.display !== 'granted') { publish({ status: 'denied', count: count(context.scope) }); return; }
      const items = await context.loadAgenda();
      if (!isCurrent(version) || request !== requestNumber) return;
      const result = await engine.sync(items, { preview: context.prefs.preview && context.prefs.globalPreview, now: now() });
      if (!isCurrent(version) || request !== requestNumber || result?.status !== 'synced') return;
      publish({ status: result.count ? 'synced' : 'empty', count: result.count, syncedAt: now().getTime(), error: '' });
    } catch (error) {
      if (!isCurrent(version) || request !== requestNumber) return;
      publish({ status: 'failed', count: count(context.scope), error: error instanceof Error ? error.message : '同步失败。' });
    }
  }

  async function activate(scope, loadAgenda, globalPreview = false) {
    if (typeof globalPreview !== 'boolean') throw new TypeError('全局通知预览设置无效。');
    const version = ++generation;
    ++requestNumber;
    current = null;
    const validScope = scope === null ? null : scopeSchema.parse(scope);
    intended = { scope: validScope, loadAgenda, globalPreview };
    recovery = null;
    publish({ status: 'syncing', enabled: false, preview: false, globalPreview, count: 0, syncedAt: null, display: 'unknown', exact: 'unknown', error: '' });
    try {
      const switched = await engine.setScope(validScope);
      if (version !== generation || switched.status === 'superseded') return;
      if (!validScope) { publish({ status: 'off' }); return; }
      const prefs = prefsFor(validScope);
      if (prefs.globalPreview !== globalPreview) {
        const mustClear = prefs.globalPreview && !globalPreview && prefs.preview;
        prefs.globalPreview = globalPreview;
        prefs.clearRequired ||= mustClear;
        try { save(validScope, prefs); }
        catch (error) {
          if (mustClear) await engine.sync([], { now: now() });
          throw error;
        }
      }
      current = { scope: validScope, prefs, loadAgenda };
      publish({ ...prefs, count: count(validScope) });
      if (!prefs.enabled || prefs.clearRequired) {
        await engine.sync([], { now: now() });
        if (!isCurrent(version)) return;
        if (prefs.clearRequired) { prefs.clearRequired = false; save(validScope, prefs); }
        publish({ count: count(validScope) });
      }
      await refresh();
    } catch (error) {
      if (version === generation) { current = null; publish({ status: 'failed', error: error instanceof Error ? error.message : '提醒清理失败。' }); }
      throw error;
    }
  }

  async function update(patch) {
    const context = current;
    if (!context) throw new Error('请先登录账号。');
    const needsClear = patch.enabled === false || patch.preview === false;
    const prefs = prefsSchema.parse({ ...context.prefs, ...patch, clearRequired: context.prefs.clearRequired || needsClear });
    try { save(context.scope, prefs); }
    catch (error) {
      if (needsClear) {
        const version = ++generation;
        ++requestNumber;
        current = null;
        intended = null;
        recovery = { context, prefs };
        let cleanupFailed = false;
        try { await engine.setScope(null); } catch { cleanupFailed = true; }
        if (version === generation) publish({ status: 'failed', error: cleanupFailed ? '设置保存失败，本机提醒也未能完全清理。' : '设置保存失败，已尝试清理本机提醒。' });
      }
      throw error;
    }
    context.prefs = prefs;
    publish({ ...prefs });
    if (!prefs.enabled || (patch.preview === false)) {
      const version = ++generation;
      ++requestNumber;
      current = null;
      publish({ status: 'syncing', error: '' });
      try {
        const cleared = await engine.setScope(null);
        if (version !== generation || cleared.status === 'superseded') return;
        const rebound = await engine.setScope(context.scope);
        if (version !== generation || rebound.status === 'superseded') return;
        prefs.clearRequired = false;
        save(context.scope, prefs);
        current = context;
        publish({ count: count(context.scope), syncedAt: null });
      } catch (error) {
        if (version === generation) publish({ status: 'failed', error: error instanceof Error ? error.message : '提醒清理失败。' });
        throw error;
      }
    }
    await refresh();
  }

  return {
    activate,
    refresh,
    async setEnabled(enabled) {
      if (typeof enabled !== 'boolean') throw new TypeError('提醒开关无效。');
      const version = generation;
      const context = current;
      if (!context) throw new Error('请先登录账号。');
      if (enabled) await native.requestDisplay();
      if (version !== generation || current !== context) return;
      await update({ enabled });
    },
    async setPreview(preview) {
      if (typeof preview !== 'boolean') throw new TypeError('提醒预览设置无效。');
      await update({ preview });
    },
    async openExactSettings() { await native.openExactSettings(); await refresh(); },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    getSnapshot() { return snapshot; },
  };
}

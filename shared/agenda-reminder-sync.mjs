import { agendaReminders } from './agenda-reminders.mjs';

export function createAgendaReminderSync({ ledger, native }) {
  let active = null;
  let generation = 0;
  let queue = Promise.resolve();
  const enqueue = (work) => {
    const result = queue.then(work);
    queue = result.catch(() => {});
    return result;
  };
  const sameScope = (a, b) => a !== null && b !== null && a.server === b.server && a.account === b.account;

  async function remove(entry) {
    await native.cancel({ id: entry.notificationId });
    ledger.release(entry.scope, entry.itemId, entry.notificationId);
  }

  return {
    setScope(scope) {
      const target = scope === null ? null : { ...scope };
      if (target) ledger.list(target);
      const current = ++generation;
      active = null;
      return enqueue(async () => {
        for (const other of ledger.scopes()) {
          if (current !== generation) return { status: 'superseded' };
          if (sameScope(other, target)) continue;
          for (const entry of ledger.list(other)) {
            if (current !== generation) return { status: 'superseded' };
            await remove(entry);
          }
        }
        if (current !== generation) return { status: 'superseded' };
        active = target;
        return { status: 'ready' };
      });
    },
    sync(items, { preview = false, now = new Date() } = {}) {
      if (typeof preview !== 'boolean') throw new TypeError('提醒预览设置无效。');
      const desired = agendaReminders(items, now);
      const current = generation;
      return enqueue(async () => {
        if (current !== generation) return { status: 'superseded' };
        if (!active) throw new Error('没有可用的提醒账号。');
        const scope = active;
        for (const entry of ledger.list(scope)) {
          if (current !== generation) return { status: 'superseded' };
          if (!desired.has(entry.itemId)) await remove(entry);
        }
        for (const reminder of desired.values()) {
          if (current !== generation) return { status: 'superseded' };
          const entry = ledger.reserve(scope, reminder.id);
          await native.schedule({ id: entry.notificationId, at: reminder.at, title: preview ? reminder.title : '星屿', body: preview ? '日程提醒' : '你有一条日程提醒' });
        }
        if (current !== generation) return { status: 'superseded' };
        return { status: 'synced', count: desired.size };
      });
    },
  };
}

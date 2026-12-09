import assert from 'node:assert/strict';
import test from 'node:test';
import { agendaReminderLedgerKey, createAgendaReminderLedger } from '../shared/agenda-reminder-ledger.mjs';

const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const scope = (server, account = 1) => ({ server, account: uuid(account) });
function storage() {
  const data = new Map();
  return { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) };
}

test('同账号和服务器幂等登记，跨账号和服务器编号隔离并可重启恢复', () => {
  const store = storage();
  const ledger = createAgendaReminderLedger(store);
  const a = scope('https://one');
  const b = scope('https://one', 2);
  const c = scope('https://two');
  const first = ledger.reserve(a, uuid(10));
  assert.deepEqual(ledger.reserve(a, uuid(10)), first);
  assert.deepEqual([first.notificationId, ledger.reserve(b, uuid(10)).notificationId, ledger.reserve(c, uuid(10)).notificationId], [-1, -2, -3]);
  const reopened = createAgendaReminderLedger(store);
  assert.deepEqual(reopened.scopes(), [a, b, c]);
  assert.deepEqual(reopened.list(a), [first]);
  assert.equal(reopened.list(b).length, 1);
  assert.equal(reopened.list(c).length, 1);
});

test('释放必须精确匹配所有权和编号，旧编号不再复用', () => {
  const ledger = createAgendaReminderLedger(storage());
  const a = scope('https://one');
  const b = scope('https://one', 2);
  const first = ledger.reserve(a, uuid(10));
  ledger.release(b, uuid(10), first.notificationId);
  ledger.release(a, uuid(10), -2);
  assert.deepEqual(ledger.list(a), [first]);
  ledger.release(a, uuid(10), first.notificationId);
  assert.deepEqual(ledger.list(a), []);
  const second = ledger.reserve(b, uuid(10));
  assert.equal(second.notificationId, -2);
  ledger.release(a, uuid(10), first.notificationId);
  assert.deepEqual(ledger.list(b), [second]);
});

test('存储损坏或写入失败时拒绝登记，不将损坏账本当作空账本', () => {
  const store = storage();
  const ledger = createAgendaReminderLedger(store);
  store.setItem(agendaReminderLedgerKey, '{');
  assert.throws(() => ledger.reserve(scope('https://one'), uuid(10)));
  store.setItem(agendaReminderLedgerKey, JSON.stringify({ version: 1, nextId: -1, entries: [{ scope: scope('https://one'), itemId: uuid(10), notificationId: -1 }] }));
  assert.throws(() => ledger.list(scope('https://one')));
  const unavailable = createAgendaReminderLedger({ getItem: () => null, setItem: () => { throw new Error('full'); } });
  assert.throws(() => unavailable.reserve(scope('https://one'), uuid(10)), /full/);
});

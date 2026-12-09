import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgendaReminderLedger } from '../shared/agenda-reminder-ledger.mjs';
import { createAgendaReminderSync } from '../shared/agenda-reminder-sync.mjs';

const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const account = (n) => ({ server: 'https://server', account: uuid(n) });
const item = (n, fields = {}) => ({ id: uuid(n), kind: 'todo', title: `私密事项 ${n}`, date: '2026-12-08', time: '10:00', done: false, revision: 1, ...fields });
const now = new Date(2026, 11, 8, 9);
function setup() {
  const data = new Map();
  const ledger = createAgendaReminderLedger({ getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) });
  const pending = new Map();
  const native = {
    async schedule(notification) { pending.set(notification.id, notification); },
    async cancel({ id }) { pending.delete(id); },
  };
  return { ledger, pending, native, sync: createAgendaReminderSync({ ledger, native }) };
}

test('同步新增、修改、删除及默认隐私，反复同步使用同一编号', async () => {
  const { ledger, pending, sync } = setup();
  await sync.setScope(account(1));
  assert.deepEqual(await sync.sync([item(10), item(11)], { now }), { status: 'synced', count: 2 });
  const id = ledger.list(account(1))[0].notificationId;
  assert.equal(pending.get(id).title, '星屿');
  await sync.sync([item(10, { time: '11:00', title: '新标题', revision: 2 })], { now, preview: true });
  assert.equal(pending.size, 1);
  assert.equal(pending.get(id).title, '新标题');
  assert.equal(pending.get(id).at, new Date(2026, 11, 8, 11).getTime());
  await sync.sync([item(10, { time: '11:00', title: '新标题', revision: 2 })], { now, preview: true });
  assert.equal(ledger.list(account(1))[0].notificationId, id);
  await sync.sync([], { now });
  assert.equal(pending.size, 0);
  assert.deepEqual(ledger.list(account(1)), []);
});

test('错误数据或无效预览设置不触碰已有提醒', async () => {
  const { ledger, pending, sync } = setup();
  await sync.setScope(account(1));
  await sync.sync([item(10)], { now });
  assert.throws(() => sync.sync([item(10, { time: '25:00' })], { now }));
  assert.throws(() => sync.sync([], { now, preview: 'false' }));
  assert.throws(() => sync.sync([], { now: new Date(NaN) }), /当前时间无效/);
  assert.equal(pending.size, 1);
  assert.equal(ledger.list(account(1)).length, 1);
});

test('调度或取消失败保留登记，重试后收敛', async () => {
  const { ledger, native, pending, sync } = setup();
  await sync.setScope(account(1));
  const schedule = native.schedule;
  native.schedule = async () => { throw new Error('schedule failed'); };
  await assert.rejects(sync.sync([item(10)], { now }), /schedule failed/);
  const id = ledger.list(account(1))[0].notificationId;
  native.schedule = schedule;
  await sync.sync([item(10)], { now });
  assert.ok(pending.has(id));
  const cancel = native.cancel;
  native.cancel = async () => { throw new Error('cancel failed'); };
  await assert.rejects(sync.sync([], { now }), /cancel failed/);
  assert.equal(ledger.list(account(1))[0].notificationId, id);
  native.cancel = cancel;
  await sync.sync([], { now });
  assert.equal(ledger.list(account(1)).length, 0);
  assert.equal(pending.size, 0);
});

test('切换账号和退出时先清理旧提醒，失败时不启用新账号', async () => {
  const { ledger, native, pending, sync } = setup();
  await sync.setScope(account(1));
  await sync.sync([item(10)], { now });
  const cancel = native.cancel;
  native.cancel = async () => { throw new Error('cancel failed'); };
  await assert.rejects(sync.setScope(account(2)), /cancel failed/);
  await assert.rejects(sync.sync([item(11)], { now }), /没有可用/);
  assert.equal(ledger.list(account(1)).length, 1);
  native.cancel = cancel;
  await sync.setScope(account(2));
  assert.equal(pending.size, 0);
  await sync.sync([item(11)], { now });
  await sync.setScope(null);
  assert.equal(pending.size, 0);
  assert.deepEqual(ledger.scopes(), []);
});

test('切换期间等待中的旧账号调度结束后立即清理，不登记剩余事项', async () => {
  const { ledger, native, pending, sync } = setup();
  await sync.setScope(account(1));
  let start;
  let unblock;
  const started = new Promise((resolve) => { start = resolve; });
  const blocked = new Promise((resolve) => { unblock = resolve; });
  const schedule = native.schedule;
  native.schedule = async (notification) => { start(); await blocked; await schedule(notification); };
  const running = sync.sync([item(10), item(11)], { now });
  await started;
  const switching = sync.setScope(account(2));
  unblock();
  assert.deepEqual(await running, { status: 'superseded' });
  await switching;
  assert.deepEqual(ledger.scopes(), []);
  assert.equal(pending.size, 0);
});

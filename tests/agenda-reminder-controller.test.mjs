import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgendaReminderLedger } from '../shared/agenda-reminder-ledger.mjs';
import { createAgendaReminderController } from '../shared/agenda-reminder-controller.mjs';

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const scope = (n) => ({ server: 'https://server', account: id(n) });
const item = (n) => ({ id: id(n), kind: 'todo', title: `事项 ${n}`, date: '2026-12-08', time: '10:00', done: false, revision: 1 });
const now = () => new Date(2026, 11, 8, 9);
function setup() {
  const data = new Map();
  const storage = { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) };
  const ledger = createAgendaReminderLedger(storage);
  const pending = new Map();
  const native = {
    async permissions() { return { display: 'granted', exact: 'denied' }; },
    async requestDisplay() { return 'granted'; },
    async openExactSettings() { return 'granted'; },
    async schedule(value) { pending.set(value.id, value); },
    async cancel({ id }) { pending.delete(id); },
  };
  const make = () => createAgendaReminderController({ storage, ledger, native, now });
  return { storage, ledger, pending, native, make, controller: make() };
}

test('启用、隐藏预览、同步与关闭只影响当前账号', async () => {
  const { controller, pending, ledger } = setup();
  await controller.activate(scope(1), async () => [item(10)], true);
  assert.equal(controller.getSnapshot().status, 'off');
  await controller.setEnabled(true);
  assert.equal(controller.getSnapshot().status, 'synced');
  assert.equal(controller.getSnapshot().exact, 'denied');
  assert.equal([...pending.values()][0].title, '星屿');
  await controller.setPreview(true);
  assert.equal([...pending.values()][0].title, '事项 10');
  await controller.setPreview(false);
  assert.equal([...pending.values()][0].title, '星屿');
  await controller.setEnabled(false);
  assert.equal(controller.getSnapshot().status, 'off');
  assert.deepEqual(ledger.scopes(), []);
  assert.equal(pending.size, 0);
});

test('全局与提醒预览均开启才展示标题，关闭任一开关会重排已有通知', async () => {
  const { controller, pending } = setup();
  const load = async () => [item(10)];
  const title = () => [...pending.values()][0]?.title;
  await controller.activate(scope(1), load, false);
  await controller.setEnabled(true);
  assert.equal(title(), '星屿');
  await controller.setPreview(true);
  assert.equal(title(), '星屿');
  await controller.activate(scope(1), load, true);
  assert.equal(title(), '事项 10');
  await controller.setPreview(false);
  assert.equal(title(), '星屿');
  await controller.setPreview(true);
  assert.equal(title(), '事项 10');
  await controller.activate(scope(1), load, false);
  assert.equal(title(), '星屿');
});

test('全局预览关闭后离线仍先撤销之前的明文通知', async () => {
  const { controller, pending } = setup();
  await controller.activate(scope(1), async () => [item(10)], true);
  await controller.setEnabled(true);
  await controller.setPreview(true);
  assert.equal([...pending.values()][0].title, '事项 10');
  await controller.activate(scope(1), async () => { throw new Error('offline'); }, false);
  assert.equal(pending.size, 0);
  assert.equal(controller.getSnapshot().status, 'failed');
});

test('全局预览关闭但本机设置无法保存时仍尝试撤销明文提醒', async () => {
  const { controller, storage, pending } = setup();
  const load = async () => [item(10)];
  await controller.activate(scope(1), load, true);
  await controller.setEnabled(true);
  await controller.setPreview(true);
  const save = storage.setItem;
  storage.setItem = (key, value) => {
    if (key.startsWith('astral.agenda.reminder.preferences')) throw new Error('storage full');
    save(key, value);
  };
  await assert.rejects(controller.activate(scope(1), load, false), /storage full/);
  assert.equal(pending.size, 0);
  storage.setItem = save;
  await controller.refresh();
  assert.equal([...pending.values()][0].title, '星屿');
});

test('网络错误保留已有登记，空列表与错误数据不混淆', async () => {
  const { controller, pending } = setup();
  let behavior = async () => [item(10)];
  await controller.activate(scope(1), () => behavior());
  await controller.setEnabled(true);
  behavior = async () => { throw new Error('offline'); };
  await controller.refresh();
  assert.equal(controller.getSnapshot().status, 'failed');
  assert.equal(pending.size, 1);
  behavior = async () => [item(10), item(10)];
  await controller.refresh();
  assert.equal(controller.getSnapshot().status, 'failed');
  assert.equal(pending.size, 1);
  behavior = async () => [];
  await controller.refresh();
  assert.equal(controller.getSnapshot().status, 'empty');
  assert.equal(pending.size, 0);
});

test('新控制器恢复账号设置，换号清理旧提醒且保持设置隔离', async () => {
  const { make, controller, pending } = setup();
  await controller.activate(scope(1), async () => [item(10)], true);
  await controller.setEnabled(true);
  await controller.setPreview(true);
  const reopened = make();
  await reopened.activate(scope(1), async () => [item(10)], true);
  assert.equal(reopened.getSnapshot().preview, true);
  await reopened.activate(scope(2), async () => [item(11)]);
  assert.equal(reopened.getSnapshot().enabled, false);
  assert.equal(pending.size, 0);
  await reopened.activate(null);
  assert.equal(reopened.getSnapshot().status, 'off');
});

test('权限被拒时显示拒绝，恢复后可以同步', async () => {
  const { controller, native, pending } = setup();
  let display = 'denied';
  native.permissions = async () => ({ display, exact: 'denied' });
  await controller.activate(scope(1), async () => [item(10)], true);
  await controller.setEnabled(true);
  assert.equal(controller.getSnapshot().status, 'denied');
  assert.equal(pending.size, 0);
  display = 'granted';
  await controller.refresh();
  assert.equal(controller.getSnapshot().status, 'synced');
});

test('退出期间旧账号的网络请求返回不会重新登记', async () => {
  const { controller, pending } = setup();
  let release;
  let started;
  const waiting = new Promise((resolve) => { release = resolve; });
  const begun = new Promise((resolve) => { started = resolve; });
  await controller.activate(scope(1), async () => { started(); await waiting; return [item(10)]; });
  const enable = controller.setEnabled(true);
  await begun;
  await controller.activate(null);
  release();
  await enable;
  assert.equal(pending.size, 0);
  assert.equal(controller.getSnapshot().status, 'off');
});

test('权限弹窗期间切换账号不会启用新账号', async () => {
  const { controller, native } = setup();
  let release;
  let started;
  const waiting = new Promise((resolve) => { release = resolve; });
  const begun = new Promise((resolve) => { started = resolve; });
  native.requestDisplay = async () => { started(); await waiting; return 'granted'; };
  await controller.activate(scope(1), async () => [item(10)], true);
  const enable = controller.setEnabled(true);
  await begun;
  await controller.activate(scope(2), async () => [item(11)]);
  release();
  await enable;
  assert.equal(controller.getSnapshot().enabled, false);
});

test('隐藏详情时清理失败，重启即使离线也先清除旧明文', async () => {
  const { controller, native, make, pending } = setup();
  await controller.activate(scope(1), async () => [item(10)], true);
  await controller.setEnabled(true);
  await controller.setPreview(true);
  assert.equal([...pending.values()][0].title, '事项 10');
  const cancel = native.cancel;
  native.cancel = async () => { throw new Error('cancel failed'); };
  await assert.rejects(controller.setPreview(false), /cancel failed/);
  native.cancel = cancel;
  const reopened = make();
  await reopened.activate(scope(1), async () => { throw new Error('offline'); });
  assert.equal(reopened.getSnapshot().status, 'failed');
  assert.equal(reopened.getSnapshot().preview, false);
  assert.equal(pending.size, 0);
});

test('退出清理失败后仍可在未登录时重试', async () => {
  const { controller, native, pending } = setup();
  await controller.activate(scope(1), async () => [item(10)], true);
  await controller.setEnabled(true);
  const cancel = native.cancel;
  native.cancel = async () => { throw new Error('cancel failed'); };
  await assert.rejects(controller.activate(null), /cancel failed/);
  assert.equal(pending.size, 1);
  await controller.refresh();
  assert.equal(controller.getSnapshot().status, 'failed');
  native.cancel = cancel;
  await controller.refresh();
  assert.equal(pending.size, 0);
  assert.equal(controller.getSnapshot().status, 'off');
});

test('隐私设置无法保存时仍尝试清除明文提醒', async () => {
  const { controller, storage, pending } = setup();
  await controller.activate(scope(1), async () => [item(10)], true);
  await controller.setEnabled(true);
  await controller.setPreview(true);
  const save = storage.setItem;
  storage.setItem = (key, value) => {
    if (key.startsWith('astral.agenda.reminder.preferences')) throw new Error('storage full');
    save(key, value);
  };
  await assert.rejects(controller.setPreview(false), /storage full/);
  assert.equal(pending.size, 0);
  assert.equal(controller.getSnapshot().status, 'failed');
  storage.setItem = save;
  await controller.refresh();
  assert.equal(controller.getSnapshot().preview, false);
  assert.equal([...pending.values()][0].title, '星屿');
});

test('取消失败保留账本，重启后关闭状态会继续清理', async () => {
  const { controller, native, make, pending, ledger } = setup();
  await controller.activate(scope(1), async () => [item(10)], true);
  await controller.setEnabled(true);
  const cancel = native.cancel;
  native.cancel = async () => { throw new Error('cancel failed'); };
  await assert.rejects(controller.setEnabled(false), /cancel failed/);
  assert.equal(ledger.list(scope(1)).length, 1);
  native.cancel = cancel;
  await controller.refresh();
  assert.equal(controller.getSnapshot().status, 'off');
  assert.equal(pending.size, 0);
  const reopened = make();
  await reopened.activate(scope(1), async () => [item(10)], true);
  assert.equal(reopened.getSnapshot().status, 'off');
  assert.equal(pending.size, 0);
});

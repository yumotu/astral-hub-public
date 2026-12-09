import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createAndroidAgendaReminderAdapter } from '../shared/agenda-reminder-android.mjs';
import { createAgendaReminderLedger } from '../shared/agenda-reminder-ledger.mjs';
import { createAgendaReminderSync } from '../shared/agenda-reminder-sync.mjs';

function setup() {
  const calls = [];
  const plugin = {
    async checkPermissions() { calls.push('check'); return { display: 'granted' }; },
    async checkExactNotificationSetting() { return { exact_alarm: 'denied' }; },
    async requestPermissions() { calls.push('request'); return { display: 'granted' }; },
    async changeExactNotificationSetting() { calls.push('settings'); return { exact_alarm: 'granted' }; },
    async createChannel(value) { calls.push(['channel', value]); },
    async listChannels() { return { channels: [{ id: 'astral-tasks', importance: 4 }] }; },
    async schedule(value) { calls.push(['schedule', value]); return { notifications: value.notifications.map(({ id }) => ({ id })) }; },
    async cancel(value) { calls.push(['cancel', value]); },
  };
  return { calls, plugin, adapter: createAndroidAgendaReminderAdapter(plugin, { now: () => 1000 }) };
}
const sample = { id: -1, at: 10000, title: '星屿', body: '你有一条日程提醒' };

test('安卓只声明用户授权的精确闹钟权限', () => {
  const manifest = readFileSync(new URL('../android/app/src/main/AndroidManifest.xml', import.meta.url), 'utf8');
  assert.match(manifest, /android:name="android\.permission\.SCHEDULE_EXACT_ALARM"/);
  assert.doesNotMatch(manifest, /android:name="android\.permission\.USE_EXACT_ALARM"/);
});

test('普通通知与精确闹钟权限分开检查，仅显式调用时申请或打开设置', async () => {
  const { calls, adapter } = setup();
  assert.deepEqual(await adapter.permissions(), { display: 'granted', exact: 'denied' });
  assert.deepEqual(calls, ['check']);
  assert.equal(await adapter.requestDisplay(), 'granted');
  assert.equal(await adapter.openExactSettings(), 'granted');
  assert.deepEqual(calls, ['check', 'request', 'settings']);
});

test('使用精确编号登记和取消，未获精确权限不阻止降级', async () => {
  const { calls, adapter } = setup();
  await adapter.schedule(sample);
  const notification = calls.find((entry) => entry[0] === 'schedule')[1].notifications[0];
  assert.equal(notification.id, -1);
  assert.equal(notification.schedule.at.toISOString(), '1970-01-01T00:00:10.000Z');
  assert.equal(notification.schedule.allowWhileIdle, true);
  assert.equal(notification.title, '星屿');
  assert.equal(notification.channelId, 'astral-tasks');
  await adapter.cancel({ id: -1 });
  assert.deepEqual(calls.at(-1), ['cancel', { notifications: [{ id: -1 }] }]);
});

test('权限被拒、渠道关闭、时间到期或系统未确认时不报告登记成功', async () => {
  const { calls, plugin, adapter } = setup();
  plugin.checkPermissions = async () => ({ display: 'denied' });
  await assert.rejects(adapter.schedule(sample), /通知权限未开启/);
  plugin.checkPermissions = async () => ({ display: 'granted' });
  plugin.listChannels = async () => ({ channels: [{ id: 'astral-tasks', importance: 0 }] });
  await assert.rejects(adapter.schedule(sample), /类别已关闭/);
  plugin.listChannels = async () => ({ channels: [] });
  await assert.rejects(adapter.schedule({ ...sample, at: 1000 }), /时间已过/);
  plugin.schedule = async () => ({ notifications: [] });
  await assert.rejects(adapter.schedule(sample), /没有确认/);
  assert.equal(calls.some((entry) => entry[0] === 'schedule'), false);
  await assert.rejects(adapter.cancel({ id: 1 }));
});

test('准备渠道期间错过提醒时间不会登记过期通知', async () => {
  const { plugin, calls } = setup();
  let clock = 1000;
  plugin.listChannels = async () => { clock = 10000; return { channels: [] }; };
  const adapter = createAndroidAgendaReminderAdapter(plugin, { now: () => clock });
  await assert.rejects(adapter.schedule(sample), /时间已过/);
  assert.equal(calls.some((entry) => entry[0] === 'schedule'), false);
});

test('模拟安卓适配器与同步协调器联动且通知拒绝时保留账本', async () => {
  const { plugin, adapter } = setup();
  const data = new Map();
  const ledger = createAgendaReminderLedger({ getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) });
  const sync = createAgendaReminderSync({ ledger, native: adapter });
  const scope = { server: 'https://server', account: '00000000-0000-4000-8000-000000000001' };
  const item = { id: '00000000-0000-4000-8000-000000000002', kind: 'todo', title: '私密事项', date: '2026-12-08', time: '10:00', done: false, revision: 1 };
  const now = new Date(2026, 11, 8, 9);
  await sync.setScope(scope);
  plugin.checkPermissions = async () => ({ display: 'denied' });
  await assert.rejects(sync.sync([item], { now }), /通知权限未开启/);
  const id = ledger.list(scope)[0].notificationId;
  plugin.checkPermissions = async () => ({ display: 'granted' });
  await sync.sync([item], { now });
  assert.equal(ledger.list(scope)[0].notificationId, id);
  await sync.setScope(null);
  assert.deepEqual(ledger.scopes(), []);
});

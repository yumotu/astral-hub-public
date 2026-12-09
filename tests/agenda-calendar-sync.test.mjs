import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgendaCalendarSync } from '../web/src/agenda-calendar.ts';

const key = (letter) => `00000000-0000-4000-8000-0000000000${letter}${letter}`;
const owner = key('f');
const outsider = key('e');
// Reports are sent in the background, so tests give them a moment to arrive.
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const item = (id, fields = {}) => ({
  id, kind: 'event', title: '产品周会', date: '2026-12-08', time: '10:30', notes: '三号会议室', done: false, revision: 1, ...fields,
});

// A small in-memory account API with the same three routes the app uses.
function account(options = {}) {
  const data = {
    settings: { enabled: false, includeNotes: false, reminderMinutes: null, revision: 0, updatedAt: null },
    items: options.items ?? [],
    reports: [],
    calls: [],
    fail: null,
  };
  const request = async (path, body, method = 'GET') => {
    data.calls.push(method + ' ' + path);
    if (data.fail === path) throw new Error('网络不通');
    if (path === '/superagent/agenda') return { items: data.items };
    if (path.endsWith('/report')) { data.reports.push(body); return { lastSync: body }; }
    if (method === 'PATCH') {
      if (body.revision !== data.settings.revision) throw Object.assign(new Error('同步设置已更新，请重新读取。'), { status: 409 });
      data.settings = { ...data.settings, ...body, revision: body.revision + 1, updatedAt: 'now' };
    }
    return { settings: data.settings, lastSync: null };
  };
  return { data, request };
}

// An in-memory stand-in for the phone: its calendar, the permission prompt and local storage.
function phone({ granted = true, answer = true } = {}) {
  const events = new Map();
  const store = new Map();
  const calls = [];
  const access = { granted, answer };
  let next = 1;
  const native = {
    status: async () => { calls.push('status'); return { granted: access.granted, calendars: granted || access.answer ? [{ id: '1', name: '手机本地日历', local: true }] : [] }; },
    requestPermission: async () => { calls.push('requestPermission'); access.granted = access.answer; return { granted: access.answer }; },
    existing: async ({ ids }) => ({ ids: ids.filter((id) => events.has(id)) }),
    insert: async ({ event }) => { calls.push('insert'); const id = String(next++); events.set(id, event); return { id }; },
    update: async ({ eventId, event }) => { calls.push('update'); events.set(eventId, event); },
    remove: async ({ ids }) => { calls.push('remove'); for (const id of ids) events.delete(id); },
    openAppSettings: async () => { calls.push('openAppSettings'); },
    openEditor: async ({ event }) => { calls.push('openEditor'); events.set(String(next++), event); return { saved: true }; },
  };
  const storage = {
    getItem: (name) => store.get(name) ?? null,
    setItem: (name, value) => { store.set(name, value); },
    removeItem: (name) => { store.delete(name); },
  };
  return { events, store, calls, native, storage, access };
}

function setup(options = {}, deviceOptions = {}) {
  const server = account(options);
  const device = phone(deviceOptions);
  const sync = createAgendaCalendarSync({ native: device.native, request: server.request, storage: device.storage });
  sync.use(owner);
  return { server, device, sync };
}

test('a new account starts with sync off and nothing is written to the phone', async () => {
  const { server, device, sync } = setup({ items: [item(key('a'))] });
  const first = sync.getSnapshot();
  assert.equal(first.status, 'never');
  assert.equal(sync.getSnapshot(), first, 'the snapshot keeps its identity until something changes');
  assert.equal((await sync.sync()).status, 'off');
  assert.equal(sync.getSnapshot().status, 'never');
  assert.deepEqual(device.calls, []);
  assert.deepEqual(server.data.calls, ['GET /superagent/agenda/calendar-sync']);
  assert.deepEqual(server.data.reports, [], 'a phone that is not syncing reports nothing');
});

test('turning sync on from the account asks for permission once, writes every dated item and reports the result', async () => {
  const { server, device, sync } = setup({ items: [item(key('a')), item(key('b'), { date: null })] }, { granted: false });
  await server.request('/superagent/agenda/calendar-sync', { revision: 0, enabled: true }, 'PATCH');
  const result = await sync.sync();
  assert.equal(result.status, 'synced');
  assert.deepEqual(result.notices, ['已写入手机日历 1 项']);
  assert.equal(device.events.size, 1);
  assert.equal(device.calls.filter((call) => call === 'requestPermission').length, 1, 'the prompt is shown once on its own');
  assert.equal(sync.getSnapshot().status, 'synced');
  assert.equal(sync.getSnapshot().count, 1);
  await settle();
  assert.deepEqual(server.data.reports, [{ status: 'synced', count: 1 }]);
  await sync.sync();
  assert.deepEqual(device.calls.filter((call) => call === 'requestPermission').length, 1);
  assert.equal(device.events.get([...device.events.keys()][0]).notes, '', 'notes stay off unless asked for');
});

test('starting from the app: a refused permission leaves sync off and is reported, allowing it starts syncing', async () => {
  const { sync, device } = setup({}, { granted: false, answer: false });
  assert.equal(await sync.requestPermission(), false);
  assert.equal(sync.getSnapshot().status, 'denied');
  assert.equal(device.storage.getItem('astral.agenda.calendar.v1:' + owner) !== null, true, 'the refusal is remembered on the phone');
  device.access.answer = true;
  assert.equal(await sync.requestPermission(), true);
  assert.equal(sync.getSnapshot().status, 'never');
  const result = await sync.enable();
  assert.equal(result.status, 'synced');
  assert.equal(sync.getSnapshot().settings.enabled, true);
  assert.equal(sync.getSnapshot().calendarId, '1', 'the shared rules pick the local calendar until the person chooses another');
});

test('a settings change in the account is picked up without any action on the phone', async () => {
  const { server, device, sync } = setup({ items: [item(key('a'))] });
  await sync.enable();
  await server.request('/superagent/agenda/calendar-sync', { revision: 1, includeNotes: true }, 'PATCH');
  const changed = await sync.sync();
  assert.deepEqual(changed.notices, ['手机日历已更新']);
  assert.equal([...device.events.values()][0].notes, '三号会议室');
  await server.request('/superagent/agenda/calendar-sync', { revision: 2, enabled: false }, 'PATCH');
  const turnedOff = await sync.sync();
  assert.deepEqual(turnedOff.notices, ['已从手机日历删除 1 项']);
  assert.equal(device.events.size, 0);
  assert.equal(sync.getSnapshot().status, 'off');
  await settle();
  assert.deepEqual(server.data.reports.at(-1), { status: 'synced', count: 1 }, 'nothing is reported once sync is off; the last report stays as it was');
});

test('events left by an account that signed out are removed the next time any account syncs', async () => {
  const { server, device, sync } = setup({ items: [item(key('a'))] });
  await sync.enable();
  assert.equal(device.events.size, 1);
  // The account API answers for whoever is signed in; this account has its own settings.
  server.data.settings = { enabled: false, includeNotes: false, reminderMinutes: null, revision: 0, updatedAt: null };
  sync.use(outsider);
  assert.equal(sync.getSnapshot().status, 'never');
  assert.equal(sync.getSnapshot().count, 0, 'another account never sees the first account events');
  assert.equal(device.events.size, 1, 'the events wait until the first account is known to be gone');
  await sync.sync();
  assert.equal(device.events.size, 0);
  assert.equal(device.storage.getItem('astral.agenda.calendar.v1:' + owner), null);
});

test('signing out removes the events at once, and clearing them from settings leaves the agenda alone', async () => {
  const { server, device, sync } = setup({ items: [item(key('a'))] });
  await sync.enable();
  await sync.clearEvents();
  assert.equal(device.events.size, 0);
  assert.equal(server.data.items.length, 1);
  assert.equal(sync.getSnapshot().status, 'synced', 'clearing alone does not turn sync off; the settings sheet turns it off');
  assert.deepEqual((await sync.sync()).notices, ['已写入手机日历 1 项']);
  await sync.forget();
  assert.equal(device.events.size, 0);
  assert.equal(device.storage.getItem('astral.agenda.calendar.v1:' + owner), null);
  assert.deepEqual(JSON.parse(device.storage.getItem('astral.agenda.calendar.v1:accounts') ?? '[]'), []);
});

test('a failed request is shown as a failure and is not reported; the next attempt completes the sync', async () => {
  const { server, device, sync } = setup({ items: [item(key('a'))] });
  server.data.fail = '/superagent/agenda';
  await server.request('/superagent/agenda/calendar-sync', { revision: 0, enabled: true }, 'PATCH');
  assert.deepEqual(await sync.sync(), null);
  assert.equal(sync.getSnapshot().status, 'failed');
  assert.deepEqual(device.calls, []);
  await settle();
  assert.deepEqual(server.data.reports, []);
  server.data.fail = null;
  assert.equal((await sync.sync()).status, 'synced');
  assert.equal(sync.getSnapshot().status, 'synced');
});

test('settings that do not make sense stop the phone from writing anything', async () => {
  const { device, sync } = setup({ items: [item(key('a'))] });
  const broken = await createAgendaCalendarSync({
    native: device.native, storage: device.storage,
    request: async () => ({ settings: { enabled: 'yes', includeNotes: false, reminderMinutes: null, revision: 1 } }),
  });
  broken.use(owner);
  assert.equal(await broken.sync(), null);
  assert.equal(broken.getSnapshot().status, 'failed');
  assert.deepEqual(device.calls, []);
});

test('when the phone cannot be written to directly, each item can be handed to the calendar editor instead', async () => {
  const { sync, device } = setup({ items: [item(key('a'))] });
  await sync.enable();
  await sync.setFallback(true);
  assert.equal(sync.getSnapshot().status, 'fallback');
  assert.equal(await sync.addToCalendar(item(key('b'))), true);
  assert.equal(await sync.addToCalendar(item(key('c'), { date: null })), false, 'an item without a date has no place in the calendar');
  assert.deepEqual(sync.getSnapshot().manual, [key('b')]);
  assert.equal(device.calls.filter((call) => call === 'openEditor').length, 1);
  await sync.setFallback(false);
  assert.equal(sync.getSnapshot().status, 'synced', 'automatic sync takes over again');
});

test('two syncs started at the same time share one run', async () => {
  const { server, device, sync } = setup({ items: [item(key('a')), item(key('b'))] });
  await server.request('/superagent/agenda/calendar-sync', { revision: 0, enabled: true }, 'PATCH');
  const [first, second] = await Promise.all([sync.sync(), sync.sync()]);
  assert.equal(first, second);
  assert.equal(device.calls.filter((call) => call === 'insert').length, 2, 'each item is written once');
  assert.equal(device.events.size, 2);
});

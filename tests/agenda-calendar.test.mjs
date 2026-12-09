import assert from 'node:assert/strict';
import test from 'node:test';
import {
  agendaCalendarEvents,
  agendaCalendarNotices,
  agendaCalendarSyncedWord,
  agendaCalendarWindow,
  parseAgendaCalendarState,
  planAgendaCalendarSync,
  runAgendaCalendarSync,
} from '../shared/agenda-calendar.mjs';

const now = Date.parse('2026-12-07T02:00:00.000Z');
const on = { enabled: true, includeNotes: false, reminderMinutes: null, revision: 3 };
const key = (letter) => `00000000-0000-4000-8000-0000000000${letter}${letter}`;
const item = (id, fields = {}) => ({
  id, kind: 'event', title: '产品周会', date: '2026-12-07', time: '10:30', notes: '三号会议室', done: false, revision: 1, ...fields,
});
// An in-memory stand-in for the phone calendar.
function phone({ granted = true, answer = granted, calendars = [{ id: '1', name: '手机本地日历', local: true }], fail } = {}) {
  const events = new Map();
  const calls = [];
  const settings = { fail };
  let next = 1;
  const native = {
    status: async () => { calls.push('status'); return { granted, calendars }; },
    requestPermission: async () => { calls.push('requestPermission'); return { granted: answer }; },
    existing: async ({ ids }) => { calls.push('existing'); return { ids: ids.filter((id) => events.has(id)) }; },
    insert: async ({ calendarId, event }) => {
      calls.push('insert');
      if (settings.fail === 'insert') throw Object.assign(new Error('系统拒绝了写入'), { code: 'unsupported' });
      const id = String(next++);
      events.set(id, { ...event, calendarId });
      return { id };
    },
    update: async ({ eventId, event }) => { calls.push('update'); if (settings.fail === 'update') throw new Error('写入中断'); events.set(eventId, event); },
    remove: async ({ ids }) => { calls.push('remove'); if (settings.fail === 'remove') throw new Error('删除中断'); for (const id of ids) events.delete(id); },
  };
  return { events, calls, native, settings };
}
const run = (device, items, state, settings = on) =>
  runAgendaCalendarSync({ settings, items, state, native: device.native, now });

test('only dated, unfinished items inside the window become calendar events', () => {
  assert.deepEqual(agendaCalendarWindow(new Date(now)), { from: '2026-11-07', to: '2027-06-05' });
  const items = [
    item(key('a'), { time: '10:30' }),
    item(key('b'), { kind: 'todo', time: null }),
    item(key('c'), { date: null }),
    item(key('d'), { date: '2026-11-06' }),
    item(key('e'), { date: '2026-11-07' }),
    item(key('f'), { date: '2027-06-05' }),
    item(key('g'), { date: '2027-06-06' }),
    item(key('h'), { done: true, kind: 'todo' }),
    { ...item(key('i')), id: 'not-an-id' },
    item(key('j'), { time: '25:00' }),
  ];
  const events = agendaCalendarEvents(items, { ...on, includeNotes: true, reminderMinutes: 10 }, new Date(now));
  assert.deepEqual([...events.keys()], [key('a'), key('b'), key('e'), key('f')]);
  const timed = events.get(key('a'));
  assert.equal(timed.allDay, false);
  assert.equal(new Date(timed.begin).getHours(), 10);
  assert.equal(timed.end - timed.begin, 3_600_000, 'a timed item lasts one hour');
  assert.equal(timed.notes, '三号会议室');
  assert.equal(timed.reminderMinutes, 10);
  const allDay = events.get(key('b'));
  assert.equal(allDay.allDay, true);
  assert.equal(allDay.end - allDay.begin, 86_400_000);
  assert.equal(new Date(allDay.begin).getUTCHours(), 0);
  const quiet = agendaCalendarEvents(items, on, new Date(now)).get(key('a'));
  assert.equal(quiet.notes, '', 'notes stay off the phone unless the account asks for them');
  assert.notEqual(quiet.fingerprint, timed.fingerprint, 'a settings change is seen as a change to every event');
});

test('the plan adds new items, updates changed ones, drops finished ones and respects a deletion made in the calendar app', () => {
  const desired = new Map([['a', { key: 'a', fingerprint: '1' }], ['b', { key: 'b', fingerprint: '1' }], ['c', { key: 'c', fingerprint: '2' }]]);
  const state = { mapping: { a: { eventId: '10', fingerprint: '1' }, b: { eventId: '11', fingerprint: '0' }, gone: { eventId: '12', fingerprint: '1' }, lost: { eventId: '13', fingerprint: '1' } }, hidden: { c: '1' } };
  const plan = planAgendaCalendarSync(desired, state, ['10', '11', '12']);
  assert.deepEqual(plan.insert, [{ key: 'c', event: desired.get('c') }], 'an item that changed after being deleted on the phone is written again');
  assert.deepEqual(plan.update, [{ key: 'b', eventId: '11', event: desired.get('b') }]);
  assert.deepEqual(plan.remove, ['12'], 'an item that left the agenda is removed; an event that is already gone is not listed');
  assert.deepEqual(plan.mapping, { a: { eventId: '10', fingerprint: '1' }, b: { eventId: '11', fingerprint: '0' } }, 'the plan still describes what the phone holds, not what it should hold');
  assert.deepEqual(plan.hidden, {}, 'an item that left the agenda and whose event is already gone leaves no record');
  const stillHidden = new Map([['c', { key: 'c', fingerprint: '1' }]]);
  assert.deepEqual(planAgendaCalendarSync(stillHidden, state, []).insert, [], 'an unchanged item stays deleted');
  assert.deepEqual(agendaCalendarNotices({ inserted: 8, updated: 0, removed: 2 }), ['已写入手机日历 8 项', '已从手机日历删除 2 项']);
  assert.deepEqual(agendaCalendarNotices({ inserted: 0, updated: 0, removed: 0 }), []);
});

test('the first sync writes everything, a repeated sync changes nothing and later edits follow the agenda', async () => {
  const device = phone();
  const timed = item(key('a'));
  const allDay = item(key('b'), { kind: 'todo', time: null });
  const undated = item(key('c'), { date: null });
  const first = await run(device, [timed, allDay, undated], null);
  assert.equal(first.status, 'synced');
  assert.equal(first.count, 2);
  assert.deepEqual(first.notices, ['已写入手机日历 2 项']);
  assert.equal(device.events.size, 2);
  assert.equal(first.state.calendarId, '1');

  device.calls.length = 0;
  const again = await run(device, [timed, allDay, undated], first.state);
  assert.equal(again.status, 'synced');
  assert.deepEqual(again.notices, []);
  assert.deepEqual(device.calls, ['status', 'existing'], 'a quiet run only looks at what the phone has');

  const rescheduled = item(key('a'), { time: '15:00', revision: 2 });
  const edited = await run(device, [rescheduled, allDay, undated], again.state);
  assert.deepEqual(edited.notices, ['手机日历已更新']);
  assert.equal(new Date(device.events.get(edited.state.mapping[key('a')].eventId).begin).getHours(), 15);
  assert.equal(device.events.size, 2);

  const finished = await run(device, [rescheduled, { ...allDay, done: true }, undated], edited.state);
  assert.deepEqual(finished.notices, ['已从手机日历删除 1 项']);
  assert.equal(device.events.size, 1);
  const removed = await run(device, [], finished.state);
  assert.equal(removed.count, 0);
  assert.equal(device.events.size, 0);
});

test('an event the user deleted in the calendar app is not written back until the item changes', async () => {
  const device = phone();
  const first = await run(device, [item(key('a')), item(key('b'))], null);
  device.events.delete(first.state.mapping[key('b')].eventId);
  const afterDeletion = await run(device, [item(key('a')), item(key('b'))], first.state);
  assert.equal(afterDeletion.status, 'synced');
  assert.deepEqual(afterDeletion.notices, [], 'the deletion is accepted silently');
  assert.equal(device.events.size, 1);
  assert.deepEqual(afterDeletion.state.hidden, { [key('b')]: JSON.stringify([1, '', null]) });
  const stillGone = await run(device, [item(key('a')), item(key('b'))], afterDeletion.state);
  assert.equal(device.events.size, 1);
  assert.equal(stillGone.count, 1);
  const changed = await run(device, [item(key('a')), item(key('b'), { title: '产品周会（改期）', revision: 2 })], afterDeletion.state);
  assert.deepEqual(changed.notices, ['已写入手机日历 1 项']);
  assert.equal(device.events.size, 2);
  assert.deepEqual(changed.state.hidden, {});
});

test('sync that is off removes what was written, and sync that was never on touches nothing', async () => {
  const device = phone();
  const first = await run(device, [item(key('a')), item(key('b'))], null);
  device.calls.length = 0;
  const off = await run(device, [item(key('a')), item(key('b'))], first.state, { ...on, enabled: false, revision: 4 });
  assert.equal(off.status, 'off');
  assert.deepEqual(off.notices, ['已从手机日历删除 2 项']);
  assert.equal(device.events.size, 0);
  assert.deepEqual(device.calls, ['remove']);
  assert.deepEqual(off.state.mapping, {});
  const untouched = await run(phone(), [item(key('a'))], null, { ...on, enabled: false });
  assert.deepEqual(untouched.notices, []);
  const broken = await run(phone(), [item(key('a'))], null, { enabled: 'yes' });
  assert.equal(broken.status, 'off', 'settings that do not make sense stop syncing instead of guessing');
});

test('permission is asked for once, a refusal is reported and a phone without a usable calendar is reported too', async () => {
  const refused = phone({ granted: false, answer: false });
  const first = await run(refused, [item(key('a'))], null);
  assert.equal(first.status, 'denied');
  assert.equal(first.state.prompted, true);
  assert.equal(first.state.denied, true);
  const second = await run(refused, [item(key('a'))], first.state);
  assert.equal(second.status, 'denied');
  assert.equal(refused.calls.filter((call) => call === 'requestPermission').length, 1, 'the person is not asked again and again');
  const asked = phone({ granted: false, answer: true });
  const allowed = await run(asked, [item(key('a'))], null);
  assert.equal(allowed.status, 'synced', 'asking once and being allowed continues into the sync');
  assert.equal(asked.calls.filter((call) => call === 'requestPermission').length, 1);

  const empty = phone({ calendars: [] });
  const unsupported = await run(empty, [item(key('a'))], null);
  assert.equal(unsupported.status, 'unsupported');
  assert.deepEqual(empty.calls, ['status']);
  const remembered = await run(phone({ calendars: [{ id: '2', name: '工作日程', local: false }] }), [item(key('a'))], null);
  assert.equal(remembered.state.calendarId, '2', 'without a local calendar the first writable one is used');
  const preferred = await run(phone({ calendars: [{ id: '2', name: '工作日程', local: false }, { id: '3', name: '手机本地日历', local: true }] }), [item(key('a'))], null);
  assert.equal(preferred.state.calendarId, '3');
});

test('a failed write keeps what was already written so the next run continues instead of duplicating', async () => {
  const failing = phone({ fail: 'update' });
  const items = [item(key('a')), item(key('b'))];
  const first = await run(failing, items, null);
  const failed = await run(failing, [item(key('a'), { revision: 2 }), items[1]], first.state);
  assert.equal(failed.status, 'failed');
  assert.deepEqual(failed.notices, []);
  assert.equal(failed.count, 2);
  assert.deepEqual(failed.state.mapping, first.state.mapping);
  const blocked = phone({ fail: 'insert' });
  const refused = await run(blocked, items, null);
  assert.equal(refused.status, 'unsupported');
  assert.equal(refused.count, 0);
  assert.deepEqual(refused.notices, []);
  const resumed = await run(phone(), items, refused.state);
  assert.equal(resumed.status, 'synced');
  assert.equal(resumed.count, 2);

  const unfinished = phone({ fail: 'remove' });
  const before = await run(unfinished, items, null);
  const failedRemoval = await run(unfinished, [items[0]], before.state);
  assert.equal(failedRemoval.status, 'failed');
  assert.deepEqual(failedRemoval.state.mapping, before.state.mapping, 'an event that could not be deleted stays on record');
  unfinished.settings.fail = null;
  const retried = await run(unfinished, [items[0]], failedRemoval.state);
  assert.deepEqual(retried.notices, ['已从手机日历删除 1 项']);
  assert.equal(retried.count, 1);
});

test('choosing another calendar moves the events that were already written', async () => {
  const calendars = [{ id: '1', name: '手机本地日历', local: true }, { id: '2', name: '工作日程', local: false }];
  const device = phone({ calendars });
  const items = [item(key('a')), item(key('b'))];
  const first = await run(device, items, null);
  assert.equal(first.state.calendarId, '1');
  const moved = await run(device, items, { ...first.state, calendarId: '2' });
  assert.equal(moved.status, 'synced');
  assert.deepEqual(moved.notices, ['已从手机日历删除 2 项', '已写入手机日历 2 项']);
  assert.equal(moved.count, 2);
  assert.deepEqual([...device.events.values()].map((event) => event.calendarId), ['2', '2']);
  assert.ok(Object.values(moved.state.mapping).every((entry) => device.events.has(entry.eventId)));

  const stuck = phone({ calendars });
  const before = await run(stuck, items, null);
  stuck.settings.fail = 'remove';
  const failedMove = await run(stuck, items, { ...before.state, calendarId: '2' });
  assert.equal(failedMove.status, 'failed');
  assert.deepEqual(failedMove.state.mapping, before.state.mapping, 'the events still in the first calendar stay on record');
  assert.equal(stuck.events.size, 2);
  assert.equal(stuck.calls.filter((call) => call === 'insert').length, 2, 'nothing is written into the second calendar yet');
  stuck.settings.fail = null;
  const retried = await run(stuck, items, failedMove.state);
  assert.deepEqual([...stuck.events.values()].map((event) => event.calendarId), ['2', '2']);
});

test('jumping to the calendar app instead of writing pauses automatic sync, and damaged saved state starts over safely', async () => {
  const device = phone();
  const first = await run(device, [item(key('a'))], null);
  const paused = await run(device, [item(key('a')), item(key('b'))], { ...first.state, fallback: true });
  assert.equal(paused.status, 'fallback');
  assert.equal(device.events.size, 1, 'nothing else is written while the fallback is in use');
  assert.equal(parseAgendaCalendarState({ version: 1, mapping: { a: { eventId: '1' } } }), null);
  assert.equal(parseAgendaCalendarState('[]'), null);
  assert.equal(parseAgendaCalendarState(null), null);
  assert.equal(parseAgendaCalendarState({ version: 2 }), null);
  assert.equal(parseAgendaCalendarState({ version: 1, calendarId: null, mapping: {}, hidden: {} })?.denied, false, 'missing flags default to off');
  const fresh = await run(device, [item(key('c'), { date: '2026-12-08' })], { version: 1, mapping: 'tampered' });
  assert.equal(fresh.status, 'synced');
  assert.equal(fresh.count, 1);
  assert.equal(fresh.state.syncedAt, now);
});

test('the sync time is described briefly', () => {
  assert.equal(agendaCalendarSyncedWord(null, now), '');
  assert.equal(agendaCalendarSyncedWord(now + 1000, now), '');
  assert.equal(agendaCalendarSyncedWord(now, now + 20_000), '刚刚');
  assert.equal(agendaCalendarSyncedWord(now, now + 5 * 60_000), '5 分钟前');
  const local = new Date(now);
  const expected = `${String(local.getHours()).padStart(2, '0')}:${String(local.getMinutes()).padStart(2, '0')}`;
  assert.equal(agendaCalendarSyncedWord(now, now + 3 * 3_600_000), expected);
});

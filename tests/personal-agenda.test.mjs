import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { ZodError } from 'zod';
import { createPersonalAgenda } from '../server/personal-agenda.mjs';
import { agendaCapacity, isAgendaCapacityError } from '../shared/agenda-capacity.mjs';

function fixture(t) {
  const db = new DatabaseSync(':memory:');
  const agenda = createPersonalAgenda(db, { now: () => Date.parse('2026-11-30T01:00:00.000Z') });
  t.after(() => db.close());
  return { agenda, owner: randomUUID(), other: randomUUID() };
}

function add(agenda, owner, title, fields = {}) {
  return agenda.create(owner, { id: randomUUID(), kind: 'todo', title, ...fields });
}

test('capacity rejection is distinguishable from a replay, archive or reused ID, and does not consume the draft ID', async t => {
  const { agenda, owner, other } = fixture(t);
  const original = { id: randomUUID(), kind: 'todo', title: '第一条' };
  const first = agenda.create(owner, original);
  for (let i = 1; i < 500; i++) add(agenda, owner, '已有事项 ' + i);
  const next = { id: randomUUID(), kind: 'todo', title: '暂存后提交' };
  const url = new URL('http://localhost/api/superagent/agenda');
  const response = [];
  await agenda.handle({ method: 'POST' }, url, (status, body) => response.push({ status, body }),
    { id: owner }, async () => next);
  assert.deepEqual(response, [{ status: 409, body: agendaCapacity }]);
  assert.throws(() => agenda.create(owner, next), isAgendaCapacityError);
  assert.ok(isAgendaCapacityError({ status: 409, message: agendaCapacity.error }));
  assert.ok(!isAgendaCapacityError({ status: 503, message: agendaCapacity.error }));
  assert.ok(!isAgendaCapacityError({ status: 409, code: 'OTHER', message: agendaCapacity.error }));
  assert.equal(agenda.create(other, next).id, next.id);
  assert.deepEqual(agenda.create(owner, original), first);
  const conflict = err => err.status === 409 && !isAgendaCapacityError(err);
  assert.throws(() => agenda.create(owner, { ...original, title: '不同内容' }), conflict);
  agenda.archive(owner, first.id, { revision: first.revision });
  assert.throws(() => agenda.create(owner, original), conflict);
  assert.equal(agenda.list(owner).length, 499);
  assert.deepEqual(agenda.create(owner, next), agenda.create(owner, next));
  assert.equal(agenda.list(owner).length, 500);
});

test('archived creation lookup checks owner and original content without restoring or changing any item', async (t) => {
  const { agenda, owner, other } = fixture(t);
  const input = { id: randomUUID(), title: '提醒', kind: 'event', date: '2099-12-09', time: '17:00', notes: '原文' };
  const lookup = async (actor, body) => {
    let result;
    await agenda.handle({ method: 'POST' }, new URL('http://localhost/api/superagent/agenda/creation-receipt'),
      (status, json) => { result = { status, json }; }, { id: actor }, async () => body);
    return result;
  };
  await assert.rejects(lookup(owner, input), { status: 409 });
  const item = agenda.create(owner, input);
  await assert.rejects(lookup(owner, input), { status: 409 });
  const edited = agenda.update(owner, input.id, { revision: item.revision, title: '后来修改' });
  const revision = { revision: edited.revision };
  const archived = agenda.archive(owner, input.id, revision);
  assert.throws(() => agenda.create(owner, input), { status: 409 });
  await assert.rejects(lookup(other, input), { status: 409 });
  await assert.rejects(lookup(owner, { ...input, title: edited.title }), { status: 409 });
  for (let n = 0; n < 2; n++) {
    assert.deepEqual(await lookup(owner, input), {
      status: 200, json: { receipt: { id: input.id, status: 'archived' } },
    });
  }
  assert.deepEqual(agenda.archive(owner, input.id, revision), archived);
  assert.deepEqual(agenda.list(owner), []);
});

test('calendar and todo views retain the same account item through scheduling, completion and archive', (t) => {
  const { agenda, owner, other } = fixture(t);
  const credentials = { id: randomUUID(), title: '  整理材料  ', kind: 'todo' };
  const initial = agenda.create(owner, credentials);
  assert.equal(initial.title, '整理材料');
  assert.equal(initial.date, null);
  assert.equal(initial.done, false);
  assert.deepEqual(agenda.create(owner, credentials), initial);
  assert.throws(() => agenda.create(owner, { ...credentials, title: '替换内容' }), { status: 409 });
  assert.deepEqual(agenda.list(other), []);
  assert.throws(() => agenda.update(other, initial.id, { revision: 1, done: true }), { status: 404 });
  assert.throws(() => agenda.archive(other, initial.id, { revision: 1 }), { status: 404 });
  assert.equal(agenda.create(other, { ...credentials, title: '另一账号事项' }).id, initial.id);

  const changed = agenda.update(owner, initial.id, { revision: 1, date: '2026-12-01', time: '09:30' });
  assert.deepEqual(agenda.create(owner, credentials), changed, 'an uncertain create retry does not rewind a later edit');
  const range = { from: '2026-11-30', to: '2026-12-03' };
  assert.deepEqual(agenda.list(owner, range), [changed]);
  assert.deepEqual(agenda.list(owner), [changed]);
  const done = agenda.update(owner, changed.id, { revision: changed.revision, done: true });
  assert.equal(agenda.list(owner, range)[0].done, true);
  assert.equal(agenda.list(owner)[0].revision, done.revision);
  assert.throws(() => agenda.archive(owner, done.id, { revision: changed.revision }), { status: 409 });

  const undated = agenda.update(owner, done.id, { revision: done.revision, date: null });
  assert.equal(undated.time, null, 'removing the date also clears the time');
  const archived = agenda.archive(owner, undated.id, { revision: undated.revision });
  assert.deepEqual(agenda.archive(owner, undated.id, { revision: undated.revision }), archived);
  assert.deepEqual(agenda.list(owner), []);
  assert.equal(agenda.list(other)[0].title, '另一账号事项');
  assert.throws(() => agenda.create(owner, credentials), { status: 409 });
  assert.throws(() => agenda.update(owner, archived.id, { revision: archived.revision, done: false }), { status: 404 });
});

test('agenda validates local calendar dates, clock times and inclusive cross-month range', (t) => {
  const { agenda, owner } = fixture(t);
  assert.throws(() => add(agenda, owner, '无日期日程', { kind: 'event' }), ZodError);
  assert.throws(() => add(agenda, owner, '不存在的平年闰日', { date: '2026-02-29' }), ZodError);
  assert.throws(() => add(agenda, owner, '不存在的日期', { date: '2026-11-31' }), ZodError);
  assert.throws(() => add(agenda, owner, '零年', { date: '0000-02-28' }), ZodError);
  assert.throws(() => add(agenda, owner, '日期缺位', { date: '2028-2-29' }), ZodError);
  assert.throws(() => add(agenda, owner, '时钟越界', { date: '2026-11-30', time: '24:00' }), ZodError);
  assert.throws(() => add(agenda, owner, '仅时间', { time: '09:00' }), ZodError);
  const leap = add(agenda, owner, '闰日有效', { kind: 'event', date: '2028-02-29', time: '00:00' });
  assert.throws(() => agenda.update(owner, leap.id, { revision: 1, date: null }), { status: 400 });
  assert.throws(() => agenda.update(owner, leap.id, { revision: 1, done: true }), { status: 400 });
  assert.throws(() => agenda.list(owner, { from: '2026-12-01' }), ZodError);
  assert.throws(() => agenda.list(owner, { from: '2026-12-02', to: '2026-12-01' }), ZodError);
  assert.throws(() => agenda.list(owner, { from: '2027-01-01', to: '2027-04-04' }), ZodError);
  assert.deepEqual(agenda.list(owner, { from: '2027-01-01', to: '2027-04-03' }), []);
  const start = add(agenda, owner, '11 月末', { kind: 'event', date: '2026-11-30' });
  const end = add(agenda, owner, '12 月初', { date: '2026-12-02' });
  const undated = add(agenda, owner, '待排日期');
  add(agenda, owner, '范围外日期', { date: '2026-12-03' });
  assert.deepEqual(agenda.list(owner, { from: '2026-11-30', to: '2026-12-02' }), [start, end, undated]);
});

test('briefing keeps current events and open todos when there is a large overdue backlog', (t) => {
  const { agenda, owner, other } = fixture(t);
  for (let day = 1; day <= 19; day++)
    add(agenda, owner, `旧待办 ${day}`, { date: `2026-11-${String(day).padStart(2, '0')}` });
  const today = add(agenda, owner, '当日安排', { kind: 'event', date: '2026-11-30', time: '09:00' });
  const tomorrow = add(agenda, owner, '次日待办', { date: '2026-12-01' });
  const unscheduled = add(agenda, owner, '未排期事项');
  add(agenda, owner, '过去日历', { kind: 'event', date: '2026-11-29' });
  add(agenda, owner, '未来范围外', { date: '2026-12-02' });
  add(agenda, other, '另一账号', { kind: 'event', date: '2026-11-30' });
  const done = add(agenda, owner, '已完成事项', { date: '2026-11-30' });
  agenda.update(owner, done.id, { revision: 1, done: true });

  const briefing = agenda.briefItems(owner, '2026-11-30', '2026-12-01');
  assert.equal(briefing.length, 13);
  assert.equal(briefing[0].date, '2026-11-10');
  assert.deepEqual(briefing.slice(-3), [today, tomorrow, unscheduled]);
  assert.equal(agenda.briefItems(other, '2026-11-30', '2026-12-01')[0].title, '另一账号');
});

test('HTTP route requires an independent account and persisted items remain isolated after reopen', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'astral-personal-agenda-'));
  const path = join(dir, 'agenda.sqlite');
  let db = new DatabaseSync(path);
  let agenda = createPersonalAgenda(db);
  t.after(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });
  const actor = { id: randomUUID() };
  const other = { id: randomUUID() };
  const base = '/api/superagent/agenda';
  async function req(pathname, method = 'GET', input, active = actor) {
    let response;
    const handled = await agenda.handle(
      { method }, new URL(`http://example.test${pathname}`),
      (status, output) => { response = { status, ...output }; }, active,
      (_req, limits) => { assert.equal(limits.maxBytes, 12_000); return input; },
    );
    return handled ? response : null;
  }
  assert.equal(await req('/api/superagent/tasks'), null);
  await assert.rejects(req(base, 'GET', undefined, null), { status: 401 });
  const id = randomUUID();
  const created = await req(base, 'POST', { id, kind: 'todo', title: '同步日程', date: '2026-12-02' });
  assert.equal(created.status, 201);
  assert.deepEqual((await req(base + '?from=2026-12-01&to=2026-12-03')).items, [created.item]);
  assert.deepEqual((await req(base, 'GET', undefined, other)).items, []);
  await assert.rejects(req(base, 'POST', { id, kind: 'todo', title: '指定他人', owner: other.id }), ZodError);
  const checked = await req(`${base}/${id}`, 'PATCH', { revision: 1, done: true });
  assert.equal(checked.item.done, true);

  db.close();
  db = new DatabaseSync(path);
  agenda = createPersonalAgenda(db);
  assert.deepEqual((await req(base)).items, [checked.item]);
  await assert.rejects(req(`${base}/${id}`, 'DELETE', { revision: 2 }, other), { status: 404 });
  assert.equal((await req(`${base}/${id}`, 'DELETE', { revision: 2 })).status, 200);
  assert.deepEqual((await req(base)).items, []);
});

test('calendar sync settings stay with their account and a repeated or stale change is refused', (t) => {
  const { agenda, owner, other } = fixture(t);
  const at = '2026-11-30T01:00:00.000Z';
  const defaults = { enabled: false, includeNotes: false, reminderMinutes: null, revision: 0, updatedAt: null };
  assert.deepEqual(agenda.calendarSync(owner), { settings: defaults, lastSync: null });
  const turnedOn = agenda.configureCalendarSync(owner, { revision: 0, enabled: true, reminderMinutes: 10 });
  assert.deepEqual(turnedOn, { enabled: true, includeNotes: false, reminderMinutes: 10, revision: 1, updatedAt: at });
  assert.throws(() => agenda.configureCalendarSync(owner, { revision: 0, enabled: true, reminderMinutes: 10 }), { status: 409 });
  assert.throws(() => agenda.configureCalendarSync(owner, { revision: 2, enabled: false }), { status: 409 });
  assert.deepEqual(agenda.calendarSync(other).settings, defaults, 'the other account never sees or inherits this setting');
  assert.throws(() => agenda.configureCalendarSync(other, { revision: 1, enabled: false }), { status: 409 });

  const turnedOff = agenda.configureCalendarSync(owner, { revision: 1, enabled: false });
  assert.equal(turnedOff.enabled, false);
  assert.equal(turnedOff.reminderMinutes, 10, 'turning sync off keeps the other choices');
  assert.equal(agenda.configureCalendarSync(owner, { revision: 2, includeNotes: true }).includeNotes, true);
  assert.equal(agenda.configureCalendarSync(owner, { revision: 3, reminderMinutes: null }).reminderMinutes, null);
  assert.equal(agenda.configureCalendarSync(owner, { revision: 4, enabled: true }).enabled, true);

  for (const input of [{ revision: 5 }, { revision: 5, reminderMinutes: 0 }, { revision: 5, calendarId: 'chosen-by-model' }, { revision: -1, enabled: true }])
    assert.throws(() => agenda.configureCalendarSync(owner, input), ZodError);

  assert.deepEqual(agenda.reportCalendarSync(other, { status: 'synced', count: 3 }), null, 'nothing to report before sync is turned on');
  assert.deepEqual(agenda.reportCalendarSync(owner, { status: 'synced', count: 8 }), { status: 'synced', count: 8, at });
  assert.deepEqual(agenda.reportCalendarSync(owner, { status: 'denied' }), { status: 'denied', count: null, at });
  assert.deepEqual(agenda.reportCalendarSync(owner, { status: 'denied' }), { status: 'denied', count: null, at }, 'a repeated report changes nothing');
  assert.deepEqual(agenda.calendarSync(owner).lastSync, { status: 'denied', count: null, at });
  assert.equal(agenda.calendarSync(other).lastSync, null);
  for (const input of [{ status: 'synced' }, { status: 'synced', count: 8, title: 'leaked event' }, { status: 'ok', count: 1 }, { status: 'failed', count: -1 }])
    assert.throws(() => agenda.reportCalendarSync(owner, input), ZodError);
});

test('calendar sync routes need the account, survive reopen and are not mistaken for an item id', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'astral-personal-agenda-calendar-'));
  const path = join(dir, 'agenda.sqlite');
  let db = new DatabaseSync(path);
  let agenda = createPersonalAgenda(db, { now: () => Date.parse('2026-12-07T01:00:00.000Z') });
  t.after(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });
  const actor = { id: randomUUID() };
  const other = { id: randomUUID() };
  const route = '/api/superagent/agenda/calendar-sync';
  async function req(pathname, method = 'GET', input, active = actor) {
    let response;
    const handled = await agenda.handle({ method }, new URL('http://example.test' + pathname),
      (status, output) => { response = { status, ...output }; }, active,
      (_request, limits) => { assert.equal(limits.maxBytes, 12_000); return input; });
    return handled ? response : null;
  }
  await assert.rejects(req(route, 'GET', undefined, null), { status: 401 });
  await assert.rejects(req(route, 'PATCH', { revision: 0, enabled: true }, null), { status: 401 });
  assert.deepEqual((await req(route)).settings, { enabled: false, includeNotes: false, reminderMinutes: null, revision: 0, updatedAt: null });
  const saved = await req(route, 'PATCH', { revision: 0, enabled: true, includeNotes: false });
  assert.equal(saved.status, 200);
  assert.equal(saved.settings.enabled, true);
  await assert.rejects(req(route, 'PATCH', { revision: 0, enabled: true }), { status: 409 });
  assert.equal((await req(route + '/report', 'POST', { status: 'synced', count: 6 })).lastSync.count, 6);
  await assert.rejects(req(route, 'PATCH', { revision: 1, enabled: true }, other), { status: 409 }, 'another account has its own revision');
  assert.deepEqual((await req(route, 'GET', undefined, other)).lastSync, null);
  await assert.rejects(req(route + '/report', 'GET'), { status: 404 });
  // A delete on the sync route falls through to the item route, where "calendar-sync" is not a valid item id.
  await assert.rejects(req(route, 'DELETE'), ZodError);
  await assert.rejects(req(route, 'PATCH', { revision: 1, owner: other.id, enabled: false }), ZodError);

  db.close();
  db = new DatabaseSync(path);
  agenda = createPersonalAgenda(db);
  assert.deepEqual((await req(route)).settings, { enabled: true, includeNotes: false, reminderMinutes: null, revision: 1, updatedAt: '2026-12-07T01:00:00.000Z' });
  assert.deepEqual((await req(route)).lastSync, { status: 'synced', count: 6, at: '2026-12-07T01:00:00.000Z' });
  assert.deepEqual((await req('/api/superagent/agenda')).items, []);
});

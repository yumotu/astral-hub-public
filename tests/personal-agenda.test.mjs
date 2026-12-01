import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { ZodError } from 'zod';
import { createPersonalAgenda } from '../server/personal-agenda.mjs';

function fixture(t) {
  const db = new DatabaseSync(':memory:');
  const agenda = createPersonalAgenda(db, { now: () => Date.parse('2026-11-30T01:00:00.000Z') });
  t.after(() => db.close());
  return { agenda, owner: randomUUID(), other: randomUUID() };
}

function add(agenda, owner, title, fields = {}) {
  return agenda.create(owner, { id: randomUUID(), kind: 'todo', title, ...fields });
}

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

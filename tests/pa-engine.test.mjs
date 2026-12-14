import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/index.mjs';
import { createPaEngine } from '../server/pa-engine.mjs';
import { createPersonalAgenda } from '../server/personal-agenda.mjs';
import { createStore } from '../server/store.mjs';

const path = 'personal-agent/runs';
const agenda = 'superagent/agenda';
const day = '2030-01-02';
const goal = '今天下午只有40分钟，帮我安排';
const initial = Date.parse(day + 'T02:00:00Z');
const admin = 'pa-local-engine-synthetic-bootstrap-token';
const todo = (title) => ({
  id: randomUUID(),
  kind: 'todo',
  date: day,
  title,
  notes: 'sensitive notes',
});
const event = (time, title = '会议 15分钟') => ({ ...todo(title), kind: 'event', time });
const proposal = (extra = {}) => ({ id: randomUUID(), goal, ...extra });
async function fixture(t, model) {
  const dir = await mkdtemp(join(tmpdir(), 'astral-pa-engine-'));
  let app,
    token,
    clock = initial;
  const calls = [];
  async function start() {
    app = await createApp({
      token: admin,
      dataDir: dir,
      now: () => clock,
      startInvestmentScheduler: false,
      startBriefings: false,
      startFocusRadar: false,
      startPersonalSchedules: false,
      startSuperagentDph: false,
      notifications: { start: false },
      piConfig: { url: '', token: '' },
      aiConfig: {
        apiKey: model ? 'fixture' : '',
        model: 'fixture',
        fetch: async (url, init) => {
          const params = JSON.parse(init.body);
          const evidence = JSON.parse(params.messages.at(-1).content);
          calls.push(evidence);
          const answer = await model(evidence, init.signal);
          return Response.json({
            choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(answer) } }],
          });
        },
      },
    });
    await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  }
  const close = () => new Promise((resolve) => app.server.close(resolve));
  await start();
  t.after(async () => {
    await close();
    await rm(dir, { recursive: true, force: true });
  });
  async function api(route, body, bearer = token, method = body ? 'POST' : 'GET') {
    const response = await fetch(
      'http://127.0.0.1:' + app.server.address().port + '/api/' + route,
      {
        method,
        headers: { Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      },
    );
    if (route.startsWith(path))
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
    const result = await response.json();
    return { status: response.status, ...result };
  }
  const logged = await api(
    'auth/bootstrap',
    {
      adminToken: admin,
      username: 'planningowner',
      displayName: '星屿合成账号',
      password: 'synthetic-test-owner-pass',
    },
    admin,
  );
  assert.equal(logged.status, 201);
  token = logged.token;
  const owner = logged.user.id;
  async function settle(id) {
    for (let n = 0; n < 80; n++) {
      const result = await api(path + '/' + id);
      assert.equal(result.status, 200, JSON.stringify(result));
      if (result.run.status !== 'running') return result.run;
      await delay(8);
    }
    assert.fail('Run still pending');
  }
  async function startRun(input) {
    const result = await api(path, input);
    assert.equal(result.status, 202, JSON.stringify(result));
    return settle(input.id);
  }
  async function add(...entries) {
    for (const data of entries) assert.equal((await api(agenda, data)).status, 201);
  }
  return {
    api,
    token,
    owner,
    add,
    get db() {
      return app.store.db;
    },
    calls,
    settle,
    startRun,
    advance(ms) {
      clock += ms;
    },
    async restart() {
      await close();
      await start();
    },
  };
}

test('Remaining materials are derived from one receipt, even across days, restarts and competing previews', async (t) => {
  const { api, startRun, restart, calls } = await fixture(t);
  const focus = [
    { title: '核对路线', cost: 15 },
    { title: '整理地图', cost: 15 },
    { title: '核对路线', cost: 15 },
  ];
  const first = await startRun(proposal({ focus, budget: 30 }));
  const send = (r) =>
    api(path + '/' + r.id + '/confirm', { revision: r.revision, count: r.plan.slots.length });
  const read = async (r) => (await api(path + '/' + r.id)).run;
  const carry = (date) =>
    proposal({ goal: '续排暂缓项', anchor: { date, zone: first.zone }, carryFrom: first.id });
  assert.equal((await api(path, carry(day))).status, 409);
  const receipt = (await send(first)).run.receipt;
  assert.deepEqual(receipt.positions, [1, 2]);
  assert.equal((await api(agenda)).items.length, 2);
  await restart();
  const invite = await api('auth/invitations', {});
  const other = await api(
    'auth/register',
    {
      invite: invite.code,
      username: 'otherplanner',
      displayName: '其他用户',
      password: 'synthetic-other-planner-pass',
    },
    admin,
  );
  assert.equal((await api(path, carry(day), other.token)).status, 404);
  for (const invalid of [
    { focus },
    { mode: 'model' },
    { anchor: undefined },
    { parentId: first.id },
  ]) {
    assert.equal((await api(path, { ...carry(day), ...invalid })).status, 400);
  }
  const a = await startRun(carry(day));
  const b = await startRun(carry('2030-01-03'));
  const c = await startRun(proposal({ parentId: a.id, budget: 20 }));
  for (const r of [a, b, c]) {
    assert.deepEqual(r.request.focus, [focus[2]]);
    assert.equal(r.carryFrom, first.id);
    assert.equal(r.request.start, first.request.start);
    assert.equal(r.request.end, first.request.end);
    assert.deepEqual(
      r.plan.slots.map((s) => s.id),
      ['3'],
    );
  }
  assert.equal((await api(agenda)).items.length, 2);
  const replies = await Promise.all([send(b), send(c)]);
  assert.deepEqual(replies.map((r) => r.status).sort(), [200, 409]);
  const winner = replies[0].status === 200 ? b : c;
  assert.equal((await read(first)).receipt.continuedBy, winner.id);
  assert.equal((await read(a)).continuedBy, winner.id);
  const history = (await api(path)).runs;
  assert.equal(history.find((r) => r.id === a.id).continuedBy, winner.id);
  assert.equal(history.find((r) => r.id === first.id).bookedMinutes, 30);
  assert.equal((await read(a)).plan, undefined);
  assert.equal((await send(a)).status, 409);
  assert.equal((await api(path, carry(day))).status, 409);
  assert.equal((await send(first)).status, 200);
  assert.equal((await send(winner)).status, 200);
  assert.equal((await api(agenda)).items.length, 3);
  assert.deepEqual(calls, []);
});

test('A failed continuation insert rolls back its receipt link and all its new slots', async (t) => {
  const { api, startRun, db } = await fixture(t);
  const first = await startRun(
    proposal({ budget: 10, focus: [1, 2, 3].map((i) => ({ title: '资料 ' + i, cost: 10 })) }),
  );
  const confirm = (r) =>
    api(path + '/' + r.id + '/confirm', { revision: r.revision, count: r.plan.slots.length });
  await confirm(first);
  const second = await startRun(
    proposal({ carryFrom: first.id, anchor: { date: day, zone: first.zone } }),
  );
  assert.equal(second.plan.slots.length, 2);
  db.exec(
    "CREATE TEMP TRIGGER carryFault BEFORE INSERT ON superagent_agenda_items WHEN (SELECT COUNT(*) FROM superagent_agenda_items)=2 BEGIN SELECT RAISE(ABORT,'fixture interruption'); END",
  );
  assert.equal((await confirm(second)).status, 500);
  assert.equal((await api(agenda)).items.length, 1);
  assert.equal((await api(path + '/' + first.id)).run.receipt.continuedBy, undefined);
  db.exec('DROP TRIGGER carryFault');
  assert.equal((await confirm(second)).status, 200);
  assert.equal((await api(agenda)).items.length, 3);
});

test('A continuation can be split again without losing original positions or consuming a cancelled preview', async (t) => {
  const { api, startRun } = await fixture(t);
  const first = await startRun(
    proposal({ budget: 10, focus: [1, 2, 3].map((i) => ({ title: '资料 ' + i, cost: 10 })) }),
  );
  const carry = (r) =>
    proposal({ carryFrom: r.id, budget: 10, anchor: { date: day, zone: r.zone } });
  const confirm = (r) => api(path + '/' + r.id + '/confirm', { revision: r.revision, count: 1 });
  assert.equal((await confirm(first)).status, 200);
  const discarded = await startRun(carry(first));
  assert.equal(
    (await api(path + '/' + discarded.id + '/cancel', { revision: discarded.revision })).status,
    200,
  );
  const next = await startRun(carry(first));
  assert.equal(
    (await api(path + '/' + next.id + '/confirm', { revision: next.revision, count: 2 })).status,
    409,
  );
  assert.deepEqual((await confirm(next)).run.receipt.positions, [2]);
  const last = await startRun(carry(next));
  assert.deepEqual((await confirm(last)).run.receipt.positions, [3]);
  assert.equal((await api(path, carry(last))).status, 409);
  assert.equal((await api(agenda)).items.length, 3);
});

test('Selected material labels stay local to the planner, obey conflicts and survive budget changes', async (t) => {
  const { api, startRun, add, calls, restart } = await fixture(t, () => ({}));
  await add(todo('不应顺带排入 5分钟'), event('13:00'));
  const focus = [
    { title: '周五回顾 30分钟', cost: 10 },
    { title: '复查地图', cost: 15 },
  ];
  const input = proposal({ focus, goal: '今天下午安排选中的资料' });
  const run = await startRun(input);
  assert.deepEqual(Object.keys(run.sources), ['agenda']);
  assert.equal(run.model, 'off');
  assert.equal(run.request.budget, 25);
  assert.deepEqual(
    run.plan.slots.map((s) => [s.title, s.start, s.end]),
    [
      [focus[0].title, '13:15', '13:25'],
      [focus[1].title, '13:25', '13:40'],
    ],
  );
  assert.equal((await api(path, input)).status, 200);
  assert.equal((await api(path, { ...input, focus: focus.slice(1) })).status, 409);
  assert.equal((await api(agenda)).items.length, 2);
  const child = await startRun(proposal({ parentId: run.id, budget: 10 }));
  assert.deepEqual(child.request.focus, focus);
  assert.deepEqual(
    child.comparison.removed.map((i) => i.title),
    [focus[1].title],
  );
  assert.equal(child.plan.slots.length, 1);
  assert.equal((await api(path, proposal({ parentId: run.id, budget: 10, focus }))).status, 400);
  await add(todo('另一条待办'));
  assert.equal((await api(path + '/' + run.id)).run.status, 'ready');
  await add(event('13:20'));
  assert.equal(
    (await api(path + '/' + run.id + '/confirm', { revision: run.revision, count: 2 })).status,
    409,
  );
  assert.equal((await api(agenda)).items.length, 4);
  const current = await startRun({ ...input, id: randomUUID() });
  const confirm = path + '/' + current.id + '/confirm';
  const data = { revision: current.revision, count: 2 };
  const first = await api(confirm, data);
  assert.equal(first.status, 200);
  await restart();
  assert.deepEqual((await api(confirm, data)).run.receipt.ids, first.run.receipt.ids);
  assert.equal((await api(agenda)).items.length, 6);
  assert.equal(calls.length, 0);
});

test('Selection rejects extra message fields, invalid time, model ranking and oversized batches', async (t) => {
  const { api, calls } = await fixture(t, () => ({}));
  const row = { title: '路线', cost: 10 };
  for (const focus of [
    [],
    Array(4).fill(row),
    [{ ...row, turn: 'not transmitted' }],
    ...[4, 121, 5.5, '10'].map((cost) => [{ ...row, cost }]),
    ...[' ', '越界\n内容', '甲'.repeat(81)].map((title) => [{ ...row, title }]),
  ])
    assert.equal((await api(path, proposal({ focus }))).status, 400);
  assert.equal((await api(path, proposal({ focus: [row], mode: 'model' }))).status, 400);
  assert.deepEqual((await api(path)).runs, []);
  assert.equal(calls.length, 0);
});

test('A real account can branch 40 → 20, see evidence and confirm one slot exactly once across restarts', async (t) => {
  const { api, startRun, add, restart, db, owner } = await fixture(t);
  const schema = () => db.prepare('SELECT sql FROM sqlite_schema ORDER BY name').all();
  const before = schema();
  await add(todo('先整理资料 20分钟'), todo('再核对纪要 20分钟'), event('13:15'));
  const input = proposal();
  const run = await startRun(input);
  assert.equal(run.status, 'ready');
  assert.equal(run.plan.used, 40);
  assert.deepEqual(
    run.plan.slots.map((t) => t.start),
    ['13:30', '13:50'],
  );
  assert.equal((await api(path, input)).status, 200);
  assert.equal((await api(path, { ...input, goal: '换一份' })).status, 409);
  const smaller = await startRun(proposal({ parentId: run.id, budget: 20 }));
  assert.equal(smaller.comparison.saved, 20);
  assert.equal(smaller.comparison.removed.length, 1);
  assert.equal(smaller.plan.slots.length, 1);
  assert.equal(smaller.sources.agenda.reads, 1);
  assert.equal((await api(path + '/' + run.id)).run.plan.used, 40);
  assert.equal((await api(agenda)).items.length, 3);
  assert.deepEqual(schema(), before);
  assert.deepEqual(
    db.prepare("SELECT * FROM private_records WHERE owner IN ('legacy',?)").all(owner),
    [],
  );
  assert.doesNotMatch(
    JSON.stringify(db.prepare('SELECT data FROM private_records').all()),
    /敏感|再核对纪要|先整理资料|sensitive notes/,
  );
  const confirm = path + '/' + smaller.id + '/confirm',
    ack = { revision: smaller.revision, count: 1 };
  assert.equal((await api(confirm, { ...ack, title: '自定写入' })).status, 400);
  assert.equal((await api(confirm, { ...ack, revision: 1 })).status, 409);
  const [a, b] = await Promise.all([api(confirm, ack), api(confirm, ack)]);
  assert.equal(a.status, 200);
  assert.deepEqual(b.run.receipt, a.run.receipt);
  assert.equal((await api(agenda)).items.length, 4);
  assert.equal((await api(path + '/' + run.id)).run.status, 'stale');
  await restart();
  assert.deepEqual((await api(confirm, ack)).run.receipt, a.run.receipt);
  assert.equal((await api(agenda)).items.length, 4);
  assert.equal((await api(confirm, { ...ack, count: 2 })).status, 409);
});

test('Opening a plan after its first slot started never offers that slot again, even after midnight', async (t) => {
  const { api, startRun, advance } = await fixture(t);
  const focus = [{ title: '复盘周五的记录', cost: 20 }];
  const input = proposal({ goal: '明天上午安排资料', focus });
  const first = await startRun(input);
  const pathOf = path + '/' + first.id;
  assert.equal(first.request.date, '2030-01-03');
  advance(22 * 3600_000);
  const check = await api(pathOf + '/confirm', { revision: first.revision, count: 1 });
  assert.equal(check.status, 409);
  const expired = (await api(pathOf)).run;
  assert.equal(expired.status, 'stale');
  assert.equal(expired.plan, undefined);
  assert.equal(expired.staleReason, 'started');
  assert.equal(expired.calendar.today, first.request.date);
  const anchor = { date: first.request.date, zone: first.zone };
  const sameDay = { ...input, id: randomUUID(), anchor };
  const fresh = await startRun(sameDay);
  assert.equal(fresh.request.date, first.request.date);
  assert.equal(fresh.plan.slots[0].start, '08:05');
  assert.deepEqual(fresh.request.focus, focus);
  assert.equal(
    (await api(path, { ...sameDay, anchor: { ...anchor, date: '2030-01-04' } })).status,
    409,
  );
  for (const invalid of [
    { ...anchor, zone: 'UTC' },
    { ...anchor, date: '2030-01-05' },
  ]) {
    assert.equal((await api(path, { ...sameDay, id: randomUUID(), anchor: invalid })).status, 409);
  }
  assert.equal((await api(path, proposal({ parentId: fresh.id, budget: 15, anchor }))).status, 409);
  assert.equal(
    (await api(path, { ...sameDay, id: randomUUID(), anchor: { ...anchor, read: true } })).status,
    400,
  );
  assert.equal((await api(agenda)).items.length, 0);
  advance(22 * 3600_000);
  const past = (await api(pathOf)).run;
  assert.equal(past.staleReason, 'past');
  assert.equal(past.calendar.today, '2030-01-04');
  assert.equal((await api(path, { ...sameDay, id: randomUUID() })).status, 409);
  assert.equal((await api(path, sameDay)).run.id, fresh.id);
  const next = await startRun({
    ...input,
    id: randomUUID(),
    anchor: { ...anchor, date: past.calendar.tomorrow },
  });
  assert.equal(next.request.date, '2030-01-05');
  assert.equal((await api(agenda)).items.length, 0);
});

test('Account separation, lost access, all-day conflicts and elapsed slots fail closed before writing', async (t) => {
  const { api, add, startRun, advance } = await fixture(t);
  const invite = await api('auth/invitations', {});
  const member = await api(
    'auth/register',
    {
      invite: invite.code,
      username: 'planningmember',
      displayName: '另一个账号',
      password: 'synthetic-test-member-pass',
    },
    admin,
  );
  assert.equal(member.status, 201);
  await add(todo('唯一待办'));
  const input = proposal();
  const run = await startRun(input);
  const ack = { revision: run.revision, count: 1 };
  assert.equal((await api(path + '/' + run.id, undefined, admin)).status, 401);
  assert.equal((await api(path + '/' + run.id, undefined, member.token)).status, 404);
  assert.equal((await api(path + '/' + run.id + '/confirm', ack, member.token)).status, 404);
  assert.deepEqual((await api(path, undefined, member.token)).runs, []);
  assert.equal(
    (await api(path, proposal({ parentId: run.id, budget: 20 }), member.token)).status,
    404,
  );
  assert.equal((await api(path, proposal({ mode: 'model' }))).status, 503);
  assert.equal((await api(path, proposal({ goal: '后天上午' }))).status, 400);
  await add(event('13:01'));
  assert.equal((await api(path + '/' + run.id + '/confirm', ack)).status, 409);
  assert.equal((await api(path + '/' + run.id)).run.plan, undefined);
  const upcoming = await startRun(proposal());
  advance(4 * 3600_000);
  assert.equal(
    (await api(path + '/' + upcoming.id + '/confirm', { ...ack, revision: upcoming.revision }))
      .status,
    409,
  );
  await add(event(null, '全天'));
  const allDay = await startRun(proposal());
  assert.equal(
    (await api(path + '/' + allDay.id + '/confirm', { revision: allDay.revision, count: 1 }))
      .status,
    409,
  );
  assert.equal((await api(agenda)).items.length, 3);
});

test('Planning uses a bounded read loop, grounded indices, no notes, and skips model calls when comparing', async (t) => {
  const { api, add, calls, startRun } = await fixture(t, (evidence) =>
    evidence.seen.includes('radar')
      ? { op: 'rank', order: [evidence.candidates.find((c) => c.title.startsWith('目标')).index] }
      : { op: 'observe', sources: ['briefing', 'radar'] },
  );
  await add(todo('目标资料 20分钟'), todo('其他事项 10分钟'));
  const run = await startRun(proposal({ mode: 'model', budget: 20 }));
  assert.equal(run.status, 'ready');
  assert.equal(run.plan.slots[0].title, '目标资料 20分钟');
  assert.equal(run.sources.radar.reads, 1);
  assert.equal(run.model, 'used');
  assert.equal(calls.length, 2);
  assert.doesNotMatch(
    JSON.stringify(calls),
    /sensitive notes|sessionHash|password|[\da-f]{8}-[\da-f]{4}-/i,
  );
  assert.equal(
    (await startRun(proposal({ parentId: run.id, budget: 35, mode: 'model' }))).plan.slots.length,
    2,
  );
  assert.equal(calls.length, 2);
  assert.equal((await api(agenda)).items.length, 2);
});

test('All planned items are committed together, deferred ones never join. Replays preserve IDs and archived events', async (t) => {
  const { api, add, startRun, restart } = await fixture(t);
  await add(
    todo('核对集合点 8分钟'),
    todo('补齐走读路线图 22分钟'),
    todo('标出沿途避雨点 10分钟'),
    todo('改日处理 60分钟'),
  );
  const a = await startRun(proposal()),
    b = await startRun(proposal({ parentId: a.id, budget: 20 }));
  assert.equal(a.plan.slots.length, 3);
  assert.equal(b.plan.slots.length, 2);
  const confirm = path + '/' + a.id + '/confirm',
    ack = { revision: a.revision, count: 3 };
  assert.equal((await api(confirm, { ...ack, count: 2 })).status, 409);
  assert.equal((await api(confirm, { revision: a.revision, slot: 0 })).status, 400);
  assert.equal((await api(agenda)).items.length, 4);
  const [one, two] = await Promise.all([api(confirm, ack), api(confirm, ack)]);
  assert.deepEqual([one.status, two.status], [200, 200]);
  const receipt = one.run.receipt;
  assert.deepEqual(receipt, two.run.receipt);
  assert.equal(new Set(receipt.ids).size, 3);
  assert.deepEqual(
    receipt.items.map((i) => i.time),
    a.plan.slots.map((i) => i.start),
  );
  const items = (await api(agenda)).items;
  assert.equal(items.length, 7);
  assert.equal(items.filter((e) => e.done).length, 0);
  assert.ok(!items.some((e) => e.kind === 'event' && e.title.includes('改日')));
  assert.equal(
    (await api(path + '/' + b.id + '/confirm', { revision: b.revision, count: 2 })).status,
    409,
  );
  await restart();
  assert.equal(
    (await api(agenda + '/' + receipt.ids[1], { revision: 1 }, undefined, 'DELETE')).status,
    200,
  );
  const replay = await api(confirm, ack);
  assert.deepEqual(replay.run.receipt.ids, receipt.ids);
  assert.equal(replay.run.receipt.items[1].archived, true);
  assert.equal((await api(agenda)).items.length, 6);
});

test('A confirmed run compares live agenda items against the original starts by ID, without retaining observed text', async (t) => {
  const f = await fixture(t);
  const { api, add, startRun } = f;
  await add(todo('桥边检查 10分钟'), todo('桥边检查 10分钟'), todo('拍摄河面 8分钟'));
  const run = await startRun(proposal());
  const route = path + '/' + run.id;
  const confirm = () => api(route + '/confirm', { revision: run.revision, count: 3 });
  const first = (await confirm()).run.receipt;
  const originals = run.plan.slots.map((slot) => ({ date: day, time: slot.start }));
  assert.deepEqual(
    first.items.map((i) => i.original),
    originals,
  );
  const [one, two, three] = first.ids;
  assert.equal(
    (
      await api(
        agenda + '/' + one,
        {
          revision: 1,
          title: '改在西门',
          date: '2030-01-04',
          time: '09:45',
          notes: '不留在回执',
        },
        undefined,
        'PATCH',
      )
    ).status,
    200,
  );
  assert.equal(
    (await api(agenda + '/' + two, { revision: 1, time: null }, undefined, 'PATCH')).status,
    200,
  );
  assert.equal((await api(agenda + '/' + three, { revision: 1 }, undefined, 'DELETE')).status, 200);
  await f.restart();
  const latest = (await api(route)).run.receipt;
  const originalEvent = (await api(agenda)).items.find(item=>item.id===one);
  assert.ok(originalEvent.createdAt);
  assert.equal(latest.items[0].createdAt, originalEvent.createdAt);
  assert.equal(first.items[0].createdAt, originalEvent.createdAt);
  assert.deepEqual(latest.ids, first.ids);
  assert.deepEqual(
    latest.items.map((i) => i.original),
    originals,
  );
  assert.equal(latest.items[0].title, '改在西门');
  assert.equal(latest.items[0].time, '09:45');
  assert.equal(latest.items[1].time, null);
  assert.deepEqual(latest.items[2], { id: three, archived: true, original: originals[2] });
  assert.doesNotMatch(JSON.stringify(latest), /不留在回执|拍摄河面/);
  assert.deepEqual((await confirm()).run.receipt, latest);
  assert.equal((await api(agenda)).items.filter((i) => i.kind === 'event').length, 2);
  const record = f.db.prepare('SELECT data FROM private_records WHERE id=?').get(run.id).data;
  assert.doesNotMatch(record, /桥边检查|拍摄河面|改在西门|不留在回执/);
  // Simulate a pre-upgrade receipt with no stored starts. No guess or backfill.
  const old = JSON.parse(record);
  delete old.receipt.starts;
  f.db.prepare('UPDATE private_records SET data=? WHERE id=?').run(JSON.stringify(old), run.id);
  const legacy = (await api(route)).run.receipt;
  assert.equal(legacy.items[0].time, '09:45');
  assert.ok(legacy.items.every((i) => !i.original));
  assert.deepEqual((await confirm()).run.receipt, legacy);
  assert.equal(
    f.db.prepare('SELECT data FROM private_records WHERE id=?').get(run.id).data,
    JSON.stringify(old),
  );
});

test('A conflict on the last proposed slot, failure on insert three or no valid slot all leave zero events', async (t) => {
  const { api, add, startRun, db } = await fixture(t);
  const empty = await startRun(proposal());
  assert.equal(
    (await api(path + '/' + empty.id + '/confirm', { revision: empty.revision, count: 1 })).status,
    409,
  );
  await add(todo('a 10分钟'), todo('b 10分钟'), todo('c 10分钟'));
  const run = await startRun(proposal());
  const confirm = path + '/' + run.id + '/confirm',
    ack = { revision: run.revision, count: 3 };
  db.exec(
    "CREATE TEMP TRIGGER fault BEFORE INSERT ON superagent_agenda_items WHEN NEW.kind='event' AND (SELECT COUNT(*) FROM superagent_agenda_items WHERE kind='event')=2 BEGIN SELECT RAISE(ABORT,'fixture interruption'); END",
  );
  assert.equal((await api(confirm, ack)).status, 500);
  db.exec('DROP TRIGGER fault');
  assert.equal((await api(agenda)).items.length, 3);
  assert.equal((await api(path + '/' + run.id)).run.status, 'ready');
  await add(event(run.plan.slots.at(-1).start, '临时会议'));
  assert.equal((await api(confirm, ack)).status, 409);
  assert.deepEqual(
    (await api(agenda)).items.filter((r) => r.kind === 'event').map((r) => r.title),
    ['临时会议'],
  );
});

test('Model source selection stays within the consented set. A failed model step is retried on request only.', async (t) => {
  const { api, calls, add, startRun, settle } = await fixture(t, () =>
    calls.length === 1 ? { op: 'observe', sources: ['memory'] } : { op: 'rank', order: [0] },
  );
  await add(todo('排练 20分钟'));
  const run = await startRun(proposal({ mode: 'model' }));
  assert.equal(run.status, 'partial');
  assert.equal(run.model, 'failed');
  assert.equal(run.sources.memory, undefined);
  assert.equal(
    (await api(path + '/' + run.id + '/confirm', { count: 1, revision: run.revision })).status,
    409,
  );
  assert.equal(calls.length, 1);
  const retry = path + '/' + run.id + '/retry';
  const [a, b] = await Promise.all([
    api(retry, { revision: run.revision }),
    api(retry, { revision: run.revision }),
  ]);
  assert.deepEqual([a.status, b.status].sort(), [202, 409]);
  const updated = await settle(run.id);
  assert.equal(updated.status, 'ready');
  assert.equal(updated.model, 'used');
  assert.equal(updated.sources.agenda.reads, 1);
  assert.equal(calls.length, 2);
  assert.equal((await api(agenda)).items.length, 1);
});

test('A cancelled, delayed model answer cannot change the next revision or write any event', async (t) => {
  const barrier = Promise.withResolvers(),
    started = Promise.withResolvers();
  const { api, add, calls } = await fixture(t, async (_, signal) => {
    started.resolve(signal);
    await barrier.promise;
    return { op: 'rank', order: [0] };
  });
  await add(todo('周报'));
  const input = proposal({ mode: 'model' });
  assert.equal((await api(path, input)).status, 202);
  const signal = await started.promise;
  const route = path + '/' + input.id;
  const current = (await api(route)).run;
  assert.equal(current.status, 'running');
  const result = await api(route + '/cancel', { revision: current.revision });
  assert.equal(result.run.status, 'cancelled');
  assert.ok(signal.aborted);
  barrier.resolve();
  await delay(20);
  assert.deepEqual((await api(route)).run, result.run);
  assert.equal(
    (await api(route + '/confirm', { revision: result.run.revision, count: 1 })).status,
    409,
  );
  assert.equal((await api(path, input)).run.status, 'cancelled');
  assert.equal(calls.length, 1);
  assert.equal((await api(agenda)).items.length, 1);
});

test('A failed observation is not an empty source. Retry only failed reads and recheck access even after success', async (t) => {
  const store = createStore(':memory:');
  const db = store.db;
  db.exec(`
    INSERT INTO users(id,username,display_name,password,role,space,created_at)
      VALUES ('user','fixture-user','Fixture user','disabled','admin','legacy','2026-12-01');
    INSERT INTO sessions(user_id,hash,expires) VALUES ('user','session',9999999999999);
    CREATE TABLE personal_briefing_schedules(owner TEXT, timezone TEXT);
  `);
  const actor = { id: 'user', sessionHash: 'session' };
  let ok = false,
    revoked = false;
  const agenda = createPersonalAgenda(db, { now: () => initial });
  agenda.create(actor.id, todo('普通事项 10分钟'));
  const core = createPaEngine(db, {
    now: () => initial,
    agenda,
    projection: {
      readForPlanning(_actor, kind) {
        if (kind === 'radar' && !ok) throw Error('offline');
        if (kind === 'task' && !revoked)
          return [
            { title: '可见待核对项', sourceRef: { id: 'q1' }, reason: '请核对', occurredAt: day },
          ];
        return [];
      },
    },
  });
  t.after(() => {
    core.close();
    store.close();
  });
  async function req(suffix = '', data) {
    let value;
    const url = new URL('http://127.0.0.1/api/' + path + suffix);
    await core.handle(
      { method: data ? 'POST' : 'GET' },
      url,
      (_s, o) => {
        value = o.run;
      },
      actor,
      () => data,
    );
    return value;
  }
  async function ready(id) {
    for (let i = 0; i < 30; i++) {
      const v = await req('/' + id);
      if (v.status !== 'running') return v;
      await delay(4);
    }
    assert.fail('not settled');
  }
  const initialRun = await req('', proposal()),
    a = await ready(initialRun.id);
  assert.equal(a.status, 'partial');
  assert.equal(a.sources.radar.state, 'failed');
  assert.ok(a.plan.slots.some((t) => t.kind === 'task'));
  ok = true;
  await req('/' + a.id + '/retry', { revision: a.revision });
  const b = await ready(a.id);
  assert.equal(b.status, 'ready');
  assert.deepEqual(
    Object.entries(b.sources).map(([k, v]) => [k, v.reads]),
    [
      ['agenda', 1],
      ['task', 1],
      ['briefing', 1],
      ['radar', 2],
    ],
  );
  revoked = true;
  const hidden = await req('/' + a.id);
  assert.equal(hidden.status, 'stale');
  assert.doesNotMatch(JSON.stringify(hidden), /可见待核对项|q1/);
  await assert.rejects(
    req('/' + a.id + '/confirm', { revision: b.revision, count: b.plan.slots.length }),
    { status: 409 },
  );
  assert.equal(agenda.list(actor.id).length, 1);
});

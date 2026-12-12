import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/index.mjs';
import { cycleOccurrence } from '../shared/cycle-timing.mjs';
import { cycleSummary } from '../server/personal-schedules.mjs';
import { createSuperAgent } from '../server/superagent.mjs';
const day = 86400000;
test('cycle history reads stable fifty-row pages by owner without dispatch or reconciliation', async (t) => {
  const f = await fixture(t);
  const db = f.app.store.db;
  const path = '/superagent/cycles';
  const plan = await f.plan({ enabled: false });
  const insert = db.prepare(`INSERT INTO personal_schedule_runs
    (owner,id,plan_id,slot,task_id,status,scheduled_at,config,notified)
    VALUES(?,?,?,?,?,?,?,?,1)`);
  const add = (at, status = 'succeeded') => {
    const id = randomUUID();
    insert.run(f.owner.user.id, id, plan.id, id, randomUUID(), status, at, JSON.stringify(plan));
    return id;
  };
  const ids = Array.from({ length: 103 }, (_, i) => add(1700000000000 + Math.floor(i / 7))).reverse();
  const latest = await f.req(path + '?run=' + ids[101]);
  assert.deepEqual(latest.runs.map(r => r.id), [...ids.slice(0, 50), ids[101]]);
  assert.equal(latest.nextReport, ids[49], 'a pinned notification cannot move the page boundary');
  const older = (id, token) => f.req(path + '/reports?before=' + id, null, 'GET', token);
  // One more report enters the head. Reconciliation would mutate this interrupted row.
  add(1800000000000, 'dispatching');
  const snapshot = () => db.prepare('SELECT * FROM personal_schedule_runs ORDER BY rowid').all();
  const before = snapshot();
  const page = await older(latest.nextReport);
  assert.equal(page.code, 200);
  assert.deepEqual(page.runs.map(r => r.id), ids.slice(50, 100));
  assert.equal(page.nextReport, ids[99]);
  const last = await older(page.nextReport);
  assert.deepEqual(last.runs.map(r => r.id), ids.slice(100));
  assert.equal(last.nextReport, null);
  assert.deepEqual((await older(ids[102])).runs, []);
  assert.equal((await older(ids[49], f.other.token)).code, 404);
  assert.equal((await older(randomUUID())).code, 404);
  assert.equal((await older('bad')).code, 400);
  assert.equal((await older(ids[49], '')).code, 401);
  assert.deepEqual(snapshot(), before);
});
test('pending cycle approvals include reports at positions 50 and 51, independently of pinned notifications', async t => {
  const f = await fixture(t);
  const db = f.app.store.db;
  const ledger = createSuperAgent(db);
  const owner = f.owner.user.id;
  const a = await f.plan({enabled:false});
  const b = await f.plan({enabled:false});
  const insert = db.prepare(`INSERT INTO personal_schedule_runs
    (owner,id,plan_id,slot,task_id,status,scheduled_at,config,notified)
    VALUES(?,?,?,?,?,?,?,?,1)`);
  const taskId = randomUUID(), id = randomUUID();
  ledger.create(owner, {id: taskId, title:'核对历史报告', input:'合成输入', runtime:'Pi'});
  ledger.report(owner, taskId, {revision:1, status:'waiting_user', attention:'确认合成记录'});
  insert.run(owner,id,a.id,id,taskId,'waiting_user',1700000000000,JSON.stringify(a));
  const newer = () => insert.run(owner,randomUUID(),b.id,randomUUID(),randomUUID(),'succeeded',
    1700000000001,JSON.stringify(b));
  for (let i=0;i<49;i++) newer();
  const path = '/superagent/cycles';
  const at50 = await f.req(path);
  assert.equal(at50.runs[49].id, id);
  assert.equal(at50.waitingCount, 1);
  assert.deepEqual(at50.olderWaiting, []);
  newer();
  const at51 = await f.req(path);
  assert.equal(at51.runs.length, 50);
  assert.equal(at51.waitingCount, 1);
  assert.deepEqual(at51.olderWaiting.map(run => run.id), [id]);
  const pinned = await f.req(path + '?run=' + id);
  assert.equal(pinned.waitingCount, 1);
  assert.deepEqual(pinned.olderWaiting, []);
  assert.equal(pinned.nextReport, at51.nextReport);
  const other = await f.req(path, null, 'GET', f.other.token);
  assert.equal(other.waitingCount, 0);
  assert.deepEqual(other.olderWaiting, []);
  ledger.report(owner, taskId, {revision:2, status:'cancelled'});
  const resolved = await f.req(path);
  assert.equal(resolved.waitingCount, 0);
  assert.deepEqual(resolved.olderWaiting, []);
});
const heldControllers = new Set();
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
async function fixture(t, { bridge } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'astral-cycles-'));
  let at = Date.parse('2026-11-30T00:00:00Z');
  let app, base;
  const admin = 'isolated-cycle-admin-fixture-token-long';
  const options = {
    token: admin,
    dataDir: root,
    now: () => at,
    startBriefings: false,
    startPersonalSchedules: false,
    notifications: { start: false },
    piConfig: bridge
      ? {
          url: 'http://cycle-pi-fixture',
          token: 'fixture',
          fetch: async (url, options) => {
            const route = new URL(url).pathname;
            if (route === '/schedules/pending') return Response.json({ runs: [] });
            if (route === '/projects')
              return Response.json({ projects: [{ id: 'workspace', readOnly: false }] });
            if (route === '/cancel') return Response.json({ ok: true });
            if (route === '/run/stream') return bridge(JSON.parse(options.body));
            throw Error('Unexpected ' + route);
          },
        }
      : { url: '', token: '' },
  };
  async function start() {
    app = await createApp(options);
    await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
    base = 'http://127.0.0.1:' + app.server.address().port + '/api';
  }
  async function close() {
    app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    for (const c of heldControllers) {
      try {
        c.error(new Error('fixture closed'));
      } catch {}
    }
    heldControllers.clear();
  }
  await start();
  t.after(async () => {
    await close();
    await rm(root, { recursive: true, force: true });
  });
  async function req(path, input, method = input ? 'POST' : 'GET', token = owner?.token || admin) {
    const res = await fetch(base + path, {
      method,
      headers: {
        Authorization: 'Bearer ' + token,
        ...(input ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(input ? { body: JSON.stringify(input) } : {}),
    });
    return { code: res.status, ...(await res.json()) };
  }
  let owner;
  owner = await req('/auth/bootstrap', {
    username: 'cycleowner',
    displayName: 'Cycle Owner',
    password: 'synthetic-cycle-password',
    adminToken: admin,
  });
  const invite = await req('/auth/invitations', {});
  const other = await req(
    '/auth/register',
    {
      username: 'cycleother',
      displayName: 'Other',
      password: 'synthetic-cycle-password',
      invite: invite.code,
    },
    'POST',
    '',
  );
  const code = (await req('/relay/pairing', {})).code;
  const device = await req(
    '/relay/device/enroll',
    {
      code,
      name: 'Cycle Mac fixture',
      platform: 'darwin',
      rootLabel: 'temporary',
      allowWrite: true,
    },
    'POST',
    '',
  );
  const project = {
    id: randomUUID(),
    name: 'Cycle project',
    allowWrite: true,
    allowExecute: true,
    permissions: ['file.read', 'file.write', 'terminal.execute', 'computer.background'],
  };
  async function announce() {
    return req(
      '/relay/device/workspace/announce',
      {
        version: 2,
        projects: [project],
        capabilities: ['cancellation', 'conversation_handoff_v1'],
      },
      'POST',
      device.token,
    );
  }
  await announce();
  const basePlan = () => ({
    id: randomUUID(),
    name: '日常整理',
    template: 'agenda',
    prompt: '只整理当前账号日程与待办，不发送外部消息。',
    cadence: 'daily',
    weekday: 1,
    date: null,
    time: '09:00',
    timezone: 'Asia/Shanghai',
    dstPolicy: 'shift-forward-first',
    target: { kind: 'server', runtime: 'Pi', projectId: null },
    goalId: null,
    conversationId: null,
    enabled: true,
    historyCount: 3,
  });
  const plan = async (extra = {}) => {
    const result = await req('/superagent/cycles', { ...basePlan(), ...extra });
    assert.equal(result.code, 201, JSON.stringify(result));
    return result.plan;
  };
  const snapshot = async () => {
    const out = await req('/superagent/cycles');
    assert.equal(out.code, 200, JSON.stringify(out));
    return out;
  };
  const task = async (id) => (await req('/superagent/tasks/' + id)).task;
  const approve = async (id, text) =>
    req('/superagent/computer/authorize', {
      id: randomUUID(),
      taskId: id,
      revision: (await task(id)).revision,
      text,
    });
  const complete = async () => {
    const { job } = await req(
      '/relay/device/workspace/jobs/poll?capacity=2',
      null,
      'GET',
      device.token,
    );
    assert.ok(job);
    await req(
      '/relay/device/workspace/jobs/' + job.id + '/result',
      {
        revision: 1,
        status: 'done',
        output: '已检查实际指定范围（测试执行器响应）',
        thinking: '',
        phase: '完成',
        tools: [],
      },
      'POST',
      device.token,
    );
    return job;
  };
  return {
    get app() {
      return app;
    },
    req,
    owner,
    other,
    device,
    project,
    announce,
    basePlan,
    plan,
    snapshot,
    task,
    approve,
    complete,
    computer: {
      kind: 'computer',
      deviceId: device.deviceId,
      projectId: project.id,
      access: 'edit',
      execute: true,
    },
    advance: (ms) => {
      at += ms;
    },
    set: (value) => {
      at = Date.parse(value);
    },
    tick: () => app.personalSchedules.tick(),
    restart: async () => {
      await close();
      await start();
    },
  };
}
async function settled(f, status = 'succeeded') {
  for (let i = 0; i < 80; i++) {
    await f.tick();
    const out = await f.snapshot();
    if (out.runs[0]?.status === status) return out;
    await pause(15);
  }
  assert.fail('Run did not reach ' + status);
}
function stream() {
  let controller;
  return {
    response: new Response(
      new ReadableStream({
        start(c) {
          controller = c;
          heldControllers.add(c);
        },
      }),
      { headers: { 'Content-Type': 'application/x-ndjson' } },
    ),
    done(output = '本期整理已完成') {
      controller.enqueue(Buffer.from(JSON.stringify({ type: 'done', output, tools: [] }) + '\n'));
      controller.close();
    },
  };
}

test('cycle calendar uses IANA timezones, DST gap shifting, first repeated time and once-only dates', () => {
  const cfg = { cadence: 'daily', weekday: 1, time: '02:30', timezone: 'America/New_York' };
  assert.equal(
    new Date(cycleOccurrence(cfg, Date.parse('2026-03-08T00:00:00Z'), 1).at).toISOString(),
    '2026-03-08T07:30:00.000Z',
  );
  cfg.time = '01:30';
  assert.equal(
    new Date(cycleOccurrence(cfg, Date.parse('2026-11-01T00:00:00Z'), 1).at).toISOString(),
    '2026-11-01T05:30:00.000Z',
  );
  assert.equal(
    new Date(cycleOccurrence(cfg, Date.parse('2026-11-01T05:45:00Z'), 1).at).toISOString(),
    '2026-11-02T06:30:00.000Z',
  );
  const once = { ...cfg, cadence: 'once', date: '2026-11-01' };
  assert.equal(cycleOccurrence(once, Date.parse('2026-11-01T06:30:00Z'), 1), null);
  assert.equal(cycleOccurrence(once, Date.parse('2026-11-01T06:30:00Z'), -1).date, '2026-11-01');
});

test('multi-plan CRUD is account isolated, revisioned and schema bounded', async (t) => {
  const f = await fixture(t);
  const a = await f.plan();
  const b = await f.plan({ name: '每周复盘', template: 'review', cadence: 'weekly' });
  assert.equal((await f.snapshot()).plans.length, 2);
  assert.equal((await f.req('/superagent/cycles', null, 'GET', f.other.token)).plans.length, 0);
  assert.equal(
    (
      await f.req(
        '/superagent/cycles/' + a.id,
        { revision: a.revision, name: '侵入' },
        'PATCH',
        f.other.token,
      )
    ).code,
    404,
  );
  assert.equal(
    (await f.req('/superagent/cycles', { ...f.basePlan(), timezone: 'bad/zone' })).code,
    400,
  );
  assert.equal(
    (await f.req('/superagent/cycles', { ...f.basePlan(), backgroundLeaseId: randomUUID() })).code,
    400,
  );
  assert.equal(
    (await f.req('/superagent/cycles', { ...f.basePlan(), conversationId: randomUUID() })).code,
    404,
  );
  assert.equal(
    (await f.req('/superagent/cycles/' + a.id, { revision: 1, name: '新名称' }, 'PATCH')).code,
    200,
  );
  assert.equal(
    (await f.req('/superagent/cycles/' + a.id, { revision: 1, enabled: false }, 'PATCH')).code,
    409,
  );
  assert.equal(
    (await f.req('/superagent/cycles/' + b.id, { revision: b.revision }, 'DELETE')).code,
    200,
  );
  assert.equal((await f.snapshot()).plans.length, 1);
});

test('late startup catches only the latest slot, publishes a linked summary and never replays completed work', async (t) => {
  const calls = [];
  const f = await fixture(t, {
    bridge: (body) => {
      calls.push(body);
      return new Response(
        JSON.stringify({
          type: 'done',
          output: '结论\napi_key: fixture-private-secret\n下一步检查待办',
          tools: [],
        }) + '\n',
        { headers: { 'Content-Type': 'application/x-ndjson' } },
      );
    },
  });
  const p = await f.plan();
  f.advance(5 * day + 2 * 3600000);
  await Promise.all([f.tick(), f.tick(), f.tick()]);
  const out = await settled(f);
  assert.equal(calls.length, 1);
  assert.equal(out.runs.length, 1);
  assert.equal(out.runs[0].slot, 'daily:2026-12-05');
  assert.ok(!out.runs[0].summary.includes('fixture-private-secret'));
  await f.tick();
  const notice = f.app.store.db
    .prepare(
      "SELECT payload FROM app_notifications WHERE owner=? AND json_extract(payload,'$.target.type')='superagent-cycle'",
    )
    .get(f.owner.user.id);
  assert.equal(JSON.parse(notice.payload).target.type, 'superagent-cycle');
  assert.equal(JSON.parse(notice.payload).target.runId, out.runs[0].id);
  await f.restart();
  await f.tick();
  assert.equal(calls.length, 1);
  assert.equal((await f.snapshot()).runs[0].id, out.runs[0].id);
  assert.ok((await f.snapshot()).plans.find((x) => x.id === p.id).nextRunAt);
});

for (const enabled of [true, false]) {
  test('renaming a ' + (enabled ? 'scheduled' : 'paused') + ' plan keeps both the active and coalesced manual run', async t => {
    const held = stream();
    let calls = 0;
    const f = await fixture(t, { bridge: () => ++calls === 1 ? held.response :
      new Response(JSON.stringify({ type: 'done', output: '第二期' }) + '\n', {
        headers: { 'Content-Type': 'application/x-ndjson' },
      }) });
    const { id, ...fields } = { ...f.basePlan(), enabled };
    const plan = await f.plan({ id, ...fields });
    const url = '/superagent/cycles/' + id;
    const a = await f.req(url + '/run', { id: randomUUID() });
    const b = { id: randomUUID() };
    assert.equal((await f.req(url + '/run', b)).run.merged, true);
    const before = (await f.snapshot()).plans[0];
    assert.ok(before.pendingAt);
    // A legacy Pi schedule has no explicit runtime. The current editor
    // round-trips it as Pi even when only the display name changed.
    if (!enabled) f.app.store.db.prepare(
      "UPDATE personal_schedules SET config=json_remove(config,'$.target.runtime') WHERE owner=? AND id=?",
    ).run(f.owner.user.id, id);
    const saved = await f.req(url, { ...fields, name: '仅更名', revision: plan.revision }, 'PATCH');
    assert.equal(saved.code, 200);
    assert.equal(saved.plan.activeRunId, a.run.id);
    assert.equal(saved.plan.pendingAt, before.pendingAt);
    assert.equal(saved.plan.nextRunAt, plan.nextRunAt);
    held.done();
    for (let i = 0; i < 60 && calls < 2; i++) {
      await f.tick();
      await pause(15);
    }
    const after = await settled(f);
    assert.equal(after.runs.length, 2);
    assert.equal(after.runs[0].slot, 'manual:' + b.id);
    assert.equal(after.plans[0].pendingAt, null);
    assert.equal((await f.req(url + '/run', b)).run.id, after.runs[0].id);
    assert.equal(calls, 2);
  });
}

for (const [cadence, expectedDate] of [['once', null], ['daily', '2026-12-01'], ['weekly', '2026-12-07']]) {
  test(cadence + ' rename at the due boundary and rescheduling after dispatch never skip work or promise a used slot', async t => {
    const f = await fixture(t);
    const plan = await f.plan({ cadence, date: cadence === 'once' ? '2026-11-30' : null, target: f.computer });
    const url = '/superagent/cycles/' + plan.id;
    f.advance(3601000);
    const renamed = await f.req(url, { name: '到点后更名', revision: plan.revision }, 'PATCH');
    assert.equal(renamed.code, 200);
    assert.equal(renamed.plan.nextRunAt, plan.nextRunAt);
    await f.tick();
    const first = (await f.snapshot()).runs[0];
    assert.equal(first.slot, cadence + ':2026-11-30');
    await f.approve(first.taskId, '授权');
    await f.complete();
    await f.tick();
    const current = (await f.snapshot()).plans[0];
    const edited = await f.req(url, { revision: current.revision, time: '10:00' }, 'PATCH');
    if (!expectedDate) {
      assert.equal(edited.code, 400);
      assert.equal(current.nextRunAt, null);
      return;
    }
    assert.equal(edited.plan.nextRunAt, expectedDate + 'T02:00:00.000Z');
    f.advance(3600000);
    await f.tick();
    assert.equal((await f.snapshot()).runs.length, 1);
    f.set(edited.plan.nextRunAt);
    await f.tick();
    const second = (await f.snapshot()).runs;
    assert.equal(second.length, 2);
    assert.equal(second[0].scheduledAt, edited.plan.nextRunAt);
    assert.equal(second[0].slot, cadence + ':' + expectedDate);
  });
}

test('busy runs coalesce triggers into one latest slot and repeated manual ids cannot resurrect superseded work', async (t) => {
  const calls = [];
  const first = stream();
  const f = await fixture(t, {
    bridge: (body) => {
      calls.push(body);
      return calls.length === 1
        ? first.response
        : new Response(JSON.stringify({ type: 'done', output: '后续报告', tools: [] }) + '\n', {
            headers: { 'Content-Type': 'application/x-ndjson' },
          });
    },
  });
  const p = await f.plan();
  f.advance(2 * 3600000);
  await f.tick();
  await pause(50);
  f.advance(day);
  await f.tick();
  f.advance(day);
  await f.tick();
  assert.equal(calls.length, 1);
  assert.equal((await f.snapshot()).runs.length, 1);
  const nonce = randomUUID();
  await f.req('/superagent/cycles/' + p.id + '/run', { id: nonce });
  f.advance(day);
  await f.tick();
  first.done();
  await pause(70);
  await f.tick();
  await settled(f);
  assert.equal(calls.length, 2);
  assert.equal((await f.snapshot()).runs.length, 2);
  await f.req('/superagent/cycles/' + p.id + '/run', { id: nonce });
  await f.tick();
  assert.equal(calls.length, 2);
});

test('unknown dispatch and interrupted native work survive restart without any replay', async (t) => {
  const calls = [];
  const held = stream();
  const f = await fixture(t, {
    bridge: (body) => {
      calls.push(body);
      return held.response;
    },
  });
  const p = await f.plan();
  f.advance(2 * 3600000);
  await f.tick();
  await pause(40);
  assert.equal(calls.length, 1);
  const run = (await f.snapshot()).runs[0];
  await f.restart();
  await f.tick();
  assert.equal(calls.length, 1);
  assert.equal((await f.snapshot()).runs[0].status, 'unknown');
  const id = randomUUID();
  f.app.store.db
    .prepare(
      "INSERT INTO personal_schedule_runs(owner,id,plan_id,slot,task_id,status,scheduled_at,config) VALUES(?,?,?,?,?,'dispatching',?,?)",
    )
    .run(
      f.owner.user.id,
      id,
      p.id,
      'unknown-test',
      randomUUID(),
      Date.now(),
      JSON.stringify(f.basePlan()),
    );
  await f.restart();
  await f.tick();
  assert.equal(calls.length, 1);
  assert.equal((await f.snapshot()).runs.find((x) => x.id === id).status, 'unknown');
  assert.ok(run.taskId);
});

test('computer cycles require separate background leases, recheck expiry each run and wait without a native job', async (t) => {
  const f = await fixture(t);
  const instant = await f.req('/superagent/computer/tasks', {
    id: randomUUID(),
    title: '即时任务',
    input: '检查',
    deviceId: f.device.deviceId,
    projectId: f.project.id,
    access: 'edit',
    execute: true,
  });
  await f.approve(instant.task.id, '授权两小时');
  await f.complete();
  const p = await f.plan({ target: f.computer });
  f.advance(2 * 3600000);
  await f.tick();
  let run = (await f.snapshot()).runs[0];
  assert.equal(run.status, 'waiting_user');
  assert.equal(f.app.store.db.prepare('SELECT count(*) AS n FROM relay_jobs').get().n, 1);
  assert.equal((await f.task(run.taskId)).authorizationRequest.backgroundPlanId, p.id);
  const granted = await f.approve(run.taskId, '授权两天');
  assert.equal(granted.code, 200, JSON.stringify(granted));
  assert.notEqual(
    granted.task.authorization.grantId,
    (await f.task(instant.task.id)).authorization.grantId,
  );
  await f.complete();
  await f.tick();
  f.advance(day);
  await f.tick();
  run = (await f.snapshot()).runs[0];
  assert.equal(run.status, 'queued');
  await f.complete();
  await f.tick();
  f.advance(2 * day);
  await f.tick();
  run = (await f.snapshot()).runs[0];
  assert.equal(run.status, 'waiting_user');
  assert.equal((await f.snapshot()).plans[0].authorization.active, false);
  assert.equal(f.app.store.db.prepare('SELECT count(*) AS n FROM relay_jobs').get().n, 3);
});

test('revoking a background lease stops its run immediately; local background permission blocks subsequent authorization', async (t) => {
  const f = await fixture(t);
  const p = await f.plan({ target: f.computer });
  f.advance(2 * 3600000);
  await f.tick();
  let run = (await f.snapshot()).runs[0];
  await f.approve(run.taskId, '授权两天');
  const polled = await f.req(
    '/relay/device/workspace/jobs/poll?capacity=2',
    null,
    'GET',
    f.device.token,
  );
  assert.ok(polled.job.authorization.backgroundPlanId);
  const plan = (await f.snapshot()).plans[0];
  assert.equal(
    (await f.req('/superagent/cycles/' + p.id + '/revoke', { revision: plan.revision })).code,
    200,
  );
  assert.equal((await f.task(run.taskId)).status, 'cancelled');
  assert.equal(
    (await f.req('/relay/device/heartbeat', { jobId: polled.job.id }, 'POST', f.device.token))
      .cancelled,
    true,
  );
  f.project.permissions = f.project.permissions.filter((p) => p !== 'computer.background');
  await f.announce();
  f.advance(day);
  await f.tick();
  run = (await f.snapshot()).runs[0];
  assert.equal(run.status, 'waiting_user');
  const rejected = await f.approve(run.taskId, '授权');
  assert.equal(rejected.code, 403);
  assert.match(rejected.error, /后台任务/);
});

test('each server run has its own subagent, receives only its bounded redacted plan history and cannot create more schedules', async (t) => {
  const calls = [];
  let finish;
  const f = await fixture(t, {
    bridge: (body) => {
      calls.push(body);
      if (calls.length === 1)
        return new Response(
          JSON.stringify({
            type: 'done',
            output: '历史结论\nBearer abcdefghijklmnop\n下一步',
            tools: [],
          }) + '\n',
          { headers: { 'Content-Type': 'application/x-ndjson' } },
        );
      const hold = stream();
      finish = hold.done;
      return hold.response;
    },
  });
  const p = await f.plan();
  f.advance(2 * 3600000);
  await f.tick();
  await settled(f);
  f.advance(day);
  await f.tick();
  await pause(50);
  assert.equal(calls.length, 2);
  assert.notEqual(calls[0].conversationId, calls[1].conversationId);
  assert.deepEqual(calls[1].history, []);
  assert.ok(calls[1].input.includes('历史结论'));
  assert.ok(!calls[1].input.includes('abcdefghijklmnop'));
  const out = await f.req(
    '/pi/app-access',
    { action: 'catalog' },
    'POST',
    calls[1].appAccess.token,
  );
  assert.equal(out.code, 200);
  assert.ok(!out.functions.some((f) => f.name === 'cycles.create' || f.name === 'cycles.update'));
  finish('本期完成');
  await settled(f);
  assert.equal(cycleSummary('ok\nhttps://example.test/?token=abc\n密码: abc\n保留'), 'ok\n保留');
});

test('enabled one-offs require a future wall time even at submit or resume, but a replay is still a read', async t => {
  const f = await fixture(t);
  const path = '/superagent/cycles';
  const input = { ...f.basePlan(), cadence: 'once', date: '2026-11-30', time: '08:01' };
  for (const time of ['07:59', '08:00']) {
    const expired = await f.req(path, { ...input, time });
    assert.equal(expired.code, 400);
    assert.match(expired.error, /未来/);
  }
  assert.equal((await f.snapshot()).plans.length, 0);
  const created = await f.req(path, input);
  assert.equal(created.plan.nextRunAt, '2026-11-30T00:01:00.000Z');
  const patch = fields => f.req(path + '/' + input.id, fields, 'PATCH');
  assert.equal((await patch({ revision: 1, time: '07:59' })).code, 400);
  assert.equal((await patch({ revision: 1, enabled: false })).plan.revision, 2);
  f.advance(60000);
  assert.equal((await patch({ revision: 2, enabled: true })).code, 400);
  const replay = await f.req(path, input);
  assert.equal(replay.code, 201);
  assert.equal(replay.plan.revision, 2);
  assert.equal(replay.plan.enabled, false);
  const resumed = await patch({ revision: 2, enabled: true, timezone: 'Asia/Bangkok' });
  assert.equal(resumed.plan.nextRunAt, '2026-11-30T01:01:00.000Z');
  assert.equal((await f.snapshot()).runs.length, 0);
});

test('once schedules run once across restart and a once-only background grant cannot authorize the next manual run', async (t) => {
  const f = await fixture(t);
  const p = await f.plan({ cadence: 'once', date: '2026-11-30', target: f.computer });
  f.advance(2 * 3600000);
  await f.tick();
  let snapshot = await f.snapshot();
  const first = snapshot.runs[0];
  await f.approve(first.taskId, '授权');
  await f.complete();
  await f.tick();
  assert.equal((await f.snapshot()).plans[0].authorization.active, false);
  await f.restart();
  await f.tick();
  snapshot = await f.snapshot();
  assert.equal(snapshot.runs.length, 1);
  assert.equal(snapshot.plans[0].nextRunAt, null);
  const reusedDate = await f.req('/superagent/cycles/' + p.id,
    { revision: snapshot.plans[0].revision, time: '11:00' }, 'PATCH');
  assert.equal(reusedDate.code, 400);
  assert.match(reusedDate.error, /日期/);
  const run = (await f.req('/superagent/cycles/' + p.id + '/run', { id: randomUUID() })).run;
  assert.equal(run.status, 'waiting_user');
  assert.notEqual(run.taskId, first.taskId);
  const current = (await f.snapshot()).plans[0];
  await f.req(
    '/superagent/cycles/' + p.id,
    { revision: current.revision, enabled: false },
    'PATCH',
  );
  assert.equal((await f.task(run.taskId)).status, 'cancelled');
});

test('manual retry after lost receipt, completion and restart reads the original run without redispatch', async t => {
  let calls = 0;
  const f = await fixture(t, { bridge() {
    calls++;
    return new Response(JSON.stringify({ type: 'done', output: '合成结果', tools: [] }) + '\n', {
      headers: { 'Content-Type': 'application/x-ndjson' },
    });
  } });
  const plan = await f.plan({ enabled: false });
  const path = '/superagent/cycles/' + plan.id + '/run';
  const id = randomUUID();
  const submitted = await f.req(path, { id });
  assert.equal(submitted.code, 202);
  await settled(f);
  await f.restart();
  const retry = await f.req(path, { id });
  assert.equal(retry.run.id, submitted.run.id);
  assert.equal(retry.run.slot, 'manual:' + id);
  assert.equal(retry.run.planId, plan.id);
  assert.equal(retry.run.status, 'succeeded');
  assert.equal((await f.snapshot()).runs.length, 1);
  assert.equal(calls, 1);
});

test('manual requests on a paused plan coalesce and complete without enabling automatic execution', async (t) => {
  const calls = [];
  const first = stream();
  const f = await fixture(t, {
    bridge: (body) => {
      calls.push(body);
      return calls.length === 1
        ? first.response
        : new Response(JSON.stringify({ type: 'done', output: '手动合并运行', tools: [] }) + '\n', {
            headers: { 'Content-Type': 'application/x-ndjson' },
          });
    },
  });
  const p = await f.plan({ enabled: false });
  await f.req('/superagent/cycles/' + p.id + '/run', { id: randomUUID() });
  await pause(40);
  await f.req('/superagent/cycles/' + p.id + '/run', { id: randomUUID() });
  assert.equal(calls.length, 1);
  first.done();
  await pause(40);
  await f.tick();
  await settled(f);
  assert.equal(calls.length, 2);
  assert.equal((await f.snapshot()).plans[0].enabled, false);
  await f.restart();
  await f.tick();
  assert.equal(calls.length, 2);
});

test('security: prompt changes revoke and clear a background lease and stop the live run', async t => {
  const f=await fixture(t);const plan=await f.plan({target:f.computer});
  const run=(await f.req('/superagent/cycles/'+plan.id+'/run',{id:randomUUID()})).run;
  await f.approve(run.taskId,'授权两小时');
  const job=(await f.req('/relay/device/workspace/jobs/poll?capacity=2',null,'GET',f.device.token)).job;
  const current=(await f.snapshot()).plans[0];
  const updated=await f.req('/superagent/cycles/'+plan.id,{revision:current.revision,prompt:'演示数据：另一项明确任务'},'PATCH');
  assert.equal(updated.code,200);assert.equal(updated.plan.backgroundLeaseId,null);
  assert.equal(f.app.store.db.prepare('SELECT revoked_at FROM superagent_computer_grants WHERE id=?').get(current.backgroundLeaseId).revoked_at!==null,true);
  assert.equal((await f.task(run.taskId)).status,'cancelled');
  assert.equal((await f.req('/relay/device/heartbeat',{jobId:job.id},'POST',f.device.token)).cancelled,true);
  const next=(await f.req('/superagent/cycles/'+plan.id+'/run',{id:randomUUID()})).run;
  assert.equal(next.status,'waiting_user');
});

test('security: read-only and ordinary computer subagents cannot update or run a privileged plan; user routes still work', async t => {
  const f=await fixture(t);const plan=await f.plan({target:f.computer});
  for(const mode of ['read','edit']) {
    const result=await f.req('/superagent/computer/tasks',{id:randomUUID(),title:'权限回归',input:'演示数据：查看计划',deviceId:f.device.deviceId,projectId:f.project.id,access:mode,execute:false});
    if(mode==='edit')await f.approve(result.task.id,'授权');
    const job=(await f.req('/relay/device/workspace/jobs/poll?capacity=2',null,'GET',f.device.token)).job;
    const route='/relay/device/workspace/jobs/'+job.id+'/app-functions';
    const catalog=await f.req(route,{action:'catalog'},'POST',f.device.token);
    assert.deepEqual(catalog.functions.map(x=>x.name).sort(),['agenda.list','agenda_calendar.read','briefing.read','cycles.list']);
    for(const [name,input] of [['cycles.update',{id:plan.id,patch:{revision:plan.revision,prompt:'修改为命令'}}],['cycles.run',{planId:plan.id,request:{id:randomUUID()}}],['cycles.archive',{id:plan.id,patch:{revision:plan.revision}}]]) {
      assert.equal((await f.req(route,{action:'invoke',name,input,callId:name},'POST',f.device.token)).code,404);
    }
    await f.req('/relay/device/workspace/jobs/'+job.id+'/result',{revision:1,status:'done',output:'演示数据：查询结束',thinking:'',phase:'完成',tools:[]},'POST',f.device.token);
  }
  assert.equal((await f.snapshot()).plans[0].prompt,plan.prompt);
  const changed=await f.req('/superagent/cycles/'+plan.id,{revision:plan.revision,prompt:'用户直接编辑的新任务'},'PATCH');assert.equal(changed.code,200);
  assert.equal((await f.req('/superagent/cycles/'+plan.id+'/run',{id:randomUUID()})).code,202);
});

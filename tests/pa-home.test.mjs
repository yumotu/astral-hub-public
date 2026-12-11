import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/index.mjs';

const at = Date.parse('2026-12-11T04:00:00.000Z');
const stamp = new Date(at).toISOString();
const adminToken = 'pa-home-device-token-not-an-account-session';
const secretText = 'private original body, tool input and report';
const cacheControl = 'private, no-store';

function snapshot(db) {
  const schema = db
    .prepare('SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name')
    .all();
  const tables = schema.filter(({ type }) => type === 'table').map(({ name }) => name);
  const contents = Object.fromEntries(
    tables.map((name) => {
      const rows = db.prepare('SELECT * FROM "' + name.replaceAll('"', '""') + '"').all();
      return [name, rows.map((row) => JSON.stringify(row)).sort()];
    }),
  );
  return { schema, contents };
}

test('PA home prioritizes durable waits, active due agenda and unread records through the authenticated HTTP route', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'astral-pa-home-'));
  const calls = { model: 0, pi: 0, dphRefresh: 0, dphAvailable: 0, dphIO: 0, runtime: 0 };
  const unexpected = (key) => () => {
    calls[key]++;
    throw new Error('unexpected side effect');
  };
  const app = await createApp({
    token: adminToken,
    dataDir,
    now: () => at,
    startInvestmentScheduler: false,
    startBriefings: false,
    startFocusRadar: false,
    startPersonalSchedules: false,
    startSuperagentDph: false,
    notifications: { start: false },
    aiConfig: { apiKey: 'fake', fetch: unexpected('model') },
    piConfig: {
      url: 'http://pa-fixture.invalid',
      token: 'fake',
      fetch: (url) =>
        new URL(url).pathname === '/schedules/pending'
          ? Response.json({ runs: [] }) // The legacy Pi pump polls independently of HTTP handlers.
          : unexpected('pi')(),
    },
    subagentAdapters: { Pi: { start: unexpected('runtime') } },
    superagentDphTransport: {
      ownerId: 'synthetic',
      target: {},
      available: async () => {
        calls.dphAvailable++;
        return true;
      },
      history: unexpected('dphIO'),
    },
  });
  app.superagentDph.refresh = unexpected('dphRefresh');
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise((resolve) => app.server.close(resolve));
    await rm(dataDir, { recursive: true, force: true });
  });
  const { db } = app.store;
  const request = async (path, token, method = 'GET', data) => {
    const response = await fetch('http://127.0.0.1:' + app.server.address().port + '/api/' + path, {
      method,
      headers: {
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(data ? { 'Content-Type': 'application/json' } : {}),
      },
      body: data ? JSON.stringify(data) : undefined,
    });
    return {
      status: response.status,
      cache: response.headers.get('cache-control'),
      body: await response.json(),
    };
  };
  const created = await request('auth/bootstrap', adminToken, 'POST', {
    username: 'pahomeowner',
    password: 'pa-fixture-password',
    displayName: 'PA Home Owner',
    adminToken,
  });
  assert.equal(created.status, 201);
  const {
    token,
    user: { id: owner },
  } = created.body;

  const addTask = db.prepare(`INSERT INTO superagent_tasks
    (owner,id,title,input,runtime,status,report,attention,revision,created_at,updated_at,project_id,conversation_id)
    VALUES(?,?,?,?,'Pi',?,?,?,2,?,?,?,?)`);
  function task(status, title, { project = null, conversation = null } = {}) {
    const id = randomUUID();
    addTask.run(
      owner,
      id,
      title,
      secretText,
      status,
      secretText,
      secretText,
      stamp,
      stamp,
      project,
      conversation,
    );
    return id;
  }
  const waiting = task('waiting_user', '真实请求');
  for (const status of ['unknown', 'cancelled', 'failed', 'succeeded', 'queued', 'running'])
    task(status, '旧待确认文案 ' + status);
  const hiddenProject = task('waiting_user', '无当前权限的项目任务', { project: 'hidden-project' });
  const resolved = task('waiting_user', '已回答的 Pi 提问');
  db.prepare('UPDATE superagent_tasks SET conversation_id=? WHERE owner=? AND id=?').run(
    resolved,
    owner,
    resolved,
  );
  db.prepare('INSERT INTO agent_conversation_bindings VALUES(?,?,?,?)').run(
    owner,
    'server',
    resolved,
    JSON.stringify({
      version: 1,
      backend: 'pi',
      transport: 'server',
      location: 'server',
      deviceId: null,
      connectionId: null,
      projectId: null,
      sessionKey: 'fixture',
    }),
  );
  const piId = randomUUID();
  db.prepare('INSERT INTO superagent_pi_tasks VALUES(?,?,?,?)').run(
    owner,
    resolved,
    piId,
    'receipt',
  );
  db.prepare('INSERT INTO pi_tasks(owner,id,conversation_id,payload,state) VALUES(?,?,?,?,?)').run(
    owner,
    piId,
    resolved,
    '{}',
    JSON.stringify({ status: 'running', uiRequests: [{ status: 'answered' }] }),
  );
  const dph = task('waiting_user', '旧 DPH 提问无工作区授权证据');
  db.prepare("UPDATE superagent_tasks SET runtime='DPH' WHERE owner=? AND id=?").run(owner, dph);
  db.prepare(
    `INSERT INTO superagent_dph_tasks(owner,task_id,session_id,prompt_id,state,boot_id,created_at)
    VALUES(?,?,?,?,'accepted','previous-boot',?)`,
  ).run(owner, dph, randomUUID(), randomUUID(), at);

  const addAgenda = db.prepare(`INSERT INTO superagent_agenda_items
    (owner,id,kind,title,date,time,notes,done,archived_at,created_at,updated_at,creation_digest)
    VALUES(?,?,?,?,?,NULL,?,?,?,?,?,?)`);
  function agenda(title, date, { kind = 'todo', done = 0, archived = null } = {}) {
    const id = randomUUID();
    addAgenda.run(owner, id, kind, title, date, secretText, done, archived, stamp, stamp, id);
    return id;
  }
  const overdue = agenda('逾期待办', '2026-12-10');
  const due = agenda('近期日程', '2026-12-14', { kind: 'event' });
  agenda('已完成', '2026-12-10', { done: 1 });
  agenda('已归档', '2026-12-11', { archived: stamp });
  agenda('无日期', null);
  agenda('较远日程', '2026-12-23', { kind: 'event' });
  agenda('已过去的日程', '2026-12-10', { kind: 'event' });

  const briefing = randomUUID(),
    oldBriefing = randomUUID(),
    manualBriefing = randomUUID();
  const briefingRow = db.prepare(
    "INSERT INTO personal_briefing_runs VALUES(?,?,?,?,'succeeded',?,?,?)",
  );
  const noticeRow = db.prepare(
    'INSERT INTO app_notifications(owner,id,dedupe,payload,created_at,read_at) VALUES(?,?,?,?,?,?)',
  );
  for (const [id, kind, slot, readAt] of [
    [briefing, 'scheduled', 'current-slot', null],
    [oldBriefing, 'scheduled', 'read-slot', stamp],
    [manualBriefing, 'manual', null, null],
  ]) {
    briefingRow.run(owner, id, kind, slot, at - 10, at - 5, secretText);
    if (slot)
      noticeRow.run(
        owner,
        randomUUID(),
        'personal-briefing:' + slot,
        JSON.stringify({ target: { type: 'superagent-briefing', runId: id } }),
        stamp,
        readAt,
      );
  }
  const radar = randomUUID(),
    readRadar = randomUUID();
  for (const [id, noticeId, readAt] of [
    [radar, 'shared-notice', null],
    [randomUUID(), 'shared-notice', null],
    [readRadar, 'read-notice', stamp],
  ]) {
    const rule = randomUUID();
    db.prepare(
      `INSERT INTO focus_radar_rules(owner,id,title,keywords,source,enabled,revision,cursor,created_at,updated_at)
      VALUES(?,?,'关注规则','[]','all',1,1,0,?,?)`,
    ).run(owner, rule, stamp, stamp);
    db.prepare(
      `INSERT INTO focus_radar_items(owner,id,rule_id,notice_id,notice_seq,source,title,summary,
      matched_keyword,observed_at,read_at) VALUES(?,?,?,?,1,'mail','关注动态',?,'关键字',?,?)`,
    ).run(owner, id, rule, noticeId, secretText, stamp, readAt);
  }
  db.prepare("INSERT INTO account_memories VALUES(?,?,?,?,'fact','account','{}',1,0,?,?)").run(
    owner,
    randomUUID(),
    '首页不取这条记忆标题',
    secretText,
    at,
    at,
  );
  db.prepare(
    `INSERT INTO personal_schedule_runs(owner,id,plan_id,slot,task_id,status,config,scheduled_at)
    VALUES(?,?,?,?,?,'running',?,?)`,
  ).run(
    owner,
    randomUUID(),
    randomUUID(),
    'fixture',
    randomUUID(),
    JSON.stringify({
      name: '待核对周期',
      target: { kind: 'server', runtime: 'Pi', projectId: null },
    }),
    at,
  );

  await t.test(
    'auth, private cache, priority, allow-listed wire fields and zero GET side effects',
    async () => {
      const before = snapshot(db);
      const beforeCalls = { ...calls };
      for (const bearer of [undefined, adminToken, 'wrong-token']) {
        for (const route of ['personal-agent/home', 'personal-agent/timeline']) {
          const reply = await request(route, bearer);
          assert.equal(reply.status, 401);
          assert.equal(reply.cache, cacheControl);
        }
      }
      const reply = await request('personal-agent/home', token);
      assert.equal(reply.status, 200);
      assert.equal(reply.cache, cacheControl);
      assert.equal(reply.body.asOf, stamp);
      assert.deepEqual(reply.body.sources, {
        task: 'ok',
        agenda: 'ok',
        briefing: 'ok',
        radar: 'ok',
      });
      assert.deepEqual(
        reply.body.cards.map((x) => x.id),
        [waiting, overdue, due],
      );
      for (const [card, source] of reply.body.cards.map((card, i) => [
        card,
        i === 0 ? 'task' : 'agenda',
      ])) {
        assert.deepEqual(Object.keys(card).sort(), [
          'action',
          'id',
          'kind',
          'occurredAt',
          'reason',
          'sourceRef',
          'title',
        ]);
        assert.deepEqual(card.sourceRef, { type: source, id: card.id });
        assert.deepEqual(card.action, { type: 'open-' + source });
        assert.equal(card.occurredAt, stamp);
      }
      const attention = await request('personal-agent/timeline?kind=attention', token);
      assert.deepEqual(
        attention.body.items.map((x) => x.id),
        [waiting],
      );
      assert.deepEqual(attention.body.sources, { task: 'ok' });
      const timeline = await request('personal-agent/timeline', token);
      assert.equal(timeline.status, 200);
      assert.match(JSON.stringify(timeline.body), /待核对周期/);
      const serialized = JSON.stringify([reply.body, timeline.body]);
      for (const privateValue of [secretText, hiddenProject, dph])
        assert.ok(!serialized.includes(privateValue));
      assert.ok(!JSON.stringify(reply.body).includes('首页不取这条记忆标题'));
      assert.deepEqual(snapshot(db), before);
      assert.deepEqual(calls, beforeCalls);
    },
  );

  await t.test(
    'expired due items expose only genuine unread briefs and deduplicated radar signals',
    async () => {
      db.prepare("UPDATE superagent_tasks SET status='cancelled' WHERE owner=? AND id=?").run(
        owner,
        waiting,
      );
      db.prepare(
        'UPDATE superagent_agenda_items SET archived_at=? WHERE owner=? AND id IN (?,?)',
      ).run(stamp, owner, overdue, due);
      const reply = await request('personal-agent/home', token);
      assert.deepEqual(
        reply.body.cards.map((x) => x.kind),
        ['radar', 'briefing'],
      );
      assert.equal(reply.body.cards[1].id, briefing);
      assert.ok(
        ![oldBriefing, manualBriefing, readRadar].some((id) =>
          reply.body.cards.some((card) => card.id === id),
        ),
      );
      assert.ok(!JSON.stringify(reply.body).includes(secretText));
      const missing = await request('personal-agent/home', token, 'POST');
      assert.equal(missing.status, 405);
      assert.equal(missing.cache, cacheControl);
    },
  );

  await t.test(
    'source failure leaves the remaining sources readable and no internal details in the response',
    async () => {
      db.exec('ALTER TABLE focus_radar_items RENAME TO fixture_radar_source_unavailable');
      try {
        const reply = await request('personal-agent/home', token);
        assert.equal(reply.status, 200);
        assert.deepEqual(reply.body.sources, {
          task: 'ok',
          agenda: 'ok',
          briefing: 'ok',
          radar: 'unavailable',
        });
        assert.deepEqual(
          reply.body.cards.map((x) => x.id),
          [briefing],
        );
        assert.doesNotMatch(
          JSON.stringify(reply.body),
          /fixture_radar_source|no such table|SELECT/,
        );
      } finally {
        db.exec('ALTER TABLE fixture_radar_source_unavailable RENAME TO focus_radar_items');
      }
    },
  );
});

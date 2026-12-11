import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/index.mjs';

const at = Date.parse('2026-12-11T04:00:00.000Z');
const stamp = new Date(at).toISOString();
const token = 'pa-timeline-admin-device-fixture-token';
const id = (number) => '34b840cb-c4ca-4917-892c-' + String(number).padStart(12, '0');

test('PA timeline applies the authenticated cursor, total order and live scope on each HTTP request', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'astral-pa-timeline-'));
  let now = at;
  const app = await createApp({
    token,
    dataDir,
    now: () => now,
    startInvestmentScheduler: false,
    startPersonalSchedules: false,
    startSuperagentDph: false,
    startBriefings: false,
    startFocusRadar: false,
    notifications: { start: false },
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise((resolve) => app.server.close(resolve));
    await rm(dataDir, { recursive: true, force: true });
  });
  const { db } = app.store;
  const request = async (path, bearer, payload, method = payload ? 'POST' : 'GET') => {
    const response = await fetch('http://127.0.0.1:' + app.server.address().port + '/api/' + path, {
      method,
      headers: {
        Authorization: 'Bearer ' + bearer,
        ...(payload ? { 'Content-Type': 'application/json' } : {}),
      },
      body: payload ? JSON.stringify(payload) : undefined,
    });
    return {
      status: response.status,
      cache: response.headers.get('cache-control'),
      body: await response.json(),
    };
  };
  const ownerLogin = await request('auth/bootstrap', token, {
    username: 'patimelineowner',
    displayName: 'PA Timeline Owner',
    password: 'timeline-fixture-password',
    adminToken: token,
  });
  assert.equal(ownerLogin.status, 201);
  const invite = await request('auth/invitations', ownerLogin.body.token, {});
  assert.equal(invite.status, 201);
  const memberLogin = await request('auth/register', token, {
    username: 'patimelinemember',
    displayName: 'PA Timeline Member',
    password: 'timeline-fixture-password',
    invite: invite.body.code,
  });
  assert.equal(memberLogin.status, 201);
  const owner = ownerLogin.body.user.id,
    member = memberLogin.body.user.id;
  const timeline = (params = '', bearer = ownerLogin.body.token) =>
    request('personal-agent/timeline' + params, bearer);
  const home = (bearer = ownerLogin.body.token) => request('personal-agent/home', bearer);
  const addTask = db.prepare(`INSERT INTO superagent_tasks
    (owner,id,title,input,runtime,status,project_id,conversation_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)`);
  const addAgenda = db.prepare(`INSERT INTO superagent_agenda_items
    (owner,id,kind,title,date,notes,created_at,updated_at,creation_digest) VALUES(?,?,'todo',?,'2026-12-13','',?,?,?)`);
  const addMemory = db.prepare(
    "INSERT INTO account_memories VALUES(?,?,?,'private memory original','fact',?,'{}',1,?,?,?)",
  );
  const addRun = db.prepare(
    "INSERT INTO personal_schedule_runs(owner,id,plan_id,slot,task_id,status,scheduled_at,finished_at,config) VALUES(?,?,?,?,?,'succeeded',?,?,?)",
  );
  const memory = (account, number, label, { scope = 'account', deleted = 0, updated = at } = {}) =>
    addMemory.run(account, id(number), label, scope, deleted, at, updated);

  addTask.run(
    owner,
    id(1),
    '等待确认',
    'private request',
    'Pi',
    'waiting_user',
    null,
    null,
    stamp,
    stamp,
  );
  addTask.run(
    owner,
    id(2),
    '已完成任务',
    'private request',
    'Pi',
    'succeeded',
    null,
    null,
    stamp,
    stamp,
  );
  addAgenda.run(owner, id(1), '日程一', stamp, stamp, 'first');
  addAgenda.run(owner, id(2), '日程二', stamp, stamp, 'second');
  db.prepare("INSERT INTO personal_briefing_runs VALUES(?,?,'manual',NULL,'succeeded',?,?,?)").run(
    owner,
    id(1),
    at,
    at,
    'private full briefing',
  );
  addRun.run(
    owner,
    id(1),
    id(4),
    'scheduled',
    id(2),
    at,
    at,
    JSON.stringify({
      name: '周期回执',
      target: { kind: 'server', runtime: 'Pi', projectId: null },
    }),
  );
  memory(owner, 1, '记忆一');
  memory(owner, 2, '记忆二');
  memory(owner, 3, '记忆已删除', { deleted: 1 });
  memory(owner, 4, '项目记忆无本地权限证据', { scope: 'server:observed' });
  db.prepare('INSERT INTO memory_settings VALUES(?,0)').run(owner);
  db.prepare(
    `INSERT INTO focus_radar_rules(owner,id,title,keywords,source,enabled,revision,cursor,created_at,updated_at)
    VALUES(?,?,'关注','[]','all',1,1,0,?,?)`,
  ).run(owner, id(1), stamp, stamp);
  db.prepare(
    `INSERT INTO focus_radar_items(owner,id,rule_id,notice_id,notice_seq,source,title,summary,matched_keyword,observed_at)
    VALUES(?,?,?,?,1,'mail','动态','private radar original','关键词',?)`,
  ).run(owner, id(1), id(1), 'notice', stamp);

  addTask.run(
    member,
    id(1),
    '第二账号等待',
    'private member input',
    'Pi',
    'waiting_user',
    null,
    null,
    stamp,
    stamp,
  );
  addAgenda.run(member, id(1), '第二账号日程', stamp, stamp, 'member');
  memory(member, 1, '第二账号记忆');

  await t.test(
    'same millisecond orders by kind then bare stable id across all six sources',
    async () => {
      const first = await timeline('?limit=2');
      assert.equal(first.status, 200);
      assert.equal(first.cache, 'private, no-store');
      assert.deepEqual(first.body.sources, {
        task: 'ok',
        agenda: 'ok',
        briefing: 'ok',
        radar: 'ok',
        memory: 'ok',
        cycle: 'ok',
      });
      now++;
      memory(owner, 9, '首屏之后的新记录', { updated: now });
      const items = first.body.items.slice();
      let next = first.body.next;
      for (let page = 0; next && page < 8; page++) {
        const response = await timeline('?limit=2&before=' + encodeURIComponent(next));
        assert.equal(response.status, 200);
        assert.equal(response.body.asOf, stamp);
        items.push(...response.body.items);
        next = response.body.next;
      }
      assert.equal(next, null);
      assert.deepEqual(
        items.map((item) => [item.kind, item.id]),
        [
          ['agenda', id(1)],
          ['agenda', id(2)],
          ['attention', id(1)],
          ['briefing', id(1)],
          ['cycle', id(1)],
          ['memory', id(1)],
          ['memory', id(2)],
          ['radar', id(1)],
          ['task', id(2)],
        ],
      );
      assert.deepEqual(
        new Set(items.map((item) => item.sourceRef.type)),
        new Set(['task', 'agenda', 'briefing', 'radar', 'memory', 'cycle']),
      );
      for (const item of items) {
        const source = item.kind === 'attention' ? 'task' : item.kind;
        assert.equal(item.occurredAt, stamp);
        assert.deepEqual(item.sourceRef, { type: source, id: item.id });
        assert.deepEqual(item.action, { type: 'open-' + source });
      }
      assert.doesNotMatch(JSON.stringify(items), /private|第二账号|已删除|无本地权限证据|首屏之后/);
      assert.equal((await timeline()).body.items[0].id, id(9));

      const second = await timeline('', memberLogin.body.token);
      assert.deepEqual(
        second.body.items.map((item) => item.title),
        ['第二账号日程', '第二账号等待', '第二账号记忆'],
      );
      assert.deepEqual(
        (await home(memberLogin.body.token)).body.cards.map((item) => item.title),
        ['第二账号等待', '第二账号日程'],
      );
    },
  );

  await t.test(
    'filter, bound cursor, malformed input, defaults and unchanged authorization',
    async () => {
      const first = await timeline('?kind=memory&limit=1');
      assert.equal(first.status, 200);
      assert.deepEqual(first.body.sources, { memory: 'ok' });
      assert.equal(first.body.items[0].id, id(9));
      const cursor = first.body.next;
      assert.ok(cursor);
      const tampered = (cursor[0] === 'A' ? 'B' : 'A') + cursor.slice(1);
      const invalidQueries = [
        '?kind=',
        '?kind=bad',
        '?kind=memory&kind=memory',
        '?limit=1&li%6dit=1',
        '?limit=51',
        '?limit=0',
        '?limit=1.5',
        '?limit=01',
        '?limit=',
        '?before=',
        '?before=not-valid',
        '?foo=1',
        '?kind=memory&before=' + tampered,
        '?before=' + cursor,
        '?kind=agenda&before=' + cursor,
        '?kind=memory&before=' + cursor + '&before=' + cursor,
      ];
      for (const query of invalidQueries) {
        const reply = await timeline(query);
        assert.equal(reply.status, 400, query);
        assert.equal(reply.cache, 'private, no-store');
      }
      const crossed = await timeline('?kind=memory&before=' + cursor, memberLogin.body.token);
      assert.equal(crossed.status, 400);
      const tail = await timeline('?limit=50&kind=memory&before=' + cursor);
      assert.deepEqual(
        tail.body.items.map((item) => item.id),
        [id(1), id(2)],
      );
      assert.equal(tail.body.next, null);

      for (let n = 101; n <= 155; n++) memory(member, n, '分页条目 ' + n);
      const memberBearer = memberLogin.body.token;
      const defaultPage = await timeline('?kind=memory', memberBearer);
      const maxPage = await timeline('?kind=memory&limit=50', memberBearer);
      assert.equal(defaultPage.body.items.length, 20);
      assert.equal(maxPage.body.items.length, 50);
      assert.ok(maxPage.body.next);
      const memberTail = await timeline('?kind=memory&before=' + maxPage.body.next, memberBearer);
      assert.equal(memberTail.body.items.length, 6);
      assert.equal(memberTail.body.next, null);
    },
  );

  await t.test(
    'record visibility and revoked Relay ACL are rechecked for old cursors',
    async () => {
      const device = randomUUID(),
        project = randomUUID(),
        job = randomUUID();
      const target = {
        kind: 'computer',
        deviceId: device,
        projectId: project,
        access: 'edit',
        execute: false,
      };
      db.prepare(
        `INSERT INTO relay_devices(id,owner,name,platform,root_label,allow_write,token_hash,expires,last_seen,created_at)
      VALUES(?,?,'合成电脑','darwin','fixture',1,?,?,?,?)`,
      ).run(device, owner, randomUUID(), at + 80000, at, stamp);
      db.prepare(
        "INSERT INTO relay_projects(device_id,id,name,allow_write,permissions) VALUES(?,?,'合成项目',1,?)",
      ).run(device, project, JSON.stringify(['file.read', 'file.write', 'computer.background']));
      addTask.run(
        owner,
        id(7),
        '已配对项目的真实待授权',
        'private request',
        'Remote',
        'waiting_user',
        project,
        id(7),
        stamp,
        stamp,
      );
      db.prepare(
        `INSERT INTO superagent_computer_tasks(owner,task_id,device_id,project_id,access,execute,job_id,state,signature)
      VALUES(?,?,?,?,'edit',0,?,'prepared','fixture')`,
      ).run(owner, id(7), device, project, job);
      memory(owner, 8, '合成项目记忆', { scope: 'computer:' + device + ':' + project });
      addRun.run(
        owner,
        id(7),
        id(7),
        'relay-slot',
        id(7),
        at,
        at,
        JSON.stringify({ name: '合成项目周期', target }),
      );
      db.prepare(
        `INSERT INTO focus_radar_items(owner,id,rule_id,notice_id,notice_seq,source,title,summary,matched_keyword,target,observed_at)
      VALUES(?,?,?,?,2,'assistant','合成项目的雷达','','命中',?,?)`,
      ).run(
        owner,
        id(7),
        id(1),
        'project-notice',
        JSON.stringify({ type: 'superagent-cycle', runId: id(7) }),
        stamp,
      );

      const scoped = await timeline();
      assert.deepEqual(
        scoped.body.items
          .filter((item) => /合成项目|已配对/.test(item.title))
          .map(({ kind }) => kind),
        ['attention', 'cycle', 'memory', 'radar'],
      );
      assert.ok((await home()).body.cards.some((item) => item.id === id(7)));
      const first = await timeline('?kind=attention&limit=1');
      assert.deepEqual(
        first.body.items.map((item) => item.id),
        [id(1)],
      );
      assert.ok(first.body.next);

      const changePermissions = db.prepare(
        'UPDATE relay_projects SET permissions=? WHERE device_id=? AND id=?',
      );
      changePermissions.run(JSON.stringify(['file.write', 'computer.background']), device, project);
      assert.doesNotMatch(JSON.stringify((await timeline()).body), /合成项目|已配对/);
      changePermissions.run(
        JSON.stringify(['file.read', 'file.write', 'computer.background']),
        device,
        project,
      );
      assert.ok((await home()).body.cards.some((item) => item.id === id(7)));

      db.prepare('UPDATE relay_projects SET revoked=1 WHERE device_id=? AND id=?').run(
        device,
        project,
      );
      const after = await timeline('?kind=attention&before=' + first.body.next);
      assert.equal(after.status, 200);
      assert.deepEqual(after.body.items, []);
      assert.equal(after.body.next, null);
      assert.doesNotMatch(JSON.stringify((await timeline()).body), /合成项目|已配对/);
      assert.doesNotMatch(JSON.stringify((await home()).body), /合成项目|已配对/);
    },
  );

  await t.test(
    'radar timeline only links records present in the original radar snapshot',
    async () => {
      const addRadar = db.prepare(`
      INSERT INTO focus_radar_items(owner,id,rule_id,notice_id,notice_seq,source,title,summary,matched_keyword,observed_at,read_at,saved_at)
      VALUES(?,?,?,?,?,'mail',?,'','关键词',?,?,?)
    `);
      for (let n = 200; n < 366; n++) {
        addRadar.run(
          owner,
          id(n),
          id(1),
          'notice-' + n,
          n,
          '雷达 ' + n,
          stamp,
          n === 201 ? null : stamp,
          n === 202 ? stamp : null,
        );
      }
      const source = await request('focus-radar', ownerLogin.body.token);
      assert.equal(source.status, 200);
      const visible = new Set(source.body.items.map((item) => item.id));
      assert.ok(!visible.has(id(200)) && visible.has(id(201)) && visible.has(id(202)));
      const page = await timeline('?kind=radar&limit=50');
      const ids = page.body.items.map((item) => item.id);
      assert.ok(ids.every((entry) => visible.has(entry)));
      assert.ok(!ids.includes(id(200)) && ids.includes(id(201)) && ids.includes(id(202)));
    },
  );

  await t.test(
    'one unavailable source does not expose its error or invalidate a timeline',
    async (sourceTest) => {
      const prepare = db.prepare;
      // Fail only the projection read, leaving tables available to background jobs.
      async function withUnavailableSource(table, read) {
        const query = new RegExp('\\bFROM\\s+' + table + '\\b', 'i');
        const mock = sourceTest.mock.method(db, 'prepare', function (sql) {
          return prepare.call(this, query.test(sql) ? 'SELECT 1 FROM timeline_fixture_unavailable' : sql);
        });
        try {
          await read();
        } finally {
          mock.mock.restore();
        }
      }
      await withUnavailableSource('account_memories', async () => {
        const all = await timeline();
        assert.equal(all.status, 200);
        assert.equal(all.body.sources.memory, 'unavailable');
        assert.ok(all.body.items.some(({ kind }) => kind === 'agenda'));
        assert.doesNotMatch(JSON.stringify(all.body), /fixture_unavailable|no such table|SELECT/);
        const filtered = await timeline('?kind=memory');
        assert.deepEqual(filtered.body, {
          items: [],
          next: null,
          asOf: new Date(now).toISOString(),
          sources: { memory: 'unavailable' },
        });
      });
      await withUnavailableSource('superagent_tasks', async () => {
        const all = await timeline();
        assert.equal(all.body.sources.task, 'unavailable');
        assert.equal(all.body.sources.cycle, 'ok');
        assert.equal(all.body.sources.radar, 'ok');
        assert.ok(all.body.items.some(({ title }) => title === '周期回执'));
      });
      const logout = await request('auth/logout', memberLogin.body.token, undefined, 'POST');
      assert.equal(logout.status, 200);
      assert.equal((await timeline('', memberLogin.body.token)).status, 401);
    },
  );
});

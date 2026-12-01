import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { createPersonalBriefings } from '../server/personal-briefings.mjs';
import { createApp } from '../server/index.mjs';

function fixture(t, date) {
  const root = mkdtempSync(join(tmpdir(), 'astral-briefing-test-'));
  const path = join(root, 'test.db');
  const owner = randomUUID();
  let at = Date.parse(date);
  let sourceFails = false;
  let deliveryFails = false;
  let db;
  let service;
  function open() {
    db = new DatabaseSync(path);
    db.exec('CREATE TABLE IF NOT EXISTS notices (owner TEXT, key TEXT, data TEXT, UNIQUE(owner,key))');
    service = createPersonalBriefings(db, {
      now: () => at, start: false,
      agenda: {
        briefItems(actor, today, upcoming) {
          if (sourceFails) throw new Error('sensitive SQL trace');
          return actor === owner ? [
            { kind: 'event', title: '项目会议', date: today, time: '13:00' },
            { kind: 'event', title: '七日内活动', date: upcoming },
            { kind: 'todo', title: '完成资料', date: '2025-12-31', done: false },
            { kind: 'todo', title: '已完成的资料', date: today, done: true },
          ] : [];
        },
      },
      goals: {
        list: (actor) => actor === owner ? [
          { title: '长期项目', status: 'active', steps: [{ status: 'pending', title: '找伙伴' }] },
          { title: '已暂停目标', status: 'paused', steps: [] },
        ] : [],
      },
      notifications: {
        publish(actor, notice, key) {
          if (deliveryFails) throw new Error('sensitive delivery trace');
          db.prepare('INSERT OR IGNORE INTO notices VALUES(?,?,?)').run(actor, key, JSON.stringify(notice));
        },
      },
    });
  }
  function close() {
    service.close();
    db.close();
  }
  open();
  t.after(() => {
    close();
    rmSync(root, { recursive: true, force: true });
  });
  return {
    owner, get service() { return service; },
    set(date) { at = Date.parse(date); },
    nextDay() { at += 86_400_000; },
    sourceError() { sourceFails = true; },
    deliveryError() { deliveryFails = true; },
    restart() { close(); open(); },
    notices() { return db.prepare('SELECT owner,key,data FROM notices').all().map(row => ({ ...row, data: JSON.parse(row.data) })); },
  };
}

function settings(overrides = {}) {
  return { revision: 0, cadence: 'daily', weekday: 1, time: '09:00', timezone: 'Asia/Shanghai', enabled: true, ...overrides };
}

test('scheduled briefings use the saved timezone, catch up one occurrence, and persist notifications across restarts', (t) => {
  const f = fixture(t, '2026-11-30T00:40:00Z');
  const saved = f.service.save(f.owner, settings());
  assert.equal(saved.schedule.nextRunAt, '2026-11-30T01:00:00.000Z');
  assert.equal(saved.schedule.revision, 1);
  assert.deepEqual(f.service.save(f.owner, settings()), saved);
  assert.throws(() => f.service.save(f.owner, settings({ time: '10:00' })), { status: 409 });
  f.service.tick();
  assert.deepEqual(f.notices(), []);

  f.restart();
  f.set('2026-12-04T01:05:00Z');
  f.service.tick();
  const { runs, schedule } = f.service.snapshot(f.owner);
  assert.equal(schedule.nextRunAt, '2026-12-05T01:00:00.000Z');
  assert.equal(runs.length, 1);
  assert.equal(runs[0].kind, 'scheduled');
  assert.equal(runs[0].status, 'succeeded');
  assert.match(runs[0].report, /2026-12-04（Asia\/Shanghai）/);
  assert.match(runs[0].report, /项目会议/);
  assert.match(runs[0].report, /七日内活动/);
  assert.match(runs[0].report, /逾期 2025-12-31 · 完成资料/);
  assert.match(runs[0].report, /长期项目 · 下一步 找伙伴/);
  assert.doesNotMatch(runs[0].report, /已暂停目标|已完成的资料/);
  assert.deepEqual(f.notices(), [{
    owner: f.owner, key: 'personal-briefing:2026-12-04',
    data: { kind: 'briefing', title: 'SuperAgent 简报已更新', body: '打开星屿查看本次简报。', target: { type: 'superagent-briefing', runId: runs[0].id } },
  }]);
  f.restart();
  f.service.tick();
  assert.deepEqual(f.service.snapshot(f.owner).runs, runs);
  assert.equal(f.notices().length, 1);
  f.service.save(f.owner, settings({ revision: 1, time: '11:00' }));
  f.set('2026-12-04T03:01:00Z');
  f.service.tick();
  assert.deepEqual(f.service.snapshot(f.owner).runs, runs);
  assert.equal(f.notices().length, 1);
  f.service.save(f.owner, settings({ revision: 2, time: '11:00', enabled: false }));
  f.nextDay();
  f.service.tick();
  assert.equal(f.service.snapshot(f.owner).schedule.nextRunAt, null);
  assert.equal(f.notices().length, 1);
});

test('weekly schedules handle spring gaps and repeated fall local times', (t) => {
  const f = fixture(t, '2026-03-07T16:08:00Z');
  const weekly = { cadence: 'weekly', weekday: 7, timezone: 'America/New_York' };
  const saved = f.service.save(f.owner, settings({ ...weekly, time: '02:30' }));
  assert.equal(saved.schedule.nextRunAt, '2026-03-08T07:30:00.000Z');
  f.set('2026-03-08T07:29:00Z');
  f.service.tick();
  assert.equal(f.notices().length, 0);
  f.set('2026-03-08T07:30:00Z');
  f.service.tick();
  assert.equal(f.service.snapshot(f.owner).schedule.nextRunAt, '2026-03-15T06:30:00.000Z');

  f.set('2026-10-31T15:00:00Z');
  const fall = f.service.save(f.owner, settings({ ...weekly, revision: 1, time: '01:30' }));
  assert.equal(fall.schedule.nextRunAt, '2026-11-01T05:30:00.000Z');
  f.set('2026-11-01T05:30:00Z');
  f.service.tick();
  assert.equal(f.notices().length, 2);
  f.set('2026-11-01T06:30:00Z');
  f.service.tick();
  assert.equal(f.notices().length, 2);
  assert.equal(f.service.snapshot(f.owner).schedule.nextRunAt, '2026-11-08T06:30:00.000Z');
});

test('manual runs are account-scoped and idempotent with durable throttling and authenticated lookup', async (t) => {
  const f = fixture(t, '2026-11-29T23:30:00Z');
  const other = randomUUID();
  const id = randomUUID();
  const ownerRun = f.service.runNow(f.owner, { id }).runs[0];
  assert.match(ownerRun.report, /2026-11-30/);
  assert.match(ownerRun.report, /项目会议/);
  assert.deepEqual(f.service.snapshot(other, id), { runs: [], schedule: null });
  assert.doesNotMatch(f.service.runNow(other, { id }).runs[0].report, /项目会议/);
  for (let index = 0; index < 5; index++) f.service.runNow(f.owner, { id: randomUUID() });
  f.restart();
  assert.deepEqual(f.service.runNow(f.owner, { id }).runs.find((run) => run.id === id), ownerRun);
  assert.throws(() => f.service.runNow(f.owner, { id: randomUUID() }), { status: 429 });
  assert.deepEqual(f.notices(), []);

  for (let index = 0; index < 30; index++) {
    f.nextDay();
    f.service.runNow(f.owner, { id: randomUUID() });
  }
  assert.equal(f.service.snapshot(f.owner).runs.some((run) => run.id === id), false);
  const url = new URL(`http://localhost/api/superagent/briefing?run=${id}`);
  const req = { method: 'GET' };
  const response = [];
  const json = (...args) => response.push(args);
  await assert.rejects(() => f.service.handle(req, url, json, null), { status: 401 });
  assert.equal(await f.service.handle(req, url, json, { id: f.owner }), true);
  assert.deepEqual(response[0][1].runs.find((run) => run.id === id), ownerRun);
  assert.throws(() => f.service.save(f.owner, settings({ timezone: '+08:00' })), /IANA/);
  assert.throws(() => f.service.save(f.owner, settings({ timezone: 'Example\/Imaginary' })), /IANA/);
});

test('failed data reads and notification writes leave actionable history and advance the schedule', (t) => {
  const f = fixture(t, '2026-11-30T00:40:00Z');
  f.service.save(f.owner, settings());
  f.deliveryError();
  f.set('2026-11-30T02:00:00Z');
  f.service.tick();
  const failedDelivery = f.service.snapshot(f.owner).runs[0];
  assert.equal(failedDelivery.status, 'failed');
  assert.match(failedDelivery.report, /通知暂时未能写入/);
  assert.match(failedDelivery.report, /项目会议/);
  assert.doesNotMatch(failedDelivery.report, /sensitive/);
  f.sourceError();
  f.nextDay();
  f.service.tick();
  const { runs, schedule } = f.service.snapshot(f.owner);
  assert.equal(schedule.nextRunAt, '2026-12-02T01:00:00.000Z');
  assert.equal(runs[0].status, 'failed');
  assert.match(runs[0].report, /读取日历、待办或目标时出错/);
  assert.doesNotMatch(runs[0].report, /sensitive/);
  assert.deepEqual(f.notices(), []);
});

test('app routes publish one due briefing with a private deep link to a persisted older run', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'astral-briefing-http-'));
  const admin = 'briefing-test-admin-000000000000000001';
  const password = 'briefing-test-password-000001';
  let clock = Date.parse('2026-11-30T00:59:00Z');
  let app;
  t.after(async () => {
    if (app?.server.listening) await new Promise((resolve) => app.server.close(resolve));
    rmSync(dataDir, { recursive: true, force: true });
  });
  app = await createApp({ token: admin, dataDir, now: () => clock, briefingIntervalMs: 20,
    piConfig: { url: '', token: '' }, notifications: { start: false } });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const root = `http://127.0.0.1:${app.server.address().port}/api`;
  async function request(path, credential, method = 'GET', payload) {
    const response = await fetch(root + path, {
      method,
      headers: {
        ...(credential ? { Authorization: 'Bearer ' + credential } : {}),
        ...(payload ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(payload ? { body: JSON.stringify(payload) } : {}),
    });
    return { status: response.status, result: await response.json() };
  }

  const owner = await request('/auth/bootstrap', admin, 'POST', {
    username: 'briefingowner', displayName: '简报测试', password, adminToken: admin,
  });
  assert.equal(owner.status, 201);
  const token = owner.result.token;
  const invitation = await request('/auth/invitations', token, 'POST', {});
  assert.equal(invitation.status, 201);
  const member = await request('/auth/register', null, 'POST', {
    username: 'briefingmember', displayName: '简报测试成员', password, invite: invitation.result.code,
  });
  assert.equal(member.status, 201);
  assert.equal((await request('/superagent/briefing', null)).status, 401);

  const privateTitle = '账号专属行程';
  const event = await request('/superagent/agenda', token, 'POST', {
    id: randomUUID(), kind: 'event', title: privateTitle, date: '2026-11-30', time: '11:00', notes: '',
  });
  assert.equal(event.status, 201);
  const schedule = await request('/superagent/briefing', token, 'PUT', settings());
  assert.equal(schedule.status, 200);
  assert.equal(schedule.result.schedule.nextRunAt, '2026-11-30T01:00:00.000Z');
  assert.equal((await request('/focus-radar/rules', token, 'POST', {
    id: randomUUID(), title: '日程简报', keywords: ['简报'], source: 'assistant',
  })).status, 201);
  const manual = await request('/superagent/briefing/run', token, 'POST', { id: randomUUID() });
  assert.equal(manual.status, 200);
  assert.match(manual.result.runs[0].report, new RegExp(privateTitle));
  assert.deepEqual((await request('/notifications', token)).result.notifications, []);

  clock = Date.parse('2026-11-30T01:00:00Z');
  let notice;
  for (let attempt = 0; attempt < 80 && !notice; attempt++) {
    const notices = await request('/notifications', token);
    assert.equal(notices.status, 200);
    notice = notices.result.notifications.find((item) => item.kind === 'briefing');
    if (!notice) await delay(20);
  }
  assert.ok(notice);
  assert.equal(notice.title, 'SuperAgent 简报已更新');
  assert.equal(notice.body, '打开星屿查看本次简报。');
  assert.equal(notice.target.type, 'superagent-briefing');
  const runId = notice.target.runId;
  const radar = await request('/focus-radar/scan', token, 'POST', {});
  assert.equal(radar.result.items.length, 1);
  assert.deepEqual(radar.result.items[0].target, notice.target);
  assert.equal(radar.result.items[0].noticeId, notice.id);
  const { result: latest } = await request('/superagent/briefing', token);
  const report = latest.runs.find((run) => run.id === runId);
  assert.equal(report.kind, 'scheduled');
  assert.match(report.report, new RegExp(privateTitle));
  const memberToken = member.result.token;
  assert.equal((await request('/notifications/' + notice.id, memberToken)).status, 404);
  assert.deepEqual((await request('/superagent/briefing?run=' + runId, memberToken)).result, { schedule: null, runs: [] });
  const fetchedNotice = await request('/notifications/' + notice.id, token);
  assert.deepEqual(fetchedNotice.result.notification.target, { type: 'superagent-briefing', runId });

  const insert = app.store.db.prepare('INSERT INTO personal_briefing_runs VALUES(?,?,?,?,?,?,?,?)');
  for (let index = 1; index <= 30; index++) {
    insert.run(owner.result.user.id, randomUUID(), 'manual', null, 'succeeded', clock + index, clock + index, '更多本账号报告');
  }
  const listing = await request('/superagent/briefing', token);
  assert.equal(listing.result.runs.some((run) => run.id === runId), false);
  const linked = await request('/superagent/briefing?run=' + runId, token);
  assert.deepEqual(linked.result.runs.find((run) => run.id === runId), report);
  assert.equal((await request('/notifications', token)).result.notifications.filter((item) => item.kind === 'briefing').length, 1);
});

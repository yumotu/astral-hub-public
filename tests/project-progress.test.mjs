import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createAppFunctions } from '../server/app-functions.mjs';
import { registerProjectProgressFeatures } from '../server/app-feature-tools.mjs';
import { createApp } from '../server/index.mjs';
import { createProjectProgress } from '../server/project-progress.mjs';

const path = '/assistant/project-progress';
const secret = 'synthetic-project-progress-admin-token-not-for-network';
const projectPath = (id) => path + '/projects/' + id;
const stage = (input = {}) => ({
  id: randomUUID(), title: '接口验收', status: 'running', blocker: '等待联调', nextStep: '复跑测试',
  evidence: [],
  ...input,
});
const progress = (revision, stages = [], input = {}) => ({
  revision, version: '0.11.0', commit: 'abc1234', nextStep: '核对候选', stages, ...input,
});
const capture = (projectId, input = {}) => ({
  projectId, captureId: randomUUID(), title: ' 合成素材 ', text: '第一行\n第二行 🧪\n',
  ...input,
});

async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'astral-project-progress-'));
  let app;
  let catalog = [
    { id: 'private-server', name: '所有者专用目录', memberAccess: 'none' },
    { id: 'shared-server', name: '成员只读项目', readOnly: true, memberAccess: 'read' },
  ];
  const unexpected = [];
  const start = async () => {
    app = await createApp({
      token: secret,
      dataDir,
      aiConfig: { apiKey: '', model: 'synthetic' },
      dshRemote: { enabled: false, chatEnabled: false },
      notifications: { start: false },
      startBriefings: false,
      startSuperagentDph: false,
      startPersonalSchedules: false,
      startInvestmentScheduler: false,
      piConfig: {
        url: 'http://synthetic-project-progress-pi',
        token: 'synthetic-private-bridge',
        fetch: async (url) => {
          const endpoint = new URL(url).pathname;
          if (endpoint === '/projects') return Response.json({ projects: catalog });
          if (endpoint === '/health') return Response.json({ ready: true, nativeSessions: false });
          if (endpoint === '/schedules/pending') return Response.json({ runs: [] });
          unexpected.push(endpoint);
          return Response.json({ error: 'Unexpected synthetic Pi call' }, { status: 503 });
        },
      },
    });
    await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  };
  const stop = async () => {
    if (!app?.server.listening) return;
    app.server.closeAllConnections();
    await new Promise((resolve) => app.server.close(resolve));
  };
  t.after(async () => {
    await stop();
    await rm(dataDir, { recursive: true, force: true });
    assert.deepEqual(unexpected, [], '进度路线不得读取会话或调用执行器');
  });
  await start();

  const req = async (route, { token, json, method = json === undefined ? 'GET' : 'POST' } = {}) => {
    const response = await fetch('http://127.0.0.1:' + app.server.address().port + '/api' + route, {
      method,
      headers: {
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(json !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(json !== undefined ? { body: JSON.stringify(json) } : {}),
    });
    return { status: response.status, body: await response.json() };
  };
  const owner = await req('/auth/bootstrap', { json: {
    username: 'progressowner', password: 'Synthetic-progress-password',
    displayName: '验收所有者', adminToken: secret,
  } });
  assert.ok(owner.body.token);
  const invite = await req('/auth/invitations', { token: owner.body.token, json: {} });
  const member = await req('/auth/register', { json: {
    username: 'progressmember', password: 'Synthetic-progress-password',
    displayName: '验收成员', invite: invite.body.code,
  } });
  assert.ok(member.body.token);
  return {
    req,
    own: (route, json, method) => req(route, { token: owner.body.token, json, method }),
    other: (route, json, method) => req(route, { token: member.body.token, json, method }),
    setCatalog: (next) => { catalog = next; },
    async restart() { await stop(); await start(); },
  };
}

test('manual creation retries are scoped, durable and distinct from explicit new same-name projects', async (t) => {
  const f = await fixture(t);
  const input = { name: ' 研究笔记 ', requestId: randomUUID() };
  const post = path + '/projects';
  const pair = await Promise.all([f.own(post, input), f.own(post, input)]);
  assert.deepEqual(pair.map(x => x.status).sort(), [200, 201]);
  const id = pair[0].body.project.id;
  assert.equal(id, input.requestId);
  assert.deepEqual(pair[0].body.project, pair[1].body.project);
  assert.equal((await f.own(post, { ...input, name: '不同项目' })).status, 409);
  assert.equal((await f.own(post, { ...input, requestId: 'not-a-uuid' })).status, 400);
  assert.equal((await f.own(projectPath(id), progress(1), 'PATCH')).status, 200);
  const other = await f.other(post, { ...input, name: '另一个账号' });
  assert.equal(other.status, 201);
  assert.equal(other.body.project.revision, 1);
  await f.restart();
  const replay = await f.own(post, { ...input, name: '研究笔记' });
  assert.equal(replay.status, 200);
  assert.equal(replay.body.project.id, id);
  assert.equal(replay.body.project.revision, 2);
  assert.equal(replay.body.project.nextStep, progress(1).nextStep);
  assert.equal((await f.own(path)).body.projects.filter(p => p.source === 'manual').length, 1);
  const next = await f.own(post, { ...input, requestId: randomUUID() });
  assert.equal(next.status, 201);
  assert.notEqual(next.body.project.id, id);
  const legacy = await f.own(post, { name: input.name });
  assert.equal(legacy.status, 201);
  assert.notEqual(legacy.body.project.id, id);
});

test('a lost creation receipt can still be recovered after reaching the manual project limit', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec("CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES ('owner')");
  const service = createProjectProgress(db, { targets: async () => [] });
  const actor = { id: 'owner' };
  async function add(input) {
    let result;
    await service.handle({ method: 'POST' }, new URL('/api' + path + '/projects', 'http://localhost'),
      (status, data) => { result = { status, data }; }, actor, async () => input);
    return result;
  }
  for (let i = 0; i < 99; i++) assert.equal((await add({ name: '项目' + i })).status, 201);
  const last = { requestId: randomUUID(), name: '最后一条' };
  const created = await add(last);
  assert.equal(created.status, 201);
  await assert.rejects(add({ ...last, requestId: randomUUID() }), { status: 409 });
  assert.deepEqual(await add(last), { status: 200, data: created.data });
  assert.equal((await service.list(actor)).projects.length, 100);
});

test('project progress shares authenticated project visibility and isolates account metadata and captures', async (t) => {
  const f = await fixture(t);
  assert.equal((await f.req(path)).status, 401);
  assert.equal((await f.req(path, { token: secret })).status, 403);
  assert.equal((await f.req(path + '/captures', { token: secret, json: {} })).status, 403);

  const own = (await f.own(path)).body.projects;
  const member = (await f.other(path)).body.projects;
  assert.deepEqual(own.map(({ name }) => name).sort(), ['成员只读项目', '所有者专用目录'].sort());
  assert.deepEqual(member.map(({ name }) => name), ['成员只读项目']);
  assert.notEqual(own.find(({ name }) => name === member[0].name).id, member[0].id);
  assert.equal(member[0].revision, 0);
  assert.equal(member[0].configured, false);

  const linked = await f.other(projectPath(member[0].id), progress(0, [stage()]), 'PATCH');
  assert.equal(linked.status, 200);
  assert.equal(linked.body.project.revision, 1);
  assert.equal(linked.body.project.source, 'existing');
  assert.equal((await f.own(projectPath(member[0].id), progress(1), 'PATCH')).status, 404);
  const supplied = capture(member[0].id);
  const stored = await f.other(path + '/captures', supplied);
  assert.equal(stored.status, 201);
  const detail = projectPath(member[0].id) + '/captures/' + stored.body.item.id;
  assert.deepEqual(await f.other(detail), { status: 200, body: stored.body });
  assert.equal((await f.req(detail)).status, 401);
  assert.equal((await f.req(detail, { token: secret })).status, 403);
  assert.equal((await f.own(detail)).status, 404);
  assert.equal((await f.own(path + '/captures', supplied)).status, 404);
  assert.equal((await f.own(projectPath(member[0].id) + '/captures')).status, 404);
  assert.ok(!(await f.own(path)).body.projects.some(({ captureCount }) => captureCount));

  f.setCatalog([]);
  assert.equal((await f.other(detail)).status, 404);
  assert.deepEqual((await f.other(path)).body.projects, []);
  assert.equal((await f.other(projectPath(member[0].id) + '/captures')).status, 404);
  const absent = await f.other(path + '/captures', capture(member[0].id));
  assert.equal(absent.status, 404);
  assert.equal(absent.body.code, 'PROJECT_CAPTURE_NOT_WRITTEN');
  const replayed = await f.other(path + '/captures', supplied);
  assert.equal(replayed.status, 200);
  assert.deepEqual(replayed.body.item, stored.body.item);
  assert.equal((await f.other(projectPath(member[0].id), progress(1), 'PATCH')).status, 404);
});

test('a disappearing target cannot release a capture while a concurrent lookup could commit', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec("CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES ('owner')");
  const available = [{ projectId: 'one', origin: 'pi', projectName: '合成测试' }];
  let directory = () => available;
  const service = createProjectProgress(db, { targets: () => directory() });
  const actor = { id: 'owner' };
  const [project] = (await service.list(actor)).projects;
  const post = async data => {
    let result;
    await service.handle({ method: 'POST' }, new URL('http://localhost/api' + path + '/captures'),
      (status, body) => { result = { status, body }; }, actor, async () => data);
    return result;
  };
  for (const earlyMissing of [true, false]) {
    const first = Promise.withResolvers();
    const started = Promise.withResolvers();
    const input = capture(project.id);
    directory = () => { started.resolve(); return first.promise; };
    const slow = post(input);
    await started.promise;
    directory = () => earlyMissing ? [] : available;
    if (earlyMissing) {
      await assert.rejects(post(input), { status: 409 });
      first.resolve(available);
      assert.equal((await slow).status, 201);
    } else {
      const written = await post(input);
      assert.equal(written.status, 201);
      first.resolve([]);
      assert.deepEqual(await slow, { status: 200, body: written.body });
    }
    directory = () => [];
    assert.equal((await post(input)).status, 200);
  }
  assert.equal(db.prepare('SELECT count(*) n FROM assistant_progress_captures').get().n, 2);
});

test('revision protects concurrent edits and explicit confirmation stays separate from evidence metadata', async (t) => {
  const f = await fixture(t);
  const created = await f.own(path + '/projects', { name: ' 发行项目 ' });
  assert.equal(created.status, 201);
  assert.equal(created.body.project.name, '发行项目');
  const id = created.body.project.id;
  const work = stage({ evidence: [{
    label: '浏览器记录', reference: 'artifacts/results.json', version: '0.11.0', commit: 'abc1234',
  }] });
  const missing = stage({ title: '旧客户端', status: 'pending_review' });
  const done = stage({ title: '既有交付', status: 'done' });
  const planned = stage({ title: '后续计划', status: 'pending' });
  const blocked = stage({ title: '依赖系统', status: 'blocked' });
  const saved = await f.own(projectPath(id), progress(1, [work, missing, done, planned, blocked]), 'PATCH');
  assert.equal(saved.status, 200);
  assert.equal(saved.body.project.stages[0].verification, 'matched');
  assert.equal(saved.body.project.stages[0].confirmation, null);
  assert.equal(saved.body.project.stages[1].verification, 'unverified');
  assert.equal(saved.body.project.stages[1].confirmation, null);
  assert.equal(saved.body.project.stages[1].status, 'pending_review');
  assert.equal(saved.body.project.stages[2].status, 'done');
  assert.equal(saved.body.project.stages[2].verification, 'unverified');
  assert.deepEqual(saved.body.project.stages.map(({ status }) => status), [
    'running', 'pending_review', 'done', 'pending', 'blocked',
  ]);
  assert.equal((await f.own(projectPath(id), progress(1), 'PATCH')).status, 409);
  assert.equal((await f.own(projectPath(id), progress(2, [work, work]), 'PATCH')).status, 400);
  assert.equal((await f.own(projectPath(id), progress(2, [{ ...work, confirmation: {} }]), 'PATCH')).status, 400);
  assert.equal((await f.own(projectPath(id) + '/confirm', { revision: 1, stageId: work.id })).status, 409);
  const confirmed = await f.own(projectPath(id) + '/confirm', { revision: 2, stageId: work.id });
  assert.equal(confirmed.status, 200);
  assert.equal(confirmed.body.project.stages[0].status, 'running');
  assert.equal(confirmed.body.project.stages[0].confirmation.matchesCurrent, true);
  assert.equal(confirmed.body.project.revision, 3);

  const candidates = await Promise.all([
    f.own(projectPath(id), progress(3, [work, missing], { commit: 'def5678' }), 'PATCH'),
    f.own(projectPath(id), progress(3, [work, missing], { commit: 'aaa5678' }), 'PATCH'),
  ]);
  assert.deepEqual(candidates.map(({ status }) => status).sort(), [200, 409]);
  const newer = candidates.find(({ status }) => status === 200).body.project;
  assert.equal(newer.stages[0].verification, 'unverified');
  assert.equal(newer.stages[0].evidence[0].matchesCurrent, false);
  assert.equal(newer.stages[0].confirmation.matchesCurrent, false);
  assert.equal(newer.stages[0].confirmation.commit, 'abc1234');
  const changedStage = await f.own(projectPath(id), progress(4, [{ ...work, blocker: '新增依赖' }]), 'PATCH');
  assert.equal(changedStage.body.project.stages[0].confirmation, null);
  assert.equal(changedStage.body.project.stages[0].verification, 'matched');
  assert.equal((await f.other(projectPath(id) + '/confirm', { revision: 5, stageId: work.id })).status, 404);

  await f.restart();
  const restored = (await f.own(path)).body.projects.find((item) => item.id === id);
  assert.deepEqual(restored, changedStage.body.project);
});

test('account-wide capture keys are exact, replayable, bounded, and durable', async (t) => {
  const f = await fixture(t);
  const first = (await f.own(path + '/projects', { name: '第一项目' })).body.project;
  const second = (await f.own(path + '/projects', { name: '第二项目' })).body.project;
  const fellow = (await f.other(path + '/projects', { name: '其他账号项目' })).body.project;
  const item = capture(first.id);
  const parallel = await Promise.all([f.own(path + '/captures', item), f.own(path + '/captures', item)]);
  assert.deepEqual(parallel.map(({ status }) => status).sort(), [200, 201]);
  assert.deepEqual(parallel[0].body, parallel[1].body);
  assert.equal(parallel[0].body.item.text, item.text);
  assert.equal((await f.own(path + '/captures', { ...item, text: item.text.trim() })).status, 409);
  assert.equal((await f.own(path + '/captures', { ...item, projectId: second.id })).status, 409);
  assert.equal((await f.own(path + '/captures', { ...item, text: 'x'.repeat(4001) })).status, 400);
  assert.equal((await f.own(path + '/captures', { ...item, title: 'x'.repeat(161) })).status, 400);
  assert.equal((await f.own(path + '/captures', { ...item, text: '\ud800' })).status, 400);
  assert.equal((await f.own(path + '/captures', { ...item, owner: fellow.id })).status, 400);
  const third = await f.other(path + '/captures', { ...item, projectId: fellow.id });
  assert.equal(third.status, 201);
  assert.notEqual(third.body.item.id, parallel[0].body.item.id);
  assert.equal((await f.own(path)).body.projects.find(({ id }) => id === first.id).captureCount, 1);

  await f.restart();
  const retry = await f.own(path + '/captures', item);
  assert.equal(retry.status, 200);
  assert.deepEqual(retry.body, parallel[0].body);
  assert.deepEqual((await f.own(projectPath(first.id) + '/captures')).body.items, [retry.body.item]);
});

test('capture pages use a project-scoped cursor and never repeat prior rows', async (t) => {
  const f = await fixture(t);
  const project = (await f.own(path + '/projects', { name: '分页项目' })).body.project;
  const other = (await f.own(path + '/projects', { name: '第二个项目' })).body.project;
  const captured = [];
  for (let i = 0; i < 21; i++) {
    const stored = await f.own(path + '/captures', capture(project.id, { title: '捕获 ' + i }));
    assert.equal(stored.status, 201);
    captured.push(stored.body.item);
  }
  const endpoint = projectPath(project.id) + '/captures';
  const latest = (await f.own(endpoint)).body;
  assert.deepEqual(latest.items, captured.slice(1).reverse());
  const oldest = endpoint + '/' + captured[0].id;
  assert.deepEqual(await f.own(oldest), { status: 200, body: { item: captured[0] } });
  assert.deepEqual((await f.own(endpoint + '/' + captured[1].id)).body, { item: captured[1] });
  assert.equal((await f.own(endpoint + '/' + captured[0].captureId)).status, 404);
  assert.equal((await f.own(projectPath(other.id) + '/captures/' + captured[0].id)).status, 404);
  assert.equal((await f.own(endpoint + '/invalid')).status, 400);
  assert.equal((await f.own(endpoint + '/' + randomUUID())).status, 404);
  assert.deepEqual((await f.own(endpoint)).body, latest);
  const before = '?before=' + latest.nextCursor;
  assert.deepEqual((await f.own(endpoint + before)).body, { items: [captured[0]], nextCursor: null });
  assert.equal((await f.own(projectPath(other.id) + '/captures' + before)).status, 404);
});

test('project progress registers a read-only task capability with account scope and revocation', async (t) => {
  const db = new DatabaseSync(':memory:');
  let active = true;
  const calls = [];
  const engine = createAppFunctions(db, {
    token: secret,
    body: async () => ({}),
    profile: (id) => ({ id, space: id }),
    isActive: () => active,
  });
  t.after(() => { engine.close(); db.close(); });
  registerProjectProgressFeatures(engine, {
    async list(actor) {
      calls.push(actor.id);
      return { projects: actor.id === 'a' ? [{
        id: 'mine', name: '我的项目', nextStep: '确认结果', configured: true,
        version: '', commit: '', captureCount: 1, stages: [],
      }] : [] };
    },
  });
  const context = { owner: 'a', origin: 'pi', task: randomUUID(), conversation: randomUUID() };
  const run = (ctx, input = {}) => engine.execute(ctx, {
    action: 'invoke', name: 'assistant.project_progress', input, callId: randomUUID(),
  });
  const { functions } = await engine.execute(context, { action: 'catalog' });
  assert.deepEqual(functions.map(({ name, confirmation }) => [name, confirmation]), [
    ['assistant.project_progress', false],
  ]);
  const one = await run(context, { projectId: 'mine' });
  assert.equal(one.result.project.id, 'mine');
  const other = await run({ ...context, owner: 'b' });
  assert.equal(other.result.total, 0);
  await assert.rejects(run(context, { owner: 'b' }));
  active = false;
  await assert.rejects(run(context), { status: 409 });
  assert.deepEqual(calls, ['a', 'b']);
});

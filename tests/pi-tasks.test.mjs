import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../server/index.mjs';
import { createPiTasks } from '../server/pi-tasks.mjs';
import { createAccounts } from '../server/accounts.mjs';
import { deliverPiSteering } from '../server/work-pi-steering.mjs';
import { createPiConversations } from '../server/pi-conversations.mjs';
import { createPiTitles } from '../server/pi-titles.mjs';
import { agentCapabilities } from '../shared/agent-runtime.mjs';
import { workDph } from './fixtures/work-dph.mjs';
import { createMessageOutbox } from '../shared/message-outbox.mjs';
const token = 'tasks-test-admin-token-12345678901234567890';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function eventually(read, check = Boolean) {
  for (let i = 0; i < 150; i++) {
    const value = await read();
    if (check(value)) return value;
    await sleep(20);
  }
  throw new Error('Timed out');
}
async function fixture(t, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'astral-tasks-'));
  const calls = [],
    streams = new Map(),
    forkCalls = [];
  const piFetch = async (url, init) => {
    const p = init.body && JSON.parse(init.body);
    if (url.endsWith('/run/stream')) {
      calls.push(p);
      return new Response(
        new ReadableStream({
          start(controller) {
            streams.set(p.requestId, controller);
            controller.enqueue(
              new TextEncoder().encode(
                JSON.stringify({ type: 'text_delta', delta: '开始：' + p.input }) + '\n',
              ),
            );
          },
        }),
        { headers: { 'Content-Type': 'application/x-ndjson' } },
      );
    }
    if (url.endsWith('/ui-response')) {
      streams
        .get(p.requestId)
        .enqueue(
          new TextEncoder().encode(
            JSON.stringify({ type: 'extension_ui_resolved', id: p.id }) + '\n',
          ),
        );
      return Response.json({ ok: true });
    }
    if (url.endsWith('/cancel')) {
      const root = calls.findLast((c) => c.sessionKey === p.sessionKey);
      streams
        .get(root.requestId)
        .enqueue(
          new TextEncoder().encode(JSON.stringify({ type: 'error', error: '已停止' }) + '\n'),
        );
      streams.get(root.requestId).close();
      streams.delete(root.requestId);
      return Response.json({ ok: true });
    }
    if (url.endsWith('/projects'))
      return Response.json({
        projects: [
          { id: 'alpha', readOnly: false },
          { id: 'readonly', readOnly: true },
        ],
      });
    if (url.endsWith('/sessions/fork')) {
      forkCalls.push(p);
      return Response.json({ native: true });
    }
    if (url.endsWith('/sessions/delete')) return Response.json({ ok: true });
    return Response.json({
      nativeSessions: options.nativeSessions === true,
      ...(options.health || {}),
    });
  };
  const app = await createApp({
    token,
    dataDir: dir,
    piConfig: { url: 'http://pi', token: 'bridge-test', fetch: piFetch },
    ...options,
  });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}/api`;
  async function req(path, data, auth, method) {
    const response = await fetch(base + path, {
      method: method || (data ? 'POST' : 'GET'),
      headers: {
        ...(auth ? { Authorization: `Bearer ${auth}` } : {}),
        ...(data ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(data ? { body: JSON.stringify(data) } : {}),
    });
    return { status: response.status, body: await response.json() };
  }
  const owner = (
    await req('/auth/bootstrap', {
      username: 'owner',
      password: 'task-tests-password-7731!',
      displayName: 'Owner',
      adminToken: token,
    })
  ).body.token;
  const assist = async ({ id, conversationId, input }, auth = owner) => {
    const accepted = await req('/pi/assist', { id, conversationId, input, kind: 'selection' }, auth);
    assert.equal(accepted.status, 202, JSON.stringify(accepted));
    return accepted;
  };
  const snapshot = async (auth = owner) => (await req('/pi/tasks', null, auth)).body;
  const task = async (id) => (await snapshot()).tasks.find((t) => t.id === id);
  const finish = (id, output = '已完成') => {
    const c = streams.get(id);
    c.enqueue(
      new TextEncoder().encode(
        JSON.stringify({ type: 'done', output, tools: [], context: { messageCount: 4 } }) + '\n',
      ),
    );
    c.close();
    streams.delete(id);
  };
  t.after(async () => {
    for (const [id] of streams) finish(id);
    await eventually(
      () => streams.size,
      (n) => n === 0,
    );
    await sleep(40);
    app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    await rm(dir, { recursive: true, force: true });
  });
  const emit = (id, event) =>
    streams.get(id).enqueue(new TextEncoder().encode(JSON.stringify(event) + '\n'));
  return { req, assist, owner, snapshot, task, calls, forkCalls, finish, base, app, emit };
}
const message = (conversationId, input, extra = {}) => ({
  id: randomUUID(),
  conversationId,
  input,
  ...extra,
});
// Exercise the still-shipped Pi execution primitives against a separate database.
function isolatedPiExecutor(t, { startupFailures = 0, slowInput = null } = {}) {
  const db = new DatabaseSync(':memory:');
  const active = new Map(), starts = [], controls = [];
  const adapters = {
    available: () => true,
    completed: () => false,
    run: (owner, task, event) => new Promise((resolve, reject) => {
      starts.push({ owner, task });
      active.set(task.id, { owner, event, resolve, reject });
    }),
    async steer(owner, task) {
      return deliverPiSteering(task, {
        parent: () => tasks.get(owner, task.parentId),
        active: () => active.get(task.parentId)?.owner === owner,
        prepare: () => ({ id: task.id, requestId: task.parentId, input: task.input }),
        async send(payload) {
          if (payload.input === slowInput) await sleep(100);
          controls.push(payload);
          if (controls.length <= startupFailures) throw Object.assign(new Error('Starting'), { status: 503 });
          active.get(payload.requestId).event({ type: 'steer_applied', id: payload.id });
        },
      });
    },
    cancel: async (_owner, task) => {
      active.get(task.id).reject(Object.assign(new Error('Stopped'), { status: 409 }));
      active.delete(task.id);
    },
  };
  const tasks = createPiTasks(db, adapters);
  const owner = 'synthetic-owner';
  function add(task, account = owner) {
    return tasks.add(account, {
      projectId: null, access: 'read', mode: 'queue', parentId: null,
      thinkingLevel: 'off', attachments: [], ...task,
    });
  }
  const waitFor = (id, status, account = owner) => eventually(
    () => tasks.get(account, id), (task) => task?.status === status,
  );
  function finish(id, output = 'Completed') {
    active.get(id).resolve({ output });
    active.delete(id);
  }
  t.after(() => {
    tasks.close();
    for (const id of active.keys()) finish(id);
    db.close();
  });
  return { owner, tasks, add, waitFor, starts, controls, finish };
}

test('history branches preserve a prefix and attachment bytes, while editing leaves the source task running', async (t) => {
  const f = await fixture(t, { nativeSessions: true }),
    source = randomUUID();
  const upload = await fetch(`${f.base}/pi/conversations/${source}/files?name=sample.png`, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + f.owner },
    body: Buffer.from('synthetic-image-bytes'),
  });
  const file = (await upload.json()).file;
  const a = message(source, 'first', { attachments: [file.id] }),
    b = message(source, 'second'),
    c = message(source, 'still running');
  const owner = f.app.store.db.prepare("SELECT id FROM users WHERE username='owner'").get().id;
  const accounts = createAccounts(f.app.store.db);
  assert.equal(upload.status, 201);
  assert.equal((await f.req('/pi/tasks', a, f.owner)).status, 410);
  accounts.savePiTurn(owner, { ...a, attachments: [file] }, 'first completed');
  accounts.savePiTurn(owner, b, 'second completed');
  const blocked = await f.req(`/pi/conversations/${source}/fork`, {
    id: randomUUID(), turnId: b.id, position: 'before',
  }, f.owner);
  assert.equal(blocked.status, 410);
  f.app.store.db.prepare('INSERT INTO pi_assistance_conversations VALUES(?,?,?)').run(owner, source, 'selection');
  await f.assist(c);
  await eventually(
    () => f.task(c.id),
    (x) => x?.status === 'running',
  );
  const id = randomUUID(),
    body = { id, turnId: b.id, position: 'before' };
  const fork = await f.req(`/pi/conversations/${source}/fork`, body, f.owner);
  assert.equal(fork.status, 201);
  assert.equal(fork.body.draft.input, 'second');
  const history = (await f.req(`/pi/conversations/${id}`, null, f.owner)).body.turns;
  assert.deepEqual(
    history.map((x) => x.input),
    ['first'],
  );
  assert.equal((await f.task(c.id)).status, 'running');
  const copied = history[0].attachments[0];
  assert.notEqual(copied.id, file.id);
  assert.equal(copied.sha256, file.sha256);
  assert.deepEqual(f.forkCalls[0].checkpoints, [{ from: a.id, to: history[0].id }]);
  assert.equal((await f.req(`/pi/conversations/${source}/fork`, body, f.owner)).status, 201);
  assert.equal((await f.req(`/pi/conversations/${id}`, null, f.owner)).body.turns.length, 1);
  assert.equal(
    (
      await f.req(
        `/pi/conversations/${randomUUID()}/fork`,
        { id: randomUUID(), turnId: a.id, position: 'after' },
        f.owner,
      )
    ).status,
    410,
  );
  const branched = message(id, 'edited second');
  assert.equal((await f.req('/pi/tasks', branched, f.owner)).status, 410);
  assert.equal(await f.task(branched.id), undefined);
  f.finish(c.id);
  await eventually(
    () => f.task(c.id),
    (x) => x?.status === 'done',
  );
  assert.equal((await f.req(`/pi/conversations/${source}`, null, f.owner, 'DELETE')).status, 200);
  const downloaded = await fetch(`${f.base}/pi/conversations/${id}/files/${copied.id}`, {
    headers: { Authorization: 'Bearer ' + f.owner },
  });
  assert.equal(await downloaded.text(), 'synthetic-image-bytes');
});

test('running conversations can be renamed, pinned and archived without interrupting or replaying the task', async (t) => {
  const f = await fixture(t),
    conversationId = randomUUID(),
    p = message(conversationId, '后台执行测试');
  assert.equal((await f.req('/pi/tasks', p, f.owner)).status, 410);
  await f.assist(p);
  await eventually(
    () => f.task(p.id),
    (task) => task?.status === 'running',
  );
  const path = '/pi/conversations/' + conversationId;
  const patch = await f.req(
    path,
    { title: '后台任务', pinned: true, archived: true },
    f.owner,
    'PATCH',
  );
  assert.equal(patch.status, 200);
  assert.equal((await f.req(path, null, f.owner, 'DELETE')).status, 409);
  assert.equal((await f.task(p.id)).status, 'running');
  assert.equal((await f.req('/pi/conversations', null, f.owner)).body.conversations.length, 0);
  f.finish(p.id);
  await eventually(
    () => f.task(p.id),
    (task) => task?.status === 'done',
  );
  assert.equal((await f.req('/pi/conversations', null, f.owner)).body.conversations.length, 0);
  const archived = (await f.req('/pi/conversations?archived=only', null, f.owner)).body
    .conversations[0];
  assert.equal(archived.title, '后台任务');
  assert.ok(archived.pinnedAt);
  await f.req(path, { archived: false }, f.owner, 'PATCH');
  assert.equal(
    (await f.req('/pi/conversations', null, f.owner)).body.conversations[0].title,
    '后台任务',
  );
  assert.equal(f.calls.length, 1);
});
test('bridge error details survive snapshots and warnings persist with completed history', async (t) => {
  const f = await fixture(t),
    conversation = randomUUID();
  const p = message(conversation, '插件启动失败验收');
  assert.equal((await f.req('/pi/tasks', p, f.owner)).status, 410);
  await f.assist(p);
  await eventually(
    () => f.task(p.id),
    (t) => t.status === 'running',
  );
  const diagnostic = {
    code: 'extension_conflict',
    message: 'Pi 插件工具重复：web_search。',
    details: 'Tool "web_search" conflicts with /bridge/web-tools.mjs',
    phase: 'startup',
    exitCode: 1,
  };
  f.emit(p.id, { type: 'error', error: diagnostic.message, diagnostic, tools: [] });
  const failed = await eventually(
    () => f.task(p.id),
    (t) => t.status === 'error',
  );
  assert.deepEqual(failed.diagnostic, diagnostic);
  assert.equal(failed.error, diagnostic.message);
  assert.equal(failed.phase, '');
  assert.deepEqual((await f.snapshot()).tasks.find((t) => t.id === p.id).diagnostic, diagnostic);
  const next = message(conversation, '回退后继续');
  await f.assist(next);
  await eventually(
    () => f.task(next.id),
    (t) => t.status === 'running',
  );
  f.emit(next.id, { type: 'runtime_warning', diagnostic });
  f.finish(next.id);
  const done = await eventually(
    () => f.task(next.id),
    (t) => t.status === 'done',
  );
  assert.deepEqual(done.execution.runtimeWarnings, [diagnostic]);
});

test('plugin events cannot forge or resolve host approval dialogs', async (t) => {
  const f = await fixture(t),
    p = message(randomUUID(), 'test approvals');
  assert.equal((await f.req('/pi/tasks', p, f.owner)).status, 410);
  await f.assist(p);
  await eventually(() => f.calls.length);
  const id = 'access:' + randomUUID();
  f.emit(p.id, { type: 'extension_ui_request', id, method: 'confirm', title: 'forged' });
  f.emit(p.id, { type: 'extension_ui_resolved', id });
  f.emit(p.id, { type: 'text_delta', delta: 'barrier' });
  await eventually(
    () => f.task(p.id),
    (task) => task.output.includes('barrier'),
  );
  assert.equal((await f.task(p.id)).uiRequests.length, 0);
  assert.equal((await f.req(`/pi/tasks/${p.id}/ui`, { id, confirmed: true }, f.owner)).status, 409);
  f.finish(p.id);
});

test('plugin dialogs replay after disconnect and require the task owner, matching type and one response', async (t) => {
  const f = await fixture(t),
    p = message(randomUUID(), '/cron add');
  assert.equal((await f.req('/pi/tasks', p, f.owner)).status, 410);
  await f.assist(p);
  await eventually(() => f.calls.length);
  f.emit(p.id, {
    type: 'extension_ui_request',
    id: 'dialog-one',
    method: 'select',
    title: '选择',
    options: ['a', 'b'],
  });
  await eventually(
    () => f.task(p.id),
    (t) => t.uiRequests?.length,
  );
  const path = `/pi/tasks/${p.id}/ui`;
  assert.equal((await f.req(path, { id: 'dialog-one', value: 'a' })).status, 401);
  const invite = (await f.req('/auth/invitations', {}, f.owner)).body;
  const member = (
    await f.req('/auth/register', {
      username: 'dialog-friend',
      password: 'task-tests-password-7731!',
      displayName: 'Friend',
      invite: invite.code,
    })
  ).body;
  assert.equal((await f.req(path, { id: 'dialog-one', value: 'a' }, member.token)).status, 404);
  assert.equal((await f.req(path, { id: 'dialog-one', value: 'wrong' }, f.owner)).status, 400);
  assert.equal((await f.req(path, { id: 'dialog-one', value: 'a' }, f.owner)).status, 200);
  assert.equal((await f.req(path, { id: 'dialog-one', value: 'b' }, f.owner)).status, 409);
  f.finish(p.id);
});

test('tagged assistant questions accept inline other answers once while native plugin choices stay strict', async (t) => {
  const f = await fixture(t),
    p = message(randomUUID(), 'Question');
  assert.equal((await f.req('/pi/tasks', p, f.owner)).status, 410);
  await f.assist(p);
  await eventually(() => f.calls.length);
  const meta = {
    questionId: randomUUID(),
    toolCallId: 'ask-user',
    question: '选择范围',
    context: '合成问题',
  };
  f.emit(p.id, {
    type: 'extension_ui_request',
    id: 'inline-other',
    method: 'select',
    title: meta.question,
    source: 'ask_user',
    questionId: meta.questionId,
    toolCallId: meta.toolCallId,
    options: ['仅摘要', '全文', '填写其他答案'],
  });
  await eventually(
    () => f.task(p.id),
    (task) => task.uiRequests?.length,
  );
  const path = `/pi/tasks/${p.id}/ui`;
  assert.equal(
    (await f.req(path, { id: 'inline-other', value: '仅检查第二页中的公式' }, f.owner)).status,
    200,
  );
  assert.equal(
    (await f.req(path, { id: 'inline-other', value: '不要重复提交' }, f.owner)).status,
    409,
  );
  f.finish(p.id);
});

test('background queue survives view disconnects, edits/withdrawals, cursor replay and duplicate submits', async (t) => {
  const f = await fixture(t),
    a = randomUUID(),
    b = randomUUID();
  const first = message(a, 'A任务');
  assert.equal((await f.req('/pi/tasks', first, f.owner)).status, 410);
  await f.assist(first);
  await eventually(
    () => f.task(first.id),
    (t) => t.status === 'running',
  );
  const queued = message(a, '待编辑'),
    withdrawn = message(a, '撤回这一条');
  await f.assist(queued);
  await f.assist(withdrawn);
  assert.equal(
    (await f.req('/pi/tasks/' + queued.id, { input: '已编辑', revision: 1 }, f.owner, 'PATCH'))
      .status,
    200,
  );
  assert.equal(
    (await f.req('/pi/tasks/' + queued.id, { input: '旧设备覆盖', revision: 1 }, f.owner, 'PATCH'))
      .status,
    409,
  );
  assert.equal((await f.req('/pi/tasks/' + withdrawn.id, null, f.owner, 'DELETE')).status, 200);
  const before = await f.snapshot();
  assert.equal((await f.assist(first)).body.task.id, first.id);
  assert.equal((await f.req('/pi/message', { ...first, stream: true }, f.owner)).status, 410);
  assert.equal(f.calls.length, 1);
  // Another device opens the same persisted task; neither reconnection nor reads execute it again.
  const secondDevice = await f.snapshot();
  assert.equal(secondDevice.tasks.find((t) => t.id === first.id).status, 'running');
  f.finish(first.id, 'A完成');
  await eventually(
    () => f.task(queued.id),
    (t) => t.status === 'running',
  );
  assert.equal(f.calls[1].input, '已编辑');
  const replay = await f.req('/pi/tasks/updates?after=' + before.cursor, null, f.owner);
  assert.ok(
    replay.body.events.some((e) => e.event.task?.id === first.id && e.event.task.status === 'done'),
  );
  assert.equal(new Set(replay.body.events.map((e) => e.seq)).size, replay.body.events.length);
  f.finish(queued.id, '编辑完成');
  await eventually(
    () => f.task(queued.id),
    (t) => t.status === 'done',
  );
  assert.equal(f.calls.length, 2);
  const turns = (await f.req('/pi/conversations/' + a, null, f.owner)).body.turns;
  assert.deepEqual(
    turns.map((t) => t.input),
    ['A任务', '已编辑'],
  );
  assert.equal((await f.req('/pi/conversations/' + b, null, f.owner)).body.turns.length, 0);
  assert.equal(
    (await f.req('/pi/tasks/' + queued.id, { input: '太晚', revision: 2 }, f.owner, 'PATCH'))
      .status,
    409,
  );
});

test('isolated Pi startup steering retries only the same control and never restarts the parent', async (t) => {
  const f = isolatedPiExecutor(t, { startupFailures: 2 });
  const root = message(randomUUID(), '原任务');
  f.add(root);
  await f.waitFor(root.id, 'running');
  const control = message(root.conversationId, '启动期间补充', { mode: 'steer', parentId: root.id });
  f.add(control);
  await f.waitFor(control.id, 'applied');
  assert.deepEqual(f.controls.map(({ id, requestId }) => [id, requestId]),
    Array.from({ length: 3 }, () => [control.id, root.id]));
  assert.equal(f.starts.length, 1);
  assert.equal(f.tasks.get(f.owner, root.id).status, 'running');
  f.finish(root.id);
  await f.waitFor(root.id, 'done');
});

test('isolated native steering binds parent account, conversation and permissions, and stopping pauses its queue', async (t) => {
  const f = isolatedPiExecutor(t);
  const root = message(randomUUID(), '原任务');
  f.add(root);
  await f.waitFor(root.id, 'running');
  const supplement = message(root.conversationId, '补充要求', { mode: 'steer', parentId: root.id });
  f.add(supplement);
  await f.waitFor(supplement.id, 'applied');
  assert.equal(f.add(supplement).id, supplement.id);
  await assert.rejects(f.tasks.stop(f.owner, supplement.id), { status: 409 });
  for (const entry of [
    { account: f.owner, payload: message(randomUUID(), '跨对话', { mode: 'steer', parentId: root.id }) },
    { account: 'synthetic-member', payload: message(root.conversationId, '跨账号', { mode: 'steer', parentId: root.id }) },
    { account: f.owner, payload: message(root.conversationId, '跨权限', { mode: 'steer', parentId: root.id, access: 'edit' }) },
  ]) {
    f.add(entry.payload, entry.account);
    const rejected = await f.waitFor(entry.payload.id, 'error', entry.account);
    assert.match(rejected.error, /任务或执行权限已变化/);
  }
  assert.equal(f.tasks.get('synthetic-member', root.id), null);
  await assert.rejects(f.tasks.stop('synthetic-member', root.id), { status: 404 });
  f.finish(root.id, '原任务与补充完成');
  await f.waitFor(root.id, 'done');
  assert.equal((await f.waitFor(supplement.id, 'done')).input, '补充要求');
  const next = message(root.conversationId, '下一项'),
    waiting = message(root.conversationId, '不要自动执行');
  f.add(next);
  await f.waitFor(next.id, 'running');
  f.add(waiting);
  await f.tasks.stop(f.owner, next.id);
  await f.waitFor(next.id, 'cancelled');
  await f.waitFor(waiting.id, 'interrupted');
  const fresh = message(root.conversationId, '核对后新任务');
  f.add(fresh);
  await f.waitFor(fresh.id, 'running');
  f.finish(fresh.id);
  await f.waitFor(fresh.id, 'done');
  assert.deepEqual(f.controls.map(({ id }) => id), [supplement.id]);
  assert.deepEqual(f.starts.map(({ task }) => task.id), [root.id, next.id, fresh.id]);
});

test('durable restart marks uncertain executions and their dependent queue without replaying side effects', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'astral-tasks-restart-')),
    db = new DatabaseSync(join(dir, 'test.sqlite'));
  let runs = 0;
  const options = {
    available: () => true,
    completed: () => false,
    run: async () => {
      runs++;
      await new Promise(() => {});
    },
    steer: async () => {},
    cancel: async () => {},
  };
  let tasks = createPiTasks(db, options);
  const a = message(randomUUID(), '修改文件', {
    projectId: null,
    access: 'read',
    mode: 'queue',
    parentId: null,
    attachments: [],
    thinkingLevel: 'off',
  });
  tasks.add('owner', a);
  await eventually(
    () => runs,
    (n) => n === 1,
  );
  tasks.add('owner', { ...a, id: randomUUID(), input: '依赖之前的修改' });
  tasks.close();
  tasks = createPiTasks(db, options);
  assert.equal(tasks.get('owner', a.id).status, 'interrupted');
  assert.ok(tasks.all('owner').every((t) => t.status === 'interrupted'));
  await sleep(50);
  assert.equal(runs, 1);
  tasks.close();
  db.close();
  await rm(dir, { recursive: true, force: true });
});

test('executor busy before acceptance leaves a task queued; it does not fail or duplicate an accepted operation', async () => {
  const db = new DatabaseSync(':memory:');
  let attempts = 0;
  const tasks = createPiTasks(db, {
    available: () => true,
    completed: () => false,
    steer: async () => {},
    cancel: async () => {},
    run: async () => {
      attempts++;
      if (attempts === 1) throw Object.assign(new Error('busy'), { status: 429 });
      return { output: 'accepted once' };
    },
  });
  const p = message(randomUUID(), 'wait for executor', {
    projectId: null,
    access: 'read',
    mode: 'queue',
    parentId: null,
    attachments: [],
    thinkingLevel: 'off',
  });
  try {
    tasks.add('owner', p);
    await eventually(
      () => attempts,
      (n) => n === 1,
    );
    assert.equal(tasks.get('owner', p.id).status, 'queued');
    await eventually(
      () => tasks.get('owner', p.id),
      (t) => t.status === 'done',
    );
    assert.equal(attempts, 2);
    tasks.add('owner', p);
    assert.equal(attempts, 2);
  } finally {
    tasks.close();
    db.close();
  }
});

test('legacy Ask and Agent turns retain their saved permissions while ordinary Work stays on one DPH binding', async (t) => {
  const dph = workDph({
    workspaces: [{ id: 'alpha', name: 'Synthetic Alpha', path: '/synthetic/alpha' }],
  });
  const f = await fixture(t, { dshRemote: dph.config });
  const account = f.app.store.db.prepare("SELECT id FROM users WHERE username='owner'").get().id;
  const conversationId = randomUUID();
  const storage = createAccounts(f.app.store.db);
  const ask = message(conversationId, '查看项目', { projectId: 'alpha', access: 'read' });
  const agent = message(conversationId, '修改项目', { projectId: 'alpha', access: 'edit' });
  const back = message(conversationId, '切回询问', { projectId: 'alpha', access: 'read' });
  for (const job of [ask, agent, back]) {
    assert.equal((await f.req('/pi/tasks', job, f.owner)).status, 410);
    storage.savePiTurn(account, job, job.input + '已完成');
  }
  const legacyPath = '/pi/conversations/' + conversationId;
  const past = await f.req(legacyPath, undefined, f.owner);
  assert.deepEqual(past.body.turns.map((turn) => turn.access), ['read', 'edit', 'read']);
  assert.equal(past.body.conversation.projectId, 'alpha');
  assert.equal(past.body.conversation.runtime.backend, 'pi');
  const locked = message(conversationId, '跨项目或权限的补充', {
    projectId: 'readonly', access: 'edit', mode: 'steer', parentId: ask.id,
  });
  assert.equal((await f.req('/pi/tasks', locked, f.owner)).status, 410);
  assert.equal(await f.task(locked.id), undefined);
  const native = await dph.open(f.req, f.owner, 'alpha');
  const path = dph.path(native);
  const opened = (await f.req(path, undefined, f.owner)).body.conversation;
  for (const [index, original] of [ask, agent, back].entries()) {
    const id = randomUUID();
    const forged = await f.req(path + '/prompt', {
      id, text: original.input, projectId: 'readonly', access: 'edit',
    }, f.owner);
    assert.equal(forged.status, 400);
    await dph.begin(f.req, f.owner, native, id, original.input);
    const { conversation } = (await f.req(path, undefined, f.owner)).body;
    assert.equal(conversation.projectId, 'alpha');
    assert.deepEqual(conversation.runtime, opened.runtime);
    assert.ok(conversation.actions.some((action) => action.id === id && action.state === 'observed'));
    assert.equal(conversation.messages.filter((message) => message.role === 'user').length, index + 1);
    dph.finish(id);
  }
  assert.equal(f.calls.length, 0);
  assert.deepEqual((await f.req(legacyPath, undefined, f.owner)).body.turns, past.body.turns);
});

test('dedicated and isolated conversations can run concurrently with FIFO, steering and cancel isolation', async (t) => {
  const f = isolatedPiExecutor(t);
  const a = randomUUID(), b = randomUUID();
  const first = message(a, 'A first'), second = message(b, 'B first'), next = message(a, 'A next');
  f.add(first);
  await f.waitFor(first.id, 'running');
  f.add(next);
  f.add(second);
  await f.waitFor(second.id, 'running');
  await f.waitFor(next.id, 'queued');
  const supplement = message(b, 'B supplement', { mode: 'steer', parentId: second.id });
  f.add(supplement);
  await f.waitFor(supplement.id, 'applied');
  await f.tasks.stop(f.owner, first.id);
  await f.waitFor(first.id, 'cancelled');
  await f.waitFor(next.id, 'interrupted');
  await f.waitFor(second.id, 'running');
  f.finish(second.id, 'B completed');
  assert.equal((await f.waitFor(second.id, 'done')).output, 'B completed');
  await f.waitFor(supplement.id, 'done');
  assert.deepEqual(f.starts.map(({ task }) => task.id), [first.id, second.id]);
});

test('authenticated users run independent conversations concurrently with isolated streams, cancellation and history', async (t) => {
  const f = await fixture(t, { piConcurrency: 4, piConcurrencyPerUser: 2 });
  const invite = (await f.req('/auth/invitations', {}, f.owner)).body.code;
  const member = (
    await f.req('/auth/register', {
      username: 'multiuser-member',
      displayName: 'Member',
      password: 'multiuser-only-test-2026!',
      invite,
    })
  ).body.token;
  assert.ok(member);
  const conversation = randomUUID();
  const a = message(conversation, 'owner task'),
    a2 = message(randomUUID(), 'owner second'),
    a3 = message(randomUUID(), 'owner queued');
  const b = message(conversation, 'member task'),
    b2 = message(randomUUID(), 'member second');
  for (const p of [a, a2, a3]) await f.assist(p);
  for (const p of [b, b2]) await f.assist(p, member);
  await eventually(
    () => f.calls.length,
    (n) => n === 4,
  );
  const own = await f.snapshot(),
    other = await f.snapshot(member);
  assert.equal(own.tasks.filter((x) => x.status === 'running').length, 3);
  assert.equal(other.tasks.filter((x) => x.status === 'running').length, 1);
  assert.equal(other.tasks.find((x) => x.id === b2.id).phase, '等待空闲执行名额');
  assert.ok(!JSON.stringify(other).includes(a.id));
  assert.ok(!JSON.stringify(own).includes(b.id));
  assert.equal((await f.req('/pi/tasks/' + a.id, null, member, 'DELETE')).status, 404);
  assert.equal(
    (await f.req('/pi/tasks/' + a.id, { input: 'overwrite', revision: 1 }, member, 'PATCH')).status,
    404,
  );
  const first = f.calls.find((x) => x.requestId === a.id),
    second = f.calls.find((x) => x.requestId === b.id);
  assert.notEqual(first.sessionKey, second.sessionKey);
  assert.notEqual(first.ownerId, second.ownerId);
  assert.equal(second.canManageSkills, false);
  f.finish(b.id, 'member private result');
  f.finish(a.id, 'owner private result');
  await eventually(
    async () => (await f.snapshot(member)).tasks.find((x) => x.id === b.id),
    (x) => x?.status === 'done',
  );
  await eventually(
    () => f.task(a.id),
    (x) => x?.status === 'done',
  );
  const ownHistory = (await f.req('/pi/conversations/' + conversation, null, f.owner)).body;
  const memberHistory = (await f.req('/pi/conversations/' + conversation, null, member)).body;
  assert.equal(ownHistory.turns[0].output, 'owner private result');
  assert.equal(memberHistory.turns[0].output, 'member private result');
  const events = (await f.req('/pi/tasks/updates?after=0', null, member)).body;
  assert.ok(!JSON.stringify(events).includes('owner private result'));
  await eventually(
    () => f.calls.length,
    (n) => n === 5,
  );
  for (const p of [a2, a3, b2]) f.finish(p.id);
  await eventually(
    () => f.snapshot(),
    (s) => s.tasks.every((x) => ['done'].includes(x.status)),
  );
});

test('legacy AI title generation stays asynchronous and cannot override manual names', async (t) => {
  const f = await fixture(t);
  const { id: owner } = f.app.store.db.prepare("SELECT id FROM users WHERE username='owner'").get();
  const metadata = createPiConversations(f.app.store.db);
  const conversationId = randomUUID();
  const job = message(conversationId, '帮我整理项目需求');
  let resolveTitle;
  let generated = 0;
  const titles = createPiTitles(metadata, ({ input, output, owner: principal }) => {
    assert.deepEqual({ input, output, owner: principal }, { input: job.input, output: '需求已整理', owner });
    generated++;
    return new Promise((resolve) => (resolveTitle = resolve));
  });
  t.after(() => titles.close());
  assert.equal((await f.req('/pi/tasks', job, f.owner)).status, 410);
  metadata.create(owner, conversationId);
  metadata.seedTitle(owner, conversationId, job.input);
  assert.equal(titles.consider(owner, job, '需求已整理'), undefined);
  assert.equal(titles.consider(owner, job, '重复完成'), undefined);
  const path = '/pi/conversations/' + conversationId;
  assert.equal((await f.req(path, null, f.owner)).body.conversation.title, job.input);
  assert.equal(generated, 1);
  await f.req(path, { title: '人工标题' }, f.owner, 'PATCH');
  resolveTitle('项目需求整理');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal((await f.req(path, null, f.owner)).body.conversation.title, '人工标题');
  assert.equal(f.calls.length, 0);
});

test('continuous legacy submissions cannot dispatch, and the isolated Pi executor delivers controls in order to a live parent', async (t) => {
  const http = await fixture(t);
  const f = isolatedPiExecutor(t, { slowInput: '补充1' });
  const conversationId = randomUUID();
  const root = message(conversationId, '持续任务');
  const a = message(conversationId, '补充1', { mode: 'steer', parentId: root.id });
  const b = message(conversationId, '补充2', { mode: 'steer', parentId: root.id });
  for (const task of [root, a, b])
    assert.equal((await http.req('/pi/submissions', { ...task, deliveryPreference: 'steer' }, http.owner)).status, 410);
  assert.equal(http.calls.length, 0);
  f.add(root);
  await f.waitFor(root.id, 'running');
  f.add(a);
  f.add(b);
  await f.waitFor(b.id, 'applied');
  assert.deepEqual(f.controls.map(({ id, requestId }) => [id, requestId]), [[a.id, root.id], [b.id, root.id]]);
  assert.equal(f.add(a).id, a.id);
  assert.throws(() => f.add({ ...a, input: '不允许更换已发送内容' }), { status: 409 });
  await f.waitFor(root.id, 'running');
  assert.equal(f.starts.length, 1);
  f.finish(root.id);
  await f.waitFor(root.id, 'done');
  const late = message(conversationId, '任务结束后的新补充', { mode: 'steer', parentId: root.id });
  f.add(late);
  await f.waitFor(late.id, 'error');
  assert.equal(f.controls.length, 2);
  const queued = message(conversationId, '明确排队的新请求');
  f.add(queued);
  await f.waitFor(queued.id, 'running');
  f.finish(queued.id);
  await f.waitFor(queued.id, 'done');
});

test('server Pi exposes immutable runtime bindings and host-reported capabilities without accepting backend overrides', async (t) => {
  const f = await fixture(t),
    id = randomUUID(),
    p = message(id, 'runtime binding', { projectId: 'alpha' });
  assert.equal((await f.req('/pi/tasks', p, f.owner)).status, 410);
  const delegation = await f.req('/superagent/tasks', {
    id, runtime: 'Pi', title: 'Bound project inspection', input: p.input, projectId: 'alpha',
  }, f.owner);
  assert.equal(delegation.status, 202, JSON.stringify(delegation));
  await eventually(() => f.calls[0]);
  const actual = f.calls[0].requestId;
  const runtime = (await f.task(actual)).runtime;
  assert.equal(runtime.backend, 'pi');
  assert.equal(runtime.transport, 'server');
  assert.equal(runtime.location, 'server');
  assert.equal(runtime.projectId, 'alpha');
  assert.equal(runtime.sessionKey.length, 64);
  assert.equal(runtime.deviceId, null);
  await eventually(() => f.calls.some((c) => c.requestId === actual));
  const running = await f.task(actual);
  assert.equal(running.runState.state, 'executing');
  assert.equal(f.calls.at(-1).sessionKey, runtime.sessionKey);
  const q = {
    type: 'extension_ui_request',
    id: 'binding-question',
    method: 'input',
    title: 'synthetic question',
  };
  f.emit(actual, q);
  await eventually(
    () => f.task(actual),
    (task) => task?.runState.state === 'waiting',
  );
  await f.req('/pi/tasks/' + actual + '/ui', { id: q.id, value: 'answer' }, f.owner);
  await eventually(
    () => f.task(actual),
    (task) => task?.runState.state === 'executing',
  );
  assert.equal(
    (await f.req('/pi/tasks', message(id, 'forged', { runtime: { backend: 'dsh' } }), f.owner))
      .status,
    400,
  );
  assert.equal(
    (await f.req('/pi/tasks', message(id, 'switch project', { projectId: 'readonly' }), f.owner))
      .status,
    410,
  );
  f.finish(actual);
  await eventually(
    () => f.task(actual),
    (task) => task?.status === 'done',
  );
  assert.deepEqual(
    (await f.req('/pi/conversations/' + id, null, f.owner)).body.conversation.runtime,
    runtime,
  );
  assert.equal((await f.task(actual)).runState.state, 'complete');
  const status = (await f.req('/pi/status', null, f.owner)).body;
  assert.equal(status.available, false);
  assert.equal(status.agent.backend, 'pi');
  assert.equal(status.agent.capabilities.attachments.supported, false);
  assert.ok(status.agent.capabilities.attachments.reason);
});

test('retired Work capability reports cannot be enabled by host flags, and capability normalization is strict', async (t) => {
  const health = {
    ready: true,
    streaming: true,
    attachments: true,
    agentCapabilities: { thinking: true, steer: true, stop: true, terminal: true, goal: 'true' },
  };
  const f = await fixture(t, { health });
  const available = agentCapabilities({ ...health, ...health.agentCapabilities, terminal: false });
  assert.equal(available.streaming.supported, true);
  assert.equal(available.thinking.supported, true);
  assert.equal(available.attachments.supported, true);
  assert.equal(available.goal.supported, false);
  assert.equal(available.terminal.supported, false);
  const unavailable = agentCapabilities(health.agentCapabilities, '执行器尚未就绪');
  assert.match(unavailable.thinking.reason, /就绪/);
  for (const ready of [true, false]) {
    health.ready = ready;
    const status = (await f.req('/pi/status', null, f.owner)).body;
    assert.equal(status.available, false);
    for (const capability of Object.values(status.agent.capabilities)) {
      assert.equal(capability.supported, false);
      assert.match(capability.reason, /DPH/);
    }
  }
  assert.equal(f.calls.length, 0);
});

test('single Pi receipt reports running and completed submissions only to their owner, without replay', async (t) => {
  const f = await fixture(t);
  const invite = (await f.req('/auth/invitations', {}, f.owner)).body.code;
  const member = (
    await f.req('/auth/register', {
      username: 'member',
      displayName: 'Member',
      password: 'task-tests-password-7731!',
      invite,
    })
  ).body.token;
  assert.ok(member);
  const a = message(randomUUID(), '合成投递核对');
  const path = '/pi/tasks/' + a.id;
  const missing = await f.req('/pi/tasks/' + randomUUID(), null, f.owner);
  assert.equal(missing.status, 404);
  assert.equal((await f.req('/pi/submissions', a, f.owner)).status, 410);
  await f.assist(a);
  const owner = f.app.store.db.prepare("SELECT id FROM users WHERE username='owner'").get().id;
  const legacySignature = {
    id: a.id, conversationId: a.conversationId, input: a.input, projectId: null, access: 'read',
    thinkingLevel: 'off', attachments: [], mode: 'queue', parentId: null, deliveryPreference: 'steer',
  };
  f.app.store.db.prepare('INSERT INTO pi_submission_receipts VALUES(?,?,?)')
    .run(owner, a.id, JSON.stringify(legacySignature));
  await eventually(
    () => f.task(a.id),
    (task) => task?.status === 'running' && task.output.includes(a.input),
  );
  for (const status of ['running', 'done']) {
    if (status === 'done') {
      f.finish(a.id, '合成核对完成');
      await eventually(
        () => f.task(a.id),
        (task) => task?.status === 'done',
      );
    }
    const before = await f.snapshot();
    const read = await f.req(path, null, f.owner);
    assert.equal(read.status, 200);
    assert.equal(read.body.task.id, a.id);
    assert.equal(read.body.task.conversationId, a.conversationId);
    assert.equal(read.body.task.status, status);
    assert.deepEqual(await f.req(path, null, member), missing);
    assert.equal((await f.snapshot()).cursor, before.cursor);
  }
  assert.equal((await f.req('/pi/submissions', a, f.owner)).status, 200);
  assert.equal(f.calls.length, 1);
});

test('outbox resolves a dropped DPH acknowledgement using the actual action receipt and releases one queued supplement', async (t) => {
  const dph = workDph();
  const f = await fixture(t, { dshRemote: dph.config });
  const id = await dph.open(f.req, f.owner);
  const a = message(id, '合成甲');
  const b = message(id, '合成乙');
  const posts = [];
  const checks = [];
  const action = async (id) => {
    const result = await f.req(dph.path(a.conversationId), null, f.owner);
    assert.equal(result.status, 200);
    const { conversation } = result.body;
    const operation = conversation.actions.find((item) => item.id === id);
    return operation && {
      task: { id: operation.id, conversationId: conversation.id, status: operation.state },
      operation,
    };
  };
  const outbox = createMessageOutbox({
    send: async (p) => {
      posts.push(p.id);
      await dph.begin(f.req, f.owner, p.conversationId, p.id, p.input);
      if (p.id === a.id) throw Error('dropped acknowledgement');
      return action(p.id);
    },
    lookup: async (id) => {
      checks.push(id);
      return action(id);
    },
  });
  t.after(() => outbox.close());
  outbox.add(a);
  outbox.add(b);
  await eventually(
    () => outbox.snapshot()[0].status,
    (status) => status === 'unknown',
  );
  await eventually(() => action(a.id), (receipt) => receipt?.operation.state === 'observed');
  dph.finish(a.id);
  assert.deepEqual(posts, [a.id]);
  await Promise.all([outbox.reconcile(a.id), outbox.reconcile(a.id)]);
  assert.equal(outbox.snapshot()[0].receipt.operation.state, 'observed');
  await eventually(
    () => outbox.snapshot()[1].status,
    (status) => status === 'accepted',
  );
  assert.deepEqual(checks, [a.id, a.id]);
  assert.deepEqual(posts, [a.id, b.id]);
  await eventually(() => action(b.id), (receipt) => receipt?.operation.state === 'observed');
  dph.finish(b.id);
  assert.equal((await f.req('/pi/submissions', a, f.owner)).status, 410);
  assert.equal(f.calls.length, 0);
});

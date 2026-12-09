import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, mkdir, writeFile, chmod, realpath, symlink, link } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { createApp } from '../server/index.mjs';
import { createAppToolsPlugin } from '../integrations/dsh-app-tools/core.mjs';
import { personalDphTools, readPersonalDphWorkspace } from '../server/personal-dph-workspace.mjs';
import { createLocalDphClient, readLocalDphConfig } from '../server/local-dph-client.mjs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function port() {
  const s = createServer();
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const p = s.address().port;
  await new Promise((r) => s.close(r));
  return p;
}
async function fixture(t, { configured = true } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'astral-personal-dph-'));
  const selectedPort = await port();
  const server = 'http://127.0.0.1:' + selectedPort;
  let at = Date.now(),
    app;
  const ownerId = { value: null };
  const sessions = new Map(),
    calls = [],
    cancelled = [];
  let offline = false;
  function emit(s, type, data) {
    const event = { type, seq: s.records.length, time: at, data };
    s.records.push({ type: 'event', event });
    s.plugin?.observe(s.agent, event);
  }
  const transport = {
    get ownerId() {
      return ownerId.value;
    },
    target: {
      connectionId: randomUUID(),
      projectId: randomUUID(),
      projectName: '演示DPH工作区',
      location: 'computer',
    },
    async available() {
      if (offline) throw Error('fixture offline');
      return true;
    },
    async create({ sessionId, endpoint }) {
      assert.ok(!sessions.has(sessionId));
      const agent = { id: sessionId };
      const plugin = createAppToolsPlugin({ endpoint, now: () => at });
      const s = { agent, plugin, records: [], passive: { running: true, pendingInput: [] } };
      sessions.set(sessionId, s);
      emit(s, 'permission/preset', { preset: 'read-only' });
      return { sessionId };
    },
    async bindAppTools(sessionId, payload) {
      const s = sessions.get(sessionId);
      const proof = await s.plugin.bind({ agent: s.agent, rawInput: JSON.stringify(payload) });
      assert.equal(proof.kind, 'success', proof.text);
      return JSON.parse(proof.text);
    },
    async prompt(p) {
      calls.push(p);
      const s = sessions.get(p.sessionId);
      s.prompt = p;
      emit(s, 'turn/start', { turn: 1 });
      emit(s, 'user/message', {
        turn: 1,
        source: { kind: 'user', rpcId: p.promptId },
        content: [{ type: 'text', text: p.text }],
      });
      return { accepted: true };
    },
    async read(id) {
      if (offline) throw Error('fixture disconnected');
      const s = sessions.get(id);
      return {
        sessionId: id,
        records: s.records,
        passive: s.passive,
        interactions: s.interactions ?? [],
      };
    },
    async cancel(id) {
      cancelled.push(id);
      const s = sessions.get(id);
      emit(s, 'turn/end', { turn: 1, reason: { kind: 'aborted' } });
      s.passive.running = false;
      return { accepted: true };
    },
    async open() {
      return { ok: true };
    },
  };
  const admin = 'isolated-dph-test-admin-token-' + randomUUID();
  const options = {
    token: admin,
    dataDir: root,
    now: () => at,
    notifications: { start: false },
    startBriefings: false,
    startPersonalSchedules: false,
    startSuperagentDph: false,
    superagentDphTransport: configured ? transport : undefined,
    superagentDphEndpoint: server + '/api/agent/dsh/app-access',
    piConfig: {
      url: 'http://pi-fixture',
      token: 'fixture',
      fetch: async (url) =>
        new URL(url).pathname === '/schedules/pending'
          ? Response.json({ runs: [] })
          : new Response(JSON.stringify({ type: 'done', output: 'Pi显式兼容', tools: [] }) + '\n', {
              headers: { 'Content-Type': 'application/x-ndjson' },
            }),
    },
  };
  async function start() {
    app = await createApp(options);
    await new Promise((r) => app.server.listen(selectedPort, '127.0.0.1', r));
  }
  async function close() {
    app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
  }
  await start();
  let owner;
  async function req(path, input, method = input ? 'POST' : 'GET', token = owner?.token || admin) {
    const r = await fetch(server + '/api' + path, {
      method,
      headers: {
        Authorization: 'Bearer ' + token,
        ...(input ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(input ? { body: JSON.stringify(input) } : {}),
    });
    return { code: r.status, ...(await r.json()) };
  }
  owner = await req('/auth/bootstrap', {
    username: 'dphdemo',
    displayName: '演示数据',
    password: 'synthetic-dph-test-only',
    adminToken: admin,
  });
  ownerId.value = owner.user.id;
  const code = (await req('/auth/invitations', {})).code;
  const other = await req(
    '/auth/register',
    {
      username: 'dphother',
      displayName: '另一个演示账号',
      password: 'synthetic-dph-test-only',
      invite: code,
    },
    'POST',
    '',
  );
  const create = async (extra) => {
    const out = await req('/superagent/tasks', {
      id: randomUUID(),
      title: '演示数据：只读DPH',
      input: '只读检查演示工作区',
      ...extra,
    });
    assert.equal(out.code, 202, JSON.stringify(out));
    return out.task;
  };
  async function waitTask(id, status = 'running') {
    let task;
    for (let i = 0; i < 60; i++) {
      task = (await req('/superagent/tasks/' + id)).task;
      if (task?.status === status) return task;
      await sleep(10);
    }
    assert.equal(task?.status, status);
  }
  const finish = (id, text = '演示数据：独立DPH报告') => {
    const s = sessions.get(id);
    emit(s, 'assistant/message', {
      turn: 1,
      step: 1,
      message: { content: [{ type: 'text', text }], usage: { inputTokens: 123, outputTokens: 45 } },
    });
    emit(s, 'turn/end', { turn: 1, reason: { kind: 'completed' } });
    s.passive.running = false;
  };
  const tool = (sessionId, command) => {
    const s = sessions.get(sessionId);
    return s.plugin.execute(command, { agent: s.agent });
  };
  t.after(async () => {
    await close();
    for (const s of sessions.values()) s.plugin.dispose();
    await rm(root, { recursive: true, force: true });
  });
  return {
    get app() {
      return app;
    },
    root,
    req,
    owner,
    other,
    transport,
    sessions,
    calls,
    cancelled,
    create,
    waitTask,
    finish,
    tool,
    emit,
    offline: (v) => {
      offline = v;
    },
    advance: (ms) => {
      at += ms;
    },
    restart: async () => {
      await close();
      await start();
    },
  };
}

test('DPH immediate delegation uses one independent session and a query-only task capability', async (t) => {
  const f = await fixture(t);
  const task = await f.create();
  await f.waitTask(task.id);
  assert.equal(f.calls.length, 1);
  const native = f.calls[0];
  assert.notEqual(native.sessionId, task.id);
  const detail = await f.req('/superagent/dph/tasks/' + task.id);
  assert.equal(detail.task.origin, 'dph');
  assert.equal(detail.execution.sessionId, native.sessionId);
  const catalog = await f.tool(native.sessionId, { action: 'catalog' });
  assert.deepEqual(catalog.functions.map((x) => x.name).sort(), [
    'agenda.list',
    'agenda_calendar.read',
    'briefing.read',
    'cycles.list',
  ]);
  for (const name of [
    'cycles.update',
    'cycles.run',
    'cycles.archive',
    'agenda_calendar.configure',
    'contacts.send',
    'memory.remember',
  ])
    await assert.rejects(
      f.tool(native.sessionId, { action: 'invoke', name, input: {}, callId: name }),
    );
  f.finish(native.sessionId);
  const done = await f.waitTask(task.id, 'succeeded');
  assert.match(done.report, /独立DPH报告/);
  assert.equal(done.usage.inputTokens, 123);
  const next = await f.create();
  await f.waitTask(next.id);
  assert.equal(f.calls.length, 2);
  assert.notEqual(f.calls[1].sessionId, native.sessionId);
  assert.equal(f.calls[1].text, '只读检查演示工作区');
  const rows = JSON.stringify(f.app.store.db.prepare('SELECT * FROM dsh_app_tasks').all());
  assert.ok(!rows.includes('Bearer '));
  assert.ok(!rows.includes('"token"'));
});

test('DPH questions, stop, disconnect and restart synchronize without re-prompting', async (t) => {
  const f = await fixture(t);
  const task = await f.create();
  await f.waitTask(task.id);
  const id = f.calls[0].sessionId;
  const session = f.sessions.get(id);
  session.passive.pendingInput = ['question'];
  session.interactions = [{ id: 'q1', question: '演示数据：请选择范围' }];
  assert.equal((await f.waitTask(task.id, 'waiting_user')).attention, '演示数据：请选择范围');
  const stop = await f.req(
    '/superagent/tasks/' + task.id,
    { revision: (await f.waitTask(task.id, 'waiting_user')).revision },
    'DELETE',
  );
  assert.equal(stop.task.status, 'cancelled');
  assert.deepEqual(f.cancelled, [id]);
  const another = await f.create();
  await f.waitTask(another.id);
  f.offline(true);
  await f.waitTask(another.id, 'unknown');
  f.offline(false);
  const count = f.calls.length;
  await f.req('/superagent/tasks', {
    id: another.id,
    title: another.title,
    input: another.input,
    runtime: 'DPH',
  });
  await f.app.superagentDph.refresh();
  assert.equal(f.calls.length, count);
  const interrupted = await f.create();
  await f.waitTask(interrupted.id);
  await f.restart();
  await f.waitTask(interrupted.id, 'unknown');
  assert.equal(f.calls.length, count + 1);
});

test('DPH periodic execution receives a run-only background capability after browser logout and returns report/notification', async (t) => {
  const f = await fixture(t);
  const created = await f.req('/superagent/cycles', {
    id: randomUUID(),
    name: '演示数据：每日工作区',
    template: 'workspace',
    prompt: '演示数据：只读文件清单',
    cadence: 'daily',
    time: '09:00',
    timezone: 'Asia/Shanghai',
    target: { kind: 'server', runtime: 'DPH', projectId: f.transport.target.projectId },
    enabled: true,
  });
  assert.equal(created.code, 201, JSON.stringify(created));
  f.app.store.db.prepare('DELETE FROM sessions WHERE user_id=?').run(f.owner.user.id);
  const run = await f.app.personalSchedules.runNow(f.owner.user.id, created.plan.id, {
    id: randomUUID(),
  });
  for (let i = 0; i < 40 && !f.calls.length; i++) await sleep(10);
  assert.equal(f.calls.length, 1);
  const catalog = await f.tool(f.calls[0].sessionId, { action: 'catalog' });
  assert.deepEqual(catalog.functions.map((x) => x.name).sort(), [
    'agenda.list',
    'agenda_calendar.read',
    'briefing.read',
    'cycles.list',
  ]);
  const grant = f.app.store.db
    .prepare('SELECT * FROM dsh_app_tasks WHERE owner=?')
    .get(f.owner.user.id);
  assert.equal(grant.background, 1);
  assert.equal(grant.run_id, run.id);
  assert.equal(grant.session_hash, '');
  assert.ok(grant.authority_expires <= Date.now() + 5 * 60000 + 1000);
  f.finish(f.calls[0].sessionId);
  await f.app.superagentDph.refresh();
  await f.app.personalSchedules.tick();
  const report = f.app.personalSchedules.snapshot(f.owner.user.id).runs[0];
  assert.equal(report.status, 'succeeded');
  assert.equal(report.origin, 'dph');
  assert.equal(report.usage.inputTokens, 123);
  assert.ok(
    f.app.store.db
      .prepare(
        "SELECT 1 FROM app_notifications WHERE owner=? AND json_extract(payload,'$.target.type')='superagent-cycle'",
      )
      .get(f.owner.user.id),
  );
  await assert.rejects(f.tool(f.calls[0].sessionId, { action: 'catalog' }));
});

test('DPH capabilities are account/session isolated; unavailable DPH guides instead of silently choosing Pi', async (t) => {
  const f = await fixture(t);
  const task = await f.create();
  await f.waitTask(task.id);
  assert.equal(
    (await f.req('/superagent/dph/tasks/' + task.id, null, 'GET', f.other.token)).code,
    404,
  );
  assert.equal(
    (
      await f.req(
        '/superagent/tasks',
        { id: randomUUID(), title: '另一个账号', input: '只读' },
        'POST',
        f.other.token,
      )
    ).code,
    503,
  );
  const off = await fixture(t, { configured: false });
  const unavailable = await off.req('/superagent/tasks', {
    id: randomUUID(),
    title: '默认任务',
    input: '只读',
  });
  assert.equal(unavailable.code, 503);
  assert.match(unavailable.error, /DPH.*关联/);
  assert.equal(off.app.store.db.prepare('SELECT count(*) AS n FROM superagent_tasks').get().n, 0);
  const pi = await off.create({ runtime: 'Pi' });
  await off.waitTask(pi.id, 'succeeded');
  assert.equal(off.calls.length, 0);
});

test('shared local DPH client enforces operator files, metadata, path safety and execFile timeout', async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'astral-dph-cli-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'run'), { mode: 0o700 });
  await mkdir(join(dir, 'workspace'), { mode: 0o700 });
  await writeFile(join(dir, 'run/ui-cli.json'), '{}', { mode: 0o600 });
  await writeFile(join(dir, 'cli.mjs'), '// fixture', { mode: 0o600 });
  const config = {
    ownerId: randomUUID(),
    connectionId: randomUUID(),
    workspaceId: randomUUID(),
    workspacePath: join(dir, 'workspace'),
    cliPath: join(dir, 'cli.mjs'),
    dshHome: dir,
  };
  const path = join(dir, 'operator.json');
  await writeFile(path, JSON.stringify(config), { mode: 0o600 });
  let observed;
  const client = createLocalDphClient(await readLocalDphConfig(path), {
    exec: async (exe, args, options) => {
      observed = { exe, args, options };
      return {
        stdout: JSON.stringify({
          id: config.workspaceId,
          path: config.workspacePath,
          sessionIds: [],
        }),
      };
    },
  });
  await client.workspace();
  assert.equal(observed.exe, process.execPath);
  assert.equal(observed.options.timeout, 25000);
  assert.equal(observed.options.maxBuffer, 8 * 1024 * 1024);
  assert.ok(!observed.options.shell);
  await chmod(path, 0o644);
  await assert.rejects(readLocalDphConfig(path), /0600/);
  await chmod(join(dir, 'run/ui-cli.json'), 0o644);
  await assert.rejects(client.workspace(), /0600/);
  assert.ok(
    !personalDphTools.some((x) =>
      ['bash', 'shell', 'write', 'edit', 'install', 'send'].includes(x),
    ),
  );
  await writeFile(join(dir, 'workspace/demo.md'), '演示数据');
  assert.equal(
    (await readPersonalDphWorkspace(config.workspacePath, { mode: 'read', path: 'demo.md' })).text,
    '演示数据',
  );
  await assert.rejects(
    readPersonalDphWorkspace(config.workspacePath, { mode: 'read', path: '../operator.json' }),
  );
});

test('DPH background authority expires without renewal; stop revision and browser logout stay enforced', async (t) => {
  const f = await fixture(t);
  const plan = await f.req('/superagent/cycles', {
    id: randomUUID(),
    name: '演示数据：限时周期',
    template: 'agenda',
    prompt: '演示数据',
    cadence: 'daily',
    time: '09:00',
    timezone: 'Asia/Shanghai',
    target: { kind: 'server', runtime: 'DPH', projectId: f.transport.target.projectId },
    enabled: true,
  });
  const running = await f.req('/superagent/cycles/' + plan.plan.id + '/run', { id: randomUUID() });
  await f.waitTask(running.run.taskId);
  const id = f.calls[0].sessionId;
  const before = f.app.store.db
    .prepare('SELECT authority_expires FROM dsh_app_tasks WHERE owner=?')
    .get(f.owner.user.id).authority_expires;
  f.advance(60000);
  await f.tool(id, { action: 'catalog' });
  assert.equal(
    f.app.store.db.prepare('SELECT expires FROM dsh_app_tasks WHERE owner=?').get(f.owner.user.id)
      .expires,
    before,
  );
  f.advance(4 * 60000 + 1);
  await assert.rejects(f.tool(id, { action: 'catalog' }));
  await f.app.superagentDph.refresh();
  await f.app.personalSchedules.tick();
  assert.equal(f.app.personalSchedules.snapshot(f.owner.user.id).runs[0].status, 'cancelled');
  assert.deepEqual(f.cancelled, [id]);
  assert.equal(f.calls.length, 1);
  const immediate = await f.create();
  const task = await f.waitTask(immediate.id);
  assert.equal(
    (await f.req('/superagent/tasks/' + task.id, { revision: task.revision + 10 }, 'DELETE')).code,
    409,
  );
  f.app.store.db.prepare('DELETE FROM sessions WHERE user_id=?').run(f.owner.user.id);
  await assert.rejects(f.tool(f.calls[1].sessionId, { action: 'catalog' }));
  await f.app.superagentDph.refresh();
  assert.equal(
    f.app.store.db.prepare('SELECT status FROM superagent_tasks WHERE id=?').get(task.id).status,
    'cancelled',
  );
});

test('legacy Pi plans keep their original runtime JSON while new server plans default to DPH', async (t) => {
  const f = await fixture(t);
  const plan = (
    await f.req('/superagent/cycles', {
      id: randomUUID(),
      name: '旧Pi计划',
      template: 'agenda',
      prompt: '演示数据',
      cadence: 'daily',
      time: '09:00',
      timezone: 'Asia/Shanghai',
      target: { kind: 'server', runtime: 'Pi', projectId: null },
      enabled: true,
    })
  ).plan;
  const row = f.app.store.db
    .prepare('SELECT config FROM personal_schedules WHERE id=?')
    .get(plan.id);
  const config = JSON.parse(row.config);
  delete config.target.runtime;
  f.app.store.db
    .prepare('UPDATE personal_schedules SET config=? WHERE id=?')
    .run(JSON.stringify(config), plan.id);
  const changed = await f.req(
    '/superagent/cycles/' + plan.id,
    { revision: plan.revision, name: '仅改名称' },
    'PATCH',
  );
  assert.equal(changed.code, 200);
  assert.ok(!('runtime' in changed.plan.target));
  const run = await f.req('/superagent/cycles/' + plan.id + '/run', { id: randomUUID() });
  await f.app.personalSchedules.tick();
  assert.equal(
    f.app.personalSchedules.snapshot(f.owner.user.id).runs.find((x) => x.id === run.run.id).origin,
    'server',
  );
  assert.equal(f.calls.length, 0);
  const newer = await f.req('/superagent/cycles', {
    id: randomUUID(),
    name: '新默认计划',
    template: 'agenda',
    prompt: '演示数据',
    cadence: 'daily',
    time: '09:00',
    timezone: 'Asia/Shanghai',
    target: { kind: 'server', projectId: null },
    enabled: true,
  });
  assert.equal(newer.plan.target.runtime, 'DPH');
});

test('DPH dedicated workspace refuses private paths, symlinks, hardlinks and oversized files', async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'astral-dph-workspace-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'demo.txt'), '演示数据');
  await writeFile(join(root, '.env'), 'not a real secret');
  await symlink(join(root, 'demo.txt'), join(root, 'shortcut'));
  await link(join(root, 'demo.txt'), join(root, 'hard'));
  await writeFile(join(root, 'large.txt'), 'x'.repeat(65537));
  for (const path of ['.env', '../outside', 'shortcut', 'hard', 'demo.txt', 'large.txt'])
    await assert.rejects(readPersonalDphWorkspace(root, { mode: 'read', path }));
  const files = (await readPersonalDphWorkspace(root)).files;
  assert.ok(!files.some((f) => ['.env', 'shortcut'].includes(f.name)));
});

test('native worktree preset loads without SDK installation, exposes only read/query and guards inherited writes', async () => {
  const { apply } = await import('../server/personal-dph-preset.mjs');
  const tools = [],
    commands = [],
    guards = [],
    denied = [];
  const ctx = {
    tools: {
      register: (t) => tools.push(t),
      definitions: () => [
        ...tools,
        { name: 'shell' },
        { name: 'write_file' },
        { name: 'install' },
        { name: 'send_message' },
        { name: 'run_code' },
      ],
      restrict: (f) => {
        denied.push(...f.deny);
        return () => {};
      },
      guard: (f) => {
        guards.push(f);
        return () => {};
      },
    },
    commands: { register: (c) => commands.push(c) },
    on() {},
    effect: (fn) => fn(),
  };
  apply(ctx, {
    endpoint: 'http://127.0.0.1/api/agent/dsh/app-access',
    workspaceRoot: '/tmp/nonexistent-until-execution',
  });
  assert.deepEqual(
    tools.map((t) => t.name),
    ['personal_workspace', 'app_functions'],
  );
  assert.equal(commands[0].recordInput, false);
  assert.equal(tools[0].parameters.type, 'object');
  assert.ok(
    denied.includes('shell') && denied.includes('write_file') && denied.includes('send_message'),
  );
  assert.ok(guards[0]({ name: 'shell' }));
  assert.equal(guards[0]({ name: 'personal_workspace' }), undefined);
  await assert.rejects(tools[0].execute({ mode: 'write', path: 'test' }));
});

test('native dispatch command supplies a real AbortSignal and preserves the stable requestId without recording prompt command input', async () => {
  const { apply } = await import('../server/personal-dph-preset.mjs');
  const commands = [];
  let request, signal;
  const ctx = {
    tools: { register() {}, definitions: () => [], guard: () => () => {} },
    commands: { register: (c) => commands.push(c) },
    sessionController: {
      async prompt(r, s) {
        request = r;
        signal = s;
        return { accepted: true };
      },
    },
    on() {},
    effect: (fn) => fn(),
  };
  apply(ctx, { endpoint: 'http://127.0.0.1/api/agent/dsh/app-access', workspaceRoot: '/tmp/test' });
  const command = commands.find((c) => c.name === 'astral-dispatch');
  const id = randomUUID();
  assert.equal(command.recordInput, false);
  const receipt = await command.handler({
    agent: { id: 'exact-new-native-session' },
    rawInput: JSON.stringify({ requestId: id, text: '演示数据' }),
  });
  assert.equal(JSON.parse(receipt.text).accepted, true);
  assert.equal(request.requestId, id);
  assert.equal(request.sessionId, 'exact-new-native-session');
  assert.ok(signal instanceof AbortSignal);
  await assert.rejects(
    command.handler({
      agent: { id: 'session' },
      rawInput: JSON.stringify({ requestId: 'bad', text: 'x' }),
    }),
  );
});

test('DPH transport failures expose a safe report without executable paths or CLI arguments', async (t) => {
  for (const phase of ['create', 'prompt'])
    await t.test(phase, async (t) => {
      const f = await fixture(t);
      let attempts = 0;
      f.transport[phase] = async () => {
        attempts++;
        throw Error(
          'Command failed: /opt/homebrew/bin/node /private/tmp/astral-secret/dsh-ui.mjs --home /Users/private/.dsh --token private-cli-token C:\\Users\\private\\runtime.exe',
        );
      };
      const task = await f.create();
      const result = await f.waitTask(task.id, 'unknown');
      assert.equal(result.report, 'DPH 连接或投递中断，结果待核对，系统不会自动重放。');
      assert.doesNotMatch(
        result.report,
        /(?:\/Users\/|\/private\/|\/opt\/|[A-Z]:\\|Command failed|--home|--token|dsh-ui|private-cli-token)/,
      );
      const replay = await f.req('/superagent/tasks', {
        id: task.id,
        title: task.title,
        input: task.input,
        runtime: 'DPH',
      });
      assert.equal(replay.task.status, 'unknown');
      await f.app.superagentDph.refresh();
      assert.equal(attempts, 1, 'an uncertain submission must not be replayed');
    });
});

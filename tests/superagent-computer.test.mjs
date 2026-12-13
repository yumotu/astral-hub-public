import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/index.mjs';
import { parseComputerAuthorization } from '../shared/computer-authorization.mjs';
import * as authorization from '../shared/computer-authorization.mjs';

test('chat authorization requires an exact decision and matching live state, with shared leases deduplicated', () => {
  const pending = { id: 'pending', authorizationRequest: { taskId: 'pending' } };
  assert.equal(authorization.resolveComputerAuthorization('授权机制怎么配置', [pending]), null);
  assert.equal(authorization.resolveComputerAuthorization('授权', []), null);
  assert.equal(authorization.resolveComputerAuthorization('撤销授权', [pending]), null);
  assert.equal(authorization.resolveComputerAuthorization('授权1分钟', [pending]).candidates[0].id, 'pending');
  const granted = id => ({ id, authorization: { grantId: 'shared', active: true } });
  assert.equal(authorization.resolveComputerAuthorization('撤销授权', [granted('a'), granted('b')]).candidates.length, 1);
  assert.equal(authorization.resolveComputerAuthorization('撤销授权', [{ authorization: { grantId: 'old', active: false } }]), null);
});

test('automatic computer access respects negated edits and log-reading context and explains its decision', () => {
  for (const text of ['不要修改文件，只检查运行日志', '不执行命令，查看构建日志', '只读取 npm 安装日志', '无需删除或重命名文件，仅查看日志']) {
    const result = authorization.computerAccess(text, 'auto');
    assert.equal(result.access, 'read', text);
    assert.equal(result.execute, false, text);
    assert.ok(result.reason);
  }
  assert.equal(authorization.computerAccess('修改 README，随后执行 npm test', 'auto').execute, true);
  assert.equal(authorization.computerAccess('不要修改文件，但运行 npm test', 'auto').execute, true);
  assert.equal(authorization.computerAccess('修改 README', 'auto').access, 'edit');
  assert.equal(authorization.computerAccess('运行测试', 'read').execute, false);
});

test('natural-language computer authorization parses only explicit decisions and durations', () => {
  assert.deepEqual(parseComputerAuthorization('授权'), {
    action: 'grant',
    scope: 'once',
    minutes: null,
  });
  for (const text of ['授权两小时', '同意授权 2 小时', '授权有效期为一小时半'])
    assert.equal(parseComputerAuthorization(text).minutes, text.includes('半') ? 90 : 120);
  assert.equal(parseComputerAuthorization('授权1小时30分钟').minutes, 90);
  assert.equal(parseComputerAuthorization('授权一个小时').minutes, 60);
  assert.equal(parseComputerAuthorization('授权半小时').minutes, 30);
  assert.equal(parseComputerAuthorization('授权一天').minutes, 1440);
  assert.equal(parseComputerAuthorization('授权一周').minutes, 10080);
  assert.equal(parseComputerAuthorization('授权直到撤销').scope, 'persistent');
  assert.equal(parseComputerAuthorization('撤销授权').action, 'revoke');
  for (const text of [
    '请查找授权说明',
    '授权并删除所有项目',
    '授权0小时',
    '授权-1小时',
    '授权二百年',
  ])
    assert.equal(parseComputerAuthorization(text), null);
});

async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'astral-superagent-computer-'));
  const admin = 'superagent-computer-fixture-admin-token';
  let at = Date.now();
  const options = {
    token: admin,
    dataDir,
    now: () => at,
    piConfig: { url: '', token: '' },
    notifications: { start: false },
  };
  let app = await createApp(options);
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  let base = `http://127.0.0.1:${app.server.address().port}/api`;
  async function req(path, token, input, method = input ? 'POST' : 'GET') {
    const result = await fetch(base + path, {
      method,
      headers: {
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(input ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(input ? { body: JSON.stringify(input) } : {}),
    });
    return { status: result.status, ...(await result.json()) };
  }
  t.after(async () => {
    app.server.closeAllConnections();
    await new Promise((resolve) => app.server.close(resolve));
    await rm(dataDir, { recursive: true, force: true });
  });
  const owner = await req('/auth/bootstrap', admin, {
    username: 'computerowner',
    displayName: 'Owner',
    password: 'synthetic-computer-password',
    adminToken: admin,
  });
  const invite = await req('/auth/invitations', owner.token, {});
  const other = await req('/auth/register', '', {
    username: 'computerother',
    displayName: 'Other',
    password: 'synthetic-computer-password',
    invite: invite.code,
  });
  const code = (await req('/relay/pairing', owner.token, {})).code;
  const device = await req('/relay/device/enroll', '', {
    code,
    name: 'Synthetic Mac',
    platform: 'darwin',
    rootLabel: 'fixture',
    allowWrite: true,
  });
  const projects = [0, 1].map((index) => ({
    id: randomUUID(),
    name: 'project-' + index,
    allowWrite: true,
    allowExecute: true,
  }));
  await req('/relay/device/workspace/announce', device.token, {
    version: 2,
    projects,
    capabilities: ['conversation_handoff_v1', 'cancellation'],
  });
  const create = (extra = {}) =>
    req('/superagent/computer/tasks', owner.token, {
      id: randomUUID(),
      title: '检查工作区',
      input: '修改指定文件并运行检查',
      deviceId: device.deviceId,
      projectId: projects[0].id,
      access: 'edit',
      execute: true,
      ...extra,
    });
  const get = async (id) => (await req('/superagent/tasks/' + id, owner.token)).task;
  const approve = (task, text, id = randomUUID(), token = owner.token) =>
    req('/superagent/computer/authorize', token, {
      id,
      taskId: task.id,
      revision: task.revision,
      text,
    });
  return {
    get app() { return app; },
    async restart() {
      app.server.closeAllConnections();
      await new Promise(resolve => app.server.close(resolve));
      app = await createApp(options);
      await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
      base = `http://127.0.0.1:${app.server.address().port}/api`;
    },
    req,
    owner,
    other,
    device,
    projects,
    create,
    get,
    approve,
    tick: (milliseconds) => {
      at += milliseconds;
    },
  };
}

test('remote delegation waits for explicit approval, preserves target and expires its worker lease', async (t) => {
  const f = await fixture(t);
  assert.equal((await f.req('/superagent/tasks', f.other.token)).computers.length, 0);
  const pending = await f.create();
  assert.equal(pending.status, 202);
  assert.equal(pending.task.status, 'waiting_user');
  assert.equal(pending.task.origin, 'computer');
  assert.equal(f.app.store.db.prepare('SELECT count(*) AS n FROM relay_jobs').get().n, 0);
  assert.equal((await f.approve(pending.task, '授权', randomUUID(), f.other.token)).status, 404);
  assert.ok([401, 403].includes((await f.approve(pending.task, '授权', randomUUID(), f.device.token)).status));
  const decisionId = randomUUID();
  const approved = await f.approve(pending.task, '授权两小时', decisionId);
  assert.equal(approved.status, 200, JSON.stringify(approved));
  assert.equal(approved.task.status, 'queued');
  assert.equal((await f.approve(pending.task, '授权两小时', decisionId)).status, 200);
  assert.equal(f.app.store.db.prepare('SELECT count(*) AS n FROM relay_jobs').get().n, 1);
  const polled = await f.req('/relay/device/workspace/jobs/poll?capacity=2', f.device.token);
  assert.equal(polled.job.deviceId, f.device.deviceId);
  assert.equal(polled.job.projectId, f.projects[0].id);
  assert.equal(polled.job.conversationId, pending.task.id);
  assert.equal(polled.job.execute, true);
  assert.equal(polled.job.canSchedule, false);
  assert.equal(polled.job.subagent, true);
  assert.equal(polled.job.access, 'edit');
  assert.ok(Date.parse(polled.job.authorization.expiresAt) > Date.now() + 119 * 60_000);
  assert.equal((await f.get(pending.task.id)).status, 'running');
  f.tick(2 * 60 * 60_000 + 1);
  assert.equal((await f.get(pending.task.id)).status, 'cancelled');
  const beat = await f.req('/relay/device/heartbeat', f.device.token, { jobId: polled.job.id });
  assert.equal(beat.cancelled, true);
  assert.equal((await f.get(pending.task.id)).authorization.active, false);
  assert.equal((await f.get(pending.task.id)).authorization.expired, true);
  const state = JSON.parse(
    f.app.store.db.prepare('SELECT state FROM relay_jobs WHERE id=?').get(polled.job.id).state,
  );
  assert.ok(state.stop.requestedAt);
});

async function interruptAtQuestion(f, grant = '授权') {
  await f.req('/relay/device/workspace/announce', f.device.token, {
    version: 2, projects: f.projects,
    capabilities: ['conversation_handoff_v1', 'cancellation', 'question_resume'],
  });
  const task = (await f.create()).task;
  assert.equal((await f.approve(task, grant)).status, 200);
  const { job } = await f.req('/relay/device/workspace/jobs/poll?capacity=2', f.device.token);
  const question = {
    id: randomUUID(), source: 'ask_user', questionId: randomUUID(), toolCallId: 'test-ask-user',
    method: 'input', title: 'Which synthetic file?', message: 'Choose scope',
    status: 'pending', createdAt: new Date().toISOString(),
  };
  const progress = await f.req('/relay/device/workspace/jobs/' + job.id + '/progress', f.device.token, {
    revision: 1, output: 'Awaiting selection', thinking: '', phase: 'Waiting', tools: [], uiRequests: [question],
  });
  assert.equal(progress.status, 'running');
  assert.equal((await f.get(task.id)).status, 'waiting_user');
  f.tick(46000);
  assert.equal((await f.req('/relay/device/workspace/jobs/poll?capacity=2', f.device.token)).job, null);
  assert.equal((await f.get(task.id)).status, 'unknown');
  return {
    task, job, question,
    path: '/relay/jobs/' + job.id + '/question-resume',
    answer: { id: question.id, value: 'README.md' },
  };
}

test('an interrupted Remote delegation resumes only its approved scope and binds replies across restart', async (t) => {
  const f = await fixture(t);
  const { task, job, path, answer } = await interruptAtQuestion(f);
  await f.restart();
  assert.equal((await f.get(task.id)).status, 'unknown');
  assert.equal((await f.req(path, f.other.token, answer)).status, 404);
  for (const override of [
    { deviceId: randomUUID() }, { projectId: f.projects[1].id }, { access: 'read' }, { execute: false },
  ]) {
    assert.equal((await f.req(path, f.owner.token, { ...answer, ...override })).status, 400);
  }

  const replies = await Promise.all([
    f.req(path, f.owner.token, answer),
    f.req(path, f.owner.token, answer),
  ]);
  assert.deepEqual(replies.map((item) => item.status).sort(), [200, 202], JSON.stringify(replies));
  const { job: continued } = replies.find((item) => item.status === 202);
  assert.equal(replies[0].job.id, replies[1].job.id);
  assert.notEqual(continued.id, job.id);
  for (const key of ['deviceId', 'projectId', 'conversationId', 'access', 'execute'])
    assert.equal(continued[key], job[key]);
  assert.equal(continued.resumeQuestion.previousTaskId, job.id);
  assert.equal(continued.resumeQuestion.answer, answer.value);
  assert.equal(continued.authorization.grantId, job.authorization.grantId);
  assert.equal(continued.authorization.active, true);
  assert.equal(continued.canSchedule, false);
  assert.equal((await f.get(task.id)).status, 'queued');
  assert.equal((await f.req(path, f.owner.token, { ...answer, value: 'different' })).status, 409);
  assert.equal((await f.req('/relay/jobs/' + continued.id, f.other.token)).status, 404);
  const storage = f.app.store.db;
  assert.equal(storage.prepare('SELECT count(*) n FROM superagent_computer_grants').get().n, 1);
  assert.equal(storage.prepare('SELECT job_id FROM superagent_computer_tasks WHERE task_id=?').get(task.id).job_id, job.id);
  assert.equal(storage.prepare('SELECT count(*) n FROM relay_jobs').get().n, 2);

  await f.restart();
  assert.equal((await f.req(path, f.owner.token, answer)).job.id, continued.id);
  const newCode = (await f.req('/relay/pairing', f.owner.token, {})).code;
  const otherDevice = await f.req('/relay/device/enroll', '', {
    code: newCode, name: 'Other synthetic Mac', platform: 'darwin', rootLabel: 'unshared fixture', allowWrite: false,
  });
  assert.ok(otherDevice.token, JSON.stringify(otherDevice));
  assert.equal((await f.req('/relay/device/workspace/jobs/poll?capacity=2', otherDevice.token)).job, null);
  assert.equal((await f.req('/relay/device/heartbeat', otherDevice.token, { jobId: continued.id })).status, 404);
  const { job: polled } = await f.req('/relay/device/workspace/jobs/poll?capacity=2', f.device.token);
  assert.equal(polled.id, continued.id);
  const route = '/relay/device/workspace/jobs/' + continued.id;
  const catalog = await f.req(route + '/app-functions', f.device.token, { action: 'catalog' });
  assert.deepEqual(catalog.functions.map((tool) => tool.name).sort(),
    ['agenda.list', 'agenda_calendar.read', 'briefing.read', 'cycles.list']);
  assert.equal((await f.req(route + '/app-functions', f.device.token, {
    action: 'invoke', name: 'contacts.list', input: {}, callId: 'no-expanding-grant',
  })).status, 404);
  await f.req(route + '/result', f.device.token, {
    revision: 1, output: 'Synthetic continuation complete', thinking: '', phase: '', tools: [], status: 'done',
  });
  const complete = await f.get(task.id);
  assert.equal(complete.status, 'succeeded');
  assert.equal(complete.report, 'Synthetic continuation complete');
  assert.equal(complete.authorization.active, false);
  assert.equal((await f.req('/relay/jobs/' + job.id, f.owner.token)).job.status, 'interrupted');
  assert.equal((await f.req('/relay/device/workspace/jobs/poll?capacity=2', f.device.token)).job, null);
});

test('expired, revoked and stopped Remote grants cannot start or revive a continuation', async (t) => {
  const f = await fixture(t);
  const expiring = await interruptAtQuestion(f, '授权1分钟');
  f.tick(15000);
  assert.equal((await f.req(expiring.path, f.owner.token, expiring.answer)).status, 403);
  const stopped = await interruptAtQuestion(f);
  const receipt = await f.req(stopped.path, f.owner.token, stopped.answer);
  assert.equal(receipt.status, 202);
  await f.req('/superagent/tasks/' + stopped.task.id, f.owner.token,
    { revision: (await f.get(stopped.task.id)).revision }, 'DELETE');
  assert.equal((await f.req('/relay/jobs/' + receipt.job.id, f.owner.token)).job.status, 'cancelled');
  assert.equal((await f.req('/relay/device/workspace/jobs/poll?capacity=2', f.device.token)).job, null);
  const revoked = await interruptAtQuestion(f, '授权1小时');
  const queued = await f.req(revoked.path, f.owner.token, revoked.answer);
  assert.equal(queued.status, 202);
  assert.equal((await f.approve(await f.get(revoked.task.id), '撤销授权')).status, 200);
  assert.equal((await f.req('/relay/jobs/' + queued.job.id, f.owner.token)).job.status, 'cancelled');
  assert.equal((await f.req(revoked.path, f.owner.token, revoked.answer)).status, 403);
  assert.equal((await f.req('/relay/device/workspace/jobs/poll?capacity=2', f.device.token)).job, null);
});

test('timed grants are project-scoped, once grants are task-scoped, and revocation stops shared work', async (t) => {
  const f = await fixture(t);
  const first = (await f.create()).task;
  const granted = await f.approve(first, '授权');
  assert.equal(granted.status, 200);
  const second = (await f.create()).task;
  assert.equal(second.status, 'waiting_user');
  assert.equal((await f.approve(second, '授权1小时')).status, 200);
  const reused = (await f.create()).task;
  assert.equal(reused.status, 'queued');
  assert.equal((await f.create({ projectId: f.projects[1].id })).task.status, 'waiting_user');
  assert.equal((await f.approve(await f.get(second.id), '撤销授权')).status, 200);
  assert.equal((await f.get(reused.id)).status, 'cancelled');
  assert.equal((await f.get(reused.id)).authorization.active, false);
  assert.equal((await f.get(first.id)).status, 'queued');
  const stopped = await f.req(
    '/superagent/tasks/' + first.id,
    f.owner.token,
    { revision: (await f.get(first.id)).revision },
    'DELETE',
  );
  assert.equal(stopped.task.status, 'cancelled');
});

test('a completed once-only lease is inactive and managed computer tools match the Pi subagent scope', async t => {
  const f = await fixture(t);
  const pending = (await f.create()).task;
  await f.approve(pending, '授权');
  const { job } = await f.req('/relay/device/workspace/jobs/poll?capacity=2', f.device.token);
  assert.equal(job.authorization.active, true);
  const route = '/relay/device/workspace/jobs/' + job.id + '/app-functions';
  const catalog = await f.req(route, f.device.token, { action: 'catalog' });
  assert.equal(catalog.status, 200, JSON.stringify(catalog));
  assert.deepEqual(catalog.functions.map(tool => tool.name).sort(), ['agenda.list', 'agenda_calendar.read', 'briefing.read', 'cycles.list']);
  const forbidden = await f.req(route, f.device.token, { action: 'invoke', name: 'contacts.list', input: {}, callId: 'forbidden' });
  assert.equal(forbidden.status, 404);
  await f.req('/relay/device/workspace/jobs/' + job.id + '/result', f.device.token, {
    revision: 1, output: 'done', thinking: '', phase: '完成', tools: [], status: 'done',
  });
  assert.equal((await f.get(pending.id)).authorization.active, false);
  assert.equal((await f.get(pending.id)).authorization.expired, false);
});

test('computer results reach the Leader and local permission revocation remains enforced', async (t) => {
  const f = await fixture(t);
  const read = await f.create({ access: 'read', execute: false, input: '读取项目文件' });
  assert.equal(read.task.status, 'queued');
  const polled = await f.req('/relay/device/workspace/jobs/poll?capacity=2', f.device.token);
  await f.req('/relay/device/workspace/jobs/' + polled.job.id + '/result', f.device.token, {
    revision: 1,
    output: '已检查项目文件。',
    thinking: '',
    phase: '完成',
    tools: [],
    status: 'done',
  });
  assert.equal((await f.get(read.task.id)).report, '已检查项目文件。');
  assert.equal((await f.get(read.task.id)).status, 'succeeded');
  f.projects[0].allowExecute = false;
  await f.req('/relay/device/workspace/announce', f.device.token, {
    version: 2,
    projects: f.projects,
  });
  const pending = (await f.create()).task;
  const denied = await f.approve(pending, '授权');
  assert.equal(denied.status, 403);
  assert.match(denied.error, /电脑端更新/);
  assert.equal((await f.get(pending.id)).status, 'waiting_user');
});

test('saved authorizations and task bindings survive restart without replaying uncertain submission', async t => {
  const f = await fixture(t);
  const original = (await f.create()).task;
  await f.approve(original, '授权2小时');
  assert.equal(f.app.store.db.prepare('SELECT count(*) AS n FROM relay_jobs').get().n, 1);
  await f.restart();
  assert.equal((await f.get(original.id)).status, 'queued');
  const next = (await f.create()).task;
  assert.equal(next.status, 'queued');
  const unknown = (await f.create({ projectId: f.projects[1].id })).task;
  f.app.store.db.prepare("UPDATE superagent_computer_tasks SET state='dispatching' WHERE task_id=?").run(unknown.id);
  await f.restart();
  assert.equal((await f.get(unknown.id)).status, 'unknown');
  assert.equal(f.app.store.db.prepare('SELECT count(*) AS n FROM relay_jobs').get().n, 2);
  assert.equal((await f.approve(await f.get(unknown.id), '授权')).status, 409);
});

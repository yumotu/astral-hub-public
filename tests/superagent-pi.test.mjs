import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/index.mjs';

const adminToken = 'superagent-pi-bridge-admin-only-fixture';
const password = 'Synthetic Pi credentials fixture';
const personalTools = ['agenda.list', 'agenda_calendar.read', 'briefing.read', 'cycles.list'];

async function fixture(t, fetchBridge) {
  const dataDir = await mkdtemp(join(tmpdir(), 'astral-superagent-pi-'));
  let app;
  let base;
  async function start() {
    app = await createApp({
      token: adminToken,
      dataDir,
      notifications: { start: false },
      piConfig: { url: 'http://fixture-pi', token: 'private-bridge-fixture', fetch: fetchBridge },
    });
    await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${app.server.address().port}/api`;
  }
  async function close() {
    const current = app;
    app = null;
    if (current) await new Promise((resolve) => current.server.close(resolve));
  }
  await start();
  t.after(async () => {
    await close();
    await rm(dataDir, { recursive: true, force: true });
  });
  async function request(path, token, method = 'GET', input) {
    if(path==='/superagent/tasks'&&method==='POST'&&input&&typeof input==='object')input={runtime:'Pi',...input};
    const raw = typeof input === 'string';
    const response = await fetch(base + path, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(input != null ? { 'Content-Type': raw ? 'application/octet-stream' : 'application/json' } : {}),
      },
      ...(input != null ? { body: raw ? input : JSON.stringify(input) } : {}),
    });
    return { status: response.status, body: await response.json() };
  }
  const owner = (await request('/auth/bootstrap', adminToken, 'POST', {
    username: 'superagentpi', displayName: 'SuperAgent Pi', password, adminToken,
  })).body;
  return { owner, request, restart: async () => { await close(); await start(); } };
}

function ndjson() {
  let controller;
  const body = new ReadableStream({ start(stream) { controller = stream; } });
  return {
    response: new Response(body, { headers: { 'Content-Type': 'application/x-ndjson' } }),
    event(event) { controller.enqueue(Buffer.from(`${JSON.stringify(event)}\n`)); },
    close() { controller.close(); },
  };
}

async function waitFor(get, expect) {
  let value;
  for (let attempt = 0; attempt < 50; attempt++) {
    value = await get();
    if (value?.status === expect) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(value?.status, expect);
}

test('configured Pi executes a real linked subagent request with its selected attachment and synchronizes waiting and results', async (t) => {
  const stream = ndjson();
  const calls = [];
  const { owner, request } = await fixture(t, async (url, options) => {
    const route = new URL(url).pathname;
    if (route === '/schedules/pending') return Response.json({ runs: [] });
    if (route === '/projects') return Response.json({ projects: [{ id: 'workspace', readOnly: false }] });
    if (route === '/ui-response') return Response.json({ ok: true });
    assert.equal(route, '/run/stream');
    calls.push(JSON.parse(options.body));
    stream.event({ type: 'extension_ui_request', id: 'details', method: 'input', title: '请选择基准日期' });
    return stream.response;
  });
  const id = randomUUID();
  const path = `/superagent/tasks/${id}`;
  const files = `/pi/conversations/${id}/files`;
  const req = (url, method, input) => request(url, owner.token, method, input);
  const get = async () => (await req(path)).body.task;
  const config = (await req('/superagent/tasks')).body;
  assert.deepEqual(config.runtimes, ['DPH','Pi']);
  assert.deepEqual(config.attachmentRuntimes, ['Pi']);
  const attachment = await req(`${files}?name=portfolio.txt`, 'POST', 'sample positions');
  assert.equal(attachment.status, 201);
  const extra = await req(`${files}?name=unselected.txt`, 'POST', 'not selected');
  assert.equal(extra.status, 201);
  const input = {
    id,
    title: '分析附件',
    input: '分析上传的文件',
    projectId: 'workspace',
    attachments: [attachment.body.file.id],
  };
  assert.equal((await req('/superagent/tasks', 'POST', { ...input, id: randomUUID() })).status, 404);
  const created = await req('/superagent/tasks', 'POST', input);
  assert.equal(created.status, 202, JSON.stringify(created.body));
  assert.equal(created.body.task.conversationId, id);
  const waiting = await waitFor(get, 'waiting_user');
  assert.equal(waiting.runtime, 'Pi');
  assert.equal(waiting.attention, '请选择基准日期');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].ownerId, owner.user.id);
  assert.equal(calls[0].conversationId, id);
  assert.notEqual(calls[0].requestId, id);
  assert.equal(calls[0].access, 'read');
  assert.equal(calls[0].canManageSkills, false);
  assert.equal(calls[0].toolAllowlist.includes('project_read'), true);
  assert.equal(calls[0].toolAllowlist.includes('project_write'), false);
  assert.equal(calls[0].toolAllowlist.includes('app_functions'), true);
  for (const name of ['goalAccess', 'hostAccess', 'mailAccess', 'sandboxAccess'])
    assert.equal(calls[0][name], undefined);
  const toolToken = calls[0].appAccess.token;
  const rpc = (input) => request('/pi/app-access', toolToken, 'POST', input);
  const catalog = await rpc({ action: 'catalog' });
  assert.equal(catalog.status, 200);
  assert.deepEqual(catalog.body.functions.map(({ name }) => name).sort(), personalTools);
  assert.equal((await rpc({ action: 'memory', query: '日期' })).status, 403);
  for (const name of ['agenda.archive', 'focus_radar.list', 'schedule.create']) {
    assert.equal((await rpc({ action: 'invoke', name, callId: name, input: {} })).status, 404);
    assert.equal((await rpc({ action: 'status', callId: name })).status, 404);
  }
  for (const name of ['agenda.create', 'agenda.update', 'agenda_calendar.configure', 'briefing.configure', 'cycles.create', 'cycles.update', 'cycles.run', 'cycles.archive']) {
    assert.equal((await rpc({action:'invoke',name,callId:name,input:{}})).status,404);
  }
  assert.deepEqual((await req('/superagent/agenda')).body.items, []);
  assert.deepEqual(calls[0].files.map(({ id }) => id), input.attachments);
  assert.equal((await req(path, 'PATCH', { status: 'running', revision: waiting.revision })).status, 409);
  assert.equal((await req('/superagent/tasks', 'POST', { ...input, attachments: [] })).status, 409);
  const response = await req(`/pi/tasks/${calls[0].requestId}/ui`, 'POST', { id: 'details', value: '最近一日' });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  await waitFor(get, 'running');
  stream.event({ type: 'done', output: '已检查指定文件。', tools: [] });
  stream.close();
  const result = await waitFor(get, 'succeeded');
  assert.equal(result.report, '已检查指定文件。');
  assert.equal(result.progress, 100);
  assert.equal(result.attention, '');
  assert.equal((await rpc({ action: 'catalog' })).status, 403);
  assert.equal((await req('/superagent/tasks', 'POST', input)).body.task.status, 'succeeded');
  assert.equal(calls.length, 1);
  const conversation = (await req(`/pi/conversations/${id}`)).body;
  assert.equal(conversation.conversation.title, input.title);
  assert.equal(conversation.turns[0].output, result.report);
});

test('resuming an interrupted SuperAgent question retains the personal app function boundary', async (t) => {
  const before = ndjson();
  const after = ndjson();
  const calls = [];
  const { owner, request, restart } = await fixture(t, async (url, options) => {
    const route = new URL(url).pathname;
    if (route === '/schedules/pending') return Response.json({ runs: [] });
    if (route === '/cancel') return Response.json({ ok: true });
    assert.equal(route, '/run/stream');
    const body = JSON.parse(options.body);
    calls.push(body);
    return calls.length === 1 ? before.response : after.response;
  });
  const id = randomUUID();
  const req = (url, method, input) => request(url, owner.token, method, input);
  const get = async () => (await req(`/superagent/tasks/${id}`)).body.task;
  assert.equal((await req('/superagent/tasks', 'POST', { id, title: '安排任务', input: '把整理工作加进待办' })).status, 202);
  const questionId = randomUUID();
  before.event({
    type: 'extension_ui_request', id: 'agenda-date', source: 'ask_user', questionId,
    toolCallId: 'ask-date', method: 'input', title: '需要安排在哪天？', message: '请输入日期',
  });
  await waitFor(get, 'waiting_user');
  const first = calls[0];
  assert.ok(first.appAccess.token);
  await restart();
  before.close();
  await waitFor(get, 'unknown');
  const result = await req(`/pi/tasks/${first.requestId}/question-resume`, 'POST', { id: 'agenda-date', value: '2026-12-03' });
  assert.equal(result.status, 202, JSON.stringify(result.body));
  const resumed = result.body.task.id;
  const getResumed = async () => (await req('/pi/tasks')).body.tasks.find((task) => task.id === resumed);
  await waitFor(getResumed, 'running');
  assert.equal(calls.length, 2);
  const call = calls[1];
  assert.equal(call.resumeQuestion.questionId, questionId);
  assert.equal(call.toolAllowlist.includes('app_functions'), true);
  assert.equal(call.hostAccess, undefined);
  assert.equal(call.sandboxAccess, undefined);
  const catalog = await request('/pi/app-access', call.appAccess.token, 'POST', { action: 'catalog' });
  assert.equal(catalog.status, 200);
  assert.deepEqual(catalog.body.functions.map(({ name }) => name).sort(), personalTools);
  assert.equal((await request('/pi/app-access', first.appAccess.token, 'POST', { action: 'catalog' })).status, 403);
  after.event({ type: 'done', output: '已核对具体日期。', tools: [] });
  after.close();
  await waitFor(getResumed, 'done');
});

test('an interrupted server Pi delegation is reconciled as unknown on restart and is never resubmitted', async (t) => {
  const stream = ndjson();
  let runs = 0;
  const { owner, request, restart } = await fixture(t, async (url) => {
    if (new URL(url).pathname === '/schedules/pending') return Response.json({ runs: [] });
    assert.equal(new URL(url).pathname, '/run/stream');
    runs++;
    return stream.response;
  });
  const input = { id: randomUUID(), title: '重启核对', input: '运行中的只读任务', runtime: 'Pi' };
  const path = `/superagent/tasks/${input.id}`;
  const get = async () => (await request(path, owner.token)).body.task;
  assert.equal((await request('/superagent/tasks', owner.token, 'POST', input)).status, 202);
  await waitFor(get, 'running');
  await restart();
  stream.close();
  const result = await waitFor(get, 'unknown');
  assert.match(result.report, /服务重启/);
  assert.equal((await request('/superagent/tasks', owner.token, 'POST', input)).body.task.status, 'unknown');
  assert.equal(runs, 1);
});

test('Pi follow-up only receives bounded prior visible turns for the same account and project', async (t) => {
  const calls = [];
  const { owner, request } = await fixture(t, async (url, options) => {
    const route = new URL(url).pathname;
    if (route === '/schedules/pending') return Response.json({ runs: [] });
    if (route === '/projects') return Response.json({ projects: [{ id: 'workspace', readOnly: false }] });
    assert.equal(route, '/run/stream');
    const body = JSON.parse(options.body);
    calls.push(body);
    return new Response(`${JSON.stringify({ type: 'done', output: `结论 ${calls.length}`, tools: [], thinking: 'private thinking' })}\n`, {
      headers: { 'Content-Type': 'application/x-ndjson' },
    });
  });
  const invite = (await request('/auth/invitations', owner.token, 'POST', {})).body.code;
  const other = (await request('/auth/register', '', 'POST', {
    username: 'superagentother', displayName: '另一个账号', password, invite,
  })).body;
  async function task(token, input, projectId) {
    const id = randomUUID();
    assert.equal((await request('/superagent/tasks', token, 'POST', { id, title: input.slice(0, 30), input, projectId })).status, 202);
    await waitFor(async () => (await request(`/superagent/tasks/${id}`, token)).body.task, 'succeeded');
  }
  const original = `日期截至昨天 ${'甲'.repeat(700)}`;
  await task(owner.token, original);
  await task(owner.token, '演示授权码：sensitive-fixture-secret');
  await task(other.token, '另一个账号的信息');
  await task(owner.token, '另一个项目的任务', 'workspace');
  await task(owner.token, '继续上一件事');
  assert.deepEqual(calls[2].history, []);
  assert.deepEqual(calls[3].history, []);
  assert.deepEqual(calls[4].history, [
    { role: 'user', content: original.slice(0, 600) },
    { role: 'assistant', content: '结论 1' },
  ]);
});

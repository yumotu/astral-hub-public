import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/index.mjs';
import { seedRelayDelegation } from './fixtures/relay-delegation.mjs';
import { workDph } from './fixtures/work-dph.mjs';
import { createPiSchedulePump } from '../server/pi-schedules.mjs';
async function fixture(t, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'astral-computer-chats-'));
  let time = Date.now();
  const adminToken = 'synthetic-computer-chats-admin-token-12345678';
  const app = await createApp({ ...options, token: adminToken, dataDir: dir, now: () => time });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const req = async (path, data, auth, method) => {
    const r = await fetch(`http://127.0.0.1:${app.server.address().port}/api` + path, {
      method: method || (data ? 'POST' : 'GET'),
      headers: {
        ...(auth ? { Authorization: 'Bearer ' + auth } : {}),
        ...(data ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(data ? { body: JSON.stringify(data) } : {}),
    });
    return { status: r.status, body: await r.json() };
  };
  const owner = (
    await req('/auth/bootstrap', {
      username: 'chatsowner',
      password: 'Synthetic-chats-password',
      displayName: 'Chats',
      adminToken,
    })
  ).body;
  const invite = (await req('/auth/invitations', {}, owner.token)).body;
  const other = (
    await req('/auth/register', {
      username: 'chatsother',
      password: 'Synthetic-chats-password',
      displayName: 'Other',
      invite: invite.code,
    })
  ).body;
  const code = (await req('/relay/pairing', {}, owner.token)).body.code;
  const device = (
    await req('/relay/device/enroll', {
      code,
      name: 'Test computer',
      platform: 'darwin',
      rootLabel: 'synthetic',
      allowWrite: true,
    })
  ).body;
  const projects = [
    { id: randomUUID(), name: 'one', allowWrite: true, allowExecute: false },
    { id: randomUUID(), name: 'two', allowWrite: false, allowExecute: false },
  ];
  const announce = () =>
    req('/relay/device/workspace/announce', { version: 2, projects }, device.token);
  await announce();
  t.after(async () => {
    app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    await rm(dir, { recursive: true, force: true });
  });
  const submit = (conversationId = randomUUID(), input = 'synthetic', extra = {}) => ({
    id: randomUUID(),
    deviceId: device.deviceId,
    projectId: projects[0].id,
    conversationId,
    input,
    access: 'read',
    execute: false,
    deliveryPreference: 'steer',
    ...extra,
  });
  async function admitDelegation(job) {
    assert.equal(job.deliveryPreference, 'queue');
    const ordinary = await req('/relay/submissions', job, owner.token);
    assert.equal(ordinary.status, 410, JSON.stringify(ordinary));
    seedRelayDelegation(app.store.db, owner.user.id, job, new Date(time).toISOString());
    const accepted = await req('/relay/submissions', job, owner.token);
    assert.equal(accepted.status, 202, JSON.stringify(accepted));
    return accepted;
  }
  function saveLegacyJob(job, status, { state = {}, parentId = null, sent = false, output = '' } = {}) {
    const at = new Date(time).toISOString();
    const db = app.store.db;
    db.prepare(`INSERT OR IGNORE INTO relay_conversations (id, owner, device_id, project_id, title, created_at, updated_at)
      VALUES(?,?,?,?,?,?,?)`).run(job.conversationId, owner.user.id, job.deviceId, job.projectId, job.input, at, at);
    db.prepare(`INSERT INTO relay_jobs(id,owner,device_id,project_id,conversation_id,input,access,execute,status,state,
      submission,parent_id,delivery_sent,output,attachments,thinking_level,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(job.id, owner.user.id, job.deviceId, job.projectId, job.conversationId, job.input, job.access,
        Number(job.execute), status, JSON.stringify(state), JSON.stringify(job), parentId, Number(sent), output,
        JSON.stringify(job.attachments || []), job.thinkingLevel || 'off', at, at);
  }
  const poll = () => req('/relay/device/workspace/jobs/poll?capacity=2', undefined, device.token);
  const state = { revision: 1, output: 'partial', thinking: '', phase: '正在回复', tools: [] };
  return {
    base: `http://127.0.0.1:${app.server.address().port}/api`,
    req,
    owner,
    other,
    device,
    projects,
    announce,
    submit,
    admitDelegation,
    saveLegacyJob,
    poll,
    state,
    db: app.store.db,
    tick: (ms) => (time += ms),
  };
}
test('computer cancellation remains pending until the executor acknowledges stop and keeps the same conversation lane blocked', async (t) => {
  const f = await fixture(t),
    p = f.submit(undefined, 'Stop delegation', { deliveryPreference: 'queue' });
  await f.admitDelegation(p);
  await f.poll();
  await f.req('/relay/device/workspace/jobs/' + p.id + '/progress', f.state, f.device.token);
  await f.req('/relay/jobs/' + p.id + '/cancel', {}, f.owner.token);
  assert.equal(
    (await f.req('/relay/jobs/' + p.id, undefined, f.owner.token)).body.job.stopPending,
    true,
  );
  const next = f.submit(p.conversationId, 'after stop', { deliveryPreference: 'queue' });
  assert.equal((await f.req('/relay/submissions', next, f.owner.token)).status, 410);
  assert.equal((await f.poll()).body.job, null);
  await f.req(
    '/relay/device/workspace/jobs/' + p.id + '/result',
    { ...f.state, revision: 2, status: 'done', output: 'late completion must not revive' },
    f.device.token,
  );
  assert.equal(
    (await f.req('/relay/jobs/' + p.id, undefined, f.owner.token)).body.job.stopPending,
    true,
  );
  await f.req(
    '/relay/device/workspace/jobs/' + p.id + '/result',
    { ...f.state, revision: 3, status: 'cancelled' },
    f.device.token,
  );
  const stopped = (await f.req('/relay/jobs/' + p.id, undefined, f.owner.token)).body.job;
  assert.equal(stopped.stopPending, false);
  assert.equal(stopped.status, 'cancelled');
  assert.equal(stopped.output, 'partial');
  assert.equal((await f.req('/relay/submissions', next, f.owner.token)).status, 410);
  assert.equal((await f.poll()).body.job, null);
  const independent = f.submit(undefined, 'Explicit new delegation after stop', { deliveryPreference: 'queue' });
  await f.admitDelegation(independent);
  assert.equal((await f.poll()).body.job.id, independent.id);
});
test('interrupted ordinary computer questions remain readable and cannot dispatch continuations', async (t) => {
  const f = await fixture(t);
  await f.req(
    '/relay/device/workspace/announce',
    { version: 2, projects: f.projects, capabilities: ['question_resume'] },
    f.device.token,
  );
  const p = f.submit(undefined, 'Original task', { access: 'edit' });
  const question = {
    id: randomUUID(), source: 'ask_user', questionId: randomUUID(),
    toolCallId: 'original-question', method: 'input', title: 'Which file?',
    message: 'Select the scope', status: 'pending', createdAt: new Date().toISOString(),
  };
  f.saveLegacyJob(p, 'interrupted', { state: { uiRequests: [question] } });
  const path = '/relay/jobs/' + p.id;
  const answer = { id: question.id, value: 'Only README.md' };
  const saved = await f.req(path, undefined, f.owner.token);
  assert.equal(saved.body.job.status, 'interrupted');
  assert.deepEqual(saved.body.job.uiRequests, [question]);
  assert.equal((await f.req(path, undefined, f.other.token)).status, 404);
  assert.equal((await f.req(path + '/question-resume', answer, f.other.token)).status, 404);
  for (const reply of [answer, { ...answer, value: 'different' }, answer])
    assert.equal((await f.req(path + '/question-resume', reply, f.owner.token)).status, 410);
  assert.equal((await f.poll()).body.job, null);
  assert.deepEqual((await f.req(path, undefined, f.owner.token)).body.job, saved.body.job);
  const unknown = f.submit(p.conversationId, 'Other unknown operation', { deliveryPreference: 'queue' });
  f.saveLegacyJob(unknown, 'interrupted');
  assert.equal((await f.req(path + '/question-resume', answer, f.owner.token)).status, 410);
  await f.req('/relay/device/workspace/announce', {
    version: 2, projects: f.projects.map((project) => ({ ...project, allowWrite: false })),
    capabilities: ['question_resume'],
  }, f.device.token);
  assert.equal((await f.req(path + '/question-resume', answer, f.owner.token)).status, 410);
  assert.equal(f.db.prepare('SELECT count(*) n FROM relay_jobs WHERE resumed IS NOT NULL').get().n, 0);
  assert.equal(f.db.prepare('SELECT count(*) n FROM relay_jobs WHERE conversation_id=?').get(p.conversationId).n, 2);
});

test('DPH Work can invoke scoped account app functions without a Relay file-write grant', async (t) => {
  const dph = workDph();
  const f = await fixture(t, { dshRemote: dph.config });
  const legacy = f.submit(undefined, 'app functions', { projectId: f.projects[1].id });
  assert.equal((await f.req('/relay/submissions', legacy, f.owner.token)).status, 410);
  assert.equal((await f.poll()).body.job, null);
  const conversation = await dph.open(f.req, f.owner.token);
  const id = randomUUID();
  const grant = await dph.begin(f.req, f.owner.token, conversation, id, 'app functions');
  const command = (payload, token) => dph.call(f.req, id, payload, token);
  const invoke = (name, input, callId) => command({ action: 'invoke', name, input, callId });
  assert.equal((await command({ action: 'catalog' }, f.owner.token)).status, 403);
  const catalog = (await command({ action: 'catalog' })).body;
  assert.ok(catalog.functions.some((item) => item.name === 'contacts.send'));
  assert.ok(catalog.functions.some((item) => item.name === 'attachments.list'));
  const inputs = await invoke('attachments.list', {}, 'attachments');
  assert.equal(inputs.status, 200);
  assert.deepEqual(inputs.body.result.files, []);
  const runtime = await invoke('assistant.runtime', {}, 'runtime');
  assert.equal(runtime.status, 200);
  assert.equal(runtime.body.result.runtime.backend, 'dsh');
  assert.equal(runtime.body.result.runtime.transport, 'dsh-remote');
  assert.equal(runtime.body.result.runtime.projectId, 'workspace');
  assert.equal(runtime.body.result.runState.state, 'executing');
  const learning = await invoke('learning.list', {}, 'list');
  assert.deepEqual(learning.body.result.lessons, []);
  await f.req('/social/contacts', { username: f.other.user.username }, f.owner.token);
  await f.req('/social/contacts/' + f.owner.user.id, { accept: true }, f.other.token);
  const destination = { contactId: f.other.user.id, content: 'Remote chat synthetic message' };
  const proposal = (await invoke('contacts.send', destination, 'send')).body;
  assert.equal(proposal.state, 'prepared');
  const path = '/app-functions/requests/' + proposal.id + '/confirm';
  assert.equal((await f.req(path, {}, grant.token)).status, 401);
  assert.equal((await f.req(path, {}, f.other.token)).status, 404);
  assert.equal((await f.req(path, {}, f.owner.token)).body.state, 'done');
  const otherConversation = await dph.open(f.req, f.owner.token);
  const otherId = randomUUID();
  await dph.begin(f.req, f.owner.token, otherConversation, otherId, 'Another authorized task');
  assert.equal((await dph.call(f.req, otherId, { action: 'status', id: proposal.id })).status, 404);
  const expired = (await invoke('contacts.send', { ...destination, content: 'Expired request' }, 'expired')).body;
  f.tick(20 * 60000);
  assert.ok([403, 409].includes((await command({ action: 'catalog' })).status));
  assert.equal((await f.req('/app-functions/requests/' + expired.id + '/confirm', {}, f.owner.token)).status, 409);
  assert.equal(f.db.prepare('SELECT count(*) n FROM direct_messages').get().n, 1);
});

test('computer runtime identity and optional capabilities stay bound across offline status, cancellation and reopening', async (t) => {
  const f = await fixture(t),
    p = f.submit(undefined, 'Bound delegated runtime', { deliveryPreference: 'queue' });
  await f.req(
    '/relay/device/workspace/announce',
    {
      version: 2,
      projects: f.projects,
      capabilities: ['thinking_levels', 'chat_inputs', 'interactive_questions', 'streaming'],
    },
    f.device.token,
  );
  const created = await f.admitDelegation(p);
  assert.equal(created.status, 202);
  const runtime = created.body.job.runtime;
  assert.equal(runtime.sessionKey, p.conversationId);
  assert.equal(runtime.transport, 'astral-relay');
  assert.equal(runtime.location, 'computer');
  assert.equal(created.body.job.runState.state, 'queued');
  assert.equal((await f.poll()).body.job.runState.state, 'executing');
  const snapshot = await f.req('/relay/conversations/' + p.conversationId, null, f.owner.token);
  assert.deepEqual(snapshot.body.conversation.runtime, runtime);
  assert.equal(
    (await f.req('/relay/conversations/' + p.conversationId, null, f.other.token)).status,
    404,
  );
  const listPath = '/relay/projects?deviceId=' + f.device.deviceId;
  let agent = (await f.req(listPath, null, f.owner.token)).body.projects[0].agent;
  assert.equal(agent.capabilities.thinking.supported, true);
  assert.equal(agent.capabilities.questions.supported, true);
  assert.equal(agent.capabilities.stop.supported, false);
  await f.req('/relay/jobs/' + p.id + '/cancel', {}, f.owner.token);
  assert.equal(
    (await f.req('/relay/jobs/' + p.id, null, f.owner.token)).body.job.runState.state,
    'stopping',
  );
  f.tick(46000);
  agent = (await f.req(listPath, null, f.owner.token)).body.projects[0].agent;
  assert.equal(agent.capabilities.attachments.supported, false);
  assert.match(agent.capabilities.attachments.reason, /离线/);
  assert.deepEqual(
    JSON.parse(
      f.db
        .prepare(
          "SELECT runtime FROM agent_conversation_bindings WHERE owner=? AND origin='computer' AND conversation_id=?",
        )
        .get(f.owner.user.id, p.conversationId).runtime,
    ),
    runtime,
  );
});

test('legacy computer schedules keep their exact scope in isolation and the ordinary app never polls them', async (t) => {
  let bridgeCalls = 0;
  const f = await fixture(t, {
    piConfig: {
      url: 'http://synthetic-scheduler', token: 'synthetic-only',
      fetch: async () => { bridgeCalls++; return Response.json({ runs: [] }); },
    },
  });
  const root = f.submit(undefined, 'create a bound schedule', { projectId: f.projects[1].id });
  assert.equal((await f.req('/relay/submissions', root, f.owner.token)).status, 410);
  assert.equal((await f.poll()).body.job, null);
  const run = {
    id: randomUUID(), ownerId: f.owner.user.id, conversationId: root.conversationId,
    projectId: root.projectId, jobId: 'synthetic-plan', jobName: 'check', scheduledAt: 'synthetic-slot',
    input: '/long-goal Verify the project', access: 'read', thinkingLevel: 'off', timeZone: 'Asia/Shanghai',
    toolAllowlist: ['project_read'], skills: [], status: 'queued',
    createdAt: new Date().toISOString(), output: '', error: '',
    target: { kind: 'computer', deviceId: f.device.deviceId, execute: false },
  };
  const revoked = { ...run, id: randomUUID(), scheduledAt: 'next-slot' };
  const acks = [], claims = new Map();
  let pending = run, online = false, authorized = true;
  const pump = createPiSchedulePump({
    interval: 60000,
    bridge: async (_path, ack) => ack ? (acks.push(ack), { ok: true }) : { runs: [pending] },
    tasks: {
      get: () => assert.fail('computer occurrence fell back to server'),
      add: () => assert.fail('computer occurrence was added to the server queue'),
    },
    ownerAllowed: (id) => id === f.owner.user.id,
    scope: () => null,
    completed: () => null,
    computer: async (occurrence) => {
      assert.deepEqual(occurrence, pending);
      if (!authorized) throw Object.assign(Error('Project access revoked'), { status: 403 });
      if (!online) return;
      if (!claims.has(occurrence.id)) claims.set(occurrence.id, { status: 'queued' });
      return claims.get(occurrence.id);
    },
  });
  t.after(() => pump.close());
  await pump.tick();
  assert.equal(acks.length, 0);
  online = true;
  await pump.tick();
  assert.equal(acks.at(-1).status, 'accepted');
  claims.set(run.id, { status: 'done', output: 'Synthetic completed occurrence' });
  await pump.tick();
  assert.equal(acks.at(-1).status, 'done');
  assert.equal(claims.size, 1);
  pending = revoked;
  authorized = false;
  await pump.tick();
  assert.equal(acks.at(-1).status, 'error');
  assert.equal(acks.at(-1).disablePlan, true);
  assert.equal(claims.has(revoked.id), false);
  // Run past the original Work scheduler's tick with application HTTP active.
  await new Promise((resolve) => setTimeout(resolve, 1150));
  assert.equal(bridgeCalls, 0);
  assert.equal(f.db.prepare('SELECT count(*) n FROM relay_jobs WHERE id IN (?,?)').get(run.id, revoked.id).n, 0);
  assert.equal(f.db.prepare('SELECT count(*) n FROM pi_tasks WHERE id IN (?,?)').get(run.id, revoked.id).n, 0);
});

test('computer conversations keep project/account bindings, independent lanes, progress and idempotent submissions', async (t) => {
  const f = await fixture(t),
    a = f.submit(undefined, 'lane A', { deliveryPreference: 'queue' }),
    b = f.submit(undefined, 'lane B', { deliveryPreference: 'queue' }),
    c = f.submit(a.conversationId, 'old ordinary next', { deliveryPreference: 'queue' });
  for (const p of [a, b]) await f.admitDelegation(p);
  assert.equal((await f.req('/relay/submissions', c, f.owner.token)).status, 410);
  assert.equal((await f.req('/relay/submissions', a, f.owner.token)).status, 200);
  assert.equal(
    (await f.req('/relay/submissions', { ...a, input: 'changed' }, f.owner.token)).status,
    409,
  );
  assert.equal(
    (await f.req('/relay/device/poll', undefined, f.device.token)).body.job,
    null,
    'legacy device cannot claim scoped jobs',
  );
  const first = (await f.poll()).body.job,
    second = (await f.poll()).body.job;
  assert.equal(first.id, a.id);
  assert.equal(second.id, b.id);
  assert.equal((await f.poll()).body.job, null);
  assert.equal((await f.req('/relay/jobs/' + a.id, undefined, f.other.token)).status, 404);
  assert.equal(
    (
      await f.req(
        '/relay/submissions',
        { ...f.submit(a.conversationId), projectId: f.projects[1].id },
        f.owner.token,
      )
    ).status,
    409,
  );
  const base = '/relay/device/workspace/jobs/' + a.id;
  assert.equal((await f.req(base + '/progress', f.state, f.device.token)).status, 200);
  await f.req(
    base + '/progress',
    { ...f.state, revision: 2, output: 'new partial' },
    f.device.token,
  );
  await f.req(base + '/progress', f.state, f.device.token);
  assert.equal(
    (await f.req('/relay/jobs/' + a.id, undefined, f.owner.token)).body.job.output,
    'new partial',
  );
  await f.req(
    base + '/result',
    { ...f.state, revision: 3, output: 'final', status: 'done' },
    f.device.token,
  );
  assert.equal((await f.req('/relay/submissions', c, f.owner.token)).status, 410);
  const next = f.submit(undefined, 'new authorized lane', { deliveryPreference: 'queue' });
  await f.admitDelegation(next);
  assert.equal((await f.poll()).body.job.id, next.id);
  const history = (
    await f.req('/relay/conversations/' + a.conversationId, undefined, f.owner.token)
  ).body;
  assert.deepEqual(
    history.jobs.map((j) => j.id),
    [a.id],
  );
  assert.equal(history.jobs[0].output, 'final');
  assert.equal(
    (await f.req('/relay/conversations/' + a.conversationId, undefined, f.other.token)).status,
    404,
  );
  assert.equal(
    (
      await f.req(
        '/relay/submissions',
        f.submit(undefined, 'forbidden', { projectId: f.projects[1].id, access: 'edit' }),
        f.owner.token,
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await f.req(
        '/relay/submissions',
        f.submit(undefined, 'forbidden', { execute: true }),
        f.owner.token,
      )
    ).status,
    403,
  );
});
test('relay confirms only previously sent steering and never revives revoked or disconnected work', async (t) => {
  const f = await fixture(t),
    p = f.submit(undefined, 'delegated conversation', { deliveryPreference: 'queue' });
  await f.admitDelegation(p);
  await f.poll();
  const addition = f.submit(p.conversationId, 'Previously sent supplement');
  const unsent = f.submit(p.conversationId, 'Never sent supplement');
  f.saveLegacyJob(addition, 'delivering', { parentId: p.id, sent: true });
  f.saveLegacyJob(unsent, 'delivering', { parentId: p.id });
  const controlPath = `/relay/device/workspace/jobs/${p.id}/control`;
  assert.equal((await f.req(controlPath, { id: unsent.id, status: 'applied' }, f.device.token)).status, 409);
  const heartbeat = () => f.req('/relay/device/heartbeat', { jobId: p.id }, f.device.token);
  assert.deepEqual((await heartbeat()).body.controls, []);
  assert.deepEqual((await heartbeat()).body.controls, []);
  assert.equal((await f.req('/relay/jobs/' + unsent.id, undefined, f.owner.token)).body.job.status, 'interrupted');
  assert.equal(f.db.prepare('SELECT delivery_sent FROM relay_jobs WHERE id=?').get(unsent.id).delivery_sent, 0);
  await f.req(
    `/relay/device/workspace/jobs/${p.id}/control`,
    { id: addition.id, status: 'applied' },
    f.device.token,
  );
  await f.req(
    `/relay/device/workspace/jobs/${p.id}/control`,
    { id: addition.id, status: 'accepted' },
    f.device.token,
  );
  assert.equal(
    (await f.req('/relay/jobs/' + addition.id, undefined, f.owner.token)).body.job.status,
    'applied',
  );
  await f.req(
    `/relay/device/workspace/jobs/${p.id}/result`,
    { ...f.state, status: 'done' },
    f.device.token,
  );
  assert.equal(
    (await f.req('/relay/jobs/' + addition.id, undefined, f.owner.token)).body.job.status,
    'done',
  );
  const unknown = f.submit(undefined, 'Unknown delegation', { deliveryPreference: 'queue' });
  await f.admitDelegation(unknown);
  await f.poll();
  f.tick(46000);
  assert.equal(
    (await f.req('/relay/jobs/' + unknown.id, undefined, f.owner.token)).body.job.status,
    'interrupted',
  );
  await f.req(
    `/relay/device/workspace/jobs/${unknown.id}/result`,
    { ...f.state, status: 'done' },
    f.device.token,
  );
  assert.equal(
    (await f.req('/relay/jobs/' + unknown.id, undefined, f.owner.token)).body.job.status,
    'interrupted',
  );
  assert.equal(
    (
      await f.req(
        '/relay/submissions',
        f.submit(unknown.conversationId, 'must not auto resume'),
        f.owner.token,
      )
    ).status,
    410,
  );
  const running = f.submit(undefined, 'Revoked delegation', { deliveryPreference: 'queue' });
  await f.admitDelegation(running);
  await f.poll();
  f.projects.splice(0, 1);
  await f.announce();
  assert.equal(
    (await f.req('/relay/device/heartbeat', { jobId: running.id }, f.device.token)).body.cancelled,
    true,
  );
});

test('computer PTY transport requires local execution, preserves cursors and never repeats unknown keystrokes', async (t) => {
  const f = await fixture(t),
    id = randomUUID(),
    open = { id, deviceId: f.device.deviceId, projectId: f.projects[0].id, cols: 80, rows: 24 };
  assert.equal((await f.req('/relay/terminals', open, f.owner.token)).status, 403);
  f.projects[0].allowExecute = true;
  await f.announce();
  assert.equal((await f.req('/relay/terminals', open, f.owner.token)).status, 202);
  assert.equal((await f.req('/relay/terminals', open, f.owner.token)).status, 200);
  assert.equal((await f.req('/relay/terminals/' + id, undefined, f.other.token)).status, 404);
  async function admitDelegation(job) {
    assert.equal(job.deliveryPreference, 'queue');
    const ordinary = await req('/relay/submissions', job, owner.token);
    assert.equal(ordinary.status, 410, JSON.stringify(ordinary));
    seedRelayDelegation(app.store.db, owner.user.id, job, new Date(time).toISOString());
    const accepted = await req('/relay/submissions', job, owner.token);
    assert.equal(accepted.status, 202, JSON.stringify(accepted));
    return accepted;
  }
  function saveLegacyJob(job, status, { state = {}, parentId = null, sent = false, output = '' } = {}) {
    const at = new Date(time).toISOString();
    const db = app.store.db;
    db.prepare(`INSERT OR IGNORE INTO relay_conversations (id, owner, device_id, project_id, title, created_at, updated_at)
      VALUES(?,?,?,?,?,?,?)`).run(job.conversationId, owner.user.id, job.deviceId, job.projectId, job.input, at, at);
    db.prepare(`INSERT INTO relay_jobs(id,owner,device_id,project_id,conversation_id,input,access,execute,status,state,
      submission,parent_id,delivery_sent,output,attachments,thinking_level,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(job.id, owner.user.id, job.deviceId, job.projectId, job.conversationId, job.input, job.access,
        Number(job.execute), status, JSON.stringify(state), JSON.stringify(job), parentId, Number(sent), output,
        JSON.stringify(job.attachments || []), job.thinkingLevel || 'off', at, at);
  }
  const poll = () => f.req('/relay/device/workspace/poll?batch=1', undefined, f.device.token);
  assert.equal((await poll()).body.operations[0].kind, 'terminal_open');
  assert.deepEqual((await poll()).body.operations, []);
  const sync = (chunks, closed = false) =>
    f.req(
      '/relay/device/workspace/terminals/sync',
      { sessions: [{ id, closed, exitCode: closed ? 0 : null, chunks }] },
      f.device.token,
    );
  const chunk = { seq: 1, data: '真实输出替身\r\n' };
  assert.equal((await sync([chunk])).body.acks[id], 1);
  await sync([chunk]);
  const read = (await f.req('/relay/terminals/' + id, undefined, f.owner.token)).body;
  assert.equal(read.status, 'open');
  assert.deepEqual(read.chunks, [chunk]);
  const key = { id: randomUUID(), data: 'printf test\r' };
  assert.equal((await f.req('/relay/terminals/' + id + '/input', key, f.owner.token)).status, 202);
  assert.equal((await f.req('/relay/terminals/' + id + '/input', key, f.owner.token)).status, 200);
  assert.equal(
    (
      await f.req(
        '/relay/terminals/' + id + '/input',
        { ...key, data: 'different\r' },
        f.owner.token,
      )
    ).status,
    409,
  );
  const action = (await poll()).body.operations;
  assert.equal(action.length, 1);
  assert.equal(action[0].data, key.data);
  await f.req(
    '/relay/device/workspace/result',
    { id: key.id, status: 'done', result: { accepted: true } },
    f.device.token,
  );
  const finalRead = (await f.req('/relay/terminals/' + id + '?after=1', undefined, f.owner.token))
    .body;
  assert.deepEqual(finalRead.chunks, []);
  assert.equal(finalRead.inputReceipts[0].status, 'done');
  const expired = { id: randomUUID(), data: 'must not run later\r' };
  await f.req('/relay/terminals/' + id + '/input', expired, f.owner.token);
  f.tick(11000);
  assert.deepEqual((await poll()).body.operations, []);
  assert.equal(
    (await f.req('/relay/operations/' + expired.id, undefined, f.owner.token)).body.operation
      .status,
    'cancelled',
  );
  await f.req('/relay/terminals/' + id + '/close', { id: randomUUID() }, f.owner.token);
  assert.deepEqual((await sync([], false)).body.close, [id]);
  assert.equal(
    (
      await f.req(
        '/relay/terminals/' + id + '/input',
        { id: randomUUID(), data: 'x' },
        f.owner.token,
      )
    ).status,
    409,
  );
  await sync([], true);
  assert.equal((await f.req('/relay/terminals/' + id, undefined, f.owner.token)).body.closed, true);
});

test('a restarted terminal is interrupted, revoked projects cannot receive input and arbitrary file actions cannot open a shell', async (t) => {
  const f = await fixture(t);
  f.projects[0].allowExecute = true;
  await f.announce();
  const id = randomUUID(),
    open = { id, deviceId: f.device.deviceId, projectId: f.projects[0].id, cols: 80, rows: 24 };
  await f.req('/relay/terminals', open, f.owner.token);
  await f.req(
    '/relay/device/workspace/terminals/sync',
    {
      sessions: [
        { id, closed: false, exitCode: null, chunks: [{ seq: 1, data: 'retained output' }] },
      ],
    },
    f.device.token,
  );
  await f.req('/relay/device/workspace/terminals/sync', { sessions: [] }, f.device.token);
  const r = (await f.req('/relay/terminals/' + id, undefined, f.owner.token)).body;
  assert.equal(r.status, 'interrupted');
  assert.equal(r.chunks[0].data, 'retained output');
  assert.equal(
    (
      await f.req(
        '/relay/operations',
        {
          id: randomUUID(),
          deviceId: f.device.deviceId,
          projectId: f.projects[0].id,
          operation: { kind: 'terminal_open', sessionId: randomUUID() },
        },
        f.owner.token,
      )
    ).status,
    400,
  );
  f.projects[0].allowExecute = false;
  await f.announce();
  assert.equal(
    (
      await f.req(
        '/relay/terminals/' + id + '/input',
        { id: randomUUID(), data: 'x' },
        f.owner.token,
      )
    ).status,
    403,
  );
});

test('older computer conversations remain paginated, versioned and isolated without creating empty conversations', async (t) => {
  const f = await fixture(t),
    base = '/relay/conversations?deviceId=' + f.device.deviceId + '&projectId=' + f.projects[0].id;
  assert.deepEqual((await f.req(base, undefined, f.owner.token)).body.conversations, []);
  const insert = f.db.prepare(
    'INSERT INTO relay_conversations(id,owner,device_id,project_id,title,created_at,updated_at) VALUES(?,?,?,?,?,?,?)',
  );
  for (let i = 0; i < 101; i++) {
    const at = new Date(Date.UTC(2026, 10, 1, 0, 0, i)).toISOString();
    insert.run(
      randomUUID(),
      f.owner.user.id,
      f.device.deviceId,
      f.projects[0].id,
      'synthetic ' + i,
      at,
      at,
    );
  }
  const first = (await f.req(base, undefined, f.owner.token)).body;
  assert.equal(first.conversations.length, 100);
  assert.ok(first.next);
  const second = (await f.req(base + '&before=' + first.next, undefined, f.owner.token)).body;
  assert.equal(second.conversations.length, 1);
  assert.equal(second.next, null);
  assert.equal(
    new Set([...first.conversations, ...second.conversations].map((c) => c.id)).size,
    101,
  );
  assert.equal((await f.req(base + '&before=' + first.next, undefined, f.other.token)).status, 404);
  const selected = second.conversations[0];
  const replay = f.submit(selected.id, 'old history may not execute');
  assert.equal((await f.req('/relay/submissions', replay, f.owner.token)).status, 410);
  assert.equal((await f.req('/relay/conversations/' + selected.id, undefined, f.owner.token)).body.conversation.version, selected.version);
  const p = f.submit(undefined, 'version check', { deliveryPreference: 'queue' });
  await f.admitDelegation(p);
  await f.poll();
  const before = (await f.req('/relay/conversations/' + p.conversationId, undefined, f.owner.token))
    .body.conversation.version;
  await f.req(`/relay/device/workspace/jobs/${p.id}/progress`, f.state, f.device.token);
  const after = (await f.req('/relay/conversations/' + p.conversationId, undefined, f.owner.token))
    .body.conversation.version;
  assert.notEqual(before, after);
  const latest = (await f.req(base, undefined, f.owner.token)).body.conversations.find(
    (c) => c.id === p.conversationId,
  );
  assert.equal(latest.version, after);
  assert.equal(latest.active, 1);
});

test('computer conversation menus preserve bindings, guard active deletion and tombstone old submissions and uploads', async (t) => {
  const f = await fixture(t),
    p = f.submit(undefined, 'menu history', { deliveryPreference: 'queue' });
  await f.admitDelegation(p);
  const path = '/relay/conversations/' + p.conversationId;
  for (const method of ['GET', 'PATCH', 'DELETE'])
    assert.equal(
      (
        await f.req(
          path,
          method === 'PATCH' ? { title: 'foreign' } : undefined,
          f.other.token,
          method,
        )
      ).status,
      404,
    );
  assert.equal(
    (await f.req(path, { title: '人工标题', pinned: true, archived: true }, f.owner.token, 'PATCH'))
      .status,
    200,
  );
  const normal = await f.req(
    `/relay/conversations?deviceId=${p.deviceId}&projectId=${p.projectId}`,
    undefined,
    f.owner.token,
  );
  assert.equal(normal.body.conversations.length, 0);
  const archived = await f.req(
    `/relay/conversations?deviceId=${p.deviceId}&projectId=${p.projectId}&archived=include`,
    undefined,
    f.owner.token,
  );
  assert.equal(archived.body.conversations[0].title, '人工标题');
  assert.ok(archived.body.conversations[0].pinnedAt);
  assert.ok(archived.body.conversations[0].archivedAt);
  assert.equal((await f.req(path, undefined, f.owner.token, 'DELETE')).status, 409);
  await f.poll();
  await f.req(
    '/relay/device/workspace/jobs/' + p.id + '/result',
    { ...f.state, status: 'done' },
    f.device.token,
  );
  const uploadUrl = f.base + `/pi/conversations/${p.conversationId}/files?name=notes.txt`;
  const upload = await fetch(uploadUrl, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + f.owner.token,
      'Content-Type': 'application/octet-stream',
    },
    body: 'synthetic menu attachment',
  });
  assert.equal(upload.status, 201);
  assert.equal((await f.req(path, undefined, f.owner.token, 'DELETE')).status, 200);
  assert.equal((await f.req(path, undefined, f.owner.token)).status, 404);
  assert.equal((await f.req('/relay/submissions', p, f.owner.token)).status, 410);
  assert.equal(
    (await f.req('/relay/submissions', { ...p, id: randomUUID() }, f.owner.token)).status,
    410,
  );
  assert.equal(
    (
      await fetch(uploadUrl, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + f.owner.token,
          'Content-Type': 'application/octet-stream',
        },
        body: 'late upload',
      })
    ).status,
    410,
  );
  assert.equal(
    f.db.prepare('SELECT count(*) n FROM pi_files WHERE conversation_id=?').get(p.conversationId).n,
    0,
  );
  assert.equal(
    f.db
      .prepare('SELECT count(*) n FROM relay_closed_conversations WHERE id=?')
      .get(p.conversationId).n,
    1,
  );
});

test('legacy computer input bytes stay readable to the owner and leased dedicated tasks, while ordinary Pi attachment submission stays retired', async (t) => {
  const f = await fixture(t),
    p = f.submit(undefined, 'read attachment', { thinkingLevel: 'high', deliveryPreference: 'queue' });
  assert.equal((await f.req('/relay/submissions', p, f.owner.token)).status, 410);
  await f.req('/relay/device/workspace/announce', {
    version: 2, projects: f.projects, capabilities: ['chat_inputs', 'thinking_levels'],
  }, f.device.token);
  const filePath = `/pi/conversations/${p.conversationId}/files`;
  const upload = await fetch(f.base + filePath + '?name=input.txt', {
    method: 'POST', headers: {
      Authorization: 'Bearer ' + f.owner.token, 'Content-Type': 'application/octet-stream',
    }, body: 'computer input sentinel',
  });
  assert.equal(upload.status, 201);
  const { file } = await upload.json();
  p.attachments = [file.id];
  assert.equal((await f.req('/relay/submissions', p, f.other.token)).status, 404);
  assert.equal((await f.req('/relay/submissions', { ...p, attachments: [randomUUID()] }, f.owner.token)).status, 404);
  assert.equal((await f.req('/relay/submissions', p, f.owner.token)).status, 410);
  f.saveLegacyJob(p, 'queued');
  const inputs = '/relay/device/workspace/jobs/' + p.id + '/inputs';
  assert.equal((await f.req(inputs, undefined, f.device.token)).status, 410);
  seedRelayDelegation(f.db, f.owner.user.id, p);
  assert.equal((await f.req(inputs, undefined, f.device.token)).status, 403);
  const job = (await f.poll()).body.job;
  assert.equal(job.thinkingLevel, 'high');
  assert.equal(job.attachments[0].id, file.id);
  assert.equal((await f.req(inputs, undefined, f.owner.token)).status, 401);
  assert.equal((await f.req(inputs, undefined, f.device.token)).body.files[0].id, file.id);
  const bytes = await fetch(f.base + inputs + '/' + file.id, {
    headers: { Authorization: 'Bearer ' + f.device.token },
  });
  assert.equal(bytes.status, 200);
  assert.equal(await bytes.text(), 'computer input sentinel');
  const foreign = await fetch(f.base + filePath + '/' + file.id, {
    headers: { Authorization: 'Bearer ' + f.other.token },
  });
  assert.equal(foreign.status, 404);
  assert.equal((await f.req(filePath + '/' + file.id, undefined, f.owner.token, 'DELETE')).status, 410);
  await f.req('/relay/jobs/' + p.id + '/cancel', {}, f.owner.token);
  assert.equal((await f.req(inputs, undefined, f.device.token)).status, 403);
  const old = f.submit(undefined, 'legacy receipt', { deliveryPreference: 'queue' });
  f.saveLegacyJob(old, 'done');
  const receipt = await f.req('/relay/submissions', { ...old, thinkingLevel: 'high' }, f.owner.token);
  assert.equal(receipt.status, 200);
  assert.equal(receipt.body.job.thinkingLevel, 'off');
  assert.equal(f.db.prepare('SELECT count(*) n FROM relay_jobs WHERE id=?').get(old.id).n, 1);
});

test('computer app functions reuse scoped menus, freeze delete previews and execute confirmed deletion once', async (t) => {
  const dph = workDph();
  const f = await fixture(t, { dshRemote: dph.config });
  const history = f.submit(undefined, 'Dedicated saved history', { deliveryPreference: 'queue' });
  await f.admitDelegation(history);
  await f.poll();
  await f.req('/relay/device/workspace/jobs/' + history.id + '/result', { ...f.state, status: 'done' }, f.device.token);
  const ordinary = f.submit(undefined, 'Read-only ordinary history');
  f.saveLegacyJob(ordinary, 'done');
  const reusedHistory = await f.req('/superagent/computer/tasks', {
    id: ordinary.conversationId, deviceId: ordinary.deviceId, projectId: ordinary.projectId,
    title: 'Attempted conversion of ordinary history', input: 'Synthetic read', access: 'read',
  }, f.owner.token);
  assert.equal(reusedHistory.status, 409, JSON.stringify(reusedHistory));
  const staleBinding = f.submit(ordinary.conversationId, 'An old prepared grant', { deliveryPreference: 'queue' });
  seedRelayDelegation(f.db, f.owner.user.id, staleBinding);
  assert.equal((await f.req('/relay/submissions', staleBinding, f.owner.token)).status, 409);
  assert.equal(f.db.prepare('SELECT count(*) n FROM relay_jobs WHERE conversation_id=?')
    .get(ordinary.conversationId).n, 1);
  const current = await dph.open(f.req, f.owner.token);
  const requestId = randomUUID();
  await dph.begin(f.req, f.owner.token, current, requestId, 'manage saved histories');
  let n = 0;
  const invoke = async (name, input = {}) => (await dph.call(f.req, requestId, {
    action: 'invoke', name, input, callId: 'menu-' + ++n,
  })).body;
  const blocked = await dph.call(f.req, requestId, {
    action: 'invoke', name: 'computer.conversation_delete',
    input: { conversationId: ordinary.conversationId }, callId: 'read-only-delete',
  });
  assert.equal(blocked.status, 410, JSON.stringify(blocked));
  assert.match(blocked.body.error, /DPH/);
  assert.equal(blocked.body.preview, undefined);
  assert.equal((await f.req('/relay/conversations/' + ordinary.conversationId, undefined, f.owner.token)).status, 200);
  assert.equal((await f.req('/relay/conversations/' + ordinary.conversationId, undefined, f.owner.token, 'DELETE')).status, blocked.status);
  assert.equal(f.db.prepare("SELECT count(*) n FROM app_function_calls WHERE owner=? AND name=? AND state='prepared'")
    .get(f.owner.user.id, 'computer.conversation_delete').n, 0);
  const active = f.submit(undefined, 'Still busy', { deliveryPreference: 'queue' });
  await f.admitDelegation(active);
  const busy = await dph.call(f.req, requestId, {
    action: 'invoke', name: 'computer.conversation_delete',
    input: { conversationId: active.conversationId }, callId: 'busy-delete',
  });
  assert.equal(busy.status, 409);
  assert.match(busy.body.error, /排队/);
  assert.equal(busy.body.preview, undefined);
  assert.equal((await f.req('/relay/conversations/' + active.conversationId, undefined, f.owner.token, 'DELETE')).status, busy.status);
  const devices = await invoke('computer.devices');
  assert.equal(devices.result.devices[0].id, f.device.deviceId);
  const update = await invoke('computer.conversation_update', {
    conversationId: history.conversationId,
    title: '工具改名',
    pinned: true,
  });
  assert.equal(update.state, 'done');
  const list = await invoke('computer.conversations', {
    deviceId: history.deviceId,
    projectId: history.projectId,
  });
  assert.ok(list.result.conversations.some((c) => c.title === '工具改名'));
  const first = await invoke('computer.conversation_delete', {
    conversationId: history.conversationId,
  });
  assert.equal(first.state, 'prepared');
  assert.match(first.preview.text, /Test computer.*one.*工具改名/);
  await invoke('computer.conversation_update', {
    conversationId: history.conversationId,
    title: '再次改名',
  });
  const stale = await f.req('/app-functions/requests/' + first.id + '/confirm', {}, f.owner.token);
  assert.equal(stale.status, 409);
  assert.match(stale.body.error, /已变化/);
  const second = await invoke('computer.conversation_delete', {
    conversationId: history.conversationId,
  });
  assert.equal(
    (await f.req('/app-functions/requests/' + second.id + '/confirm', {}, f.other.token)).status,
    404,
  );
  assert.equal(
    (await f.req('/app-functions/requests/' + second.id + '/confirm', {}, f.owner.token)).body
      .state,
    'done',
  );
  assert.equal(
    (await f.req('/app-functions/requests/' + second.id + '/confirm', {}, f.owner.token)).body
      .state,
    'done',
  );
  assert.equal(
    f.db
      .prepare('SELECT count(*) n FROM relay_closed_conversations WHERE id=?')
      .get(history.conversationId).n,
    1,
  );
  const usage = await invoke('usage.summary');
  assert.equal(usage.result.mode, 'estimate');
  assert.equal(usage.result.total.requests, 0);
});

test('computer questions persist and bind replies to one owner/job, reject stale choices, and preserve acknowledgement across progress', async (t) => {
  const f = await fixture(t),
    p = f.submit(undefined, 'ASK_USER', { deliveryPreference: 'queue' });
  await f.admitDelegation(p);
  await f.poll();
  const ui = {
    id: randomUUID(),
    method: 'select',
    title: '选哪一项？',
    options: ['甲', '乙'],
    status: 'pending',
    createdAt: new Date().toISOString(),
  };
  const progress = '/relay/device/workspace/jobs/' + p.id + '/progress';
  const reply = '/relay/jobs/' + p.id + '/ui';
  const snapshot = () =>
    f.req('/relay/conversations/' + p.conversationId, undefined, f.owner.token);
  await f.req(progress, { ...f.state, uiRequests: [ui] }, f.device.token);
  const version = (await snapshot()).body.conversation.version;
  assert.equal((await f.req(reply, { id: ui.id, value: '甲' }, f.other.token)).status, 404);
  assert.equal((await f.req(reply, { id: ui.id, value: '丙' }, f.owner.token)).status, 400);
  assert.equal((await f.req(reply, { id: ui.id, value: '乙' }, f.owner.token)).status, 200);
  assert.notEqual((await snapshot()).body.conversation.version, version);
  assert.equal((await f.req(reply, { id: ui.id, value: '甲' }, f.owner.token)).status, 409);
  // Device progress sent before it received the answer must not reopen a question.
  await f.req(progress, { ...f.state, revision: 2, uiRequests: [ui] }, f.device.token);
  assert.equal((await snapshot()).body.jobs[0].uiRequests[0].status, 'responding');
  const beat = () => f.req('/relay/device/heartbeat', { jobId: p.id }, f.device.token);
  for (let i = 0; i < 2; i++)
    assert.deepEqual((await beat()).body.controls, [
      { type: 'extension_ui_response', id: ui.id, value: '乙' },
    ]);
  await f.req(
    progress,
    { ...f.state, revision: 3, uiRequests: [{ ...ui, status: 'resolved' }] },
    f.device.token,
  );
  assert.deepEqual((await beat()).body.controls, []);
  assert.equal((await snapshot()).body.jobs[0].uiRequests[0].status, 'resolved');
  // A late packet must not return a resolved question to pending.
  await f.req(progress, { ...f.state, revision: 4, uiRequests: [ui] }, f.device.token);
  assert.equal((await snapshot()).body.jobs[0].uiRequests[0].status, 'resolved');
  const forged = { ...ui, id: 'access:fake' };
  assert.equal(
    (await f.req(progress, { ...f.state, revision: 5, uiRequests: [forged] }, f.device.token))
      .status,
    400,
  );
  await f.req('/relay/jobs/' + p.id + '/cancel', {}, f.owner.token);
  assert.equal((await f.req(reply, { id: ui.id, value: '甲' }, f.owner.token)).status, 409);
});

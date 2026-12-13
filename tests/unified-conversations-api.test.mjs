import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/index.mjs';
import { createRemoteIdentity, remoteFingerprint } from '../server/dsh-remote-client.mjs';

// These tests exercise actual HTTP/auth/native admission routes. The Pi bridge
// and Remote host are deterministic protocol fixtures, not real model runs.
async function fixture(
  t,
  {
    location = 'computer',
    piProjects = [{ id: 'workspace', name: 'Pi project', readOnly: true }],
  } = {},
) {
  const dir = await mkdtemp(join(tmpdir(), 'astral-unified-api-'));
  const admin = 'synthetic-unified-admin-token-1234567890';
  const peer = createRemoteIdentity();
  const piCalls = [],
    piRuns = [],
    prompts = [],
    creates = [],
    sessions = new Map(),
    watchers = new Map();
  let piHold,
    unknown = false,
    directoryHold;
  const directoryReads = [];
  const record = (seq, type, data) => ({
    type: 'event',
    event: { seq, type, time: 1000 + seq, data, surfaceOp: 'append' },
  });
  const emit = (sid, type, data) => {
    const events = sessions.get(sid) || [];
    const frame = record(events.length, type, data);
    events.push(frame);
    sessions.set(sid, events);
    watchers.get(sid)?.(frame);
  };
  const chat = {
    async create(workspace, sid) {
      creates.push({ workspace, sid });
      sessions.set(sid, []);
      return { sessionId: sid };
    },
    async watch(sid, listener) {
      watchers.set(sid, listener);
      const records = sessions.get(sid) || [];
      listener({
        type: 'snapshot',
        header: { id: sid, version: 3 },
        cursor: records.at(-1)?.event.seq ?? -1,
        records,
        hasMore: false,
        projections: { asOfSeq: records.at(-1)?.event.seq ?? 0, values: {} },
      });
    },
    async prompt(sid, id, text, mode) {
      prompts.push({ sid, id, text, mode });
      if (unknown) throw Error('Synthetic lost prompt receipt');
      emit(sid, 'turn/start', { turn: 1 });
      emit(sid, 'user/message', {
        turn: 1,
        content: [{ type: 'text', text }],
        source: { kind: 'user', rpcId: id },
      });
      emit(sid, 'assistant/message', {
        turn: 1,
        step: 1,
        message: { content: [{ type: 'text', text: 'DSH-ANSWER about the shared project' }] },
      });
      emit(sid, 'turn/end', { turn: 1, reason: { kind: 'completed' } });
      return { accepted: true };
    },
    async cancel() {
      return { accepted: true };
    },
    async respond() {
      return { accepted: true };
    },
  };
  const app = await createApp({
    token: admin,
    dataDir: dir,
    piConfig: {
      url: 'http://synthetic-pi',
      token: 'synthetic-bridge-token',
      fetch: async (url, options) => {
        piCalls.push(new URL(url).pathname);
        if (url.endsWith('/health')) return Response.json({ ready: true, nativeSessions: false });
        if (url.endsWith('/projects')) return Response.json({ projects: piProjects });
        if (url.endsWith('/schedules/pending')) return Response.json({ runs: [] });
        if (url.endsWith('/run/stream')) {
          piRuns.push(JSON.parse(options.body));
          await piHold;
          return new Response(
            JSON.stringify({
              type: 'done',
              output: 'PI-ANSWER about the original project',
              tools: [],
            }) + '\n',
            { headers: { 'Content-Type': 'application/x-ndjson' } },
          );
        }
        return Response.json({});
      },
    },
    dshRemote: {
      enabled: true,
      chatEnabled: true,
      allowedOrigins: ['https://synthetic-remote.test'],
      fetch: async (url) => {
        if (url.endsWith('/auth/login'))
          return Response.json({
            token: 'synthetic-web-token-123456',
            account: 'synthetic@example.test',
          });
        if (url.endsWith('/devices/register'))
          return Response.json({
            accessToken: 'synthetic-access-token-123456',
            refreshToken: 'synthetic-refresh-token-123456',
            accessTokenExpiresAt: Date.now() + 600000,
            refreshTokenExpiresAt: Date.now() + 1200000,
          });
        if (url.endsWith('/devices/' + peer.deviceId))
          return Response.json({
            deviceId: peer.deviceId,
            name: 'Synthetic DSH computer',
            platform: 'linux',
            membershipId: 'synthetic-membership',
            role: 'host',
            identityKey: peer.publicKey,
          });
        throw Error('Unexpected synthetic Remote request: ' + url);
      },
      connect: async () => ({
        async workspaces() {
          directoryReads.push('workspaces');
          await directoryHold;
          return {
            async *[Symbol.asyncIterator]() {
              yield {
                type: 'baseline',
                value: {
                  items: [
                    {
                      workspaceId: 'work',
                      title: 'DSH project',
                      path: '/private/hidden',
                      sessionIds: [...sessions.keys()],
                    },
                  ],
                },
              };
            },
            async close() {},
          };
        },
        async sessions() {
          return {
            items: [...sessions.keys()].map((sessionId) => ({
              sessionId,
              updatedAt: 1,
              running: false,
              blank: false,
            })),
          };
        },
        chat: () => chat,
        async close() {},
      }),
    },
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    app.server.closeAllConnections();
    await new Promise((resolve) => app.server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });
  const req = async (path, data, token, method) => {
    const response = await fetch('http://127.0.0.1:' + app.server.address().port + '/api' + path, {
      method: method || (data ? 'POST' : 'GET'),
      headers: {
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(data ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(data ? { body: JSON.stringify(data) } : {}),
    });
    return { status: response.status, body: await response.json() };
  };
  const owner = (
    await req('/auth/bootstrap', {
      username: 'unifiedowner',
      displayName: 'Synthetic owner',
      password: 'Synthetic-unified-password',
      adminToken: admin,
    })
  ).body;
  assert.ok(owner.token);
  const invitation = (await req('/auth/invitations', {}, owner.token)).body;
  const other = (
    await req('/auth/register', {
      username: 'unifiedother',
      displayName: 'Other',
      password: 'Synthetic-unified-password',
      invite: invitation.code,
    })
  ).body;
  const connectionId = randomUUID();
  assert.equal(
    (
      await req(
        '/agent/remote/connections',
        {
          id: connectionId,
          name: 'Synthetic DSH',
          origin: 'https://synthetic-remote.test',
          account: 'synthetic@example.test',
          password: 'synthetic-not-real',
        },
        owner.token,
      )
    ).status,
    201,
  );
  assert.equal(
    (
      await req(
        '/agent/remote/connections/' + connectionId + '/trust',
        {
          deviceId: peer.deviceId,
          fingerprint: remoteFingerprint(peer.publicKey),
          location,
        },
        owner.token,
      )
    ).status,
    200,
  );
  const own = (path, data, method) => req(path, data, owner.token, method);
  return {
    app,
    req,
    own,
    owner,
    other,
    piCalls,
    piRuns,
    prompts,
    creates,
    connectionId,
    remoteDeviceId: peer.deviceId,
    piTarget: { origin: 'server', projectId: 'workspace' },
    dshTarget: { origin: 'remote', projectId: 'work', connectionId },
    holdPi() {
      let release;
      piHold = new Promise((resolve) => {
        release = resolve;
      });
      return () => {
        piHold = undefined;
        release();
      };
    },
    loseReceipt() {
      unknown = true;
    },
    directoryReads,
    holdDirectory() {
      let release;
      directoryHold = new Promise((resolve) => {
        release = resolve;
      });
      const clear = () => {
        directoryHold = undefined;
        release();
      };
      t.after(clear);
      return clear;
    },
  };
}
async function waitTask(f, id) {
  for (let n = 0; n < 120; n++) {
    const result = await f.own('/pi/tasks');
    const task = result.body.tasks.find((task) => task.id === id);
    if (['done', 'error'].includes(task?.status)) return task;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw Error('Synthetic Pi task did not settle');
}
async function legacy(f, { account = f.owner, projectId = 'workspace', status } = {}) {
  const nativeId = randomUUID(), receipt = randomUUID(), now = new Date().toISOString();
  f.app.store.db.prepare(
    'INSERT INTO pi_turns(id,owner,conversation_id,input,output,created_at,project_id,access) VALUES(?,?,?,?,?,?,?,?)',
  ).run(receipt, account.user.id, nativeId, 'PI-ORIGINAL question about the project',
    'PI-ANSWER about the original project', now, projectId, 'read');
  if (status) {
    const id = randomUUID();
    const payload = {
      id, conversationId: nativeId, projectId, input: 'Synthetic saved task',
      access: 'read', mode: 'queue', parentId: null, attachments: [], thinkingLevel: 'off',
    };
    f.app.store.db.prepare('INSERT INTO pi_tasks(owner,id,conversation_id,payload,state) VALUES(?,?,?,?,?)')
      .run(account.user.id, id, nativeId, JSON.stringify(payload), JSON.stringify({ status }));
  }
  const result = await f.req('/assistant/conversations?targets=deferred', undefined, account.token);
  assert.equal(result.status, 200, JSON.stringify(result.body));
  return { ...result.body.conversations.find((c) => c.active.nativeId === nativeId), receipt };
}

function pair(f, name = 'Existing paired computer', owner = f.owner.user.id) {
  const deviceId = randomUUID(), projectId = randomUUID();
  const now = Date.now();
  f.app.store.db.prepare(
    'INSERT INTO relay_devices(id,owner,name,platform,root_label,allow_write,token_hash,expires,last_seen,created_at,capabilities) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
  ).run(deviceId, owner, name, 'linux', '/private/relay-root', 1, randomUUID(),
    now + 600000, now, new Date(now).toISOString(), '["conversation_handoff_v1"]');
  f.app.store.db.prepare(
    'INSERT INTO relay_projects(device_id,id,name,allow_write,allow_execute,revoked) VALUES(?,?,?,?,?,0)',
  ).run(deviceId, projectId, 'Existing project', 1, 1);
  return { origin: 'computer', deviceId, projectId };
}

test('deferred history and rejection of old Pi targets do not start or wait for Remote discovery', async (t) => {
  const f = await fixture(t);
  const previous = await legacy(f);
  const computer = pair(f);
  f.holdDirectory();
  const fast = async (promise) => {
    let deadline;
    try {
      return await Promise.race([
        promise,
        new Promise((_, reject) => {
          deadline = setTimeout(() => reject(Error('history waited for a DPH host')), 1000);
        }),
      ]);
    } finally {
      clearTimeout(deadline);
    }
  };
  const history = await fast(f.own('/assistant/conversations?targets=deferred'));
  assert.deepEqual(history.body.targets, []);
  assert.equal(history.body.conversations[0].active.nativeId, previous.active.nativeId);
  assert.deepEqual((await fast(f.own('/assistant/targets?backend=pi'))).body.targets, []);
  for (const target of [computer, f.piTarget])
    assert.equal((await fast(f.own('/assistant/conversations', { id: randomUUID(), target }))).status, 410);
  assert.deepEqual(f.directoryReads, []);
  assert.deepEqual(f.piCalls, []);
  assert.deepEqual(f.creates, []);
});

test('independent target endpoint is authenticated, owner scoped and validates the selected DSH workspace', async (t) => {
  const f = await fixture(t);
  assert.equal((await f.req('/assistant/targets')).status, 401);
  const targets = await f.own('/assistant/targets');
  assert.equal(targets.status, 200, JSON.stringify(targets.body));
  assert.ok(
    targets.body.targets.some((v) => v.origin === 'remote' && v.connectionId === f.connectionId),
  );
  assert.ok(f.directoryReads.length > 0);
  const piOnly = await f.own('/assistant/targets?backend=pi');
  assert.equal(piOnly.status, 200);
  assert.ok(piOnly.body.targets.every((v) => v.origin !== 'remote'));
  const cached = await f.own('/assistant/targets');
  assert.ok(
    cached.body.targets.some((v) => v.origin === 'remote' && v.connectionId === f.connectionId),
    'Pi-only reads must not replace the full cached directory',
  );
  const reads = f.directoryReads.length;
  const rejected = await f.own('/assistant/conversations', {
    id: randomUUID(),
    target: { ...f.dshTarget, projectId: 'missing' },
  });
  assert.equal(rejected.status, 409);
  assert.ok(
    f.directoryReads.length > reads,
    'selected DSH target is checked freshly despite a warm UI directory',
  );
  assert.equal(f.creates.length, 0);
  const other = await f.req('/assistant/targets', undefined, f.other.token);
  assert.equal(other.status, 200);
  assert.ok(!other.body.targets.some((v) => v.origin === 'remote'));
});

test('legacy directory and default project calls remain local and cannot activate Pi', async (t) => {
  const f = await fixture(t, { piProjects: [
    { id: 'source', name: 'Synthetic private source' },
    { id: 'child', name: 'Synthetic private child', sourceId: 'source' },
  ] });
  assert.deepEqual((await f.own('/assistant/targets?backend=pi')).body.targets, []);
  assert.equal((await f.own('/pi/status')).body.available, false);
  assert.equal((await f.own('/pi/preferences')).status, 200);
  assert.equal((await f.own('/pi/preferences', { defaultProjectId: 'source' }, 'PATCH')).status, 410);
  assert.deepEqual(f.piCalls, []);
});

for (const location of ['server', 'computer'])
  test(`unified target directory preserves ${location} DSH location and distinct same-name computer identities without private metadata`, async (t) => {
    const f = await fixture(t, { location });
    pair(f, 'Same computer name');
    pair(f, 'Same computer name');
    pair(f, 'Same computer name', f.other.user.id);
    const result = await f.own('/assistant/conversations');
    assert.equal(result.status, 200);
    const targets = result.body.targets;
    assert.ok(targets.every((target) => target.origin === 'remote'));
    assert.deepEqual(
      targets.filter((target) => target.origin === 'remote'),
      [
        {
          origin: 'remote',
          connectionId: f.connectionId,
          location,
          hostId: f.remoteDeviceId,
          projectId: 'work',
          locationName: 'Synthetic DSH computer',
          projectName: 'DSH project',
        },
      ],
    );
    assert.doesNotMatch(
      JSON.stringify(targets),
      /private|synthetic-access|synthetic-web|token_hash/,
    );
    assert.deepEqual(f.piCalls, []);
    assert.deepEqual(f.piRuns, []);
    assert.deepEqual(f.prompts, []);
    assert.deepEqual(f.creates, []);
  });

test('unified HTTP directory preserves ownership, defaults, immutable Pi history and one-way DPH handoff without replay', async (t) => {
  const f = await fixture(t);
  assert.equal((await f.req('/assistant/conversations')).status, 401);
  let conversation = await legacy(f);
  const stableId = conversation.id, originalPi = conversation.active.nativeId;
  f.app.store.db.prepare('INSERT INTO assistant_preferences VALUES(?,?)').run(f.owner.user.id, 'pi');
  assert.equal((await f.own('/assistant/conversations')).body.preferences.defaultBackend, 'dsh');
  assert.equal((await f.own('/assistant/preferences', { defaultBackend: 'pi' }, 'PATCH')).status, 410);
  const history = await f.own('/pi/conversations/' + originalPi);
  assert.equal(history.body.turns[0].id, conversation.receipt);
  assert.equal((await f.req('/pi/conversations/' + originalPi, undefined, f.other.token)).body.turns.length, 0);
  assert.equal(
    (await f.own('/assistant/preferences', { defaultBackend: 'dsh' }, 'PATCH')).status,
    200,
  );
  assert.equal(
    (await f.own('/assistant/conversations')).body.conversations[0].active.runtime.backend,
    'pi',
  );
  assert.equal(
    (await f.req('/assistant/conversations', undefined, f.other.token)).body.preferences
      .defaultBackend,
    'dsh',
  );
  assert.equal(
    (
      await f.req(
        '/assistant/conversations/' + stableId,
        { title: 'Stolen' },
        f.other.token,
        'PATCH',
      )
    ).status,
    404,
  );
  await f.own(
    '/assistant/conversations/' + stableId,
    { title: 'Unified shared title', pinned: true },
    'PATCH',
  );
  const switchId = randomUUID(),
    switchPayload = { id: switchId, target: f.dshTarget };
  const switched = await f.own('/assistant/conversations/' + stableId + '/switch', switchPayload);
  assert.equal(switched.status, 200, JSON.stringify(switched.body));
  conversation = switched.body.conversation;
  assert.equal(conversation.id, stableId);
  assert.equal(conversation.title, 'Unified shared title');
  assert.ok(conversation.pinnedAt);
  assert.equal(conversation.active.runtime.backend, 'dsh');
  assert.equal(conversation.segments[0].nativeId, originalPi);
  assert.equal(
    (await f.own('/assistant/conversations/' + stableId + '/switch', switchPayload)).status,
    200,
  );
  assert.equal(
    f.creates.length,
    1,
    'an idempotent engine switch cannot create a second native session',
  );
  const stale = await f.own('/pi/tasks', {
    id: randomUUID(),
    conversationId: originalPi,
    projectId: 'workspace',
    input: 'Do not run the old segment',
  });
  assert.equal(stale.status, 410, JSON.stringify(stale.body));
  const dshId = conversation.active.nativeId,
    promptId = randomUUID();
  const sent = await f.own('/agent/remote/conversations/' + dshId + '/prompt', {
    id: promptId,
    text: 'DSH-FOLLOWUP user message',
  });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  assert.equal(f.prompts.length, 1);
  assert.match(f.prompts[0].text, /PI-ORIGINAL/);
  assert.match(f.prompts[0].text, /PI-ANSWER/);
  const nativeView = (await f.own('/agent/remote/conversations/' + dshId)).body.conversation;
  assert.equal(
    nativeView.messages.find((m) => m.role === 'user').text,
    'DSH-FOLLOWUP user message',
    'internal handoff and presentation rules stay out of visible human input',
  );
  const back = await f.own('/assistant/conversations/' + stableId + '/switch', {
    id: randomUUID(),
    target: f.piTarget,
  });
  assert.equal(back.status, 410, JSON.stringify(back.body));
  assert.equal(f.creates.length, 1);
  assert.equal(f.prompts.length, 1);
  assert.equal((await f.own('/assistant/conversations/' + stableId, undefined, 'DELETE')).status, 409);
  assert.deepEqual(f.piCalls, []);
  const directory = await f.own('/assistant/conversations');
  assert.equal(
    directory.body.conversations.length,
    1,
    'all native segments belong to one visible chat',
  );
  assert.equal(directory.body.conversations[0].active.nativeId, conversation.active.nativeId);
  assert.deepEqual(
    (await f.req('/assistant/conversations', undefined, f.other.token)).body.conversations,
    [],
  );
});

test('unified switch refuses active Pi work and unknown DSH acceptance without invoking another model or replaying an operation', async (t) => {
  const f = await fixture(t);
  let conversation = await legacy(f, { status: 'interrupted' });
  const busy = await f.own('/assistant/conversations/' + conversation.id + '/switch', {
    id: randomUUID(), target: f.dshTarget,
  });
  assert.equal(busy.status, 409, JSON.stringify(busy.body));
  assert.equal(f.creates.length, 0);
  conversation = await legacy(f);
  const switched = await f.own('/assistant/conversations/' + conversation.id + '/switch', {
    id: randomUUID(),
    target: f.dshTarget,
  });
  assert.equal(switched.status, 200, JSON.stringify(switched.body));
  conversation = switched.body.conversation;
  f.loseReceipt();
  const prompt = { id: randomUUID(), text: 'UNKNOWN-ACCEPTANCE must never replay' };
  const path = '/agent/remote/conversations/' + conversation.active.nativeId + '/prompt';
  assert.equal((await f.own(path, prompt)).status, 500);
  const retry = await f.own(path, prompt);
  assert.equal(retry.status, 200);
  assert.equal(retry.body.operation.state, 'unknown');
  assert.equal(f.prompts.length, 1);
  const denied = await f.own('/assistant/conversations/' + conversation.id + '/switch', {
    id: randomUUID(),
    target: f.piTarget,
  });
  assert.equal(denied.status, 410, JSON.stringify(denied.body));
  assert.equal(
    (await f.own('/assistant/conversations')).body.conversations[0].active.runtime.backend,
    'dsh',
  );
  assert.deepEqual(f.piCalls, []);
});

test('DPH creation and prompts need the selected owned workspace without any Pi fallback', async (t) => {
  const f = await fixture(t);
  const payload = { id: randomUUID(), target: f.dshTarget };
  assert.equal((await f.req('/assistant/conversations', payload, f.other.token)).status, 409);
  const made = await f.own('/assistant/conversations', payload);
  assert.equal(made.status, 201);
  const previous = made.body.conversation;
  assert.equal(previous.active.runtime.backend, 'dsh');
  assert.equal(previous.active.runtime.connectionId, f.connectionId);
  const repeated = await f.own('/assistant/conversations', payload);
  assert.equal(repeated.body.conversation.active.nativeId, previous.active.nativeId);
  assert.equal(f.creates.length, 1);
  const path = '/agent/remote/conversations/' + previous.active.nativeId + '/prompt';
  const request = { id: randomUUID(), text: 'First ordinary DPH prompt' };
  assert.equal((await f.req(path, request, f.other.token)).status, 404);
  assert.equal((await f.own(path, request)).status, 200);
  assert.equal((await f.own(path, request)).status, 200);
  assert.equal(f.prompts.length, 1);
  assert.doesNotMatch(f.prompts[0].text, /引擎切换交接/);
  assert.equal((await f.own('/agent/remote/connections/' + f.connectionId, undefined, 'DELETE')).status, 200);
  const unavailable = await f.own('/assistant/conversations', { ...payload, id: randomUUID() });
  assert.equal(unavailable.status, 409);
  assert.match(unavailable.body.error, /DPH|授权/);
  assert.equal(f.creates.length, 1);
  assert.deepEqual(f.piCalls, []);
});

test('old direct submissions, controls and queued Pi work cannot invoke the bridge; exact history receipts survive', async (t) => {
  const f = await fixture(t);
  const prior = await legacy(f, { projectId: null, status: 'queued' });
  const conversationId = prior.active.nativeId;
  const task = { id: randomUUID(), conversationId, projectId: null, input: 'Synthetic stale message' };
  for (const path of ['/pi/tasks', '/pi/submissions', '/pi/message'])
    assert.equal((await f.own(path, task)).status, 410, path);
  for (const action of ['inspect', 'compact', 'cancel', 'context'])
    assert.equal((await f.own('/pi/conversations/' + conversationId + '/' + action, {})).status, 410, action);
  assert.equal((await f.own('/pi/conversations', { id: randomUUID(), projectId: null })).status, 410);
  assert.equal((await f.own('/pi/conversations', { id: conversationId, projectId: null })).status, 200);
  assert.equal((await f.own('/pi/message', {
    ...task, id: prior.receipt, input: 'PI-ORIGINAL question about the project',
  })).status, 200);
  const queued = (await f.own('/pi/tasks')).body.tasks.find((task) => task.conversationId === conversationId);
  assert.equal((await waitTask(f, queued.id)).status, 'error');
  const retry = await f.own('/pi/tasks', { ...task, id: queued.id, input: 'Synthetic saved task' });
  assert.equal(retry.status, 200);
  assert.equal(retry.body.task.status, 'error');
  assert.deepEqual(f.piCalls, []);
});

test('paired-computer Pi direct submissions cannot bypass the ordinary Work policy', async (t) => {
  const f = await fixture(t);
  const { deviceId, projectId } = pair(f);
  const body = {
    id: randomUUID(), deviceId, projectId, conversationId: randomUUID(),
    input: 'Synthetic stale computer request', access: 'read', deliveryPreference: 'queue',
  };
  assert.equal((await f.own('/relay/submissions', body)).status, 410);
  assert.equal((await f.req('/relay/submissions', body, f.other.token)).status, 404);
  assert.equal(f.app.store.db.prepare('SELECT COUNT(*) AS total FROM relay_jobs').get().total, 0);
  assert.deepEqual(f.piCalls, []);
});

test('project-bound Pi migration revalidates authorization without querying the old host', async (t) => {
  const f = await fixture(t);
  const prior = await legacy(f);
  f.app.store.db.prepare(
    'INSERT INTO assistant_project_management(owner,target_key,target,name,original_name,removed_at,revision) VALUES(?,?,?,?,?,?,1)',
  ).run(f.owner.user.id, JSON.stringify(['server', 'workspace']),
    JSON.stringify(f.piTarget), 'Removed', 'Removed', new Date().toISOString());
  const switched = await f.own('/assistant/conversations/' + prior.id + '/switch', {
    id: randomUUID(), target: f.dshTarget,
  });
  assert.equal(switched.status, 409);
  assert.equal((await f.own('/pi/conversations/' + prior.active.nativeId)).body.turns.length, 1);
  assert.equal(f.creates.length, 0);
  assert.deepEqual(f.piCalls, []);
});

test('the explicit temporary consultation keeps its isolated bridge while ordinary DPH never chooses Pi', async (t) => {
  const f = await fixture(t);
  const source = await legacy(f, { projectId: null });
  const conversationId = randomUUID();
  const received = await f.own('/pi/assist', {
    id: randomUUID(), conversationId, input: 'Synthetic only for consultation',
    kind: 'selection', source: { origin: 'server', id: source.active.nativeId },
  });
  assert.equal(received.status, 202, JSON.stringify(received.body));
  const settled = await waitTask(f, received.body.task.id);
  assert.equal(settled.status, 'done');
  assert.equal(f.piRuns.length, 1);
  const dispatched = f.piRuns[0];
  assert.equal(dispatched.conversationId, conversationId);
  assert.match(dispatched.input, /Synthetic only for consultation/);
  assert.match(dispatched.input, /PI-ORIGINAL/);
  assert.doesNotMatch(JSON.stringify(dispatched.toolAllowlist), /project_write|bash/);
  const ordinary = await f.own('/pi/tasks', {
    id: randomUUID(), conversationId, input: 'Cannot reuse the consultation as ordinary Work',
  });
  assert.equal(ordinary.status, 410);
  assert.equal(f.piRuns.length, 1);
});

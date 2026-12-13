import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRemoteIdentity, remoteFingerprint } from '../../server/dsh-remote-client.mjs';

const origin = 'https://synthetic-work-dph.test';
const toolPath = '/agent/dsh/app-access';

export function workDph({
  workspaces = [{ id: 'workspace', name: 'Synthetic DPH work', path: '/synthetic-work' }],
} = {}) {
  const peer = createRemoteIdentity();
  const native = new Map();
  const targetBySession = new Map();
  const watchers = new Map();
  const grants = new Map();
  const paths = new Map();
  const ownerConnections = new Map();
  let toolRequest;
  function emit(session, type, data) {
    const events = native.get(session);
    assert.ok(events, 'unknown synthetic native session');
    const frame = {
      type: 'event',
      event: {
        seq: events.length,
        time: Date.now(),
        type,
        data,
        ...(/message|result/.test(type) ? { surfaceOp: 'append' } : {}),
      },
    };
    events.push(frame);
    watchers.get(session)?.(frame);
  }
  const chat = {
    async create(workspace, session) {
      assert.ok(workspaces.some((item) => item.id === workspace));
      targetBySession.set(session, workspace);
      native.set(session, []);
      return { sessionId: session };
    },
    async watch(session, listener) {
      watchers.set(session, listener);
      const records = native.get(session);
      assert.ok(records, 'the service must address one previously created session');
      const cursor = records.at(-1)?.event.seq ?? -1;
      listener({
        type: 'snapshot',
        header: { id: session, version: 3 },
        cursor,
        records,
        hasMore: false,
        projections: { asOfSeq: Math.max(0, cursor), values: {} },
      });
    },
    async bindAppTools(session, grant) {
      assert.equal(grant.endpoint, origin + '/api' + toolPath);
      grants.set(grant.taskId, { ...grant, session });
      const proof = await toolRequest(
        toolPath,
        {
          taskId: grant.taskId,
          requestId: grant.requestId,
          sessionId: session,
          command: { action: 'bind', nonce: grant.nonce },
        },
        grant.token,
      );
      assert.ok(
        (proof.status ?? 200) === 200,
        'synthetic host must obtain a real scoped tool grant',
      );
      return { ...(proof.body ?? proof), fileBridgeVersion: 1 };
    },
    async prompt(session, id, text) {
      const turn =
        native.get(session).filter((frame) => frame.event.type === 'turn/start').length + 1;
      emit(session, 'turn/start', { turn });
      emit(session, 'user/message', {
        turn,
        source: { kind: 'user', rpcId: id },
        content: [{ type: 'text', text }],
      });
      return { accepted: true };
    },
    async cancel() {
      return { accepted: true };
    },
  };
  const config = {
    enabled: true,
    chatEnabled: true,
    appToolsUrl: origin + '/api' + toolPath,
    allowedOrigins: [origin],
    fetch: async (value) => {
      const url = new URL(value);
      assert.equal(url.origin, origin);
      if (url.pathname.endsWith('/auth/login'))
        return Response.json({
          token: 'synthetic-remote-web-token',
          account: 'fixture@example.test',
        });
      if (url.pathname.endsWith('/devices/register'))
        return Response.json({
          accessToken: 'synthetic-remote-session-token',
          refreshToken: 'synthetic-remote-refresh-token',
          accessTokenExpiresAt: Date.now() + 600000,
          refreshTokenExpiresAt: Date.now() + 1200000,
        });
      assert.ok(url.pathname.endsWith('/devices/' + peer.deviceId));
      return Response.json({
        deviceId: peer.deviceId,
        name: 'Synthetic DPH Work',
        platform: 'linux',
        membershipId: 'synthetic-dph-work-membership',
        role: 'host',
        identityKey: peer.publicKey,
      });
    },
    connect: async () => ({
      async workspaces() {
        return {
          async *[Symbol.asyncIterator]() {
            yield {
              type: 'baseline',
              value: {
                items: workspaces.map((workspace) => ({
                  workspaceId: workspace.id,
                  title: workspace.name,
                  path: workspace.path,
                  sessionIds: [...targetBySession]
                    .filter(([, id]) => id === workspace.id)
                    .map(([session]) => session),
                })),
              },
            };
          },
          async close() {},
        };
      },
      async sessions() {
        return {
          items: [...native.keys()].map((sessionId) => ({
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
  };
  async function connect(req, actorToken) {
    toolRequest = req;
    if (ownerConnections.has(actorToken)) return ownerConnections.get(actorToken);
    const id = randomUUID();
    const linked = await req(
      '/agent/remote/connections',
      {
        id,
        name: 'Synthetic DPH',
        origin,
        account: 'fixture@example.test',
        password: 'synthetic-only',
      },
      actorToken,
    );
    assert.equal(linked.status, 201, JSON.stringify(linked));
    const trusted = await req(
      '/agent/remote/connections/' + id + '/trust',
      {
        deviceId: peer.deviceId,
        fingerprint: remoteFingerprint(peer.publicKey),
        location: 'computer',
      },
      actorToken,
    );
    assert.equal(trusted.status, 200, JSON.stringify(trusted));
    ownerConnections.set(actorToken, id);
    return id;
  }
  async function open(req, actorToken, projectId = workspaces[0].id) {
    const connectionId = await connect(req, actorToken);
    const opened = await req(
      '/assistant/conversations',
      {
        id: randomUUID(),
        target: { origin: 'remote', connectionId, projectId },
      },
      actorToken,
    );
    assert.equal(opened.status, 201, JSON.stringify(opened));
    const { conversation } = opened.body ?? opened;
    const ref = conversation.active;
    assert.equal(ref.runtime.backend, 'dsh');
    const path = '/agent/remote/conversations/' + ref.nativeId;
    const result = await req(path + '/tools', { enabled: true }, actorToken);
    assert.equal(result.status, 200, JSON.stringify(result));
    paths.set(ref.nativeId, path);
    return ref.nativeId;
  }
  return {
    config,
    connect,
    open,
    path: (id) => paths.get(id),
    async begin(req, actorToken, conversation, id, text, attachments = []) {
      const accepted = await req(
        paths.get(conversation) + '/prompt',
        { id, text, attachments },
        actorToken,
      );
      assert.equal(accepted.status, 200, JSON.stringify(accepted));
      assert.ok(['accepted', 'observed'].includes((accepted.body ?? accepted).operation.state));
      assert.ok(grants.has(id), 'a real DPH app-tool authority was bound');
      return grants.get(id);
    },
    call(req, id, command, credential = grants.get(id)?.token) {
      const grant = grants.get(id);
      return req(
        toolPath,
        { taskId: id, requestId: id, sessionId: grant.session, command },
        credential,
      );
    },
    exportFile(apiBase, id, name, bytes, fileId = randomUUID()) {
      const g = grants.get(id);
      assert.ok(g);
      return fetch(apiBase + toolPath + '/files/' + fileId, {
        method: 'PUT',
        headers: {
          Authorization: 'Bearer ' + g.token,
          'X-Astral-Task-Id': id,
          'X-Astral-Request-Id': id,
          'X-Astral-Session-Id': g.session,
          'X-Astral-File-Name': encodeURIComponent(name),
          'Content-Type': 'application/octet-stream',
        },
        body: bytes,
      });
    },
    stop(req, actorToken, conversation) {
      return req(paths.get(conversation) + '/stop', { id: randomUUID() }, actorToken);
    },
    finish(id, output = 'Synthetic DPH task done') {
      const grant = grants.get(id);
      if (!grant) return;
      const turn = native.get(grant.session).find((frame) => frame.event.data.source?.rpcId === id)
        ?.event.data.turn;
      if (!turn) return;
      emit(grant.session, 'assistant/message', {
        turn,
        step: 1,
        message: { content: [{ type: 'text', text: output }] },
      });
      emit(grant.session, 'turn/end', { turn, reason: { kind: 'completed' } });
    },
  };
}

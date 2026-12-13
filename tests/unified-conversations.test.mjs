import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { createUnifiedConversations } from '../server/unified-conversations.mjs';
import { serverPiRuntime } from '../server/agent-bindings.mjs';
function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const actors = [{ id: randomUUID() }, { id: randomUUID() }],
    connection = randomUUID();
  const source = { origin: 'server', projectId: 'workspace' },
    target = { origin: 'remote', projectId: 'work', connectionId: connection };
  let busy = false,
    allow = true,
    failCreate = false,
    paused = null,
    afterCreate = null;
  const native = [],
    messages = new Map(),
    created = [];
  const adapters = {
    actor: (id) => ({ id }),
    nativeList: (a) => native.filter((n) => n.owner === a.id)
      .map((n) => ({ ...n, runState: { busy, label: '正在执行' } })),
    targets: async () => (allow ? [source, target] : []),
    available: async (_a, t) => {
      if (!allow || ![source, target].some((v) => JSON.stringify(v) === JSON.stringify(t)))
        throw Object.assign(Error('目标当前不可用'), { status: 409 });
    },
    state: async () => ({ busy, label: '正在执行' }),
    visible: async (a, r) => {
      if (!allow) throw Error('revoked');
      assert.ok(native.some((n) => n.owner === a.id && n.nativeId === r.nativeId));
      return { messages: messages.get(r.nativeId) || [] };
    },
    create: async (a, t, id) => {
      created.push(id);
      if (paused) await paused;
      if (failCreate) throw Error('unknown');
      const runtime =
        t.origin === 'server'
          ? serverPiRuntime(a.id, id, t.projectId)
          : {
              version: 1,
              backend: 'dsh',
              transport: 'dsh-remote',
              location: 'server',
              deviceId: 'host-one',
              connectionId: connection,
              projectId: t.projectId,
              sessionKey: id,
            };
      const n = {
        owner: a.id,
        id,
        nativeId: id,
        origin: t.origin,
        runtime,
        createdAt: '2026-11-12T00:00:00Z',
        updatedAt: '2026-11-12T00:00:00Z',
        title: 'Native title',
      };
      native.push(n);
      if (afterCreate) await afterCreate(n);
      return n;
    },
  };
  const service = () => createUnifiedConversations(db, adapters);
  return {
    db,
    actors,
    source,
    target,
    native,
    messages,
    created,
    service,
    legacy(s, a) {
      const id = randomUUID();
      native.push({ owner: a.id, nativeId: id, origin: 'server', runtime: serverPiRuntime(a.id, id, source.projectId) });
      return s.cached(a).conversations.find((c) => c.active.nativeId === id);
    },
    adapters,
    setBusy: (v) => (busy = v),
    setAllow: (v) => (allow = v),
    setFailure: (v) => (failCreate = v),
    setPaused: (v) => (paused = v),
    setAfterCreate: (v) => (afterCreate = v),
  };
}
test('Pi history and one-way DPH handoff are one owned display conversation with immutable segments and visible handoff after restart', async (t) => {
  const f = fixture(t),
    s = f.service(),
    a = f.actors[0];
  const first = f.legacy(s, a), id = first.id;
  f.messages.set(first.active.nativeId, [
    { role: 'user', content: 'remember blue' },
    { role: 'assistant', content: 'blue acknowledged' },
  ]);
  s.preferences(a.id, { defaultBackend: 'dsh' });
  assert.equal(s.preferences(f.actors[1].id).defaultBackend, 'dsh');
  const switched = await s.switch(a, id, { id: randomUUID(), target: f.target });
  assert.equal(switched.id, id);
  assert.equal(switched.segments.length, 2);
  assert.equal(switched.active.runtime.backend, 'dsh');
  assert.throws(() => s.assertWritable(a.id, first.active), /停用执行/);
  const h = await s.handoff(a.id, switched.active);
  assert.ok(h.some((m) => m.content === 'remember blue'));
  await assert.rejects(s.switch(a, id, { id: randomUUID(), target: f.source }), /停用执行/);
  assert.equal(switched.segments.length, 2);
  assert.notEqual(switched.active.nativeId, first.active.nativeId);
  const restored = f.service();
  assert.equal(restored.cached(a).conversations.length, 1);
  assert.ok((await restored.handoff(a.id, switched.active)).some((m) => m.content === 'remember blue'));
  assert.equal(restored.cached(f.actors[1]).conversations.length, 0);
  await assert.rejects(
    restored.switch(f.actors[1], id, { id: randomUUID(), target: f.target }),
    /不存在/,
  );
  await restored.patch(a, id, { title: 'Keep this', pinned: true, archived: true });
  assert.equal(restored.cached(a).conversations[0].title, 'Keep this');
  f.setAllow(false);
  await assert.rejects(restored.handoff(a.id, switched.active), /revoked/);
});

test('creation and switching validate only the selected target before and after native creation', async (t) => {
  const f = fixture(t),
    s = f.service(),
    a = f.actors[0],
    checks = [];
  f.adapters.targets = async () => new Promise(() => {});
  const validate = f.adapters.available;
  f.adapters.available = async (actor, target) => {
    checks.push(target);
    return validate(actor, target);
  };
  await Promise.race([
    s.create(a, { id: randomUUID(), target: f.target }),
    new Promise((_, reject) =>
      setTimeout(() => reject(Error('creation waited for unrelated targets')), 500),
    ),
  ]);
  assert.deepEqual(checks, [f.target, f.target]);
  checks.length = 0;
  await Promise.race([
    s.switch(a, f.legacy(s, a).id, { id: randomUUID(), target: f.target }),
    new Promise((_, reject) =>
      setTimeout(() => reject(Error('switch waited for unrelated targets')), 500),
    ),
  ]);
  assert.deepEqual(checks, [f.target, f.target]);
  f.setAfterCreate(() => f.setAllow(false));
  await assert.rejects(s.create(a, { id: randomUUID(), target: f.target }), /不可用/);
  assert.equal(
    s.cached(a).conversations.length,
    2,
    'revocation before commit cannot expose a new display row',
  );
});
test('unknown creation is never replayed; same operation reconciles saved native result only', async (t) => {
  const f = fixture(t),
    s = f.service(),
    a = f.actors[0];
  const { id } = f.legacy(s, a);
  f.setFailure(true);
  const op = { id: randomUUID(), target: f.target };
  await assert.rejects(s.switch(a, id, op), /unknown/);
  f.setFailure(false);
  await assert.rejects(s.switch(a, id, op), /不会重复创建/);
  assert.equal(f.created.length, 1);
  await assert.rejects(s.switch(a, id, { id: randomUUID(), target: f.target }), /不会创建第二个/);
  assert.equal(f.created.length, 1);
  assert.equal(s.cached(a).conversations[0].segments.length, 1);
  const nativeId = f.created[0];
  f.native.push({
    owner: a.id,
    origin: 'remote',
    nativeId,
    id: nativeId,
    runtime: {
      version: 1,
      backend: 'dsh',
      transport: 'dsh-remote',
      location: 'server',
      deviceId: 'host-one',
      connectionId: f.target.connectionId,
      projectId: 'work',
      sessionKey: nativeId,
    },
  });
  assert.equal(
    s.cached(a).conversations.length,
    1,
    'polling cannot import an unknown-operation reservation',
  );
  const ready = await s.switch(a, id, op);
  assert.equal(ready.segments.length, 2);
  assert.equal(f.created.length, 1);
  const retry = await s.switch(a, id, op);
  assert.equal(retry.active.nativeId, ready.active.nativeId);
});
test('busy, revoked target and concurrent switch cannot send or change an active selection', async (t) => {
  const f = fixture(t),
    s = f.service(),
    a = f.actors[0];
  const c = f.legacy(s, a), id = c.id;
  f.setBusy(true);
  await assert.rejects(s.switch(a, id, { id: randomUUID(), target: f.target }), /暂不可切换/);
  assert.equal(f.created.length, 0);
  f.setBusy(false);
  f.setAllow(false);
  await assert.rejects(s.switch(a, id, { id: randomUUID(), target: f.target }), /不可用/);
  f.setAllow(true);
  let release;
  f.setPaused(new Promise((r) => (release = r)));
  const switching = s.switch(a, id, { id: randomUUID(), target: f.target });
  await new Promise((r) => setImmediate(r));
  assert.throws(() => s.assertWritable(a.id, c.active), /停用执行/);
  await assert.rejects(s.switch(a, id, { id: randomUUID(), target: f.target }), /正在切换/);
  release();
  await switching;
  assert.equal(f.created.length, 1);
});
test('native import separates same UUID across owners and transports', async (t) => {
  const f = fixture(t),
    s = f.service(),
    id = randomUUID();
  for (const a of f.actors)
    f.native.push({
      owner: a.id,
      nativeId: id,
      origin: 'server',
      runtime: serverPiRuntime(a.id, id),
      title: a.id,
      updatedAt: '2026-11-12T00:00:00Z',
    });
  assert.equal(s.cached(f.actors[0]).conversations.length, 1);
  assert.equal(s.cached(f.actors[1]).conversations.length, 1);
});

test('poll after native creation but before switch commit never imports a duplicate, including restart', async (t) => {
  const f = fixture(t),
    s = f.service(),
    a = f.actors[0];
  const { id } = f.legacy(s, a);
  let entered, release;
  const created = new Promise((r) => (entered = r)),
    paused = new Promise((r) => (release = r));
  f.setAfterCreate(async () => {
    entered();
    await paused;
  });
  const switching = s.switch(a, id, { id: randomUUID(), target: f.target });
  await created;
  assert.equal(s.cached(a).conversations.length, 1);
  assert.equal(f.service().cached(a).conversations.length, 1);
  const pending = f.native.at(-1);
  assert.throws(() => s.assertWritable(a.id, pending), /正在准备/);
  assert.throws(
    () => s.assertWritable(a.id, pending, { switchingStatus: 503 }),
    (e) => e.status === 503,
  );
  release();
  const done = await switching;
  assert.equal(done.segments.length, 2);
  assert.equal(s.cached(a).conversations.length, 1);
});
test('creating a new display row also reserves the native session while polling', async (t) => {
  const f = fixture(t),
    s = f.service(),
    a = f.actors[0];
  f.setAfterCreate(async () => {
    assert.equal(s.cached(a).conversations.length, 0);
  });
  await s.create(a, { id: randomUUID(), target: f.target });
  assert.equal(s.cached(a).conversations.length, 1);
});
test('recovery refuses an unavailable native result and never creates it twice', async (t) => {
  const f = fixture(t),
    s = f.service(),
    a = f.actors[0];
  const { id } = f.legacy(s, a);
  f.setFailure(true);
  const op = { id: randomUUID(), target: f.target };
  await assert.rejects(s.switch(a, id, op), /unknown/);
  f.setFailure(false);
  const nativeId = f.created[0];
  f.native.push({
    owner: a.id,
    origin: 'remote',
    nativeId,
    id: nativeId,
    state: 'creating',
    runtime: {
      version: 1,
      backend: 'dsh',
      transport: 'dsh-remote',
      location: 'server',
      deviceId: 'host-one',
      connectionId: f.target.connectionId,
      projectId: 'work',
      sessionKey: nativeId,
    },
  });
  await assert.rejects(s.switch(a, id, op), /待核对/);
  assert.equal(f.created.length, 1);
  assert.equal(s.cached(a).conversations.length, 1);
  assert.equal(s.cached(a).conversations[0].segments.length, 1);
});

test('target preparation validates the actual native binding before changing display state', async (t) => {
  const f = fixture(t),
    s = f.service(),
    a = f.actors[0];
  const { id } = f.legacy(s, a);
  f.setAfterCreate(async (n) => {
    n.runtime = { ...n.runtime, projectId: 'other-project' };
  });
  await assert.rejects(s.switch(a, id, { id: randomUUID(), target: f.target }), /绑定与请求不一致/);
  const rows = s.cached(a).conversations;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].segments.length, 1);
});

test('single and segmented history remains readable and cannot be deleted through ordinary Work', async (t) => {
  const f = fixture(t),
    s = f.service(),
    a = f.actors[0];
  const c = f.legacy(s, a), id = c.id;
  assert.equal(s.forNative(a.id, c.active).id, id);
  await s.nativePatch(a, c.active, { title: 'Unified native title' });
  assert.equal(s.cached(a).conversations[0].title, 'Unified native title');
  const next = await s.switch(a, id, { id: randomUUID(), target: f.target });
  assert.throws(() => s.assertNativeDelete(a.id, c.active), /多个引擎/);
  await assert.rejects(s.remove(a, id), /归档/);
  assert.equal(s.cached(a).conversations.length, 1);
  const single = f.legacy(s, a);
  await assert.rejects(s.remove(a, single.id), /历史记录只读/);
  assert.equal(s.cached(a).conversations.length, 2);
  assert.equal(s.forNative(a.id, single.active).id, single.id);
  assert.equal(s.forNative(a.id, next.active).segments.length, next.segments.length);

});

test('visible handoff remains bounded when the last older message has less room than its omission marker', async (t) => {
  const f = fixture(t),
    s = f.service(),
    a = f.actors[0];
  const first = f.legacy(s, a), id = first.id;
  f.messages.set(first.active.nativeId, [
    { role: 'user', content: 'OLDER'.repeat(20000) },
    { role: 'assistant', content: 'N'.repeat(47990) },
  ]);
  const switched = await s.switch(a, id, { id: randomUUID(), target: f.target });
  const h = await s.handoff(a.id, switched.active);
  assert.ok(h.slice(1).reduce((n, m) => n + m.content.length, 0) <= 48000);
  assert.match(h[0].content, /省略/);
});

test('handoff labels paginated source history as an excerpt even when remaining text fits', async (t) => {
  const f = fixture(t),
    s = f.service(),
    a = f.actors[0];
  const { id } = f.legacy(s, a);
  f.adapters.visible = async () => ({
    messages: [{ role: 'assistant', content: 'Latest visible prose' }],
    hasMore: true,
  });
  const switched = await s.switch(a, id, { id: randomUUID(), target: f.target });
  const h = await s.handoff(a.id, switched.active);
  assert.match(h[0].content, /节选，较早内容已省略/);
});

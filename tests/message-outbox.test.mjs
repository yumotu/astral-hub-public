import test from 'node:test';
import assert from 'node:assert/strict';
import { createMessageOutbox } from '../shared/message-outbox.mjs';
const tick = () => new Promise((r) => setImmediate(r));
const payload = (id, conversationId = 'one') => ({
  id,
  conversationId,
  input: id,
  attachments: [],
  mode: 'steer',
});
test('supplements leave the draft immediately, send FIFO by conversation and do not wait for task completion', async () => {
  const calls = [],
    pending = new Map(),
    box = createMessageOutbox({
      send: (p) => {
        calls.push(p.id);
        return new Promise((r) => pending.set(p.id, r));
      },
      lookup: async () => null,
    });
  box.add(payload('a'));
  box.add(payload('b'));
  box.add(payload('c', 'two'));
  assert.equal(box.snapshot().length, 3);
  await tick();
  assert.deepEqual(calls, ['a', 'c']);
  pending.get('a')({ task: { id: 'a', conversationId: 'one', status: 'running' } });
  await tick();
  assert.deepEqual(calls, ['a', 'c', 'b']);
  assert.equal(box.snapshot()[0].status, 'accepted');
  box.confirm(['a']);
  assert.equal(
    box.snapshot().some((r) => r.payload.id === 'a'),
    false,
  );
  pending.get('b')({ task: { id: 'b', conversationId: 'one', status: 'accepted' } });
  pending.get('c')({ task: { id: 'c', conversationId: 'two', status: 'running' } });
  await tick();
  box.close();
});
test('unknown delivery blocks only that conversation, queries do not replay and explicit retry keeps the original ID', async () => {
  let attempts = 0,
    seen = [];
  const box = createMessageOutbox({
    send: async (p) => {
      seen.push(p.id);
      if (p.id === 'a' && attempts++ === 0) throw Error('network lost');
      return { task: { ...p, status: 'queued' } };
    },
    lookup: async () => null,
  });
  box.add(payload('a'));
  box.add(payload('b'));
  box.add(payload('c', 'other'));
  await tick();
  await tick();
  assert.equal(box.snapshot()[0].status, 'unknown');
  assert.deepEqual(seen, ['a', 'c']);
  await box.reconcile('a');
  assert.deepEqual(seen, ['a', 'c']);
  box.retry('a');
  await tick();
  await tick();
  assert.deepEqual(seen, ['a', 'c', 'a', 'b']);
  box.close();
});
test('restored messages only query for confirmation, preserve attachments and never auto-send', async () => {
  let sent = 0;
  const file = { id: 'file', name: 'note.txt' },
    saved = {
      payload: { ...payload('retained'), attachments: ['file'] },
      files: [file],
      status: 'sending',
    };
  const box = createMessageOutbox({
    initial: [saved],
    send: async () => {
      sent++;
    },
    lookup: async (id) => ({ task: { id, conversationId: 'one', status: 'queued' } }),
  });
  await tick();
  assert.equal(sent, 0);
  assert.equal(box.snapshot()[0].status, 'unknown');
  assert.deepEqual(box.snapshot()[0].files, [file]);
  await box.reconcile('retained');
  assert.equal(box.snapshot()[0].status, 'accepted');
  assert.equal(sent, 0);
  box.close();
});
test('known rejection does not stall later supplements and only unsubmitted messages can be edited or removed', async () => {
  let release;
  const box = createMessageOutbox({
    send: (p) =>
      p.id === 'a'
        ? new Promise((r) => (release = r))
        : Promise.reject(Object.assign(Error('denied'), { status: 403 })),
    lookup: async () => null,
  });
  box.add(payload('a'));
  box.add(payload('b'));
  box.add(payload('c'));
  await tick();
  box.edit('b', 'edited');
  assert.equal(box.snapshot()[1].payload.input, 'edited');
  box.remove('c');
  assert.throws(() => box.edit('a', 'forbidden'));
  release({ task: { id: 'a', conversationId: 'one', status: 'accepted' } });
  await tick();
  await tick();
  assert.equal(box.snapshot().find((r) => r.payload.id === 'b').status, 'rejected');
  box.remove('b');
  box.close();
});

test('taking a waiting draft preserves text and uploaded files and never dispatches it', async () => {
  const gate = Promise.withResolvers();
  const sent = [];
  const box = createMessageOutbox({
    send: async ({ id }) => {
      sent.push(id);
      return gate.promise;
    },
    lookup: async () => null,
  });
  box.add(payload('A'));
  box.add({ ...payload('B'), attachments: ['f'] }, [{ id: 'f' }]);
  box.add(payload('C'));
  await tick();
  const [sending, waiting, next] = box.snapshot();
  assert.throws(() => box.takeDraft(sending, 'one', '', []), /状态已变化/);
  assert.throws(() => box.takeDraft(waiting, 'two', '', []), /状态已变化/);
  assert.throws(() => box.takeDraft(waiting, 'one', '长'.repeat(7998), []), /8000/);
  const held = box.snapshot()[1];
  assert.equal(held.status, 'held');
  assert.throws(
    () =>
      box.takeDraft(
        held,
        'one',
        '',
        Array.from({ length: 8 }, (_, id) => ({ id })),
      ),
    /8 个附件/,
  );
  assert.equal(box.snapshot().length, 3);
  assert.deepEqual(box.takeDraft(held, 'one', '新稿', [{ id: 'f' }, { id: 'g' }]), {
    input: 'B\n\n新稿',
    files: [{ id: 'f' }, { id: 'g' }],
  });
  assert.throws(() => box.takeDraft(waiting, 'one', '', []), /状态已变化/);
  gate.resolve({ task: { id: 'A', conversationId: 'one', status: 'accepted' } });
  await tick();
  assert.deepEqual(sent, ['A', 'C']);
  assert.throws(() => box.takeDraft(next, 'one', '', []), /状态已变化/);
  box.close();
});

test('queued retries are not new drafts and persistence failure keeps the original paused', async () => {
  const gate = Promise.withResolvers();
  let fail = false;
  const box = createMessageOutbox({
    initial: [{ payload: payload('lost', 'other'), files: [] }],
    maxConcurrent: 1,
    persist: () => {
      if (fail) throw new Error('quota');
    },
    send: async () => gate.promise,
    lookup: async () => null,
  });
  box.add(payload('busy'));
  box.add(payload('later'));
  await tick();
  box.retry('lost');
  const [retry, , later] = box.snapshot();
  assert.equal(retry.status, 'queued');
  assert.throws(() => box.takeDraft(retry, 'other', '', []), /状态已变化/);
  assert.throws(() => box.remove('lost'), /可能已送达/);
  assert.throws(() => box.edit('lost', '不同正文'), /尚未投递/);
  fail = true;
  assert.throws(() => box.takeDraft(later, 'one', '', []), /无法保存/);
  assert.equal(box.snapshot()[2].status, 'held');
  assert.equal(box.snapshot()[2].payload.input, 'later');
  fail = false;
  box.close();
  gate.resolve({});
});

test('holding a queued attachment survives history acknowledgement, delayed editor and reload', async () => {
  const sent = [];
  let disk = [];
  const options = {
    persist: (rows) => {
      disk = structuredClone(rows);
    },
    send: async ({ id }) => {
      sent.push(id);
      throw Error('lost');
    },
    lookup: async () => null,
  };
  const box = createMessageOutbox(options);
  box.add(payload('A'));
  await tick();
  box.add({ ...payload('B'), attachments: ['file'] }, [{ id: 'file' }]);
  const before = box.snapshot()[1];
  assert.throws(() => box.holdForDraft(before, 'other'), /变化/);
  const held = box.holdForDraft(before, 'one');
  assert.equal(held.status, 'held');
  box.confirm(['A']);
  await tick();
  assert.deepEqual(sent, ['A']);
  assert.throws(() => box.takeDraft(held, 'one', '', [], true), /上传/);
  const restored = createMessageOutbox({ ...options, initial: disk });
  restored.retry('B');
  restored.confirm(['A']);
  await tick();
  assert.deepEqual(sent, ['A']);
  assert.equal(restored.snapshot()[0].status, 'held');
  assert.deepEqual(restored.takeDraft(restored.snapshot()[0], 'one', 'existing', []), {
    input: 'B\n\nexisting',
    files: [{ id: 'file' }],
  });
  assert.deepEqual(restored.snapshot(), []);
  box.close();
  restored.close();
});

test('malformed and wrong-target receipts never release the following message or leak another task', async () => {
  const first = { ...payload('A'), deviceId: 'device', projectId: 'project' };
  const good = { task: { ...first, status: 'queued' } };
  for (const invalid of [
    {},
    { task: {} },
    { task: { ...good.task, id: 'other' } },
    { task: { ...good.task, conversationId: 'other' } },
    { task: { ...good.task, projectId: 'other' } },
    { task: { ...good.task, deviceId: 'other' } },
    { task: { ...good.task, status: '' } },
  ]) {
    const sent = [];
    let lookup = invalid;
    const box = createMessageOutbox({
      send: async (p) => {
        sent.push(p.id);
        return p.id === 'A' ? invalid : { task: { ...p, status: 'queued' } };
      },
      lookup: async () => lookup,
    });
    box.add(first);
    box.add({ ...first, id: 'B' });
    await tick();
    assert.deepEqual(sent, ['A']);
    await box.reconcile('A');
    await tick();
    assert.deepEqual(sent, ['A']);
    assert.deepEqual(
      box.snapshot().map((r) => r.status),
      ['unknown', 'queued'],
    );
    assert.match(box.snapshot()[0].error, /回执与当前消息不匹配/);
    assert.equal(box.snapshot()[0].receipt, undefined);
    lookup = good;
    await box.reconcile('A');
    await tick();
    assert.deepEqual(sent, ['A', 'B']);
    assert.deepEqual(
      box.snapshot().map((r) => r.status),
      ['accepted', 'accepted'],
    );
    box.close();
  }
});

test('restored accepted receipts must still match and late lookup errors cannot overwrite a retry', async () => {
  const late = Promise.withResolvers();
  const stored = (id, conversationId) => ({
    payload: payload(id),
    status: 'accepted',
    receipt: { task: { id, conversationId, status: 'done' } },
  });
  const box = createMessageOutbox({
    initial: [stored('old', 'one'), stored('wrong', 'different')],
    send: async (p) => ({ task: { ...p, status: 'running' } }),
    lookup: async () => late.promise,
  });
  assert.deepEqual(
    box.snapshot().map((r) => r.status),
    ['accepted', 'unknown'],
  );
  assert.equal(box.snapshot()[1].receipt, undefined);
  const query = box.reconcile('wrong');
  box.retry('wrong');
  await tick();
  late.resolve({ task: { id: 'unrelated' } });
  await query;
  assert.equal(box.snapshot()[1].status, 'accepted');
  assert.equal(box.snapshot()[1].receipt.task.id, 'wrong');
  assert.equal(box.snapshot()[1].error, '');
  box.close();
});

test('concurrent lookups accept a matching receipt in either order and release the next message once', async () => {
  for (const first of [true, false]) {
    for (const outcome of ['missing', 'offline', 'mismatch', 'success']) {
      const pending = [],
        sent = [];
      const box = createMessageOutbox({
        initial: [{ payload: payload('A'), status: 'unknown' }],
        send: async (p) => {
          sent.push(p.id);
          return { task: { ...p, status: 'done' } };
        },
        lookup: () => {
          const request = Promise.withResolvers();
          pending.push(request);
          return request.promise;
        },
      });
      // Session restoration can race with a manual check of the same ID.
      const auto = box.reconcile('A');
      box.add(payload('B'));
      const manual = box.reconcile('A');
      const ok = { task: { ...payload('A'), status: 'done' } };
      const settleOther = () => {
        if (outcome === 'offline') pending[0].reject(Error('offline'));
        else
          pending[0].resolve(
            outcome === 'missing'
              ? null
              : outcome === 'success'
                ? ok
                : { task: { ...ok.task, conversationId: 'other' } },
          );
        return auto;
      };
      if (!first) {
        await settleOther();
        if (outcome !== 'success') assert.deepEqual(sent, []);
      }
      pending[1].resolve(ok);
      await manual;
      if (first) await settleOther();
      await tick();
      assert.deepEqual(sent, ['B'], outcome);
      assert.deepEqual(
        box.snapshot().map((r) => [r.status, r.error]),
        [
          ['accepted', ''],
          ['accepted', ''],
        ],
      );
      box.close();
    }
  }
});

test('an old lookup cannot confirm a subsequent attempt or a removed and re-added message', async () => {
  for (const retry of [true, false]) {
    const late = Promise.withResolvers();
    const box = createMessageOutbox({
      send: async () => {
        throw Object.assign(Error('declined'), { status: 422 });
      },
      lookup: () => late.promise,
    });
    box.add(payload('A'));
    await tick();
    const check = box.reconcile('A');
    if (retry) box.retry('A');
    else {
      box.takeDraft(box.snapshot()[0], 'one', '', []);
      box.add(payload('A'));
    }
    await tick();
    late.resolve({ task: { ...payload('A'), status: 'done' } });
    await check;
    assert.equal(box.snapshot()[0].status, 'rejected');
    assert.equal(box.snapshot()[0].error, 'declined');
    box.close();
  }
});

test('reloading pauses a fresh queue with attachments, but never turns ambiguous retries into drafts', async () => {
  const sent = [],
    queries = [];
  let disk;
  const attachment = { id: 'f', name: '计划.txt' };
  const options = {
    send: async (p) => {
      sent.push(p.id);
      throw Error('network');
    },
    lookup: async (id) => {
      queries.push(id);
      return null;
    },
    persist: (rows) => {
      disk = structuredClone(rows);
    },
  };
  const before = createMessageOutbox(options);
  before.add(payload('A'));
  before.add({ ...payload('B'), attachments: ['f'] }, [attachment]);
  await tick();
  assert.deepEqual(
    disk.map((r) => r.status),
    ['unknown', 'queued'],
  );
  const restored = createMessageOutbox({
    ...options,
    initial: [
      ...disk,
      { payload: payload('legacy'), status: 'queued' },
      { payload: payload('retried'), status: 'queued', retrying: true },
      { payload: payload('in-flight'), status: 'sending', retrying: false },
    ],
  });
  assert.deepEqual(
    restored.snapshot().map((r) => r.status),
    ['unknown', 'held', 'unknown', 'unknown', 'unknown'],
  );
  for (const row of restored.snapshot()) await restored.reconcile(row.payload.id);
  assert.deepEqual(queries, ['A', 'legacy', 'retried', 'in-flight']);
  restored.confirm(['A']);
  restored.retry('B');
  await tick();
  const [held, ...others] = restored.snapshot();
  for (const row of others)
    assert.throws(() => restored.takeDraft(row, 'one', '', []), /状态已变化/);
  assert.deepEqual(restored.takeDraft(held, 'one', '新稿', []), {
    input: 'B\n\n新稿',
    files: [attachment],
  });
  assert.deepEqual(sent, ['A']);
  before.close();
  restored.close();
});

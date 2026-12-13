import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { archiveRows, archiveReceipt } from '../web/src/pa-archive.ts';

const room = randomUUID(),
  owner = randomUUID(),
  server = 'https://example.invalid';
const key = 'astral.outbox:' + JSON.stringify([server, owner, 'server']);
function message(status, extra = {}) {
  return {
    payload: {
      id: randomUUID(),
      conversationId: room,
      input: '保留原文',
      attachments: [],
      projectId: null,
    },
    files: [],
    status,
    ...extra,
  };
}
function read(rows) {
  const encoded = JSON.stringify(rows);
  return archiveRows(
    {
      getItem: (k) => {
        assert.equal(k, key);
        return encoded;
      },
    },
    server,
    owner,
    room,
  );
}
test('archive access is scoped, lazy and tolerates unavailable session data', () => {
  let reads = 0;
  const storage = {
    getItem() {
      reads++;
      throw Error('disabled');
    },
  };
  assert.deepEqual(archiveRows(storage, server, owner), []);
  assert.deepEqual(archiveRows(storage, server, '', room), []);
  assert.equal(reads, 0);
  assert.deepEqual(archiveRows(storage, server, owner, room), []);
  assert.equal(reads, 1);
  const wanted = message('unknown');
  const bad = [
    null,
    {},
    message('sending', { files: [null] }),
    message('rejected', { files: [{ id: randomUUID(), name: 'x', bytes: 0 }] }),
    ...[
      { conversationId: randomUUID() },
      { deviceId: randomUUID() },
      { id: 'malformed' },
      { input: 1 },
      { attachments: null },
    ].map((x) => ({ ...wanted, payload: { ...wanted.payload, ...x } })),
  ];
  const rows = read([...bad, wanted, wanted]);
  assert.deepEqual(
    rows.map((r) => r.payload.id),
    [wanted.payload.id],
  );
});
test('legacy send attempts never come back as dispatchable or retryable queue items', () => {
  const rows = read([
    message('held'),
    message('queued', { retrying: false }),
    message('queued', { retrying: true }),
    message('queued'),
    message('sending'),
    message('unknown'),
    message('rejected'),
    message('accepted'),
  ]);
  assert.deepEqual(
    rows.map((r) => r.status),
    ['held', 'held', 'unknown', 'unknown', 'unknown', 'unknown', 'rejected', 'unknown'],
  );
  assert.ok(rows.every((r) => !r.receipt));
});
test('only an exact receipt can expose a previously unconfirmed answer', () => {
  const row = message('unknown');
  const file = { id: randomUUID(), name: '观察.txt', bytes: 10 };
  row.files = [file];
  row.payload.attachments = [file.id];
  const task = { ...row.payload, status: 'done', output: '回信', attachmentFiles: [file] };
  const accepted = archiveReceipt(row, task);
  assert.equal(accepted.receipt.task.output, '回信');
  assert.equal(read([accepted])[0].status, 'accepted');
  for (const delta of [
    { id: randomUUID() },
    { conversationId: randomUUID() },
    { projectId: 'other' },
    { input: '同号异文' },
    { attachments: [] },
    { attachmentFiles: [{ ...file, source: 'pa' }] },
    { status: '' },
    { output: {} },
  ]) {
    const bad = archiveReceipt(accepted, { ...task, ...delta });
    assert.equal(bad.status, 'unknown');
    assert.equal(bad.receipt, undefined);
    assert.match(bad.error, /不符/);
  }
  assert.equal(row.status, 'unknown');
});

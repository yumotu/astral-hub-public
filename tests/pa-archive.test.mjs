import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { archiveRows, archiveReceipt, matchesArchiveRecord } from '../web/src/pa-archive.ts';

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

test('old text-only rows without an explicit fresh-queue marker stay pending, never draftable', () => {
  const rows = [
    message('queued'),
    message('queued', { retrying: false }),
    message('queued', { retrying: true }),
  ];
  for (const row of rows) delete row.payload.attachments;
  assert.deepEqual(
    read(rows).map((r) => r.status),
    ['unknown', 'held', 'unknown'],
  );
  assert.deepEqual(
    read([{ ...rows[0], files: [{ id: randomUUID(), name: '未知.txt', bytes: 5 }] }]),
    [],
  );
});

test('paired job and server receipts stay bound to owner, device, project, native room, text and file order', () => {
  const deviceId = randomUUID(),
    projectId = randomUUID();
  const target = { deviceId, projectId };
  const row = message('unknown');
  const files = [
    { id: randomUUID(), name: '第一份.txt', bytes: 13 },
    { id: randomUUID(), name: '第二份.txt', bytes: 25 },
  ];
  row.files = files;
  Object.assign(row.payload, target, { attachments: files.map((f) => f.id) });
  const data = [
    row,
    ...[
      { deviceId: randomUUID() },
      { projectId: randomUUID() },
      { conversationId: randomUUID() },
    ].map((other) => ({
      ...row,
      payload: { ...row.payload, id: randomUUID(), ...other },
    })),
  ];
  const expected =
    'astral.outbox:' + JSON.stringify([server, owner, JSON.stringify([deviceId, projectId])]);
  const storage = { getItem: (k) => (k === expected ? JSON.stringify(data) : null) };
  assert.deepEqual(archiveRows(storage, server, randomUUID(), room, target), []);
  assert.deepEqual(archiveRows(storage, server, owner, room), []);
  const scoped = archiveRows(storage, server, owner, room, target);
  assert.equal(scoped.length, 1);
  const task = { ...row.payload, attachments: files, status: 'done' };
  assert.ok(matchesArchiveRecord(scoped[0], task));
  for (const delta of [
    { id: randomUUID() },
    { deviceId: undefined },
    { deviceId: randomUUID() },
    { projectId: randomUUID() },
    { conversationId: randomUUID() },
    { input: '其他草稿' },
    { attachments: [...files].reverse() },
    { attachments: undefined },
    { status: '' },
  ]) {
    assert.equal(matchesArchiveRecord(scoped[0], { ...task, ...delta }), false);
  }
  const serverRow = message('unknown');
  assert.equal(
    matchesArchiveRecord(serverRow, { ...serverRow.payload, deviceId, status: 'done' }),
    false,
  );
});

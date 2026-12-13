import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import {
  captureRequest,
  captureReceipt,
  captureDestination,
  piReplyCapture,
  createCaptureDeliveries,
  createCaptureInbox,
} from '../shared/capture-inbox.mjs';

function memoryStorage() {
  const values = new Map();
  return {
    getItem(key) {
      return values.get(key) ?? null;
    },
    setItem(key, value) {
      values.set(key, value);
    },
  };
}
const capture = (text = '  https://example.invalid/raw\r\n下一行  ') => ({
  id: randomUUID(),
  text,
  source: 'share',
  truncated: false,
});
const project = { kind: 'project', projectId: 'current-project', title: '标题' };
test('Pi capture keeps only the chosen excerpt and deduplicates a reply within its inbox', async () => {
  const storage = memoryStorage();
  const a = createCaptureInbox(storage, 'server', 'alpha');
  const b = createCaptureInbox(storage, 'server', 'beta');
  const excerpt = '  合成段落\n第二行  ';
  const prepare = (id = 'local-turn', text = excerpt) =>
    piReplyCapture('local-conversation', id, text);
  const entry = await prepare();
  assert.equal(storage.getItem(a.key), null);
  assert.equal(entry.text, excerpt);
  assert.equal(entry.truncated, false);
  const saved = await a.save(entry);
  const otherTab = createCaptureInbox(storage, 'server', 'alpha');
  assert.equal((await otherTab.save(await prepare())).id, saved.id);
  assert.equal(a.read().length, 1);
  assert.doesNotMatch(storage.getItem(a.key), /local-conversation|local-turn/);
  assert.equal(b.read().length, 0);
  await a.save(await prepare('another-turn'));
  await a.save(await prepare('local-turn', '另一段'));
  await a.save(capture(excerpt));
  assert.equal(a.read().length, 4);
  await a.dismiss(saved.id);
  const restored = await a.save(await prepare());
  assert.notEqual(restored.id, saved.id);
  assert.equal(a.read().length, 4);
  await assert.rejects(prepare('local-turn', '  '));
  await assert.rejects(prepare('local-turn', '字'.repeat(8001)));
  assert.equal((await prepare('local-turn', '字'.repeat(8000))).text.length, 8000);
});
test('native PA and archived Pi receipts with identical IDs stay separate across reload', async () => {
  const storage = memoryStorage();
  const open = () => createCaptureInbox(storage, 'server', 'alpha');
  const capture = source => piReplyCapture('same-room', 'same-message', '同一段文字', source);
  const archive = await open().save(await capture());
  const native = await open().save(await capture('pa'));
  assert.notEqual(archive.piReply, native.piReply);
  assert.equal((await open().save(await capture('pi'))).id, archive.id);
  assert.equal((await open().save(await capture('pa'))).id, native.id);
  assert.deepEqual(open().read().map(row => row.replySource), ['pa', undefined]);
  assert.doesNotMatch(storage.getItem(open().key), /same-room|same-message/);
});
const agenda = { kind: 'agenda', date: '2099-12-09', time: '17:00', title: '提醒' };

test('only a confirmed project non-write restores the local text and edited title for a new choice', async () => {
  const storage = memoryStorage();
  const left = createCaptureInbox(storage, 'server', 'owner');
  const right = createCaptureInbox(storage, 'server', 'owner');
  const entry = await left.save(capture());
  const first = await left.prepare(entry.id, project, entry);
  const missing = { status: 404, code: 'PROJECT_CAPTURE_NOT_WRITTEN' };
  for (const error of [new Error(), { status: 404 }, { status: 404, code: 'OTHER' },
    { ...missing, status: 409 }, { ...missing, status: 503 }]) {
    assert.equal(await left.recoverProject(first, error), false);
    assert.deepEqual(right.read()[0].operation, project);
  }
  assert.equal(await left.recoverProject(first, missing), true);
  const draft = right.read()[0];
  assert.equal(draft.text, entry.text);
  assert.equal(draft.rejected.title, project.title);
  assert.equal(draft.operation, undefined);
  await assert.rejects(right.prepare(entry.id, project, first), /状态已变化/);
  await assert.rejects(right.prepare(entry.id, agenda, entry), /状态已变化/);
  const restored = await right.prepare(entry.id, project, draft);
  assert.equal(await left.recoverProject(first, missing), false);
  await assert.rejects(left.complete(entry.id, randomUUID(), false, first), /去向已变化/);
  const id = randomUUID();
  await right.complete(entry.id, id, false, restored);
  assert.equal(await left.recoverProject(restored, missing), false);
  assert.equal(left.read()[0].receipt, id);
  assert.equal(left.read()[0].rejected, undefined);
});

test('recovered project can be dismissed or redirected but an unknown or agenda write remains frozen', async () => {
  const inbox = createCaptureInbox(memoryStorage(), 's', 'u');
  const missing = { status: 404, code: 'PROJECT_CAPTURE_NOT_WRITTEN' };
  for (const redirect of [true, false]) {
    const entry = await inbox.save(capture());
    const first = await inbox.prepare(entry.id, project);
    assert.equal(await inbox.recoverProject(first, missing), true);
    if (!redirect) {
      await inbox.dismiss(entry.id);
      assert.equal(await inbox.save(entry), null);
      continue;
    }
    const staged = await inbox.prepare(entry.id, agenda, inbox.read()[0]);
    assert.equal(await inbox.recoverProject(staged, missing), false);
    await assert.rejects(inbox.dismiss(entry.id), /先核对/);
  }
});

test('only confirmed receipts open their exact project record or unarchived agenda item', async () => {
  const inbox = createCaptureInbox(memoryStorage(), 's', 'u');
  const entry = await inbox.save(capture());
  assert.equal(captureDestination(entry), null);
  const prepared = await inbox.prepare(entry.id, project);
  assert.equal(captureDestination(prepared), null);
  const receipt = randomUUID();
  await inbox.complete(entry.id, receipt);
  const [confirmed] = inbox.read();
  assert.deepEqual(captureDestination(confirmed), {
    kind: 'project', projectId: project.projectId, id: receipt, captureId: entry.id,
  });
  assert.equal(captureDestination({ ...confirmed, receipt: 'bad-id' }), null);
  assert.equal(captureDestination({ ...confirmed, operation: { ...project, projectId: '' } }), null);
  const reminder = await inbox.save(capture('会议'));
  const pending = await inbox.prepare(reminder.id, agenda);
  assert.equal(captureDestination({ ...pending, receipt: receipt }), null);
  await inbox.complete(reminder.id, reminder.id);
  const saved = inbox.read().find(item => item.id === reminder.id);
  assert.deepEqual(captureDestination(saved), { kind: 'agenda', id: reminder.id });
  assert.equal(captureDestination({ ...saved, archived: true }), null);
});

test('receipts must bind the correct delivery and destination before a local item is completed', async () => {
  const storage = memoryStorage();
  const inbox = createCaptureInbox(storage, 's', 'u');
  const first = await inbox.save(capture());
  const second = await inbox.save(capture());
  const reminder = await inbox.prepare(first.id, agenda);
  const task = await inbox.prepare(second.id, project);
  const valid = { ...captureRequest(task).body, id: randomUUID() };
  assert.equal(captureReceipt(task, { item: valid }), valid.id);
  for (const bad of [null, {}, { id: second.id }, { ...valid, projectId: 'other' },
    { ...valid, captureId: first.id }, { ...valid, text: 'wrong' }, { ...valid, id: '  ' }])
    assert.throws(() => captureReceipt(task, { item: bad }), /回执/);
  assert.throws(() => captureReceipt(reminder, { item: { id: second.id } }), /回执/);
  await assert.rejects(inbox.complete(first.id, second.id), /回执/);
  assert.equal(captureReceipt(reminder, { item: { id: first.id, title: '已在另一设备修改' } }), first.id);
  assert.ok(inbox.read().every((item) => item.operation && !item.receipt));
  await inbox.complete(first.id, first.id, true);
  const resumed = createCaptureInbox(storage, 's', 'u');
  assert.equal(resumed.read().find((item) => item.id === first.id).archived, true);
  await resumed.dismiss(first.id);
  assert.equal(resumed.read().length, 1);
});

test('capture inbox is per account and server and preserves raw whitespace and independent deliveries', async () => {
  const storage = memoryStorage();
  const one = createCaptureInbox(storage, 'server-a', 'owner');
  const entry = capture();
  await one.save(entry);
  await one.save(entry);
  await one.save({ ...entry, id: randomUUID() });
  assert.deepEqual(
    one.read().map(({ text }) => text),
    [entry.text, entry.text],
  );
  assert.deepEqual(createCaptureInbox(storage, 'server-a', 'other').read(), []);
  assert.deepEqual(createCaptureInbox(storage, 'server-b', 'owner').read(), []);
  assert.throws(() => createCaptureInbox(storage, 'server-a', ''), /登录/);
  const deliveries = createCaptureDeliveries(() => storage);
  assert.equal(deliveries.accept(entry.id), true);
  assert.equal(deliveries.accept(entry.id), false);
  assert.equal(deliveries.accept(randomUUID()), true);
  assert.equal(createCaptureDeliveries(() => storage).accept(entry.id), false);
});

test('destination and exact request freeze before posting, retaining the original ID after refresh', async () => {
  const storage = memoryStorage();
  const inbox = createCaptureInbox(storage, 'server-a', 'owner');
  const entry = await inbox.save(capture());
  const selected = await inbox.prepare(entry.id, project);
  const req = captureRequest(selected);
  assert.deepEqual(req, {
    path: '/assistant/project-progress/captures',
    body: {
      projectId: project.projectId,
      captureId: entry.id,
      title: project.title,
      text: entry.text,
    },
  });
  const resumed = createCaptureInbox(storage, 'server-a', 'owner');
  await assert.rejects(resumed.prepare(entry.id, agenda), /已有提交记录/);
  await assert.rejects(
    resumed.prepare(entry.id, { ...project, projectId: 'another-project' }),
    /已有提交记录/,
  );
  assert.deepEqual(captureRequest(await resumed.prepare(entry.id, project)), req);
  await resumed.complete(entry.id, 'server-receipt');
  assert.equal((await inbox.prepare(entry.id, project)).receipt, 'server-receipt');
  await assert.rejects(inbox.complete(entry.id, 'different-receipt'), /不一致/);
  assert.equal(await inbox.save(entry).then((item) => item.receipt), 'server-receipt');
  await inbox.dismiss(entry.id);
  assert.equal(await resumed.save(entry), null);
  assert.equal(resumed.read().length, 0);
});

test('the agenda request reuses the capture ID and only sends bounded original notes after explicit confirmation', async () => {
  const inbox = createCaptureInbox(memoryStorage(), 'server-a', 'owner');
  const long = await inbox.save(capture('字'.repeat(4001)));
  await assert.rejects(inbox.prepare(long.id, project), /4000/);
  await assert.rejects(inbox.prepare(long.id, agenda), /2000/);
  const partial = await inbox.save({ ...capture(), truncated: true });
  await assert.rejects(inbox.prepare(partial.id, project), /未完整/);
  const entry = await inbox.save(capture());
  await assert.rejects(inbox.prepare(entry.id, { ...agenda, date: '2026-02-31' }));
  assert.equal(
    inbox.read().some((item) => item.operation),
    false,
  );
  const item = await inbox.prepare(entry.id, agenda);
  assert.deepEqual(captureRequest(item), {
    path: '/superagent/agenda',
    body: {
      id: entry.id,
      kind: 'event',
      title: agenda.title,
      date: agenda.date,
      time: agenda.time,
      notes: entry.text,
    },
  });
  await assert.rejects(inbox.dismiss(entry.id), /核对提交结果/);
});

test('storage failure or corruption cannot erase the old journal or authorize a request', async () => {
  const storage = memoryStorage();
  const inbox = createCaptureInbox(storage, 'server-a', 'owner');
  const entry = await inbox.save(capture());
  const good = storage.getItem(inbox.key);
  const write = storage.setItem;
  storage.setItem = () => {
    throw new Error('full');
  };
  await assert.rejects(inbox.prepare(entry.id, project), /full/);
  assert.equal(storage.getItem(inbox.key), good);
  storage.setItem = write;
  storage.setItem(inbox.key, '{ corrupt');
  await assert.rejects(inbox.save(capture()));
  assert.equal(storage.getItem(inbox.key), '{ corrupt');
});

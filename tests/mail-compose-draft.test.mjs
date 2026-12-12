import assert from 'node:assert/strict';
import test from 'node:test';
import { composeIdentity, MailDraftSlot } from '../web/src/mail-compose-draft.ts';
import { entryVersion } from '../web/src/mail-archive.ts';

const account = {
  address: 'same@example.invalid',
  provider: 'qq',
  createdAt: 'one',
  updatedAt: 'two',
};
const reply = {
  mailbox: 'INBOX',
  uid: 1,
  uidValidity: '22',
  messageId: '<first@example.invalid>',
  to: 'author@example.invalid',
  subject: '合成邮件',
  text: '原文',
};
const base = composeIdentity('server', 'owner', account, reply);
const draft = {
  id: 'composition',
  conversationId: 'discussion',
  to: reply.to,
  subject: '合成回复',
  text: '未发出的回复',
  instruction: '合成要求',
  taskId: 'existing-task',
};

function fixture() {
  const rows = new Map();
  const open = (scope) => ({
    load: async () => structuredClone(rows.get(scope) || {}),
    replace: async (key, expected, next) => {
      const previous = structuredClone(rows.get(scope)?.[key]);
      if (entryVersion(previous) !== expected) return { applied: false, previous };
      if (next) rows.set(scope, { [key]: structuredClone(next) });
      else rows.delete(scope);
      return { applied: true, previous };
    },
    write: async (change) => rows.set(scope, structuredClone(change)),
    clear: async () => {
      rows.delete(scope);
    },
  });
  return { open, rows };
}

test('the exact server, application user, mailbox connection, message and recipient own a draft', () => {
  const keys = [
    base,
    composeIdentity('other', 'owner', account, reply),
    composeIdentity('server', 'member', account, reply),
    composeIdentity('server', 'owner', account, null),
    ...Object.keys(account).map((k) =>
      composeIdentity('server', 'owner', { ...account, [k]: 'other' }, reply),
    ),
    ...Object.keys(reply).map((k) =>
      composeIdentity('server', 'owner', account, { ...reply, [k]: k === 'uid' ? 2 : 'other' }),
    ),
  ];
  assert.ok(keys.every(Boolean));
  assert.equal(new Set(keys).size, keys.length);
  assert.notEqual(
    composeIdentity('server', 'a:b', account, null),
    composeIdentity('server:a', 'b', account, null),
  );
});

test('missing identifying fields never acquire a durable key or a shared fallback slot', async () => {
  for (const key of ['mailbox', 'uid', 'uidValidity', 'messageId', 'to'])
    assert.equal(composeIdentity('server', 'owner', account, { ...reply, [key]: null }), null);
  for (const key of Object.keys(account))
    assert.equal(composeIdentity('server', 'owner', { ...account, [key]: '' }, null), null);
  assert.equal(composeIdentity('server', '', account, null), null);
  assert.equal(composeIdentity('', 'owner', account, null), null);
  const { open, rows } = fixture();
  const slot = new MailDraftSlot(null, open);
  await slot.read();
  await slot.save(draft);
  assert.equal(await slot.read(), draft);
  assert.equal(await new MailDraftSlot(null, open).read(), undefined);
  assert.equal(rows.size, 0);
});

test('only sealed records under opaque names persist and moving one to another scope fails closed', async () => {
  const { open, rows } = fixture();
  const slot = new MailDraftSlot(base, open);
  assert.equal(await slot.read(), undefined);
  await slot.save(draft);
  assert.deepEqual(await new MailDraftSlot(base, open).read(), draft);
  const [[key, value]] = rows;
  assert.match(key, /^compose-v2:[a-f0-9]{64}$/);
  assert.equal(value.draft.value.key.extractable, false);
  assert.deepEqual(Object.keys(value.draft.value).sort(), ['data', 'iv', 'key']);
  const other = new MailDraftSlot(base + '2', () => open(key));
  assert.equal(await other.read(), undefined);
  assert.equal(other.temporary, true);
  await other.save({ ...draft, text: '另一份' });
  assert.deepEqual(await new MailDraftSlot(base, open).read(), draft);
});

test('edits and unknown-send state survive immediate remount; clearing cannot replay an older save', async () => {
  const { open } = fixture();
  const slot = new MailDraftSlot(base, open);
  await slot.read();
  const newer = { ...draft, text: '最新输入', sendUnknown: true };
  const first = slot.save(draft);
  const second = slot.save(newer);
  assert.deepEqual(await new MailDraftSlot(base, open).read(), newer);
  await Promise.all([first, second]);
  void slot.save(draft);
  await slot.save(undefined);
  assert.equal(await new MailDraftSlot(base, open).read(), undefined);
});

test('unavailable and failed storage preserve the current editor without plaintext fallback', async () => {
  for (const open of [
    () => undefined,
    () => ({
      load: async () => {
        throw Error();
      },
    }),
    () => ({
      load: async () => ({}),
      write: async () => {
        throw Error();
      },
    }),
  ]) {
    const slot = new MailDraftSlot(base, open);
    await slot.read();
    await slot.save(draft);
    assert.equal(slot.temporary, true);
    assert.equal(await slot.read(), draft);
  }
});

test('a late send receipt cannot clear a replacement composed in a remounted editor', async () => {
  const { open } = fixture();
  const old = new MailDraftSlot(base, open);
  await old.read();
  await old.save({ ...draft, sendUnknown: true });
  const next = new MailDraftSlot(base, open);
  assert.equal((await next.read()).sendUnknown, true);
  const updated = { ...draft, id: 'another', text: '新的草稿' };
  await next.save(updated);
  await old.clearSent(draft.id);
  assert.deepEqual(await new MailDraftSlot(base, open).read(), updated);
  await next.save({ ...updated, sendUnknown: true });
  await next.clearSent(updated.id);
  assert.equal(await new MailDraftSlot(base, open).read(), undefined);
});

test('stale tabs preserve both versions, recheck decisions and never clear a newer draft', async () => {
  const { open } = fixture();
  const a = new MailDraftSlot(base, open),
    b = new MailDraftSlot(base, open);
  const latest = () => new MailDraftSlot(base, open).read();
  await a.read();
  await a.save(draft);
  await b.read();
  const theirs = { ...draft, text: '新正文' },
    mine = { ...draft, subject: '新标题' };
  await a.save(theirs);
  await b.save(mine);
  assert.deepEqual(await latest(), theirs);
  assert.deepEqual(await b.read(), mine);
  const shown = b.conflict;
  assert.deepEqual(shown.saved, theirs);
  const third = { ...theirs, text: '更新的正文' };
  await a.save(third);
  await b.resolveConflict(shown, 'mine');
  assert.deepEqual(await latest(), third);
  assert.deepEqual(b.conflict.saved, third);
  await b.resolveConflict(shown, 'other');
  assert.deepEqual(await b.read(), mine);
  await b.resolveConflict(b.conflict, 'mine');
  assert.deepEqual(await latest(), mine);
  await a.save(undefined);
  assert.deepEqual(await latest(), mine);
  await a.resolveConflict(a.conflict, 'other');
  assert.deepEqual(await a.read(), mine);
});

test('an unresolved send in another tab cannot be replaced by a stale save', async () => {
  const { open } = fixture();
  const a = new MailDraftSlot(base, open),
    b = new MailDraftSlot(base, open);
  await Promise.all([a.read(), b.read()]);
  await a.save({ ...draft, sendUnknown: true });
  await b.save(draft);
  assert.equal(b.conflict.saved.sendUnknown, true);
  await b.resolveConflict(b.conflict, 'mine');
  assert.equal((await new MailDraftSlot(base, open).read()).sendUnknown, true);
  await a.clearSent(draft.id);
  await b.resolveConflict(b.conflict, 'other');
  assert.equal(b.conflict.saved, undefined);
  await b.resolveConflict(b.conflict, 'mine');
  assert.equal(await new MailDraftSlot(base, open).read(), undefined);
});

test('a blocked draft read never blocks an unrelated editor', { timeout: 2000 }, async () => {
  const { open } = fixture();
  const gate = Promise.withResolvers();
  const slow = new MailDraftSlot(base, () => ({ load: () => gate.promise }));
  const reading = slow.read();
  assert.equal(await new MailDraftSlot(base + '2', open).read(), undefined);
  gate.resolve({});
  assert.equal(await reading, undefined);
});

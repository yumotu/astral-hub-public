import test from 'node:test';
import assert from 'node:assert/strict';
import { createConversationPreparationJournal } from '../shared/conversation-preparation.mjs';
const id = '11111111-1111-4111-8111-111111111111',
  nativeId = '22222222-2222-4222-8222-222222222222';
const target = {
  origin: 'remote',
  projectId: 'work',
  connectionId: 'remote-a',
  projectName: '合成项目',
};
const storage = () => {
  const values = new Map();
  return { getItem: (k) => values.get(k) || null, setItem: (k, v) => values.set(k, v) };
};
test('prepare accepts a first message before create resolves and claims exactly once after readiness', () => {
  const j = createConversationPreparationJournal(storage(), 'scope');
  j.begin(id, target);
  j.draft(id, '首条消息');
  j.queue(id, '首条消息', nativeId);
  assert.equal(j.claim(id), null);
  j.resolve(id, { origin: 'remote', nativeId });
  const handoff = j.claim(id);
  assert.equal(handoff.message.id, nativeId);
  assert.equal(handoff.message.text, '首条消息');
  assert.equal(j.claim(id), null);
});
test('reopen never retries unknown creates or repeats a handed message, account scopes are isolated', () => {
  const s = storage(),
    j = createConversationPreparationJournal(s, 'a');
  j.begin(id, target);
  j.queue(id, '待发送');
  const restored = createConversationPreparationJournal(s, 'a');
  assert.equal(restored.list()[0].state, 'unknown');
  assert.equal(restored.claim(id), null);
  assert.deepEqual(createConversationPreparationJournal(s, 'b').list(), []);
  restored.resolve(id, { origin: 'remote', nativeId });
  assert.equal(restored.claim(id), null);
  restored.resume(id);
  restored.claim(id);
  const after = createConversationPreparationJournal(s, 'a');
  after.resolve(id, { origin: 'remote', nativeId });
  assert.equal(after.claim(id), null);
  assert.equal(after.list()[0].state, 'handed');
});
test('failed preparation retains full queued text and subsequent draft for explicit recovery', () => {
  const j = createConversationPreparationJournal(storage(), 'a');
  j.begin(id, target);
  j.queue(id, '首条\n正文');
  j.draft(id, '补充');
  j.fail(id, '网络中断');
  assert.equal(j.list()[0].message.text, '首条\n正文');
  j.edit(id);
  assert.equal(j.list()[0].draft, '首条\n正文\n\n补充');
  assert.equal(j.list()[0].message, undefined);
});
test('storage failure does not claim intent and cached target permissions are never accepted', () => {
  const s = storage(),
    j = createConversationPreparationJournal(s, 'a');
  j.begin(id, { ...target, allowExecute: true, authorization: 'secret' });
  j.queue(id, '内容');
  j.resolve(id, { origin: 'remote', nativeId });
  assert.equal(j.list()[0].target.allowExecute, undefined);
  assert.equal(j.list()[0].target.authorization, undefined);
  s.setItem = () => {
    throw Error('quota');
  };
  assert.throws(() => j.claim(id), /quota/);
  assert.equal(j.list()[0].state, 'ready');
});
test('restored ready intent needs explicit continuation even after fresh catalogue reconciliation', () => {
  const s = storage(),
    j = createConversationPreparationJournal(s, 'a');
  j.begin(id, target);
  j.queue(id, '明确发送', nativeId);
  j.resolve(id, { origin: 'remote', nativeId });
  const reopen = createConversationPreparationJournal(s, 'a');
  reopen.resolve(id, { origin: 'remote', nativeId, runtime: { permissions: 'not copied' } });
  assert.equal(reopen.claim(id), null);
  assert.equal(reopen.list()[0].native.runtime, undefined);
  reopen.resume(id);
  assert.equal(reopen.claim(id).message.id, nativeId);
  assert.equal(reopen.claim(id), null);
});
test('native-specific message limits reject before consuming drafts', () => {
  const j = createConversationPreparationJournal(storage(), 'a');
  j.begin(id, { origin: 'server', projectId: 'work' });
  j.draft(id, 'x'.repeat(8001));
  assert.throws(() => j.queue(id, 'x'.repeat(8001)), /8000/);
  assert.equal(j.list()[0].draft.length, 8001);
  assert.equal(j.list()[0].message, undefined);
  const remote = createConversationPreparationJournal(storage(), 'b');
  remote.begin(id, target);
  remote.queue(id, '长'.repeat(64000));
  assert.equal(remote.list()[0].message.text.length, 64000);
});
test('a failed draft persistence keeps the newest typed text in memory', () => {
  const s = storage(),
    j = createConversationPreparationJournal(s, 'a');
  j.begin(id, target);
  s.setItem = () => {
    throw Error('quota');
  };
  assert.throws(() => j.draft(id, '不能丢失的新输入'), /quota/);
  assert.equal(j.list()[0].draft, '不能丢失的新输入');
});
test('failed cleanup retains handed intent and cannot create a second submission', () => {
  const s = storage(),
    j = createConversationPreparationJournal(s, 'a');
  j.begin(id, target);
  j.queue(id, '已交接');
  j.resolve(id, { origin: 'remote', nativeId });
  j.claim(id);
  const write = s.setItem;
  s.setItem = (key, value) => {
    if (value === '[]') throw Error('quota');
    write(key, value);
  };
  assert.throws(() => j.remove(id), /quota/);
  assert.equal(j.claim(id), null);
  assert.equal(j.list()[0].message.text, '已交接');
});

test('editing an oversized combined draft preserves both messages instead of truncating', () => {
  const j = createConversationPreparationJournal(storage(), 'a');
  j.begin(id, { origin: 'server', projectId: 'work' });
  j.queue(id, 'a'.repeat(7999));
  j.draft(id, '补充内容');
  assert.throws(() => j.edit(id), /太长/);
  assert.equal(j.list()[0].message.text.length, 7999);
  assert.equal(j.list()[0].draft, '补充内容');
});

test('failed claim exposes recoverable intent and requires explicit retry after storage returns', () => {
  const s = storage(),
    j = createConversationPreparationJournal(s, 'a');
  j.begin(id, target);
  j.queue(id, '尚未发出的消息', nativeId);
  j.resolve(id, { origin: 'remote', nativeId });
  const write = s.setItem;
  s.setItem = () => {
    throw Error('quota');
  };
  assert.throws(() => j.claim(id), /quota/);
  assert.equal(j.list()[0].resumeRequired, true);
  assert.match(j.list()[0].error, /消息尚未发送/);
  s.setItem = write;
  assert.equal(j.claim(id), null);
  j.resume(id);
  assert.equal(j.claim(id).message.id, nativeId);
  assert.equal(j.claim(id), null);
});
test('discarding local drafts releases the forty-entry cap without recreating them on reopen', () => {
  const s = storage(),
    j = createConversationPreparationJournal(s, 'a');
  const ids = Array.from({ length: 40 }, () => crypto.randomUUID());
  for (const value of ids) {
    j.begin(value, target);
    j.fail(value, '暂未连接');
  }
  assert.throws(() => j.begin(id, target), /较多/);
  j.remove(ids[0]);
  j.begin(id, target);
  assert.equal(j.list().length, 40);
  const restored = createConversationPreparationJournal(s, 'a');
  assert.equal(
    restored.list().some((v) => v.id === ids[0]),
    false,
  );
  assert.equal(restored.list().filter((v) => v.id === id).length, 1);
});

test('text brought in from outside keeps its notice with the draft, across edits and a reopen', () => {
  const s = storage(),
    j = createConversationPreparationJournal(s, 'a'),
    server = { origin: 'server', projectId: null },
    share = { source: 'share', truncated: false };
  j.begin(id, server);
  j.bring(id, { text: '分享的文字', notice: share });
  assert.equal(j.list()[0].draft, '分享的文字');
  assert.deepEqual(j.list()[0].notice, share);
  // Text that was there before stays above; the notice names the text brought in last.
  j.draft(id, '先写的一句');
  j.bring(id, { text: '划词的文字', notice: { source: 'selection', truncated: false } });
  assert.equal(j.list()[0].draft, '先写的一句\n\n划词的文字');
  assert.deepEqual(j.list()[0].notice, { source: 'selection', truncated: false });
  // 清空 removes the text and the notice together.
  j.bring(id, { text: '', notice: share });
  assert.equal(j.list()[0].draft, '');
  assert.equal(j.list()[0].notice, undefined);
  // Too long for the composer: cut and said so.
  j.bring(id, { text: '长'.repeat(9000), notice: share });
  assert.equal(j.list()[0].draft.length, 8000);
  assert.deepEqual(j.list()[0].notice, { source: 'share', truncated: true });
  // The handoff to the composer carries the notice.
  j.resolve(id, { origin: 'server', nativeId });
  assert.deepEqual(j.claim(id).notice, { source: 'share', truncated: true });
  assert.throws(() => j.bring(nativeId, { text: '文字', notice: share }), /准备中的对话不存在/);
  assert.throws(() =>
    j.bring(id, { text: '文字', notice: { source: 'clipboard', truncated: false } }),
  );
});

test('a reopened preparation still shows which text was brought in', () => {
  const s = storage();
  const first = createConversationPreparationJournal(s, 'a');
  first.begin(id, { origin: 'server', projectId: null });
  first.bring(id, { text: '重启前分享的文字', notice: { source: 'link', truncated: false } });
  const reopened = createConversationPreparationJournal(s, 'a');
  assert.equal(reopened.list()[0].state, 'unknown');
  assert.equal(reopened.list()[0].draft, '重启前分享的文字');
  assert.deepEqual(reopened.list()[0].notice, { source: 'link', truncated: false });
});

test('two shares to the same workspace keep separate intent, draft and retry identities', () => {
  const disk = storage();
  const journal = createConversationPreparationJournal(disk, 'owner');
  const first = { text: '第一份', notice: { source: 'share', truncated: false } };
  const next = { text: '> 第二份\n\n', notice: { source: 'selection', truncated: true } };
  journal.begin(id, target, first);
  journal.begin(nativeId, target, next);
  journal.draft(id, '第一份 · 已编辑');
  journal.begin(id, target, first);
  const recovered = createConversationPreparationJournal(disk, 'owner').list();
  assert.deepEqual(recovered.map((entry) => [entry.id, entry.draft, entry.notice]), [
    [id, '第一份 · 已编辑', first.notice],
    [nativeId, next.text, next.notice],
  ]);
  assert.ok(recovered.every((entry) => entry.resumeRequired && !entry.message));
  assert.equal(createConversationPreparationJournal(disk, 'other').list().length, 0);
});

test('a failed initial share write never leaves an empty preparation behind', () => {
  const journal = createConversationPreparationJournal({
    getItem: () => null,
    setItem: () => { throw Error('full'); },
  }, 'owner');
  assert.throws(() => journal.begin(id, target, { text: '保留正文' }), /full/);
  assert.deepEqual(journal.list(), []);
});

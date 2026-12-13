import assert from 'node:assert/strict';
import test from 'node:test';
import {
  bindConversation, expectAttachments, paDelivery,
  clearSnapshot, confirmDelegation, conversationKey, delegateKey, editDraft, moveDraft, settleSubmissions,
} from '../web/src/pa-unsent-drafts.ts';

const workspace = () => ({ entries: new Map() });
const chat = conversationKey('A');
const next = conversationKey('B');
const pi = delegateKey('Pi', '');

test('PA shows which messages are blocked and only accepts receipts for the selected conversation', () => {
  const rows = ['a','b','c','d'].map((id,i) => ({
    payload: {id,conversationId: id === 'd' ? 'another' : 'current'},
    status: ['unknown','queued','queued','unknown'][i],
  }));
  const [a,b,c] = rows;
  const waiting = paDelivery(rows,'current',[],[{id:'a',conversationId:'another'}]);
  assert.deepEqual(waiting.pending, [a,b,c]);
  assert.deepEqual([...waiting.blocked], ['b','c']);
  assert.deepEqual(waiting.observed, []);
  const restored = paDelivery(rows,'current',[{id:'a'},{id:'d'}],[{id:'a',conversationId:'current'}]);
  assert.deepEqual(restored.observed, ['a']);
  assert.deepEqual(restored.pending, [b,c]);
  assert.equal(restored.blocked.size, 0);
  assert.deepEqual(paDelivery(rows,undefined,[{id:'a'}],[]).observed, []);
  assert.deepEqual(paDelivery(rows,'current',[],[{id:'a',conversationId:'current'}]).observed, ['a']);
});

test('file-only drafts and unconfirmed creates stay in one workspace and move to the confirmed conversation', () => {
  const store = workspace();
  const source = conversationKey('');
  store.pendingConversation = 'A';
  expectAttachments(store, source, 2);
  editDraft(store, source, '');
  assert.deepEqual([...store.attachmentCounts], [[source, 2]]);
  assert.equal(workspace().attachmentCounts, undefined);
  assert.equal(bindConversation(store, 'B'), false);
  assert.equal(store.pendingConversation, 'A');
  assert.equal(bindConversation(store, 'A'), true);
  assert.equal(store.pendingConversation, undefined);
  assert.deepEqual([...store.attachmentCounts], [[chat, 2]]);
  expectAttachments(store, chat, 0);
  assert.equal(store.attachmentCounts.size, 0);
});

test('late creation receipts never consume another draft or overwrite an existing destination', () => {
  const store = workspace();
  const source = conversationKey('');
  store.pendingConversation = 'A';
  const old = editDraft(store, source, '原稿');
  const fresh = editDraft(store, source, '续写');
  expectAttachments(store, source, 1);
  assert.equal(bindConversation(store, 'A', old), false);
  const existing = editDraft(store, chat, '已有草稿');
  assert.equal(bindConversation(store, 'A', fresh), false);
  assert.equal(store.entries.get(chat), existing);
  clearSnapshot(store, existing);
  expectAttachments(store, chat, 2);
  assert.equal(bindConversation(store, 'A', fresh), false);
  expectAttachments(store, chat, 0);
  assert.equal(bindConversation(store, 'A', fresh), true);
  assert.equal(store.entries.get(chat), fresh);
  assert.equal(store.attachmentCounts.get(chat), 1);
  assert.equal(bindConversation(store, 'A', fresh), false);
});

test('workspaces and conversation, executor and remote project targets have distinct drafts', () => {
  const one = workspace();
  const keys = [chat, next, conversationKey(''), pi, delegateKey('DPH', ''),
    delegateKey('Remote', 'a:b'), delegateKey('Remote', 'b:a')];
  for (const key of keys) editDraft(one, key, '  文本\n' + key);
  for (const key of keys) assert.equal(one.entries.get(key).text, '  文本\n' + key);
  assert.equal(one.entries.size, keys.length);
  assert.equal(workspace().entries.get(chat), undefined);
});

test('whitespace and all recognized authorization variants evict the previous saved text', () => {
  const store = workspace();
  for (const text of [' ', ' \n\t', '', '授权', '同意授权 ３０ 分钟！', '授权永久', '收回授权', '撤销授权', '取消授权']) {
    editDraft(store, chat, '原来的内容');
    assert.equal(editDraft(store, chat, text).text, text);
    assert.equal(store.entries.has(chat), false);
  }
  editDraft(store, chat, '解释授权的区别');
  assert.equal(store.entries.size, 1);
});

test('late success cannot clear a newer edit, even with the same text', () => {
  const store = workspace();
  const sent = editDraft(store, pi, '相同');
  sent.delegation = 'old';
  const edit = editDraft(store, pi, '相同');
  const other = editDraft(store, chat, '相同');
  assert.equal(confirmDelegation(store, 'old'), undefined);
  assert.equal(clearSnapshot(store, sent), false);
  assert.equal(store.entries.get(pi), edit);
  edit.delegation = 'new';
  assert.equal(confirmDelegation(store, 'new'), edit);
  assert.equal(store.entries.get(chat), other);
});

test('first send promotes only the original new-conversation draft, never overwrites another', () => {
  const store = workspace();
  const draft = editDraft(store, conversationKey(''), '正文');
  moveDraft(store, draft, chat);
  assert.equal(store.entries.has(conversationKey('')), false);
  assert.equal(store.entries.get(chat), draft);
  const newer = editDraft(store, next, '另一份');
  moveDraft(store, draft, next);
  assert.equal(store.entries.get(next), newer);
  assert.equal(clearSnapshot(store, draft), true);
  assert.equal(store.entries.get(next), newer);
});

test('outbox failures retain text, accepted or observed receipts clear only the matching attempt', () => {
  const store = workspace();
  const draft = editDraft(store, chat, '原文');
  draft.submission = 'send';
  for (const status of ['queued', 'sending', 'rejected', 'unknown']) {
    settleSubmissions(store, [{ payload: { id: 'send' }, status }]);
    assert.equal(store.entries.get(chat), draft);
  }
  const edit = editDraft(store, chat, '原文');
  settleSubmissions(store, [{ payload: { id: 'send' }, status: 'accepted' }]);
  assert.equal(store.entries.get(chat), edit);
  edit.submission = 'next';
  settleSubmissions(store, [{ payload: { id: 'next' }, status: 'accepted' }]);
  assert.equal(store.entries.size, 0);
  editDraft(store, next, '已观察到').submission = 'confirmed';
  settleSubmissions(store, []);
  assert.equal(store.entries.size, 0);
});

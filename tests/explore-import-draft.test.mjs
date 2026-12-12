import test from 'node:test';
import assert from 'node:assert/strict';
import { createImportWorkspace } from '../web/src/explore/import-draft.ts';

test('only complete text is offered, with a Unicode title and unchanged source', () => {
  const box = createImportWorkspace();
  const initial = box.read();
  for (const value of [
    { text: ' \n', truncated: false },
    { text: 'partial', truncated: true },
  ])
    assert.equal(box.offer(value), false);
  assert.equal(box.read(), initial);
  const text = '  ' + '星'.repeat(119) + '𠮷余下的原文\r\nhttps://example.invalid/原文  ';
  assert.ok(box.offer({ text, truncated: false }));
  assert.deepEqual(box.read().draft, { title: '星'.repeat(119) + '𠮷', text, fromInbox: true });
  assert.equal(box.read().requested, true);
  box.opened();
  assert.equal(box.read().requested, false);
  box.edit((d) => ({ ...d, title: '自己改的标题' }));
  box.offer({ text, truncated: false });
  assert.equal(box.read().incoming, undefined);
  assert.equal(box.read().draft.title, '自己改的标题');
});

test('competing capture never replaces a draft or inherits its source without a choice', () => {
  const box = createImportWorkspace();
  const previous = { title: '原稿', text: '第一段', sourceId: 'source' };
  box.edit(() => previous);
  const next = { text: '第二段\n正文', truncated: false };
  box.offer(next);
  box.opened();
  assert.equal(box.read().draft, previous);
  assert.equal(box.read().incoming.title, '第二段');
  box.resolve(false);
  assert.equal(box.read().draft, previous);
  assert.equal(box.read().incoming, undefined);
  box.offer(next);
  box.resolve(true);
  assert.deepEqual(box.read().draft, { title: '第二段', text: next.text, fromInbox: true });
  assert.equal(box.read().incoming, undefined);
  box.imported(previous);
  assert.equal(box.read().draft.text, next.text);
  box.imported(box.read().draft);
  assert.equal(box.read().draft.text, '');
});

test('workspace separation includes in-memory request keys and editor subscriptions', () => {
  const a = createImportWorkspace();
  const b = createImportWorkspace();
  let calls = 0;
  const stop = a.subscribe(() => calls++);
  a.receipts.set('request', 'local');
  a.offer({ text: '合成原文', truncated: false });
  stop();
  a.opened();
  assert.equal(calls, 1);
  assert.equal(b.read().draft.text, '');
  assert.equal(b.receipts.size, 0);
  assert.equal(b.read().requested, false);
});

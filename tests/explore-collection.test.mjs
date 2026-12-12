import test from 'node:test';
import assert from 'node:assert/strict';
import {
  collectionMarkdown,
  CollectionConflict,
  suggestedInsight,
  syncInsight,
} from '../web/src/explore/collection.ts';
import { locateQuote } from '../web/src/explore/explore-types.ts';

const root = {
  id: 'root',
  relation: 'root',
  title: '资料',
  importText: '开头\n' + '长'.repeat(23980) + '\n```\n末尾',
  messages: [],
};
const child = {
  id: 'child',
  relation: 'child',
  title: '细节',
  sourceConversationId: 'root',
  anchor: '末尾',
  messages: [
    { role: 'user', text: '为什么' },
    { role: 'assistant', text: '合成回复' },
  ],
};
const highlights = [
  { conversationId: 'root', quote: '长文摘录' },
  { conversationId: 'other', quote: '未选内容' },
];

test('structured Markdown preserves exact source, references, code fences and only checked notes', () => {
  const full = collectionMarkdown([root, child], highlights);
  assert.ok(full.includes(root.importText));
  assert.ok(full.includes('````text'));
  assert.match(full, /## 2. 细节[\s\S]*来源 #1[\s\S]*引用[\s\S]*提问[\s\S]*回答/);
  assert.ok(full.includes('长文摘录'));
  assert.ok(!full.includes('未选内容'));
  assert.doesNotMatch(collectionMarkdown([child], highlights), /长文摘录|开头/);
  assert.equal(suggestedInsight([root, child], highlights), '长文摘录\n\n合成回复');
  assert.equal(suggestedInsight([root], []), root.importText);
});

test('legacy references require an unambiguous hit and offsets use visible UTF-16 text', () => {
  const card = {
    ...root,
    importText: '𠀀[[术语]]\n术语',
    messages: [{ id: 'm', role: 'user', text: '[[术语]]' }],
  };
  assert.equal(locateQuote(card, { text: '术语' }), undefined);
  assert.equal(locateQuote(card, { text: '术语', sourceOffset: 5 }).sourceOffset, 5);
  assert.equal(locateQuote(card, { text: '术语', sourceOffset: 4 }), undefined);
  assert.equal(locateQuote(card, { text: '[[术语]]', messageId: 'm' }).sourceOffset, 0);
  assert.equal(locateQuote(card, { text: '术语', messageId: 'missing' }), undefined);
});

test('sync bounds, mismatched replies, ambiguous memory commits and explicit lesson regeneration', async () => {
  let saved;
  const first = await syncInsight(
    async (path, memory) => {
      assert.equal(path, '/memory');
      saved = memory;
      return { memory };
    },
    'memory',
    [root, child],
    '𠀀'.repeat(1000),
  );
  assert.ok(saved.key.length <= 100);
  const repeated = await syncInsight(
    async (path, memory) => {
      if (memory) {
        assert.deepEqual(memory, saved);
        throw new CollectionConflict();
      }
      assert.equal(path, '/memory/' + saved.id);
      return { memory: saved };
    },
    'memory',
    [child, root],
    saved.content,
  );
  assert.deepEqual(first, repeated);
  await assert.rejects(
    syncInsight(async () => ({ memory: saved }), 'memory', [root], '不同洞见'),
    /不一致/,
  );
  await assert.rejects(
    syncInsight(async () => ({ lesson: {} }), 'lesson', [root], '有效主题'),
    /不一致/,
  );
  for (const [dest, value] of [
    ['memory', ' '],
    ['memory', saved.content + 'x'],
    ['lesson', '一'],
    ['lesson', 'x'.repeat(2001)],
  ]) {
    await assert.rejects(
      syncInsight(() => assert.fail('unexpected request'), dest, [root], value),
      /长度/,
    );
  }
  const submit = async (path, input) => ({ lesson: { ...input, status: 'generating' } });
  const initial = await syncInsight(submit, 'lesson', [root], '复习主题');
  const retry = await syncInsight(submit, 'lesson', [root], '复习主题');
  assert.deepEqual(initial, retry);
  const regenerate = await syncInsight(submit, 'lesson', [root], '复习主题', initial.id);
  assert.notEqual(initial.id, regenerate.id);
});

test('a conflicting memory can only yield a saved receipt after checking the exact record', async () => {
  for (const patch of [
    { id: 'wrong' },
    { kind: 'fact' },
    { content: 'stale' },
    { key: 'same title' },
  ]) {
    const paths = [];
    let posted;
    await assert.rejects(
      syncInsight(
        async (path, body) => {
          paths.push(path);
          if (body) {
            posted = body;
            throw new CollectionConflict();
          }
          return { memory: { ...posted, ...patch } };
        },
        'memory',
        [root],
        '相同标题的另一条洞见',
      ),
      /不一致/,
    );
    assert.deepEqual(paths, ['/memory', '/memory/' + posted.id]);
  }
});

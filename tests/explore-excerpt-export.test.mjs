import assert from 'node:assert/strict';
import test from 'node:test';
import { collectionMarkdown, prepareCollectionExport } from '../web/src/explore/collection.ts';

const card = (id) => ({
  id,
  title: '正文自动生成的标题',
  relation: 'child',
  sourceConversationId: 'parent',
  anchor: '私有锚点',
  importText: '私有导入文本',
  messages: [
    { role: 'user', text: '私有继承提问' },
    { role: 'assistant', text: '私有回答' },
  ],
});
const cards = [card('one'), card('empty'), card('two')];
const item = (conversationId, quote, status = 'pending') => ({
  conversationId,
  quote,
  status,
  sourceOffset: 42,
  id: '隐藏摘录标识',
  messageId: '隐藏消息标识',
  createdAt: '隐藏时间',
});
const highlights = [
  item('two', '乙'),
  item('one', '甲'),
  item('other', '未选中的内容'),
  item('one', '甲', 'digested'),
  item('two', '甲'),
];

test('excerpt export emits only numbered, nonempty groups in tree order, including repeated and digested quotes', () => {
  const plan = prepareCollectionExport(cards, highlights, true);
  assert.equal(plan.filename, '探索摘录.md');
  assert.equal(plan.excerptCount, 4);
  assert.equal(plan.cardCount, 2);
  const a = '```text\n甲\n```',
    b = '```text\n乙\n```';
  assert.equal(
    plan.markdown(),
    ['# 探索摘录', '## 卡片 1', a, a, '## 卡片 2', b, a].join('\n\n') + '\n',
  );
  const one = prepareCollectionExport([cards[2]], highlights, true);
  assert.equal(one.markdown(), ['# 探索摘录', '## 卡片 1', b, a].join('\n\n') + '\n');
});

test('empty selection and absent excerpts never fall back to card or conversation content', () => {
  for (const selected of [[], [cards[1]]]) {
    const plan = prepareCollectionExport(
      selected,
      [...highlights, item('empty', ' \r\n'), item('empty', null)],
      true,
    );
    assert.equal(plan.cardCount, 0);
    assert.equal(plan.excerptCount, 0);
    assert.equal(plan.markdown(), '');
  }
});

test('excerpt mode never reads titles, inherited messages, unselected quotes or metadata', () => {
  const hidden = () => {
    throw new Error('unexpected private field read');
  };
  const source = {
    id: '__proto__',
    get title() {
      return hidden();
    },
    get messages() {
      return hidden();
    },
    get importText() {
      return hidden();
    },
    get anchor() {
      return hidden();
    },
  };
  const plan = prepareCollectionExport(
    [source],
    [
      {
        conversationId: 'other',
        get quote() {
          return hidden();
        },
      },
      {
        conversationId: source.id,
        quote: '唯一摘录',
        get messageId() {
          return hidden();
        },
      },
    ],
    true,
  );
  assert.equal(plan.markdown(), '# 探索摘录\n\n## 卡片 1\n\n```text\n唯一摘录\n```\n');
});

test('arbitrary embedded fences, HTML, CRLF, spaces and a 24000-character excerpt are preserved', () => {
  const prefix = ' \t\r\n```\n# 假标题\n' + '`'.repeat(70) + '\r\n<script>1</script>\n𠀀';
  const quote = prefix + '字'.repeat(24000 - Array.from(prefix).length - 2) + '  ';
  const fence = '`'.repeat(71);
  const plan = prepareCollectionExport(cards, [item('one', quote)], true);
  assert.equal(
    plan.markdown(),
    '# 探索摘录\n\n## 卡片 1\n\n' + fence + 'text\n' + quote + '\n' + fence + '\n',
  );
});

test('full export remains byte-identical and materializes only when requested, once per plan', () => {
  let reads = 0;
  const selected = [
    {
      ...cards[0],
      get messages() {
        reads++;
        return cards[0].messages;
      },
    },
  ];
  const full = prepareCollectionExport(selected, highlights, false);
  assert.equal(reads, 0);
  assert.equal(full.filename, '探索笔记.md');
  const expected = collectionMarkdown([cards[0]], highlights);
  assert.equal(full.markdown(), expected);
  assert.equal(full.markdown(), expected);
  assert.equal(reads, 1);
  assert.equal(prepareCollectionExport([], highlights, false).markdown(), '');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { FIND_LIMIT, findEntries, findRecords } from '../web/src/explore/local-find.ts';
import { locateQuote } from '../web/src/explore/explore-types.ts';

const source = {
  id: 'root',
  title: '海边资料',
  relation: 'root',
  anchor: null,
  importText: '𠀀[[潮位]]与温度\nR&D <b> [a+b]?\n重复。重复。',
  messages: [
    { role: 'user', id: 'question', text: '用户写下[[符号]]' },
    { role: 'assistant', id: 'old', text: '前一条解释' },
    { role: 'assistant', id: 'new', text: '𠀀[[术语]]：新解释。' },
  ],
};
const cards = [
  source,
  ...['甲', '乙'].map((id) => ({
    id,
    title: '重复标题',
    relation: 'child',
    messages: [],
    anchor: id + '测量',
  })),
];
const tree = findEntries(cards, [], 'tree');

test('empty and oversized input leave no stale hits, equal titles retain both card identities', () => {
  assert.deepEqual(
    findRecords(tree, ' 重复标题 ').map((row) => [row.cardId, row.context.after]),
    [
      ['甲', '甲测量'],
      ['乙', '乙测量'],
    ],
  );
  const [anchor] = findRecords(tree, '乙测量');
  assert.equal(anchor.cardId, '乙');
  assert.equal(anchor.label, '引用');
  assert.equal(anchor.jump, undefined);
  for (const query of ['', '  ', '\t', '未命中', '长'.repeat(FIND_LIMIT + 1)])
    assert.deepEqual(findRecords(tree, query), []);
  assert.deepEqual(findRecords(findEntries([], [], 'tree'), '重复标题'), []);
  const longTerm = '𠀀'.repeat(FIND_LIMIT);
  const longCard = findEntries([{ ...source, importText: longTerm + '𠀀' }], [], 'tree');
  assert.equal(findRecords(longCard, longTerm).length, 1);
  assert.equal(findRecords(longCard, longTerm + '𠀀').length, 0);
});

test('literal metacharacters, Unicode case and rendered offsets agree with the real jump resolver', () => {
  for (const [term, text, offset, messageId] of [
    ['潮位与温度', '潮位与温度', 2, null],
    ['r&d <b> [A+b]?', 'R&D <b> [a+b]?', '𠀀潮位与温度\n'.length, null],
    ['[[符号]]', '[[符号]]', '用户写下'.length, 'question'],
    ['解释', '解释', '𠀀术语：新'.length, 'new'],
    ['前一条', '前一条', 0, 'old'],
  ]) {
    const [hit] = findRecords(tree, term);
    assert.deepEqual(hit.jump, { quote: text, sourceOffset: offset, messageId });
    assert.equal(hit.context.match, text);
    assert.equal(
      locateQuote(source, { text, messageId: messageId ?? undefined, sourceOffset: offset }).text,
      text,
    );
  }
  const literal = '.*+?^$' + '{}()|[]\\';
  const rows = findEntries([{ ...source, title: literal }], [], 'tree');
  assert.equal(findRecords(rows, literal)[0].title.match, literal);
  assert.equal(findRecords(tree, '.*').length, 0);
});

test('pending and digested excerpts keep the original occurrence, owner and order', () => {
  const quote = '重复';
  const highlights = [0, 3].map((n, i) => ({
    id: 'note-' + i,
    conversationId: source.id,
    messageId: null,
    sourceOffset: '𠀀潮位与温度\nR&D <b> [a+b]?\n'.length + n,
    quote,
    status: i ? 'digested' : 'pending',
    createdAt: '2026-12-0' + (i + 1),
  }));
  const entries = findEntries(cards, highlights, 'digest');
  for (const term of ['海边', '重复']) {
    const results = findRecords(entries, term);
    assert.deepEqual(
      results.map((r) => r.key),
      ['note-1', 'note-0'],
    );
    assert.equal(results[0].jump, highlights[1]);
    assert.equal(results[0].kind, '已消化');
    assert.equal(results[1].kind, '待消化');
    for (const { jump } of results) assert.ok(locateQuote(source, { ...jump, text: jump.quote }));
  }
  const repeated = findRecords(entries, quote);
  assert.ok(repeated[0].context.before.endsWith('重复。'));
  assert.ok(!repeated[1].context.before.endsWith('重复。'));
  const stale = findEntries(cards, [{ ...highlights[0], sourceOffset: 0 }], 'digest');
  assert.equal(findRecords(stale, quote)[0].context.before, '');
  assert.equal(highlights[0].id, 'note-0');
  assert.equal(findRecords(entries, '潮位').length, 0);
  const [orphan] = findRecords(findEntries([], highlights, 'digest'), quote);
  assert.equal(orphan.unavailable, true);
  assert.equal(orphan.cardId, source.id);
});

test('long sources return bounded Unicode snippets and at most one hit per record', () => {
  const prefix = '水'.repeat(20000) + '𠀀' + '字'.repeat(13);
  const raw = prefix + '目标' + '字'.repeat(21) + '𠀀' + '水'.repeat(2000) + '目标';
  const records = Array.from({ length: 96 }, (_, i) => ({
    ...source,
    id: String(i),
    importText: raw,
  }));
  const hits = findRecords(findEntries(records, [], 'tree'), '目标');
  assert.equal(hits.length, records.length);
  for (const hit of hits) {
    assert.equal(hit.jump.sourceOffset, prefix.length);
    const { before, after } = hit.context;
    assert.ok(before.isWellFormed() && after.isWellFormed());
    assert.ok(before.startsWith('…𠀀') && after.endsWith('𠀀…'));
    assert.ok(before.length + after.length < 45);
  }
});

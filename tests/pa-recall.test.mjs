import assert from 'node:assert/strict';
import test from 'node:test';
import { findRecall } from '../web/src/pa-recall.ts';

const items = [
  { id: 'hidden-key', title: '新星轨', reason: '实验 ＰＩ [a.*]', body: '仅原文可见' },
  { id: 'second', title: 'PI', reason: '星轨 进度' },
  { id: 'third', title: '另一条记录', reason: '进度 Ｐｉ' },
];

test('回忆查找对已显示的标题和摘要跨字段匹配，保留投影顺序', () => {
  assert.deepEqual(findRecall(items, 'pi　星轨 pi'), items.slice(0, 2));
  assert.deepEqual(findRecall(items, ' 进度\tＰＩ '), items.slice(1));
  assert.equal(findRecall(items, '　 \n '), items);
  assert.deepEqual(findRecall([], '星轨'), []);
});

test('回忆查找按字面匹配符号，不搜索来源 ID 或原始正文', () => {
  assert.deepEqual(findRecall(items, 'PI　星轨 [a.*]'), [items[0]]);
  for (const query of ['^新', 'hidden-key', '仅原文可见', '星轨 .*进度']) {
    assert.deepEqual(findRecall(items, query), []);
  }
});

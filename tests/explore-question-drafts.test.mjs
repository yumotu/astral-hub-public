import assert from 'node:assert/strict';
import test from 'node:test';
import { editQuestion, pruneQuestions } from '../web/src/explore/question-drafts.ts';

test('questions are kept verbatim per card and per workspace, including intermediate long edits', () => {
  const workspace = new Map();
  const other = new Map();
  const text = '   一行\n二行  ' + '字'.repeat(8001);
  editQuestion(workspace, 'same-id', text, false);
  editQuestion(workspace, 'another', '另一张卡', false);
  editQuestion(other, 'same-id', '其他会话', false);
  assert.equal(workspace.get('same-id'), text);
  editQuestion(workspace, 'same-id', '', false);
  assert.deepEqual([...workspace], [['another', '另一张卡']]);
  assert.equal(other.get('same-id'), '其他会话');
  editQuestion(workspace, 'another', ' \n ', false);
  assert.equal(workspace.size, 0);
});

test('an edit during a pending send is independent, undoing it cannot re-arm a retry', () => {
  const drafts = new Map();
  const attempted = '刚刚提交';
  editQuestion(drafts, 'card', '另一问题', false, attempted);
  assert.equal(drafts.get('card'), '另一问题');
  editQuestion(drafts, 'card', attempted, false, attempted);
  assert.equal(drafts.has('card'), false);
  editQuestion(drafts, 'card', '仅本页使用', true);
  assert.equal(drafts.size, 0);
  editQuestion(drafts, 'card', '普通问题', false);
  editQuestion(drafts, 'card', '切换模型后改写', true);
  assert.equal(drafts.size, 0);
});

test('confirmed removal prunes the exact ID and revocation forgets all cards', () => {
  const drafts = new Map([
    ['a', '相同问题'],
    ['b', '相同问题'],
  ]);
  pruneQuestions(drafts, new Set(['b']));
  pruneQuestions(drafts, new Set(['b', 'a']));
  assert.deepEqual([...drafts], [['b', '相同问题']]);
  pruneQuestions(drafts, new Set());
  assert.equal(drafts.size, 0);
});

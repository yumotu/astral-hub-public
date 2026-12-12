import assert from 'node:assert/strict';
import test from 'node:test';
import { unified } from 'unified';
import markdown from 'remark-parse';
import gfm from 'remark-gfm';
import math from 'remark-math';
import { practiceMarkdown, practiceQuestions } from '../web/src/learning-practice-sheet.ts';

const row = (id, prompt = '同名题干', options, revision = 1) => ({
  lessonId: 'private-course-' + id, questionId: 'private-question', title: '同名课程',
  resolved: false, owner: 'private-owner', wrongCount: 9831, draft: 'private-draft',
  question: { prompt, kind: options ? 'choice' : 'short', options, revision, referenceAnswer: 'private-reference',
    explanation: 'private-explanation', correctIndex: 1, hint: 'private-hint', rubric: ['private-rubric'] },
  lastAttempt: { questionRevision: revision, answer: 'private-answer', feedback: 'private-feedback', score: 91 },
});
const choice = row('a', '取值顺序', ['丙', '甲', '乙']);
const short = row('b', '写出推导过程');
const keys = questions => new Set(questions.map(q => q.key));

test('use loaded order rather than click order and include only unresolved unique rows', () => {
  const { questions, skipped } = practiceQuestions([choice, short, { ...choice }, { ...row('done'), resolved: true }]);
  assert.equal(questions.length, 2);
  assert.equal(skipped, 0);
  const text = practiceMarkdown(questions, keys([...questions].reverse()));
  assert.ok(text.indexOf('取值顺序') < text.indexOf('写出推导过程'));
  assert.match(text, /A\. 丙\nB\. 甲\nC\. 乙/);
  assert.equal(text.match(/作答：＿/g).length, 2);
  assert.doesNotMatch(text, /private-|9831|91|答案|提示|解析|成绩/);
  assert.equal(practiceMarkdown(questions, new Set()), '');
  assert.equal(practiceMarkdown([], new Set()), '');
  assert.equal(practiceQuestions([row('a'), row('b')]).questions.length, 2);
});

test('reject stale versions, mutations, removed or ambiguous questions without replacing them', () => {
  const { questions } = practiceQuestions([choice, short]);
  for (const updated of [row('a', choice.question.prompt, choice.question.options, 2),
    row('a', choice.question.prompt, ['甲', '丙', '乙']), { ...choice, title: '换课' },
    { ...choice, resolved: true }, row('a', '改题'), row('missing')]) {
    assert.equal(practiceMarkdown(practiceQuestions([short, updated]).questions, keys(questions)), null);
  }
  assert.equal(practiceQuestions([choice, row('a'), choice]).questions.length, 0);
  const more = practiceQuestions([choice, short, row('other', '新增题')]).questions;
  assert.doesNotMatch(practiceMarkdown(more, keys(questions)), /新增题/);
});

test('invalid or mismatched data is skipped with no answer fallback', () => {
  const rows = [row('empty', '  '), row('few', 'A', ['一个']), row('blank', 'B', ['一个', '']),
    { ...row('mismatch'), lastAttempt: { questionRevision: 2 } },
    { ...row('wrong'), lastAttempt: { questionId: 'different' } }, row('bad', '旧题', undefined, 0)];
  assert.deepEqual(practiceQuestions(rows), { questions: [], skipped: rows.length });
});

test('raw code, math, links and HTML stay literal inside CommonMark + GFM + math', () => {
  const input = '推导 $x^2$\n```js\nif (n < 2) return n;\n```\n' + '`'.repeat(132) +
    '\n<script>alert(0)</script>\n[点击](https://example.invalid)\n> ![[指令]]\n# 注入';
  const item = { ...row('raw', input, ['<b>提示</b>', '~~~\n![图](https://example.invalid/x)']),
    title: '示例\n```\nhttps://example.invalid' };
  const { questions } = practiceQuestions([item]);
  const text = practiceMarkdown(questions, keys(questions));
  const tree = unified().use(markdown).use(gfm).use(math).parse(text);
  assert.deepEqual(tree.children.map(n => n.type), ['heading', 'heading', 'code', 'paragraph']);
  for (const raw of [input, item.title, ...item.question.options]) assert(tree.children[2].value.includes(raw));
});

test('mixed line endings produce the same text as the browser preview', () => {
  const { questions } = practiceQuestions([row('text', 'a\r\nb\rc', ['A\r\nB', 'C'])]);
  const text = practiceMarkdown(questions, keys(questions));
  assert(text.includes('a\nb\nc') && text.includes('A. A\nB'));
  assert(!text.includes('\r'));
});

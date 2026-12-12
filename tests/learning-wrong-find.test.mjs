import assert from 'node:assert/strict';
import test from 'node:test';
import { wrongMatcher } from '../web/src/learning-wrong-find.ts';
import { findLibraryLessons } from '../web/src/learning-library-find.ts';

const record = (lessonId, kind, prompt, resolved = false) => Object.freeze({
  lessonId, questionId: 'q1', title: '星空入门 ＰＩ', resolved,
  question: Object.freeze({ kind, prompt, options: ['选项内容'], explanation: '内部解析', referenceAnswer: '标准答案' }),
  lastAttempt: { answer: { text: '历史作答' }, feedback: '上次反馈', question: { prompt: '旧题干' } },
  draft: '未交草稿',
});
const rows = [
  record('first', 'choice', 'C++ [a.*] <b> 火星'),
  record('second', 'short', '火星的公转', true),
  record('third', 'short', '月球轨道'),
];
const find = (query, kind = '') => rows.filter(wrongMatcher(query, kind));

test('literal NFKC terms can span prompt and course title, matching library semantics', () => {
  const lessons = rows.map(({ lessonId, title, question }) => ({ id: lessonId, title, topic: question.prompt }));
  for (const query of ['星空  火星', 'Ｃ＋＋ [a.*] <B>', 'Pi　公转', '轨道 月球', '火星 月球', 'a.+', '  \n ']) {
    assert.deepEqual(find(query).map(row => row.lessonId),
      findLibraryLessons(lessons, query, '', false).map(lesson => lesson.id));
  }
  assert.deepEqual(find('ｐｉ　公转'), [rows[1]]);
  assert.deepEqual(find('a.+'), []);
});

test('combine kind with keywords, retaining order, identity, duplicate titles and included mastered rows', () => {
  assert.deepEqual(find(''), rows);
  assert.deepEqual(find('火星'), rows.slice(0, 2));
  assert.equal(find('火星', 'short')[0], rows[1]);
  assert.deepEqual(find('火星', 'choice'), [rows[0]]);
  assert.deepEqual(find('轨道', 'choice'), []);
  assert.equal(find('星空', 'short')[1], rows[2]);
  assert.deepEqual([].filter(wrongMatcher('', '')), []);
});

test('no lookup in answers, hints, options, drafts, metadata or old revisions', () => {
  for (const term of ['历史作答', '未交草稿', '上次反馈', '旧题干', '选项内容', '标准答案', '内部解析', 'first', 'q1', 'true', 'short'])
    assert.deepEqual(find(term), [], term);
  const next = { ...rows[1], question: { ...rows[1].question, prompt: '更新题干', revision: 2 } };
  assert(!wrongMatcher('公转', '')(next));
  assert(wrongMatcher('更新题干', 'short')(next));
});

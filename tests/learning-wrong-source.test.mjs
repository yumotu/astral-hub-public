import test from 'node:test';
import assert from 'node:assert/strict';
import { sourceProblem, wrongSource } from '../web/src/learning-wrong-source.ts';

const question = { kind: 'short', prompt: '潮汐的成因', revision: 2 };
const lastAttempt = { lessonId: 'a', questionId: 'q2', questionRevision: 2, answer: { text: '本机答案' } };
const item = { lessonId: 'a', questionId: 'q2', title: '同名课程', question, lastAttempt };
const detail = {
  id: 'a', status: 'ready', title: '同名课程', explanation: '**潮汐**与引力有关。',
  questions: [
    { ...question, id: 'q1', revision: 5 },
    { ...question, id: 'q2', referenceAnswer: '标准答案', explanation: '题目解析', rubric: ['要点'] },
  ],
  attempts: [lastAttempt],
};

test('return only the source lesson Markdown for the right ID and revision', () => {
  assert.equal(sourceProblem(item), undefined);
  assert.deepEqual(wrongSource(item, detail), { status: 'ready', text: detail.explanation });
  assert.deepEqual(wrongSource(item, { ...detail, questions: [...detail.questions].reverse() }),
    { status: 'ready', text: detail.explanation });
});

test('same title or prompt cannot substitute for IDs, absent or duplicated questions fail closed', () => {
  for (const data of [undefined, null, { id: 'a' }, { ...detail, id: 'b' }, { ...detail, status: 'generating' },
    { ...detail, questions: [detail.questions[0]] }, { ...detail, questions: [...detail.questions, detail.questions[1]] }])
    assert.deepEqual(wrongSource(item, data), { status: 'missing' });
  for (const fields of [{ lessonId: '' }, { questionId: ' ' }, { question: { ...question, id: 'q1' } },
    { lastAttempt: { ...lastAttempt, lessonId: 'b' } }, { lastAttempt: { ...lastAttempt, questionId: 'q1' } }])
    assert.deepEqual(wrongSource({ ...item, ...fields }, detail), { status: 'missing' });
});

test('do not use a replacement question or its lecture as the old attempt source', () => {
  for (const revision of [1, 3, 0, 1.5, '2', undefined]) {
    assert.equal(sourceProblem({ ...item, lastAttempt: { ...lastAttempt, questionRevision: revision } }), 'outdated');
    assert.deepEqual(wrongSource(item, { ...detail, questions: [{ id: 'q2', revision }] }), { status: 'outdated' });
  }
  assert.equal(sourceProblem({ ...item, question: { ...question, revision: 0 } }), 'outdated');
});

test('legacy wrong rows have no nested id and use revision 1 when absent', () => {
  const legacy = { ...item, question: { prompt: question.prompt }, lastAttempt: { questionId: 'q2' } };
  assert.deepEqual(wrongSource(legacy, { ...detail, questions: [{ id: 'q2', revision: 1 }] }),
    { status: 'ready', text: detail.explanation });
  assert.deepEqual(wrongSource(legacy, detail), { status: 'outdated' });
});

test('no answer fallback for a blank or malformed lecture', () => {
  for (const explanation of [null, undefined, 23, {}, ' \n  '])
    assert.deepEqual(wrongSource(item, { ...detail, explanation }), { status: 'empty' });
});

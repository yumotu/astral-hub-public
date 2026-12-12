import assert from 'node:assert/strict';
import test from 'node:test';
import { lessonQuiz } from '../web/src/learning-next-question.ts';
import { reviewKey } from '../web/src/learning-review.ts';

const questions = ['choice', 'short', 'choice', 'short'].map((kind, i) => ({
  kind, id: 'q' + (i + 1), prompt: '同一题干', revision: 1,
}));
const lesson = { id: 'a', status: 'ready', questions };
const receipt = (i, passed = true, questionRevision = 1) =>
  ({ questionId: 'q' + i, lessonId: 'a', passed, questionRevision });
const key = (i, revision = 1) => reviewKey('a', 'q' + i, revision);
const quiz = (attempts, phases = []) => lessonQuiz({ ...lesson, attempts }, new Map(phases));

test('continue in displayed order, including unsubmitted drafts, skipping both correct and incorrect answers', () => {
  assert.equal(quiz([]).next, 0);
  const model = quiz([receipt(3), receipt(1, false)]);
  assert.equal(model.next, 1);
  assert.equal(model.answered, 2);
  assert.equal(model.mastered, 1);
  assert.equal(model.items[model.next].question, questions[1]);
  assert.equal(quiz([receipt(1), receipt(2)]).next, 2);
});

test('only the current lesson and question revision match, with missing revision treated as version 1', () => {
  const attempts = [{ questionId: 'q1', passed: false }, receipt(2), receipt(2, false)];
  const phases = new Map([[key(2), 'pending'], [reviewKey('b', 'q2', 2), 'grading']]);
  const model = lessonQuiz({ ...lesson, attempts,
    questions: questions.map((q, i) => i === 1 ? { ...q, revision: 2 } : q) }, phases);
  assert.equal(model.next, 1);
  assert.equal(model.answered, 1);
  assert.equal(model.pending + model.grading, 0);
  assert.equal(model.items[1].key, key(2, 2));
  assert.equal(quiz(attempts).mastered, 0);
});

test('in-flight and uncertain submissions are neither new targets nor confirmed grades', () => {
  const blocked = [[key(1), 'grading'], [key(2), 'pending']];
  const model = quiz([receipt(3)], blocked);
  assert.equal(model.next, 3);
  assert.deepEqual([model.answered, model.grading, model.pending], [1, 1, 1]);
  assert.equal(quiz([receipt(3), receipt(4)], blocked).next, undefined);
  assert.equal(quiz([receipt(1)], [[key(1), 'pending']]).answered, 1);
});

test('a confirmed local grade counts once while details refresh, and a completed course has no target', () => {
  const local = [[key(1), 'passed'], [key(2), 'failed']];
  assert.equal(quiz([], local).next, 2);
  const model = quiz([receipt(1), receipt(3), receipt(4, false)], local);
  assert.deepEqual([model.answered, model.mastered, model.next], [4, 2, undefined]);
  assert.equal(quiz(questions.map((_, i) => receipt(i + 1))).next, undefined);
});

test('no target for missing, empty, generating or failed lessons', () => {
  for (const data of [null, { ...lesson, questions: [] }, { ...lesson, status: 'generating' }, { ...lesson, status: 'error' }]) {
    const model = lessonQuiz(data, new Map());
    assert.equal(model.next, undefined);
    assert.equal(model.items.length, 0);
  }
});

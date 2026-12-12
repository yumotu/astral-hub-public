import test from 'node:test';
import assert from 'node:assert/strict';
import { clearConfirmedAnswer, keepPracticeResult, latestGrade, reviewQuestion, reviewQueue, reviewKey, ROUND_SIZE, withGrades } from '../web/src/learning-review.ts';

test('lesson receipts use submission order and retain server tie breaks across refresh and replay', () => {
  const question = { id: 'q1', revision: 2 };
  const earlier = { id: 'a', lessonId: 'l', questionId: 'q1', questionRevision: 2, score: 0,
    submittedAt: '2030-02-01T10:00:00Z', createdAt: '2030-02-01T10:00:09Z' };
  const later = { ...earlier, id: 'b', score: 100,
    submittedAt: '2030-02-01T10:00:01Z', createdAt: '2030-02-01T10:00:02Z' };
  const lesson = { id: 'l', questions: [question], attempts: [later] };
  const merged = withGrades(lesson, [earlier, earlier, later]);
  assert.deepEqual(merged.attempts, [earlier, later]);
  assert.equal(latestGrade(merged, question), later);
  assert.deepEqual(lesson.attempts, [later]);
  assert.equal(withGrades(lesson, [
    later, { ...earlier, lessonId: 'another' }, { ...earlier, questionRevision: 1 },
    { ...earlier, questionId: 'q2' },
  ]), lesson);
  const tied = { ...earlier, submittedAt: later.submittedAt };
  const authoritative = { ...lesson, attempts: [later, tied] };
  assert.equal(latestGrade(withGrades(authoritative, [tied, later]), question), tied);
});

test('a removed practice keeps its own graded question and deduplicates late acknowledgements', () => {
  const item = { lessonId: 'old', title: '天文', questionId: 'q1', question: { revision: 2, prompt: '恒星' } };
  const result = { id: 'attempt', lessonId: 'old', questionId: 'q1', questionRevision: 2, passed: true };
  const empty = [];
  for (const change of [{questionId:'q2'}, {lessonId:'other'}, {questionRevision:1}, {passed:false}])
    assert.equal(keepPracticeResult(empty, item, {...result, ...change}), empty);
  const confirmed = keepPracticeResult(empty, item, result);
  assert.equal(keepPracticeResult(confirmed, item, {...result}), confirmed);
  assert.equal(confirmed[0].question.prompt, '恒星');
  assert.equal(confirmed[0].result.id, 'attempt');
  assert.equal(keepPracticeResult(confirmed, item, {...result, id:'second'}).length, 2);
  assert.deepEqual(empty, []);
});

test('show only the current revision and keep the newest answer and score together', () => {
  const first = { id: 'first', questionId: 'q1', answer: { choiceIndex: 0 }, passed: true };
  const last = { id: 'last', questionId: 'q1', answer: { choiceIndex: 1 }, passed: false };
  const edited = { id: 'new', questionId: 'q1', questionRevision: 2, answer: { text: '太阳' } };
  const lesson = { attempts: [first, last, edited, { ...first, questionId: 'q2' }] };
  assert.equal(latestGrade(lesson, { id: 'q1' }), last);
  assert.equal(latestGrade(lesson, { id: 'q1', revision: 2 }), edited);
  assert.equal(latestGrade(lesson, { id: 'q1', revision: 3 }), undefined);
});

test('a late grade must never erase a new draft or a different pending request', () => {
  let saved;
  const storage = { getItem: () => JSON.stringify(saved), removeItem: () => { saved = null; } };
  for (const draft of [{ text: '新想法' }, { choice: 1, attempt: { id: 'second' } }]) {
    saved = draft;
    clearConfirmedAnswer(storage, 'card', 'first');
    assert.equal(saved, draft);
  }
  clearConfirmedAnswer(storage, 'card', 'second');
  assert.equal(saved, null);
});

const date = (day) => '2026-12-' + String(day).padStart(2, '0') + 'T10:00:00Z';
function mistake(lessonId, day, overrides = {}) {
  return {
    lessonId, title: '练习 ' + lessonId, questionId: 'q1', wrongCount: 1,
    question: { kind: 'choice', prompt: '选择', options: ['甲', '乙'] },
    updatedAt: date(day), resolved: false, ...overrides,
  };
}
const explore = (id, overrides = {}) => ({
  id, title: '卡片 ' + id, source: 'explore', status: 'ready', ...overrides,
});
const queue = (wrong, lessons = [], completed = [], kind = '', details = new Map()) =>
  reviewQueue(wrong, lessons, completed, kind, details);

test('unresolved first, least recently practised then most mistakes, without mutating the input', () => {
  const rows = [mistake('recent', 11, { wrongCount: 9 }), mistake('older', 4),
    mistake('hard', 4, { wrongCount: 3 }), mistake('done', 1, { resolved: true })];
  const before = structuredClone(rows);
  const tasks = queue(rows, [explore('fresh')]);
  assert.deepEqual(tasks.map((t) => t.lessonId), ['hard', 'older', 'recent', 'fresh']);
  assert.match(tasks[0].reason, /上次练习.*答错 3 次/);
  assert.equal(tasks[0].question.id, 'q1', 'server question id is on the wrong record');
  assert.deepEqual(rows, before);
  assert.equal(ROUND_SIZE, 5);
});

test('deduplicates paginated records using the latest result and handles unknown dates', () => {
  const rows = [mistake('passed', 5, { resolved: true }), mistake('passed', 1),
    mistake('no-time', 1, { updatedAt: 'bad' }),
    mistake('fallback', 2, { updatedAt: '', lastAttempt: { createdAt: date(4) } }),
    mistake('timed', 5)];
  const tasks = queue(rows);
  assert.deepEqual(tasks.map((t) => t.lessonId), ['fallback', 'timed', 'no-time']);
  assert.doesNotMatch(tasks.at(-1).reason, /Invalid|NaN|上次练习/);
  assert.notEqual(reviewKey('ab', 'c'), reviewKey('a', 'bc'));
});

test('only ready exploration cards can fill in, no overlap with wrong questions or completed lessons', () => {
  const lessons = [explore('ready'), explore('ready'), explore('queued'), explore('generating', { status: 'generating' }),
    explore('failed', { status: 'error' }), explore('ordinary', { source: undefined })];
  const pending = [mistake('queued', 5), mistake('generating', 3)];
  const tasks = queue(pending, lessons);
  assert.deepEqual(tasks.map((t) => t.lessonId), ['queued', 'ready']);
  assert.equal(tasks[1].question, undefined);
  assert.deepEqual(queue(pending, lessons, [{ ...tasks[0], result: { passed: false } }]), [tasks[1]]);
  assert.deepEqual(queue([], [explore('queued')], [tasks[0]]), []);
  assert.deepEqual(queue([], []), []);
});

test('answering a question suppresses repetitions without suppressing other questions or revisions', () => {
  const row = mistake('a', 2);
  const [answered] = queue([row]);
  const revised = { ...row, question: { ...row.question, revision: 2 } };
  const other = { ...row, questionId: 'q2' };
  assert.deepEqual(queue([row, other], [], [answered]).map((t) => t.question.id), ['q2']);
  assert.equal(queue([revised], [], [answered])[0].question.revision, 2);
  assert.equal(queue([row], [], [], 'short').length, 0);
});

test('exploration looks at the latest attempt per revision, never recommends a mastered question', () => {
  const lesson = explore('x', {
    questions: [
      { id: 'q1', kind: 'choice' }, { id: 'q2', kind: 'short', revision: 2 },
      { id: 'q3', kind: 'choice' }, { id: 'q4', kind: 'choice' },
    ],
    attempts: [
      { questionId: 'q1', passed: true, createdAt: date(6) },
      { questionId: 'q1', passed: false, createdAt: date(1) },
      { questionId: 'q2', passed: true, createdAt: date(5) },
      { questionId: 'q3', passed: false, createdAt: date(4) },
      { questionId: 'q4', passed: false, createdAt: date(2) },
    ],
  });
  assert.equal(reviewQuestion(lesson, '').question.id, 'q4');
  assert.equal(reviewQuestion(lesson, 'short').question.id, 'q2');
  assert.match(reviewQuestion(lesson, 'short').reason, /没练过/);
  const mastered = { ...lesson, questions: lesson.questions.slice(0, 1) };
  assert.equal(reviewQuestion(mastered, ''), undefined);
  assert.equal(reviewQuestion({ ...lesson, status: 'generating' }, ''), undefined);
  assert.deepEqual(queue([], [lesson], [], '', new Map([['x', mastered]])), []);
  assert.deepEqual(queue([], [explore('x', { shortCount: 0 })], [], 'short'), []);
});

test('a late grade cannot hide a newer mistake in exploration practice', () => {
  const lesson = explore('a', {
    questions: [{id: 'q1', kind: 'short'}],
    attempts: [
      {questionId: 'q1', passed: true, submittedAt: date(1), createdAt: date(4)},
      {questionId: 'q1', passed: false, submittedAt: date(2), createdAt: date(3)},
    ],
  });
  assert.equal(reviewQuestion(lesson, '').question.id, 'q1');
  assert.equal(latestGrade(lesson, lesson.questions[0]).passed, false);
});

test('review previews expose only question fields and never copy solutions or previous answers', () => {
  const row = mistake('old', 1);
  row.question.correctIndex = 0;
  row.question.explanation = '不显示解析';
  row.lastAttempt = { answer: { choiceIndex: 1 }, passed: false };
  const [task] = queue([row]);
  assert.equal('correctIndex' in task.question, false);
  assert.equal('explanation' in task.question, false);
  assert.equal('lastAttempt' in task, false);
  assert.deepEqual(task.question.options, row.question.options);
});

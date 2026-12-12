export type Question = {
  id: string;
  kind: 'choice' | 'short';
  prompt: string;
  options?: string[];
  revision?: number;
};
export type Answer = { choiceIndex: number } | { text: string };
export type Attempt = {
  id: string;
  lessonId: string;
  questionId: string;
  questionRevision?: number;
  question?: { prompt: string; options?: string[] };
  answer: Answer;
  score: number;
  feedback: string;
  passed: boolean;
  method: 'exact' | 'ai';
  correctIndex?: number;
  referenceAnswer?: string;
  rubric?: string[];
  explanation: string;
  createdAt: string;
  submittedAt?: string;
};
export type Lesson = {
  choiceCount?: number;
  shortCount?: number;
  source?: 'explore';
  id: string;
  topic: string;
  title: string;
  level: string;
  status: string;
  createdAt: string;
  error?: string;
  progress?: { stage: string; completed: number; total: number };
  explanation?: string;
  questions?: Question[];
  attempts?: Attempt[];
};
export type Wrong = {
  lessonId: string;
  questionId: string;
  title: string;
  question: Question;
  lastAttempt: Attempt;
  wrongCount: number;
  reviewCount: number;
  resolved: boolean;
  updatedAt: string;
};

export const ROUND_SIZE = 5;

export type ReviewExercise = {
  lessonId: string;
  title: string;
  question: Question;
  reason: string;
  source: 'wrong' | 'explore';
};

export type ReviewTask =
  | ReviewExercise
  | { source: 'explore'; lessonId: string; title: string; reason: string; question?: undefined };

export type Reviewed = ReviewExercise & { result: Attempt };

// The item can disappear from the pending list as soon as it is mastered.
// Retain the submitted version in this workspace only, not the refreshed question.
export function keepPracticeResult(history: Reviewed[], item: Wrong, result: Attempt): Reviewed[] {
  if (!result.passed || item.lessonId !== result.lessonId || item.questionId !== result.questionId ||
      (item.question.revision ?? 1) !== (result.questionRevision ?? 1) ||
      history.some(entry => entry.result.id === result.id)) return history;
  return [{
    source: 'wrong', lessonId: item.lessonId, title: item.title, reason: '错题练习',
    question: { ...item.question, id: item.questionId }, result,
  }, ...history];
}

export function reviewKey(lessonId: string, id: string, revision = 1) {
  return JSON.stringify([lessonId, id, revision]);
}

// Lesson details are ordered by creation time and row id. A grade from an
// earlier question revision must not lock its replacement or count as mastery.
export function latestGrade(lesson: Lesson, question: Question) {
  const attempts = lesson.attempts ?? [];
  for (let index = attempts.length - 1; index >= 0; index--) {
    const a = attempts[index];
    if (a.questionId === question.id && (a.questionRevision ?? 1) === (question.revision ?? 1))
      return a;
  }
}

// A confirmed POST may precede its detail response. Keep the server's order for
// ties and ignore replays, other lessons and attempts for replaced questions.
export function withGrades(lesson: Lesson, receipts: Iterable<Attempt>): Lesson {
  if (!lesson.questions?.length) return lesson;
  const attempts = lesson.attempts ?? [];
  const ids = new Set(attempts.map(a => a.id));
  const additional: Attempt[] = [];
  for (const attempt of receipts) {
    if (attempt.lessonId !== lesson.id || ids.has(attempt.id)) continue;
    if (!lesson.questions.some(q => q.id === attempt.questionId &&
      (q.revision ?? 1) === (attempt.questionRevision ?? 1))) continue;
    additional.push(attempt);
    ids.add(attempt.id);
  }
  if (!additional.length) return lesson;
  return { ...lesson, attempts: [...attempts, ...additional].sort((a, b) =>
    (submitted(a) ?? 0) - (submitted(b) ?? 0)) };
}

export function clearConfirmedAnswer(storage: Storage, key: string, id: string) {
  const saved = JSON.parse(storage.getItem(key) || '{}');
  if (saved?.attempt?.id === id) storage.removeItem(key);
}

function timestamp(value: string) {
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

function lastPractice(item: Wrong) {
  return timestamp(item.updatedAt) ?? timestamp(item.lastAttempt?.createdAt);
}

function submitted(attempt: Attempt) {
  return timestamp(attempt.submittedAt ?? attempt.createdAt);
}

const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  month: 'long', day: 'numeric', year: 'numeric',
});

function practiceReason(item: Wrong) {
  const last = lastPractice(item);
  const date = last === null ? '' : dateFormat.format(last);
  return ['尚未掌握', date && `上次练习 ${date}`, `答错 ${item.wrongCount} 次`]
    .filter(Boolean)
    .join(' · ');
}

// 课程列表没有答题记录。只有用户打开探索练习后才能判断是否有合适的题。
export function reviewQuestion(lesson: Lesson, kind: string): ReviewExercise | undefined {
  if (lesson.status !== 'ready' || lesson.source !== 'explore') return;
  const latest = new Map<string, Attempt>();
  for (const attempt of lesson.attempts || []) {
    const key = reviewKey(lesson.id, attempt.questionId, attempt.questionRevision);
    const previous = latest.get(key);
    if (!previous || (submitted(attempt) ?? 0) >= (submitted(previous) ?? 0))
      latest.set(key, attempt);
  }
  const options = (lesson.questions || [])
    .filter((q) => !kind || q.kind === kind)
    .map((question) => ({
      question,
      attempt: latest.get(reviewKey(lesson.id, question.id, question.revision)),
    }))
    .filter(({ attempt }) => !attempt?.passed)
    .sort((a, b) => {
      if (!a.attempt || !b.attempt) return Number(!!b.attempt) - Number(!!a.attempt);
      return (submitted(a.attempt) ?? Infinity) - (submitted(b.attempt) ?? Infinity);
    });
  const next = options[0];
  if (!next) return;
  return {
    source: 'explore',
    lessonId: lesson.id,
    title: lesson.title,
    question: next.question,
    reason: next.attempt ? '来自探索 · 上次未掌握' : '来自探索 · 这道题还没练过',
  };
}

// 只排列当前已加载的记录。一个探索课程至多占一个补位，避免与错题重复。
// 已提交的错题即使判错重新排到服务端列表首位，也不会进入本次学习的后续队列。
export function reviewQueue(
  wrong: Wrong[],
  lessons: Lesson[],
  completed: Reviewed[],
  kind: string,
  details: ReadonlyMap<string, Lesson>,
): ReviewTask[] {
  const answered = new Set(completed.map(({ lessonId, question }) =>
    reviewKey(lessonId, question.id, question.revision)));
  const covered = new Set(completed.map((item) => item.lessonId));
  const status = new Map(lessons.map((item) => [item.id, item.status]));
  const unique = new Map<string, Wrong>();
  for (const item of wrong) {
    if (status.has(item.lessonId) && status.get(item.lessonId) !== 'ready') continue;
    const key = reviewKey(item.lessonId, item.questionId, item.question.revision);
    const previous = unique.get(key);
    if (!previous || (lastPractice(item) ?? 0) >= (lastPractice(previous) ?? 0))
      unique.set(key, item);
  }
  const tasks: ReviewTask[] = [];
  for (const [key, item] of [...unique].sort(([keyA, a], [keyB, b]) =>
    (lastPractice(a) ?? Infinity) - (lastPractice(b) ?? Infinity) ||
    b.wrongCount - a.wrongCount || keyA.localeCompare(keyB))) {
    if (item.resolved || answered.has(key) || (kind && item.question.kind !== kind)) continue;
    covered.add(item.lessonId);
    const { kind: questionKind, prompt, options, revision } = item.question;
    tasks.push({
      source: 'wrong',
      lessonId: item.lessonId,
      title: item.title,
      question: { id: item.questionId, kind: questionKind, prompt, options, revision },
      reason: practiceReason(item),
    });
  }
  for (const lesson of lessons) {
    if (lesson.source !== 'explore' || lesson.status !== 'ready' || covered.has(lesson.id)) continue;
    covered.add(lesson.id);
    const detail = details.get(lesson.id);
    if (detail) {
      const exercise = reviewQuestion(detail, kind);
      if (exercise) tasks.push(exercise);
    } else {
      if (kind === 'choice' && lesson.choiceCount === 0) continue;
      if (kind === 'short' && lesson.shortCount === 0) continue;
      tasks.push({
        source: 'explore',
        title: lesson.title,
        lessonId: lesson.id,
        reason: '来自探索 · 打开后优先找未掌握或未练过的题',
      });
    }
  }
  return tasks;
}

import type { Lesson, Wrong } from './learning-review';

export type WrongSource =
  | { status: 'ready'; text: string }
  | { status: 'missing' | 'outdated' | 'empty' | 'denied' | 'error' };

// /wrong contains the current question and the last graded attempt. They can
// differ after an edit. Older records without a revision are version one.
export function sourceProblem(item: Wrong): 'missing' | 'outdated' | undefined {
  const { lessonId, questionId, question, lastAttempt } = item;
  if (typeof lessonId !== 'string' || !lessonId.trim() ||
      typeof questionId !== 'string' || !questionId.trim() ||
      (question.id !== undefined && question.id !== questionId) ||
      (lastAttempt?.lessonId !== undefined && lastAttempt.lessonId !== lessonId) ||
      (lastAttempt?.questionId !== undefined && lastAttempt.questionId !== questionId)) return 'missing';
  const revision = question.revision ?? 1;
  if (!Number.isSafeInteger(revision) || revision < 1 ||
      (lastAttempt && (lastAttempt.questionRevision ?? 1) !== revision)) return 'outdated';
}

// Never retain the complete API response, question solutions or attempt history.
export function wrongSource(item: Wrong, lesson?: Lesson | null): WrongSource {
  const problem = sourceProblem(item);
  if (problem) return { status: problem };
  if (lesson?.id !== item.lessonId || lesson.status !== 'ready' || !Array.isArray(lesson.questions))
    return { status: 'missing' };
  const matches = lesson.questions.filter(q => q?.id === item.questionId);
  if (matches.length !== 1) return { status: 'missing' };
  if ((matches[0].revision ?? 1) !== (item.question.revision ?? 1)) return { status: 'outdated' };
  const text = lesson.explanation;
  return typeof text === 'string' && text.trim() ? { status: 'ready', text } : { status: 'empty' };
}

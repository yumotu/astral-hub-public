import { latestGrade, reviewKey, type Lesson } from './learning-review.ts';

// A local receipt can arrive before the refreshed lesson detail. An attempt
// without a receipt is already submitted and must not become a jump target.
export type QuizPhase = 'grading' | 'pending' | 'passed' | 'failed';

export function lessonQuiz(lesson: Lesson | null, phases: ReadonlyMap<string, QuizPhase>) {
  const items = lesson?.status === 'ready' ? (lesson.questions ?? []).map(question => ({
    question,
    key: reviewKey(lesson.id, question.id, question.revision),
    latest: latestGrade(lesson, question),
  })) : [];
  let answered = 0, mastered = 0, grading = 0, pending = 0;
  let next: number | undefined;
  items.forEach(({ key, latest }, index) => {
    const phase = phases.get(key);
    if (phase === 'grading') grading++;
    if (phase === 'pending') pending++;
    if (latest || phase === 'passed' || phase === 'failed') {
      answered++;
      if (latest?.passed ?? (phase === 'passed')) mastered++;
    } else if (!phase && next === undefined) {
      next = index;
    }
  });
  return { items, answered, mastered, next, grading, pending };
}

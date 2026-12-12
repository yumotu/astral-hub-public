import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from './data';
import type { Settings } from './types';
import {
  ROUND_SIZE,
  reviewQueue,
  reviewQuestion,
  type Attempt,
  type Lesson,
  type Reviewed,
  type ReviewExercise,
  type Wrong,
} from './learning-review';

// Keep the current exercise and confirmed results above the keyed tab panels.
// A successful answer can disappear from /wrong before the list refresh finishes.
export function useLearningReview(settings: Settings, wrong: Wrong[], lessons: Lesson[], kind: string) {
  const [history, setHistory] = useState<Reviewed[]>([]);
  const [start, setStart] = useState(0);
  const [active, setActive] = useState<ReviewExercise>();
  const [details, setDetails] = useState(new Map<string, Lesson>());
  const [loading, setLoading] = useState(false);
  const [grading, setGrading] = useState(false);
  const [problem, setProblem] = useState('');
  const [note, setNote] = useState('');
  const [offline, setOffline] = useState(() => !navigator.onLine);
  const read = useRef<AbortController | null>(null);
  const submitting = useRef(false);

  useEffect(() => {
    const update = () => setOffline(!navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);

  useEffect(() => {
    setLoading(false);
    setProblem('');
    setNote('');
    return () => {
      read.current?.abort();
      read.current = null;
    };
  }, [kind]);

  const round = history.slice(start);
  const queue = useMemo(
    () => reviewQueue(wrong, lessons, history, kind, details),
    [wrong, lessons, history, kind, details],
  );
  const next = queue[0];
  const full = round.length === ROUND_SIZE;
  const last = round.at(-1);
  const result = last && last.question === active?.question ? last : undefined;
  const remaining = Math.max(queue.length, active && !result ? 1 : 0);
  const total = Math.min(ROUND_SIZE, round.length + remaining);

  useEffect(() => {
    if (active && kind && active.question.kind !== kind && !grading && !result) setActive(undefined);
  }, [active, kind, grading, result]);

  async function proceed() {
    if (!next || read.current || submitting.current) return;
    setProblem('');
    setNote('');
    let exercise: ReviewExercise;
    if (next.question) exercise = next;
    else {
      if (offline) return;
      const controller = new AbortController();
      read.current = controller;
      setLoading(true);
      try {
        const { lesson } = await api<{ lesson: Lesson }>(
          settings, '/learning/lessons/' + next.lessonId, undefined, undefined, false,
          { signal: controller.signal, timeout: 15000 },
        );
        if (controller.signal.aborted) return;
        if (lesson.id !== next.lessonId || lesson.source !== 'explore' || lesson.status !== 'ready')
          throw new Error('课程状态已变化，请重新加载学习记录。');
        setDetails((old) => new Map(old).set(lesson.id, lesson));
        const candidate = reviewQuestion(lesson, kind);
        if (!candidate) {
          setNote(`「${lesson.title}」没有符合条件的未掌握题目，已略过。`);
          return;
        }
        exercise = candidate;
      } catch (error) {
        if (!controller.signal.aborted) setProblem((error as Error).message);
        return;
      } finally {
        if (read.current === controller) {
          read.current = null;
          setLoading(false);
        }
      }
    }
    if (full) setStart(history.length);
    setActive(exercise);
  }

  function resetRead() {
    read.current?.abort();
    read.current = null;
    setLoading(false);
    setProblem('');
    setNote('');
    setDetails(new Map());
    if (!result && !submitting.current) setActive(undefined);
  }

  async function submit(request: () => Promise<Attempt>) {
    if (!active || result || submitting.current) throw new Error('请勿重复提交。');
    if (!navigator.onLine) throw new Error('网络已断开，恢复后可继续提交。');
    submitting.current = true;
    setGrading(true);
    try {
      const attempt = await request();
      setHistory((old) => [...old, { ...active, result: attempt }]);
      return attempt;
    } finally {
      submitting.current = false;
      setGrading(false);
    }
  }

  return {
    active, next, result, round, total, full, history, loading, grading,
    offline, note, problem, proceed, submit, resetRead,
  };
}

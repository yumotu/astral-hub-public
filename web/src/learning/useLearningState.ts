import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { api } from '../data';
import { serverIdentity } from '../session';
import { invalidateAPI, peekAPI, setAPICache } from '../resource-cache';
import { useBackLayer } from '../back-navigation';
import type { AuthSession, Settings } from '../types';
import type { QuizPhase } from '../learning-next-question';
import { useLearningReview } from '../learning-review-session';
import {
  withGrades,
  reviewKey,
  type Question,
  type Answer,
  type Attempt,
  type Lesson,
  type Wrong,
  type Reviewed,
} from '../learning-review';
import { TABS, type Tab } from './catalog';

export function useLearningState(settings: Settings, session: AuthSession | null, initialLessonId?: string) {
  const viewKey =
    'astral.learning.view:' +
    JSON.stringify([serverIdentity(settings), session?.user.id || 'guest']);
  const [saved] = useState(() => {
    try {
      return JSON.parse(sessionStorage.getItem(viewKey) || '{}');
    } catch {
      return {};
    }
  });
  const [topic, setTopic] = useState<string>(saved.topic || ''),
    [level, setLevel] = useState<string>(saved.level || 'beginner'),
    [choiceCount, setChoiceCount] = useState<string>(String(saved.choiceCount ?? 2)),
    [shortCount, setShortCount] = useState<string>(String(saved.shortCount ?? 1)),
    [tab, setTab] = useState<Tab>(!initialLessonId && TABS.includes(saved.tab) ? saved.tab : 'learn'),
    [selected, setSelected] = useState<string>(initialLessonId || saved.selected || '');
  const [formOpen, setFormOpen] = useState(!!saved.topic && !selected);
  const [detailFailure, setDetailFailure] = useState<{
    id: string; message: string; retry: () => void;
  } | null>(null);
  const failedLesson = detailFailure?.id === selected ? detailFailure : null;
  // Find only narrows the record list. Never include the query in the saved view or API calls.
  const [wrongQuery, setWrongQuery] = useState('');
  const [wrongKind, setWrongKind] = useState('');
  useEffect(() => {
    setWrongQuery('');
    setWrongKind('');
  }, [viewKey]);
  const [libraryQuery, setLibraryQuery] = useState('');
  const [lessonLevel, setLessonLevel] = useState('');
  const [exploreOnly, setExploreOnly] = useState(false);
  // A wrong-book filter must not replace the active exercise in today's review.
  const [reviewKind, setReviewKind] = useState('');
  const questionKind = tab === 'wrong' ? wrongKind : reviewKind;
  const setQuestionKind = tab === 'wrong' ? setWrongKind : setReviewKind;
  const [lessons, setLessons] = useState<Lesson[]>(
      () => peekAPI<{ lessons: Lesson[] }>(settings, '/learning/lessons')?.lessons || [],
    ),
    [lesson, setLesson] = useState<Lesson | null>(
      () => initialLessonId ? null :
        peekAPI<{ lesson: Lesson }>(settings, '/learning/lessons/' + selected)?.lesson || null,
    ),
    [wrong, setWrong] = useState<Wrong[]>(
      () => peekAPI<{ items: Wrong[] }>(settings, '/learning/wrong')?.items || [],
    ),
    // 两份列表各自是否完成过一次读取；完成之前显示加载指示。
    [settled, setSettled] = useState({ lessons: false, wrong: false }),
    [listErrors, setListErrors] = useState({ lessons: '', wrong: '' }),
    [resolved, setResolved] = useState(false),
    [busy, setBusy] = useState(''),
    [error, setError] = useState('');
  const review = useLearningReview(settings, wrong, lessons, reviewKind);
  const quizList = useRef<HTMLOListElement>(null);
  const [quizPhases, setQuizPhases] = useState(() => new Map<string, QuizPhase>());
  const lessonId = lesson?.id;
  const reportQuizPhase = useCallback((question: Question, phase?: QuizPhase) => {
    if (!lessonId) return;
    const key = reviewKey(lessonId, question.id, question.revision);
    setQuizPhases(current => {
      const updated = new Map(current);
      if (phase) updated.set(key, phase);
      else updated.delete(key);
      return updated;
    });
  }, [lessonId]);
  const [practiceResults, setPracticeResults] = useState<Reviewed[]>([]);
  const [lessonsNext, setLessonsNext] = useState<string | null>(null),
    [wrongNext, setWrongNext] = useState<string | null>(null),
    [moreBusy, setMoreBusy] = useState(false);
  const [maximum, setMaximum] = useState(40),
    [maximumDraft, setMaximumDraft] = useState('40'),
    [maximumNote, setMaximumNote] = useState<{ tone: 'success' | 'danger'; text: string } | null>(
      null,
    );
  const levelLabel = useId(),
    levelName = useId(),
    countErrorId = useId();
  const total = Number(choiceCount) + Number(shortCount);
  const validCounts =
    [choiceCount, shortCount].every(
      (n) => n.trim() !== '' && Number.isSafeInteger(Number(n)) && Number(n) >= 0,
    ) &&
    total >= 1 &&
    total <= maximum;
  const alive = useRef(true),
    refreshVersion = useRef({ lessons: 0, wrong: 0 }),
    currentFilter = useRef(resolved),
    currentDetail = useRef<{ id: string; reload: () => void } | null>(null),
    confirmedGrades = useRef(new Map<string, Attempt>()),
    generation = useRef<{ signature: string; id: string; accepted?: boolean } | null>(saved.generation ?? null);
  currentFilter.current = resolved;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    // A submitted request may still be running, or its receipt may have been lost.
    // Retire its retry key only after an acknowledged generation reaches ready.
    const submitted = generation.current;
    if (submitted?.accepted && (
      (lesson?.id === submitted.id && lesson.status === 'ready') ||
      lessons.some(row => row.id === submitted.id && row.status === 'ready')
    )) generation.current = null;
    try {
      sessionStorage.setItem(
        viewKey,
        JSON.stringify({ topic, level, choiceCount, shortCount, tab, selected,
          generation: generation.current }),
      );
    } catch {}
  }, [viewKey, topic, level, choiceCount, shortCount, tab, selected, busy, lesson, lessons]);
  useEffect(() => {
    let live = true;
    if (session)
      void api<{ maxQuestions: number }>(settings, '/learning/settings')
        .then((r) => {
          if (live) {
            setMaximum(r.maxQuestions);
            setMaximumDraft(String(r.maxQuestions));
          }
        })
        .catch((e) => {
          if (live) setError(e.message);
        });
    return () => {
      live = false;
    };
  }, [settings, session]);
  async function saveMaximum() {
    setBusy('settings');
    setError('');
    setMaximumNote(null);
    try {
      const r = await api<{ maxQuestions: number }>(
        settings,
        '/learning/settings',
        { maxQuestions: Number(maximumDraft) },
        'PUT',
      );
      if (alive.current) {
        setMaximum(r.maxQuestions);
        setMaximumDraft(String(r.maxQuestions));
        setMaximumNote({ tone: 'success', text: `上限已更新为 ${r.maxQuestions} 题。` });
      }
    } catch (e) {
      if (alive.current) setMaximumNote({ tone: 'danger', text: (e as Error).message });
    } finally {
      if (alive.current) setBusy('');
    }
  }
  useBackLayer(
    !!selected || tab !== 'learn',
    () => {
      if (tab === 'learn' && selected) {
        setSelected('');
        setLesson(null);
      } else setTab('learn');
    },
    30,
  );
  async function refresh(kind: 'lessons' | 'wrong', fresh = false) {
    const version = ++refreshVersion.current[kind];
    const filter = currentFilter.current;
    const current = () => alive.current && version === refreshVersion.current[kind] &&
      (kind === 'lessons' || filter === currentFilter.current);
    setListErrors(old => ({ ...old, [kind]: '' }));
    setSettled(old => ({ ...old, [kind]: false }));
    try {
      if (kind === 'lessons') {
        const l = await api<{ lessons: Lesson[]; next?: string | null }>(
          settings, '/learning/lessons', undefined, undefined, false, { fresh },
        );
        if (!current()) return;
        setLessons(l.lessons);
        setLessonsNext(l.next || null);
      } else {
        const w = await api<{ items: Wrong[]; next?: string | null }>(
          settings,
          '/learning/wrong' + (filter ? '?resolved=include' : ''),
          undefined, undefined, false, { fresh },
        );
        if (!current()) return;
        setWrong(w.items);
        setWrongNext(w.next || null);
      }
    } catch (cause) {
      if (current()) setListErrors(old => ({ ...old, [kind]: (cause as Error).message || '读取失败' }));
    } finally {
      if (current()) setSettled(old => ({ ...old, [kind]: true }));
    }
  }
  async function older(kind: 'lessons' | 'wrong') {
    const version = refreshVersion.current[kind],
      filter = resolved;
    const cursor = kind === 'lessons' ? lessonsNext : wrongNext;
    if (!cursor || moreBusy || !settled[kind]) return;
    setMoreBusy(true);
    setError('');
    try {
      const query = new URLSearchParams({ before: cursor });
      if (kind === 'wrong' && resolved) query.set('resolved', 'include');
      const r = await api<{ lessons?: Lesson[]; items?: Wrong[]; next: string | null }>(
        settings,
        `/learning/${kind}?${query}`,
      );
      if (
        alive.current &&
        version === refreshVersion.current[kind] &&
        (kind === 'lessons' || filter === currentFilter.current)
      ) {
        if (kind === 'lessons') {
          setLessons((old) => [
            ...new Map([...old, ...(r.lessons || [])].map((l) => [l.id, l])).values(),
          ]);
          setLessonsNext(r.next);
        } else {
          setWrong((old) => [
            ...new Map(
              [...old, ...(r.items || [])].map((w) => [reviewKey(w.lessonId, w.questionId), w]),
            ).values(),
          ]);
          setWrongNext(r.next);
        }
      }
    } catch (e) {
      if (!alive.current || version !== refreshVersion.current[kind] ||
          (kind === 'wrong' && filter !== currentFilter.current)) return;
      const message = (e as Error).message || '读取失败';
      if ((e as { status?: number }).status === 404) {
        // The cursor row can leave the current filter when graded elsewhere.
        // Leave mounted editors intact until the user explicitly reloads this list.
        if (kind === 'lessons') setLessonsNext(null);
        else setWrongNext(null);
        setListErrors(old => ({ ...old, [kind]: message }));
      } else setError(message);
    } finally {
      if (alive.current) setMoreBusy(false);
    }
  }
  useEffect(() => {
    if (session) void refresh('lessons');
  }, [settings, session]);
  const loadedFilter = useRef(resolved);
  useEffect(() => {
    if (loadedFilter.current !== resolved) {
      // Both server views include pending items. Keep their editors mounted during the switch.
      setWrong(items => items.filter(item => !item.resolved));
      setWrongNext(null);
      loadedFilter.current = resolved;
    }
    if (session) void refresh('wrong');
  }, [settings, session, resolved]);
  function retryLoad() {
    if (tab !== 'wrong' && listErrors.lessons) void refresh('lessons', true);
    if (tab !== 'learn' && listErrors.wrong) void refresh('wrong', true);
  }
  function retryReview() {
    const source = review.active || review.next;
    if (!source) return retryLoad();
    review.resetRead();
    // A changed question can return 409 even when both lists loaded.
    // Wrong answers carry their question; Explore reads it from the lesson.
    if (source.source === 'wrong') void refresh('wrong', true);
    else invalidateAPI(settings, '/learning/lessons/' + source.lessonId, true);
  }
  useEffect(() => {
    setDetailFailure(null);
    if (!selected || !session) return;
    let live = true;
    const direct = selected === initialLessonId;
    const path = '/learning/lessons/' + encodeURIComponent(selected);
    const cached = direct ? undefined : peekAPI<{ lesson: Lesson }>(settings, path);
    setLesson(cached?.lesson ? withGrades(cached.lesson, confirmedGrades.current.values()) : null);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let sequence = 0;
    async function load(fresh = false) {
      if (!live) return;
      const read = ++sequence;
      clearTimeout(timer);
      setDetailFailure(null);
      try {
        const r = await api<{ lesson: Lesson }>(
          settings,
          path,
          undefined,
          undefined,
          false,
          { fresh },
        );
        if (!live || read !== sequence) return;
        if (r.lesson?.id !== selected) throw new Error('学习记录不匹配，请重新打开。');
        for (const attempt of r.lesson.attempts ?? []) confirmedGrades.current.delete(attempt.id);
        setLesson(withGrades(r.lesson, confirmedGrades.current.values()));
        setLessons((old) =>
          old.map((l) =>
            l.id === selected
              ? {
                  ...l,
                  ...r.lesson,
                  questions: undefined,
                  explanation: undefined,
                  attempts: undefined,
                }
              : l,
          ),
        );
        if (r.lesson.status === 'generating') timer = setTimeout(() => void load(true), 3000);
      } catch (e) {
        if (!live || read !== sequence) return;
        if (direct && (e as { status?: number }).status === 404) {
          setSelected('');
          setLesson(null);
          setError('这条学习记录已删除或不可用。请从列表中重新选择。');
        } else {
          setDetailFailure({
            id: selected,
            message: (e as Error).message,
            retry: () => {
              if (!live) return;
              focusLesson.current = true;
              void load(true);
            },
          });
        }
      }
    }
    currentDetail.current = { id: selected, reload: () => void load(true) };
    void load(direct || cached?.lesson.status === 'generating');
    return () => {
      live = false;
      currentDetail.current = null;
      clearTimeout(timer);
    };
  }, [settings, session, selected, initialLessonId]);
  const focusLesson = useRef(!!initialLessonId);
  async function generate() {
    if (!validCounts) {
      setError('请填写有效题量，总数须在1至' + maximum + '之间。');
      return;
    }
    const payload = {
      topic: topic.trim(),
      level,
      choiceCount: Number(choiceCount),
      shortCount: Number(shortCount),
      background: true,
    };
    const signature = JSON.stringify(payload);
    const previous = generation.current;
    const failed = previous && (lesson?.id === previous.id
      ? lesson.status === 'error'
      : lessons.some((row) => row.id === previous.id && row.status === 'error'));
    if (previous?.signature !== signature || failed)
      generation.current = { signature, id: crypto.randomUUID() };
    const id = generation.current!.id;
    setBusy('generate');
    setError('');
    try {
      const r = await api<{ lesson: Lesson }>(
        settings,
        '/learning/lessons',
        {
          ...payload,
          id,
        },
        undefined,
        false,
        { timeout: 210000 },
      );
      if (r.lesson?.id !== id) throw new Error('生成回执不匹配，请核对学习记录。');
      if (generation.current?.id === id)
        generation.current = r.lesson.status === 'ready' ? null : { signature, id, accepted: true };
      setAPICache(settings, '/learning/lessons/' + r.lesson.id, r);
      if (alive.current) {
        focusLesson.current = true;
        setFormOpen(false);
        setSelected(r.lesson.id);
        setLesson(r.lesson);
        setTab('learn');
        await refresh('lessons');
      }
    } catch (e) {
      if (alive.current && (e as { status?: number }).status === 409) {
        // A lost response might hide a terminal failure. Only an exact lookup
        // can retire the existing id, and the next POST still needs a click.
        const record = await api<{ lesson: Lesson }>(
          settings, '/learning/lessons/' + encodeURIComponent(id), undefined, 'GET', false,
          { fresh: true },
        ).catch(() => null);
        if (!alive.current || generation.current?.id !== id) return;
        if (record?.lesson.id === id && record.lesson.status === 'error') {
          generation.current = null;
          setError('上次生成已失败。请核对内容，再点击“生成讲解与练习”新建。');
          return;
        }
      }
      if (alive.current) setError((e as Error).message);
    } finally {
      if (alive.current) setBusy('');
    }
  }
  async function grade(
    lessonId: string,
    questionId: string,
    answer: Answer,
    id: string,
    questionRevision?: number,
  ) {
    const r = await api<{ attempt: Attempt }>(
      settings,
      '/learning/attempts',
      {
        id,
        lessonId,
        questionId,
        ...(questionRevision ? { questionRevision } : {}),
        answer,
      },
      undefined,
      false,
      { timeout: 210000 },
    );
    if (r.attempt?.id !== id || r.attempt.lessonId !== lessonId || r.attempt.questionId !== questionId ||
        (r.attempt.questionRevision ?? 1) !== (questionRevision ?? 1))
      throw new Error('答题回执不匹配，请核对后重试。');
    if (alive.current) {
      confirmedGrades.current.set(r.attempt.id, r.attempt);
      setLesson(current => current?.id === lessonId ? withGrades(current, [r.attempt]) : current);
      if (currentDetail.current?.id === lessonId) currentDetail.current.reload();
    }
    // Answers change the detail and the wrong-answer queue, not the course
    // directory. Keep its loaded pages, selection, search and cursor intact.
    if (alive.current) await refresh('wrong', true);
    return r.attempt;
  }
  function clearLibraryFilters() {
    setLibraryQuery('');
    setLessonLevel('');
    setExploreOnly(false);
  }

  return {
    tab, setTab, viewKey, error, review, retryReview,
    filters: {
      libraryQuery, setLibraryQuery, lessonLevel, setLessonLevel, exploreOnly, setExploreOnly,
      clearLibraryFilters, questionKind, setQuestionKind, resolved, setResolved,
      wrongQuery, setWrongQuery, setWrongKind,
    },
    records: {
      lessons, wrong, settled, listErrors, lessonsNext, wrongNext, moreBusy, older, retryLoad,
    },
    current: { lesson, setLesson, selected, setSelected, failedLesson, focusLesson },
    form: {
      formOpen, setFormOpen, busy, topic, setTopic, level, setLevel, choiceCount, setChoiceCount,
      shortCount, setShortCount, levelLabel, levelName, countErrorId, maximum, total, validCounts, generate,
    },
    limits: { maximumDraft, setMaximumDraft, maximumNote, saveMaximum },
    quiz: { lessonId, quizList, quizPhases, reportQuizPhase, grade },
    practice: { practiceResults, setPracticeResults, alive },
  };
}

export type LearningState = ReturnType<typeof useLearningState>;

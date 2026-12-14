import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { BookOpen, ChevronUp, CircleCheck, ClipboardList, RotateCcw, Search } from 'lucide-react';
import { api } from '../data';
import { PiMarkdown } from '../PiMarkdown';
import type { Settings } from '../types';
import { wrongMatcher } from '../learning-wrong-find';
import { LearningPracticeSheet } from '../LearningPracticeSheet';
import { sourceProblem, wrongSource, type WrongSource } from '../learning-wrong-source';
import {
  keepPracticeResult,
  reviewKey,
  type Answer,
  type Attempt,
  type Lesson,
  type Wrong,
} from '../learning-review';
import { Pill, Skeleton, LoadFailed } from './controls';
import { Exercise, ReviewFeedback, rich } from './Exercise';
import type { LearningState } from './useLearningState';

function WrongFind({
  query, setQuery, matches, total, pending, resolved, partial, filtered, ready,
}: {
  query: string;
  setQuery: (query: string) => void;
  matches: ReadonlySet<Wrong>;
  ready: boolean;
  total: number;
  pending: number;
  resolved: boolean;
  partial: boolean;
  filtered: boolean;
}) {
  const [open, setOpen] = useState(!!query);
  const [composition, setComposition] = useState<string | null>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const sheetButton = useRef<HTMLButtonElement>(null);
  const sheetLabel = sheetOpen ? '收起自测单' : '生成自测单';
  const label = open ? '收起查找并清空错题关键词' : '查找错题';
  function clear() {
    setComposition(null);
    setQuery('');
    input.current?.focus({ preventScroll: true });
  }
  function close() {
    clear();
    setOpen(false);
    toggle.current?.focus({ preventScroll: true });
  }

  return <>
    <div className="learning-wrong-toolbar">
      <span className="learning-wrong-summary" role="status">
        {partial && <span>仅已加载</span>}
        {filtered ? <span>匹配 <b className="learning-num">{matches.size}</b> / {total} 题</span> : <>
          <span>待复习 <b className="learning-num">{pending}</b></span>
          {resolved && <span>已掌握 <b className="learning-num">{total - pending}</b></span>}
        </>}
      </span>
      <button type="button" className="page-link learning-sheet-toggle" ref={sheetButton}
        aria-expanded={sheetOpen} aria-label={sheetLabel} title={sheetLabel}
        aria-controls={sheetOpen ? 'learning-practice-sheet' : undefined}
        onClick={() => setSheetOpen(!sheetOpen)}>
        <ClipboardList size={15} aria-hidden="true" />自测单
      </button>
      <button id="learning-wrong-toggle" type="button" className="icon-btn" ref={toggle}
        aria-label={label} title={label} aria-expanded={open}
        aria-controls={open ? 'learning-wrong-find' : undefined}
        onClick={() => {
          if (open) return close();
          setOpen(true);
          requestAnimationFrame(() => input.current?.focus());
        }}>
        {open ? <ChevronUp aria-hidden="true" /> : <Search aria-hidden="true" />}
      </button>
    </div>
    {open && <div className="learning-wrong-find" id="learning-wrong-find" role="search" aria-label="查找错题">
      <input ref={input} className="standard-input" type="search" placeholder="查找题干或课程名"
        aria-label="按题干或课程名查找" autoComplete="off" autoCapitalize="none" spellCheck={false}
        value={composition ?? query}
        onCompositionStart={event => setComposition(event.currentTarget.value)}
        onCompositionEnd={event => {
          setComposition(null);
          setQuery(event.currentTarget.value);
        }}
        onChange={event => {
          if (composition !== null) setComposition(event.target.value);
          else setQuery(event.target.value);
        }}
        onKeyDown={event => {
          if (event.key !== 'Escape' || event.nativeEvent.isComposing || event.keyCode === 229 || composition !== null) return;
          event.preventDefault();
          event.stopPropagation();
          if (query) clear();
          else close();
        }}
      />
      {query && <button type="button" className="page-link" onClick={clear}>清空关键词</button>}
    </div>}
    {sheetOpen && <LearningPracticeSheet matches={matches} ready={ready} onClose={() => {
      setSheetOpen(false);
      sheetButton.current?.focus({ preventScroll: true });
      sheetButton.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    }} />}
  </>;
}

const sourceMessages = {
  missing: '找不到对应的课程或题目。',
  outdated: '题目版本已变化，无法核对原题的来源讲解。',
  empty: '这张知识卡片暂无讲解。',
  denied: '当前账号无法查看这张知识卡片。',
  error: '讲解读取失败，请稍后重试。',
};

function WrongSourceActions({ item, settings, children }: {
  item: Wrong;
  settings: Settings;
  children: ReactNode;
}) {
  const [source, setSource] = useState<WrongSource | { status: 'loading' } | null>(null);
  const request = useRef<AbortController | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useId();
  const expanded = !!source;
  useEffect(() => () => request.current?.abort(), []);
  // Leave room below the trigger only on explicit expansion. Never move the
  // page when a late response arrives while the learner is typing elsewhere.
  useLayoutEffect(() => {
    if (expanded) trigger.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  }, [expanded]);

  function close() {
    request.current?.abort();
    request.current = null;
    setSource(null);
    trigger.current?.focus({ preventScroll: true });
  }

  async function read() {
    if (request.current) return;
    const problem = sourceProblem(item);
    if (problem) return setSource({ status: problem });
    const controller = new AbortController();
    request.current = controller;
    setSource({ status: 'loading' });
    try {
      // A cancellable GET bypasses stored detail snapshots, including old grades.
      const response = await api<{ lesson: Lesson }>(
        settings, '/learning/lessons/' + encodeURIComponent(item.lessonId), undefined, 'GET', false,
        { signal: controller.signal, timeout: 15000 },
      );
      if (!controller.signal.aborted) setSource(wrongSource(item, response?.lesson));
    } catch (error) {
      if (controller.signal.aborted) return;
      const status = (error as { status?: number }).status;
      setSource({ status: status === 404 ? 'missing' : status === 401 || status === 403 ? 'denied' : 'error' });
    } finally {
      if (request.current === controller) request.current = null;
    }
  }

  return (
    <div className="learning-wrong-tools" onKeyDown={event => {
      if (source && event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        close();
      }
    }}>
      <div className="learning-wrong-actions">
        {children}
        <button type="button" className="page-link" ref={trigger}
          aria-expanded={expanded} aria-controls={expanded ? panel : undefined}
          onClick={() => source ? close() : void read()}>
          <BookOpen size={15} aria-hidden="true" />
          {source ? '收起讲解' : '查看讲解'}
        </button>
      </div>
      {source && (
        <section id={panel} className="learning-wrong-source" aria-label={`来源讲解 · ${item.title}`}
          tabIndex={source.status === 'ready' ? 0 : undefined}>
          {source.status === 'ready' ? (
            <>
              <h3>来源讲解 · {item.title}</h3>
              <PiMarkdown text={source.text} />
            </>
          ) : source.status === 'loading' ? (
            <span role="status">正在读取讲解…</span>
          ) : (
            <div className="learning-inline">
              <span role="status">{sourceMessages[source.status]}</span>
              {source.status === 'error' && (
                <button type="button" className="page-link" onClick={() => {
                  trigger.current?.focus({ preventScroll: true });
                  void read();
                }}>重试读取讲解</button>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  );
}

/** 错题本里的一道题：默认收起，点「重新练习」后展开作答区。 */
function WrongItem({
  item,
  settings,
  visible,
  viewKey,
  onGrade,
}: {
  item: Wrong;
  settings: Settings;
  visible: boolean;
  viewKey: string;
  onGrade: (answer: Answer, id: string) => Promise<Attempt>;
}) {
  const [open, setOpen] = useState(false);
  const practice = useId();
  if (!open && !visible) return null;
  return (
    <li hidden={!visible} className={visible ? 'page-card learning-card learning-wrong-item' : undefined}
      data-open={open} data-resolved={item.resolved}>
      {visible && <div className="learning-wrong-head">
        <span className="learning-wrong-icon" aria-hidden="true">
          {item.resolved ? <CircleCheck /> : <RotateCcw />}
        </span>
        <div className="learning-wrong-copy">
          <h2>{rich(item.question.prompt)}</h2>
          <p>
            来源：{item.title} · 答错 <b className="learning-num">{item.wrongCount}</b> 次 · 练习{' '}
            <b className="learning-num">{item.reviewCount}</b> 次
          </p>
        </div>
        {item.resolved ? <Pill tone="success">已掌握</Pill> : <Pill tone="warning">待复习</Pill>}
      </div>}
      {open && (
        <div className={visible ? 'learning-wrong-practice' : undefined} id={practice}>
          <Exercise
            hidden={!visible}
            key={reviewKey(item.lessonId, item.questionId, item.question.revision)}
            draftKey={viewKey + item.lessonId + item.questionId + ':' + (item.question.revision || 1)}
            question={{ ...item.question, id: item.questionId }}
            onGrade={onGrade}
          />
        </div>
      )}
      {visible && <WrongSourceActions
        key={JSON.stringify([viewKey, item.lessonId, item.questionId, item.question.revision ?? 1, sourceProblem(item)])}
        item={item} settings={settings}
      >
        <button
          type="button"
          className="secondary"
          aria-expanded={open}
          aria-controls={practice}
          onClick={() => setOpen(!open)}
        >
          <RotateCcw size={15} aria-hidden="true" />
          {open ? '收起练习' : '重新练习'}
        </button>
      </WrongSourceActions>}
    </li>
  );
}

export function WrongBook({ state, settings, openCards }: {
  state: Pick<LearningState, 'viewKey' | 'records' | 'filters' | 'quiz' | 'practice'>;
  settings: Settings;
  openCards: () => void;
}) {
  const {
    viewKey,
    records: { wrong, wrongNext, listErrors, settled, moreBusy, retryLoad, older },
    filters: { wrongQuery, setWrongQuery, setWrongKind, questionKind, resolved },
    practice: { practiceResults, setPracticeResults, alive },
    quiz: { grade },
  } = state;
  const pending = wrong.filter((w) => !w.resolved).length;
  const matchesWrong = wrongMatcher(wrongQuery, questionKind);
  const exercises = new Set(wrong.filter(matchesWrong));
  const listedPractice = new Set(practiceResults.length
    ? wrong.map(item => reviewKey(item.lessonId, item.questionId, item.question.revision))
    : []);
  return (
    <>
      {(!!wrong.length || !!wrongNext || !!wrongQuery) && (
        <WrongFind key={viewKey} query={wrongQuery} setQuery={setWrongQuery}
          total={wrong.length} matches={exercises} pending={pending} resolved={resolved}
          ready={settled.wrong && !listErrors.wrong}
          partial={!!wrongNext || !!listErrors.wrong || !settled.wrong}
          filtered={!!wrongQuery.trim() || !!questionKind} />
      )}
      {practiceResults.filter(matchesWrong).map(entry => (
        listedPractice.has(reviewKey(entry.lessonId, entry.question.id, entry.question.revision))
          ? null : (
            <section className="page-card learning-card learning-review-card"
              aria-label="本次练习结果" key={entry.result.id}>
              <div className="learning-review-head">
                <strong role="status">{entry.title} · 练习结果</strong>
                <button type="button" className="page-link"
                  onClick={() => setPracticeResults(old => old.filter(value => value !== entry))}>
                  关闭结果
                </button>
              </div>
              <ReviewFeedback entry={entry} />
            </section>
          )
      ))}
      {!settled.wrong && !wrong.length ? (
        <>
          <span className="sr-only" role="status">
            正在加载错题本
          </span>
          <Skeleton />
        </>
      ) : wrong.length || wrongNext ? (
        <section className="learning-wrong">
          <p className="learning-note">未达到 80 分自动收录，再练达到 80 分后标为已掌握。</p>
          <ul className="learning-wrong-list" hidden={!exercises.size}>
            {wrong.map((w) => (
              <WrongItem key={reviewKey(w.lessonId, w.questionId)} item={w} viewKey={viewKey}
                settings={settings} visible={exercises.has(w)}
                onGrade={async (answer, id) => {
                  const result = await grade(w.lessonId, w.questionId, answer, id, w.question.revision || 1);
                  if (alive.current) setPracticeResults(old => keepPracticeResult(old, w, result));
                  return result;
                }}
              />
            ))}
          </ul>
          {!exercises.size && (
            <div className="page-card learning-card learning-empty">
              <strong>已加载的错题中没有匹配项</strong>
              {wrongNext && <p>还有更早的错题，可继续加载。</p>}
              {questionKind && <button type="button" className="page-link"
                onClick={() => {
                  setWrongKind('');
                  const field = document.querySelector<HTMLInputElement>('#learning-wrong-find input');
                  (field ?? document.getElementById('learning-wrong-toggle'))?.focus();
                }}>查看全部题型</button>}
            </div>
          )}
          {wrongNext && (
            <button
              type="button"
              className="secondary"
              disabled={moreBusy || !settled.wrong}
              onClick={() => void older('wrong')}
            >
              {moreBusy ? '正在读取' : '加载更早错题'}
            </button>
          )}
        </section>
      ) : listErrors.wrong && !wrong.length ? (
        <div className="page-card">
          <LoadFailed what="错题本" onRetry={() => void retryLoad()} />
        </div>
      ) : (
        <div className="page-card learning-card learning-empty">
          <span className="learning-empty-icon" aria-hidden="true">
            <BookOpen />
          </span>
          <strong>错题本是空的</strong>
          <p>练习中答错的题会自动收进错题本；重新练习答对后标为已掌握。</p>
          <button type="button" className="secondary" onClick={openCards}>
            <BookOpen size={16} aria-hidden="true" />
            去知识卡片
          </button>
        </div>
      )}
    </>
  );
}

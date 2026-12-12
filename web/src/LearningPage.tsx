import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import {
  BookOpen,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CircleAlert,
  CircleCheck,
  ClipboardList,
  Compass,
  GraduationCap,
  CalendarCheck,
  ListFilter,
  History,
  LoaderCircle,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { api, dateLabel } from './data';
import { serverIdentity } from './session';
import { invalidateAPI, peekAPI, setAPICache } from './resource-cache';
import { PiMarkdown } from './PiMarkdown';
import { useBackLayer } from './back-navigation';
import { useOptionalMobilePanels } from './MobilePanels';
import { ToolbarPopover } from './shell/ToolbarPopover';
import { PageSectionPanel } from './PageSectionPanel';
import type { AuthSession, Settings } from './types';
import { findLibraryLessons } from './learning-library-find';
import { wrongMatcher } from './learning-wrong-find';
import { LearningPracticeSheet } from './LearningPracticeSheet';
import { sourceProblem, wrongSource, type WrongSource } from './learning-wrong-source';
import { lessonQuiz, type QuizPhase } from './learning-next-question';
import { useLearningReview } from './learning-review-session';
import {
  clearConfirmedAnswer,
  keepPracticeResult,
  withGrades,
  reviewKey,
  type Question,
  type Answer,
  type Attempt,
  type Lesson,
  type Wrong,
  type Reviewed,
  ROUND_SIZE,
} from './learning-review';
import './learning.css';

type Tone = 'accent' | 'success' | 'warning' | 'danger' | undefined;
const TABS = ['review', 'learn', 'wrong'] as const;
type Tab = (typeof TABS)[number];
// 学习的栏目。手机上从右侧栏目面板切换，不再在页面顶部占一行。
const LEARNING_SECTIONS = [
  { id: 'review', label: '今日复习', description: '优先练习易错题', icon: CalendarCheck },
  { id: 'learn', label: '知识卡片', description: '生成讲解或继续练习', icon: BookOpen },
  { id: 'wrong', label: '错题本', description: '做错过的题目', icon: RotateCcw },
] as const;
const LEVELS = [
  ['beginner', '从基础开始'],
  ['intermediate', '进阶理解'],
  ['advanced', '深入应用'],
] as const;
const LETTERS = 'ABCDEFGH';

const lastChoice = (attempt?: Attempt) =>
  attempt && 'choiceIndex' in attempt.answer ? attempt.answer.choiceIndex : null;
const lastText = (attempt?: Attempt) =>
  attempt && 'text' in attempt.answer ? attempt.answer.text : '';
/** 题干和选项里用反引号包住的内容显示为等宽的代码样式。 */
function rich(text: string) {
  return text.split(/(`[^`]+`)/).map((part, index) =>
    index % 2 ? (
      <code className="learning-code" key={index}>
        {part.slice(1, -1)}
      </code>
    ) : (
      part
    ),
  );
}

function Pill({ tone, children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span className="learning-pill" data-tone={tone}>
      {children}
    </span>
  );
}

function Inline({
  tone,
  title,
  text,
  action,
}: {
  tone: 'info' | 'success' | 'danger';
  title: string;
  text?: string;
  action?: ReactNode;
}) {
  return (
    <div
      className="learning-inline"
      data-tone={tone}
      role={tone === 'danger' ? 'alert' : 'status'}
    >
      <span className="learning-inline-icon" aria-hidden="true">
        {tone === 'danger' ? (
          <CircleAlert />
        ) : tone === 'success' ? (
          <CircleCheck />
        ) : (
          <LoaderCircle size={16} className="spin" />
        )}
      </span>
      <span className="learning-inline-copy">
        <b>{title}</b>
        {text && <span>{text}</span>}
        {action}
      </span>
    </div>
  );
}

function Progress({ done, total, label }: { done: number; total: number; label: string }) {
  return (
    <span
      className="learning-progress"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={total}
      aria-valuenow={done}
    >
      <span style={{ transform: `scaleX(${total ? Math.min(1, done / total) : 0})` }} />
    </span>
  );
}

function Explain({ result, question, id }: { result?: Attempt; question: Question; id: string }) {
  const [open, setOpen] = useState(false);
  if (!result) return null;
  const options = result.question?.options || question.options || [];
  return (
    <>
      <div className="learning-q-foot">
        <button
          type="button"
          className="page-link"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
        >
          <span>{open ? '收起解析' : '查看解析'}</span>
          <span className="learning-link-chevron" aria-hidden="true">
            <ChevronDown />
          </span>
        </button>
      </div>
      <div className="learning-explain-box" id={id} hidden={!open}>
        <b>答案与解析</b>
        {result.correctIndex !== undefined && (
          <p>
            <span className="learning-explain-label">正确答案</span>
            {LETTERS[result.correctIndex]}. {options[result.correctIndex]}
          </p>
        )}
        <PiMarkdown text={result.explanation} />
        {result.referenceAnswer && (
          <>
            <p>
              <span className="learning-explain-label">参考回答</span>
            </p>
            <PiMarkdown text={result.referenceAnswer} />
          </>
        )}
        {result.rubric && (
          <ul className="learning-rubric">
            {result.rubric.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}

function Exercise({
  question,
  latest,
  onGrade,
  draftKey,
  review,
  hidden,
  onPhase,
  index,
}: {
  question: Question;
  latest?: Attempt;
  onGrade: (answer: Answer, id: string) => Promise<Attempt>;
  draftKey: string;
  hidden?: boolean;
  onPhase?: (question: Question, phase?: QuizPhase) => void;
  review?: { offline: boolean; grading: boolean; reload: () => void };
  /** 有序号时显示题号、题型和作答状态（课程里）；没有时只显示题目（错题本里）。 */
  index?: number;
}) {
  const [draft] = useState(() => {
    try {
      const value = JSON.parse(sessionStorage.getItem(draftKey) || '{}');
      return latest && value?.attempt?.id === latest.id ? {} : value || {};
    } catch {
      return {};
    }
  });
  // 上一次判题未收到回执时，旧成绩不能锁住新答卷或迫使重试换号。
  const pending = !!draft.attempt?.id && draft.attempt.signature === JSON.stringify(
    question.kind === 'choice' ? { choiceIndex: draft.choice } : { text: draft.text },
  );
  const [choice, setChoice] = useState<number | null>(
      draft.choice !== undefined ? draft.choice : lastChoice(latest),
    ),
    [text, setText] = useState<string>(
      draft.text !== undefined ? draft.text : lastText(latest),
    ),
    [result, setResult] = useState(pending ? undefined : latest),
    [submitting, setBusy] = useState(false),
    [error, setError] = useState(pending ? '上次判题结果待核对。保持原答案提交会沿用原编号。' : '');
  const attempt = useRef<{ signature: string; id: string } | null>(draft.attempt || null),
    group = useId(),
    explainId = useId();
  // Refresh a confirmed grade in place. A response for another attempt
  // must never replace an open draft.
  useEffect(() => {
    if (!latest || submitting) return;
    if (attempt.current?.id === latest.id) {
      attempt.current = null;
      setError('');
      setResult(latest);
    } else if (!attempt.current && result) setResult(latest);
  }, [latest?.id, submitting]);
  function save() {
    try {
      if (review && choice === null && !text) {
        sessionStorage.removeItem(draftKey);
        return;
      }
      sessionStorage.setItem(draftKey, JSON.stringify({ choice, text, attempt: attempt.current }));
    } catch {}
  }
  useEffect(() => {
    if (!result) save();
    else {
      try { clearConfirmedAnswer(sessionStorage, draftKey, result.id); } catch {}
    }
  }, [draftKey, choice, text, result]);
  const answer: Answer = question.kind === 'choice' ? { choiceIndex: choice ?? -1 } : { text };
  const valid = question.kind === 'choice' ? choice !== null : !!text.trim();
  // 已有判题结果时先锁定选项，重新作答后才能改选。
  const busy = submitting || !!review?.grading;
  const locked = busy || !!result;
  const state = !result ? 'none' : result.passed ? 'correct' : 'wrong';
  // Only the lesson navigator needs this signal. Keep drafts and answers in Exercise.
  const phase = submitting ? 'grading' : error ? 'pending'
    : result && !latest ? (result.passed ? 'passed' : 'failed') : undefined;
  useLayoutEffect(() => {
    if (!onPhase || !phase) return;
    onPhase(question, phase);
    return () => onPhase(question);
  }, [onPhase, question, phase]);
  async function submit() {
    const signature = JSON.stringify(answer);
    if (attempt.current?.signature !== signature)
      attempt.current = { signature, id: crypto.randomUUID() };
    save();
    setBusy(true);
    setError('');
    try {
      const submittedId = attempt.current.id;
      const confirmed = await onGrade(answer, submittedId);
      if (confirmed.id !== submittedId) throw new Error('答题回执不匹配，请核对后重试。');
      // This attempt can settle after navigating away or starting a new draft.
      try { clearConfirmedAnswer(sessionStorage, draftKey, submittedId); } catch {}
      if (attempt.current?.id !== submittedId) return;
      attempt.current = null;
      setResult(confirmed);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  // 重新作答保留原来的选择，方便对照修改；只换掉判题请求的编号。
  function reset() {
    setResult(undefined);
    setError('');
    attempt.current = null;
    save();
  }
  // Keep the in-flight attempt and unsaved input alive without rendering hidden answers.
  if (hidden) return null;
  return (
    <article
      className="learning-q"
      data-state={state}
      tabIndex={index === undefined ? undefined : -1}
      aria-label={index === undefined ? question.prompt : `第 ${index + 1} 题：${question.prompt}`}
    >
      {index !== undefined && (
        <div className="learning-q-head">
          <span className="learning-q-no" aria-hidden="true">
            {String(index + 1).padStart(2, '0')}
          </span>
          <span className="learning-q-kind">{question.kind === 'choice' ? '单项选择' : '问答题'}</span>
          <span className="learning-q-status">
            {state === 'none' ? (
              <Pill>{submitting ? '判题中' : error ? '待核对' : '未作答'}</Pill>
            ) : state === 'correct' ? (
              <Pill tone="success">已掌握</Pill>
            ) : (
              <Pill tone="danger">待巩固</Pill>
            )}
          </span>
        </div>
      )}
      <h3 className="learning-q-prompt">{rich(question.prompt)}</h3>
      {question.kind === 'choice' ? (
        <fieldset disabled={locked} className="learning-options">
          <legend className="sr-only">选择一个答案</legend>
          {question.options?.map((option, i) => {
            const picked = (result ? lastChoice(result) : choice) === i,
              right = !!result && result.correctIndex === i,
              wrong = !!result && picked && !result.passed;
            return (
              <label
                key={i}
                className="learning-option"
                data-correct={right ? 'true' : undefined}
                data-pressed={picked ? 'true' : undefined}
              >
                <input
                  type="radio"
                  name={group}
                  checked={picked}
                  onChange={() => setChoice(i)}
                />
                <span className="learning-option-key" aria-hidden="true">
                  {LETTERS[i]}
                </span>
                <span className="learning-option-text">{rich(option)}</span>
                {(right || wrong) && (
                  <span className="learning-option-mark" aria-hidden="true">
                    {right ? <CircleCheck /> : <CircleAlert />}
                  </span>
                )}
              </label>
            );
          })}
        </fieldset>
      ) : (
        <div className="learning-short">
          <label className="field-label" htmlFor={explainId + '-answer'}>
            你的回答
          </label>
          <textarea
            id={explainId + '-answer'}
            aria-label="你的回答"
            className="standard-input"
            rows={3}
            maxLength={6000}
            value={result ? lastText(result) : text}
            onChange={(e) => setText(e.target.value)}
            disabled={locked}
            placeholder="用自己的话解释，也可以举例说明。"
          />
        </div>
      )}
      {!result && (
        <div className="learning-q-actions">
          <button
            type="button"
            className="primary"
            disabled={busy || !valid || review?.offline}
            onClick={() => void submit()}
          >
            {busy ? <LoaderCircle size={16} className="spin" aria-hidden="true" /> : null}
            {busy ? '正在判题' : '提交答案'}
          </button>
          {error && (
            <button type="button" className="secondary" disabled={busy} onClick={reset}>
              重新作答
            </button>
          )}
          {error && review && (
            <button type="button" className="page-link" disabled={busy || review.offline} onClick={review.reload}>
              重新读取题目
            </button>
          )}
        </div>
      )}
      {busy && (
        <div className="learning-feedback" data-tone="info" role="status">
          <b>
            <LoaderCircle size={14} className="spin" aria-hidden="true" />
            正在判题
          </b>
          {question.kind === 'short' && <p>问答题由 AI 按评分要点批改，通常需要一些时间。</p>}
        </div>
      )}
      {error && (
        <p role="alert" className="learning-field-error">
          {error} 如需重新生成判题请求，请先点“重新作答”。
        </p>
      )}
      {result && (
        <AttemptFeedback result={result} question={question} reset={reset} />
      )}
      <Explain result={result} question={question} id={explainId} />
    </article>
  );
}

function AttemptFeedback({
  result,
  question,
  reset,
}: {
  result: Attempt;
  question: Question;
  reset?: () => void;
}) {
  return (
    <section className="learning-feedback" data-tone={result.passed ? 'success' : 'danger'} aria-label="判题结果">
      <b>
        {result.passed ? <CircleCheck aria-hidden="true" /> : <CircleAlert aria-hidden="true" />}
        {result.score} / 100 · {result.passed ? '已掌握' : '加入错题本'}
      </b>
      <p>{result.feedback}</p>
      {(result.questionRevision || 1) !== (question.revision || 1) && (
        <p className="field-help">
          此结果属于第{result.questionRevision || 1}版题目，当前为第{question.revision || 1}
          版；历史分数保留，重新作答使用新版。
        </p>
      )}
      {(reset || result.method === 'ai') && (
        <div className="learning-feedback-actions">
          {reset && (
            <button type="button" className="page-link" onClick={reset}>
              重新作答
            </button>
          )}
          {result.method === 'ai' && <small>AI 按评分要点批改，80 分起视为掌握；请结合解析核对。</small>}
        </div>
      )}
    </section>
  );
}

function ReviewFeedback({ entry }: { entry: Reviewed }) {
  const { question, result } = entry;
  const explanation = useId();
  const choice = lastChoice(result);
  const answer = choice === null
    ? lastText(result)
    : `${LETTERS[choice]}. ${result.question?.options?.[choice] ?? question.options?.[choice] ?? ''}`;
  return (
    <div className="learning-review-feedback">
      <h3 className="learning-q-prompt">{rich(question.prompt)}</h3>
      <p className="learning-review-answer">你的回答 · {answer}</p>
      <AttemptFeedback result={result} question={question} />
      <Explain result={result} question={question} id={explanation} />
    </div>
  );
}

function ReviewPanel({
  review,
  viewKey,
  grade,
  filtered,
  paginated,
  generating,
  failed,
  retry,
  openCards,
}: {
  review: ReturnType<typeof useLearningReview>;
  viewKey: string;
  grade: (lessonId: string, questionId: string, answer: Answer, id: string, revision: number) => Promise<Attempt>;
  filtered: boolean;
  paginated: boolean;
  generating: boolean;
  failed: boolean;
  retry: () => void;
  openCards: () => void;
}) {
  const { active, next, result, round, total, full, history, offline, problem, loading, grading, note } = review;
  const current = active || next;
  const done = round.length;
  const finished = done > 0 && (full || (!next && (!active || !!result)));
  const heading = useRef<HTMLHeadingElement>(null);
  const focusOnChange = useRef(false);
  useLayoutEffect(() => {
    if (!focusOnChange.current) return;
    focusOnChange.current = false;
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: 'start' });
  }, [active, result, problem, note]);

  const start = () => {
    focusOnChange.current = true;
    void review.proceed();
  };
  const prompt = !active ? '继续复习' : full ? '开始下一轮' : '下一题';
  return (
    <section className="learning-review" aria-label="继续复习">
      {offline && (
        <p className="learning-note" role="status">
          网络已断开。可以查看已加载的题目和反馈，恢复连接后再提交。
        </p>
      )}
      {current || done ? (
        <div
          className={`page-card learning-card learning-review-card${current?.source === 'wrong' && !result ? ' learning-wrong-item' : ''}`}
          data-resolved={current?.source === 'wrong' && !result ? 'false' : undefined}
        >
          <div className="learning-review-head">
            <h2 ref={heading} tabIndex={-1}>
              <CalendarCheck size={17} aria-hidden="true" />
              {finished ? '本轮完成' : result ? '本题反馈' : '继续复习'}
            </h2>
            <span role="status" className="learning-review-count">
              本轮已答 {done} / {total} 项
            </span>
          </div>
          <Progress done={done} total={total} label="本轮进度" />
          {result ? (
            <ReviewFeedback entry={result} />
          ) : current && (
            <>
              <div className="learning-review-context">
                <strong>{current.title}</strong>
                <p className="learning-note">{current.reason}</p>
              </div>
              {active ? (
                <>
                  {active.question.kind === 'short' && (
                    <p className="learning-note">提交问答题后会使用 AI 判题。</p>
                  )}
                  <Exercise
                    key={reviewKey(active.lessonId, active.question.id, active.question.revision)}
                    draftKey={viewKey + ':review:' + reviewKey(active.lessonId, active.question.id, active.question.revision)}
                    question={active.question}
                    review={{ offline, grading, reload: retry }}
                    onGrade={(answer, id) => {
                      focusOnChange.current = true;
                      return review.submit(() =>
                        grade(active.lessonId, active.question.id, answer, id, active.question.revision || 1),
                      );
                    }}
                  />
                </>
              ) : current.question && (
                <h3 className="learning-q-prompt">{rich(current.question.prompt)}</h3>
              )}
            </>
          )}
          {note && <p className="learning-note" role="status">{note}</p>}
          {problem && (
            <div className="page-alert" role="alert">
              <span>{problem}</span>
              <button type="button" className="page-link" onClick={retry}>重新加载</button>
            </div>
          )}
          {finished && (
            <p className="learning-note">
              本轮掌握 {round.filter((item) => item.result.passed).length} 题，未掌握的题可以在错题本中再练。
            </p>
          )}
          {result && next && (
            <p className="learning-note">{full ? '下一轮' : '接下来'} · {next.title}</p>
          )}
          {(!active || result) && next && (
            <button
              className="primary learning-review-next"
              type="button"
              onClick={start}
              disabled={loading || (offline && !next.question)}
            >
              {loading ? <LoaderCircle className="spin" size={16} /> : <ArrowRight size={16} />}
              {loading ? '正在读取题目' : problem ? '重试读取' : prompt}
            </button>
          )}
          {!active && (
            <p className="learning-note">
              每轮最多 {ROUND_SIZE} 项，先练较久没练的错题，再从探索卡片中选题。
              {paginated && '仅根据已加载的记录推荐。'}
            </p>
          )}
        </div>
      ) : failed ? (
        <LoadFailed what="复习记录" onRetry={retry} />
      ) : (
        <div className="page-card learning-card learning-empty">
          <strong ref={heading} tabIndex={-1}>
            {generating ? '探索练习正在生成' : filtered ? '没有符合筛选条件的题目' : '当前没有待复习的题目'}
          </strong>
          <p role="status">
            {note || (generating ? '可在下方查看生成进度。' : '可以先打开知识卡片，练习后再来复习。')}
          </p>
          <button type="button" className="secondary" onClick={openCards}>去知识卡片</button>
        </div>
      )}
      {history.length > 0 && (
        <section className="page-card learning-card learning-review-history" aria-label="回看作答">
          <h2><History size={16} aria-hidden="true" />回看作答 · {history.length}</h2>
          {history.slice().reverse().map((entry, index) => (
            <details key={entry.result.id}>
              <summary>
                第 {history.length - index} 题 · {entry.title} · {entry.result.passed ? '已掌握' : '待巩固'}
              </summary>
              <ReviewFeedback entry={entry} />
            </details>
          ))}
        </section>
      )}
    </section>
  );
}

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

/** 读取失败：说明是没加载出来，而不是没有记录。 */
function LoadFailed({ what, onRetry }: { what: string; onRetry: () => void }) {
  return (
    <div className="page-empty">
      <span className="page-empty-icon" aria-hidden="true">
        <CircleAlert />
      </span>
      <strong>{what}没有加载出来</strong>
      <p>请检查与服务器的连接，然后重新加载。</p>
      <button type="button" className="secondary" onClick={onRetry}>
        重新加载
      </button>
    </div>
  );
}

function Skeleton() {
  const lines = (wide = false) => (
    <span className="learning-skel-lines">
      {wide && <span className="learning-skel learning-skel-title" />}
      <span className="learning-skel" />
      <span className="learning-skel" />
      <span className="learning-skel learning-skel-mid" />
    </span>
  );
  return (
    <div className="learning-skeleton" aria-hidden="true">
      <div className="page-card learning-card learning-skel-body">{lines(true)}</div>
      <div className="page-card learning-card">
        <span className="learning-skel-row">
          <span className="learning-skel learning-skel-icon" />
          {lines()}
        </span>
        <span className="learning-skel-row">
          <span className="learning-skel learning-skel-icon" />
          {lines()}
        </span>
      </div>
    </div>
  );
}

function LibraryHeader({ query, setQuery, exploreOnly, setExploreOnly, level, matches, total, more, clear }: {
  query: string;
  setQuery: (text: string) => void;
  exploreOnly: boolean;
  setExploreOnly: (value: boolean) => void;
  level: string;
  matches: number;
  total: number;
  more: boolean;
  clear: () => void;
}) {
  const [open, setOpen] = useState(!!query);
  const [composition, setComposition] = useState<string | null>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const active = !!query.trim() || exploreOnly || !!level;
  const label = open ? '收起查找并清空关键词' : '查找课程';

  function reset() {
    clear();
    (field.current ?? toggle.current)?.focus({ preventScroll: true });
  }

  function close() {
    setComposition(null);
    setQuery('');
    setOpen(false);
    toggle.current?.focus({ preventScroll: true });
  }

  return <>
    <div className="page-card-head learning-library-head">
      <h2 id="learning-records-title">
        <History size={16} aria-hidden="true" />
        学习记录
      </h2>
      {(total > 0 || more) && <>
        <small role="status">{active && '匹配 '}{matches} 条{more && ' · 仅已加载'}</small>
        <button type="button" className="icon-btn" ref={toggle}
          aria-label={label} title={label} aria-expanded={open}
          aria-controls={open ? 'learning-library-find' : undefined}
          onClick={() => {
            if (open) return close();
            setOpen(true);
            requestAnimationFrame(() => field.current?.focus());
          }}>
          {open ? <ChevronUp aria-hidden="true" /> : <Search aria-hidden="true" />}
        </button>
      </>}
    </div>
    {open && (total > 0 || more) && (
      <div id="learning-library-find" className="learning-library-find" role="search" aria-label="查找学习记录">
        <input ref={field} className="standard-input" type="search"
          aria-label="按课程标题或主题查找" placeholder="查找已加载的标题或主题"
          autoComplete="off" spellCheck={false} autoCapitalize="none"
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
            if (event.nativeEvent.isComposing || event.keyCode === 229 || composition !== null) return;
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              if (query) setQuery('');
              else close();
            }
          }}
        />
        <button type="button" className="secondary" aria-pressed={exploreOnly}
          onClick={() => setExploreOnly(!exploreOnly)}>
          <Compass aria-hidden="true" />来自探索
        </button>
        {level && <small>{LEVELS.find(([value]) => value === level)?.[1]}</small>}
        {active && matches > 0 && (
          <button type="button" className="page-link" onClick={reset}>清除条件</button>
        )}
      </div>
    )}
    {!matches && (total > 0 || more) && (
      <div className="learning-empty learning-library-empty">
        <strong>{more ? '已加载的课程中没有匹配的卡片' : '没有匹配的课程'}</strong>
        {more && <p>还有更早的记录，可继续加载。</p>}
        {active && <button type="button" className="page-link" onClick={reset}>查看全部卡片</button>}
      </div>
    )}
  </>;
}

export function LearningPage({
  settings,
  session,
  login,
  initialLessonId,
}: {
  settings: Settings;
  session: AuthSession | null;
  login: () => void;
  initialLessonId?: string;
}) {
  const mobilePanels = useOptionalMobilePanels();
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
  const tabbar = useRef<HTMLDivElement>(null),
    head = useRef<HTMLElement>(null),
    opened = useRef(false);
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
  useLayoutEffect(() => {
    if (!focusLesson.current || tab !== 'learn' || !lesson || lesson.id !== selected) return;
    const title = document.getElementById('learning-lesson-title');
    if (!title) return;
    title.focus({ preventScroll: true });
    title.scrollIntoView({ block: 'start' });
    focusLesson.current = false;
  }, [lesson, selected, tab, formOpen]);
  // 切换标签页时指示条滑到当前标签下方。
  useLayoutEffect(() => {
    const bar = tabbar.current?.querySelector<HTMLElement>('.learning-tab-bar');
    const current = tabbar.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    if (!bar || !current) return;
    bar.style.transform = `translate3d(${current.offsetLeft}px, 0, 0) scaleX(${current.offsetWidth / 100})`;
  }, [tab, lessons.length, wrong.length]);
  // 页面滚过头部的距离时，切换标签页后回到头部下方，标签行和新面板一起进入视野。
  useEffect(() => {
    if (!opened.current) {
      opened.current = true;
      return;
    }
    const element = head.current;
    if (!element) return;
    const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
    if (!element.offsetParent) {
      if (window.scrollY > 0) requestAnimationFrame(() => window.scrollTo({ top: 0, behavior }));
      return;
    }
    const top = element.getBoundingClientRect().bottom + window.scrollY + 12;
    if (window.scrollY > top) window.scrollTo({ top, behavior });
  }, [tab]);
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
  function switchTab(next: Tab, focus = false) {
    setTab(next);
    if (focus)
      tabbar.current?.querySelector<HTMLElement>(`[data-tab="${next}"]`)?.focus({ preventScroll: true });
  }
  function tabKeys(event: KeyboardEvent<HTMLButtonElement>) {
    let next: Tab | null = null;
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft')
      next = TABS[(TABS.indexOf(tab) + (event.key === 'ArrowRight' ? 1 : -1) + TABS.length) % TABS.length];
    else if (event.key === 'Home') next = 'review';
    else if (event.key === 'End') next = 'wrong';
    else return;
    event.preventDefault();
    switchTab(next, true);
  }
  if (!session)
    return (
      <section className="surface">
        <h1>学习</h1>
        <p>登录后保存课程、答题记录和错题本，在各台设备接着学习。</p>
        <button className="primary" onClick={login}>
          登录并开始学习
        </button>
      </section>
    );
  const pending = wrong.filter((w) => !w.resolved).length;
  const generating = busy === 'generate';
  const { items: questions, answered, mastered, next, grading, pending: uncertain } = lessonQuiz(lesson, quizPhases);
  function continueQuiz() {
    if (next === undefined || lessonId !== selected) return;
    const target = quizList.current?.children.item(next);
    if (!(target instanceof HTMLElement)) return;
    // Focus the question first. Tab enters the saved choice or text field without editing it.
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'start', behavior: 'instant' });
  }
  const cards = findLibraryLessons(lessons, libraryQuery, lessonLevel, exploreOnly);
  function clearLibraryFilters() {
    setLibraryQuery('');
    setLessonLevel('');
    setExploreOnly(false);
  }
  const matchesWrong = wrongMatcher(wrongQuery, wrongKind);
  const exercises = new Set(tab === 'wrong' ? wrong.filter(matchesWrong) : []);
  const listedPractice = new Set(tab === 'wrong' && practiceResults.length
    ? wrong.map(item => reviewKey(item.lessonId, item.questionId, item.question.revision))
    : []);
  const exploreReview = lessons.filter((item) => item.source === 'explore');
  const showExploreReview = tab === 'review' && exploreReview.length > 0;
  const running = lessons.filter((item) => item.status === 'generating').length;
  const noRecords = !lessons.length && !wrong.length;
  const listError = [
    tab !== 'wrong' && listErrors.lessons && `学习记录读取失败（${listErrors.lessons}）`,
    tab !== 'learn' && listErrors.wrong && `错题本读取失败（${listErrors.wrong}）`,
  ].filter(Boolean).join(' · ');
  const showReload = tab === 'review' ? !noRecords || !!review.active
    : tab === 'learn' ? !!lessons.length : !!wrong.length;
  const sectionCounts: Partial<Record<Tab, number>> = {
    ...(settled.lessons && !lessonsNext && !listErrors.lessons ? { learn: lessons.length } : {}),
    ...(settled.wrong && !wrongNext && !listErrors.wrong ? { wrong: pending } : {}),
  };
  return (
    <div className="learning-page page-kit">
      {mobilePanels && (
        <PageSectionPanel
          title="学习栏目"
          trigger={LEARNING_SECTIONS.find((item) => item.id === tab)?.label ?? '知识卡片'}
          sections={LEARNING_SECTIONS.map(({ id, label, description, icon: Icon }) => ({
            id,
            label,
            description,
            icon: <Icon size={19} aria-hidden="true" />,
            ...(sectionCounts[id] === undefined ? {} : { count: sectionCounts[id] }),
          }))}
          active={tab}
          onSelect={(id) => switchTab(id as Tab)}
        />
      )}
      <header className="learning-head" ref={head}>
        <span className="learning-head-icon" aria-hidden="true">
          <GraduationCap size={22} />
        </span>
        <div className="learning-head-copy">
          <h1>学习</h1>
          <p>从知识卡片继续练习，或复习还没掌握的题目。</p>
        </div>
      </header>
      <div className="learning-tabbar">
        <div className="learning-tabs" role="tablist" aria-label="学习功能" ref={tabbar}>
          {LEARNING_SECTIONS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              role="tab"
              className="learning-tab"
              data-tab={id}
              id={`learning-tab-${id}`}
              aria-selected={tab === id}
              aria-controls="learning-panel"
              tabIndex={tab === id ? 0 : -1}
              onClick={() => switchTab(id)}
              onKeyDown={tabKeys}
            >
              <Icon size={16} aria-hidden="true" />
              <span>{label}</span>
              {id === 'wrong' && sectionCounts.wrong !== undefined && (
                <span className="learning-tab-count" aria-label={`${pending} 道待复习`}>
                  {pending}
                </span>
              )}
            </button>
          ))}
          <span className="learning-tab-bar" aria-hidden="true" />
        </div>
        {tab === 'learn' && (
          <button
            type="button"
            className="page-link learning-new"
            aria-expanded={formOpen}
            aria-controls="learning-create"
            onClick={() => {
              setFormOpen(!formOpen);
              if (!formOpen)
                requestAnimationFrame(() =>
                  document.getElementById('learning-create')?.scrollIntoView({ block: 'nearest' }),
                );
            }}
          >
            <Sparkles size={16} aria-hidden="true" />
            {formOpen ? '收起表单' : '生成新的讲解'}
          </button>
        )}
        {(generating || running > 0) && (
          <small className="learning-running" role="status">
            <LoaderCircle size={14} className="spin" aria-hidden="true" />
            {generating ? '提交中' : `${running} 份生成中`}
          </small>
        )}
        {tab !== 'review' && (review.grading || review.loading) && (
          <small className="learning-running" role="status">
            <LoaderCircle size={14} className="spin" aria-hidden="true" />
            {review.grading ? '复习判题中' : '复习读取中'}
          </small>
        )}
        <ToolbarPopover
          key={tab}
          label="筛选学习内容"
          icon={<ListFilter size={18} />}
          active={
            tab === 'learn'
              ? !!lessonLevel || exploreOnly || !!libraryQuery.trim()
              : !!questionKind || (tab === 'wrong' && (resolved || !!wrongQuery.trim()))
          }
        >
          {(close) => (
            <>
              {tab === 'learn' ? (
                <>
                  <label className="learning-field">
                    <span>课程难度</span>
                    <select
                      className="standard-input"
                      value={lessonLevel}
                      onChange={(event) => setLessonLevel(event.target.value)}
                    >
                      <option value="">全部难度</option>
                      {LEVELS.map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="learning-check">
                    <input
                      type="checkbox"
                      checked={exploreOnly}
                      onChange={(event) => setExploreOnly(event.target.checked)}
                    />
                    只看来自探索
                  </label>
                </>
              ) : (
                <>
                  <label className="learning-field">
                    <span>题型</span>
                    <select
                      className="standard-input"
                      value={questionKind}
                      onChange={(event) => setQuestionKind(event.target.value)}
                    >
                      <option value="">全部题型</option>
                      <option value="choice">选择题</option>
                      <option value="short">简答题</option>
                    </select>
                  </label>
                  {tab === 'wrong' && (
                    <label className="learning-check">
                      <input
                        type="checkbox"
                        checked={resolved}
                        onChange={(event) => setResolved(event.target.checked)}
                      />
                      包含已掌握的题目
                    </label>
                  )}
                </>
              )}
              <button
                type="button"
                onClick={() => {
                  if (tab === 'learn') {
                    clearLibraryFilters();
                  } else {
                    setQuestionKind('');
                    if (tab === 'wrong') {
                      setWrongQuery('');
                      setResolved(false);
                    }
                  }
                  close();
                }}
              >
                清除筛选
              </button>
            </>
          )}
        </ToolbarPopover>
      </div>
      {error && <div className="page-alert" role="alert">{error}</div>}
      {listError && (
        <div className="page-alert" role="alert">
          <span>{listError}</span>
          {showReload && (
            <button type="button" className="secondary" onClick={() => void retryLoad()}>
              重新加载
            </button>
          )}
        </div>
      )}
      {tab === 'learn' && failedLesson && (
        <div className="page-alert" role="alert">
          <span>{failedLesson.message}</span>
          <button type="button" className="secondary" onClick={failedLesson.retry}>
            重新读取课程
          </button>
        </div>
      )}
      <div
        className="learning-panel"
        role="tabpanel"
        id="learning-panel"
        aria-labelledby={`learning-tab-${tab}`}
        key={tab}
      >
        {tab === 'wrong' && (!!wrong.length || !!wrongNext || !!wrongQuery) && (
          <WrongFind key={viewKey} query={wrongQuery} setQuery={setWrongQuery}
            total={wrong.length} matches={exercises} pending={pending} resolved={resolved}
            ready={settled.wrong && !listErrors.wrong}
            partial={!!wrongNext || !!listErrors.wrong || !settled.wrong}
            filtered={!!wrongQuery.trim() || !!questionKind} />
        )}
        {tab === 'wrong' && practiceResults.filter(matchesWrong).map(entry => (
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
        {tab === 'review' && (
          (!settled.wrong || !settled.lessons) && noRecords && !listError && !review.active
            ? <Skeleton />
            : <ReviewPanel
                review={review}
                grade={grade}
                viewKey={viewKey}
                filtered={!!questionKind}
                paginated={!!wrongNext || !!lessonsNext}
                generating={exploreReview.some((item) => item.status === 'generating')}
                failed={!!listError && noRecords}
                retry={retryReview}
                openCards={() => switchTab('learn')}
              />
        )}
        {showExploreReview && (
          <section className="page-card learning-card learning-explore-review" aria-label="探索复习队列">
            <div className="page-card-head">
              <h2><BookOpen size={16} aria-hidden="true" />来自探索</h2>
              <button type="button" className="page-link" onClick={() => {
                setLibraryQuery('');
                setLessonLevel('');
                setExploreOnly(true);
                switchTab('learn', true);
              }}>查看探索卡片</button>
            </div>
            <ul className="learning-record-list">
              {exploreReview.slice(0, 5).map((item) => (
                <li className="learning-record" key={item.id}>
                  <button type="button" className="learning-explore-open" onClick={() => {
                    focusLesson.current = true;
                    setFormOpen(false);
                    if (item.id === failedLesson?.id) failedLesson.retry();
                    setSelected(item.id);
                    switchTab('learn');
                  }}>
                    <strong>{item.title}</strong>
                    <span>{item.status === 'generating' ? '生成中 · 查看进度'
                      : item.status === 'error' ? '生成失败 · 查看说明' : '开始练习'}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
        {tab === 'learn' ? (
          <>
            <form
              id="learning-create"
              hidden={!formOpen}
              className="page-card learning-card learning-card-sectioned learning-form"
              noValidate
              aria-labelledby="learning-form-title"
              onSubmit={(e) => {
                e.preventDefault();
                void generate();
              }}
            >
              <div className="page-card-head">
                <h2 id="learning-form-title">
                  <Sparkles size={16} aria-hidden="true" />
                  生成新的讲解
                </h2>
                <small>讲解与练习 · 在后台生成</small>
              </div>
              <div className="learning-form-body">
                <label className="learning-field">
                  <span>想学习的知识点</span>
                  <textarea
                    aria-label="想学习的知识点"
                    className="standard-input"
                    rows={2}
                    maxLength={2000}
                    value={topic}
                    onChange={(e) => setTopic(e.target.value)}
                    placeholder="例如：Python装饰器、哈希表冲突处理、英语虚拟语气"
                    required
                    minLength={2}
                  />
                </label>
                <div className="learning-form-row">
                  <div className="learning-field learning-field-level">
                    <span id={levelLabel}>程度</span>
                    <div className="learning-seg" role="radiogroup" aria-labelledby={levelLabel}>
                      {LEVELS.map(([value, text]) => (
                        <label key={value}>
                          <input
                            type="radio"
                            name={levelName}
                            value={value}
                            checked={level === value}
                            onChange={() => setLevel(value)}
                          />
                          <span>{text}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                  <label className="learning-field">
                    <span>选择题数量</span>
                    <input
                      aria-label="选择题数量"
                      className="standard-input"
                      type="number"
                      inputMode="numeric"
                      min={0}
                      max={maximum}
                      step={1}
                      required
                      aria-invalid={!validCounts}
                      aria-describedby={validCounts ? undefined : countErrorId}
                      value={choiceCount}
                      onChange={(e) => setChoiceCount(e.target.value)}
                    />
                  </label>
                  <label className="learning-field">
                    <span>问答题数量</span>
                    <input
                      aria-label="问答题数量"
                      className="standard-input"
                      type="number"
                      inputMode="numeric"
                      min={0}
                      max={maximum}
                      step={1}
                      required
                      aria-invalid={!validCounts}
                      aria-describedby={validCounts ? undefined : countErrorId}
                      value={shortCount}
                      onChange={(e) => setShortCount(e.target.value)}
                    />
                  </label>
                </div>
                <p className="learning-note">
                  共 <b className="learning-num">{Number.isFinite(total) ? total : '—'}</b> 题，上限{' '}
                  <b className="learning-num">{maximum}</b>{' '}
                  题。两类题可任意分配；先生成完整讲解，再每批最多 8 题准备练习，离开页面后继续生成。
                </p>
                {!validCounts && (
                  <p className="learning-field-error" id={countErrorId}>
                    题量总数需要在 1 到 {maximum} 之间，两类题都不能是负数。
                  </p>
                )}
                <div className="learning-form-actions">
                  <button
                    type="submit"
                    className="primary"
                    disabled={!!busy || topic.trim().length < 2 || !validCounts}
                  >
                    {busy ? (
                      <LoaderCircle size={16} className="spin" aria-hidden="true" />
                    ) : (
                      <GraduationCap size={16} aria-hidden="true" />
                    )}
                    {generating ? '正在准备讲解和题目' : '生成讲解与练习'}
                  </button>
                </div>
                {generating && (
                  <Inline tone="info" title={`正在生成「${topic.trim()}」`} text="讲解和题目在后台准备，完成后会自动打开。" />
                )}
              </div>
            </form>
            {!settled.lessons && !lessons.length ? (
              <>
                <span className="sr-only" role="status">
                  正在加载学习记录
                </span>
                <Skeleton />
              </>
            ) : (
              <>
                {lesson && (
                  <section className="page-card learning-card learning-lesson" aria-labelledby="learning-lesson-title">
                    <div className="learning-lesson-head">
                      <div className="learning-lesson-heading">
                        <span className="learning-kicker">讲解与题目</span>
                        <h2 id="learning-lesson-title" tabIndex={-1}>{lesson.title}</h2>
                        <p className="learning-lesson-meta">
                          {lesson.status === 'ready' ? '讲解与练习已保存'
                            : lesson.status === 'error' ? '练习生成失败' : '讲解已保存 · 练习准备中'} ·{' '}
                          {dateLabel(lesson.createdAt)}生成
                          {lesson.source === 'explore' && <Pill tone="accent">来自探索</Pill>}
                          <button
                            type="button"
                            className="page-link"
                            onClick={() => {
                              setSelected('');
                              setLesson(null);
                            }}
                          >
                            返回学习记录
                          </button>
                        </p>
                      </div>
                      {lesson.status === 'ready' && questions.length > 0 && (
                        <span
                          className="learning-lesson-score learning-num"
                          aria-label={`共 ${questions.length} 题，其中 ${mastered} 题已掌握`}
                        >
                          已掌握 {mastered} / {questions.length}
                        </span>
                      )}
                    </div>
                    <div className="learning-explain">
                      <h3 className="learning-subhead">讲解</h3>
                      {lesson.status === 'generating' && (
                        <p className="learning-generating" role="status">
                          <span>
                            {lesson.progress?.stage === 'planning'
                              ? '讲解已保存，正在规划整套题目的覆盖与难度'
                              : lesson.progress?.stage === 'questions' ||
                                  lesson.progress?.stage === 'repair'
                                ? '讲解已保存，正在分批准备练习'
                                : '正在准备详细讲解'}
                          </span>
                          <span className="learning-num">
                            {lesson.progress?.completed || 0} / {lesson.progress?.total || total} 题
                          </span>
                        </p>
                      )}
                      {lesson.status === 'generating' && (
                        <Progress
                          done={lesson.progress?.completed || 0}
                          total={lesson.progress?.total || total}
                          label="生成进度"
                        />
                      )}
                      {lesson.error && (
                        <Inline
                          tone="danger"
                          title="生成未完成"
                          text={`${lesson.error} 可以回到上方填写同样的知识点，重新发起生成。`}
                        />
                      )}
                      {lesson.explanation && <PiMarkdown text={lesson.explanation} />}
                    </div>
                    {questions.length > 0 && (
                      <>
                        <div className="learning-quiz-head">
                          <h3 className="learning-subhead">
                            检验理解<span className="learning-quiz-total learning-num">{questions.length} 题</span>
                          </h3>
                          <div className="learning-quiz-resume">
                            <span className="learning-quiz-progress learning-num" role="status">
                              已作答 {answered} / {questions.length}
                              {grading > 0 && <> · {grading} 题判题中</>}
                              {uncertain > 0 && <> · {uncertain} 题待核对</>}
                            </span>
                            {next !== undefined && lesson.id === selected && (
                              <button type="button" className="page-link learning-quiz-next" onClick={continueQuiz}>
                                继续答题 · 第 {next + 1} 题 <ArrowRight size={15} aria-hidden="true" />
                              </button>
                            )}
                          </div>
                        </div>
                        <ol className="learning-questions" ref={quizList}>
                          {questions.map(({ key, question: q, latest }, index) => (
                            <Exercise
                              key={key}
                              index={index}
                              onPhase={reportQuizPhase}
                              draftKey={viewKey + lesson.id + q.id + ':' + (q.revision || 1)}
                              question={q}
                              latest={latest}
                              onGrade={(answer, id) => grade(lesson.id, q.id, answer, id, q.revision || 1)}
                            />
                          ))}
                        </ol>
                      </>
                    )}
                  </section>
                )}
                <section className="page-card learning-card learning-card-sectioned learning-records" aria-labelledby="learning-records-title">
                  <LibraryHeader
                    query={libraryQuery} setQuery={setLibraryQuery} level={lessonLevel}
                    exploreOnly={exploreOnly} setExploreOnly={setExploreOnly}
                    total={lessons.length} matches={cards.length} more={!!lessonsNext}
                    clear={clearLibraryFilters}
                  />
                  {cards.length ? (
                    <ul className="learning-record-list">
                      {cards.map((l) => (
                        <li className="learning-record" data-status={l.status} key={l.id}>
                          <button
                            type="button"
                            className="learning-record-row"
                            aria-current={selected === l.id ? 'true' : undefined}
                            onClick={() => {
                              if (failedLesson?.id === l.id) {
                                failedLesson.retry();
                              } else if (selected === l.id && lesson) {
                                document.getElementById('learning-lesson-title')?.scrollIntoView({ block: 'start' });
                              } else {
                                focusLesson.current = true;
                                setSelected(l.id);
                              }
                            }}
                          >
                            <span className="learning-record-icon" aria-hidden="true">
                              {l.status === 'generating' ? (
                                <LoaderCircle size={16} className="spin" />
                              ) : l.status === 'ready' ? (
                                <BookOpen />
                              ) : (
                                <CircleAlert />
                              )}
                            </span>
                            <span className="learning-record-copy">
                              {l.source === 'explore' && <small className="learning-source">来自探索</small>}
                              <b>{l.title}</b>
                              {libraryQuery.trim() && l.topic && l.topic !== l.title && (
                                <small className="learning-library-topic">{l.topic}</small>
                              )}
                              <small>
                                {l.status === 'ready'
                                  ? '讲解与练习已保存'
                                  : l.status === 'generating'
                                    ? '讲解已保存 · 正在准备练习'
                                    : '生成未完成 · 部分内容保留'}
                              </small>
                              {l.status === 'generating' && (
                                <>
                                  <Progress
                                    done={l.progress?.completed || 0}
                                    total={l.progress?.total || 0}
                                    label={`「${l.topic}」的生成进度`}
                                  />
                                  <span className="learning-progress-text">
                                    已准备 {l.progress?.completed || 0} / {l.progress?.total || 0} 题
                                  </span>
                                </>
                              )}
                            </span>
                            <span className="learning-record-side">
                              {l.status === 'ready' ? (
                                <Pill tone="success">已完成</Pill>
                              ) : l.status === 'generating' ? (
                                <Pill tone="accent">生成中</Pill>
                              ) : (
                                <Pill tone="danger">生成失败</Pill>
                              )}
                              <time className="learning-record-time" dateTime={l.createdAt}>
                                {dateLabel(l.createdAt)}
                              </time>
                              <span className="page-link learning-record-toggle">
                                <span>{selected === l.id ? '查看课程' : '打开课程'}</span>
                                <span className="learning-link-chevron" aria-hidden="true">
                                  <ChevronDown />
                                </span>
                              </span>
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : lessons.length || lessonsNext ? null : listErrors.lessons ? (
                    <LoadFailed what="学习记录" onRetry={() => void retryLoad()} />
                  ) : (
                    <div className="learning-empty">
                      <span className="learning-empty-icon" aria-hidden="true">
                        <History />
                      </span>
                      <strong>还没有学习记录</strong>
                      <p>生成第一份讲解后，记录会保存在这里。</p>
                    </div>
                  )}
                  {lessonsNext && (
                    <button
                      type="button"
                      className="secondary"
                      disabled={moreBusy}
                      onClick={() => void older('lessons')}
                    >
                      {moreBusy ? '正在读取' : '加载更早学习记录'}
                    </button>
                  )}
                </section>
                {session.user.role === 'owner' && (
                  <details className="page-card learning-card learning-admin">
                    <summary className="learning-admin-summary">
                      <ShieldCheck size={16} aria-hidden="true" />
                      <span>管理员 · 练习总上限</span>
                      <span className="learning-link-chevron learning-admin-chevron" aria-hidden="true">
                        <ChevronDown />
                      </span>
                    </summary>
                    <div className="learning-admin-body">
                      <p>
                        全站每份练习默认最多 <b className="learning-num">40</b> 题，可设置 1 至 200
                        题；已有课程不受降低上限的影响。
                      </p>
                      <div className="learning-admin-row">
                        <label className="learning-field">
                          <span>总题数上限</span>
                          <input
                            aria-label="总题数上限"
                            className="standard-input"
                            type="number"
                            min={1}
                            max={200}
                            step={1}
                            value={maximumDraft}
                            onChange={(e) => setMaximumDraft(e.target.value)}
                          />
                        </label>
                        <button
                          type="button"
                          className="secondary"
                          disabled={
                            busy === 'settings' ||
                            !Number.isInteger(Number(maximumDraft)) ||
                            Number(maximumDraft) < 1 ||
                            Number(maximumDraft) > 200
                          }
                          onClick={() => void saveMaximum()}
                        >
                          {busy === 'settings' ? (
                            <LoaderCircle size={16} className="spin" aria-hidden="true" />
                          ) : (
                            <CheckCircle2 size={16} aria-hidden="true" />
                          )}
                          保存上限
                        </button>
                      </div>
                      {maximumNote && (
                        <p className="learning-inline-note" data-tone={maximumNote.tone} role="status">
                          {maximumNote.tone === 'success' ? (
                            <CircleCheck size={14} aria-hidden="true" />
                          ) : (
                            <CircleAlert size={14} aria-hidden="true" />
                          )}
                          <span>{maximumNote.text}</span>
                        </p>
                      )}
                    </div>
                  </details>
                )}
              </>
            )}
          </>
        ) : tab === 'review' ? (
          (wrongNext || lessonsNext) && (
            <div className="learning-review-more">
              {wrongNext && <button type="button" className="secondary" disabled={moreBusy}
                onClick={() => void older('wrong')}>加载更早错题</button>}
              {lessonsNext && <button type="button" className="secondary" disabled={moreBusy}
                onClick={() => void older('lessons')}>加载更早学习记录</button>}
            </div>
          )
        ) : !settled.wrong && !wrong.length ? (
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
            <button type="button" className="secondary" onClick={() => switchTab('learn')}>
              <BookOpen size={16} aria-hidden="true" />
              去知识卡片
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

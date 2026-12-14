import { useRef, useState } from 'react';
import {
  BookOpen,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CircleAlert,
  CircleCheck,
  Compass,
  History,
  LoaderCircle,
  Search,
  ShieldCheck,
} from 'lucide-react';
import { dateLabel } from '../data';
import { PiMarkdown } from '../PiMarkdown';
import { findLibraryLessons } from '../learning-library-find';
import { lessonQuiz } from '../learning-next-question';
import { Pill, Inline, Progress, Skeleton, LoadFailed } from './controls';
import { Exercise } from './Exercise';
import { LEVELS } from './catalog';
import { LessonForm } from './LessonForm';
import type { LearningState } from './useLearningState';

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

export function LessonLibrary({ state, owner }: {
  state: Pick<LearningState, 'viewKey' | 'records' | 'filters' | 'current' | 'form' | 'quiz' | 'limits'>;
  owner: boolean;
}) {
  const {
    viewKey,
    filters: {
      libraryQuery, setLibraryQuery, lessonLevel, exploreOnly, setExploreOnly, clearLibraryFilters,
    },
    current: { lesson, setLesson, selected, setSelected, failedLesson, focusLesson },
    records: { lessons, settled, listErrors, lessonsNext, moreBusy, older, retryLoad },
    form: { busy, total },
    limits: { maximumDraft, setMaximumDraft, maximumNote, saveMaximum },
    quiz: { lessonId, quizList, quizPhases, reportQuizPhase, grade },
  } = state;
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
  return (
    <>
      <LessonForm form={state.form} />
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
          {owner && (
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
  );
}

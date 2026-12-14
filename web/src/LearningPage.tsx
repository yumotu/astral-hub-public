import { useEffect, useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import {
  BookOpen,
  GraduationCap,
  CalendarCheck,
  ListFilter,
  LoaderCircle,
  RotateCcw,
  Sparkles,
} from 'lucide-react';
import { useOptionalMobilePanels } from './MobilePanels';
import { ToolbarPopover } from './shell/ToolbarPopover';
import { PageSectionPanel } from './PageSectionPanel';
import type { AuthSession, Settings } from './types';
import { Skeleton } from './learning/controls';
import { ReviewPanel } from './learning/ReviewPanel';
import { WrongBook } from './learning/WrongBook';
import { TABS, type Tab, LEVELS } from './learning/catalog';
import { LessonLibrary } from './learning/LessonLibrary';
import { useLearningState } from './learning/useLearningState';
import './learning.css';

// 学习的栏目。手机上从右侧栏目面板切换，不再在页面顶部占一行。
const LEARNING_SECTIONS = [
  { id: 'review', label: '今日复习', description: '优先练习易错题', icon: CalendarCheck },
  { id: 'learn', label: '知识卡片', description: '生成讲解或继续练习', icon: BookOpen },
  { id: 'wrong', label: '错题本', description: '做错过的题目', icon: RotateCcw },
] as const;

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
  const state = useLearningState(settings, session, initialLessonId);
  const {
    viewKey, tab, setTab, error, review, retryReview,
    filters: {
      wrongQuery, setWrongQuery, questionKind, setQuestionKind, resolved, setResolved,
      libraryQuery, setLibraryQuery, lessonLevel, setLessonLevel, exploreOnly, setExploreOnly,
      clearLibraryFilters,
    },
    current: { selected, setSelected, lesson, failedLesson, focusLesson },
    form: { busy, formOpen, setFormOpen },
    records: { lessons, wrong, settled, listErrors, lessonsNext, wrongNext, moreBusy, older, retryLoad },
    quiz: { grade },
  } = state;
  const tabbar = useRef<HTMLDivElement>(null),
    head = useRef<HTMLElement>(null),
    opened = useRef(false);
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
          <LessonLibrary state={state} owner={session.user.role === 'owner'} />
        ) : tab === 'review' ? (
          (wrongNext || lessonsNext) && (
            <div className="learning-review-more">
              {wrongNext && <button type="button" className="secondary" disabled={moreBusy}
                onClick={() => void older('wrong')}>加载更早错题</button>}
              {lessonsNext && <button type="button" className="secondary" disabled={moreBusy}
                onClick={() => void older('lessons')}>加载更早学习记录</button>}
            </div>
          )
        ) : (
          <WrongBook state={state} settings={settings} openCards={() => switchTab('learn')} />
        )}
      </div>
    </div>
  );
}

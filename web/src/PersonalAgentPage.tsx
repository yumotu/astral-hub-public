import { Fragment, useEffect, useRef, useState, type FormEvent, type PointerEvent } from 'react';
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  ArrowUpRight,
  BookOpen,
  CalendarDays,
  CircleAlert,
  Clock3,
  Moon,
  Sparkles,
  Sun,
  WifiOff,
  X,
} from 'lucide-react';
import { paStates } from '../../shared/pa-motion.mjs';
import PaParticles, { type PaVisualState } from './PaParticles';
import { useTheme } from './Theme';
import './personal-agent.css';

const scenarios = {
  normal: '正常',
  empty: '空状态',
  error: '异常',
  offline: '离线',
  long: '长中文',
} as const;
type Scenario = keyof typeof scenarios;
const stateLabels: Record<PaVisualState, string> = {
  idle: '空闲',
  listening: '正在倾听（模拟）',
  thinking: '正在思考',
  speaking: '正在回复',
  proactive: '有关怀提醒',
};
const visualLabels = ['空闲', '倾听', '思考', '回复', '关怀'];
const cards = [
  {
    id: 'review',
    title: '确认阅读计划',
    source: '待你确认',
    time: '今天 09:15',
    action: '查看待确认事项',
    detail: '合成记录 · 周五先完成两章，余下内容留到下周。等待确认后再调整计划。',
    icon: Sparkles,
  },
  {
    id: 'agenda',
    title: '给下午留一段专注时间',
    source: '日程',
    time: '今天 14:00',
    action: '查看日程',
    detail: '合成记录 · 14:00 到 15:00，整理本周项目验收中的三个待确认项。',
    icon: CalendarDays,
  },
  {
    id: 'brief',
    title: '这周的三条新发现',
    source: '简报',
    time: '昨天 18:00',
    action: '查看简报',
    detail: '合成记录 · 本周收集了三个关于低功耗交互设计的新例子，归在阅读项目。',
    icon: BookOpen,
  },
] as const;
const memory = {
  id: 'memory',
  title: '把阅读摘要留到周五',
  source: '记忆',
  time: '昨天 10:20',
  action: '打开记忆',
  detail: '合成记录 · 周五回顾本周阅读。保留每篇文章的一句话结论和来源。',
  icon: Clock3,
} as const;
const longTitle =
  '整理这周横跨多个项目的会议纪要、阅读摘要、客户反馈与仍需要团队逐项确认的下一步清单';
const samples = ['梳理今天的安排', '回顾最近的记录'];
type Item = (typeof cards)[number] | typeof memory;

function initialScenario(): Scenario {
  const value = new URLSearchParams(location.search).get('scenario');
  return value && Object.hasOwn(scenarios, value) ? (value as Scenario) : 'normal';
}

function trackSpotlight(event: PointerEvent<HTMLElement>) {
  const el = event.currentTarget;
  const r = el.getBoundingClientRect();
  el.style.setProperty('--mx', `${event.clientX - r.left}px`);
  el.style.setProperty('--my', `${event.clientY - r.top}px`);
}

export default function PersonalAgentPage({
  demo = false,
  onAssistant,
  onLegacy,
}: {
  demo?: boolean;
  onAssistant?: () => void;
  onLegacy?: () => void;
}) {
  const { appearance, toggle } = useTheme();
  const [scenario, setScenario] = useState(initialScenario);
  const [visual, setVisual] = useState<PaVisualState>('idle');
  const [staticMotion, setStaticMotion] = useState(false);
  const [view, setView] = useState<'home' | 'chronicle'>('home');
  const [filter, setFilter] = useState('all');
  const [draft, setDraft] = useState('');
  const [exchange, setExchange] = useState<{ prompt: string; replied: boolean } | null>(null);
  const [source, setSource] = useState<Item | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const sourceTrigger = useRef<HTMLButtonElement | null>(null);
  const timers = useRef<number[]>([]);
  const offline = scenario === 'offline';
  const failed = scenario === 'error';
  const empty = scenario === 'empty';
  const care = demo && !empty && !failed ? cards : [];
  const history = demo && !empty && !failed ? [cards[1], cards[0], cards[2], memory] : [];
  const filtered = history.filter((item) => filter === 'all' || filter === item.source);
  const titleOf = (item: Item) =>
    scenario === 'long' && item.id === 'review' ? longTitle : item.title;

  function stopReply() {
    timers.current.forEach(clearTimeout);
    timers.current = [];
  }
  useEffect(() => stopReply, []);
  useEffect(() => {
    if (source && !dialog.current?.open) dialog.current?.showModal();
  }, [source]);

  function show(next: 'home' | 'chronicle') {
    setView(next);
  }
  function setExample(value: Scenario) {
    stopReply();
    setExchange(null);
    setDraft('');
    setFilter('all');
    setVisual('idle');
    setScenario(value);
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const prompt = draft.trim();
    if (!prompt || offline || failed || exchange?.replied === false) return;
    stopReply();
    setDraft('');
    setExchange({ prompt, replied: false });
    setVisual('thinking');
    timers.current = [
      window.setTimeout(() => {
        setVisual('speaking');
        setExchange({ prompt, replied: true });
      }, 650),
      window.setTimeout(() => setVisual('idle'), 2000),
    ];
  }
  function openSource(item: Item, trigger: HTMLButtonElement) {
    sourceTrigger.current = trigger;
    setSource(item);
  }

  return (
    <section
      className={`pa-page${demo ? ' pa-demo' : ''}`}
      data-view={view}
      data-motion={staticMotion ? 'reduced' : undefined}
      aria-label="Personal Agent"
    >
      <div className="pa-layout">
        <header className="pa-header">
          <div className="pa-identity">
            <Sparkles size={18} aria-hidden="true" /> <span>Personal Agent</span>
          </div>
          <nav aria-label="个人助理栏目" className="pa-tabs">
            <button
              type="button"
              aria-current={view === 'home' ? 'page' : undefined}
              onClick={() => show('home')}
            >
              今日
            </button>
            <button
              type="button"
              aria-current={view === 'chronicle' ? 'page' : undefined}
              onClick={() => show('chronicle')}
            >
              Chronicle
            </button>
          </nav>
          {demo && (
            <button
              className="pa-theme"
              type="button"
              aria-label={appearance === 'light' ? '切换为深色主题' : '切换为浅色主题'}
              onClick={toggle}
            >
              {appearance === 'light' ? (
                <Moon size={17} aria-hidden="true" />
              ) : (
                <Sun size={17} aria-hidden="true" />
              )}
            </button>
          )}
        </header>

        {view === 'home' ? (
          <>
            <section className="pa-hero" aria-labelledby="pa-title">
              <div className="pa-intro">
                <div className="pa-eyebrow">
                  <span className="pa-date">{demo ? '12 月 10 日 · 星期四' : '你的个人助理'}</span>
                  <span className="pa-status" data-state={visual} role="status">
                    {stateLabels[visual]}
                  </span>
                </div>
                <h1 id="pa-title" ref={heading}>
                  今天，从哪里开始？
                </h1>
              </div>
              <div className="pa-presence">
                <PaParticles state={visual} foreground quality={staticMotion ? 'static' : 'auto'} />
              </div>
              {demo ? (
                <div className="pa-dialogue">
                  {exchange && (
                    <div className="pa-exchange">
                      <p>{exchange.prompt}</p>
                      {exchange.replied && (
                        <p role="status">先确认最重要的一件事，再回到日程和最近记录。</p>
                      )}
                    </div>
                  )}
                  {offline || failed ? (
                    <p className="pa-notice" role="status">
                      {offline ? (
                        <WifiOff size={16} aria-hidden="true" />
                      ) : (
                        <CircleAlert size={16} aria-hidden="true" />
                      )}
                      {offline ? '离线中，可继续编辑草稿。' : '暂时无法读取演示记录。'}
                      <button type="button" onClick={() => setScenario('normal')}>
                        {offline ? '模拟重新连接' : '重试'}
                      </button>
                    </p>
                  ) : null}
                  <form className="pa-composer" onSubmit={submit}>
                    <textarea
                      ref={input}
                      rows={1}
                      maxLength={1000}
                      aria-label="给 Personal Agent 写消息"
                      placeholder="问问星屿，或记一条想法…"
                      value={draft}
                      onChange={(event) => {
                        const next = event.target.value;
                        setDraft(next);
                        if (!offline && !failed) {
                          if (next.trim() && visual === 'idle') setVisual('listening');
                          else if (!next.trim() && visual === 'listening') setVisual('idle');
                        }
                      }}
                      onKeyDown={(event) => {
                        if (
                          event.key === 'Enter' &&
                          !event.shiftKey &&
                          !event.nativeEvent.isComposing &&
                          event.nativeEvent.keyCode !== 229
                        ) {
                          event.preventDefault();
                          event.currentTarget.form?.requestSubmit();
                        }
                      }}
                    />
                    <button
                      className="pa-send"
                      type="submit"
                      aria-label="发送消息"
                      disabled={offline || failed || !draft.trim() || exchange?.replied === false}
                    >
                      <ArrowUp size={18} aria-hidden="true" />
                    </button>
                  </form>
                  {!offline && !failed && (
                    <div className="pa-ideas" aria-label="对话建议">
                      {samples.map((sample) => (
                        <button
                          key={sample}
                          type="button"
                          onClick={() => {
                            setDraft(sample);
                            input.current?.focus();
                          }}
                        >
                          {sample}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <div className="pa-live-actions">
                  <button type="button" onClick={onAssistant}>
                    打开智能助手 <ArrowRight size={16} aria-hidden="true" />
                  </button>
                  <button type="button" onClick={onLegacy}>
                    查看个人计划 <ArrowUpRight size={16} aria-hidden="true" />
                  </button>
                </div>
              )}
            </section>

            <section className="pa-care" aria-labelledby="pa-care-title">
              <div className="pa-section-heading">
                <h2 id="pa-care-title">关怀</h2>
                {demo && (
                  <button type="button" onClick={() => show('chronicle')}>
                    查看时间线 <ArrowRight size={15} aria-hidden="true" />
                  </button>
                )}
              </div>
              {care.length ? (
                <div className="pa-cards">
                  {care.map((item) => (
                    <button
                      type="button"
                      className="pa-card"
                      data-kind={item.id}
                      key={item.id}
                      aria-label={item.action}
                      onPointerMove={trackSpotlight}
                      onClick={(event) => openSource(item, event.currentTarget)}
                    >
                      <span className="pa-card-meta">
                        <span>{item.source}</span>
                        <span>{item.time}</span>
                      </span>
                      <span className="pa-card-text">
                        <strong>{titleOf(item)}</strong>
                        <span className="pa-card-detail">{item.detail}</span>
                      </span>
                      <span className="pa-card-foot">
                        <span>{item.action}</span>
                        <ArrowRight size={14} aria-hidden="true" />
                      </span>
                    </button>
                  ))}
                </div>
              ) : (
                <p className="pa-empty">
                  {!demo
                    ? '关怀记录尚未接入，可在个人计划里查看现有事项。'
                    : failed
                      ? '关怀记录读取失败，重试后可再次查看。'
                      : '目前没有需要你处理的关怀事项。'}
                </p>
              )}
            </section>
          </>
        ) : (
          <section className="pa-chronicle" aria-labelledby="pa-chronicle-title">
            <h1 id="pa-chronicle-title">Chronicle</h1>
            <p>{demo ? '沿着时间回看记忆、日程和关怀。' : '时间线将在后续接入个人记录。'}</p>
            {offline && (
              <p className="pa-notice">
                <WifiOff size={16} aria-hidden="true" />
                离线中 · 正在查看本地演示记录
              </p>
            )}
            {demo && (
              <div className="pa-filters" role="group" aria-label="筛选时间线">
                {['all', '记忆', '日程', '待你确认', '简报'].map((kind) => (
                  <button
                    type="button"
                    key={kind}
                    aria-pressed={filter === kind}
                    onClick={() => setFilter(kind)}
                  >
                    {kind === 'all' ? '全部' : kind}
                  </button>
                ))}
              </div>
            )}
            {failed ? (
              <p className="pa-empty" role="status">
                时间线暂不可用。{' '}
                <button type="button" onClick={() => setScenario('normal')}>
                  重试
                </button>
              </p>
            ) : filtered.length ? (
              ['今天', '昨天'].map((day) => {
                const entries = filtered.filter((item) => item.time.startsWith(day));
                if (!entries.length) return null;
                return (
                  <Fragment key={day}>
                    <h2 className="pa-day">{day}</h2>
                    <ol className="pa-timeline" aria-label={day}>
                      {entries.map((item) => (
                        <li key={item.id} data-kind={item.id}>
                          <div className="pa-timeline-body">
                            <small>
                              {item.time.slice(day.length).trim()} · {item.source}
                            </small>
                            <strong>{titleOf(item)}</strong>
                            <span>{item.detail}</span>
                          </div>
                          <button
                            type="button"
                            aria-label={item.action}
                            onClick={(event) => openSource(item, event.currentTarget)}
                          >
                            <ArrowRight size={17} aria-hidden="true" />
                          </button>
                        </li>
                      ))}
                    </ol>
                  </Fragment>
                );
              })
            ) : (
              <p className="pa-empty">
                {demo ? '这个时间线里还没有记录。' : '你仍可在个人计划中查看现有记录。'}
              </p>
            )}
            {!demo && (
              <button type="button" className="pa-legacy" onClick={onLegacy}>
                打开个人计划 <ArrowRight size={16} aria-hidden="true" />
              </button>
            )}
          </section>
        )}

        {demo && (
          <details className="pa-controls">
            <summary>
              演示控制 <ArrowDown size={14} aria-hidden="true" />
            </summary>
            <div className="pa-control-body">
              <label>
                场景{' '}
                <select value={scenario} onChange={(e) => setExample(e.target.value as Scenario)}>
                  {Object.entries(scenarios).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <div role="group" aria-label="粒子状态">
                {paStates.map((state, i) => (
                  <button
                    key={state}
                    type="button"
                    aria-pressed={visual === state}
                    onClick={() => {
                      if (exchange?.replied === false) setExchange(null);
                      stopReply();
                      setVisual(state);
                      show('home');
                      requestAnimationFrame(() =>
                        heading.current?.scrollIntoView({ block: 'nearest' }),
                      );
                    }}
                  >
                    {visualLabels[i]}
                  </button>
                ))}
              </div>
              <label>
                <input
                  type="checkbox"
                  checked={staticMotion}
                  onChange={(event) => setStaticMotion(event.target.checked)}
                />
                减少动效
              </label>
            </div>
          </details>
        )}
      </div>
      <dialog
        ref={dialog}
        className="pa-source"
        aria-labelledby="pa-source-title"
        onClose={() => {
          setSource(null);
          sourceTrigger.current?.focus();
        }}
      >
        {source && (
          <>
            <form method="dialog">
              <button type="submit" aria-label="关闭原记录">
                <X size={19} aria-hidden="true" />
              </button>
            </form>
            <small>
              {source.source} · {source.time}
            </small>
            <h2 id="pa-source-title">{titleOf(source)}</h2>
            <p>{source.detail}</p>
          </>
        )}
      </dialog>
    </section>
  );
}

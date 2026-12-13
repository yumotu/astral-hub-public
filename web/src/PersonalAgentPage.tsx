import { Fragment, Suspense, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { lazyPage } from './shell/lazy-page';
import {
  ArrowRight,
  ArrowUp,
  CalendarDays,
  CircleAlert,
  History,
  Moon,
  SlidersHorizontal,
  Sun,
  WifiOff,
  X,
} from 'lucide-react';
import { paStates } from '../../shared/pa-motion.mjs';
import PaParticles, { type PaVisualState } from './PaParticles';
import { useTheme } from './Theme';
import { useBackLayer } from './back-navigation';
import type { FocusRadarItem } from './FocusRadarPage';
import type { SuperAgentFollowRequest } from './SuperAgentPersonalPanel';
import type { PaDrafts } from './pa-unsent-drafts';
import type { Settings } from './types';
import type { ShellPage } from './app-entry';
import './personal-agent.css';

export type PersonalAgentPageProps = {
  demo?: boolean;
  shellActions?: ReactNode;
  onOpenConnection?: () => void;
  scope?: string;
  unsentDrafts?: PaDrafts;
  initialMemoryId?: string;
  settings?: Settings;
  connected?: boolean;
  followRequest?: SuperAgentFollowRequest;
  onAssistant: () => void;
  onLegacy: () => void;
  onNavigate?: (page: ShellPage) => void;
  onOpenRecord?: (page: 'explore' | 'learning', id: string) => void;
  onNotice?: (message: string) => void;
  onOpenSource?: (item: FocusRadarItem) => void;
  onOpenTask?: (conversationId: string, origin?: 'server' | 'computer' | 'remote' | 'dph') => void;
  onOpenNavigation?: () => void;
};

export type PaRequest = <T>(
  path: string,
  body?: unknown,
  method?: string,
  signal?: AbortSignal,
) => Promise<T>;

const ConnectedPersonalAgent = lazyPage(() => import('./pa-client'));

export default function PersonalAgentPage(props: PersonalAgentPageProps | { demo: true }) {
  if (props.demo) return <PersonalAgentDemo />;
  if (props.settings?.sessionToken && props.scope) {
    const key = JSON.stringify([props.scope, props.settings.url, props.settings.sessionToken]);
    return (
      <Suspense fallback={<p role="status">正在打开 Personal Agent…</p>}>
        <ConnectedPersonalAgent
          key={key}
          {...props}
          settings={props.settings}
          scope={props.scope}
        />
      </Suspense>
    );
  }
  // The shell can open the landing page before sign-in or while the old route is mounted.
  return (
    <PersonalAgentDemo demo={false} onAssistant={props.onAssistant} onLegacy={props.onLegacy} />
  );
}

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
  },
  {
    id: 'agenda',
    title: '给下午留一段专注时间',
    source: '日程',
    time: '今天 14:00',
    action: '查看日程',
    detail: '合成记录 · 14:00 到 15:00，整理本周项目验收中的三个待确认项。',
  },
  {
    id: 'brief',
    title: '这周的三条新发现',
    source: '简报',
    time: '昨天 18:00',
    action: '查看简报',
    detail: '合成记录 · 本周收集了三个关于低功耗交互设计的新例子，归在阅读项目。',
  },
] as const;
const memory = {
  id: 'memory',
  title: '把阅读摘要留到周五',
  source: '记忆',
  time: '昨天 10:20',
  action: '打开记忆',
  detail: '合成记录 · 周五回顾本周阅读。保留每篇文章的一句话结论和来源。',
} as const;
const longTitle =
  '整理这周横跨多个项目的会议纪要、阅读摘要、客户反馈与仍需要团队逐项确认的下一步清单';
const samples = ['梳理今天的安排', '回顾最近的记录'];
type Item = (typeof cards)[number] | typeof memory;

function initialScenario(): Scenario {
  const value = new URLSearchParams(location.search).get('scenario');
  return value && Object.hasOwn(scenarios, value) ? (value as Scenario) : 'normal';
}

function PersonalAgentDemo({
  demo = true,
  onAssistant,
  onLegacy,
}: {
  demo?: boolean;
  onAssistant?: () => void;
  onLegacy?: () => void;
} = {}) {
  const { appearance, toggle } = useTheme();
  const [scenario, setScenario] = useState(initialScenario);
  const [visual, setVisual] = useState<PaVisualState>('idle');
  const [staticMotion, setStaticMotion] = useState(false);
  const [recallOpen, setRecallOpen] = useState(false);
  const [filter, setFilter] = useState('all');
  const [draft, setDraft] = useState('');
  const [exchanges, setExchanges] = useState<{ prompt: string; replied: boolean }[]>([]);
  const pending = exchanges.at(-1)?.replied === false;
  const [source, setSource] = useState<Item | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const stream = useRef<HTMLDivElement>(null);
  const recall = useRef<HTMLDialogElement>(null);
  const recallTrigger = useRef<HTMLButtonElement>(null);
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

  useEffect(() => {
    if (exchanges.length && stream.current) stream.current.scrollTop = stream.current.scrollHeight;
  }, [exchanges]);

  function setExample(value: Scenario) {
    stopReply();
    setExchanges([]);
    if (stream.current) stream.current.scrollTop = 0;
    setDraft('');
    setFilter('all');
    setVisual('idle');
    setScenario(value);
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const prompt = draft.trim();
    if (!prompt || offline || failed || pending) return;
    stopReply();
    setDraft('');
    setExchanges((previous) => [...previous, { prompt, replied: false }]);
    setVisual('thinking');
    timers.current = [
      window.setTimeout(() => {
        setVisual('speaking');
        setExchanges((previous) => [...previous.slice(0, -1), { prompt, replied: true }]);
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
      className={`pa-page pa-conversation${demo ? ' pa-demo' : ''}`}
      data-view={recallOpen ? 'chronicle' : 'home'}
      data-motion={staticMotion ? 'reduced' : undefined}
      aria-label="Personal Agent"
    >
      <div className="pa-layout">
        <header className="pa-header">
          <div className="pa-identity">
            <PaParticles
              state={visual}
              foreground={demo && !recallOpen && !source}
              quality={staticMotion ? 'static' : 'auto'}
            />
            <span>星屿</span>
          </div>
          {demo && (
            <>
              <span className="pa-status" data-state={visual} role="status">
                {stateLabels[visual]}
              </span>
              <nav aria-label="个人助理栏目" className="pa-tabs">
                <button
                  type="button"
                  aria-haspopup="dialog"
                  disabled={empty || failed}
                  onClick={(event) => openSource(cards[1], event.currentTarget)}
                >
                  <CalendarDays size={15} aria-hidden="true" /> 日程
                </button>
                <button
                  type="button"
                  ref={recallTrigger}
                  aria-haspopup="dialog"
                  onClick={() => {
                    recall.current?.showModal();
                    setRecallOpen(true);
                  }}
                >
                  <History size={15} aria-hidden="true" /> 回忆
                </button>
              </nav>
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
            </>
          )}
        </header>

        <div className="pa-stream" ref={stream} tabIndex={0} role="region" aria-label="对话">
          <div className="pa-stream-content">
            {demo ? (
              <>
                {(offline || failed) && (
                  <div className="pa-notice" role="status">
                    {offline ? (
                      <WifiOff size={16} aria-hidden="true" />
                    ) : (
                      <CircleAlert size={16} aria-hidden="true" />
                    )}
                    {offline ? '离线中，可继续编辑草稿。' : '暂时无法读取演示记录。'}
                    <button type="button" onClick={() => setScenario('normal')}>
                      {offline ? '模拟重新连接' : '重试'}
                    </button>
                  </div>
                )}
                {!failed && (
                  <div className="pa-message" data-role="assistant">
                    <p>
                      {empty
                        ? '目前没有需要你处理的关怀事项。'
                        : '我在。这里有几条合成记录，可以打开看看。'}
                    </p>
                    {care.length > 0 && (
                      <div className="pa-messages">
                        {care.map((item) => (
                          <button
                            type="button"
                            className="pa-inline"
                            data-kind={item.id === 'review' ? 'attention' : item.id}
                            key={item.id}
                            aria-label={item.action}
                            onClick={(event) => openSource(item, event.currentTarget)}
                          >
                            <small>
                              {item.source} · {item.time}
                            </small>
                            <strong>{titleOf(item)}</strong>
                            <span>{item.detail}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
                {exchanges.map((turn, index) => (
                  <article className="pa-messages" key={index}>
                    <div className="pa-message" data-role="user">
                      <p>{turn.prompt}</p>
                    </div>
                    {turn.replied && (
                      <div className="pa-message" data-role="assistant">
                        <p role="status">先确认最重要的一件事，再回到日程和最近记录。</p>
                      </div>
                    )}
                  </article>
                ))}
              </>
            ) : (
              <div className="pa-ideas">
                <button type="button" onClick={onAssistant}>
                  打开智能助手
                </button>
                <button type="button" onClick={onLegacy}>
                  查看个人计划
                </button>
              </div>
            )}
          </div>
        </div>

        {demo && (
          <footer className="pa-dock">
            <div className="pa-ideas" aria-label="快捷句">
              {!offline &&
                !failed &&
                samples.map((sample) => (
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
            <form className="pa-composer" onSubmit={submit}>
              <div className="pa-compose-row">
                <textarea
                  ref={input}
                  rows={1}
                  maxLength={1000}
                  aria-label="给 Personal Agent 写消息"
                  placeholder="和星屿说点什么…"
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
                <details
                  className="pa-demo-settings"
                  onKeyDown={(event) => {
                    if (event.key !== 'Escape' || !event.currentTarget.open) return;
                    event.preventDefault();
                    event.currentTarget.open = false;
                    event.currentTarget.querySelector('summary')?.focus();
                  }}
                >
                  <summary className="pa-theme" aria-label="演示控制" title="演示控制">
                    <SlidersHorizontal size={17} aria-hidden="true" />
                  </summary>
                  <div className="pa-preferences">
                    <label>
                      场景
                      <select
                        value={scenario}
                        onChange={(event) => setExample(event.target.value as Scenario)}
                      >
                        {Object.entries(scenarios).map(([value, label]) => (
                          <option key={value} value={value}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <div className="pa-filters" role="group" aria-label="粒子状态">
                      {paStates.map((state, i) => (
                        <button
                          key={state}
                          type="button"
                          aria-pressed={visual === state}
                          onClick={() => {
                            if (pending) setExchanges((previous) => previous.slice(0, -1));
                            stopReply();
                            setVisual(state);
                          }}
                        >
                          {visualLabels[i]}
                        </button>
                      ))}
                    </div>
                    <label className="pa-demo-motion">
                      <input
                        type="checkbox"
                        checked={staticMotion}
                        onChange={(event) => setStaticMotion(event.target.checked)}
                      />
                      减少动效
                    </label>
                  </div>
                </details>
                <button
                  className="pa-send"
                  type="submit"
                  aria-label="发送消息"
                  disabled={offline || failed || !draft.trim() || pending}
                >
                  <ArrowUp size={18} aria-hidden="true" />
                </button>
              </div>
            </form>
          </footer>
        )}
      </div>

      {demo && (
        <dialog
          ref={recall}
          className="pa-source pa-panel"
          aria-labelledby="pa-recall-title"
          onClose={() => {
            setRecallOpen(false);
            recallTrigger.current?.focus();
          }}
        >
          <header className="pa-source-header">
            <h2 id="pa-recall-title">回忆</h2>
            <form method="dialog">
              <button className="pa-source-close" type="submit" aria-label="关闭回忆">
                <X size={18} aria-hidden="true" />
              </button>
            </form>
          </header>
          <section className="pa-chronicle" aria-label="时间线">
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
            {failed ? (
              <div className="pa-notice" role="status">
                时间线暂不可用。
                <button type="button" onClick={() => setScenario('normal')}>
                  重试
                </button>
              </div>
            ) : filtered.length ? (
              ['今天', '昨天'].map((day) => {
                const entries = filtered.filter((item) => item.time.startsWith(day));
                if (!entries.length) return null;
                return (
                  <Fragment key={day}>
                    <h3 className="pa-day">{day}</h3>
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
              <p className="pa-notice">这个时间线里还没有记录。</p>
            )}
          </section>
        </dialog>
      )}
      <dialog
        ref={dialog}
        className="pa-source pa-panel"
        aria-labelledby="pa-source-title"
        onClose={() => {
          setSource(null);
          sourceTrigger.current?.focus();
        }}
      >
        {source && (
          <>
            <header className="pa-source-header">
              <h2 id="pa-source-title">{titleOf(source)}</h2>
              <form method="dialog">
                <button className="pa-source-close" type="submit" aria-label="关闭原记录">
                  <X size={18} aria-hidden="true" />
                </button>
              </form>
            </header>
            <small>
              {source.source} · {source.time}
            </small>
            <p>{source.detail}</p>
          </>
        )}
      </dialog>
    </section>
  );
}

export function MemoryRecord({
  id,
  drafts,
  request,
  onUpdated,
}: {
  id: string;
  drafts: NonNullable<PaDrafts['memories']>;
  request: PaRequest;
  onUpdated: () => void;
}) {
  type Memory = { id: string; key: string; content: string; kind: string; revision: number };
  const [record, setRecord] = useState<Memory | null>(null);
  const [content, setContent] = useState('');
  const [compare, setCompare] = useState(false);
  const [error, setError] = useState('');
  const [deleted, setDeleted] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const mounted = useRef<AbortController | null>(null);
  const path = '/memory/' + encodeURIComponent(id);

  // Keep edits only in the signed-in workspace. A failed initial read must
  // neither reveal nor overwrite an existing draft.
  useLayoutEffect(() => {
    if (deleted) drafts.delete(id);
    else if (record?.id === id) {
      if (content === record.content) drafts.delete(id);
      else drafts.set(id, { content, revision: record.revision, compare });
    }
  }, [drafts, id, record, content, deleted, compare]);

  async function run(action: 'GET' | 'PATCH' | 'DELETE') {
    const controller = mounted.current;
    if (!controller || controller.signal.aborted || (action !== 'GET' && !record)) return;
    setError('');
    setBusy(true);
    try {
      const result = await request<{ memory: Memory }>(
        path,
        action === 'GET'
          ? undefined
          : {
              revision: record!.revision,
              ...(action === 'PATCH' ? { key: record!.key, content, kind: record!.kind } : {}),
            },
        action,
        controller.signal,
      );
      controller.signal.throwIfAborted();
      if (action === 'DELETE') {
        setDeleted(true);
        setRecord(null);
      } else {
        if (result.memory?.id !== id) throw new Error('此记忆已不可见。');
        setRecord(result.memory);
        const reloading = action === 'GET' && record?.id === id;
        const restored = action === 'GET' && !record ? drafts.get(id) : undefined;
        setCompare(restored
          ? restored.compare || restored.revision !== result.memory.revision
          : reloading && (compare || record.content !== result.memory.content));
        // A delayed PATCH only acknowledges the submitted text. During a
        // conflict refresh, use the old saved text as the clean baseline.
        setContent((current) => {
          if (restored) return restored.content;
          const baseline = reloading ? record.content : content;
          return current === baseline ? result.memory.content : current;
        });
      }
      if (action !== 'GET') onUpdated();
    } catch (error) {
      if (!controller.signal.aborted)
        setError(
          (error as { status?: number })?.status === 409
            ? '记忆版本已变化。请重新读取再确认修改。'
            : error instanceof Error
              ? error.message
              : '无法读取记忆。',
        );
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    mounted.current = controller;
    void run('GET');
    return () => controller.abort();
  }, [id]);

  if (deleted) return <p role="status">记忆已删除。</p>;
  return (
    <>
      {error && (
        <div className="pa-notice" role="status">
          {error}
          <button type="button" onClick={() => void run('GET')} disabled={busy}>
            重新读取
          </button>
        </div>
      )}
      {!record && busy && <p role="status">正在打开…</p>}
      {record && (
        <>
          {content !== record.content && (
            <div className="pa-notice" role="status">
              {compare ? '已保留你的草稿。请对照最新内容，再决定是否保存。' : '草稿仅在本次登录期间保留。'}
              {compare && <p>{record.content}</p>}
              <button type="button" disabled={busy} onClick={() => {
                setContent(record.content);
                setCompare(false);
                setRemoving(false);
              }}>
                {compare ? '使用最新内容' : '放弃草稿'}
              </button>
            </div>
          )}
          <label>
            {record.key}
            <textarea
              aria-label="记忆内容"
              rows={4}
              maxLength={2000}
              value={content}
              onChange={(event) => setContent(event.target.value)}
            />
          </label>
          <div className="pa-ideas">
            <button
              type="button"
              onClick={() => void run('PATCH')}
              disabled={busy || !content.trim() || content === record.content}
            >
              保存修改
            </button>
            {removing ? (
              <>
                <button type="button" onClick={() => void run('DELETE')} disabled={busy}>
                  确认删除记忆
                </button>
                <button type="button" onClick={() => setRemoving(false)} disabled={busy}>
                  保留记忆
                </button>
              </>
            ) : (
              <button type="button" onClick={() => setRemoving(true)} disabled={busy}>
                删除记忆
              </button>
            )}
          </div>
        </>
      )}
    </>
  );
}

type PaSource = 'task' | 'agenda' | 'briefing' | 'radar' | 'memory' | 'cycle' | 'mail' | 'explore' | 'learning';
export type PaTimelineItem = {
  id: string;
  kind: PaSource | 'attention';
  occurredAt: string;
  title: string;
  reason: string;
  sourceRef: { type: PaSource; id: string };
  action: { type: `open-${PaSource}` };
};
const dayFormat = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
});
const timeFormat = new Intl.DateTimeFormat('zh-CN', {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

export function TimelineList({
  items,
  labels,
  open,
}: {
  items: PaTimelineItem[];
  labels: Record<PaTimelineItem['kind'], string>;
  open: (item: PaTimelineItem, trigger: HTMLButtonElement) => void;
}) {
  const days = new Map<string, PaTimelineItem[]>();
  for (const item of items) {
    const day = dayFormat.format(new Date(item.occurredAt));
    const list = days.get(day);
    if (list) list.push(item);
    else days.set(day, [item]);
  }
  return [...days].map(([day, entries]) => (
    <Fragment key={day}>
      <h2 className="pa-day">{day}</h2>
      <ol className="pa-timeline" aria-label={day}>
        {entries.map((item) => (
          <li
            key={JSON.stringify([item.kind, item.id])}
            data-kind={item.kind === 'attention' ? 'review' : item.kind}
          >
            <div className="pa-timeline-body">
              <small>
                <time dateTime={item.occurredAt}>
                  {timeFormat.format(new Date(item.occurredAt))}
                </time>
                {' · '}
                {labels[item.kind]}
              </small>
              <strong>{item.title}</strong>
              <span>{item.reason}</span>
            </div>
            <button
              type="button"
              aria-label={'打开原记录：' + item.title}
              onClick={(event) => open(item, event.currentTarget)}
            >
              <ArrowRight size={17} aria-hidden="true" />
            </button>
          </li>
        ))}
      </ol>
    </Fragment>
  ));
}

export function useVoice(writable: boolean, insert: (text: string) => void) {
  const [status, setStatus] = useState<'idle' | 'starting' | 'listening' | 'stopping'>('idle');
  const [error, setError] = useState('');
  type SpeechAttempt = {
    controller: AbortController;
    speech?: Awaited<ReturnType<(typeof import('./speech-input'))['beginSpeech']>>;
    timeout?: number;
    stopping?: boolean;
  };
  const attempt = useRef<SpeechAttempt | null>(null);
  function cancel() {
    const current = attempt.current;
    attempt.current = null;
    if (!current) return;
    window.clearTimeout(current.timeout);
    if (current.speech) current.speech.abort();
    else current.controller.abort();
    setStatus('idle');
  }
  useEffect(() => {
    const hidden = () => {
      if (document.hidden) cancel();
    };
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('pagehide', cancel);
    window.addEventListener('astral:account-reset', cancel);
    if (!writable) cancel();
    return () => {
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('pagehide', cancel);
      window.removeEventListener('astral:account-reset', cancel);
      cancel();
    };
  }, [writable]);
  useBackLayer(status !== 'idle', cancel, 110);

  async function stop() {
    const current = attempt.current;
    if (!current?.speech) return cancel();
    current.stopping = true;
    setStatus('stopping');
    window.clearTimeout(current.timeout);
    current.timeout = window.setTimeout(() => {
      if (attempt.current !== current) return;
      cancel();
      setError('语音服务未返回结果。可以继续键入，现有草稿已保留。');
    }, 10000);
    try {
      await current.speech.stop();
    } catch (error) {
      if (attempt.current === current) {
        cancel();
        setError(error instanceof Error ? error.message : '语音输入暂不可用。');
      }
    }
  }

  async function start() {
    if (!writable || document.hidden || attempt.current) return;
    const current: SpeechAttempt = { controller: new AbortController() };
    attempt.current = current;
    setError('');
    setStatus('starting');
    const live = () => attempt.current === current && !current.controller.signal.aborted;
    try {
      const { beginSpeech } = await import('./speech-input');
      if (!live()) return;
      const speech = await beginSpeech(
        {
          // The shared transport acknowledges the start request before browser permission
          // resolves. A recognition event is evidence the service actually started.
          partial: () => {
            if (live() && !current.stopping) setStatus('listening');
          },
          result: (text) => {
            if (live()) insert(text);
          },
          error: (message) => {
            if (live()) setError(message);
          },
          end: () => {
            if (live()) cancel();
          },
        },
        current.controller.signal,
      );
      if (!live()) {
        speech.abort();
        return;
      }
      current.speech = speech;
      current.timeout = window.setTimeout(() => {
        if (live()) void stop();
      }, 60000);
    } catch (error) {
      if (live()) {
        cancel();
        setError(error instanceof Error ? error.message : '语音输入暂不可用。');
      }
    }
  }
  return { status, error, activate: () => void (attempt.current ? stop() : start()) };
}

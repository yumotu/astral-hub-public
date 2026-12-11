import {
  Fragment,
  Suspense,
  createElement as h,
  lazy,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import { ArrowRight, ArrowUp, Mic, Moon, Paperclip, Sparkles, Sun, X } from 'lucide-react';
import {
  computerAccess,
  computerAuthorizationActive,
  parseComputerAuthorization,
  resolveComputerAuthorization,
} from '../../shared/computer-authorization.mjs';
import { attachmentMaxBytes, attachmentSizeMessage } from '../../deploy/pi/attachment-limits.mjs';
import { conversationEntries } from '../../shared/pi-conversation.mjs';
import { executionStatusLabel } from '../../shared/superagent-presentation.mjs';
import { api } from './data';
import { loadSession } from './session';
import { useTheme } from './Theme';
import { useBackLayer } from './back-navigation';
import { useMessageOutbox } from './message-outbox';
import { taskLabel, taskPending, usePiTasks, type PiTask } from './pi-tasks';
import PaParticles, { type PaVisualState } from './PaParticles';
import {
  MemoryRecord,
  TimelineList,
  useVoice,
  type PaRequest as Request,
  type PaTimelineItem as Item,
  type PersonalAgentPageProps,
} from './PersonalAgentPage';
import type { DelegatedTask } from './SuperAgentCaretaker';
import type { UnifiedConversation } from './UnifiedConversations';
import type { FocusRadarSnapshot } from './FocusRadarPage';
import type { PiTurn, Settings } from './types';

const MemorySettings = lazy(() =>
  import('./MemorySettings').then((module) => ({ default: module.MemorySettings })),
);
const PersonalPanel = lazy(() =>
  import('./SuperAgentPersonalPanel').then((module) => ({
    default: module.SuperAgentPersonalPanel,
  })),
);
const Agenda = lazy(() =>
  import('./SuperAgentAgenda').then((module) => ({ default: module.SuperAgentAgenda })),
);
const Briefings = lazy(() =>
  import('./SuperAgentBriefings').then((module) => ({ default: module.SuperAgentBriefings })),
);
const Cycles = lazy(() =>
  import('./SuperAgentCycles').then((module) => ({ default: module.SuperAgentCycles })),
);

const kinds = {
  attention: '待你确认',
  agenda: '日程',
  briefing: '简报',
  radar: '关注雷达',
  memory: '记忆',
  task: '任务',
  cycle: '周期',
} as const;
type Kind = keyof typeof kinds;
type Source = Exclude<Kind, 'attention'>;
const sourceTypes = new Set<string>(['task', 'agenda', 'briefing', 'radar', 'memory', 'cycle']);
type Sources = Partial<Record<Source, 'ok' | 'unavailable'>>;
type Home = { asOf: string; cards: Item[]; sources: Sources };
type Timeline = { asOf: string; items: Item[]; next: string | null; sources: Sources };
type Runtime = 'Pi' | 'DPH' | 'Remote';
type Computer = {
  deviceId: string;
  projectId: string;
  deviceName: string;
  projectName: string;
  online: boolean;
};
type TaskSnapshot = {
  tasks: DelegatedTask[];
  runtimes?: Runtime[];
  attachmentRuntimes?: Runtime[];
  computers?: Computer[];
  runtimeAvailability?: { DPH?: { available: boolean } };
};
type Message = {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  createdAt: string;
  taskId?: string;
  state?: 'thinking' | 'delegated' | 'report' | 'unknown';
  attachments?: string[];
};
type Approval = { id: string; taskId: string; revision: number; text: string };
type PaProps = PersonalAgentPageProps & { settings: Settings; scope: string };

const itemKey = ({ id, kind }: Item) => JSON.stringify([kind, id]);
function validItem(item: Item) {
  return (
    !!item &&
    typeof item.id === 'string' &&
    Object.hasOwn(kinds, item.kind) &&
    typeof item.title === 'string' &&
    typeof item.reason === 'string' &&
    Number.isFinite(Date.parse(item.occurredAt)) &&
    !!item.sourceRef &&
    sourceTypes.has(item.sourceRef.type) &&
    typeof item.sourceRef.id === 'string' &&
    item.action?.type === `open-${item.sourceRef.type}`
  );
}

function mergeTimeline(page: Timeline, previous?: Timeline): Timeline {
  if (previous && page.asOf !== previous.asOf) throw new Error('时间线已变化，请刷新。');
  const byId = new Map<string, Item>();
  for (const item of [...(previous?.items ?? []), ...page.items]) {
    if (validItem(item) && !byId.has(itemKey(item))) byId.set(itemKey(item), item);
  }
  return { ...page, items: [...byId.values()], sources: { ...previous?.sources, ...page.sources } };
}

const active = (task: DelegatedTask) => ['queued', 'running', 'waiting_user'].includes(task.status);
const statusCode = (error: unknown) => (error as { status?: number })?.status ?? 0;
const messageOf = (error: unknown) => (error instanceof Error ? error.message : '请求暂不可用。');
const timeFormat = new Intl.DateTimeFormat('zh-CN', {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});
const timeOf = (value: string) => timeFormat.format(new Date(value));
const fallback = () => h('p', { role: 'status' }, '正在打开…');
const button = (label: string, onClick: () => void, extra: Record<string, unknown> = {}) =>
  h('button', { type: 'button', onClick, ...extra }, label);
const actions = (...children: ReactNode[]) => h('div', { className: 'pa-ideas' }, ...children);
const notice = (text: string, child?: ReactNode) =>
  h('div', { className: 'pa-notice', role: 'status' }, text, child);

function readMessages(key: string): Message[] {
  try {
    const result = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(result)
      ? result
          .filter(
            (item) =>
              item &&
              typeof item.id === 'string' &&
              typeof item.text === 'string' &&
              typeof item.createdAt === 'string' &&
              ['user', 'assistant'].includes(item.role),
          )
          .slice(-60)
      : [];
  } catch {
    return [];
  }
}

function mergeMessages(previous: Message[], entries: Message[]) {
  const items = new Map(previous.map((item) => [item.id, item]));
  for (const item of entries) items.set(item.id, item);
  return [...items.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).slice(-60);
}

function reportFor(task: DelegatedTask): Message[] {
  const text =
    task.status === 'waiting_user' ? task.attention || task.report : task.report || task.attention;
  if (!text) return [];
  return [
    {
      id: `task-report-${task.id}:${task.revision ?? 0}`,
      role: 'assistant',
      taskId: task.id,
      state: 'report',
      text,
      createdAt: task.updatedAt || task.createdAt || new Date().toISOString(),
    },
  ];
}

function mergeTask(current: DelegatedTask | undefined, next: DelegatedTask) {
  if (!current) return next;
  if ((current.revision ?? 0) > (next.revision ?? 0)) return current;
  if (!active(current) && active(next) && current.revision === next.revision) return current;
  return next;
}

function useScope(settings: Settings) {
  const controller = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    const current = new AbortController();
    controller.current = current;
    const reset = () => current.abort();
    window.addEventListener('astral:account-reset', reset);
    return () => {
      reset();
      window.removeEventListener('astral:account-reset', reset);
    };
  }, []);
  const live = () => controller.current?.signal.aborted === false;
  const request: Request = async <T>(
    path: string,
    body?: unknown,
    method?: string,
    signal?: AbortSignal,
  ) => {
    const account = controller.current?.signal;
    if (!settings.sessionToken || !account || account.aborted)
      throw new DOMException('登录已切换。', 'AbortError');
    const combined = signal ? AbortSignal.any([signal, account]) : account;
    const result = await api<T>(settings, path, body, method, false, {
      fresh: true,
      signal: combined,
    });
    combined.throwIfAborted();
    return result;
  };
  return { request, live, scopeSignal: controller };
}

function useProjection(
  request: Request,
  view: 'home' | 'chronicle',
  kind: Kind | '',
  available: boolean,
) {
  const [home, setHome] = useState<Home | null>(null);
  const [feed, setFeed] = useState<{ kind: Kind | ''; value: Timeline } | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const query = useRef<AbortController | null>(null);
  const timeline = feed?.kind === kind ? feed.value : null;

  async function load(before?: string) {
    if (!available || document.hidden || (before && query.current)) return;
    query.current?.abort();
    const controller = new AbortController();
    query.current = controller;
    setLoading(true);
    setError('');
    try {
      if (view === 'home') {
        const result = await request<Home>(
          '/personal-agent/home',
          undefined,
          'GET',
          controller.signal,
        );
        controller.signal.throwIfAborted();
        setHome({ ...result, cards: result.cards.filter(validItem).slice(0, 3) });
      } else {
        const params = new URLSearchParams({ limit: '20' });
        if (kind) params.set('kind', kind);
        if (before) params.set('before', before);
        const page = await request<Timeline>(
          '/personal-agent/timeline?' + params,
          undefined,
          'GET',
          controller.signal,
        );
        controller.signal.throwIfAborted();
        setFeed({ kind, value: mergeTimeline(page, before ? (timeline ?? undefined) : undefined) });
      }
    } catch (error) {
      if (!controller.signal.aborted && (error as Error).name !== 'AbortError')
        setError(
          before && statusCode(error) === 400 ? '此页游标已失效，请刷新时间线。' : messageOf(error),
        );
    } finally {
      if (query.current === controller) {
        query.current = null;
        if (!controller.signal.aborted) setLoading(false);
      }
    }
  }

  useEffect(() => {
    setError('');
    setLoading(false);
    void load();
    const changed = () => {
      if (!document.hidden) setRefresh((value) => value + 1);
    };
    document.addEventListener('visibilitychange', changed);
    window.addEventListener('astral:agenda-changed', changed);
    window.addEventListener('astral:task-report', changed);
    return () => {
      query.current?.abort();
      query.current = null;
      document.removeEventListener('visibilitychange', changed);
      window.removeEventListener('astral:agenda-changed', changed);
      window.removeEventListener('astral:task-report', changed);
    };
  }, [view, kind, refresh, available]);
  return { home, timeline, loading, error, reload: () => setRefresh((value) => value + 1), load };
}

function useDelegation(scope: string, request: Request, live: () => boolean, enabled: boolean) {
  const key = 'astral.superagent.chat:' + scope;
  const [messages, setMessages] = useState(() => readMessages(key));
  const [snapshot, setSnapshot] = useState<TaskSnapshot | null>(null);
  const [error, setError] = useState('');
  const [latestId, selectTask] = useState('');
  const [refresh, setRefresh] = useState(0);
  const tasksRef = useRef<DelegatedTask[]>([]);
  const reportKeys = useRef(
    new Set(messages.filter((item) => item.state === 'report').map((item) => item.id)),
  );
  const reportObserved = useRef(false);
  const tasks = snapshot?.tasks ?? [];

  function append(entries: Message[]) {
    if (!entries.length || !live()) return;
    const next = mergeMessages(readMessages(key), entries);
    try {
      localStorage.setItem(key, JSON.stringify(next));
      setMessages(next);
    } catch {
      setMessages((previous) => mergeMessages(previous, entries));
    }
  }

  function publish(next: DelegatedTask[]) {
    const reports = next.flatMap(reportFor).filter((item) => {
      if (reportKeys.current.has(item.id)) return false;
      reportKeys.current.add(item.id);
      return true;
    });
    append(reports);
    if (reports.length && reportObserved.current)
      window.dispatchEvent(new Event('astral:task-report'));
    reportObserved.current = true;
  }

  function receive(task: DelegatedTask) {
    const current = tasksRef.current;
    const accepted = mergeTask(
      current.find((item) => item.id === task.id),
      task,
    );
    const next = [accepted, ...current.filter((item) => item.id !== task.id)];
    tasksRef.current = next;
    setSnapshot((old) => ({ ...old, tasks: next }));
    publish([accepted]);
    selectTask(accepted.id);
    setRefresh((value) => value + 1);
  }

  useEffect(() => {
    if (!enabled) return;
    let pending: AbortController | null = null;
    const load = async () => {
      if (document.hidden || pending || !live()) return;
      const controller = new AbortController();
      pending = controller;
      const start = tasksRef.current;
      try {
        const result = await request<TaskSnapshot>(
          '/superagent/tasks',
          undefined,
          'GET',
          controller.signal,
        );
        controller.signal.throwIfAborted();
        const known = new Map(tasksRef.current.map((task) => [task.id, task]));
        const received = result.tasks.map((task) => mergeTask(known.get(task.id), task));
        const present = new Set(received.map((task) => task.id));
        // Retain a receipt accepted while this read was already in flight.
        const previous = new Set(start);
        const newer = tasksRef.current.filter(
          (task) => !present.has(task.id) && !previous.has(task),
        );
        const next = [...newer, ...received];
        tasksRef.current = next;
        setSnapshot({ ...result, tasks: next });
        setError('');
        publish(next);
      } catch (error) {
        if (!controller.signal.aborted && live()) setError(messageOf(error));
      } finally {
        if (pending === controller) pending = null;
      }
    };
    const visibility = () => {
      if (document.hidden) {
        pending?.abort();
        pending = null;
      } else void load();
    };
    void load();
    const timer = window.setInterval(load, 3500);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      pending?.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [enabled, refresh]);

  const recorded = [...messages].reverse().find((message) => message.taskId)?.taskId;
  return {
    messages,
    append,
    tasks,
    snapshot,
    error,
    receive,
    selectTask,
    current: tasks.find((task) => task.id === (latestId || recorded)),
    refresh: () => setRefresh((value) => value + 1),
  };
}

function useTextPulse(key: string, text: string, running: boolean) {
  const previous = useRef({ key, text });
  const [pulse, setPulse] = useState<string | null>(null);
  useEffect(() => {
    const changed = previous.current.key === key && previous.current.text !== text;
    previous.current = { key, text };
    if (!running || !changed || !text || document.hidden) {
      setPulse(null);
      return;
    }
    setPulse(key);
    const timer = window.setTimeout(() => setPulse(null), 700);
    return () => window.clearTimeout(timer);
  }, [key, text, running]);
  return running && pulse === key;
}

function pivot(kind: Kind, item: Item) {
  return h(
    'span',
    { className: 'pa-card-meta' },
    kinds[kind],
    h('time', { dateTime: item.occurredAt }, timeOf(item.occurredAt)),
  );
}

function spotlight(event: PointerEvent<HTMLButtonElement>) {
  const { currentTarget: el, clientX, clientY } = event;
  const rect = el.getBoundingClientRect();
  el.style.setProperty('--mx', `${clientX - rect.left}px`);
  el.style.setProperty('--my', `${clientY - rect.top}px`);
}

function SourcesNotice({ sources }: { sources?: Sources }) {
  const missing = Object.entries(sources ?? {}).filter(([, state]) => state === 'unavailable');
  return missing.length
    ? notice('暂不可用：' + missing.map(([key]) => kinds[key as Source]).join('、'))
    : null;
}

function PaDialog({
  title,
  children,
  onClose,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    ref.current?.showModal();
  }, []);
  function dismiss() {
    ref.current?.close();
    onClose();
  }
  useBackLayer(true, dismiss, 105);
  return h(
    'dialog',
    {
      ref,
      className: 'pa-source',
      'aria-label': title,
      onCancel: (event: React.SyntheticEvent) => {
        event.preventDefault();
        dismiss();
      },
    },
    h(
      'form',
      null,
      h(
        'button',
        { type: 'button', 'aria-label': '关闭详情', onClick: dismiss },
        h(X, { size: 18, 'aria-hidden': true }),
      ),
    ),
    h('h2', null, title),
    h(Suspense, { fallback: fallback() }, children),
  );
}

export default function ConnectedPersonalAgent(props: PaProps) {
  const { settings, scope } = props;
  const { request, live, scopeSignal } = useScope(settings);
  const { appearance, toggle } = useTheme();
  const session = loadSession(settings);
  const owner = session?.token === settings.sessionToken ? session!.user.id : '';
  const available = !!owner && props.connected !== false;
  const [view, setView] = useState<'home' | 'chronicle'>('home');
  const [kind, setKind] = useState<Kind | ''>('');
  const [mode, setMode] = useState<'delegate' | 'conversation'>('delegate');
  const [draft, setDraft] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [runtime, setRuntime] = useState<Runtime | ''>('');
  const [computer, setComputer] = useState('');
  const [reply, setReply] = useState<{ id: string; text: string } | null>(null);
  const [proactive, setProactive] = useState(false);
  const [detail, setDetail] = useState<{ title: string; body: ReactNode } | null>(null);
  const [catalogue, setCatalogue] = useState<UnifiedConversation[]>([]);
  const [selected, setSelected] = useState('');
  const [historySnapshot, setHistorySnapshot] = useState<{ id: string; turns: PiTurn[] } | null>(
    null,
  );
  const submitting = useRef(false);
  const pending = useRef<{
    id: string;
    files: File[];
    attachments: string[];
    text: string;
    target: string;
  } | null>(null);
  const approval = useRef<Approval | null>(null);
  const creating = useRef<string | null>(null);
  const priorCards = useRef(new Set<string>());
  const sourceTrigger = useRef<HTMLButtonElement | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const projection = useProjection(request, view, kind, available);
  const delegation = useDelegation(
    scope,
    request,
    live,
    available && view === 'home' && mode === 'delegate',
  );
  const { tasks: piTasks } = usePiTasks(settings, available);
  const { manager: outbox, rows } = useMessageOutbox(settings, owner || 'guest');
  const voice = useVoice(available && view === 'home', (text) =>
    setDraft((value) =>
      [value, text]
        .filter(Boolean)
        .join(value.endsWith('\n') ? '' : ' ')
        .slice(0, 8000),
    ),
  );
  const choice = catalogue.find((item) => item.id === selected);
  const canSendToConversation =
    choice?.active.origin === 'server' && choice.active.runtime.backend === 'pi';
  const currentNative = canSendToConversation ? choice.active.nativeId : undefined;
  const conversationTasks = piTasks.filter((task) => task.conversationId === currentNative);
  const currentTurn = conversationTasks.filter(taskPending).at(-1) ?? conversationTasks.at(-1);
  const turns = (
    currentNative
      ? conversationEntries(
          historySnapshot?.id === currentNative ? historySnapshot.turns : [],
          conversationTasks,
          currentNative,
        )
      : []
  ) as { turn: PiTurn; task: PiTask | null }[];
  const sendingRows = rows.filter(
    ({ payload }) => currentNative && payload.conversationId === currentNative,
  );
  const task = delegation.current;
  const piDelegation =
    task?.runtime === 'Pi'
      ? piTasks.find(
          (turn) => turn.conversationId === (task.conversationId ?? task.id) && taskPending(turn),
        )
      : undefined;

  const snapshot = delegation.snapshot;
  const runtimes = (snapshot?.runtimes ?? []).filter(
    (value) => value !== 'DPH' || snapshot?.runtimeAvailability?.DPH?.available !== false,
  );
  const executor = runtimes.includes(runtime as Runtime) ? (runtime as Runtime) : runtimes[0];
  const target = snapshot?.computers?.find(
    (item) => item.deviceId + ':' + item.projectId === computer,
  );
  const canAttach =
    mode === 'conversation'
      ? canSendToConversation
      : !!executor && !!snapshot?.attachmentRuntimes?.includes(executor);
  const unknown = [...delegation.messages]
    .reverse()
    .find((item) => item.state === 'unknown' && item.role === 'user');
  const unknownDraft = delegation.messages.some(
    (item) =>
      item.state === 'unknown' &&
      item.role === 'user' &&
      item.text === (draft.trim() || '请处理附件'),
  );
  const uncertainTurn = sendingRows.find(
    (row) => row.status === 'unknown' || row.status === 'rejected',
  );

  const currentText =
    mode === 'conversation'
      ? currentTurn?.output || ''
      : piDelegation?.output || (reply?.id === task?.id ? reply?.text || '' : '');
  const isRunning =
    mode === 'conversation'
      ? !!currentTurn && taskPending(currentTurn)
      : task?.status === 'running' || task?.status === 'queued';
  const textAdvancing = useTextPulse(
    (mode === 'conversation' ? currentTurn?.id : task?.id) ?? '',
    currentText,
    isRunning,
  );
  const queued =
    mode === 'conversation' &&
    sendingRows.some((row) => row.status === 'sending' || row.status === 'queued');
  const visual: PaVisualState =
    voice.status === 'listening'
      ? 'listening'
      : textAdvancing
        ? 'speaking'
        : isRunning || queued || busy === '发送'
          ? 'thinking'
          : proactive
            ? 'proactive'
            : 'idle';

  // Surface live DPH text only for the selected, actively running delegation.
  useEffect(() => {
    if (
      mode !== 'delegate' ||
      view !== 'home' ||
      !task ||
      task.status !== 'running' ||
      (task.runtime !== 'DPH' && task.origin !== 'dph')
    )
      return;
    const controller = new AbortController();
    let reading = false;
    const load = async () => {
      if (document.hidden || reading || controller.signal.aborted) return;
      reading = true;
      try {
        const result = await request<{
          execution: { messages?: { role: string; text: string }[] };
        }>(
          '/superagent/dph/tasks/' + encodeURIComponent(task.id),
          undefined,
          'GET',
          controller.signal,
        );
        if (!controller.signal.aborted) {
          const text =
            result.execution?.messages?.filter((message) => message.role === 'assistant').at(-1)
              ?.text || '';
          setReply({ id: task.id, text });
        }
      } catch {
        // The task snapshot remains the status authority if live execution is unavailable.
      } finally {
        reading = false;
      }
    };
    void load();
    const timer = window.setInterval(load, 500);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [mode, view, task?.id, task?.status]);

  useEffect(() => {
    if (view !== 'home' || !projection.home || document.hidden) return;
    const seen = priorCards.current;
    const revisions = projection.home.cards.map((item) =>
      JSON.stringify([
        item.sourceRef.type,
        item.sourceRef.id,
        item.kind,
        item.occurredAt,
        item.title,
        item.reason,
      ]),
    );
    const fresh = revisions.some((key) => !seen.has(key));
    for (const key of revisions) seen.add(key);
    if (visual !== 'idle' || !fresh) return;
    setProactive(true);
    const end = window.setTimeout(() => setProactive(false), 600);
    return () => {
      window.clearTimeout(end);
      setProactive(false);
    };
  }, [view, projection.home]);

  useEffect(() => {
    const ids = new Set(piTasks.map((task) => task.id));
    const observed = sendingRows
      .filter((row) => ids.has(row.payload.id))
      .map((row) => row.payload.id);
    if (observed.length) outbox.confirm(observed);
  }, [rows, piTasks, currentNative]);

  useEffect(() => {
    if (!available || mode !== 'conversation') return;
    const controller = new AbortController();
    void request<{ conversations: UnifiedConversation[] }>(
      '/assistant/conversations?targets=deferred',
      undefined,
      'GET',
      controller.signal,
    )
      .then(({ conversations }) => {
        if (!controller.signal.aborted)
          setCatalogue(conversations.filter((item) => !item.archivedAt));
      })
      .catch((error) => {
        if (!controller.signal.aborted && live()) setError(messageOf(error));
      });
    return () => controller.abort();
  }, [available, mode]);

  useEffect(() => {
    if (!available || mode !== 'conversation' || !currentNative) return;
    const controller = new AbortController();
    void request<{ turns: PiTurn[] }>(
      '/pi/conversations/' + encodeURIComponent(currentNative),
      undefined,
      'GET',
      controller.signal,
    )
      .then(({ turns }) => {
        if (!controller.signal.aborted) setHistorySnapshot({ id: currentNative, turns });
      })
      .catch((error) => {
        if (!controller.signal.aborted && live()) setError(messageOf(error));
      });
    return () => controller.abort();
  }, [available, mode, currentNative]);

  // Use the same read and cancellation scope for both explicit send paths.
  async function work(label: string, run: () => Promise<void>) {
    if (!available || !live() || submitting.current) return;
    submitting.current = true;
    setBusy(label);
    setError('');
    try {
      await run();
    } catch (error) {
      if (live()) setError(messageOf(error));
    } finally {
      submitting.current = false;
      if (live()) setBusy('');
    }
  }

  function clearDraft() {
    setDraft('');
    setFiles([]);
    pending.current = null;
  }

  async function upload(id: string, chosen: File[], staged: string[], signal?: AbortSignal) {
    if (!chosen.length) return;
    const { uploadChatFile } = await import('./chat-file-transport');
    for (const file of chosen.slice(staged.length)) {
      if (!live()) return;
      const uploaded = await uploadChatFile(settings, id, file, { signal });
      if (!live()) return;
      staged.push(uploaded.id);
    }
  }

  function accept(entry: Message, task: DelegatedTask) {
    delegation.receive(task);
    delegation.append([
      { ...entry, state: undefined, taskId: task.id },
      {
        id: entry.id + '-receipt',
        taskId: task.id,
        role: 'assistant',
        state: 'delegated',
        text: task.authorizationRequest ? '电脑操作正在等待你的授权。' : '已收到任务回执。',
        createdAt: entry.createdAt,
      },
    ]);
  }

  async function authorize(target: DelegatedTask, text: string) {
    const revision = target.revision;
    if (
      !revision ||
      (text === '撤销授权'
        ? !computerAuthorizationActive(target, Date.now()) || target.authorization?.backgroundPlanId
        : !target.authorizationRequest || target.authorizationRequest.backgroundPlanId)
    )
      return;
    await work('授权', async () => {
      const previous = approval.current;
      const payload =
        previous?.taskId === target.id && previous.revision === revision && previous.text === text
          ? previous
          : { id: crypto.randomUUID(), taskId: target.id, revision, text };
      approval.current = payload;
      try {
        const result = await request<{ task: DelegatedTask }>(
          '/superagent/computer/authorize',
          payload,
        );
        accept(
          { id: payload.id, role: 'user', text, createdAt: new Date().toISOString() },
          result.task,
        );
        approval.current = null;
        if (draft.trim() === text) setDraft('');
      } catch (error) {
        if (statusCode(error) === 409) {
          approval.current = null;
          delegation.refresh();
          throw new Error('授权已变化，刷新后请核对任务状态。');
        }
        throw error;
      }
    });
  }

  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || !available || (!draft.trim() && !files.length)) return;
    const input = draft.trim() || '请处理附件';
    if (mode === 'conversation') {
      if (!choice || choice.active.origin !== 'server' || choice.active.runtime.backend !== 'pi')
        return;
      void work('发送', async () => {
        const id = crypto.randomUUID();
        const { uploadChatFile } = files.length
          ? await import('./chat-file-transport')
          : { uploadChatFile: null };
        const attached = [];
        for (const file of files) {
          if (!live() || !uploadChatFile) return;
          attached.push(
            await uploadChatFile(settings, choice.active.nativeId, file, {
              signal: scopeSignal.current?.signal,
            }),
          );
        }
        if (!live()) return;
        outbox.add(
          {
            id,
            conversationId: choice.active.nativeId,
            input,
            projectId: choice.active.runtime.projectId,
            access: 'read',
            thinkingLevel: 'off',
            attachments: attached.map((file) => file.id),
            parentId: null,
            mode: 'queue',
            deliveryPreference: 'queue',
          },
          attached,
        );
        clearDraft();
      });
      return;
    }
    if (!files.length && parseComputerAuthorization(input)) {
      const decision = resolveComputerAuthorization(input, delegation.tasks, Date.now());
      if (decision?.candidates.length !== 1) {
        setError('请在对应任务上确认授权或撤销。');
        return;
      }
      void authorize(decision.candidates[0], input);
      return;
    }
    if (
      unknownDraft ||
      !executor ||
      (files.length && !canAttach) ||
      (executor === 'Remote' && !target?.online)
    )
      return;
    void work('发送', async () => {
      const targetKey = target ? target.deviceId + ':' + target.projectId : '';
      const attemptKey = executor + ':' + targetKey;
      const old = pending.current;
      const attempt =
        old?.text === input && old.files === files && old.target === attemptKey
          ? old
          : { id: crypto.randomUUID(), files, attachments: [], text: input, target: attemptKey };
      pending.current = attempt;
      await upload(attempt.id, files, attempt.attachments, scopeSignal.current?.signal);
      if (!live()) return;
      const entry: Message = {
        id: attempt.id,
        role: 'user',
        text: input,
        createdAt: new Date().toISOString(),
        ...(files.length ? { attachments: files.map((file) => file.name) } : {}),
      };
      const remote = executor === 'Remote' && target;
      // Save the original ID before sending so a reload can reconcile without replaying.
      delegation.append([{ ...entry, state: 'unknown' }]);
      try {
        const result = await request<{ task: DelegatedTask }>(
          remote ? '/superagent/computer/tasks' : '/superagent/tasks',
          {
            id: attempt.id,
            title: input.slice(0, 120),
            input,
            ...(remote
              ? {
                  deviceId: remote.deviceId,
                  projectId: remote.projectId,
                  ...computerAccess(input, 'auto'),
                }
              : {
                  runtime: executor,
                  ...(attempt.attachments.length ? { attachments: attempt.attachments } : {}),
                }),
          },
        );
        accept(entry, result.task);
        clearDraft();
      } catch (error) {
        if (statusCode(error) === 0 || statusCode(error) >= 500 || statusCode(error) === 409) {
          throw new Error('提交结果待核对。请查询原回执，避免重复委派。');
        }
        delegation.append([{ ...entry, state: undefined }]);
        throw error;
      }
    });
  }

  function checkReceipt(entry: Message) {
    void work('核对回执', async () => {
      const result = await request<{ task: DelegatedTask | null }>(
        '/superagent/tasks/' + encodeURIComponent(entry.id),
      );
      if (result.task) {
        accept(entry, result.task);
        if (draft.trim() === entry.text) clearDraft();
      } else {
        // Only an explicit send after a negative lookup can reuse the prepared request ID.
        delegation.append([{ ...entry, state: undefined }]);
        setError('服务器尚无此回执。可核对内容后自行发送。');
      }
    });
  }

  function stopTask(item: DelegatedTask) {
    if (!active(item) || !item.revision) return;
    void work('停止', async () => {
      try {
        const result = await request<{ task: DelegatedTask }>(
          '/superagent/tasks/' + encodeURIComponent(item.id),
          { revision: item.revision },
          'DELETE',
        );
        delegation.receive(result.task);
      } catch (error) {
        delegation.refresh();
        throw new Error(
          statusCode(error) === 409
            ? '任务状态已更新，请核对最新版本。'
            : '停止结果待核对，请查看最新任务状态。',
        );
      }
    });
  }

  function createConversation() {
    void work('新建对话', async () => {
      creating.current ??= crypto.randomUUID();
      const result = await request<{ conversation: UnifiedConversation }>(
        '/assistant/conversations',
        {
          id: creating.current,
          target: { origin: 'server', projectId: null },
        },
      );
      const conversation = result.conversation;
      creating.current = null;
      setCatalogue((old) => [conversation, ...old.filter((item) => item.id !== conversation.id)]);
      setSelected(conversation.id);
    });
  }

  function closeDetail() {
    setDetail(null);
    sourceTrigger.current?.focus();
    sourceTrigger.current = null;
  }

  function openFollow(follow: NonNullable<PaProps['followRequest']>) {
    if (follow.tab === 'agenda') {
      setDetail({
        title: '日程',
        body: h(Agenda, { settings, active: true, focusId: follow.agendaItemId }),
      });
    } else if (follow.tab === 'briefings') {
      const body = follow.legacyReport
        ? h(Briefings, { settings, active: true, reportId: follow.reportId })
        : h(Cycles, {
            settings,
            active: true,
            reportId: follow.reportId,
            onOpenTask: props.onOpenTask,
          });
      setDetail({ title: follow.legacyReport ? '简报' : '周期计划', body });
    } else {
      setDetail({
        title: '个人助理',
        body: h(PersonalPanel, {
          settings,
          tasks: delegation.tasks,
          request: follow,
          embedded: true,
          onOpenTask: props.onOpenTask,
          onOpenSource: props.onOpenSource,
        }),
      });
    }
  }

  useEffect(() => {
    if (available && props.followRequest) openFollow(props.followRequest);
  }, [props.followRequest, available]);

  function openTask(item: DelegatedTask) {
    if (item.origin === 'dph' || item.runtime === 'DPH') {
      props.onOpenTask?.(item.id, 'dph');
    } else if (item.conversationId) {
      props.onOpenTask?.(item.conversationId, item.origin);
    }
  }

  function openSource(item: Item, trigger: HTMLButtonElement) {
    if (!validItem(item) || !available) return;
    const id = item.sourceRef.id;
    const lookupId = encodeURIComponent(id);
    sourceTrigger.current = trigger;
    switch (item.sourceRef.type) {
      case 'memory':
        setDetail({
          title: item.title,
          body: h(MemoryRecord, { id, request, onUpdated: projection.reload }),
        });
        break;
      case 'agenda':
        openFollow({ tab: 'agenda', agendaItemId: id });
        break;
      case 'briefing':
        openFollow({ tab: 'briefings', reportId: id, legacyReport: true });
        break;
      case 'cycle':
        openFollow({ tab: 'briefings', reportId: id });
        break;
      case 'task':
        void work('读取任务', async () => {
          const result = await request<{ task: DelegatedTask | null }>(
            '/superagent/tasks/' + lookupId,
          );
          if (!result.task || result.task.id !== id) throw new Error('此任务已不可见。');
          delegation.receive(result.task);
          setView('home');
          setMode('delegate');
          window.setTimeout(() => {
            if (live()) document.getElementById('pa-current-task')?.focus();
          }, 0);
        });
        break;
      case 'radar':
        void work('读取关注雷达', async () => {
          const result = await request<FocusRadarSnapshot>('/focus-radar');
          const record = result.items.find((candidate) => candidate.id === id);
          if (!record) throw new Error('此雷达动态已不可见。');
          setDetail({
            title: record.title,
            body: h(
              Fragment,
              null,
              h('p', null, record.summary),
              record.target &&
                props.onOpenSource &&
                actions(button('查看来源', () => props.onOpenSource!(record))),
            ),
          });
        });
        break;
    }
  }

  function changeView(next: typeof view) {
    setError('');
    setView(next);
  }

  function selectFiles(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const chosen = Array.from(input.files ?? []);
    input.value = '';
    if (chosen.some((file) => file.size > attachmentMaxBytes)) setError(attachmentSizeMessage);
    setFiles((previous) =>
      [...previous, ...chosen.filter((file) => file.size <= attachmentMaxBytes)].slice(0, 5),
    );
  }

  const openCurrent =
    !!task &&
    !!props.onOpenTask &&
    (task.origin === 'dph' || task.runtime === 'DPH' || !!task.conversationId);
  const latestText = mode === 'delegate' ? currentText : currentTurn?.output;
  const taskStatus =
    task?.status === 'unknown' ? '执行结果待核对' : task && executionStatusLabel(task.status);
  const status =
    visual === 'listening'
      ? '正在倾听'
      : visual === 'speaking'
        ? '正在回复'
        : visual === 'proactive'
          ? '有关怀提醒'
          : (mode === 'delegate' && task?.status === 'queued') || queued
            ? '排队中'
            : visual === 'thinking'
              ? '正在处理'
              : '空闲';
  const label = mode === 'delegate' ? '发送委派' : '发送到所选对话';
  const sendDisabled =
    !available ||
    !!busy ||
    (!draft.trim() && !files.length) ||
    (!!files.length && !canAttach) ||
    (mode === 'delegate'
      ? !!unknownDraft || !executor || (executor === 'Remote' && !target?.online)
      : !canSendToConversation);

  const history =
    mode === 'delegate'
      ? h(
          'div',
          { className: 'pa-exchange', 'aria-label': '委派记录' },
          delegation.messages.map((item) =>
            h(
              'p',
              { key: item.id, 'data-role': item.role },
              h('span', null, item.text),
              item.attachments?.length
                ? h('small', null, ' · ' + item.attachments.join('、'))
                : null,
              item.state === 'unknown' &&
                button('核对原回执', () => checkReceipt(item), { disabled: !!busy }),
              item.taskId &&
                delegation.tasks.some((task) => task.id === item.taskId) &&
                button('查看任务', () => delegation.selectTask(item.taskId!), { disabled: !!busy }),
            ),
          ),
        )
      : h(
          'div',
          { className: 'pa-exchange', 'aria-label': '持续对话记录' },
          turns.map(({ turn, task }) =>
            h(
              'article',
              { key: turn.id },
              h('p', null, turn.input),
              h('p', null, turn.output || (task && taskLabel(task))),
            ),
          ),
          conversationTasks
            .filter((task) => task.status === 'queued')
            .map((task) => h('p', { key: task.id }, task.input, ' · 排队中')),
          sendingRows.map((row) =>
            h(
              'p',
              { key: row.payload.id },
              row.payload.input,
              ' · ',
              row.status === 'unknown' ? '发送结果待核对' : row.error || '等待回执',
              row.status === 'unknown' &&
                button('核对发送结果', () => void outbox.reconcile(row.payload.id)),
              row.status === 'rejected' &&
                button('重试发送', () => void outbox.retry(row.payload.id)),
            ),
          ),
        );

  const controls = actions(
    h(
      'label',
      null,
      '发送方式 ',
      h(
        'select',
        {
          value: mode,
          'aria-label': '发送方式',
          disabled: !!busy || !!files.length,
          onChange: (event: ChangeEvent<HTMLSelectElement>) => {
            setError('');
            setMode(event.target.value === 'conversation' ? 'conversation' : 'delegate');
          },
        },
        h('option', { value: 'delegate' }, '独立委派'),
        h('option', { value: 'conversation' }, '持续对话'),
      ),
    ),
    mode === 'delegate' &&
      h(
        'label',
        null,
        '执行器 ',
        h(
          'select',
          {
            value: executor || '',
            'aria-label': '执行器',
            disabled: !!busy || !runtimes.length,
            onChange: (event: ChangeEvent<HTMLSelectElement>) =>
              setRuntime(event.target.value as Runtime),
          },
          !runtimes.length && h('option', { value: '' }, '暂无可用执行器'),
          runtimes.map((value) => h('option', { key: value, value }, value)),
        ),
      ),
    mode === 'delegate' &&
      executor === 'Remote' &&
      h(
        'label',
        null,
        '电脑项目 ',
        h(
          'select',
          {
            value: computer,
            'aria-label': '电脑项目',
            disabled: !!busy,
            onChange: (event: ChangeEvent<HTMLSelectElement>) => setComputer(event.target.value),
          },
          h('option', { value: '' }, '选择电脑项目'),
          snapshot?.computers?.map((value) =>
            h(
              'option',
              {
                key: value.deviceId + ':' + value.projectId,
                value: value.deviceId + ':' + value.projectId,
                disabled: !value.online,
              },
              value.deviceName + ' · ' + value.projectName,
            ),
          ),
        ),
      ),
    mode === 'conversation' &&
      h(
        'label',
        null,
        '持续对话 ',
        h(
          'select',
          {
            value: selected,
            'aria-label': '持续对话',
            disabled: !!busy || !!files.length,
            onChange: (event: ChangeEvent<HTMLSelectElement>) => setSelected(event.target.value),
          },
          h('option', { value: '' }, '请选择对话'),
          catalogue.map((item) => h('option', { key: item.id, value: item.id }, item.title)),
        ),
      ),
    mode === 'conversation' &&
      button('新建 Pi 对话', createConversation, { disabled: !!busy || !available }),
    mode === 'conversation' &&
      button('打开完整对话', () => {
        if (choice && props.onOpenTask)
          props.onOpenTask(choice.active.nativeId, choice.active.origin);
        else props.onAssistant();
      }),
    button('原管家与计划', props.onLegacy),
  );

  return h(
    'section',
    { className: 'pa-page', 'aria-label': 'Personal Agent', 'data-view': view },
    h(
      'div',
      { className: 'pa-layout' },
      h(
        'header',
        { className: 'pa-header' },
        h(
          props.onOpenNavigation ? 'button' : 'div',
          {
            className: 'pa-identity',
            ...(props.onOpenNavigation
              ? { type: 'button', onClick: props.onOpenNavigation, 'aria-label': '打开导航' }
              : {}),
          },
          h(Sparkles, { size: 18, 'aria-hidden': true }),
          h('span', null, 'Personal Agent'),
        ),
        h(
          'nav',
          { className: 'pa-tabs', 'aria-label': '个人助理栏目' },
          button('今日', () => changeView('home'), {
            'aria-current': view === 'home' ? 'page' : undefined,
          }),
          button('Chronicle', () => changeView('chronicle'), {
            'aria-current': view === 'chronicle' ? 'page' : undefined,
          }),
        ),
        h(
          'button',
          { type: 'button', className: 'pa-theme', 'aria-label': '切换外观', onClick: toggle },
          h(appearance === 'dark' ? Sun : Moon, { size: 17, 'aria-hidden': true }),
        ),
      ),
      !available &&
        notice(
          owner ? '服务器尚未连接，草稿仍可编辑。' : '请登录账号后查看个人记录。',
          !owner && props.onNavigate
            ? button('登录', () => props.onNavigate?.('account'))
            : undefined,
        ),
      error && notice(error),
      view === 'home'
        ? h(
            Fragment,
            null,
            h(
              'section',
              { className: 'pa-hero', 'aria-labelledby': 'pa-title' },
              h(
                'div',
                null,
                h(
                  'div',
                  { className: 'pa-eyebrow' },
                  h('span', { className: 'pa-date' }, '你的个人助理'),
                  h(
                    'span',
                    { className: 'pa-status', role: 'status', 'data-state': visual },
                    status,
                  ),
                ),
                h('h1', { id: 'pa-title' }, '今天，从哪里开始？'),
              ),
              h(
                'div',
                { className: 'pa-presence' },
                h(PaParticles, { state: visual, foreground: available }),
              ),
              h(
                'div',
                { className: 'pa-dialogue' },
                h(
                  'form',
                  { className: 'pa-composer', onSubmit: send },
                  h('textarea', {
                    rows: 1,
                    maxLength: 8000,
                    value: draft,
                    'aria-label': '给 Personal Agent 写消息',
                    placeholder: '问问星屿，或记一条想法…',
                    onChange: (event: ChangeEvent<HTMLTextAreaElement>) =>
                      setDraft(event.target.value),
                    onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => {
                      if (
                        event.key === 'Enter' &&
                        !event.shiftKey &&
                        !event.nativeEvent.isComposing
                      ) {
                        event.preventDefault();
                        if (!sendDisabled) event.currentTarget.form?.requestSubmit();
                      }
                    },
                  }),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'pa-theme',
                      disabled: !available || !!busy,
                      onClick: voice.activate,
                      'aria-label': voice.status === 'idle' ? '语音输入' : '停止语音输入',
                    },
                    h(Mic, { size: 17, 'aria-hidden': true }),
                  ),
                  h(
                    'button',
                    {
                      type: 'submit',
                      className: 'pa-send',
                      disabled: sendDisabled,
                      'aria-label': '发送消息',
                      title: label,
                    },
                    h(ArrowUp, { size: 18, 'aria-hidden': true }),
                  ),
                ),
                controls,
                mode === 'conversation' &&
                  choice &&
                  !canSendToConversation &&
                  notice('这个会话使用其他执行器，请打开完整对话继续。'),
                h('input', {
                  ref: picker,
                  type: 'file',
                  hidden: true,
                  multiple: true,
                  onChange: selectFiles,
                }),
                actions(
                  h(
                    'button',
                    {
                      type: 'button',
                      disabled: !canAttach || !!busy,
                      onClick: () => picker.current?.click(),
                    },
                    h(Paperclip, { size: 15, 'aria-hidden': true }),
                    '选择附件',
                  ),
                  ...files.map((file, index) =>
                    button(
                      '移除 ' + file.name,
                      () => setFiles((list) => list.filter((_, i) => index !== i)),
                      { key: index, disabled: !!busy },
                    ),
                  ),
                ),
                voice.status === 'starting' && notice('等待语音服务。识别文字会加入草稿。'),
                voice.status === 'stopping' && notice('正在等待识别结果。'),
                voice.error && notice(voice.error),
                busy && notice('正在' + busy + '…'),
                mode === 'delegate' &&
                  unknown &&
                  !busy &&
                  notice(
                    '有委派结果待核对。',
                    button('查看原回执', () => checkReceipt(unknown)),
                  ),
                mode === 'conversation' &&
                  uncertainTurn &&
                  notice(
                    uncertainTurn.status === 'unknown'
                      ? '持续对话发送结果待核对。'
                      : '持续对话发送未成功。',
                    uncertainTurn.status === 'unknown'
                      ? button('核对回执', () => void outbox.reconcile(uncertainTurn.payload.id))
                      : button('重试', () => void outbox.retry(uncertainTurn.payload.id)),
                  ),
                mode === 'delegate' &&
                  delegation.error &&
                  notice(delegation.error, button('刷新任务', delegation.refresh)),
                task &&
                  mode === 'delegate' &&
                  h(
                    'article',
                    { id: 'pa-current-task', tabIndex: -1, className: 'pa-notice' },
                    h('strong', null, task.title),
                    h('span', null, taskStatus),
                    task.attention && h('p', null, task.attention),
                    latestText && isRunning && h('p', { 'aria-live': 'off' }, latestText),
                    openCurrent && button('打开执行记录', () => openTask(task)),
                    active(task) &&
                      !!task.revision &&
                      button('停止任务', () => stopTask(task), { disabled: !!busy }),
                    task.authorizationRequest &&
                      !task.authorizationRequest.backgroundPlanId &&
                      h(
                        Fragment,
                        null,
                        h(
                          'p',
                          null,
                          task.authorizationRequest.reason,
                          ' · ',
                          task.authorizationRequest.access === 'edit' ? '允许编辑' : '只读',
                          task.authorizationRequest.execute ? ' · 可执行命令' : '',
                          ' · ',
                          task.authorizationRequest.deviceId,
                          ' / ',
                          task.authorizationRequest.projectId,
                        ),
                        button('授权 30 分钟', () => void authorize(task, '授权30分钟'), {
                          disabled: !!busy,
                        }),
                      ),
                    !!task.revision &&
                      computerAuthorizationActive(task, Date.now()) &&
                      !task.authorization?.backgroundPlanId &&
                      button('撤销授权', () => void authorize(task, '撤销授权'), {
                        disabled: !!busy,
                      }),
                  ),
                currentTurn &&
                  mode === 'conversation' &&
                  taskPending(currentTurn) &&
                  actions(
                    button(
                      '停止对话任务',
                      () =>
                        void work('停止', async () => {
                          await request(
                            '/pi/tasks/' + encodeURIComponent(currentTurn.id),
                            undefined,
                            'DELETE',
                          );
                        }),
                      { disabled: !!busy },
                    ),
                  ),
                h(
                  'details',
                  { className: 'pa-controls' },
                  h('summary', null, mode === 'delegate' ? '委派历史' : '对话进展'),
                  history,
                ),
              ),
            ),
            h(
              'section',
              { className: 'pa-care', 'aria-label': '关怀' },
              h(
                'header',
                { className: 'pa-section-heading' },
                h('h2', null, '关怀'),
                button('查看时间线', () => changeView('chronicle')),
              ),
              h(SourcesNotice, { sources: projection.home?.sources }),
              projection.error && notice(projection.error, button('重试', projection.reload)),
              !projection.home && projection.loading && fallback(),
              projection.home &&
                !projection.home.cards.length &&
                notice('目前没有需要你处理的关怀事项。'),
              h(
                'div',
                { className: 'pa-cards' },
                projection.home?.cards.map((item) =>
                  h(
                    'button',
                    {
                      key: itemKey(item),
                      type: 'button',
                      className: 'pa-card',
                      'data-kind': item.kind === 'attention' ? 'review' : item.kind,
                      'aria-label': '打开原记录：' + item.title,
                      onPointerMove: spotlight,
                      onClick: (event: React.MouseEvent<HTMLButtonElement>) =>
                        openSource(item, event.currentTarget),
                    },
                    pivot(item.kind, item),
                    h(
                      'span',
                      { className: 'pa-card-text' },
                      h('strong', null, item.title),
                      h('span', { className: 'pa-card-detail' }, item.reason),
                    ),
                    h(
                      'span',
                      { className: 'pa-card-foot' },
                      '打开原记录',
                      h(ArrowRight, { size: 14, 'aria-hidden': true }),
                    ),
                  ),
                ),
              ),
            ),
          )
        : h(
            'section',
            { className: 'pa-chronicle', 'aria-labelledby': 'pa-chronicle-title' },
            h('h1', { id: 'pa-chronicle-title' }, 'Chronicle'),
            h(
              'div',
              { className: 'pa-filters', role: 'group', 'aria-label': '筛选时间线' },
              button('全部', () => setKind(''), { 'aria-pressed': !kind }),
              ...Object.entries(kinds).map(([id, name]) =>
                button(name, () => setKind(id as Kind), { key: id, 'aria-pressed': kind === id }),
              ),
            ),
            actions(
              button('刷新', projection.reload, { disabled: !available || projection.loading }),
              button(
                '管理记忆',
                () => setDetail({ title: '管理记忆', body: h(MemorySettings, { settings }) }),
                { disabled: !available },
              ),
            ),
            h(SourcesNotice, { sources: projection.timeline?.sources }),
            projection.error && notice(projection.error, button('重试', projection.reload)),
            projection.loading && fallback(),
            projection.timeline &&
              (projection.timeline.items.length
                ? h(TimelineList, {
                    items: projection.timeline.items,
                    labels: kinds,
                    open: openSource,
                  })
                : notice('这个时间线里还没有记录。')),
            projection.timeline?.next &&
              actions(
                button('加载更多', () => void projection.load(projection.timeline!.next!), {
                  disabled: projection.loading,
                }),
              ),
          ),
      detail && h(PaDialog, { title: detail.title, onClose: closeDetail, children: detail.body }),
    ),
  );
}

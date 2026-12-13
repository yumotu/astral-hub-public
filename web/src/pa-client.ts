import './pa-continue.css';
import { AgendaDrafts } from './agenda-draft';
import type { ExcerptSelection } from './pa-excerpts';
import { submitComputerDecision } from './computer-decision';
import {
  Fragment,
  Suspense,
  createElement as h,
  lazy,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type ChangeEvent,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { CircleStop, Search, ShieldCheck, X } from 'lucide-react';
import { PaComposer } from './PaComposer';
import { PaMessage } from './PaMessage';
import { projectLabels } from './project-finder';
import {
  computerAccess,
  computerAuthorizationActive,
  parseComputerAuthorization,
  resolveComputerAuthorization,
} from '../../shared/computer-authorization.mjs';
import { attachmentMaxBytes, attachmentSizeMessage } from '../../deploy/pi/attachment-limits.mjs';
import { conversationState, activityState, deliveryState, turnState, verifyDelegation } from './pa-agentcore';
import { executionStatusLabel } from '../../shared/superagent-presentation.mjs';
import { api } from './data';
import { loadSession, serverIdentity } from './session';
import { usePaReading } from './pa-reading';
import type { MaterialSearch } from './pa-materials';
import type { FindHit } from './pa-transcript';
import { usePaFollow } from './pa-follow';
import { PaHeader, PaTools, PaQuickSettings, type PaSheet } from './PaHeader';
import { sendSettings, saveSendSettings, type SendChoice } from './pa-send-settings';
import { DialogHost } from './dialog-host';
import { planIntent } from './pa-plan-intent';
import { usePlanning, type Run } from './pa-planning';
import { usePaSwipe } from './pa-swipe';
import { PaActivityPanel } from './PaActivity';
import type { PaActivity } from './pa-agentcore';
import { DailyBrief, HubReply } from './PaHub';
import { findRecall } from './pa-recall';
import { hubIntent, mailJournal, type HubKind } from './pa-hub';
import { useBackLayer } from './back-navigation';
import {
  bindConversation,
  clearSnapshot,
  confirmDelegation,
  conversationKey,
  delegateKey,
  editDraft,
  expectAttachments,
  moveDraft,
  settleSubmissions,
  type PaDrafts,
} from './pa-unsent-drafts';
import { useMessageOutbox } from './message-outbox';
import { personalChats, type PaTurn } from './pa-chat';
import { personalEntry, useArchivedOutbox, usePaLive, type ChatEntry } from './pa-chat-session';
import { usePaConversationHistory } from './pa-conversation-history';
import { taskLabel, taskPending, usePiTasks, type PiTask } from './pi-tasks';
import { PiReplyCaptureAction } from './CaptureInbox';
import { CopyButton } from './CopyButton';
import type { PaVisualState } from './PaParticles';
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

const PaContinue = lazy(() => import('./PaContinue'));
const PaConversations = lazy(() => import('./PaConversations'));
const PaFind = lazy(() => import('./PaFind'));
const PaResources = lazy(() => import('./PaResources'));
const PaPlan = lazy(() => import('./PaPlan').then(({PaPlan}) => ({default:PaPlan})));
const PaPlanCalendar = lazy(() => import('./PaPlanCalendar'));
const PlanHistory = lazy(() => import('./PaPlan').then(({PlanHistory}) => ({default:PlanHistory})));
const Preferences = lazy(() => import('./PaPreferences'));
const ChatFiles = lazy(() =>
  import('./ChatFiles').then(({ ChatFiles }) => ({ default: ChatFiles })),
);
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

const timelineKinds = {
  attention: '待你确认',
  agenda: '日程',
  briefing: '简报',
  radar: '关注雷达',
  memory: '记忆',
  task: '任务',
  cycle: '周期',
} as const;
const kinds = { ...timelineKinds, mail: '邮件', explore: '探索', learning: '学习' } as const;
type Kind = keyof typeof kinds;
type Source = Exclude<Kind, 'attention'>;
const sourceTypes = new Set<string>(Object.keys(kinds).filter((kind) => kind !== 'attention'));
type Sources = Partial<Record<Source, 'ok' | 'unavailable'>>;
type Home = { asOf: string; cards: Item[]; sources: Sources };
type Timeline = { asOf: string; items: Item[]; next: string | null; sources: Sources };
export type Runtime = 'Pi' | 'DPH' | 'Remote';
export type Computer = {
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
  searching: boolean,
) {
  const [home, setHome] = useState<Home | null>(null);
  const [feed, setFeed] = useState<{ kind: Kind | ''; value: Timeline; paged: boolean } | null>(null);
  const [outdated, setOutdated] = useState(false);
  const [pageFailure, setPageFailure] = useState<{ message: string; before?: string } | null>(null);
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
    setPageFailure(null);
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
        if (before && page.asOf !== timeline?.asOf) {
          setPageFailure({ message: '时间线已变化，请刷新。' });
          return;
        }
        setFeed({
          kind,
          value: mergeTimeline(page, before ? (timeline ?? undefined) : undefined),
          paged: !!before,
        });
      }
    } catch (error) {
      if (controller.signal.aborted || (error as Error).name === 'AbortError') return;
      if (!before) setError(messageOf(error));
      else
        setPageFailure(
          statusCode(error) === 400
            ? { message: '此页游标已失效，请刷新时间线。' }
            : { message: messageOf(error), before },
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
    setOutdated(false);
    setPageFailure(null);
    setLoading(false);
    if (view === 'home') setFeed(null);
    void load();
    return () => {
      query.current?.abort();
      query.current = null;
    };
  }, [view, kind, refresh, available]);
  // Passive updates must not replace the snapshot behind a search, page or retry.
  // Changing that protection must not cancel a request already in progress.
  const browsing = view === 'chronicle' && !!timeline;
  const preserve = searching || feed?.paged || !!pageFailure;
  useEffect(() => {
    const changed = () => {
      if (document.hidden) return;
      if (browsing && (preserve || query.current)) setOutdated(true);
      else setRefresh((value) => value + 1);
    };
    document.addEventListener('visibilitychange', changed);
    window.addEventListener('astral:agenda-changed', changed);
    window.addEventListener('astral:task-report', changed);
    return () => {
      document.removeEventListener('visibilitychange', changed);
      window.removeEventListener('astral:agenda-changed', changed);
      window.removeEventListener('astral:task-report', changed);
    };
  }, [browsing, preserve]);
  const reload = () => setRefresh((value) => value + 1);
  const next = timeline?.next;
  const cursor = pageFailure ? pageFailure.before : next;
  const loadMore = cursor ? () => void load(cursor) : null;
  return { home, timeline, loading, error, pageFailure, outdated, reload, loadMore };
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
    selectedId: latestId,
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
  priority = 105,
  sheet = false,
  resources = false,
  backStep,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  priority?: number;
  sheet?: boolean;
  resources?: boolean;
  backStep?: React.RefObject<null | (()=>void)>;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const node = ref.current;
    node?.showModal();
    return () => node?.close();
  }, []);
  function dismiss() {
    ref.current?.close();
    onClose();
  }
  const back = () => backStep?.current ? backStep.current() : dismiss();
  useBackLayer(true, back, priority);
  const swipe = usePaSwipe(resources, true, back);
  return h(
    'dialog',
    {
      ref,
      ...swipe,
      role: 'dialog',
      className: resources ? 'pa-source pa-panel pa-sheet pa-resources-panel'
        : sheet ? 'pa-source pa-panel pa-sheet' : 'pa-source pa-panel',
      'aria-label': title,
      onCancel: (event: React.SyntheticEvent) => {
        event.preventDefault();
        back();
      },
    },
    h(
      'header',
      { className: 'pa-source-header' },
      h('h2', null, title),
      h(
        'button',
        {
          className: 'pa-source-close',
          type: 'button',
          'aria-label': '关闭详情',
          onClick: dismiss,
        },
        h(X, { size: 18, 'aria-hidden': true }),
      ),
    ),
    h(DialogHost.Provider, { value: ref }, h(Suspense, { fallback: fallback() }, children)),
  );
}

export default function ConnectedPersonalAgent(props: PaProps) {
  const { settings, scope } = props;
  const { request, live, scopeSignal } = useScope(settings);
  const session = loadSession(settings);
  const owner = session?.token === settings.sessionToken ? session!.user.id : '';
  const available = !!owner && props.connected !== false;
  const [view, setView] = useState<'home' | 'chronicle'>('home');
  const [kind, setKind] = useState<Kind | ''>('');
  const [recallQuery, setRecallQuery] = useState<string | null>(null);
  const findTrigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (view === 'home') setRecallQuery(null);
  }, [view]);
  const [drafts] = useState<PaDrafts>(() =>
    owner && props.unsentDrafts ? props.unsentDrafts : { entries: new Map() },
  );
  const [agendaDrafts] = useState(() => drafts.agenda ??= new AgendaDrafts());
  const agendaStatus = useSyncExternalStore(agendaDrafts.subscribe, agendaDrafts.status);
  const prefScope = JSON.stringify([scope, owner]);
  const [prefs] = useState(() => sendSettings(prefScope));
  const [sendChoice, setDelivery] = useState<SendChoice>(() => drafts.resume ? 'delegate' : prefs.mode);
  const mode = sendChoice === 'delegate' ? 'delegate' : 'conversation';
  const [thinking, setThinking] = useState(prefs.thinking);
  const [sheet, setSheet] = useState<PaSheet | { run: Run; room: string }>();
  const resourceBack = useRef<null | (()=>void)>(null);
  const [resumeSearch, setResumeSearch] = useState<{room: string; search: MaterialSearch}>();
  const [briefRoom, setBriefRoom] = useState<string>();
  const briefNode = useRef<HTMLDivElement>(null);
  const [editor, setEditor] = useState<{ key: string; text: string }>();
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [runtime, setRuntime] = useState<Runtime | ''>(() => drafts.resume?.runtime || '');
  const [computer, setComputer] = useState(() => drafts.resume?.computer || '');
  const [reply, setReply] = useState<{ id: string; text: string } | null>(null);
  const [proactive, setProactive] = useState(false);
  const [detail, setDetail] = useState<{ title: string; body: ReactNode } | null>(null);
  const chats = useMemo(() => personalChats(settings), [settings.url, settings.sessionToken, settings.token, settings.model]);
  const [catalogue, setCatalogue] = useState<ChatEntry[]>([]);
  const [service,setService] = useState<'loading'|'ready'|'offline'|'unconfigured'>('loading');
  const [legacyOffline,setLegacyOffline] = useState(false);
  const [continuing, setContinuing] = useState(false);
  const [catalogueState, setCatalogueState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [catalogueRefresh, refreshCatalogue] = useState(0);
  const selectionKey = 'astral.pa.conversation:' + scope;
  const [selected, setSelected] = useState(() => {
    try {
      return localStorage.getItem(selectionKey) || '';
    } catch {
      return '';
    }
  });
  const mailResults = useSyncExternalStore(mailJournal.subscribe, mailJournal.snapshot);
  const [lookups, setLookups] = useState<
    { id: string; after: string; input: string; kind: HubKind }[]
  >([]);
  const [memory, setMemory] = useState<Item | null>(null);
  const submitting = useRef(false);
  const preparedFiles = useRef<{ id: string; files: import('./ChatFiles').ChatFile[] } | null>(
    null,
  );
  const pending = useRef<{
    id: string;
    files: File[];
    attachments: string[];
    text: string;
    target: string;
  } | null>(null);
  const approval = useRef<Approval | null>(null);
  const addedConversations = useRef<ChatEntry[]>([]);
  const priorCards = useRef(new Set<string>());
  const sourceTrigger = useRef<HTMLButtonElement | null>(null);
  const sourceRead = useRef<AbortController | null>(null);
  const [sourceState, setSourceState] = useState<{ item: Pick<Item, 'sourceRef'>; error?: string } | null>(null);
  useEffect(() => {
    if (!available) setSourceState(null);
    return () => sourceRead.current?.abort();
  }, [available]);
  const recallTrigger = useRef<HTMLButtonElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const stream = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const composer = useRef<HTMLTextAreaElement>(null);
  const projection = useProjection(request, view, kind, available, recallQuery !== null);
  const delegation = useDelegation(scope, request, live, available);
  const { tasks: piTasks } = usePiTasks(settings, available);
  const paBox = useMessageOutbox(settings, owner || 'guest', 'pa');
  const choice = catalogue.find((item) => item.id === selected);
  const legacy = choice?.active.origin === 'server' && choice.active.runtime.backend === 'pi';
  const native = choice?.active.runtime.backend === 'pa';
  const canSendToConversation = native;
  const currentNative = legacy || native ? choice?.active.nativeId : undefined;
  const roomId = available && mode === 'conversation' ? currentNative : undefined;
  const records = usePaConversationHistory(roomId,request,scroll,pinned,native?chats:undefined,paBox.manager.snapshot);
  const updates = usePaLive(chats,native ? roomId : undefined,records.tasks,paBox.rows);
  const archive = useArchivedOutbox(serverIdentity(settings), owner, legacy ? roomId : undefined, request);
  const outbox = paBox.manager;
  const rows = legacy ? archive.rows : paBox.rows;
  const conversation = useMemo(
    () => native ? conversationState(currentNative, [], updates.feed, rows)
      : conversationState(currentNative, records.turns, piTasks, rows),
    [native,currentNative,records.turns,piTasks,updates.feed,rows],
  );
  const { turns, remainingTasks, currentTurn, knownTurns, observed, sendingRows, blocked } = conversation;
  const activity = useMemo(
    () => activityState(mode === 'conversation' ? conversation : null, delegation.tasks, delegation.messages),
    [conversation, mode, delegation.tasks, delegation.messages],
  );
  const task = delegation.current;
  const readingScope = JSON.stringify([mode, selected, currentNative]);
  // Selections may survive closing the sheet, never a change of reader or room.
  const excerptDraft = useMemo<{ current: ExcerptSelection }>(() => ({ current: new Map() }), [prefScope, readingScope]);
  useLayoutEffect(() => { setResumeSearch(undefined); }, [readingScope]);
  const [planRequests] = useState(() => drafts.planning ??= new Map());
  const [focusDrafts] = useState(() => drafts.focusDrafts ??= new Map());
  const engine = usePlanning(request, JSON.stringify([prefScope, readingScope]),
    available && mode === 'conversation', planRequests);
  const calendar = typeof sheet === 'object' ? sheet : undefined;
  const calendarActive = calendar && calendar.room === readingScope && calendar.run.id === engine.run?.id;
  useLayoutEffect(() => {
    if (calendar && !calendarActive) setSheet(undefined);
  }, [calendar, calendarActive]);
  const reading = usePaReading(readingScope, scroll, pinned, task?.id);
  const [marks] = useState(() => drafts.reading ??= new Map());
  const follow = usePaFollow({
    scope: readingScope,
    room: available && mode === 'conversation' && currentNative ? readingScope : undefined,
    records, entries: turns, pinned, viewport: scroll, content: stream,
    visiting: reading.visiting, marks,
  });
  const piDelegation =
    task?.runtime === 'Pi'
      ? piTasks.find(
          (turn) => turn.conversationId === (task.conversationId ?? task.id) && taskPending(turn),
        )
      : undefined;

  const snapshot = delegation.snapshot;
  const runtimes = (snapshot?.runtimes ?? []).filter(
    (value) => value !== 'Pi' && (value !== 'DPH' || snapshot?.runtimeAvailability?.DPH?.available !== false),
  );
  // Only the first unassigned draft may inherit a default. A later poll must
  // never redirect a chosen destination (or its files) to another executor.
  const preferred = runtime || runtimes[0];
  const executor = runtimes.includes(preferred) ? preferred : undefined;
  const target = snapshot?.computers?.find(
    (item) => item.deviceId + ':' + item.projectId === computer,
  );
  const targetWarning = mode === 'delegate' && snapshot && (
    !executor ? (preferred ? preferred + ' 暂不可用' : '暂无可用执行器')
      : executor === 'Remote' && computer && !target?.online
        ? (target ? '原电脑已离线' : '原电脑项目不可用')
        : ''
  );
  const draftKey = mode === 'conversation'
    ? conversationKey(selected)
    : delegateKey(executor || runtime, computer);
  const saved = drafts.entries.get(draftKey);
  const [, refreshDraftStatus] = useReducer((value: number) => value + 1, 0);
  const expected = drafts.attachmentCounts?.get(draftKey) ?? 0;
  const missing = Math.max(0, expected - files.length);
  // The workspace outbox is available before the conversation catalogue.
  // Restore a rejected draft immediately, but never restore a confirmed turn.
  const delivery = saved?.submission && !observed.includes(saved.submission) &&
    rows.find((row) => row.payload.id === saved.submission);
  const retryOnly = delivery && (delivery.status === 'rejected' || delivery.status === 'unknown');
  const restored = saved?.submission && !retryOnly ? '' : saved?.text ?? '';
  const draft = editor?.key === draftKey ? editor.text : restored;
  const latestDraft = useRef({ key: draftKey, text: draft });

  function setDraft(text: string) {
    editDraft(drafts, draftKey, text);
    setEditor({ key: draftKey, text });
    latestDraft.current = { key: draftKey, text };
  }

  useLayoutEffect(() => {
    // The first task listing can arrive after typing in an unassigned delegation.
    if (!runtime && executor) {
      moveDraft(drafts, drafts.entries.get(delegateKey('', '')), delegateKey(executor, computer));
      setRuntime(executor);
    }
  }, [runtime, executor, computer, drafts]);

  useLayoutEffect(() => {
    latestDraft.current = { key: draftKey, text: draft };
    if (editor && editor.key !== draftKey) setEditor(undefined);
    drafts.resume = mode === 'delegate' && (saved || expected)
      ? { runtime: executor || runtime, computer }
      : undefined;
  }, [draftKey, draft, editor, mode, saved, expected, executor, runtime, computer, drafts]);

  useEffect(() => settleSubmissions(drafts, paBox.rows), [drafts, paBox.rows]);

  // Recognition can finish after a later keystroke. Append only to its original editor.
  const voice = useVoice(available && view === 'home', (text) => {
    const current = latestDraft.current;
    if (current.key !== draftKey) return;
    setDraft([current.text, text].filter(Boolean).join(current.text.endsWith('\n') ? '' : ' ').slice(0, 8000));
  });
  const restoring = !!selected && !choice;
  const canAttach =
    mode === 'conversation'
      ? !selected || canSendToConversation
      : !!executor && !!snapshot?.attachmentRuntimes?.includes(executor);
  const unknownDraft = delegation.messages.some(
    (item) =>
      item.state === 'unknown' &&
      item.role === 'user' &&
      item.text === (draft.trim() || '请处理附件'),
  );

  const currentText =
    mode === 'conversation'
      ? currentTurn?.output || ''
      : piDelegation?.output || (reply?.id === task?.id ? reply?.text || '' : '');
  const isRunning =
    mode === 'conversation'
      ? !!currentTurn && turnState(currentTurn).phase === 'working'
      : task?.status === 'running' || task?.status === 'queued';
  const textAdvancing = useTextPulse(
    (mode === 'conversation' ? currentTurn?.id : task?.id) ?? '',
    currentText,
    isRunning,
  );
  const queued =
    mode === 'conversation' &&
    sendingRows.some((row) => deliveryState(row, blocked).phase === 'working');
  const visual: PaVisualState =
    voice.status === 'listening'
      ? 'listening'
      : textAdvancing
        ? 'speaking'
        : isRunning || queued || busy === '发送' || engine.run?.status === 'running'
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
    if (native && observed.length) outbox.confirm(observed);
  }, [native, observed, outbox]);

  useEffect(() => {
    if (!available) return;
    const controller = new AbortController();
    setCatalogueState('loading');
    const signal = controller.signal;
    const archive = request<{conversations:UnifiedConversation[]}>('/assistant/conversations?targets=deferred',undefined,'GET',signal);
    const current = () => !signal.aborted && live();
    const update = (personal:boolean,entries:ChatEntry[]) => {
      setCatalogue(old=>[...entries,...old.filter(item=>(item.active.runtime.backend==='pa')!==personal)]
        .sort((a,b)=>Number(b.active.runtime.backend==='pa')-Number(a.active.runtime.backend==='pa')));
    };
    const loadPersonal=chats.list(signal).then(result=>{
      if(!current())return;
      const items = result.conversations.map(personalEntry);
      const loaded = new Set(items.map(item=>item.id));
      update(true,[...addedConversations.current.filter(item=>!loaded.has(item.id)),...items]);
      addedConversations.current=[];
      setService(result.configured?'ready':'unconfigured');
    }).catch(()=>{if(current()) setService('offline');});
    const loadArchive=archive.then(result=>{
      if(!current())return;
      update(false,result.conversations.filter(item=>!item.archivedAt && item.active));
      setLegacyOffline(false);
    }).catch(()=>{if(current()) setLegacyOffline(true);});
    void Promise.all([loadPersonal,loadArchive]).then(()=>{if(current())setCatalogueState('ready');});
    return ()=>controller.abort();
  },[available,catalogueRefresh,chats]);

  const retryCatalogue = ()=>refreshCatalogue(value=>value+1);
  // A failed catalogue fetch must not discard a saved destination or its draft.
  useEffect(()=>{
    if (mode === 'conversation' && restoring && catalogueState === 'ready' && !draft && !files.length && !missing &&
      (selected.startsWith('pa:') ? service==='ready'||service==='unconfigured' : !legacyOffline))
      selectConversation('');
  },[mode,restoring,catalogueState,draft,files.length,missing,selected,service,legacyOffline]);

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
    clearSnapshot(drafts, saved);
    resetComposer();
  }

  function resetComposer(key = draftKey) {
    expectAttachments(drafts, key, 0);
    setEditor((current) => current === editor ? undefined : current);
    setFiles([]);
    pending.current = null;
    preparedFiles.current = null;
  }

  async function prepareConversationFiles(
    conversationId: string,
    attempt: { id: string; files: File[] },
  ) {
    if (!attempt.files.length) return [];
    const { uploadChatFile } = await import('./chat-file-transport');
    if (preparedFiles.current?.id !== attempt.id)
      preparedFiles.current = { id: attempt.id, files: [] };
    const staged = preparedFiles.current.files;
    for (const file of attempt.files.slice(staged.length)) {
      if (!live()) return staged;
      staged.push(
        await uploadChatFile(settings, conversationId, file, {
          source:'pa',
          signal: scopeSignal.current?.signal,
        }),
      );
    }
    return staged;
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
        const result = await submitComputerDecision(
          target, payload,
          decision => request('/superagent/computer/authorize', decision),
          () => request('/superagent/tasks', undefined, 'GET'),
        );
        accept(
          { id: payload.id, role: 'user', text: '已确认权限变更。', createdAt: new Date().toISOString() },
          verifyDelegation(target.id, result?.task),
        );
        approval.current = null;
        if (draft.trim() === text) setEditor(undefined);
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
    if (submitting.current || sendDisabled) return;
    const input = draft.trim() || '请处理附件';
    if (!files.length && parseComputerAuthorization(input)) {
      const decision = resolveComputerAuthorization(input, delegation.tasks, Date.now());
      if (decision?.candidates.length !== 1) {
        setError('请在对应任务上确认授权或撤销。');
        return;
      }
      void authorize(decision.candidates[0], input);
      return;
    }
    reading.forget();
    follow.toEnd(false);
    if (mode === 'conversation') {
      const intent = files.length ? undefined : planIntent(input, engine.run?.status === 'ready', sendChoice === 'planning');
      if (intent) {
        void work('规划', async () => {
          const created = await engine.begin(input, intent.kind === 'adjust' ? intent.budget : undefined, false, intent.kind === 'adjust');
          if (created && live()) clearDraft();
        });
        return;
      }
      const kind = files.length ? undefined : hubIntent(input);
      if (kind) {
        const after =
          sendingRows.at(-1)?.payload.id ??
          remainingTasks.at(-1)?.id ??
          turns.at(-1)?.turn.id ??
          '';
        const entry = { id: crypto.randomUUID(), after, input, kind };
        setLookups((items) => [...items.slice(-19), entry]);
        clearDraft();
        setError('');
        return;
      }
      void work('发送', async () => {
        const conversation = choice ?? (await ensureConversation());
        if (!live()) return;
        const nativeId = conversation.active.nativeId;
        const old = pending.current;
        const attempt =
          old?.target === nativeId && old.files === files && old.text === input
            ? old
            : { id: crypto.randomUUID(), files, attachments: [], text: input, target: nativeId };
        pending.current = attempt;
        const attached = await prepareConversationFiles(nativeId, attempt);
        if (!live()) return;
        outbox.add(
          {
            id: attempt.id,
            conversationId: nativeId,
            input,
            projectId: conversation.active.runtime.projectId,
            access: 'read',
            thinkingLevel: thinking,
            attachments: attached.map((file) => file.id),
            parentId: null,
            mode: 'queue',
            deliveryPreference: 'queue',
          },
          attached,
        );
        if(!conversation.title || conversation.title==='新对话') {
          const title = input.replace(/\s+/g,' ').slice(0,70);
          setCatalogue(old=>old.map(item=>item.id===conversation.id?{...item,title}:item));
        }
        if (saved) saved.submission = attempt.id;
        resetComposer(conversationKey(conversation.id));
      });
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
      if (saved) saved.delegation = entry.id;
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
        accept(entry, verifyDelegation(entry.id, result?.task));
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
      if (result?.task !== null) {
        accept(entry, verifyDelegation(entry.id, result?.task));
        const confirmed = confirmDelegation(drafts, entry.id);
        const sameText = confirmed && confirmed === saved;
        const sameFiles = pending.current?.id === entry.id && pending.current.files === files;
        if ((sameText || !draft) && sameFiles) resetComposer();
        else if (sameText) setEditor((current) => current === editor ? undefined : current);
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
        delegation.receive(verifyDelegation(item.id, result?.task));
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

  function selectConversation(id: string, created = false) {
    if (!created && id !== selected) setLookups([]);
    setSelected(id);
    try {
      if (id) localStorage.setItem(selectionKey, id);
      else localStorage.removeItem(selectionKey);
    } catch {}
  }

  async function ensureConversation() {
    const id = (drafts.pendingConversation ??= crypto.randomUUID());
    const room = await chats.create(id,scopeSignal.current?.signal);
    const conversation=personalEntry(room);
    if(!live())return conversation;
    // Keep the durable request UUID separate from the namespaced draft key.
    if(!bindConversation(drafts,id,saved,conversation.id))
      throw new Error('目标对话已有草稿，请在会话列表核对。');
    addedConversations.current.unshift(conversation);
    setCatalogue((old) => [conversation, ...old.filter((item) => item.id !== conversation.id)]);
    selectConversation(conversation.id, true);
    return conversation;
  }

  function locateActivity(item: PaActivity) {
    setSheet(undefined);
    if (item.target === 'delegation') delegation.selectTask(item.id);
    reading.locate(item);
  }

  function openSheet(next: PaSheet) {
    cancelSource();
    setResumeSearch(undefined);
    if (next === 'brief') {
      setSheet(undefined);
      setBriefRoom(readingScope);
      requestAnimationFrame(() => {
        briefNode.current?.focus({preventScroll: true});
        briefNode.current?.scrollIntoView({block: 'start'});
      });
    } else setSheet(next);
  }

  const switchBlocked = files.length ? '请先处理输入框中的附件，再切换会话。'
    : busy || voice.status !== 'idle' ? '请先结束当前输入操作。' : '';

  function chooseRoom(id: string) {
    if (switchBlocked || (id && (catalogueState !== 'ready' || !catalogue.some(item => item.id === id)))) return;
    setSheet(undefined);
    cancelSource();
    setError('');
    selectConversation(id);
    setDelivery('conversation');
    if (!id) composer.current?.focus();
  }

  useEffect(() => {
    const shortcut = (event: globalThis.KeyboardEvent) => {
      if (event.isComposing || event.repeat || event.defaultPrevented || document.querySelector('dialog[open]')) return;
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        openSheet('find');
      } else if (event.key === 'Escape' && reading.visiting) {
        event.preventDefault();
        reading.restore();
      }
    };
    document.addEventListener('keydown', shortcut);
    return () => document.removeEventListener('keydown', shortcut);
  }, [reading.visiting]);

  const latestTurn = turns.at(-1)?.turn;
  useEffect(() => {
    setMemory(null);
    if (!available || !latestTurn?.output || isRunning || mode !== 'conversation') return;
    const controller = new AbortController();
    void request<Timeline>(
      '/personal-agent/timeline?kind=memory&limit=1',
      undefined,
      'GET',
      controller.signal,
    )
      .then(({ items }) => {
        const item = items[0];
        // Account-level memory feedback carries its own source, without attributing it to this turn.
        if (
          !controller.signal.aborted &&
          validItem(item) &&
          Date.parse(item.occurredAt) >= Date.parse(latestTurn.createdAt)
        )
          setMemory(item);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [available, currentNative, latestTurn?.id, !!latestTurn?.output, isRunning, mode]);

  function closeDetail() {
    cancelSource();
    setDetail(null);
    sourceTrigger.current?.focus();
    sourceTrigger.current = null;
  }

  function openFollow(follow: NonNullable<PaProps['followRequest']>, fromMaterials = false) {
    if (!fromMaterials) setSheet(undefined);
    cancelSource();
    if (follow.tab === 'agenda') {
      setDetail({
        title: '日程与待办',
        body: h(Agenda, {
          key: follow.agendaItemId || 'agenda', settings, active: true, embedded: true,
          focusId: follow.agendaItemId, draftStore: agendaDrafts,
        }),
      });
    } else if (follow.tab === 'briefings') {
      const body = follow.legacyReport
        ? h(Briefings, { settings, active: true, reportId: follow.reportId })
        : h(Cycles, {
            settings,
            active: true,
            reportId: follow.reportId,
            onOpenTask: props.onOpenTask,
            onViewTask: (id: string) => {
              closeDetail();
              void readSource({ sourceRef: { type: 'task', id } });
            },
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

  function openMemory(id: string, title: string) {
    cancelSource();
    setDetail({
      title,
      body: h(MemoryRecord, {
        key: id,
        id,
        drafts: (drafts.memories ??= new Map()),
        request,
        onUpdated: () => {
          setMemory(current => current?.sourceRef.id === id ? null : current);
          projection.reload();
        },
      }),
    });
  }

  // This target belongs to one Explore navigation in the current workspace.
  // Mark it consumed before opening, so reconnecting never reopens a dismissed dialog.
  const openedMemory = useRef<string | undefined>(undefined);
  useEffect(() => {
    const id = props.initialMemoryId;
    if (!available || !id || openedMemory.current === id || props.followRequest) return;
    openedMemory.current = id;
    sourceTrigger.current = recallTrigger.current;
    openMemory(id, '探索回忆');
  }, [available, props.initialMemoryId, props.followRequest]);

  function cancelSource() {
    sourceRead.current?.abort();
    sourceRead.current = null;
    setSourceState(null);
  }

  async function readSource(item: Pick<Item, 'sourceRef'>) {
    const { type, id } = item.sourceRef;
    const controller = new AbortController();
    sourceRead.current?.abort();
    sourceRead.current = controller;
    setSourceState({ item });
    const { signal } = controller;
    try {
      if (type === 'task') {
        const result = await request<{ task: DelegatedTask | null }>(
          '/superagent/tasks/' + encodeURIComponent(id), undefined, 'GET', signal,
        );
        if (signal.aborted || !live()) return;
        if (result.task?.id !== id) throw new Error('此任务已不可见。');
        delegation.receive(verifyDelegation(id, result.task));
        setView('home');
        window.setTimeout(() => {
          if (!signal.aborted && live()) document.getElementById('pa-current-task')?.focus();
        }, 0);
      } else {
        const result = await request<FocusRadarSnapshot>('/focus-radar', undefined, 'GET', signal);
        if (signal.aborted || !live()) return;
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
      }
      setSourceState(null);
    } catch (cause) {
      if (!signal.aborted && live()) setSourceState({ item, error: messageOf(cause) });
    }
  }

  function openSource(item: Item, trigger: HTMLButtonElement) {
    if (!validItem(item) || !available) return;
    const id = item.sourceRef.id;
    cancelSource();
    sourceTrigger.current = trigger;
    switch (item.sourceRef.type) {
      case 'mail':
        props.onNavigate?.('mail');
        break;
      case 'explore':
      case 'learning':
        if (props.onOpenRecord && id) props.onOpenRecord(item.sourceRef.type, id);
        else props.onNavigate?.(item.sourceRef.type);
        break;
      case 'memory':
        openMemory(id, item.title);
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
      case 'radar':
        void readSource(item);
        break;
    }
  }

  function filterTimeline(next: Kind | '') {
    if (next === kind) return;
    cancelSource();
    setKind(next);
  }

  function changeView(next: typeof view) {
    cancelSource();
    setError('');
    setView(next);
    if (next === 'home') recallTrigger.current?.focus();
  }

  function selectFiles(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const chosen = Array.from(input.files ?? []);
    input.value = '';
    const accepted = chosen.filter((file) => file.size <= attachmentMaxBytes);
    if (!chosen.length) return;
    setError(
      chosen.length !== accepted.length
        ? attachmentSizeMessage
        : files.length + accepted.length > 5
          ? '一次最多发送 5 个附件。'
          : '',
    );
    if (accepted.length && files.length < 5) {
      const next = [...files, ...accepted].slice(0, 5);
      expectAttachments(drafts, draftKey, Math.max(expected, next.length));
      setFiles(next);
    }
  }

  const openCurrent =
    !!task &&
    !!props.onOpenTask &&
    (task.origin === 'dph' || task.runtime === 'DPH' || !!task.conversationId);

  const taskStatus =
    task?.status === 'unknown' ? '执行结果待核对' : task && executionStatusLabel(task.status);
  const status =
    visual === 'listening' ? '正在倾听'
    : engine.run?.status === 'running' ? '正在规划'
    : activity.needsAction ? activity.needsAction + ' 项待处理'
    : visual === 'speaking' ? '正在回复'
    : visual === 'proactive' ? '有关怀提醒'
    : activity.primary?.label === '等待回执' ? '正在发送'
    : activity.primary?.label || (visual === 'thinking' ? '正在处理' : '空闲');
  const isAuthorization = !!parseComputerAuthorization(draft.trim());
  const readOnly = mode==='conversation' && legacy;
  const needsModel = mode==='conversation' && !readOnly && sendChoice!=='planning' && !isAuthorization &&
    (!!files.length || !hubIntent(draft) && !planIntent(draft,engine.run?.status==='ready',false));
  const serviceBlocked = service!=='ready' && needsModel;
  // A deterministic plan works without a model. Keep its confirmation and
  // recovery actions visible until a draft actually requires a completion.
  const explainModel = needsModel && (!engine.current || !!draft.trim() || !!files.length);
  const sendDisabled =
    readOnly || serviceBlocked || !available ||
    engine.busy ||
    records.firstUnavailable ||
    (sendChoice === 'planning' && !!files.length) ||
    missing > 0 ||
    !!busy ||
    voice.status !== 'idle' ||
    (!draft.trim() && !files.length) ||
    (!!retryOnly && !files.length) ||
    (isAuthorization && !!files.length) ||
    (!!files.length && !canAttach) ||
    (!isAuthorization &&
      (mode === 'delegate'
        ? !!unknownDraft || !executor || (executor === 'Remote' && !target?.online)
        : !!selected && !canSendToConversation));

  const visibleTask =
    task &&
    (mode === 'delegate' ||
      active(task) ||
      task.status === 'unknown' ||
      delegation.selectedId === task.id);

  const message = (role: 'user' | 'assistant', text: ReactNode, ...children: ReactNode[]) =>
    h(PaMessage, { role, text }, ...children);
  const contextCard = (item: Item) =>
    h(
      'button',
      {
        key: itemKey(item),
        type: 'button',
        className: 'pa-inline',
        'data-kind': item.kind,
        'aria-label': '打开原记录：' + item.title,
        onClick: (event: React.MouseEvent<HTMLButtonElement>) =>
          openSource(item, event.currentTarget),
      },
      h('small', null, kinds[item.kind], ' · ', timeOf(item.occurredAt)),
      h('strong', null, item.title),
      h('span', null, item.reason),
    );

  const access = task?.authorizationRequest;
  const accessLabel = access && !access.backgroundPlanId && projectLabels(
    (snapshot?.computers ?? []).map(item => ({
      id: item.deviceId + ':' + item.projectId,
      name: item.deviceName + ' · ' + item.projectName,
    })),
  ).get(access.deviceId + ':' + access.projectId);
  const taskCard =
    visibleTask &&
    h(
      'article',
      { id: 'pa-current-task', tabIndex: -1, className: 'pa-inline', 'aria-label': '委派任务' },
      h('small', { role: 'status' }, taskStatus),
      h('strong', null, task.title),
      task.attention && h('p', null, task.attention),
      task.authorizationRequest?.backgroundPlanId &&
        h('p', null, '这项申请仅限对应的周期计划。请在原管家中核对权限与时长。'),
      task.status === 'running' &&
        (piDelegation?.output || (reply?.id === task.id && reply.text)) &&
        h('p', null, piDelegation?.output || reply?.text),
      task.authorizationRequest &&
        !task.authorizationRequest.backgroundPlanId &&
        h(
          'p',
          null,
          task.authorizationRequest.reason,
          ' · ',
          task.authorizationRequest.access === 'edit' ? '允许编辑' : '只读',
          task.authorizationRequest.execute ? ' · 可执行命令' : '',
        ),
      access && !access.backgroundPlanId && h(
        'details',
        { className: 'pa-access-scope', key: access.deviceId + ':' + access.projectId },
        h('summary', null, accessLabel || '请核对设备和项目编号'),
        h('small', null, '设备编号 ', access.deviceId),
        h('small', null, '项目编号 ', access.projectId),
      ),
      actions(
        task.authorizationRequest?.backgroundPlanId &&
          button('前往原管家核对', props.onLegacy),
        openCurrent && button('打开执行记录', () => openTask(task)),
        active(task) &&
          !!task.revision &&
          h('button', {
            className: 'pa-task-stop', type: 'button', disabled: !!busy,
            onClick: () => stopTask(task),
          }, h(CircleStop, { size: 16, 'aria-hidden': true }), '停止任务'),
        task.authorizationRequest &&
          !task.authorizationRequest.backgroundPlanId &&
          h('button', {
            className: 'pa-task-approve', type: 'button', disabled: !!busy,
            onClick: () => void authorize(task, '授权30分钟'),
          }, h(ShieldCheck, { size: 16, 'aria-hidden': true }), '授权 30 分钟'),
        !!task.revision &&
          computerAuthorizationActive(task, Date.now()) &&
          !task.authorization?.backgroundPlanId &&
          button('撤销授权', () => void authorize(task, '撤销授权'), { disabled: !!busy }),
      ),
    );

  function attachments(items: PiTurn['attachments']) {
    return items?.length && currentNative
      ? h(
          Suspense,
          { fallback: h('small', null, items.map((item) => item.name).join('、')) },
          h(ChatFiles, { files: items, settings, conversation: currentNative }),
        )
      : null;
  }

  const hub = {
    request,
    settings,
    owner,
    mailResults,
    scope: JSON.stringify([scope, owner]),
    onNavigate: props.onNavigate,
    open: openSource,
  };
  const inlineResults = (after: string) =>
    available &&
    lookups
      .filter((row) => row.after === after || (!after && !knownTurns.has(row.after)))
      .map((row) =>
        h(
          Fragment,
          { key: row.id },
          message('user', row.input),
          h(HubReply, { kind: row.kind, hub }),
        ),
      );
  const history =
    mode === 'delegate'
      ? h(
          'div',
          { className: 'pa-messages', 'aria-label': '委派记录' },
          delegation.messages.map((item) =>
            h(
              'div',
              { key: item.id, className: 'pa-messages', 'data-receipt': item.id, tabIndex: -1 },
              h(PaMessage, {
                role: item.role,
                text: reading.highlight(item.id, item.role, item.text),
                completed: item.createdAt,
              },
                item.attachments?.length ? h('small', null, item.attachments.join('、')) : null,
                item.state === 'unknown' &&
                  actions(button('核对原回执', () => checkReceipt(item), { disabled: !!busy })),
                item.taskId &&
                  delegation.tasks.some(({ id }) => id === item.taskId) &&
                  actions(
                    button('查看任务', () => {
                      delegation.selectTask(item.taskId!);
                      requestAnimationFrame(() =>
                        document.getElementById('pa-current-task')?.focus(),
                      );
                    }),
                  ),
              ),
            ),
          ),
        )
      : h(
          'div',
          { className: 'pa-messages', 'aria-label': '持续对话记录' },
          records.hasOlder && actions(
            button(
              records.loading ? '读取中…' : records.failed ? '重试加载更早对话' : '加载更早对话',
              records.load,
              { disabled: records.loading },
            ),
          ),
          inlineResults(''),
          turns.map(({ turn, task: run }) =>
            h(
              'article',
              { key: turn.id, className: 'pa-messages', 'data-turn': turn.id, tabIndex: -1 },
              message('user', reading.highlight(turn.id, 'user', turn.input), attachments(turn.attachments)),
              turn.supplements?.map(extra => extra.attachments?.length
                ? h('div', { key: extra.id, className: 'pa-message', 'data-role': 'supplement' },
                    h('small', null, '我的补充'), attachments(extra.attachments))
                : null),
              h(PaMessage, {
                role: 'assistant',
                text: reading.highlight(turn.id, 'assistant', turn.output),
                completed: run?.finishedAt,
                asked: turn.createdAt,
              },
                attachments(turn.artifacts),
                !!turn.output?.trim() && (!run || run.status === 'done') && h(CopyButton, {
                  text: turn.output,
                  label: '复制星屿回复',
                  assistant: true,
                }),
                currentNative && (!run || run.status === 'done') && h(PiReplyCaptureAction, {
                  source: native ? 'pa' : 'pi',
                  className: 'pa-save-reply',
                  conversation: currentNative,
                  turn: turn.id,
                  text: turn.output,
                }),
                run && run.status !== 'done' && h('small', { role: 'status' }, taskLabel(run)),
                run?.status === 'error' && run.error && h('small', null, run.error),
              ),
              inlineResults(turn.id),
            ),
          ),
          remainingTasks.map((item) =>
            h(
              'article',
              { key: item.id, className: 'pa-messages', 'data-turn': item.id, tabIndex: -1 },
              message('user', reading.highlight(item.id, 'user', item.input), attachments(item.attachmentFiles)),
              message('assistant', '', h('small', { role: 'status' }, taskLabel(item))),
              inlineResults(item.id),
            ),
          ),
          sendingRows.map((row) =>
              h(
                'article',
                { key: row.payload.id, className: 'pa-messages pa-pending-turn', 'data-turn': row.payload.id, tabIndex: -1 },
                message('user', reading.highlight(row.payload.id, 'user', row.payload.input), attachments(row.files)),
                message(
                  'assistant',
                  '',
                  h(
                    'small',
                    { role: 'status' },
                    deliveryState(row, blocked).label,
                  ),
                  (row.status === 'unknown' || row.status === 'rejected') && row.error && h('small', null, row.error),
                  legacy && row.payload.input && h(CopyButton,{text:row.payload.input,label:'复制旧消息'}),
                  native && (row.status === 'rejected' || ((row.status === 'queued' || row.status === 'held') && !row.retrying)) && actions(
                    button(row.payload.attachments.length ? '取回正文和附件' : '取回到输入框', () => {
                      if (!currentNative || submitting.current) return;
                      // Freeze before awaiting any file read. If the preceding
                      // message is confirmed in the meantime, this one stays held.
                      void work('取回',async()=>{
                        const held = outbox.holdForDraft(row,currentNative);
                        const ownRejection = held.status === 'rejected' && delivery === held;
                        if(missing || (retryOnly && !ownRejection) || files.length + held.files.length>5)
                          throw new Error('消息已暂停。请先处理当前草稿和附件，再取回。');
                        const restored:File[]=[];
                        if(held.files.length){
                          const {fetchChatFile}=await import('./chat-file-transport');
                          for(const meta of held.files){
                            if(meta.source!=='pa')throw new Error('附件来自其他会话，已暂停取回。');
                            const blob=await fetchChatFile(settings,currentNative,meta,scopeSignal.current?.signal);
                            restored.push(new File([blob],meta.name,{type:blob.type}));
                          }
                        }
                        if(!live()||latestDraft.current.key!==draftKey || latestDraft.current.text!==draft)return;
                        // A rejected send can already be visible as the unedited
                        // original draft. Do not append the same body to itself.
                        const recovered=outbox.takeDraft(held,currentNative,ownRejection ? '' : draft,[]);
                        setDraft(recovered.input);
                        const next=[...restored,...files];
                        setFiles(next);
                        expectAttachments(drafts,draftKey,next.length);
                        pending.current=null;
                        preparedFiles.current=null;
                        requestAnimationFrame(()=>composer.current?.focus());
                      });
                    },{disabled:!!busy}),
                  ),
                  row.status === 'unknown' &&
                    actions(
                      button('核对发送结果', () => void (legacy ? archive.lookup(row) : outbox.reconcile(row.payload.id)), {className:'pa-verify-delivery'}),
                      !legacy && button('原编号重试', () => outbox.retry(row.payload.id)),
                    ),
                  !legacy && row.status === 'rejected' &&
                    actions(button('重试发送', () => void outbox.retry(row.payload.id))),
                ),
                inlineResults(row.payload.id),
              ),
            ),
        );

  const openComplete = () => {
    if (choice && props.onOpenTask) props.onOpenTask(choice.active.nativeId, choice.active.origin);
    else props.onAssistant();
  };

  const sourceFeedback = sourceState && (sourceState.error
    ? notice(sourceState.error, button('重新打开原记录', () => void readSource(sourceState.item)))
    : notice(sourceState.item.sourceRef.type === 'task' ? '正在读取任务…' : '正在读取关注雷达…'));
  const visibleItems = useMemo(
    () => findRecall(projection.timeline?.items ?? [], recallQuery ?? ''),
    [projection.timeline, recallQuery],
  );
  const recall =
    view === 'chronicle' &&
    h(PaDialog, {
      title: '回忆',
      onClose: () => changeView('home'),
      priority: 105,
      children: h(
        'section',
        { className: 'pa-chronicle', 'aria-label': '时间线' },
        h(
          'div',
          { className: 'pa-filters', role: 'group', 'aria-label': '筛选时间线' },
          button('全部', () => filterTimeline(''), { 'aria-pressed': !kind }),
          ...Object.entries(timelineKinds).map(([id, name]) =>
            button(name, () => filterTimeline(id as Kind), { key: id, 'aria-pressed': kind === id }),
          ),
        ),
        actions(
          h(
            'button',
            {
              ref: findTrigger,
              type: 'button',
              className: 'pa-recall-toggle',
              'aria-expanded': recallQuery !== null,
              'aria-label': '查找回忆',
              onClick: () => setRecallQuery(recallQuery === null ? '' : null),
            },
            h(Search, { size: 16, 'aria-hidden': true }),
            '查找',
          ),
          button('刷新', projection.reload, { disabled: !available || projection.loading }),
          button(
            '管理记忆',
            () => {
              cancelSource();
              setDetail({
                title: '管理记忆',
                body: h(MemorySettings, { settings }),
              });
            },
            { disabled: !available },
          ),
        ),
        recallQuery !== null &&
          h(
            'div',
            { className: 'pa-recall-find', role: 'search' },
            h('input', {
              type: 'search',
              autoFocus: true,
              autoComplete: 'off',
              maxLength: 120,
              'aria-label': '查找已加载的回忆',
              placeholder: '查找标题或摘要',
              value: recallQuery,
              onChange: (event: ChangeEvent<HTMLInputElement>) =>
                setRecallQuery(event.target.value),
              onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => {
                if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
                event.preventDefault();
                event.stopPropagation();
                if (recallQuery) setRecallQuery('');
                else {
                  setRecallQuery(null);
                  findTrigger.current?.focus();
                }
              },
            }),
            projection.timeline &&
              h(
                'small',
                { role: 'status' },
                (visibleItems.length ? `匹配 ${visibleItems.length} 条` : '没有匹配的记录') +
                  ` · 仅查找已加载的 ${projection.timeline.items.length} 条` +
                  (projection.timeline.next ? '，还有更早的记录' : ''),
              ),
          ),
        projection.outdated && h('small', { role: 'status' }, '时间线可能有更新，刷新后从最新记录开始。'),
        h(SourcesNotice, { sources: projection.timeline?.sources }),
        projection.error && notice(projection.error, button('重试', projection.reload)),
        projection.loading && fallback(),
        !available && notice('连接服务器后可查看回忆。'),
        projection.timeline &&
          (visibleItems.length
            ? h(TimelineList, { items: visibleItems, labels: kinds, open: openSource })
            : recallQuery === null && notice('这个时间线里还没有记录。')),
        projection.pageFailure &&
          notice(
            projection.pageFailure.message,
            projection.loadMore
              ? button('重试', projection.loadMore)
              : button('刷新时间线', projection.reload),
          ),
        !projection.pageFailure &&
          projection.loadMore &&
          actions(
            button('加载更多', projection.loadMore, {
              disabled: projection.loading || !available,
            }),
          ),
        sourceFeedback && h('div', { className: 'pa-recall-feedback' }, sourceFeedback),
      ),
    });

  const swipe = usePaSwipe(view === 'home' && !sheet && !detail && voice.status === 'idle',
    false, () => openSheet('resources'));
  const roomTitle = mode === 'delegate' ? '独立委派' : choice?.title ||
    (selected ? (restoring && catalogueState === 'ready' ? '会话不可用' : '恢复对话中') : '新对话');
  function showAgenda(id?: string) {
    sourceTrigger.current = recallTrigger.current;
    openFollow({ tab: 'agenda', agendaItemId: id });
  }
  function updateDelivery(next: SendChoice, level: typeof thinking) {
    if (!saveSendSettings(prefScope, { mode: next, thinking: level })) {
      setError('本机未能保存偏好，本次选择仅在当前页面生效。');
    } else setError('');
    setDelivery(next);
    setThinking(level);
  }
  return h(
    'section',
    { className: 'pa-page pa-conversation', 'aria-label': 'Personal Agent', 'data-view': view },
    h(
      'div',
      { className: 'pa-layout' },
      h(PaHeader, {
        visual, available, activity, agendaStatus, recallTrigger, shellActions: props.shellActions,
        status: status === '空闲' ? '' : status,
        title: roomTitle,
        onNavigation: props.onOpenNavigation,
        onOpen: openSheet,
      }),
      h(
        'div',
        {
          ...swipe,
          className: 'pa-stream',
          ref: scroll,
          tabIndex: 0,
          role: 'region',
          'aria-label': '对话',
          onScroll: follow.onScroll,
        },
        h(
          'div',
          { className: 'pa-stream-content', ref: stream },
          !available &&
            notice(
              owner ? '服务器尚未连接，草稿仍可编辑。' : '请登录账号后查看个人记录。',
              !owner && props.onNavigate
                ? button('登录', () => props.onNavigate?.('account'))
                : undefined,
            ),
          mode === 'conversation' &&
            ((restoring && catalogueState === 'loading' && notice('正在恢复对话…')) ||
              (restoring && catalogueState === 'ready' && (draft || files.length > 0 || missing > 0) &&
                notice('原对话不可用。已保留输入，请复制后切换对话。')) ||
              (catalogueState === 'error' &&
                notice(
                  '暂时无法读取会话列表。',
                  button('重试', () => refreshCatalogue((value) => value + 1)),
                )) ||
              (choice &&
                !legacy && !canSendToConversation &&
                notice('此会话使用其他执行器。', button('打开完整对话', openComplete)))),
          history,
          engine.current && h(Suspense,{fallback:fallback()},h(PaPlan,{
            key:engine.current.id, engine, pinned, onOpen:openSource, onAgenda:showAgenda,
            onCalendar: (run) => setSheet({run, room:readingScope}),
            onHide: () => { engine.hide(); composer.current?.focus(); },
            onAdjust: (minutes) => void work('规划', async () => {
              await engine.begin('调整到' + minutes + '分钟', minutes, false, 'original');
            }),
            onPlan: (text, budget, model, anchor) => void work('规划', async () => {
              const carry = engine.run?.receipt ? engine.run.id : engine.run?.carryFrom;
              await engine.begin(text, budget, model, false, carry ? undefined : engine.run?.request.focus, anchor, carry);
            }),
          })),
          briefRoom === readingScope && h('div', {
            className: 'pa-daily-details', tabIndex: -1, ref: briefNode,
          },
            button('关闭简报', () => { setBriefRoom(undefined); recallTrigger.current?.focus(); }),
          !available && notice('连接后可查看今日简报。'),
          available && h(DailyBrief, { hub }),
          h(SourcesNotice, { sources: projection.home?.sources }),
          view === 'home' &&
            projection.error &&
            notice(projection.error, button('重试', projection.reload)),
          available &&
            !!projection.home?.cards.length &&
            message(
              'assistant',
              '今天的安排和待确认事项',
              h('div', { className: 'pa-messages' }, projection.home.cards.map(contextCard)),
            ),
          ),
          memory && message('assistant', '', contextCard(memory)),
          taskCard && message('assistant', '', taskCard),
          mode === 'delegate' &&
            delegation.error &&
            notice(delegation.error, button('刷新任务', delegation.refresh)),
          delegation.messages
            .filter((item) => mode === 'conversation' && item.state === 'unknown')
            .map((item) =>
              h(
                'div',
                { key: item.id, 'data-receipt': item.id, tabIndex: -1 },
                notice(
                  '有委派结果待核对。',
                  button('核对原回执', () => checkReceipt(item), { disabled: !!busy }),
                ),
              ),
            ),

          mode === 'conversation' && native &&
            currentTurn &&
            taskPending(currentTurn) &&
            actions(
              button(
                '停止对话任务',
                () =>
                  void work('停止', async () => {
                    await updates.stop(currentTurn as PaTurn,scopeSignal.current?.signal);
                  }),
                { disabled: !!busy || currentTurn.status === 'stopping' },
              ),
            ),
        ),
      ),
      h(
        'footer',
        { className: 'pa-dock' },
        view === 'home' && sourceFeedback,
        records.firstUnavailable &&
          (records.failed
            ? notice('对话记录暂时读不到，草稿已保留。', button('重试读取对话', records.load))
            : notice('正在读取对话记录…')),
        error && notice(error),
        mode==='delegate' && targetWarning && notice(targetWarning + '，请在偏好设置中核对。'),
        !readOnly && missing > 0 && notice(
          '附件未保留，请重新选择 ' + missing + ' 个文件。',
          button(files.length ? '只用已选附件' : draft.trim() ? '仅保留正文' : '放弃附件', () => {
            expectAttachments(drafts, draftKey, files.length);
            refreshDraftStatus();
            composer.current?.focus();
          }),
        ),
        mode === 'conversation' && !selected && !!drafts.pendingConversation && !busy && notice(
          '新对话创建结果待核对。再次发送将复用原编号。',
          button('放弃原编号', () => {
            delete drafts.pendingConversation;
            setError('');
            refreshDraftStatus();
          }),
        ),
        isAuthorization && !!files.length && notice('授权指令不能附带文件。'),
        voice.error && notice(voice.error),
        voice.status === 'starting' && notice('等待语音服务。识别文字会加入草稿。'),
        voice.status === 'stopping' && notice('正在等待识别结果。'),
        busy && notice('正在' + busy + '…'),
        native && updates.offline && notice('回复暂未同步。',button('重新核对回复',updates.reconnect)),
        explainModel && (service==='offline'||service==='unconfigured') &&
          notice(service==='offline'?'星屿暂时不可用。草稿会保留。':'尚未配置模型，仍可查看已有对话和资料。',
            actions(button('重新检查',retryCatalogue,{className:'pa-check-service'}),
              button('查看已有对话',()=>openSheet('conversations')),
              button('查看资料',()=>openSheet('resources')))),
        reading.back || follow.controls,
        readOnly? h('div',{className:'pa-continue-bar'},
          h('small',null,saved || missing?'旧草稿已保留':'旧对话 · 只读'),
          button('在星屿继续',()=>setContinuing(true),{className:'pa-continue-main',disabled:!!switchBlocked}),
        ):h(PaComposer, {
          editor: composer,
          mode: sendChoice,
          draft,
          files, missing,
          readOnly: !!busy,
          allowPicker: sendChoice !== 'planning' && available && canAttach && !busy && files.length < 5,
          allowMic: available && !busy,
          voice: voice.status,
          disabled: sendDisabled,
          onSubmit: send,
          onChange: setDraft,
          onSelect: selectFiles,
          onRemove: (index: number) => {
            const next = files.filter((_, i) => index !== i);
            expectAttachments(drafts, draftKey, next.length + missing);
            setFiles(next);
          },
          onVoice: voice.activate,
        }),
      ),
      continuing && readOnly && h(PaDialog,{
        title:'在星屿继续',sheet:true,onClose:()=>setContinuing(false),
        children:h(PaContinue,{
          turns:turns.filter(row=>!row.task||row.task.status==='done').map(row=>row.turn),
          draft,missing,reserved:!!drafts.pendingConversation||drafts.entries.has(conversationKey(''))||!!drafts.attachmentCounts?.has(conversationKey('')),
          start:(text:string)=>{
            const key=conversationKey('');
            if(text && (drafts.entries.has(key)||drafts.pendingConversation||drafts.attachmentCounts?.has(key)))return;
            setContinuing(false);
            chooseRoom('');
            if(text){editDraft(drafts,key,text);setEditor({key,text});}
            requestAnimationFrame(()=>composer.current?.focus());
          },
        }),
      }),
      calendarActive && h(PaDialog, {
        title: '导出本轮日程', onClose: () => setSheet(undefined),
        children: h(PaPlanCalendar, {
          run: calendar.run, request, live, drafts: agendaDrafts,
          onClose: () => setSheet(undefined),
        }),
      }),
      sheet === 'conversations' && h(PaDialog, {
        title: '会话',
        sheet: true,
        onClose: () => setSheet(undefined),
        children: h(PaConversations, {
          conversations: catalogue, state: catalogueState, drafts, rows:paBox.rows, legacyOffline,
          selected: mode === 'conversation' ? selected : undefined,
          blocked: switchBlocked,
          choose: chooseRoom,
          refresh: () => refreshCatalogue((value) => value + 1),
        }),
      }),
      sheet === 'find' && h(PaDialog, {
        title: '查找对话',
        sheet: true,
        onClose: () => setSheet(undefined),
        children: h(PaFind, {
          conversation: mode === 'conversation' ? conversation : null,
          notes: delegation.messages,
          history: records,
          locate: (hit) => {
            setSheet(undefined);
            reading.locate({ target: mode === 'conversation' ? 'turn' : 'receipt', id: hit.id }, hit);
          },
        }),
      }),
      sheet === 'settings' && h(PaDialog, {
        title: '设置', sheet: true,
        onClose: () => setSheet(undefined),
        children: h('div', { className: 'pa-preference-settings' },
          h('h3', null, '助手与记忆'),
          h(Preferences, {
            mode: sendChoice, thinking, selected, catalogue, catalogueState,
            executor: preferred, runtimes, computer, computers: snapshot?.computers ?? [],
            busy: !!busy || voice.status !== 'idle', attaching: !!files.length,
            onMode: (value: SendChoice) => updateDelivery(value, thinking),
            onThinking: (value: typeof thinking) => updateDelivery(sendChoice, value),
            onConversation: selectConversation,
            onExecutor: setRuntime, onComputer: setComputer,
            onComplete: choice && !native ? openComplete : undefined, onLegacy: props.onLegacy,
          }),
          h(PaQuickSettings, { connect: () => props.onOpenConnection?.() })),
      }),
      sheet === 'resources' && h(PaDialog, {
        title: '对话资料', sheet: true, resources: true, backStep: resourceBack,
        onClose: () => { setResumeSearch(undefined); setSheet(undefined); },
        children: h(PaResources, {
          resume: resumeSearch?.room === readingScope ? resumeSearch.search : undefined,
          key: readingScope, ownerKey: native ? 'pa:'+prefScope : prefScope,
          conversation: mode === 'conversation' ? currentNative : undefined,
          turns: mode === 'conversation' ? turns.map(({turn, task}) => task && task.status !== 'done' ? {...turn,output:''} : turn) : [],
          more: records.hasOlder, loading: records.loading, failed: records.failed, onOlder: records.load,
          recover: records.recover, initialReady: !records.firstUnavailable,
          settings, request, available, receipt: engine.run?.receipt,
          onCheckReceipt: () => { if (engine.run?.receipt) void engine.refresh(); },
          agendaCovered: !!detail,
          focusDrafts, excerptDraft, backStep: resourceBack,
          planBusy: !!busy || engine.busy || engine.run?.status === 'running',
          onPlan: async (goal, focus) => {
            if (!available || submitting.current || engine.busy) return false;
            return engine.begin(goal, undefined, false, false, focus);
          },
          onPreview: () => {
            setSheet(undefined);
            follow.toEnd(false);
          },
          onJump: (id: string, hit?: FindHit, search?: MaterialSearch) => {
            setSheet(undefined);
            setResumeSearch(undefined);
            reading.locate({ target: 'turn', id }, hit, search && {
              label: search.group === 'files' ? '回到文件' : '回到查找结果',
              file: search.group === 'files' ? search : undefined,
              open: () => {
                setResumeSearch({ room: readingScope, search });
                setSheet('resources');
              },
            });
          },
          onAgenda: (id?: string) => {
            sourceTrigger.current = null;
            openFollow({tab:'agenda', agendaItemId:id}, true);
          },
        }),
      }),
      sheet === 'activity' && h(PaDialog, {
        title: '活动',
        sheet: true,
        onClose: () => setSheet(undefined),
        children: h('div', { className: 'pa-activity-content' },
          h(PaTools, {
            title: roomTitle, onOpen: openSheet, newDisabled: !!switchBlocked, agendaStatus,
            onNew: () => chooseRoom(''), onAgenda: () => showAgenda(),
            onRecall: () => { setSheet(undefined); changeView('chronicle'); },
          }),
          available && mode === 'conversation' && h(PlanHistory, {engine, select: (id:string) => {
            setSheet(undefined);
            follow.toEnd(false);
            void engine.open(id);
          }}),
          h(PaActivityPanel, {
          activity, locate: locateActivity, delegated: mode === 'delegate',
          offline: !available,
          error: delegation.error,
          historyFailed: records.failed && records.firstUnavailable,
          readHistory: records.load,
          loading: available && (!delegation.snapshot && !delegation.error || records.loading),
          refresh: delegation.refresh,
        })),
      }),
      recall,
      detail &&
        h(PaDialog, {
          title: detail.title,
          onClose: closeDetail,
          priority: 106,
          children: detail.body,
        }),
    ),
  );
}

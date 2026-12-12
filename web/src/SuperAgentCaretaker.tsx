import { useEffect, useRef, useState } from 'react';
import {
  executionStatusLabel,
  executionToolLabel,
  taskReportBody,
} from '../../shared/superagent-presentation.mjs';
import {
  ArrowUp,
  ArrowUpRight,
  Bot,
  CircleDot,
  Clock3,
  Menu,
  Monitor,
  Paperclip,
  Radar,
  ShieldCheck,
  X,
} from 'lucide-react';
import { api } from './data';
import type { Page, Settings } from './types';
import {
  SuperAgentPersonalPanel,
  type SuperAgentFollowRequest,
  type SuperAgentPersonalTask,
} from './SuperAgentPersonalPanel';
import type { FocusRadarItem } from './FocusRadarPage';
import { uploadChatFile } from './chat-file-transport';
import { submitComputerDecision } from './computer-decision';
import { useBackLayer } from './back-navigation';
import { useOptionalMobilePanels } from './MobilePanels';
import { PageSectionPanel } from './PageSectionPanel';
import { COMPACT_LAYOUT, useMediaQuery } from './use-media-query';
import { attachmentMaxBytes, attachmentSizeMessage } from '../../deploy/pi/attachment-limits.mjs';
import {
  computerAccess,
  computerAuthorizationActive,
  resolveComputerAuthorization,
  parseComputerAuthorization,
} from '../../shared/computer-authorization.mjs';

import { demoAction, usePersonalDemo, superagentDemoData } from './superagent-demo';
import {
  SuperAgentDphExecution,
  fetchDphExecution,
  stopSuperAgentTask,
  type DphExecutionData,
  type DphExecutionTool,
} from './SuperAgentDphExecution';
import { useTheme } from './Theme';
import './motion.css';
import './superagent-demo.css';

type Runtime = 'Pi' | 'DPH' | 'Remote';

type Props = {
  connected: boolean;
  scope: string;
  settings: Settings;
  onNavigate: (page: Page) => void;
  onNotice: (message: string) => void;
  onUnreadChange?: (count: number) => void;
  onOpenSource?: (item: FocusRadarItem) => void;
  onOpenTask?: (conversationId: string, origin?: 'server' | 'computer' | 'remote' | 'dph') => void;
  onOpenNavigation?: () => void;
  fullPage?: boolean;
  initialFollowOpen?: boolean;
  followRequest?: SuperAgentFollowRequest;
  demo?: boolean;
};

type CaretakerMessage = {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  createdAt: string;
  taskId?: string;
  state?: 'thinking' | 'delegated' | 'report';
  attachments?: string[];
};

export type DelegatedTask = SuperAgentPersonalTask & {
  runtime?: Runtime;
  conversationId?: string | null;
  revision?: number;
  progress?: number;
  deviceId?: string;
  projectId?: string | null;
  authorizationRequest?: {
    taskId: string;
    access: string;
    execute: boolean;
    deviceId: string;
    projectId: string;
    reason?: string;
    backgroundPlanId?: string | null;
  };
  authorization?: {
    grantId: string | null;
    expiresAt: string | null;
    revoked?: boolean;
    scope?: string;
    active?: boolean;
    expired?: boolean;
    backgroundPlanId?: string | null;
  } | null;
};
type ComputerTarget = {
  deviceId: string;
  projectId: string;
  deviceName: string;
  projectName: string;
  online: boolean;
  allowWrite: boolean;
  allowExecute: boolean;
};
type TaskSnapshot = {
  tasks: DelegatedTask[];
  runtimes?: Runtime[];
  attachmentRuntimes?: Runtime[];
  computers?: ComputerTarget[];
  runtimeAvailability?: { DPH?: { available: boolean; configured: boolean; guide: string } };
};
const demoComputer: ComputerTarget = superagentDemoData.computer;
type ComputerMode = 'auto' | 'read' | 'edit' | 'execute';

const welcome: CaretakerMessage = {
  id: 'superagent-welcome',
  role: 'assistant',
  text: '你好，我是你的智能管家。需要安排、查资料或跟进的事，都可以告诉我。',
  createdAt: new Date(0).toISOString(),
};
const messagesKey = (scope: string) => 'astral.superagent.chat:' + scope;

function readMessages(scope: string): CaretakerMessage[] {
  try {
    const value = JSON.parse(localStorage.getItem(messagesKey(scope)) || 'null');
    if (!Array.isArray(value)) return [welcome];
    const result = value.filter(
      (item): item is CaretakerMessage =>
        item &&
        (item.role === 'user' || item.role === 'assistant') &&
        typeof item.text === 'string',
    );
    return result.length
      ? result.slice(-60).map((item) => (item.id === welcome.id ? welcome : item))
      : [welcome];
  } catch {
    return [welcome];
  }
}

function timeLabel(value: string) {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.getTime() !== 0
    ? date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
    : '';
}

function taskMessage(task: DelegatedTask) {
  return task.status === 'waiting_user'
    ? task.attention || task.report || '等待你的确认。'
    : task.report || task.attention || executionStatusLabel(task.status);
}
function leaseTime(value: string, demo = false) {
  return new Date(value).toLocaleString('zh-CN', {
    ...(demo ? { timeZone: 'Asia/Shanghai' } : {}),
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

// waiting_user 期间任务仍在进行（等待授权），工作卡与停止操作需要保留。
const ACTIVE_TASK_STATUSES = new Set(['queued', 'running', 'waiting_user']);
const TERMINAL_TASK_STATUSES = new Set(['succeeded', 'failed', 'cancelled', 'unknown']);

function isActiveTaskStatus(status?: string) {
  return !!status && ACTIVE_TASK_STATUSES.has(status);
}

function isDphBackedTask(task: DelegatedTask) {
  return task.origin === 'dph' || (task.origin == null && task.runtime === 'DPH');
}

function canStopDelegatedTask(task: DelegatedTask, authenticated: boolean) {
  return (
    authenticated &&
    isActiveTaskStatus(task.status) &&
    typeof task.revision === 'number' &&
    Number.isInteger(task.revision) &&
    task.revision > 0
  );
}

function isRunningStepStatus(status: string) {
  return status === 'running' || status === 'streaming';
}

function stepTone(status: string): 'accent' | 'success' | 'danger' | 'warning' | 'muted' {
  if (isRunningStepStatus(status)) return 'accent';
  if (status === 'succeeded' || status === 'completed' || status === 'done') return 'success';
  if (status === 'failed' || status === 'error' || status === 'cancelled' || status === 'aborted')
    return 'danger';
  if (status === 'waiting_user') return 'warning';
  return 'muted';
}

function formatElapsed(totalSeconds: number) {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function pickInlineSteps(steps: readonly DphExecutionTool[]) {
  const active = steps.filter((step) => step.status !== 'pending');
  return (active.length ? active : steps).slice(-2);
}

export function SuperAgentCaretaker({
  connected,
  scope,
  settings,
  onNavigate,
  onNotice,
  onUnreadChange,
  onOpenSource,
  onOpenTask,
  onOpenNavigation,
  fullPage = false,
  initialFollowOpen = false,
  followRequest,
  demo = false,
}: Props) {
  const demoState = usePersonalDemo();
  const [inlineFollowOpen, setInlineFollowOpen] = useState(initialFollowOpen || !!followRequest);
  // 应用里的手机布局：个人助理从右侧的栏目面板滑出，开合记在壳层里；
  // 独立演示页没有壳层，它和宽屏沿用页内的展开方式。
  const mobilePanels = useOptionalMobilePanels();
  const compactLayout = useMediaQuery(COMPACT_LAYOUT);
  const sectionDrawer = compactLayout && !!mobilePanels;
  const setShellPanel = mobilePanels?.setPanel;
  // 「关注雷达」是带着个人助理面板打开的管家页：手机上进入时把栏目面板打开。
  useEffect(() => {
    if (sectionDrawer && initialFollowOpen) setShellPanel?.('sections');
  }, [sectionDrawer, initialFollowOpen, setShellPanel]);
  const followOpen = sectionDrawer ? mobilePanels?.panel === 'sections' : inlineFollowOpen;
  const setFollowOpen = (next: boolean) => {
    if (sectionDrawer && mobilePanels) mobilePanels.setPanel(next ? 'sections' : null);
    else setInlineFollowOpen(next);
  };
  const [draft, setDraft] = useState('');
  const [chatState, setChatState] = useState<{ scope: string; items: CaretakerMessage[] }>(() => ({
    scope,
    items: demo ? [welcome, ...(demoState.chatMessages as CaretakerMessage[])] : readMessages(scope),
  }));
  const messages = chatState.scope === scope || demo ? chatState.items : readMessages(scope);
  function setMessages(
    updater: CaretakerMessage[] | ((current: CaretakerMessage[]) => CaretakerMessage[]),
  ) {
    setChatState((prev) => {
      const base = prev.scope === scope || demo ? prev.items : readMessages(scope);
      return {
        scope,
        items: typeof updater === 'function' ? updater(base) : updater,
      };
    });
  }
  const [tasks, setTasks] = useState<DelegatedTask[]>(
    demo ? (demoState.tasks as DelegatedTask[]) : [],
  );
  const [runtimes, setRuntimes] = useState<Runtime[]>(demo ? ['DPH', 'Pi', 'Remote'] : []);
  const [computers, setComputers] = useState<ComputerTarget[]>(demo ? [demoComputer] : []);
  const [computerId, setComputerId] = useState('');
  const [computerMode, setComputerMode] = useState<ComputerMode>('auto');
  const [authorizationDurations, setAuthorizationDurations] = useState<Record<string, string>>({});
  const authorizationAttempt = useRef<{
    id: string;
    taskId: string;
    revision: number;
    text: string;
  } | null>(null);
  const [attachmentsEnabled, setAttachmentsEnabled] = useState<Runtime[]>([]);
  const [runtime, setRuntime] = useState<Runtime>('DPH');
  const userPickedRuntime = useRef(false);
  const prevScope = useRef(scope);
  const approvalsRef = useRef<HTMLElement>(null);
  const [dphAvailability, setDphAvailability] = useState<{
    available: boolean;
    configured: boolean;
    guide: string;
  } | null>(null);
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const [unread, setUnread] = useState(demo ? 2 : 0);
  const [submitting, setSubmitting] = useState(false);
  const [checkedRuntime, setCheckedRuntime] = useState(demo);
  const [loadError, setLoadError] = useState('');
  const [sendError, setSendError] = useState('');
  const [authorizationClock, setAuthorizationClock] = useState(Date.now());
  const [taskTimings, setTaskTimings] = useState<
    Record<string, { startedAt: number; endedAt?: number }>
  >({});
  const [workClock, setWorkClock] = useState(() => Date.now());
  const [dphToolsByTask, setDphToolsByTask] = useState<Record<string, DphExecutionTool[]>>({});
  const [expandedWorkSteps, setExpandedWorkSteps] = useState<Record<string, boolean>>({});
  const [stoppingTaskIds, setStoppingTaskIds] = useState<Record<string, boolean>>({});
  const [stopErrors, setStopErrors] = useState<Record<string, string>>({});
  const [narrowViewport, setNarrowViewport] = useState(
    () => typeof window !== 'undefined' && window.innerWidth <= 760,
  );
  const scopeToken = settings.sessionToken;
  const seenReports = useRef(
    new Set<string>(
      demo
        ? (demoState.tasks as DelegatedTask[]).map(
            (t) => 'demo-report-' + t.id + ':' + (t.revision ?? 0),
          )
        : [],
    ),
  );
  const tasksById = new Map(tasks.map((task) => [task.id, task]));
  const stream = useRef<HTMLDivElement>(null);
  const submission = useRef(false);
  const prepared = useRef<{
    id: string;
    text: string;
    runtime: Runtime;
    files: File[];
    attachments: string[];
    computerKey: string;
  } | null>(null);
  const currentRuntime = runtimes.includes(runtime) ? runtime : runtimes[0];
  const canAttach = !!currentRuntime && attachmentsEnabled.includes(currentRuntime);
  const selectedComputer =
    computers.find((item) => item.deviceId + ':' + item.projectId === computerId) ?? computers[0];
  const computerKey = selectedComputer
    ? selectedComputer.deviceId + ':' + selectedComputer.projectId + ':' + computerMode
    : '';
  const pendingAuthorizations = tasks.filter((task) => task.authorizationRequest);
  const [deferredApprovals, setDeferredApprovals] = useState<Record<string, number>>({});
  const approvalDeferred = (task: DelegatedTask) =>
    deferredApprovals[task.id] === (task.revision ?? 1);
  function deferApproval(task: DelegatedTask) {
    setDeferredApprovals((current) => ({ ...current, [task.id]: task.revision ?? 1 }));
  }
  function resumeApproval(task: DelegatedTask) {
    setDeferredApprovals((current) => {
      const next = { ...current };
      delete next[task.id];
      return next;
    });
  }
  function reviewApproval(taskId?: string) {
    if (taskId) {
      setDeferredApprovals((current) => {
        if (!(taskId in current)) return current;
        const next = { ...current };
        delete next[taskId];
        return next;
      });
    } else {
      setDeferredApprovals({});
    }
    if (window.innerWidth <= 760) setFollowOpen(false);
    window.setTimeout(() => {
      approvalsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, 60);
  }
  const selectedAuthorizedTask = tasks.find(
    (task) =>
      task.deviceId === selectedComputer?.deviceId &&
      task.projectId === selectedComputer?.projectId &&
      !task.authorization?.backgroundPlanId &&
      computerAuthorizationActive(task, authorizationClock),
  );
  useEffect(() => {
    if (demo || !tasks.some((task) => task.authorization?.active && task.authorization.expiresAt))
      return;
    const timer = window.setInterval(() => setAuthorizationClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [tasks, demo]);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const query = window.matchMedia('(max-width: 760px)');
    const sync = () => setNarrowViewport(query.matches);
    sync();
    query.addEventListener('change', sync);
    return () => query.removeEventListener('change', sync);
  }, []);

  useEffect(() => {
    const now = Date.now();
    setTaskTimings((previous) => {
      let next: Record<string, { startedAt: number; endedAt?: number }> | null = null;
      const byId = new Map(tasks.map((item) => [item.id, item]));
      for (const item of tasks) {
        if (isActiveTaskStatus(item.status) && !previous[item.id]) {
          next ??= { ...previous };
          // 优先从任务创建时刻起算，页面刷新或在别处发起的任务不会从 00:00 重计。
          const created = Date.parse(item.createdAt ?? '');
          next[item.id] = {
            startedAt: Number.isFinite(created) ? Math.min(created, now) : now,
          };
        }
      }
      for (const [id, record] of Object.entries(previous)) {
        if (record.endedAt !== undefined) continue;
        const current = byId.get(id);
        if (!current || TERMINAL_TASK_STATUSES.has(current.status)) {
          next ??= { ...previous };
          next[id] = { ...record, endedAt: now };
        }
      }
      return next ?? previous;
    });
    // 任务结束后不再需要步骤数据，及时释放。
    setDphToolsByTask((previous) => {
      const active = new Set(
        tasks.filter((item) => isActiveTaskStatus(item.status)).map((item) => item.id),
      );
      let changed = false;
      const kept: Record<string, DphExecutionTool[]> = {};
      for (const [id, tools] of Object.entries(previous)) {
        if (active.has(id)) kept[id] = tools;
        else changed = true;
      }
      return changed ? kept : previous;
    });
  }, [tasks]);

  const hasActiveTask = tasks.some((item) => isActiveTaskStatus(item.status));
  useEffect(() => {
    if (!fullPage || !hasActiveTask) return;
    setWorkClock(Date.now());
    const timer = window.setInterval(() => setWorkClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [fullPage, hasActiveTask]);

  const visibleMessages = messages.slice(-40);
  const latestTaskMessageId = new Map<string, string>();
  for (const item of visibleMessages) {
    if (item.taskId) latestTaskMessageId.set(item.taskId, item.id);
  }
  const activeDphTaskIdsKey = tasks
    .filter(
      (item) =>
        isActiveTaskStatus(item.status) &&
        isDphBackedTask(item) &&
        latestTaskMessageId.has(item.id),
    )
    .map((item) => item.id)
    .sort()
    .join(',');
  const conversationVisible = fullPage && !(followOpen && narrowViewport && !sectionDrawer);

  useEffect(() => {
    if (!conversationVisible || !scopeToken || demo || !activeDphTaskIdsKey) return;
    const ids = activeDphTaskIdsKey.split(',');
    let disposed = false;
    const controllers = new Map<string, AbortController>();
    const finished = new Set<string>();
    let interval: number | undefined;

    const abortAll = () => {
      for (const controller of controllers.values()) controller.abort();
      controllers.clear();
    };

    const pollOne = async (taskId: string) => {
      if (disposed || document.hidden || finished.has(taskId) || controllers.has(taskId)) return;
      const controller = new AbortController();
      controllers.set(taskId, controller);
      try {
        const result = await fetchDphExecution(settings, taskId, controller.signal);
        if (disposed || controller.signal.aborted) return;
        const tools = Array.isArray(result.execution?.tools) ? result.execution.tools : [];
        setDphToolsByTask((previous) => {
          const current = previous[taskId];
          if (
            current &&
            current.length === tools.length &&
            current.every(
              (item, index) =>
                item.id === tools[index].id &&
                item.name === tools[index].name &&
                item.status === tools[index].status &&
                item.output === tools[index].output,
            )
          ) {
            return previous;
          }
          return { ...previous, [taskId]: tools };
        });
        if (result.task) {
          const nextTask = result.task;
          setTasks((previous) => {
            let changed = false;
            const updated = previous.map((item) => {
              if (item.id !== taskId) return item;
              // 较早发出的请求可能晚到：不让旧响应把更新的版本或已结束的任务改回去。
              if (
                (typeof item.revision === 'number' &&
                  typeof nextTask.revision === 'number' &&
                  nextTask.revision < item.revision) ||
                (TERMINAL_TASK_STATUSES.has(item.status) &&
                  !TERMINAL_TASK_STATUSES.has(nextTask.status))
              )
                return item;
              if (
                item.status === nextTask.status &&
                item.revision === nextTask.revision &&
                item.report === nextTask.report &&
                item.attention === nextTask.attention
              ) {
                return item;
              }
              changed = true;
              return { ...item, ...nextTask };
            });
            return changed ? updated : previous;
          });
        }
        if (result.task?.status && TERMINAL_TASK_STATUSES.has(result.task.status)) {
          finished.add(taskId);
          if (finished.size >= ids.length && interval !== undefined) {
            window.clearInterval(interval);
            interval = undefined;
          }
        }
      } catch {
        // Keep the existing receipt fallback when DPH execution details are not yet available.
      } finally {
        if (controllers.get(taskId) === controller) controllers.delete(taskId);
      }
    };

    const pollAll = () => {
      if (disposed || document.hidden) return;
      for (const id of ids) void pollOne(id);
    };

    const onVisibilityChange = () => {
      if (document.hidden) abortAll();
      else pollAll();
    };

    // 每次请求都会让服务端与 DPH 同步一次，间隔放宽到 5 秒以控制开销。
    pollAll();
    interval = window.setInterval(pollAll, 5000);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      disposed = true;
      if (interval !== undefined) window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      abortAll();
    };
  }, [activeDphTaskIdsKey, conversationVisible, demo, scopeToken, settings]);

  useEffect(() => {
    if (!demo) return;
    setTasks(demoState.tasks as DelegatedTask[]);
    setAuthorizationClock(demoState.now);
    const reports = (demoState.tasks as DelegatedTask[])
      .filter((t) => t.report || t.attention)
      .slice()
      .reverse()
      .flatMap((task) => {
        const id = 'demo-report-' + task.id + ':' + (task.revision ?? 0);
        if (seenReports.current.has(id)) return [];
        seenReports.current.add(id);
        return [
          {
            id,
            role: 'assistant' as const,
            text: taskMessage(task),
            createdAt: task.updatedAt || superagentDemoData.generatedAt,
            taskId: task.id,
            state: 'report' as const,
          },
        ];
      });
    if (reports.length) setMessages((current) => [...current, ...reports].slice(-40));
  }, [demo, demoState]);
  useBackLayer(fullPage && followOpen && !sectionDrawer, () => setFollowOpen(false), 60);
  useEffect(() => {
    if (followRequest) setFollowOpen(true);
  }, [followRequest]);

  useEffect(() => {
    if (demo || prevScope.current === scope) return;
    prevScope.current = scope;
    seenReports.current = new Set();
    setTasks([]);
    setTaskTimings({});
    setDphToolsByTask({});
    setExpandedWorkSteps({});
    setStoppingTaskIds({});
    setStopErrors({});
    setDeferredApprovals({});
    setAuthorizationDurations({});
    setPendingFiles([]);
    setSendError('');
    setLoadError('');
    setDphAvailability(null);
    setCheckedRuntime(false);
    prepared.current = null;
    authorizationAttempt.current = null;
    userPickedRuntime.current = false;
    setChatState({ scope, items: readMessages(scope) });
  }, [demo, scope]);

  useEffect(() => {
    if (!fullPage || demo || chatState.scope !== scope) return;
    try {
      localStorage.setItem(messagesKey(scope), JSON.stringify(chatState.items.slice(-60)));
    } catch {
      onNotice('本机存储暂时不可用。');
    }
  }, [chatState, demo, fullPage, onNotice, scope]);

  useEffect(() => {
    if (!scopeToken || demo) return;
    let disposed = false;
    const refresh = () => {
      if (document.hidden) return;
      void api<{ unreadCount: number }>(settings, '/focus-radar/unread', undefined, 'GET', false, {
        fresh: true,
      })
        .then((result) => {
          if (!disposed) setUnread(result.unreadCount);
        })
        .catch(() => {});
    };
    refresh();
    const interval = window.setInterval(refresh, 12000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      disposed = true;
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [demo, scopeToken, settings]);

  // 唯一出口：把未读动态数交给壳层（移动端底部导航的「更多」角标）。
  useEffect(() => {
    onUnreadChange?.(unread);
  }, [unread, onUnreadChange]);

  useEffect(() => {
    if (!fullPage || !scopeToken || demo) return;
    let disposed = false;
    let busy = false;
    const refresh = async () => {
      if (busy || document.hidden) return;
      busy = true;
      try {
        const snapshot = await api<TaskSnapshot>(
          settings,
          '/superagent/tasks',
          undefined,
          'GET',
          false,
          { fresh: true },
        );
        if (disposed) return;
        setTasks(snapshot.tasks);
        setRuntimes(snapshot.runtimes ?? []);
        setAttachmentsEnabled(snapshot.attachmentRuntimes ?? []);
        setComputers(snapshot.computers ?? []);
        setDphAvailability(snapshot.runtimeAvailability?.DPH ?? null);
        if (
          !userPickedRuntime.current &&
          snapshot.runtimeAvailability?.DPH?.available === false &&
          snapshot.runtimes?.includes('Pi')
        ) {
          setRuntime((current) => (current === 'DPH' ? 'Pi' : current));
        }
        setLoadError('');
        const reports = snapshot.tasks
          .filter((task) => task.report || task.attention)
          .reverse()
          .flatMap((task) => {
            const id = `task-report-${task.id}:${task.revision ?? 0}`;
            if (seenReports.current.has(id)) return [];
            seenReports.current.add(id);
            return [
              {
                id,
                role: 'assistant' as const,
                text: taskMessage(task),
                createdAt: task.updatedAt || task.createdAt || new Date().toISOString(),
                taskId: task.id,
                state: 'report' as const,
              },
            ];
          });
        if (reports.length) {
          window.dispatchEvent(new Event('astral:task-report'));
          setMessages((current) => {
            const ids = new Set(current.map((item) => item.id));
            const next = reports.filter(({ id }) => !ids.has(id));
            return next.length
              ? [...current, ...next]
                  .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
                  .slice(-60)
              : current;
          });
        }
      } catch (error) {
        if (!disposed)
          setLoadError(error instanceof Error ? error.message : '暂时无法读取委派状态。');
      } finally {
        busy = false;
        if (!disposed) setCheckedRuntime(true);
      }
    };
    void refresh();
    const interval = window.setInterval(() => void refresh(), 3500);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      disposed = true;
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [demo, fullPage, scopeToken, settings]);

  useEffect(() => {
    const area = stream.current;
    if (area) area.scrollTop = area.scrollHeight;
  }, [
    messages.length,
    currentRuntime,
    pendingAuthorizations.length,
    deferredApprovals,
    followOpen,
  ]);

  function append(...entries: CaretakerMessage[]) {
    setMessages((current) => [...current, ...entries].slice(-60));
  }

  async function stopTask(task: DelegatedTask) {
    const authenticated = demo || !!scopeToken;
    if (!canStopDelegatedTask(task, authenticated) || stoppingTaskIds[task.id]) return;
    const revision = task.revision!;
    setStoppingTaskIds((prev) => ({ ...prev, [task.id]: true }));
    setStopErrors((prev) => {
      if (!(task.id in prev)) return prev;
      const next = { ...prev };
      delete next[task.id];
      return next;
    });
    try {
      if (demo) {
        const now = Date.now();
        setTaskTimings((prev) =>
          prev[task.id] && prev[task.id].endedAt === undefined
            ? { ...prev, [task.id]: { ...prev[task.id], endedAt: now } }
            : prev,
        );
        setTasks((current) =>
          current.map((item) =>
            item.id === task.id
              ? {
                  ...item,
                  status: 'cancelled',
                  revision: revision + 1,
                  report: item.report || '任务已停止。',
                  updatedAt: new Date(now).toISOString(),
                }
              : item,
          ),
        );
      } else {
        const response = await stopSuperAgentTask(settings, task.id, revision);
        const stoppedTask = response?.task;
        const nextStatus =
          typeof stoppedTask?.status === 'string' ? stoppedTask.status : 'cancelled';
        if (TERMINAL_TASK_STATUSES.has(nextStatus)) {
          const now = Date.now();
          setTaskTimings((prev) =>
            prev[task.id] && prev[task.id].endedAt === undefined
              ? { ...prev, [task.id]: { ...prev[task.id], endedAt: now } }
              : prev,
          );
        }
        setTasks((current) =>
          current.map((item) =>
            item.id === task.id
              ? {
                  ...item,
                  ...(stoppedTask ?? {}),
                  status: nextStatus,
                }
              : item,
          ),
        );
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : '停止结果待核对。';
      setStopErrors((prev) => ({ ...prev, [task.id]: message }));
    } finally {
      setStoppingTaskIds((prev) => {
        const next = { ...prev };
        delete next[task.id];
        return next;
      });
    }
  }

  async function authorizeComputer(text: string, selected?: DelegatedTask) {
    if (submission.current) return;
    const decision = parseComputerAuthorization(text);
    if (!decision) {
      setSendError('请使用“授权”“授权30分钟”“授权两小时”或“撤销授权”。');
      return;
    }
    const candidates: DelegatedTask[] =
      resolveComputerAuthorization(text, tasks, demo ? demoState.now : Date.now())?.candidates ??
      [];
    const task = selected ?? (candidates.length === 1 ? candidates[0] : undefined);
    const previous = authorizationAttempt.current;
    if (!task) {
      setSendError(
        decision.action === 'revoke'
          ? candidates.length > 1
            ? '有多条不同的电脑授权待撤销，请选择对应项目的撤销按钮。'
            : '当前没有仍有效的电脑授权可撤销。'
          : candidates.length > 1
            ? '有多项电脑操作待授权，请使用对应操作下面的授权按钮。'
            : '当前没有对应的电脑待授权请求。',
      );
      return;
    }
    const currentRevision = task.revision ?? 1;
    const input =
      previous?.text === text &&
      previous.taskId === task.id &&
      previous.revision === currentRevision
        ? previous
        : { id: crypto.randomUUID(), taskId: task.id, revision: currentRevision, text };
    authorizationAttempt.current = input;
    submission.current = true;
    setSubmitting(true);
    setSendError('');
    try {
      const next: DelegatedTask = demo
        ? demoAction({ type: 'authorize', taskId: task.id, text }).tasks.find(
            (t: DelegatedTask) => t.id === task.id,
          )!
        : (await submitComputerDecision(task, input,
            decision => api(settings, '/superagent/computer/authorize', decision),
            () => api(settings, '/superagent/tasks', undefined, 'GET', false, { fresh: true }),
          )).task;
      setTasks((current) => [
        next,
        ...current
          .filter((item) => item.id !== next.id)
          .map((item) =>
            decision.action === 'revoke' &&
            item.authorization?.grantId === next.authorization?.grantId
              ? { ...item, authorization: { ...item.authorization!, active: false, revoked: true } }
              : item,
          ),
      ]);
      const at = new Date().toISOString();
      append(
        { id: input.id, role: 'user', text, createdAt: at },
        {
          id: input.id + '-receipt',
          role: 'assistant',
          createdAt: at,
          taskId: next.id,
          text:
            decision.action === 'revoke'
              ? '已撤销对应电脑授权。'
              : demo
                ? next.report!
                : '已记录授权，电脑任务状态会持续更新。',
        },
      );
      setDraft('');
      authorizationAttempt.current = null;
    } catch (error) {
      const msg = error instanceof Error ? error.message : '授权结果暂时无法确认。';
      if ((error as { status?: number })?.status === 409 || /已更新|过期|冲突/.test(msg)) {
        authorizationAttempt.current = null;
      }
      setSendError(msg);
    } finally {
      submission.current = false;
      setSubmitting(false);
    }
  }

  async function submit() {
    const text = draft.trim();
    if (
      resolveComputerAuthorization(text, tasks, demo ? demoState.now : Date.now()) &&
      !pendingFiles.length
    ) {
      await authorizeComputer(text);
      return;
    }
    if ((!text && !pendingFiles.length) || submission.current || !currentRuntime) return;
    if (!demo && currentRuntime === 'DPH' && !dphAvailability?.available) {
      setSendError('DPH 助手暂未连接，请检查连接设置，或切换 Pi（兼容）。');
      return;
    }
    if (pendingFiles.length && !canAttach) {
      setSendError('当前执行器无法接收附件。请选择支持附件的执行器。');
      return;
    }
    const previous = prepared.current;
    if (currentRuntime === 'Remote' && !selectedComputer) {
      setSendError('请先连接并选择一台电脑的项目。');
      return;
    }
    const attempt: NonNullable<typeof prepared.current> =
      previous?.text === text &&
      previous.runtime === currentRuntime &&
      previous.files === pendingFiles &&
      previous.computerKey === computerKey
        ? previous
        : {
            id: crypto.randomUUID(),
            text,
            runtime: currentRuntime,
            files: pendingFiles,
            attachments: [],
            computerKey,
          };
    prepared.current = attempt;
    const { id, files } = attempt;
    const time = new Date().toISOString();
    const userMessage: CaretakerMessage = {
      id,
      role: 'user',
      text: text || '请处理附件',
      createdAt: time,
      attachments: files.map((file) => file.name),
    };
    submission.current = true;
    setSubmitting(true);
    setSendError('');
    try {
      if (demo) {
        const next = demoAction({
          type: 'delegate',
          runtime: currentRuntime,
          text: userMessage.text,
          ...(currentRuntime === 'Remote' ? computerAccess(text, computerMode) : {}),
        }).tasks[0] as DelegatedTask;
        append(userMessage, {
          id: id + '-demo',
          role: 'assistant',
          text: next.authorizationRequest
            ? '修改项目文件需要你的授权，请在下面确认。'
            : '已交给助手处理，结果与执行记录已返回。',
          createdAt: time,
          taskId: next.id,
          state: 'delegated',
        });
      } else {
        for (const file of files.slice(attempt.attachments.length)) {
          const uploaded = await uploadChatFile(settings, id, file);
          attempt.attachments.push(uploaded.id);
        }
        const remote = currentRuntime === 'Remote';
        const { task } = await api<{ task: DelegatedTask }>(
          settings,
          remote ? '/superagent/computer/tasks' : '/superagent/tasks',
          {
            id,
            title: userMessage.text.slice(0, 120),
            input: userMessage.text,
            ...(remote
              ? {
                  deviceId: selectedComputer!.deviceId,
                  projectId: selectedComputer!.projectId,
                  ...computerAccess(text, computerMode),
                }
              : {
                  runtime: currentRuntime,
                  ...(attempt.attachments.length ? { attachments: attempt.attachments } : {}),
                }),
          },
        );
        setTasks((current) => [task, ...current.filter((item) => item.id !== task.id)]);
        append(userMessage, {
          id: id + '-receipt',
          role: 'assistant',
          text: task.authorizationRequest
            ? task.attention || '电脑操作正在等待你的授权。'
            : '已交给助手处理，进展会在这里持续更新。',
          createdAt: time,
          taskId: task.id,
          state: 'delegated',
        });
      }
      setDraft('');
      setPendingFiles([]);
      prepared.current = null;
    } catch (error) {
      setSendError(error instanceof Error ? error.message : '提交结果暂时无法确认。');
    } finally {
      submission.current = false;
      setSubmitting(false);
    }
  }

  function selectFiles(files: FileList | null) {
    const accepted = Array.from(files ?? []).filter((file) => {
      if (file.size <= attachmentMaxBytes) return true;
      onNotice(attachmentSizeMessage);
      return false;
    });
    setPendingFiles((current) => [...current, ...accepted].slice(0, 5));
  }

  if (!fullPage)
    return (
      <section className="superagent-caretaker" aria-label="SuperAgent 智能体助手管家">
        <button className="superagent-caretaker-trigger" onClick={() => onNavigate('superagent')}>
          <span className="superagent-caretaker-orb">
            <Bot size={18} />
          </span>
          <span className="superagent-caretaker-title">
            <strong>SuperAgent</strong>
            <small>对话与主动跟进</small>
          </span>
          {unread > 0 ? (
            <span className="superagent-caretaker-count" aria-label={`${unread} 条未读动态`}>
              {unread}
            </span>
          ) : (
            <span className={'superagent-caretaker-status ' + (connected ? 'is-connected' : '')}>
              <CircleDot size={10} />
              {connected ? '在线' : '未连接'}
            </span>
          )}
        </button>
      </section>
    );

  const availability = demo
    ? '随时为你跟进'
    : !scopeToken
      ? '请登录后使用'
      : loadError
        ? '状态待核对'
        : !checkedRuntime
          ? '正在检查连接'
          : currentRuntime === 'DPH' && !demo
            ? dphAvailability?.available
              ? 'DPH 助手在线'
              : 'DPH未关联'
            : currentRuntime === 'Remote'
              ? selectedComputer?.online
                ? '电脑助手在线'
                : '目标电脑离线'
              : currentRuntime
                ? `${currentRuntime} 助手在线`
                : '尚未连接助手';
  return (
    <section className="superagent-caretaker is-page" aria-label="SuperAgent 智能体助手管家">
      <div className="superagent-caretaker-panel is-page-panel">
        <header className="superagent-chat-header">
          <div className="superagent-chat-identity">
            {onOpenNavigation && (
              <button
                type="button"
                className="mobile-menu icon-btn"
                aria-label="打开导航"
                onClick={onOpenNavigation}
              >
                <Menu size={19} />
              </button>
            )}
            <span className="superagent-chat-avatar">
              <Bot size={19} />
            </span>
            <span>
              <strong>SuperAgent</strong>
              <small>{availability}</small>
            </span>
          </div>
          <div className={'superagent-header-actions' + (followOpen ? ' is-follow-open' : '')}>
            <button
              type="button"
              className="secondary superagent-follow-button"
              aria-expanded={followOpen}
              onClick={() => setFollowOpen(!followOpen)}
            >
              <Radar size={16} aria-hidden="true" />
              {followOpen ? '收起跟进' : '跟进'}
              {unread > 0 && <span aria-label={`${unread} 条未读动态`}>{unread}</span>}
            </button>
            {!demo && (
              <button
                type="button"
                className="icon-btn"
                aria-label="返回智能助手"
                onClick={() => onNavigate('pi')}
              >
                <X size={17} />
              </button>
            )}
          </div>
        </header>
        <div
          className={`superagent-personal-layout${followOpen && !sectionDrawer ? ' has-follow-panel' : ''}`}
        >
          <div className="superagent-conversation">
            <div
              className="superagent-caretaker-messages"
              data-conversation-swipe
              aria-live="polite"
              ref={stream}
            >
              {visibleMessages.map((message) => {
                const task = message.taskId ? tasksById.get(message.taskId) : undefined;
                const isPrimaryTaskMessage = !!(
                  task && latestTaskMessageId.get(task.id) === message.id
                );
                const isActiveTask = !!(task && isActiveTaskStatus(task.status));
                const timing = task ? taskTimings[task.id] : undefined;
                const isTrackedTaskCard = !!(
                  task &&
                  isPrimaryTaskMessage &&
                  (isActiveTask || timing !== undefined)
                );
                const isWorkCard = !!(task && (message.state === 'report' || isTrackedTaskCard));
                const workSteps: DphExecutionTool[] =
                  task && isPrimaryTaskMessage
                    ? demo
                      ? ((
                          demoState.executions as Record<string, DphExecutionData | undefined>
                        )?.[task.id]?.execution?.tools ?? [])
                      : (dphToolsByTask[task.id] ?? [])
                    : [];
                const showWorkSteps = isWorkCard && isActiveTask && workSteps.length > 0;
                const inlineSteps = showWorkSteps ? pickInlineSteps(workSteps) : [];
                const stepsOpen = !!(showWorkSteps && task && expandedWorkSteps[task.id]);
                const stepsRegionId = task ? `superagent-work-steps-${task.id}` : undefined;
                const elapsedSeconds =
                  task && isPrimaryTaskMessage && (isActiveTask || timing !== undefined)
                    ? timing
                      ? Math.max(
                          0,
                          Math.floor(((timing.endedAt ?? workClock) - timing.startedAt) / 1000),
                        )
                      : 0
                    : null;
                const showStopButton = !!(
                  task &&
                  isPrimaryTaskMessage &&
                  canStopDelegatedTask(task, demo || !!scopeToken)
                );
                const stopping = !!(task && stoppingTaskIds[task.id]);
                const stopError = task && isPrimaryTaskMessage ? stopErrors[task.id] : '';
                const hasTaskActions = !!(
                  task &&
                  (showWorkSteps ||
                    showStopButton ||
                    (task.conversationId && !task.authorizationRequest && onOpenTask))
                );
                const bubbleClass =
                  'superagent-chat-bubble' +
                  (message.role === 'assistant'
                    ? isWorkCard
                      ? ' is-work-card'
                      : ' is-chat-reply'
                    : '');
                return (
                  <div className={'superagent-chat-row ' + message.role} key={message.id}>
                    {message.role === 'assistant' && (
                      <span className="superagent-chat-avatar small">
                        <Bot size={13} />
                      </span>
                    )}
                    <div
                      className={bubbleClass}
                      data-status={isWorkCard && task ? task.status : undefined}
                    >
                      {isWorkCard && task && (
                        <div className="superagent-task-heading">
                          <span className="superagent-task-title-wrap">
                            <i
                              className={'superagent-task-dot' + (isActiveTask ? ' ui-loop' : '')}
                              data-status={task.status}
                              aria-hidden="true"
                            />
                            <strong>{task.title}</strong>
                          </span>
                          <span className="superagent-task-status" data-status={task.status}>
                            {executionStatusLabel(task.status)}
                          </span>
                        </div>
                      )}
                      <p className={showWorkSteps ? 'superagent-work-receipt' : undefined}>
                        {taskReportBody(message.text, {
                          demo,
                          stripStatus: message.role === 'assistant' && message.state === 'report',
                        })}
                      </p>
                      {showWorkSteps && task && (
                        <ul
                          className="superagent-work-steps-inline ui-page-enter"
                          data-work-steps-inline=""
                          aria-label="最新处理步骤"
                        >
                          {inlineSteps.map((step, index) => {
                            const tone = stepTone(step.status);
                            return (
                              <li
                                className="superagent-work-step-inline"
                                key={step.id || `${step.name}:${index}`}
                              >
                                <i
                                  className={
                                    'superagent-work-step-dot' +
                                    (isRunningStepStatus(step.status) ? ' ui-loop' : '')
                                  }
                                  data-tone={tone}
                                  aria-hidden="true"
                                />
                                <span className="superagent-work-step-text">
                                  {executionToolLabel(step.name)}
                                </span>
                                <span className="superagent-work-step-state" data-tone={tone}>
                                  {executionStatusLabel(step.status)}
                                </span>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                      {!!message.attachments?.length && (
                        <small className="superagent-message-attachments">
                          <Paperclip size={11} />
                          {message.attachments.join('、')}
                        </small>
                      )}
                      {task && (
                        <small className={isWorkCard ? 'superagent-task-meta' : undefined}>
                          {(message.state !== 'report' || elapsedSeconds !== null) && (
                            <span className="superagent-task-meta-info">
                              {message.state !== 'report' && (
                                <span className="superagent-task-meta-status">
                                  <Clock3 size={11} aria-hidden="true" />
                                  {executionStatusLabel(task.status)}
                                </span>
                              )}
                              {elapsedSeconds !== null && (
                                <span
                                  className="superagent-work-elapsed"
                                  data-work-elapsed={task.id}
                                  role="timer"
                                >
                                  {message.state === 'report' && (
                                    <Clock3 size={11} aria-hidden="true" />
                                  )}
                                  已用时 {formatElapsed(elapsedSeconds)}
                                </span>
                              )}
                            </span>
                          )}
                          {hasTaskActions && (
                            <span className="superagent-work-actions">
                              {showWorkSteps && (
                                <button
                                  type="button"
                                  className="superagent-work-action"
                                  aria-expanded={stepsOpen}
                                  aria-controls={stepsRegionId}
                                  onClick={() =>
                                    setExpandedWorkSteps((prev) => ({
                                      ...prev,
                                      [task.id]: !prev[task.id],
                                    }))
                                  }
                                >
                                  {stepsOpen ? '收起过程' : '查看完整过程'}
                                </button>
                              )}
                              {showStopButton && (
                                <button
                                  type="button"
                                  className="superagent-work-action superagent-work-stop"
                                  disabled={stopping}
                                  onClick={() => void stopTask(task)}
                                >
                                  {stopping ? '正在停止…' : '停止'}
                                </button>
                              )}
                              {task.conversationId && !task.authorizationRequest && onOpenTask && (
                                <button
                                  type="button"
                                  className="superagent-source-button"
                                  onClick={() => onOpenTask(task.conversationId!, task.origin)}
                                >
                                  查看执行对话
                                  <ArrowUpRight size={12} />
                                </button>
                              )}
                            </span>
                          )}
                        </small>
                      )}
                      {stopError && isActiveTask && (
                        <p className="superagent-work-stop-error" role="alert">
                          {stopError}
                        </p>
                      )}
                      {showWorkSteps && task && (
                        <div
                          id={stepsRegionId}
                          className="ui-collapse-grid superagent-work-steps-collapse"
                          data-work-steps=""
                          data-open={stepsOpen ? 'true' : 'false'}
                          aria-hidden={!stepsOpen}
                        >
                          <div className="ui-collapse-inner">
                            <ol className="superagent-work-steps" aria-label="完整处理过程">
                              {workSteps.map((step, index) => {
                                const tone = stepTone(step.status);
                                return (
                                  <li
                                    className="superagent-work-step"
                                    key={`${step.id || step.name}:${index}`}
                                  >
                                    <i
                                      className={
                                        'superagent-work-step-dot' +
                                        (isRunningStepStatus(step.status) ? ' ui-loop' : '')
                                      }
                                      data-tone={tone}
                                      aria-hidden="true"
                                    />
                                    <span className="superagent-work-step-text">
                                      {executionToolLabel(step.name)}
                                    </span>
                                    <span className="superagent-work-step-state" data-tone={tone}>
                                      {executionStatusLabel(step.status)}
                                    </span>
                                  </li>
                                );
                              })}
                            </ol>
                          </div>
                        </div>
                      )}
                      <time>{timeLabel(message.createdAt)}</time>
                    </div>
                  </div>
                );
              })}
            </div>
            {!!pendingAuthorizations.length && (
              <section
                ref={approvalsRef}
                className="superagent-computer-approvals"
                aria-label="待授权的电脑操作"
              >
                {pendingAuthorizations.map((task) => {
                  const request = task.authorizationRequest!;
                  const target = computers.find(
                    (item) =>
                      item.deviceId === request.deviceId && item.projectId === request.projectId,
                  );
                  if (approvalDeferred(task))
                    return (
                      <div key={task.id} className="superagent-approval-deferred" role="status">
                        <span>
                          <strong>{task.title}</strong>
                          <small>已暂缓，等待你继续授权</small>
                        </span>
                        <button
                          type="button"
                          className="superagent-source-button"
                          onClick={() => resumeApproval(task)}
                        >
                          继续授权
                        </button>
                      </div>
                    );
                  return (
                    <section key={task.id} className="superagent-computer-approval">
                      <strong>
                        <ShieldCheck size={15} />
                        {task.title}
                      </strong>
                      <small>
                        {target ? target.deviceName + ' / ' + target.projectName : '原电脑项目'}
                      </small>
                      <small>
                        {request.execute ? '修改文件及执行命令' : '修改项目文件'}
                        {request.backgroundPlanId ? ' · 仅用于这条周期计划' : ''}
                      </small>
                      {request.execute && <small>命令使用电脑当前用户的系统权限。</small>}
                      <details className="superagent-approval-context">
                        <summary>权限依据</summary>
                        <p>
                          {taskReportBody(request.reason || '任务需要更新项目内容。', { demo })}
                        </p>
                      </details>
                      <div className="superagent-approval-actions">
                        <select
                          aria-label={'授权时长 ' + task.title}
                          value={authorizationDurations[task.id] ?? '授权'}
                          onChange={(event) =>
                            setAuthorizationDurations((current) => ({
                              ...current,
                              [task.id]: event.target.value,
                            }))
                          }
                          disabled={submitting}
                        >
                          <option value="授权">仅本次</option>
                          <option value="授权15分钟">15 分钟</option>
                          <option value="授权两小时">2 小时</option>
                          <option value="授权一天">1 天</option>
                          <option value="授权直到撤销">直到撤销</option>
                        </select>
                        <button
                          type="button"
                          className="primary"
                          disabled={submitting}
                          onClick={() =>
                            void authorizeComputer(authorizationDurations[task.id] ?? '授权', task)
                          }
                        >
                          授权
                        </button>
                        <button
                          type="button"
                          className="superagent-approval-later"
                          disabled={submitting}
                          onClick={() => deferApproval(task)}
                        >
                          暂不授权
                        </button>
                      </div>
                    </section>
                  );
                })}
              </section>
            )}
            {currentRuntime === 'Remote' && (
              <div className="superagent-computer-target">
                <Monitor size={15} aria-hidden="true" />
                <select
                  aria-label="目标电脑项目"
                  value={
                    selectedComputer
                      ? selectedComputer.deviceId + ':' + selectedComputer.projectId
                      : ''
                  }
                  disabled={submitting}
                  onChange={(event) => setComputerId(event.target.value)}
                >
                  {computers.map((item) => (
                    <option
                      key={item.deviceId + ':' + item.projectId}
                      value={item.deviceId + ':' + item.projectId}
                    >
                      {item.deviceName} / {item.projectName}
                      {item.online ? '' : '（离线）'}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="电脑操作权限"
                  value={computerMode}
                  onChange={(event) => setComputerMode(event.target.value as ComputerMode)}
                  disabled={submitting}
                >
                  <option value="auto">按任务选择权限</option>
                  <option value="read">只读文件</option>
                  <option value="edit">修改文件</option>
                  <option value="execute">文件与命令</option>
                </select>
                {selectedAuthorizedTask?.authorization && (
                  <div className="superagent-computer-leasebar" aria-label="电脑授权状态">
                    <small
                      className="superagent-computer-lease"
                      title={
                        selectedAuthorizedTask.authorization.expiresAt
                          ? (demo ? '北京时间 ' : '') +
                            leaseTime(selectedAuthorizedTask.authorization.expiresAt, demo)
                          : undefined
                      }
                    >
                      {selectedAuthorizedTask.authorization.scope === 'once'
                        ? '仅本次即时有效'
                        : selectedAuthorizedTask.authorization.expiresAt
                          ? '即时授权至 ' +
                            leaseTime(selectedAuthorizedTask.authorization.expiresAt, demo)
                          : '即时持续授权，直到撤销'}
                    </small>
                    <button
                      className="superagent-source-button superagent-revoke-lease"
                      type="button"
                      aria-label="撤销当前授权"
                      disabled={submitting}
                      onClick={() => void authorizeComputer('撤销授权', selectedAuthorizedTask)}
                    >
                      撤销授权
                    </button>
                  </div>
                )}
              </div>
            )}
            <div className="superagent-caretaker-compose">
              {!!pendingFiles.length && (
                <div className="superagent-compose-files" aria-label="待发送附件">
                  {pendingFiles.map((file, index) => (
                    <span className="superagent-compose-file" key={`${file.name}:${index}`}>
                      <Paperclip size={11} />
                      {file.name}
                      <button
                        type="button"
                        aria-label={`移除 ${file.name}`}
                        onClick={() =>
                          setPendingFiles((current) =>
                            current.filter((_, itemIndex) => itemIndex !== index),
                          )
                        }
                      >
                        <X size={11} />
                      </button>
                    </span>
                  ))}
                </div>
              )}
              <textarea
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    void submit();
                  }
                }}
                rows={2}
                maxLength={8000}
                disabled={submitting}
                placeholder="想让管家帮你跟进什么？"
                aria-label="和 SuperAgent 对话"
              />
              <div className="superagent-composer-toolbar">
                {canAttach && (
                  <label className="superagent-caretaker-attach" aria-label="添加附件">
                    <Paperclip size={15} />
                    <input
                      type="file"
                      multiple
                      disabled={submitting}
                      onChange={(event) => {
                        selectFiles(event.target.files);
                        event.currentTarget.value = '';
                      }}
                    />
                  </label>
                )}
                {runtimes.length > 1 && (
                  <select
                    aria-label="执行器"
                    value={currentRuntime ?? ''}
                    disabled={submitting}
                    onChange={(event) => {
                      userPickedRuntime.current = true;
                      setRuntime(event.target.value as Runtime);
                    }}
                  >
                    {runtimes.map((item) => (
                      <option key={item} value={item}>
                        {item === 'DPH' ? 'DPH（默认）' : item === 'Pi' ? 'Pi（兼容）' : '我的电脑'}
                      </option>
                    ))}
                  </select>
                )}
                <span className="superagent-composer-hint">
                  {submitting ? '正在安排…' : currentRuntime ? '由助手处理' : availability}
                </span>
                <button
                  type="button"
                  className="superagent-caretaker-send"
                  aria-label="发送给 SuperAgent"
                  disabled={
                    (!draft.trim() && !pendingFiles.length) || submitting || !currentRuntime
                  }
                  onClick={() => void submit()}
                >
                  <ArrowUp size={16} />
                </button>
              </div>
              {(sendError || loadError) && (
                <p className="superagent-send-error" role="alert">
                  {sendError || loadError}
                </p>
              )}
            </div>
            {!demo && currentRuntime === 'DPH' && !dphAvailability?.available && (
              <p className="superagent-send-error" role="status">
                DPH 助手暂未连接，请检查连接设置，或切换 Pi（兼容）。
              </p>
            )}
            <div className="superagent-chat-footer">
              <span>对话保存在本机</span>
              {!demo && (
                <button
                  type="button"
                  onClick={() => onNavigate(scopeToken ? 'workspace' : 'account')}
                >
                  {scopeToken ? '打开工作台' : '登录账号'}
                </button>
              )}
            </div>
          </div>
          {followOpen && !sectionDrawer && (
            <div className="superagent-follow-panel" data-no-panel-swipe>
              <SuperAgentPersonalPanel
                settings={settings}
                tasks={tasks}
                onOpenSource={onOpenSource}
                request={followRequest}
                onOpenTask={onOpenTask}
                onUnreadChange={setUnread}
                onClose={() => setFollowOpen(false)}
                onReturnChat={reviewApproval}
                demo={demo}
                onUseSuggestion={(text) => {
                  setDraft(text);
                  setFollowOpen(false);
                }}
              />
            </div>
          )}
          {sectionDrawer && (
            <PageSectionPanel title="个人助理" trigger="个人助理" badge={unread}>
              <SuperAgentPersonalPanel
                settings={settings}
                tasks={tasks}
                onOpenSource={onOpenSource}
                request={followRequest}
                onOpenTask={onOpenTask}
                onUnreadChange={setUnread}
                onReturnChat={reviewApproval}
                demo={demo}
                embedded
                onUseSuggestion={(text) => {
                  setDraft(text);
                  setFollowOpen(false);
                }}
              />
            </PageSectionPanel>
          )}
        </div>
      </div>
    </section>
  );
}

const demoSettings: Settings = {
  url: '',
  token: '',
  autoSync: false,
  remember: false,
  apiKey: '',
  model: '',
  rememberKey: false,
  aiMode: 'server',
};

export function SuperAgentCaretakerDemo() {
  const state = usePersonalDemo();
  const { appearance, toggle } = useTheme();
  const [request, setRequest] = useState<SuperAgentFollowRequest | undefined>();
  const [executionId, setExecutionId] = useState<string | null>(null);
  useEffect(() => {
    window.parent.postMessage({ type: 'astral-demo-theme', appearance }, '*');
  }, [appearance]);
  useEffect(() => {
    if (!executionId) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setExecutionId(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [executionId]);
  const openTask = (id: string) => setExecutionId(id);
  const source = executionId ? state.executions[executionId] : null;
  return (
    <main className="superagent-demo-shell">
      <nav className="sa-demo-controls" aria-label="演示导航">
        <span>演示数据</span>
        <button type="button" onClick={() => setRequest({ tab: 'briefings' })}>
          周期计划
        </button>
        <button
          type="button"
          onClick={() =>
            setExecutionId(state.tasks.find((t: DelegatedTask) => t.origin === 'dph')!.id)
          }
        >
          DPH 执行
        </button>
        <button type="button" onClick={toggle}>
          {appearance === 'dark' ? '浅色' : '深色'}
        </button>
      </nav>
      <SuperAgentCaretaker
        connected
        scope="personal-demo"
        settings={demoSettings}
        fullPage
        demo
        followRequest={request}
        onOpenTask={openTask}
        onNavigate={() => {}}
        onNotice={() => {}}
      />
      {executionId && source && (
        <SuperAgentDphExecution
          settings={demoSettings}
          taskId={executionId}
          demo={source as DphExecutionData}
          onClose={() => setExecutionId(null)}
        />
      )}
      {executionId && !source && (
        <div
          className="sa-dph-backdrop"
          onClick={(event) => {
            if (event.target === event.currentTarget) setExecutionId(null);
          }}
        >
          <section className="sa-demo-relay" role="dialog" aria-label="电脑执行记录">
            <strong>电脑执行记录 · 演示数据</strong>
            <p>
              {state.tasks.find((t: DelegatedTask) => t.id === executionId)?.report ||
                '本期尚未执行，请返回管家处理授权。'}
            </p>
            <button type="button" className="secondary" onClick={() => setExecutionId(null)}>
              返回管家
            </button>
          </section>
        </div>
      )}
    </main>
  );
}

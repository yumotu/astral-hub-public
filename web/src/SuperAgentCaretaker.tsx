import { useEffect, useRef, useState } from 'react';
import { executionStatusLabel, taskReportBody } from '../../shared/superagent-presentation.mjs';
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
import { useBackLayer } from './back-navigation';
import { attachmentMaxBytes, attachmentSizeMessage } from '../../deploy/pi/attachment-limits.mjs';
import {
  computerAccess,
  computerAuthorizationActive,
  resolveComputerAuthorization,
  parseComputerAuthorization,
} from '../../shared/computer-authorization.mjs';

import { demoAction, usePersonalDemo, superagentDemoData } from './superagent-demo';
import { SuperAgentDphExecution, type DphExecutionData } from './SuperAgentDphExecution';
import { useTheme } from './Theme';
import './superagent-demo.css';

type Runtime = 'Pi' | 'DPH' | 'Remote';

type Props = {
  connected: boolean;
  scope: string;
  settings: Settings;
  onNavigate: (page: Page) => void;
  onNotice: (message: string) => void;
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

export function SuperAgentCaretaker({
  connected,
  scope,
  settings,
  onNavigate,
  onNotice,
  onOpenSource,
  onOpenTask,
  onOpenNavigation,
  fullPage = false,
  initialFollowOpen = false,
  followRequest,
  demo = false,
}: Props) {
  const demoState = usePersonalDemo();
  const [followOpen, setFollowOpen] = useState(initialFollowOpen || !!followRequest);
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
  useBackLayer(fullPage && followOpen, () => setFollowOpen(false), 60);
  useEffect(() => {
    if (followRequest) setFollowOpen(true);
  }, [followRequest]);

  useEffect(() => {
    if (demo || prevScope.current === scope) return;
    prevScope.current = scope;
    seenReports.current = new Set();
    setTasks([]);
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
    if (!task && previous?.text !== text) {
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
    const currentRevision = task!.revision ?? 1;
    const input =
      previous?.text === text &&
      previous.taskId === task!.id &&
      previous.revision === currentRevision
        ? previous
        : { id: crypto.randomUUID(), taskId: task!.id, revision: currentRevision, text };
    authorizationAttempt.current = input;
    submission.current = true;
    setSubmitting(true);
    setSendError('');
    try {
      const next: DelegatedTask = demo
        ? demoAction({ type: 'authorize', taskId: task!.id, text }).tasks.find(
            (t: DelegatedTask) => t.id === task!.id,
          )!
        : (await api<{ task: DelegatedTask }>(settings, '/superagent/computer/authorize', input))
            .task;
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
        <div className={`superagent-personal-layout${followOpen ? ' has-follow-panel' : ''}`}>
          <div className="superagent-conversation">
            <div
              className="superagent-caretaker-messages"
              data-conversation-swipe
              aria-live="polite"
              ref={stream}
            >
              {messages.slice(-40).map((message) => {
                const task = message.taskId ? tasksById.get(message.taskId) : undefined;
                const isWorkCard = !!(task && message.state === 'report');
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
                    <div className={bubbleClass}>
                      {isWorkCard && (
                        <div className="superagent-task-heading">
                          <span className="superagent-task-title-wrap">
                            <i
                              className="superagent-task-dot"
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
                      <p>
                        {taskReportBody(message.text, {
                          demo,
                          stripStatus: message.role === 'assistant' && message.state === 'report',
                        })}
                      </p>
                      {!!message.attachments?.length && (
                        <small className="superagent-message-attachments">
                          <Paperclip size={11} />
                          {message.attachments.join('、')}
                        </small>
                      )}
                      {task && (
                        <small>
                          {message.state !== 'report' && (
                            <>
                              <Clock3 size={11} />
                              {executionStatusLabel(task.status)}
                            </>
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
                        </small>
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
          {followOpen && (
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

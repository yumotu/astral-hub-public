import {
  Component,
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { DphHeader } from './DphHeader';
import { Plus, RefreshCw, Settings2, X } from 'lucide-react';
import { api, dateLabel } from './data';
import { peekAPI, setAPICache, invalidateAPI, warmResourceCache } from './resource-cache';
import {
  dshDisplayPath,
  dshDirectoryPath,
  dshDisplaySnapshot,
  dshDirectorySnapshot,
} from '../../shared/dsh-display-cache.mjs';
import { readAssistantSelection, saveAssistantSelection } from '../../shared/assistant-resume.mjs';
import { parseDshPrompt, dshPromptFailure } from '../../shared/dsh-prompt.mjs';
import type { Settings } from './types';
import { AssistantComposer } from './AssistantComposer';
import { usePreparedConversation, type PreparedMessage } from './PreparingConversation';
import { DphComposerActions, DphEffortPicker, DphSheet } from './DphComposer';
import { dphEffort } from './dph-effort';
import { DshPermissions, DshSkills, useDshControls } from './DshControls';
import { DshExtensions, type DshExtensionTab } from './DshExtensions';
import { DshExtensionRequests } from './DshExtensionRequests';
import { AssistantUserMessage } from './AssistantUserMessage';
import { readChatPosition, restoreChatPosition, type ChatPosition } from './chat-reading-position';
import { DshMessage } from './DshMessage';
import { JumpToLatest } from './JumpToLatest';
import { PiMessageFind, type PiMessageTarget } from './PiMessageFind';
import { ComposerNotice, type ComposerNoticeState } from './ComposerNotice';
import { RunSummary } from './ExecutionInfo';
import { ChatFiles, uploadChatFile, type ChatFile } from './ChatFiles';
import { AppFunctionRequests } from './AppFunctionRequests';
import { ToolLog, type ToolRun } from './ToolLog';
import { ProjectConversationList } from './ProjectConversationList';
import { ProjectSummary } from './ProjectSummary';
import {
  ConversationRow,
  ConversationMenu,
  ConversationEditor,
  type MenuAnchor,
  type Conversation,
} from './ConversationMenu';
import { useMobilePanels } from './MobilePanels';
import { useAssistantPreferences } from './assistant-preferences';
import { useBackLayer } from './back-navigation';
import './dsh-remote.css';
import {
  useUnifiedConversations,
  UnifiedConversationNavigation,
  ConversationSegmentHistory,
} from './UnifiedConversations';
const Terminal = lazy(() => import('./DshTerminal').then((m) => ({ default: m.DshTerminal })));
export type RemoteConnection = {
  id: string;
  name: string;
  origin: string;
  account: string;
  state: string;
  host: {
    deviceId: string;
    name: string;
    fingerprint: string;
    location: 'server' | 'computer';
  } | null;
};
type RemoteStatus = {
  enabled: boolean;
  chatAvailable: boolean;
  reason: string;
  allowedOrigins: string[];
  managedServer?: { name: string } | null;
};
type Catalogue = {
  host: { deviceId: string; name: string; location: 'server' | 'computer' };
  workspaces: { id: string; name: string }[];
  sessions: { id: string; title: string; workspaceIds: string[]; running: boolean }[];
};
type Question = {
  id: string;
  question: string;
  detail?: string;
  header?: string;
  options?: { label: string; description?: string }[];
  multiSelect?: boolean;
  intent?: { kind: string };
};
type Interaction = {
  id: string;
  kind: 'question' | 'approval';
  answerable: boolean;
  toolName?: string;
  reason?: string;
  questions?: Question[];
  deadline?: number;
};
type DshConversation = Conversation & {
  connectionId: string;
  projectId: string;
  sessionId: string;
  state: string;
  status: string;
  phase: string;
  error: string;
  stopPending: boolean;
  connection: 'connected' | 'reconnecting';
  messages: {
    id: string;
    role: string;
    text: string;
    thinking: string;
    time: number;
    rpcId?: string;
  }[];
  tools: (ToolRun & { time: number })[];
  interactions: Interaction[];
  uiRequests: { status: string }[];
  queue: { id: string; rpcId: string; text: string }[];
  model?: { provider: string; model: string; reasoningEffort?: string };
  permissions?: { currentValue: string } | null;
  hasMore: boolean;
  cursor?: number;
  runState: { label: string; busy: boolean; state: string };
  actions: { id: string; kind: string; state: string; reference?: string }[];
  appTools: {
    available: boolean;
    enabled: boolean;
    tasks: { id: string; state: string; expiresAt: number }[];
  };
  inputs?: Record<string, ChatFile[]>;
  artifacts?: { taskId: string; file: ChatFile }[];
};
const remoteBase = '/agent/remote';
export function RemoteConnectionManager({
  settings,
  changed,
}: {
  settings: Settings;
  changed: () => void;
}) {
  const [status, setStatus] = useState<RemoteStatus | null>(null),
    [connections, setConnections] = useState<RemoteConnection[]>([]),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [origin, setOrigin] = useState(''),
    [name, setName] = useState(''),
    [account, setAccount] = useState(''),
    [password, setPassword] = useState(''),
    [hosts, setHosts] = useState<
      Record<string, { deviceId: string; name: string; online?: boolean }[]>
    >({}),
    [identity, setIdentity] = useState<{
      connectionId: string;
      deviceId: string;
      name: string;
      fingerprint: string;
    } | null>(null),
    [fingerprint, setFingerprint] = useState(''),
    [location, setLocation] = useState<'server' | 'computer'>('computer');
  const creation = useRef<string | null>(null);
  async function refresh() {
    const s = await api<RemoteStatus>(settings, remoteBase + '/status');
    setStatus(s);
    if (s.enabled)
      setConnections(
        (await api<{ connections: RemoteConnection[] }>(settings, remoteBase + '/connections'))
          .connections,
      );
  }
  useEffect(() => {
    void refresh().catch((e) => setError(e.message));
  }, [settings]);
  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await work();
      await refresh();
      changed();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="dsh-connection-settings" aria-label="DSH Remote连接">
      <h2>DSH Remote</h2>
      <p className="field-help">
        关联已有的DSH主机。远程加密连接由星屿服务器建立，服务器会处理聊天内容；主机仍使用自己的模型和权限。
      </p>
      {status && !status.chatAvailable && <p className="field-help" role="status">{status.reason}</p>}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {status?.enabled && (
        <>
          {status.managedServer && (
            <div className="surface">
              <h3>{status.managedServer.name}</h3>
              <p className="field-help">
                服务器上的独立DSH工作区，仅当前管理员可关联。支持聊天、附件和星屿软件功能；终端、思考与技能按主机实际提供的能力展示。
              </p>
              <button
                className="secondary"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await api(settings, remoteBase + '/managed/connect', {
                      id: crypto.randomUUID(),
                    });
                  })
                }
              >
                关联服务器DSH
              </button>
            </div>
          )}
          {connections.map((c) => (
            <div className="surface dsh-saved-connection" key={c.id}>
              <strong>{c.name}</strong>
              <small>
                {c.origin} · {c.account}
              </small>
              <p>
                {c.host
                  ? `${c.host.name} · ${c.host.location === 'server' ? '服务器' : '电脑'}`
                  : c.state === 'ready'
                    ? '等待选择并信任主机'
                    : '授权结果待核对，请移除此记录后重新关联'}
              </p>
              <div className="action-row">
                {!c.host && c.state === 'ready' && (
                  <button
                    className="secondary"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        const r = await api<{
                          hosts: { deviceId: string; name: string; online?: boolean }[];
                        }>(settings, remoteBase + `/connections/${c.id}/hosts`);
                        setHosts((old) => ({ ...old, [c.id]: r.hosts }));
                      })
                    }
                  >
                    选择主机
                  </button>
                )}
                <button
                  className="text-link"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await api(settings, remoteBase + `/connections/${c.id}`, undefined, 'DELETE');
                      setIdentity(null);
                    })
                  }
                >
                  断开并移除凭据
                </button>
              </div>
              {hosts[c.id] && !c.host && (
                <div className="question-options">
                  {hosts[c.id].map((h) => (
                    <button
                      disabled={busy}
                      key={h.deviceId}
                      onClick={() =>
                        void run(async () => {
                          const r = await api<{
                            deviceId: string;
                            name: string;
                            fingerprint: string;
                          }>(
                            settings,
                            remoteBase +
                              `/connections/${c.id}/identity?deviceId=${encodeURIComponent(h.deviceId)}`,
                          );
                          setIdentity({ ...r, connectionId: c.id });
                          setFingerprint('');
                        })
                      }
                    >
                      {h.name} · {h.online ? '在线' : '离线'}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))}
          {identity && (
            <form
              className="surface dsh-trust-host"
              onSubmit={(e) => {
                e.preventDefault();
                void run(async () => {
                  await api(settings, remoteBase + `/connections/${identity.connectionId}/trust`, {
                    deviceId: identity.deviceId,
                    fingerprint: fingerprint.replace(/\s/g, '').toUpperCase(),
                    location,
                  });
                  setIdentity(null);
                  setFingerprint('');
                });
              }}
            >
              <h3>核对 {identity.name} 的身份</h3>
              <p className="field-help">
                请在主机上独立核对身份密钥的SHA-256摘要，填写相同指纹后关联。
              </p>
              <code className="dsh-fingerprint">{identity.fingerprint}</code>
              <label className="field-label">
                主机指纹
                <input
                  className="standard-input"
                  value={fingerprint}
                  maxLength={96}
                  onChange={(e) => setFingerprint(e.target.value)}
                  required
                />
              </label>
              <div className="question-options" role="group" aria-label="主机位置">
                <button
                  type="button"
                  aria-pressed={location === 'computer'}
                  onClick={() => setLocation('computer')}
                >
                  电脑
                </button>
                <button
                  type="button"
                  aria-pressed={location === 'server'}
                  onClick={() => setLocation('server')}
                >
                  服务器
                </button>
              </div>
              <button
                className="primary"
                disabled={
                  busy || fingerprint.replace(/\s/g, '').toUpperCase() !== identity.fingerprint
                }
              >
                核对并关联主机
              </button>
            </form>
          )}
          {!!status.allowedOrigins.length && (
            <form
              className="dsh-add-connection"
              onSubmit={(e) => {
                e.preventDefault();
                void run(async () => {
                  if (creation.current) throw Error('上次关联结果尚未核对，请刷新连接记录。');
                  const id = crypto.randomUUID();
                  creation.current = id;
                  const secret = password;
                  setPassword('');
                  try {
                    await api(settings, remoteBase + '/connections', {
                      id,
                      origin,
                      name,
                      account,
                      password: secret,
                    });
                    creation.current = null;
                    setName('');
                  } catch (e) {
                    await refresh();
                    throw e;
                  }
                });
              }}
            >
              <h3>关联Remote服务</h3>
              <label className="field-label">
                显示名称
                <input
                  className="standard-input"
                  required
                  maxLength={80}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
              <label className="field-label">
                服务地址
                <input
                  className="standard-input"
                  list="dsh-approved-origins"
                  required
                  type="url"
                  value={origin}
                  onChange={(e) => setOrigin(e.target.value)}
                />
              </label>
              <datalist id="dsh-approved-origins">
                {status.allowedOrigins.map((v) => (
                  <option key={v} value={v} />
                ))}
              </datalist>
              <label className="field-label">
                Remote账号
                <input
                  className="standard-input"
                  required
                  autoComplete="username"
                  value={account}
                  onChange={(e) => setAccount(e.target.value)}
                />
              </label>
              <label className="field-label">
                密码
                <input
                  className="standard-input"
                  required
                  type="password"
                  autoComplete="off"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </label>
              <button
                className="primary"
                disabled={busy || !status.allowedOrigins.length || !!creation.current}
              >
                关联服务
              </button>
              {!status.allowedOrigins.length && (
                <p className="field-help">管理员尚未配置允许的Remote服务地址。</p>
              )}
            </form>
          )}
        </>
      )}
    </section>
  );
}

export function DshRemoteWorkspace({
  settings,
  owner,
  actions,
  openNavigation,
  manage,
  startNew,
}: {
  settings: Settings;
  owner: string;
  actions: ReactNode;
  openNavigation: () => void;
  manage: () => void;
  startNew?: () => void;
}) {
  const unified = useUnifiedConversations();
  const [connections, setConnections] = useState<RemoteConnection[]>([]),
    [catalogues, setCatalogues] = useState<Record<string, Catalogue>>({}),
    [conversations, setConversations] = useState<DshConversation[]>([]),
    [selected, setSelected] = useState(
      () =>
        unified ? (unified.selected?.origin === 'remote' ? unified.selected.nativeId : '') :
        (readAssistantSelection(
          localStorage,
          sessionStorage,
          `astral.dsh.last:${settings.url}:${owner}`,
          'conversation',
        ) as string) || '',
    ),
    [conversation, setConversation] = useState<DshConversation | null>(null),
    [error, setError] = useState(''),
    [syncError, setSyncError] = useState(''),
    [busy, setBusy] = useState(false),
    [menu, setMenu] = useState<MenuAnchor | null>(null),
    [editing, setEditing] = useState<Conversation | null>(null),
    [archived, setArchived] = useState(false);
  const { displayPanel, setPanel } = useMobilePanels();
  const navigationOpen = displayPanel === 'conversations';
  const selectedRef = useRef(selected);
  const appliedAction = useRef(0);
  const directoryRead = useRef(0);
  const catalogueRef = useRef(catalogues);
  selectedRef.current = selected;
  catalogueRef.current = catalogues;
  useEffect(() => {
    saveAssistantSelection(
      localStorage,
      `astral.dsh.last:${settings.url}:${owner}`,
      'conversation',
      selected || null,
    );
    try {
      sessionStorage.removeItem(`astral.dsh.last:${settings.url}:${owner}`);
    } catch {}
  }, [settings.url, owner, selected]);
  const scope = settings.url + ':' + owner;
  const [names, setNames] = useState<Record<string, string>>(() => {
    try {
      return JSON.parse(localStorage.getItem('astral.dsh.projectNames:' + scope) || '{}');
    } catch {
      return {};
    }
  });
  async function refresh() {
    const read = ++directoryRead.current;
    const [c, list] = await Promise.all([
      api<{ connections: RemoteConnection[] }>(
        settings,
        remoteBase + '/connections',
        undefined,
        undefined,
        false,
        { fresh: true },
      ),
      api<{ conversations: DshConversation[] }>(
        settings,
        remoteBase + '/conversations',
        undefined,
        undefined,
        false,
        { fresh: true },
      ),
    ]);
    if (directoryRead.current !== read) return;
    setConnections(c.connections);
    setConversations(list.conversations);
    if (
      !unified &&
      selectedRef.current &&
      !list.conversations.some((v) => v.id === selectedRef.current)
    ) {
      setSelected(list.conversations.find((v) => !v.archivedAt)?.id || '');
    }
    const result: Record<string, Catalogue> = Object.fromEntries(
      Object.entries(catalogueRef.current).filter(([id]) => c.connections.some((v) => v.id === id)),
    );
    const publish = () => {
      if (directoryRead.current !== read) return;
      catalogueRef.current = { ...result };
      setCatalogues({ ...result });
      setAPICache(
        settings,
        dshDirectoryPath,
        dshDirectorySnapshot({ connections: c.connections, catalogues: result }),
      );
    };
    publish();
    await Promise.all(
      c.connections
        .filter((v) => v.host)
        .map(async (v) => {
          try {
            result[v.id] = await api<Catalogue>(
              settings,
              remoteBase + `/connections/${v.id}/catalogue`,
              undefined,
              undefined,
              false,
              { fresh: true },
            );
            publish();
          } catch (e) {
            if ([401, 403, 404].includes((e as Error & { status?: number }).status || 0)) {
              delete result[v.id];
              publish();
            }
            /* Existing imported history remains visible offline. */
          }
        }),
    );
  }
  useEffect(() => {
    let live = true;
    void (async () => {
      await warmResourceCache(settings);
      if (!live) return;
      const saved = peekAPI<{
        connections: RemoteConnection[];
        catalogues: Record<string, Catalogue>;
      }>(settings, dshDirectoryPath);
      if (saved) {
        const seed = dshDirectorySnapshot(saved);
        setConnections(seed.connections as RemoteConnection[]);
        catalogueRef.current = seed.catalogues as Record<string, Catalogue>;
        setCatalogues(seed.catalogues as Record<string, Catalogue>);
      }
      await refresh();
    })().catch((e) => {
      if (live) setError(e.message);
    });
    return () => {
      live = false;
      directoryRead.current++;
    };
  }, [settings]);
  async function task(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function open(connectionId: string, workspaceId: string, sessionId?: string) {
    const existing = conversations.find(
      (c) => c.connectionId === connectionId && c.sessionId === sessionId,
    );
    if (existing) {
      setSelected(existing.id);
      unified?.select({ origin: 'remote', nativeId: existing.id });
      setPanel(null);
      return;
    }
    await task(async () => {
      const r = await api<{ conversation: DshConversation }>(
        settings,
        remoteBase + '/conversations',
        { id: crypto.randomUUID(), connectionId, workspaceId, ...(sessionId ? { sessionId } : {}) },
      );
      setSelected(r.conversation.id);
      unified?.select({ origin: 'remote', nativeId: r.conversation.id });
      void unified?.refresh();
      setConversation(r.conversation);
      setPanel(null);
      setConversations((old) => [r.conversation, ...old.filter((c) => c.id !== r.conversation.id)]);
    });
  }
  useEffect(() => {
    if (unified) setSelected(unified.selected?.origin === 'remote' ? unified.selected.nativeId : '');
  }, [!!unified, unified?.selected?.origin, unified?.selected?.nativeId]);
  useEffect(() => {
    if (!selected) {
      setConversation(null);
      return;
    }
    let live = true,
      timer: ReturnType<typeof setTimeout>;
    const abort = new AbortController();
    setConversation((current) => (current?.id === selected ? current : null));
    setSyncError('');
    const sync = async () => {
      const previousAction = appliedAction.current;
      try {
        const r = await api<{ conversation: DshConversation }>(
          settings,
          remoteBase + `/conversations/${selected}`,
          undefined,
          undefined,
          false,
          { fresh: true, timeout: 10000, signal: abort.signal },
        );
        if (live && previousAction === appliedAction.current) {
          setSyncError('');
          setConversation(r.conversation);
          setAPICache(settings, dshDisplayPath(selected), dshDisplaySnapshot(r.conversation));
          setConversations((old) => [r.conversation, ...old.filter((c) => c.id !== selected)]);
        }
      } catch (e) {
        if (live) {
          if ([401, 403, 404].includes((e as Error & { status?: number }).status || 0)) {
            invalidateAPI(settings, dshDisplayPath(selected), true);
            setConversation(null);
          }
          setSyncError((e as Error).message);
        }
      } finally {
        if (live) timer = setTimeout(sync, document.hidden ? 12000 : 650);
      }
    };
    void (async () => {
      await warmResourceCache(settings);
      if (!live) return;
      const saved = peekAPI(settings, dshDisplayPath(selected));
      const snapshot = dshDisplaySnapshot(saved);
      if (snapshot?.id === selected)
        setConversation((current) =>
          current?.id === selected ? current : (snapshot as DshConversation),
        );
      await sync();
    })();
    return () => {
      live = false;
      abort.abort();
      clearTimeout(timer);
    };
  }, [selected, settings]);
  const [header, setHeader] = useState<HTMLDivElement | null>(null);
  const destination = unified?.targets.find(
    (target) =>
      target.origin === 'remote' &&
      target.connectionId === conversation?.connectionId &&
      target.projectId === conversation?.projectId,
  );
  const current = connections.find((v) => v.id === conversation?.connectionId),
    catalogue = current ? catalogues[current.id] : undefined,
    projectName =
      conversation &&
      (unified?.projectName(
        destination ?? {
          origin: 'remote',
          connectionId: conversation.connectionId,
          projectId: conversation.projectId,
          projectName: catalogue?.workspaces.find((p) => p.id === conversation.projectId)?.name,
        },
      ) ||
        names[conversation.connectionId + ':' + conversation.projectId] ||
        catalogue?.workspaces.find((p) => p.id === conversation.projectId)?.name ||
        'DSH项目');
  async function patch(id: string, body: object) {
    const r = await api<{ conversation: DshConversation }>(
      settings,
      remoteBase + `/conversations/${id}`,
      body,
      'PATCH',
    );
    setConversations((old) => old.map((c) => (c.id === id ? r.conversation : c)));
    if (selectedRef.current === id) setConversation(r.conversation);
  }
  const activeChat =
    conversation?.id === selected && (unified?.selected?.nativeId ?? selected) === selected
      ? conversation
      : null;
  return (
    <>
      <DphHeader
        key={selected}
        slot={setHeader}
        title={
          unified?.conversations.find((entry) =>
            entry.segments.some(
              (segment) => segment.origin === 'remote' && segment.nativeId === selected,
            ),
          )?.title ||
          activeChat?.title ||
          '智能助手'
        }
        host={activeChat ? destination?.locationName || current?.host?.name : undefined}
        project={activeChat ? (projectName ?? undefined) : undefined}
        online={!syncError && activeChat?.connection === 'connected'}
        actions={actions}
        navigationOpen={navigationOpen}
        toggleDirectory={() => setPanel(navigationOpen ? null : 'conversations')}
        openNavigation={openNavigation}
      />
      {syncError ? (
        <p className="error" role="alert">
          DPH 会话同步失败。请核对连接与工作区授权。
          <button type="button" className="text-link" onClick={manage}>
            管理连接
          </button>
        </p>
      ) : (
        activeChat?.connection === 'reconnecting' && (
          <p className="error" role="status">
            DPH 主机连接中断。草稿会保留，恢复连接后可以继续。
            <button type="button" className="text-link" onClick={manage}>
              管理连接
            </button>
          </p>
        )
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="chat-layout pi-layout assistant-layout dsh-workspace">
        {unified ? (
          <UnifiedConversationNavigation manage={manage} />
        ) : (
          <>
            <button
              className={`project-navigation-scrim ${navigationOpen ? 'is-open' : ''}`}
              tabIndex={navigationOpen ? 0 : -1}
              aria-hidden={!navigationOpen}
              aria-label="关闭项目与对话"
              onClick={() => setPanel(null)}
            />
            <aside
              aria-label="项目与对话"
              className={`surface contact-list project-conversation-list ${navigationOpen ? 'is-open' : ''}`}
            >
              <div className="project-navigation-heading">
                <strong>项目与对话</strong>
                <button
                  className="icon-btn"
                  aria-label="收起项目与对话"
                  onClick={() => setPanel(null)}
                >
                  <X size={18} />
                </button>
              </div>
              <div className="action-row">
                <button className="secondary" onClick={manage}>
                  管理连接
                </button>
                <button
                  className="icon-btn"
                  aria-label="刷新DSH项目"
                  disabled={busy}
                  onClick={() => void task(refresh)}
                >
                  <RefreshCw size={16} />
                </button>
              </div>
              {connections
                .filter((c) => c.host)
                .map((c) => {
                  const cat = catalogues[c.id];
                  const projects =
                    cat?.workspaces ||
                    [
                      ...new Set(
                        conversations
                          .filter((v) => v.connectionId === c.id)
                          .map((v) => v.projectId),
                      ),
                    ].map((id) => ({ id, name: 'DSH项目' }));
                  return (
                    <section className="assistant-computer-projects" key={c.id}>
                      <h2>
                        {c.host!.location === 'server' ? '服务器' : '电脑'} · {c.host!.name}
                      </h2>
                      {!cat && <p className="field-help">主机暂未连接，已关联的对话仍可查看。</p>}
                      {projects.map((project) => {
                        const key = c.id + ':' + project.id,
                          title = names[key] || project.name;
                        const list = conversations
                          .filter(
                            (v) =>
                              v.connectionId === c.id &&
                              v.projectId === project.id &&
                              !!v.archivedAt === archived,
                          )
                          .sort(
                            (a, b) =>
                              Number(!!b.pinnedAt) - Number(!!a.pinnedAt) ||
                              b.updatedAt.localeCompare(a.updatedAt),
                          );
                        return (
                          <details className="project-tree" key={project.id} open>
                            <ProjectSummary
                              name={title}
                              detail={list.length || ''}
                              newConversation={() => void open(c.id, project.id)}
                              saveName={async (name) => {
                                const next = { ...names };
                                if (name) next[key] = name;
                                else delete next[key];
                                localStorage.setItem(
                                  'astral.dsh.projectNames:' + scope,
                                  JSON.stringify(next),
                                );
                                setNames(next);
                              }}
                            />
                            <div className="project-conversations">
                              <ProjectConversationList>
                                {list.map((v) => (
                                  <ConversationRow
                                    key={v.id}
                                    conversation={v}
                                    selected={selected === v.id}
                                    disabled={busy}
                                    detail={
                                      v.runState?.busy ? v.runState.label : dateLabel(v.updatedAt)
                                    }
                                    choose={() => {
                                      setSelected(v.id);
                                      setPanel(null);
                                    }}
                                    openMenu={setMenu}
                                  />
                                ))}
                              </ProjectConversationList>
                              {!archived &&
                              cat?.sessions.filter(
                                (s) =>
                                  s.workspaceIds.includes(project.id) &&
                                  !conversations.some(
                                    (v) => v.connectionId === c.id && v.sessionId === s.id,
                                  ),
                              ).length ? (
                                <details>
                                  <summary>主机上的其他对话</summary>
                                  {cat.sessions
                                    .filter(
                                      (s) =>
                                        s.workspaceIds.includes(project.id) &&
                                        !conversations.some(
                                          (v) => v.connectionId === c.id && v.sessionId === s.id,
                                        ),
                                    )
                                    .map((s) => (
                                      <button
                                        key={s.id}
                                        className="contact-choice"
                                        disabled={busy}
                                        onClick={() => void open(c.id, project.id, s.id)}
                                      >
                                        {s.title}
                                      </button>
                                    ))}
                                </details>
                              ) : null}
                            </div>
                          </details>
                        );
                      })}
                    </section>
                  );
                })}
              <button className="text-link" onClick={() => setArchived((v) => !v)}>
                {archived ? '返回最近对话' : '已归档对话'}
              </button>
            </aside>
          </>
        )}
        {activeChat ? (
          <DshChat
            header={header}
            key={selected}
            settings={settings}
            owner={owner}
            conversation={activeChat}
            manage={manage}
            update={(c) => {
              if (selectedRef.current === c.id) {
                // An older in-flight poll must not replace a newly expanded window.
                appliedAction.current++;
                setConversation(c);
                setAPICache(settings, dshDisplayPath(c.id), dshDisplaySnapshot(c));
              }
            }}
          />
        ) : (
          <div className="surface chat-panel">
            <div className="small-empty pi-welcome">
              <h2>{selected ? (syncError ? 'DPH 会话暂不可用' : '正在打开 DPH 对话') : '使用 DPH 开始对话'}</h2>
              {selected && syncError && <p role="status">当前会话不可用，已有草稿仍保留。</p>}
              {!selected && startNew && (
                <button type="button" className="primary" onClick={startNew}>新建 DPH 对话</button>
              )}
              {(!unified?.targets.length || syncError) && (
                <button type="button" className="secondary" onClick={manage}>管理 DPH 连接</button>
              )}
            </div>
          </div>
        )}
      </div>
      {menu && (
        <ConversationMenu
          anchor={menu}
          close={() => setMenu(null)}
          allowed={['pin', 'rename', 'new', 'archive']}
          action={(action, c) => {
            const v = conversations.find((v) => v.id === c.id)!;
            if (action === 'rename') setEditing(c);
            else if (action === 'new') void open(v.connectionId, v.projectId);
            else
              void task(() =>
                patch(
                  c.id,
                  action === 'pin' ? { pinned: !c.pinnedAt } : { archived: !c.archivedAt },
                ),
              );
          }}
        />
      )}
      {editing && (
        <ConversationEditor
          conversation={editing}
          kind="rename"
          running={false}
          close={() => setEditing(null)}
          submit={async (title) => {
            await patch(editing.id, { title });
          }}
        />
      )}
    </>
  );
}

type RemoteMessagesProps = {
  firstId?: string;
  hasMore: boolean;
  scroll: { current: HTMLDivElement | null };
  follow: { current: boolean };
  children: ReactNode;
};

// The history POST and the periodic GET can both deliver the expanded window
// first. Measure the old DOM immediately before React commits either result.
class RemoteMessages extends Component<RemoteMessagesProps, object, ChatPosition | null> {
  getSnapshotBeforeUpdate(previous: RemoteMessagesProps) {
    const { firstId, hasMore, scroll, follow } = this.props;
    if (
      !scroll.current ||
      follow.current ||
      !previous.firstId ||
      (previous.firstId === firstId && previous.hasMore === hasMore)
    )
      return null;
    return readChatPosition(scroll.current);
  }
  componentDidUpdate(_: RemoteMessagesProps, __: object, position: ChatPosition | null) {
    const { scroll, follow } = this.props;
    if (position && scroll.current && !follow.current)
      restoreChatPosition(scroll.current, position);
  }
  render() {
    return <div className="pi-message-content">{this.props.children}</div>;
  }
}

function DshChat({
  header,
  settings,
  owner,
  conversation: c,
  manage,
  update,
}: {
  settings: Settings;
  owner: string;
  header: HTMLDivElement | null;
  conversation: DshConversation;
  manage: () => void;
  update: (c: DshConversation) => void;
}) {
  const unified = useUnifiedConversations();
  const removedComputer = !!unified?.management.computers.some(
    (computer) =>
      computer.target.origin === 'remote' &&
      computer.target.connectionId === c.connectionId &&
      computer.removedAt,
  );
  const removedProject = !!unified?.management.projects.some(
    (p) =>
      p.target.origin === 'remote' &&
      p.target.connectionId === c.connectionId &&
      p.target.projectId === c.projectId &&
      p.removedAt,
  );
  const draftKey = `astral.dsh.draft:${settings.url}:${owner}:${c.id}`;
  type Pending = { id: string; text: string; mode: string; state: string; files?: ChatFile[] };
  const [attachments, setAttachments] = useState<ChatFile[]>(() => {
    try {
      return JSON.parse(sessionStorage.getItem(draftKey + ':files') || '[]');
    } catch {
      return [];
    }
  });
  const [uploading, setUploading] = useState(false);
  const attachmentInput = useRef<HTMLInputElement>(null),
    uploadLock = useRef(false),
    uploadAbort = useRef(new AbortController());
  const attachmentsRef = useRef(attachments);
  function saveAttachments(files: ChatFile[]) {
    attachmentsRef.current = files;
    sessionStorage.setItem(draftKey + ':files', JSON.stringify(files));
    setAttachments(files);
  }
  const pendingKey = draftKey + ':pending';
  const [pending, setPending] = useState<Pending[]>(() => {
    try {
      return JSON.parse(sessionStorage.getItem(pendingKey) || '[]');
    } catch {
      return [];
    }
  });
  const pendingRef = useRef(pending);
  const savePending = (next: Pending[]) => {
    sessionStorage.setItem(pendingKey, JSON.stringify(next));
    pendingRef.current = next;
    setPending(next);
  };
  const [input, setInput] = useState(() => sessionStorage.getItem(draftKey) || ''),
    [notice, setNotice] = useState<ComposerNoticeState | undefined>(() => {
      try {
        const saved = JSON.parse(sessionStorage.getItem(draftKey + ':notice') || 'null');
        return saved && ['share', 'selection', 'link'].includes(saved.source) &&
          typeof saved.truncated === 'boolean' ? saved : undefined;
      } catch {
        return undefined;
      }
    }),
    [historyOpened, setHistoryOpened] = useState(false),
    [findHit, setFindHit] = useState<PiMessageTarget | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [showLatest, setShowLatest] = useState(false),
    [lastAction, setLastAction] = useState<string | null>(null);
  const area = useRef<HTMLTextAreaElement>(null),
    scroll = useRef<HTMLDivElement>(null),
    follow = useRef(true),
    lock = useRef(false),
    alive = useRef(true);
  const knownAssistantIdsRef = useRef<Set<string>>(
    new Set(c.messages.filter((m) => m.role !== 'user').map((m) => m.id)),
  );
  const renderedCursor = useRef(c.cursor);
  useLayoutEffect(() => {
    renderedCursor.current = c.cursor;
  }, [c.cursor]);
  const animatedAssistantIdsRef = useRef<Set<string>>(new Set());
  const hydratedRef = useRef(c.state !== 'cached');
  const prevCachedRef = useRef(c.state === 'cached');
  if (prevCachedRef.current && c.state !== 'cached') {
    prevCachedRef.current = false;
    for (const m of c.messages) {
      if (m.role !== 'user' && !animatedAssistantIdsRef.current.has(m.id)) {
        knownAssistantIdsRef.current.add(m.id);
      }
    }
    hydratedRef.current = true;
  }
  const { messageMode, showThinking } = useAssistantPreferences();
  const control = useDshControls(settings, c.id, c.connection === 'connected');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [terminalOpen, setTerminalOpen] = useState(false),
    [skillsOpen, setSkillsOpen] = useState(false),
    [extensionsOpen, setExtensionsOpen] = useState(false),
    [extensionPlan, setExtensionPlan] = useState<string | undefined>(),
    [extensionTab, setExtensionTab] = useState<DshExtensionTab>('skills');
  function openExtensions(plan?: string, tab: DshExtensionTab = 'skills') {
    setExtensionPlan(plan);
    setExtensionTab(tab);
    setExtensionsOpen(true);
  }
  const effort = dphEffort(control.controls);
  const unavailable = removedComputer
    ? '请先重新关联电脑。'
    : removedProject
      ? '请先恢复已移除的项目。'
      : c.connection !== 'connected'
        ? '请等待主机重新连接。'
        : c.state === 'cached'
          ? '正在同步主机状态…'
          : undefined;
  const thinkingStatus =
    unavailable || (control.loading || !control.controls ? '正在核对主机设置…' : control.error);
  const settingsBlocked = unavailable || control.error || thinkingStatus || effort.problem;
  const selectEffort = (id: string) => void control.select('thinking', id);
  useEffect(() => {
    void control.reload();
  }, [c.model?.provider, c.model?.model, c.model?.reasoningEffort, c.permissions?.currentValue]);
  useEffect(() => {
    alive.current = true;
    uploadAbort.current = new AbortController();
    return () => {
      alive.current = false;
      uploadAbort.current.abort();
    };
  }, []);
  useEffect(() => {
    sessionStorage.setItem(draftKey, input);
    if (input && notice) sessionStorage.setItem(draftKey + ':notice', JSON.stringify(notice));
    else sessionStorage.removeItem(draftKey + ':notice');
  }, [draftKey, input, notice]);
  useEffect(() => {
    const seen = new Set([...c.messages.map((v) => v.rpcId), ...c.queue.map((v) => v.rpcId)]);
    const next = pendingRef.current
      .filter((v) => !seen.has(v.id))
      .map((v) => {
        const found = c.actions.find((a) => a.id === v.id);
        return found && found.state !== v.state ? { ...v, state: found.state } : v;
      });
    if (JSON.stringify(next) !== JSON.stringify(pendingRef.current)) savePending(next);
  }, [c.messages, c.queue, c.actions]);
  useLayoutEffect(() => {
    if (follow.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [c.messages, c.interactions]);
  async function upload(files: File[]) {
    if (!files.length) return;
    if (removedComputer) {
      setError('电脑连接已撤销，历史和草稿仍保留；重新关联后可继续执行。');
      return;
    }
    if (removedProject) {
      setError('项目已移除，请先在“更多 → 已移除”恢复项目。');
      return;
    }
    if (uploadLock.current || !c.appTools.available || c.connection !== 'connected') {
      setError('请连接支持星屿软件功能的DSH主机后添加附件。');
      return;
    }
    uploadLock.current = true;
    setUploading(true);
    setError('');
    try {
      if (attachmentsRef.current.length + files.length > 8) throw Error('每条消息最多8个附件。');
      // Choosing/pasting a file is explicit intent to use the file bridge.
      // Open the native chooser synchronously; enable the reversible bridge
      // after a file is selected, without losing browser user activation.
      if (!c.appTools.enabled) await perform('tools', { enabled: true });
      if (!alive.current || uploadAbort.current.signal.aborted) return;
      for (const file of files) {
        const result = await uploadChatFile(settings, c.id, file, {
          source: 'dsh',
          signal: uploadAbort.current.signal,
        });
        if (!alive.current) return;
        saveAttachments([...attachmentsRef.current, result]);
      }
    } catch (e) {
      if (alive.current) setError((e as Error).message);
    } finally {
      uploadLock.current = false;
      if (alive.current) setUploading(false);
    }
  }
  async function perform(kind: string, body: object) {
    const r = await api<{ conversation: DshConversation; operation: { state: string } }>(
      settings,
      remoteBase + `/conversations/${c.id}/${kind}`,
      body,
    );
    if (kind === 'history') {
      // A poll may have included a reply since the POST snapshot. Leave that
      // view intact. The next poll also contains the persisted older window.
      if ((r.conversation.cursor ?? -1) < (renderedCursor.current ?? -1)) return r;
      for (const m of r.conversation.messages) {
        if (m.role !== 'user' && !animatedAssistantIdsRef.current.has(m.id)) {
          knownAssistantIdsRef.current.add(m.id);
        }
      }
    }
    if (alive.current) update(r.conversation);
    return r;
  }
  async function loadEarlier() {
    if (lock.current || !c.hasMore || c.connection !== 'connected') return;
    lock.current = true;
    setBusy(true);
    setHistoryOpened(true);
    setError('');
    follow.current = false;
    try {
      await perform('history', {});
    } catch (error) {
      if (alive.current) setError((error as Error).message);
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  }
  useLayoutEffect(() => {
    if (!findHit) return;
    const element = scroll.current?.querySelector<HTMLElement>(
      `[data-message-id="${CSS.escape(findHit.id)}"]`,
    );
    if (element) {
      follow.current = false;
      element.scrollIntoView({ block: 'center', behavior: 'instant' });
    }
  }, [findHit]);
  async function send(prepared?: PreparedMessage, preparedSaved?: () => void) {
    const sendingInput = prepared?.text ?? input;
    if (removedComputer) {
      setError('电脑连接已撤销，历史和草稿仍保留；重新关联后可继续执行。');
      return;
    }
    if (removedProject) {
      setError('项目已移除，历史和草稿仍保留；请先在“更多 → 已移除”恢复项目。');
      return;
    }
    if (
      lock.current ||
      uploadLock.current ||
      (!sendingInput.trim() && !attachments.length) ||
      settingsBlocked
    )
      return;
    lock.current = true;
    setBusy(true);
    setError('');
    const text = sendingInput.trim() || '请查看这些附件。',
      files = prepared ? [] : attachmentsRef.current,
      id = prepared?.id || crypto.randomUUID();
    try {
      if (pendingRef.current.length >= 50) throw Error('待核对消息较多，请先查看主机进度。');
      // Validate before consuming the draft or creating a pending delivery row.
      parseDshPrompt({ id, text, mode: messageMode, attachments: files.map((file) => file.id) });
      savePending([
        ...pendingRef.current,
        { id, text, mode: messageMode, state: 'sending', files },
      ]);
    } catch (e) {
      lock.current = false;
      setBusy(false);
      setError((e as Error).message);
      return;
    }
    setLastAction(id);
    setInput('');
    setNotice(undefined);
    saveAttachments([]);
    follow.current = true;
    try {
      preparedSaved?.();
    } catch {
      // Local cleanup cannot cancel a persisted submission.
    }
    try {
      const result = await perform('prompt', {
        id,
        text,
        mode: messageMode,
        attachments: files.map((f) => f.id),
      });
      if (alive.current)
        savePending(
          pendingRef.current.map((v) =>
            v.id === id ? { ...v, state: result.operation.state } : v,
          ),
        );
    } catch (e) {
      const failure = dshPromptFailure(e);
      if (alive.current)
        savePending(
          pendingRef.current.map((v) => (v.id === id ? { ...v, state: failure.state } : v)),
        );
      if (alive.current) setError(failure.message);
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  }
  usePreparedConversation({
    origin: 'remote',
    nativeId: c.id,
    ready:
      c.connection === 'connected' &&
      c.state !== 'cached' &&
      !removedComputer &&
      !removedProject &&
      !uploading &&
      !busy &&
      (!!control.controls || !!control.error) &&
      !control.loading,
    draftOnly: !!settingsBlocked,
    restoreDraft: (text, source) => {
      setInput(text);
      setNotice(source);
    },
    send,
  });
  async function stop() {
    if (lock.current || c.stopPending) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      await perform('stop', { id: crypto.randomUUID() });
    } catch {
      if (alive.current)
        setError(
          c.connection === 'connected'
            ? '停止结果待主机确认，请恢复连接后查看。'
            : 'DSH主机连接已中断，停止请求尚未提交。恢复连接后重试。',
        );
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  }
  const latest = lastAction && c.actions.find((v) => v.id === lastAction);
  const displayedRequestIds = new Set([
    ...c.messages.map((v) => v.rpcId),
    ...c.queue.map((v) => v.rpcId),
  ]);
  let runKey = c.actions.at(-1)?.id || c.id;
  if (c.runState.busy) {
    for (let i = c.messages.length - 1; i >= 0; i--) {
      const turn = c.messages[i];
      if (turn.role === 'user') {
        runKey = turn.rpcId || turn.id;
        break;
      }
    }
  }
  const unresolvedPending = pending.filter((v) => !displayedRequestIds.has(v.id));
  return (
    <div className="surface chat-panel" data-assistance-source={`remote:${c.id}`}>
      {(removedComputer || removedProject) && (
        <p className="pi-archived-banner" role="status">
          {removedComputer
            ? '电脑连接已撤销，历史和草稿仍保留；重新关联后可继续执行。'
            : '项目已移除，历史和草稿仍保留。请在“更多 → 已移除”恢复项目后继续发送。'}
        </p>
      )}
      {header &&
        createPortal(
          <>
            <PiMessageFind
              entries={c.messages
                .filter((message) => message.role === 'user' || message.role === 'assistant')
                .map((message) => ({
                  turn: {
                    id: message.id,
                    input: message.role === 'user' ? message.text : '',
                    output: message.role === 'assistant' ? message.text : '',
                  },
                }))}
              loading={c.state === 'cached'}
              unavailable={c.connection !== 'connected'}
              historyBefore={c.hasMore ? 1 : null}
              readingOlder={busy}
              readOlder={() => void loadEarlier()}
              active={findHit}
              locate={setFindHit}
            />
            <button
              type="button"
              aria-label="对话设置"
              aria-haspopup="dialog"
              aria-expanded={settingsOpen}
              onClick={() => {
                setSettingsOpen(true);
                void control.reload();
              }}
            >
              <Settings2 size={17} />
              <span>设置</span>
            </button>
          </>,
          header,
        )}
      {settingsOpen && (
        <DphSheet title="对话设置" close={() => setSettingsOpen(false)}>
          <div className="dsh-chat-settings">
            <p className="field-help">执行内核 · DPH</p>
            <DphEffortPicker effort={effort} status={thinkingStatus} setEffort={selectEffort} />
            {control.controls?.permissions || control.controls?.permissionOptions?.length ? (
              <DshPermissions
                controls={control.controls}
                disabled={!!thinkingStatus || c.connection !== 'connected'}
                select={(v) => void control.select('permission', v)}
              />
            ) : (
              control.controls && <p className="field-help">主机未提供可调整的权限。</p>
            )}
            <div className="dsh-workbench-actions">
              <button
                type="button"
                className="secondary"
                disabled={control.loading || c.connection !== 'connected'}
                onClick={() => void control.reload()}
              >
                <RefreshCw size={14} />
                刷新主机设置
              </button>
              {!!control.controls?.skills?.length && (
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    setSettingsOpen(false);
                    setSkillsOpen(true);
                  }}
                >
                  技能
                </button>
              )}
              <button
                type="button"
                className="secondary"
                disabled={c.connection !== 'connected'}
                onClick={() => {
                  setSettingsOpen(false);
                  openExtensions();
                }}
              >
                扩展管理
              </button>
              <button
                type="button"
                className="secondary"
                disabled={c.connection !== 'connected'}
                onClick={() => {
                  setSettingsOpen(false);
                  openExtensions(undefined, 'mcps');
                }}
              >
                配置 MCP
              </button>
              {control.controls?.terminal && (
                <button
                  type="button"
                  className="secondary"
                  disabled={c.connection !== 'connected'}
                  onClick={() => {
                    setSettingsOpen(false);
                    setTerminalOpen(true);
                  }}
                >
                  终端
                </button>
              )}
            </div>
            {control.error && (
              <p className="error" role="alert">
                {control.error}
              </p>
            )}
            <label>
              <input
                type="checkbox"
                checked={c.appTools.enabled}
                disabled={busy || !c.appTools.available || c.connection !== 'connected'}
                onChange={(e) => {
                  setBusy(true);
                  setError('');
                  void perform('tools', { enabled: e.target.checked })
                    .catch((e) => setError(e.message))
                    .finally(() => {
                      if (alive.current) setBusy(false);
                    });
                }}
              />
              在此对话使用星屿软件功能
            </label>
            <p className="field-help">
              {c.appTools.available
                ? '新对话默认开启，并记住此项目的选择。新消息可使用附件、文件交付，以及当前账号的邮件、联系人、学习和记忆。指定主机需安装星屿工具插件；发送邮件或消息时在这里确认。关闭后撤销正在使用的工具授权。'
                : '服务器尚未配置软件工具入口。'}
            </p>
          </div>
        </DphSheet>
      )}
        <div className="pi-message-area" data-conversation-swipe>
          <div
            className="message-scroll pi-messages"
            role="region"
            aria-label="对话消息"
            tabIndex={0}
            ref={scroll}
            onScroll={() => {
              const node = scroll.current!;
              follow.current = node.scrollHeight - node.clientHeight - node.scrollTop < 48;
              setShowLatest(!follow.current);
            }}
          >
            <RemoteMessages
              firstId={c.messages[0]?.id}
              hasMore={c.hasMore}
              scroll={scroll}
              follow={follow}
            >
              <ConversationSegmentHistory settings={settings} origin="remote" nativeId={c.id} manage={manage} />
              {c.hasMore ? (
                <button
                  className="load-history text-link"
                  disabled={busy || c.connection !== 'connected'}
                  onClick={() => void loadEarlier()}
                >
                  加载更早对话 · 不影响模型上下文
                </button>
              ) : (
                historyOpened && (
                  <span className="load-history" role="status">
                    已到最早消息
                  </span>
                )
              )}
              {c.messages.map((m) => {
                if (m.role === 'user') {
                  return (
                    <AssistantUserMessage
                      key={m.id}
                      messageId={m.id}
                      input={m.text}
                      at={new Date(m.time).toISOString()}
                      settings={settings}
                      conversation={c.id}
                      files={c.inputs?.[m.rpcId || ''] || []}
                    />
                  );
                }
                if (!hydratedRef.current) knownAssistantIdsRef.current.add(m.id);
                const hasVisibleContent = Boolean(
                  m.text.trim() || (showThinking && m.thinking?.trim()),
                );
                const isNewAssistant =
                  (hydratedRef.current &&
                    hasVisibleContent &&
                    !knownAssistantIdsRef.current.has(m.id)) ||
                  animatedAssistantIdsRef.current.has(m.id);
                if (isNewAssistant) animatedAssistantIdsRef.current.add(m.id);
                return (
                  <div
                    key={m.id}
                    data-message-id={m.id}
                    className={isNewAssistant ? 'dsh-turn is-new' : 'dsh-turn'}
                  >
                    <DshMessage message={m} showThinking={showThinking} />
                  </div>
                );
              })}
              <ToolLog
                tools={(c.state === 'cached' ? [] : c.tools).map((t) => ({
                  ...t,
                  path: '.',
                  command: t.name === 'bash' ? t.arguments : undefined,
                }))}
              />
              {!!c.artifacts?.length && (
                <section aria-label="DSH交付文件">
                  <ChatFiles
                    files={c.artifacts.map((a) => a.file)}
                    settings={settings}
                    conversation={c.id}
                  />
                </section>
              )}
              {c.state === 'cached' ? (
                <p className="field-help" role="status">
                  正在同步最新状态…
                </p>
              ) : c.status === 'done' && !c.messages.length && !c.stopPending && !c.runState.busy ? null : (
                <RunSummary
                  backend="dsh"
                  status={c.status}
                  phase={c.phase}
                  stopPending={c.stopPending}
                  uiRequests={c.uiRequests}
                  connection={c.connection}
                />
              )}
              {c.error && <p className="error">{c.error}</p>}
              {c.interactions.map((item) => (
                <DshInteraction
                  key={item.id}
                  item={item}
                  blocked={c.actions.some(
                    (v) =>
                      v.kind === 'respond' &&
                      v.reference === item.id &&
                      ['sending', 'unknown', 'accepted', 'observed'].includes(v.state),
                  )}
                  reply={(response) =>
                    perform('respond', {
                      id: crypto.randomUUID(),
                      interactionId: item.id,
                      response,
                    }).then(() => {})
                  }
                />
              ))}
              <DshExtensionRequests
                settings={settings}
                id={c.id}
                connected={c.connection === 'connected'}
                idle={!c.runState.busy}
                open={openExtensions}
              />
              {c.appTools.tasks.map((task) => (
                <AppFunctionRequests
                  key={task.id}
                  settings={settings}
                  taskId={task.id}
                  active={task.state !== 'binding'}
                />
              ))}
            </RemoteMessages>
          </div>
          {showLatest && (
            <JumpToLatest
              onClick={() => {
                follow.current = true;
                scroll.current?.scrollTo({ top: scroll.current.scrollHeight });
                setShowLatest(false);
              }}
            />
          )}
        </div>
        {c.queue.length > 0 && (
          <details className="dsh-pending-messages">
            <summary>待处理补充 · {c.queue.length}</summary>
            {c.queue.map((v) => (
              <p key={v.id}>{v.text}</p>
            ))}
          </details>
        )}
        {latest && ['unknown', 'sending'].includes(latest.state) && (
          <p className="field-help">上一条消息结果待核对，系统不会自动重发。</p>
        )}
        {unresolvedPending.length > 0 && (
          <details className="dsh-pending-messages">
            <summary>尚未出现在主机记录中 · {unresolvedPending.length}</summary>
            {unresolvedPending.map((v) => (
              <div key={v.id}>
                <p>{v.text}</p>
                <small>
                  {v.state === 'rejected'
                    ? '此次消息未提交'
                    : v.state === 'accepted'
                      ? '主机已接收，等待记录更新'
                      : '送达结果待核对，不会自动重发'}
                </small>
                {v.state === 'rejected' && (
                  <button
                    className="text-link"
                    onClick={() => {
                      setInput((old) => v.text + (old ? '\n\n' + old : ''));
                      saveAttachments(
                        [
                          ...new Map(
                            [...attachmentsRef.current, ...(v.files || [])].map((f) => [f.id, f]),
                          ).values(),
                        ].slice(0, 8),
                      );
                      savePending(pendingRef.current.filter((p) => p.id !== v.id));
                    }}
                  >
                    恢复到草稿
                  </button>
                )}
              </div>
            ))}
          </details>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <input
          ref={attachmentInput}
          type="file"
          multiple
          hidden
          aria-label="选择DSH附件"
          onChange={(e) => {
            const files = [...(e.target.files || [])];
            e.target.value = '';
            void upload(files);
          }}
        />
        {uploading && (
          <p role="status" className="field-help">
            正在上传附件…
          </p>
        )}
        {notice && input && <ComposerNotice notice={notice} engine="dph" clear={() => {
          setInput('');
          setNotice(undefined);
        }} />}
        <AssistantComposer
          area={area}
          history={scroll}
          value={input}
          onValue={(text) => {
            setInput(text);
            if (!text) setNotice(undefined);
          }}
          send={send}
          upload={upload}
          attributes={{
            'aria-label': '发送给DSH的消息',
            rows: 1,
            placeholder: c.runState.busy ? '继续补充…' : '发送消息…',
            // Preserve pasted text; report an over-limit draft before sending
            // instead of silently truncating it through the shared 8000 limit.
            maxLength: undefined,
          }}
          header={
            <ChatFiles
              files={attachments}
              settings={settings}
              conversation={c.id}
              remove={(id) => {
                if (uploadLock.current || lock.current) return;
                void api(
                  settings,
                  remoteBase + `/conversations/${c.id}/files/${id}`,
                  undefined,
                  'DELETE',
                )
                  .then(() => {
                    if (alive.current)
                      saveAttachments(attachmentsRef.current.filter((f) => f.id !== id));
                  })
                  .catch((e) => setError(e.message));
              }}
            />
          }
        >
        <DphComposerActions
          scope={c.id}
          effort={effort}
          status={thinkingStatus}
          error={control.error}
          refresh={!unavailable && !control.loading ? () => void control.reload() : undefined}
          setEffort={selectEffort}
          insertVoice={(v) => setInput((old) => old + v)}
          terminal={
            !unavailable && control.controls?.terminal ? () => setTerminalOpen(true) : undefined
          }
          attach={
            !unavailable && !busy && !uploading && c.appTools.available
              ? () => attachmentInput.current?.click()
              : undefined
          }
          skills={
            !unavailable && control.controls?.skills?.length ? () => setSkillsOpen(true) : undefined
          }
          working={c.runState.busy}
          hasContent={!!input.trim() || !!attachments.length}
          stop={() => void stop()}
          stopPending={busy || c.stopPending || !!unavailable}
          runKey={runKey}
          blocked={settingsBlocked || (busy || uploading ? '正在处理，请稍候。' : undefined)}
          sendLabel={messageMode === 'steer' ? '补充' : '排队'}
        />
        </AssistantComposer>
        {skillsOpen && (
          <DshSkills
            skills={control.controls?.skills ?? null}
            refresh={() => void control.reload()}
            loading={control.loading}
            close={() => setSkillsOpen(false)}
            choose={(name) => {
              setInput((old) => '/' + name + (old ? ' ' + old : ' '));
              setSkillsOpen(false);
              area.current?.focus();
            }}
          />
        )}
        {extensionsOpen && (
          <DshExtensions
            settings={settings}
            owner={owner}
            id={c.id}
            close={() => setExtensionsOpen(false)}
            initialPlan={extensionPlan}
            initialTab={extensionTab}
            idle={!c.runState.busy}
            updated={() => void control.reload()}
          />
        )}
        {terminalOpen && (
          <div
            className="assistant-modal-backdrop dsh-workbench-overlay"
            onClick={(e) => {
              if (e.target === e.currentTarget) setTerminalOpen(false);
            }}
          >
            <section
              className="assistant-modal dsh-terminal-dialog"
              role="dialog"
              aria-modal="true"
              aria-label="DSH工作区终端"
            >
              <Suspense fallback={<p>正在打开终端…</p>}>
                <Terminal
                  settings={settings}
                  conversation={c.id}
                  close={() => setTerminalOpen(false)}
                />
              </Suspense>
            </section>
          </div>
        )}
    </div>
  );
}

function DshInteraction({
  item,
  reply,
  blocked,
}: {
  item: Interaction;
  reply: (response: object) => Promise<void>;
  blocked: boolean;
}) {
  const [answers, setAnswers] = useState<Record<string, { selected: string[]; custom: string }>>(
      {},
    ),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [sent, setSent] = useState(false);
  const locked = busy || sent || blocked || !item.answerable;
  async function send(response: object) {
    if (locked) return;
    setBusy(true);
    setError('');
    try {
      await reply(response);
      setSent(true);
    } catch (e) {
      setError((e as Error).message + '；请刷新核对问题状态，答复不会自动重发。');
      setSent(true);
    } finally {
      setBusy(false);
    }
  }
  const tone = item.kind === 'approval' ? 'warning' : 'info';
  return (
    <form
      className="plugin-request ui-page-enter"
      data-tone={tone}
      onSubmit={(e) => {
        e.preventDefault();
        if (item.kind === 'question')
          void send({
            answers: item.questions!.map((q) => ({
              id: q.id,
              selected: answers[q.id]?.selected || [],
              ...(answers[q.id]?.custom ? { custom: answers[q.id].custom } : {}),
            })),
          });
      }}
    >
      <strong>
        {item.kind === 'approval' ? `允许本次执行 ${item.toolName}？` : 'DSH需要你的回复'}
      </strong>
      {item.reason && <p>{item.reason}</p>}
      {item.questions?.map((q) => (
        <fieldset key={q.id} disabled={locked}>
          <legend>{q.question}</legend>
          {q.detail && <p>{q.detail}</p>}
          <div className="question-options">
            {q.options?.map((option) => (
              <button
                type="button"
                key={option.label}
                aria-pressed={answers[q.id]?.selected.includes(option.label) || false}
                onClick={() =>
                  setAnswers((old) => {
                    const current = old[q.id]?.selected || [],
                      selected = q.multiSelect
                        ? current.includes(option.label)
                          ? current.filter((v) => v !== option.label)
                          : [...current, option.label]
                        : [option.label];
                    return {
                      ...old,
                      [q.id]: { selected, custom: q.multiSelect ? old[q.id]?.custom || '' : '' },
                    };
                  })
                }
              >
                <b>{option.label}</b>
                {option.description && <small>{option.description}</small>}
              </button>
            ))}
          </div>
          {q.intent?.kind !== 'approval' && (
            <label className="question-other-answer">
              其他答案
              <input
                className="standard-input"
                maxLength={4000}
                value={answers[q.id]?.custom || ''}
                onChange={(e) =>
                  setAnswers((old) => ({
                    ...old,
                    [q.id]: {
                      selected: q.multiSelect ? old[q.id]?.selected || [] : [],
                      custom: e.target.value,
                    },
                  }))
                }
              />
            </label>
          )}
        </fieldset>
      ))}
      {!item.answerable && <p className="field-help">正在核对主机问题状态，原答复窗口已不可用。</p>}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="plugin-request-actions">
        {item.kind === 'approval' ? (
          <>
            <button
              type="button"
              className="secondary"
              disabled={locked}
              onClick={() => void send({ allowed: false })}
            >
              拒绝
            </button>
            <button
              type="button"
              className="primary"
              disabled={locked}
              onClick={() => void send({ allowed: true })}
            >
              允许本次
            </button>
          </>
        ) : (
          <button
            className="primary"
            disabled={
              locked ||
              item.questions!.some(
                (q) => !answers[q.id]?.selected.length && !answers[q.id]?.custom.trim(),
              )
            }
          >
            {sent ? '已提交，等待主机确认' : '回答并继续'}
          </button>
        )}
      </div>
    </form>
  );
}

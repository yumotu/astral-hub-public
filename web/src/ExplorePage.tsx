import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
  type RefObject,
} from 'react';
import { FileText, KeyRound, Layers3, Orbit, Palette, Plus, Trees, X } from 'lucide-react';
import { useBackLayer } from './back-navigation';
import { ExploreCardStage } from './explore/ExploreCardStage';
import { ExploreTreeRail, type RailTab } from './explore/ExploreTreeRail';
import {
  displayTitle,
  MAX_QUESTION_LENGTH,
  MAX_SOURCE_LENGTH,
  type Conversation,
  type CreateConversation,
  type ExploreByok,
  type ExploreQuote,
  type ExploreSnapshot,
  type FeynmanModalProps,
  type FeynmanResult,
  type Highlight,
  type MindNode,
  type MindUniverseCanvasProps,
} from './explore/explore-types';
import type { Settings } from './types';
import './explore.css';

export type ExplorePageProps = {
  settings: Settings;
  scope: string;
  connected?: boolean;
  onTheme: () => void;
  themeLabel: string;
  UniverseComponent?: ComponentType<MindUniverseCanvasProps>;
  FeynmanComponent?: ComponentType<FeynmanModalProps>;
};

type DialogName = 'import' | 'model' | 'rename' | 'delete';
type Panel = { name: DialogName; card?: Conversation };
type ActiveSelection = { id: string; focus?: 'composer' | 'reading' };
type ImportDraft = { title: string; text: string; divergent: boolean };
type RequestOptions = {
  method?: 'POST' | 'PATCH' | 'DELETE';
  body?: object;
  key?: string;
  model?: boolean;
};

const EMPTY: ExploreSnapshot = { conversations: [], highlights: [], mindNodes: [] };
const EMPTY_IMPORT: ImportDraft = { title: '', text: '', divergent: false };
const EMPTY_BYOK: ExploreByok = { baseUrl: '', apiKey: '', model: '' };
const DIALOG_LABELS: Record<DialogName, string> = {
  import: '导入文献',
  model: '探索模型',
  rename: '重命名卡片',
  delete: '删除卡片',
};

function errorText(error: unknown) {
  return error instanceof Error ? error.message : '请求失败，请检查连接后重试。';
}

async function request<T>(
  settings: Settings,
  path: string,
  signal: AbortSignal,
  options: RequestOptions = {},
): Promise<T> {
  if (!settings.sessionToken) throw new Error('请登录星屿账号后使用探索。');
  const server = new URL(settings.url || window.location.origin);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(server.hostname);
  if (
    (server.protocol !== 'https:' && !(loopback && server.protocol === 'http:')) ||
    server.username ||
    server.password ||
    server.pathname !== '/' ||
    server.search ||
    server.hash
  ) {
    throw new Error('请在连接设置中填写有效的星屿服务器根地址。');
  }

  const timeout = AbortSignal.timeout(options.model ? 125_000 : 25_000);
  const byok =
    options.body && 'byok' in options.body
      ? (options.body.byok as ExploreByok | undefined)
      : undefined;
  let response: Response;
  let data: T & { error?: unknown };
  try {
    response = await fetch(new URL(`/api/explore${path}`, server), {
      method: options.method ?? 'GET',
      headers: {
        Authorization: `Bearer ${settings.sessionToken}`,
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.key ? { 'Idempotency-Key': options.key } : {}),
      },
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.any([signal, timeout]),
    });
    data = await response.json();
  } catch (error) {
    signal.throwIfAborted();
    if (timeout.aborted) throw new Error('服务器响应超时。请刷新探索确认结果，输入已保留。');
    if (error instanceof SyntaxError) throw new Error('服务器未返回可读取的探索数据。');
    throw new Error('无法连接星屿服务器，请检查连接后重试。');
  }
  signal.throwIfAborted();
  if (response.status === 401) throw new Error('登录已失效，请重新登录星屿账号。');
  if (!response.ok) {
    const message = typeof data?.error === 'string' ? data.error : '服务器未能完成本次操作。';
    throw new Error(byok?.apiKey ? message.replaceAll(byok.apiKey, '[已隐藏]') : message);
  }
  return data;
}

function replaceById<T extends { id: string }>(items: T[], next: T) {
  const exists = items.some((item) => item.id === next.id);
  return exists ? items.map((item) => (item.id === next.id ? next : item)) : [...items, next];
}

function useMobileRail() {
  const query = '(max-width: 860px)';
  const [small, setSmall] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const media = window.matchMedia(query);
    const update = () => setSmall(media.matches);
    media.addEventListener('change', update);
    update();
    return () => media.removeEventListener('change', update);
  }, []);
  return small;
}

function ExploreOverlay({
  title,
  id,
  drawer,
  onClose,
  initialFocus,
  children,
}: {
  title: string;
  id?: string;
  drawer?: boolean;
  onClose: () => void;
  initialFocus?: RefObject<HTMLElement | null>;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const dismiss = useRef<HTMLButtonElement>(null);
  const pointerStartedOutside = useRef(false);

  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    (initialFocus?.current ?? dismiss.current)?.focus({ preventScroll: true });
    return () => element.close();
  }, [initialFocus]);

  return (
    <dialog
      ref={dialog}
      id={id}
      className={drawer ? 'explore-overlay explore-drawer rail-scrim' : 'explore-overlay'}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onPointerDown={(event) => {
        pointerStartedOutside.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        if (pointerStartedOutside.current && event.target === event.currentTarget) onClose();
        pointerStartedOutside.current = false;
      }}
    >
      {drawer ? (
        children
      ) : (
        <div className="explore-dialog-inner">
          <div className="explore-dialog-heading">
            <h2>{title}</h2>
            <button
              ref={dismiss}
              type="button"
              className="explore-icon"
              aria-label="关闭弹窗"
              onClick={onClose}
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>
          {children}
        </div>
      )}
    </dialog>
  );
}

type ModelAttempt = { value: string; byok: ExploreByok | null; id: string };

function ExploreSession({
  settings,
  onTheme,
  themeLabel,
  UniverseComponent,
  FeynmanComponent,
}: ExplorePageProps) {
  const [snapshot, setSnapshot] = useState(EMPTY);
  const [selection, setSelection] = useState<ActiveSelection>();
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [composeErrors, setComposeErrors] = useState<Record<string, string>>({});
  const [recentAnchors, setRecentAnchors] = useState<Record<string, string[]>>({});
  const [loading, setLoading] = useState(!!settings.sessionToken);
  const [loadError, setLoadError] = useState('');
  const [operationError, setOperationError] = useState('');
  const [notice, setNotice] = useState('');
  const [inflight, setInflight] = useState<string>();
  const [railTab, setRailTab] = useState<RailTab>('tree');
  const [drawer, setDrawer] = useState(false);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [panelError, setPanelError] = useState('');
  const [importDraft, setImportDraft] = useState(EMPTY_IMPORT);
  const [renameDraft, setRenameDraft] = useState('');
  const [byok, setByok] = useState<ExploreByok | null>(null);
  const [modelDraft, setModelDraft] = useState(EMPTY_BYOK);
  const [useCustomModel, setUseCustomModel] = useState(false);
  const [universe, setUniverse] = useState(false);
  const [litNode, setLitNode] = useState<string>();
  const [feynman, setFeynman] = useState<Highlight>();
  const sessionRef = useRef<AbortController | null>(null);
  const busyRef = useRef<symbol | null>(null);
  const selectedRef = useRef<string | undefined>(undefined);
  const attempts = useRef(new Map<string, ModelAttempt>());
  const returnFocus = useRef<HTMLElement | null>(null);
  const drawerToggle = useRef<HTMLButtonElement>(null);
  const drawerFocus = useRef<HTMLButtonElement>(null);
  const headerFocus = useRef<HTMLButtonElement>(null);
  const initialField = useRef<HTMLInputElement>(null);
  const small = useMobileRail();

  const auth = !!settings.sessionToken;
  const active =
    snapshot.conversations.find((conversation) => conversation.id === selection?.id) ??
    snapshot.conversations[0];
  const draft = active ? (drafts[active.id] ?? '') : '';
  const busy = loading || !!inflight || !auth;
  const backgroundChat =
    inflight?.startsWith('chat:') && inflight !== `chat:${active?.id}`
      ? snapshot.conversations.find(({ id }) => id === inflight.slice(5))
      : undefined;

  function activate(id: string, focus: ActiveSelection['focus'] = 'reading') {
    selectedRef.current = id;
    setSelection({ id, focus });
  }

  const refresh = useCallback(async (serverSettings: Settings, signal: AbortSignal) => {
    setLoading(true);
    setLoadError('');
    try {
      const fresh = await request<ExploreSnapshot>(serverSettings, '', signal);
      if (signal.aborted) return;
      setSnapshot(fresh);
      if (!fresh.conversations.some(({ id }) => id === selectedRef.current)) {
        selectedRef.current = fresh.conversations[0]?.id;
        setSelection(selectedRef.current ? { id: selectedRef.current } : undefined);
      }
    } catch (error) {
      if (!signal.aborted) setLoadError(errorText(error));
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, []);

  useLayoutEffect(() => {
    const controller = new AbortController();
    sessionRef.current = controller;
    return () => controller.abort();
  }, []);
  useEffect(() => {
    const signal = sessionRef.current?.signal;
    if (auth && signal) void refresh(settings, signal);
    // Account and server identity remount ExploreSession.
  }, [auth, refresh]);
  useEffect(() => {
    if (!small) setDrawer(false);
  }, [small]);

  function rememberFocus(preferred?: HTMLElement | null) {
    returnFocus.current =
      preferred ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
  }
  function restoreFocus(preferred = returnFocus.current) {
    requestAnimationFrame(() => {
      if (sessionRef.current?.signal.aborted) return;
      if (preferred?.isConnected && preferred.getClientRects().length)
        preferred.focus({ preventScroll: true });
      else headerFocus.current?.focus({ preventScroll: true });
    });
  }

  function closeDrawer(restore = true) {
    setDrawer(false);
    if (restore) restoreFocus(drawerToggle.current);
  }
  function closePanel() {
    setPanel(null);
    setPanelError('');
    setModelDraft(EMPTY_BYOK);
    restoreFocus();
  }
  function closeUniverse() {
    setUniverse(false);
    restoreFocus();
  }
  function closeFeynman() {
    setFeynman(undefined);
    restoreFocus();
    // A cancelled read can still have reached the server. Reconcile by an
    // explicit snapshot when there is no pending request from this modal.
    if (!busyRef.current && sessionRef.current) void refresh(settings, sessionRef.current.signal);
  }
  useBackLayer(small && drawer, () => closeDrawer(), 82);
  useBackLayer(!!panel, closePanel, 95);

  const run = useCallback(
    async <T,>(
      name: string,
      action: (signal: AbortSignal) => Promise<T>,
      extraSignal?: AbortSignal,
    ): Promise<T> => {
      const session = sessionRef.current?.signal;
      if (!session || session.aborted || extraSignal?.aborted)
        throw new DOMException('请求已取消。', 'AbortError');
      if (busyRef.current) throw new Error('上一项操作正在进行，请稍候。');
      const key = Symbol(name);
      const signal = extraSignal ? AbortSignal.any([session, extraSignal]) : session;
      busyRef.current = key;
      setInflight(name);
      setOperationError('');
      setNotice('');
      try {
        const result = await action(signal);
        signal.throwIfAborted();
        return result;
      } finally {
        if (busyRef.current === key) {
          busyRef.current = null;
          if (!session.aborted) setInflight(undefined);
        }
      }
    },
    [],
  );

  function writeConversation(conversation: Conversation) {
    setSnapshot((current) => ({
      ...current,
      conversations: replaceById(current.conversations, conversation),
    }));
  }
  function writeHighlight(highlight: Highlight) {
    setSnapshot((current) => ({
      ...current,
      highlights: replaceById(current.highlights, highlight),
    }));
  }
  function setDraft(id: string, value: string) {
    setDrafts((current) => ({ ...current, [id]: value }));
    setComposeErrors((current) => ({ ...current, [id]: '' }));
  }
  function attemptKey(target: string, value: string) {
    const previous = attempts.current.get(target);
    if (previous?.value === value && previous.byok === byok) return previous.id;
    const id = crypto.randomUUID();
    attempts.current.set(target, { value, byok, id });
    return id;
  }
  function setPageError(error: unknown) {
    if (
      !sessionRef.current?.signal.aborted &&
      !(error instanceof DOMException && error.name === 'AbortError')
    ) {
      setOperationError(errorText(error));
    }
  }

  async function send(conversation: Conversation, text: string) {
    if (!text.trim() || text.length > MAX_QUESTION_LENGTH) return;
    const target = `chat:${conversation.id}`;
    try {
      const result = await run(target, (signal) =>
        request<{ conversation: Conversation; anchorIds: string[] }>(settings, '/chat', signal, {
          method: 'POST',
          body: { conversationId: conversation.id, text, ...(byok ? { byok } : {}) },
          key: attemptKey(target, text),
          model: true,
        }),
      );
      if (sessionRef.current?.signal.aborted) return;
      attempts.current.delete(target);
      writeConversation(result.conversation);
      setRecentAnchors((current) => ({ ...current, [conversation.id]: result.anchorIds }));
      setDrafts((current) =>
        current[conversation.id] === text ? { ...current, [conversation.id]: '' } : current,
      );
      setComposeErrors((current) => ({ ...current, [conversation.id]: '' }));
    } catch (error) {
      if (!sessionRef.current?.signal.aborted)
        setComposeErrors((current) => ({ ...current, [conversation.id]: errorText(error) }));
    }
  }

  async function create(
    input: CreateConversation,
    focus: ActiveSelection['focus'],
    autoQuestion?: string,
  ) {
    if (
      (input.anchor?.length ?? 0) > MAX_SOURCE_LENGTH ||
      (input.importText?.length ?? 0) > MAX_SOURCE_LENGTH
    ) {
      throw new Error(
        `正文或锚点最多 ${MAX_SOURCE_LENGTH.toLocaleString()} 个字符，请缩小范围后重试。`,
      );
    }
    const previous = selectedRef.current;
    const { conversation } = await run('create', (signal) =>
      request<{ conversation: Conversation }>(settings, '/conversations', signal, {
        method: 'POST',
        body: input,
      }),
    );
    sessionRef.current?.signal.throwIfAborted();
    writeConversation(conversation);
    if (selectedRef.current === previous) {
      activate(conversation.id, focus);
      setRailTab('tree');
    }
    if (autoQuestion) {
      setDraft(conversation.id, autoQuestion);
      void send(conversation, autoQuestion);
    }
    return conversation;
  }

  function newRoot() {
    void create({ relation: 'root', title: '新探索' }, 'composer').catch(setPageError);
  }

  function applyQuote(action: 'child' | 'divergent' | 'highlight', quote: ExploreQuote) {
    if (!active || !quote.text.trim() || busy) return;
    if (quote.text.length > MAX_SOURCE_LENGTH) {
      setOperationError(
        `选区超过 ${MAX_SOURCE_LENGTH.toLocaleString()} 个字符。请缩小范围后再操作。`,
      );
      return;
    }
    if (action === 'highlight') {
      const existing = snapshot.highlights.find(
        (item) =>
          item.conversationId === active.id &&
          item.messageId === (quote.messageId ?? null) &&
          item.quote === quote.text,
      );
      const save = existing
        ? Promise.resolve({ highlight: existing })
        : run('highlight', (signal) =>
            request<{ highlight: Highlight }>(settings, '/highlights', signal, {
              method: 'POST',
              body: { conversationId: active.id, messageId: quote.messageId, quote: quote.text },
            }),
          );
      void save
        .then(({ highlight }) => {
          if (sessionRef.current?.signal.aborted) return;
          writeHighlight(highlight);
          if (selectedRef.current === active.id) window.getSelection()?.removeAllRanges();
          setRailTab('digest');
          setNotice(existing ? '这段原文已加入待消化。' : '已加入待消化。');
        })
        .catch(setPageError);
      return;
    }
    void create(
      {
        relation: action,
        title: displayTitle(quote.text, '选区探索'),
        sourceConversationId: active.id,
        sourceMessageId: quote.messageId,
        anchor: quote.text,
      },
      'composer',
    )
      .then(() => {
        const selection = window.getSelection();
        if (!sessionRef.current?.signal.aborted && selection?.toString() === quote.text)
          selection.removeAllRanges();
      })
      .catch(setPageError);
  }

  function openTerm(quote: ExploreQuote) {
    if (!active || busy) return;
    const existing = snapshot.conversations.find(
      (conversation) =>
        conversation.relation === 'child' &&
        conversation.sourceConversationId === active.id &&
        conversation.sourceMessageId === (quote.messageId ?? null) &&
        conversation.anchor === quote.text,
    );
    if (existing) {
      activate(existing.id, 'composer');
      return;
    }
    const term = displayTitle(quote.text, '这个术语');
    void create(
      {
        relation: 'child',
        title: term,
        sourceConversationId: active.id,
        sourceMessageId: quote.messageId,
        anchor: quote.text,
      },
      'composer',
      `请解释「${term}」在这段内容中的含义，并给出一个具体例子。`,
    ).catch(setPageError);
  }

  function openPanel(name: DialogName, card?: Conversation) {
    if (busy) return;
    rememberFocus();
    setPanelError('');
    if (name === 'rename') setRenameDraft(card?.title ?? '');
    if (name === 'model') {
      setUseCustomModel(byok !== null);
      setModelDraft(
        byok ?? { ...EMPTY_BYOK, model: settings.aiMode === 'local' ? settings.model : '' },
      );
    }
    setPanel({ name, card });
  }

  async function submitPanel() {
    if (!panel || busy) return;
    setPanelError('');
    try {
      if (panel.name === 'model') {
        if (useCustomModel) {
          let url: URL;
          try {
            url = new URL(modelDraft.baseUrl.trim());
          } catch {
            throw new Error('请输入有效的 HTTPS API Base URL。');
          }
          if (
            url.protocol !== 'https:' ||
            url.username ||
            url.password ||
            url.search ||
            url.hash ||
            (url.port && url.port !== '443')
          ) {
            throw new Error('API Base URL 必须使用 HTTPS，且不能包含账号、查询参数或非标准端口。');
          }
          if (!modelDraft.apiKey.trim() || !modelDraft.model.trim())
            throw new Error('请填写 API Key 和模型名称。');
          setByok({
            baseUrl: url.href,
            apiKey: modelDraft.apiKey.trim(),
            model: modelDraft.model.trim(),
          });
        } else {
          setByok(null);
        }
        attempts.current.clear();
        setNotice(useCustomModel ? '本次探索将使用自定义模型。' : '已切回系统模型。');
        closePanel();
      } else if (panel.name === 'import') {
        if (!importDraft.text.trim()) throw new Error('请粘贴文献正文。');
        const source = importDraft.divergent && active ? active : null;
        await create(
          {
            relation: source ? 'divergent' : 'root',
            title: importDraft.title.trim() || '导入文献',
            sourceConversationId: source?.id,
            importText: importDraft.text,
          },
          'reading',
        );
        sessionRef.current?.signal.throwIfAborted();
        setImportDraft(EMPTY_IMPORT);
        setPanel(null);
      } else if (panel.card) {
        const item = panel.card;
        const url = `/conversations/${encodeURIComponent(item.id)}`;
        if (panel.name === 'rename') {
          if (!renameDraft.trim()) throw new Error('请填写卡片名称。');
          const { conversation } = await run('rename', (signal) =>
            request<{ conversation: Conversation }>(settings, url, signal, {
              method: 'PATCH',
              body: { title: renameDraft.trim() },
            }),
          );
          sessionRef.current?.signal.throwIfAborted();
          writeConversation(conversation);
          closePanel();
        } else {
          await run('delete', (signal) =>
            request<{ ok: true }>(settings, url, signal, { method: 'DELETE' }),
          );
          sessionRef.current?.signal.throwIfAborted();
          setSnapshot((current) => ({
            ...current,
            conversations: current.conversations.filter(({ id }) => id !== item.id),
            highlights: current.highlights.filter(
              ({ conversationId }) => conversationId !== item.id,
            ),
          }));
          const fallback =
            item.parentId ?? snapshot.conversations.find(({ id }) => id !== item.id)?.id;
          selectedRef.current = fallback;
          setSelection(fallback ? { id: fallback, focus: 'reading' } : undefined);
          setPanel(null);
          if (!fallback) restoreFocus(headerFocus.current);
        }
      }
    } catch (error) {
      if (!sessionRef.current?.signal.aborted) setPanelError(errorText(error));
    }
  }

  function openUniverse(nodeId?: string) {
    if (!UniverseComponent) return;
    rememberFocus(small && drawer ? drawerToggle.current : undefined);
    closeDrawer(false);
    setLitNode(nodeId);
    setUniverse(true);
  }
  function openFeynman(highlight: Highlight) {
    if (!FeynmanComponent) return;
    rememberFocus(small && drawer ? drawerToggle.current : undefined);
    closeDrawer(false);
    setFeynman(highlight);
  }
  async function verify(explanation: string, extraSignal?: AbortSignal): Promise<FeynmanResult> {
    if (!feynman) throw new Error('找不到这条待消化摘录。');
    if (!explanation.trim() || explanation.length > MAX_QUESTION_LENGTH) {
      throw new Error(`请用自己的话复述，最多 ${MAX_QUESTION_LENGTH.toLocaleString()} 个字符。`);
    }
    const target = `verify:${feynman.id}`;
    const result = await run(
      target,
      (signal) =>
        request<FeynmanResult>(settings, '/feynman-verify', signal, {
          method: 'POST',
          body: { highlightId: feynman.id, explanation, ...(byok ? { byok } : {}) },
          key: attemptKey(target, explanation),
          model: true,
        }),
      extraSignal,
    );
    sessionRef.current?.signal.throwIfAborted();
    attempts.current.delete(target);
    setSnapshot((current) => ({
      ...current,
      highlights: replaceById(current.highlights, result.highlight),
      mindNodes: result.node ? replaceById(current.mindNodes, result.node) : current.mindNodes,
    }));
    return result;
  }
  function onVerified(result: FeynmanResult) {
    if (!result.passed || !result.node) return;
    setLitNode(result.node.id);
    setFeynman(undefined);
    if (UniverseComponent) setUniverse(true);
    else {
      setNotice('已点亮知识锚点。');
      restoreFocus();
    }
  }
  function openAnchor(node: MindNode) {
    const highlight = snapshot.highlights.find(({ id }) => id === node.highlightId);
    if (!highlight) return;
    void create(
      {
        relation: 'child',
        title: displayTitle(node.label, '锚点探索'),
        mindNodeId: node.id,
        sourceConversationId: highlight.conversationId,
        sourceMessageId: highlight.messageId ?? undefined,
        anchor: highlight.quote,
      },
      'composer',
    )
      .then(() => setUniverse(false))
      .catch(setPageError);
  }

  function draftValue(field: keyof ExploreByok, value: string) {
    setModelDraft((current) => ({ ...current, [field]: value }));
  }

  const rail = (
    <ExploreTreeRail
      conversations={snapshot.conversations}
      highlights={snapshot.highlights}
      nodes={snapshot.mindNodes}
      activeId={active?.id}
      tab={railTab}
      onTab={setRailTab}
      onSelect={(id) => {
        closeDrawer(false);
        if (id === active?.id) restoreFocus(drawerToggle.current);
        else activate(id);
      }}
      canVerify={!!FeynmanComponent}
      onOpenHighlight={openFeynman}
      onOpenUniverse={UniverseComponent ? openUniverse : undefined}
      onClose={small ? () => closeDrawer() : undefined}
      drawerFocus={small ? drawerFocus : undefined}
    />
  );

  const refreshButton = (
    <button
      type="button"
      className="explore-button"
      disabled={busy}
      onClick={() => {
        if (sessionRef.current) void refresh(settings, sessionRef.current.signal);
      }}
    >
      重新加载
    </button>
  );
  return (
    <div className="explore-page">
      <header className="explore-header">
        <h1>
          <span className="explore-brand-mark">
            <Layers3 size={17} aria-hidden="true" />
          </span>{' '}
          探索
        </h1>
        <div className="explore-header-actions">
          {UniverseComponent && (
            <button
              type="button"
              className="explore-button explore-universe-button"
              aria-label="思维宇宙"
              title="打开思维宇宙"
              onClick={() => openUniverse()}
            >
              <Orbit size={18} aria-hidden="true" />
              <span>思维宇宙</span>
              {snapshot.mindNodes.length > 0 && (
                <small className="explore-count">{snapshot.mindNodes.length}</small>
              )}
            </button>
          )}
          <button
            ref={headerFocus}
            type="button"
            className="explore-button"
            aria-label="新建探索卡片"
            title="新建探索卡片"
            disabled={busy}
            onClick={newRoot}
          >
            <Plus size={18} aria-hidden="true" />
            <span>新建</span>
          </button>
          <button
            type="button"
            className="explore-button"
            aria-label="导入文献"
            title="导入文献"
            disabled={busy}
            onClick={() => openPanel('import')}
          >
            <FileText size={17} aria-hidden="true" />
            <span>导入</span>
          </button>
          <button
            type="button"
            className="explore-button"
            aria-label="配置探索模型"
            title={byok ? '探索模型：自定义 API' : '探索模型：系统模型'}
            disabled={busy}
            onClick={() => openPanel('model')}
          >
            <KeyRound size={17} aria-hidden="true" />
            <span>{byok ? '自定义模型' : '系统模型'}</span>
          </button>
          <button
            type="button"
            className="explore-button explore-icon"
            aria-label={themeLabel}
            title={themeLabel}
            onClick={onTheme}
          >
            <Palette size={17} aria-hidden="true" />
          </button>
          <button
            ref={drawerToggle}
            type="button"
            className="explore-button explore-icon explore-rail-toggle"
            aria-label="打开知识树与待消化"
            title="知识树与待消化"
            aria-haspopup="dialog"
            aria-expanded={drawer}
            aria-controls={drawer ? 'explore-mobile-drawer' : undefined}
            onClick={() => setDrawer(true)}
          >
            <Trees size={18} aria-hidden="true" />
          </button>
        </div>
      </header>

      <div className="explore-feedback" aria-live="polite">
        {backgroundChat && <p role="status">「{backgroundChat.title}」正在等待回复…</p>}
        {operationError && (
          <p className="explore-error" role="alert">
            {operationError}{' '}
            <button type="button" onClick={() => setOperationError('')} aria-label="关闭提示">
              <X size={14} aria-hidden="true" />
            </button>
          </p>
        )}
        {loadError && active && (
          <div className="explore-error" role="alert">
            {loadError} {refreshButton}
          </div>
        )}
        {notice && (
          <p role="status">
            {notice}{' '}
            <button type="button" onClick={() => setNotice('')} aria-label="关闭提示">
              <X size={14} aria-hidden="true" />
            </button>
          </p>
        )}
      </div>

      <div className="explore-workspace" hidden={universe} inert={!!feynman || undefined}>
        <ExploreCardStage
          cards={snapshot.conversations}
          active={active}
          highlights={snapshot.highlights.filter(
            ({ conversationId }) => conversationId === active?.id,
          )}
          anchors={((active && recentAnchors[active.id]) || []).flatMap(
            (id) => snapshot.mindNodes.find((node) => node.id === id) ?? [],
          )}
          draft={draft}
          focusTarget={universe ? undefined : selection?.focus}
          busy={busy}
          sending={!!active && inflight === `chat:${active.id}`}
          composeError={active ? composeErrors[active.id] : undefined}
          onDraft={(text) => {
            if (active) setDraft(active.id, text);
          }}
          onSend={() => {
            if (active && !busy) void send(active, draft);
          }}
          onActivate={activate}
          onCreate={newRoot}
          onImport={() => openPanel('import')}
          onRename={() => openPanel('rename', active)}
          onDelete={() => openPanel('delete', active)}
          onDiverge={() => {
            if (active)
              void create(
                {
                  relation: 'divergent',
                  title: displayTitle(`关联 · ${active.title}`, '关联探索'),
                  sourceConversationId: active.id,
                  anchor: active.title,
                },
                'composer',
              ).catch(setPageError);
          }}
          onBranch={(sourceMessageId) => {
            if (active)
              void create(
                {
                  relation: 'branch',
                  title: displayTitle(`分支 · ${active.title}`, '分支探索'),
                  sourceConversationId: active.id,
                  sourceMessageId,
                },
                'composer',
              ).catch(setPageError);
          }}
          onTerm={openTerm}
          onSelection={applyQuote}
          onHighlight={(id) => {
            const node = snapshot.mindNodes.find(({ highlightId }) => highlightId === id);
            if (node) openUniverse(node.id);
          }}
          emptyMessage={
            !auth ? (
              <p>登录星屿账号后即可使用探索。</p>
            ) : loading ? (
              <p role="status">正在加载探索卡片…</p>
            ) : loadError ? (
              <div role="alert" className="explore-empty-error">
                <p>{loadError}</p>
                {refreshButton}
              </div>
            ) : undefined
          }
        />
        {!small && rail}
      </div>

      {small && drawer && (
        <ExploreOverlay
          id="explore-mobile-drawer"
          title="知识树与待消化"
          drawer
          initialFocus={drawerFocus}
          onClose={() => closeDrawer()}
        >
          {rail}
        </ExploreOverlay>
      )}

      {panel && (
        <ExploreOverlay
          title={DIALOG_LABELS[panel.name]}
          initialFocus={
            panel.name === 'import' || panel.name === 'rename' ? initialField : undefined
          }
          onClose={() => {
            if (!inflight) closePanel();
          }}
        >
          <form
            className="explore-dialog-form"
            onSubmit={(event) => {
              event.preventDefault();
              void submitPanel();
            }}
          >
            {panel.name === 'import' && (
              <>
                <label>
                  文献标题
                  <input
                    ref={initialField}
                    value={importDraft.title}
                    onChange={(event) =>
                      setImportDraft((value) => ({ ...value, title: event.target.value }))
                    }
                    placeholder="如：论文方法节选"
                  />
                </label>
                <label>
                  文献原文
                  <textarea
                    rows={7}
                    value={importDraft.text}
                    onChange={(event) =>
                      setImportDraft((value) => ({ ...value, text: event.target.value }))
                    }
                    placeholder="粘贴正文。用 [[术语]] 标记可一键深挖的概念。"
                  />
                </label>
                <small
                  className={importDraft.text.length > MAX_SOURCE_LENGTH ? 'explore-error' : ''}
                >
                  {importDraft.text.length.toLocaleString()} / {MAX_SOURCE_LENGTH.toLocaleString()}
                </small>
                {active && (
                  <label className="explore-check">
                    <input
                      type="checkbox"
                      checked={importDraft.divergent}
                      onChange={(event) =>
                        setImportDraft((value) => ({ ...value, divergent: event.target.checked }))
                      }
                    />{' '}
                    作为当前卡片的关联卡
                  </label>
                )}
              </>
            )}
            {panel.name === 'model' && (
              <>
                <fieldset className="explore-model-choice">
                  <legend className="explore-sr-only">模型来源</legend>
                  <label className="explore-check">
                    <input
                      type="radio"
                      name="explore-model"
                      checked={!useCustomModel}
                      onChange={() => setUseCustomModel(false)}
                    />{' '}
                    使用星屿系统模型
                  </label>
                  <label className="explore-check">
                    <input
                      type="radio"
                      name="explore-model"
                      checked={useCustomModel}
                      onChange={() => setUseCustomModel(true)}
                    />{' '}
                    使用自定义 API
                  </label>
                </fieldset>
                {useCustomModel && (
                  <>
                    <label>
                      API Base URL
                      <input
                        type="url"
                        autoComplete="off"
                        value={modelDraft.baseUrl}
                        onChange={(event) => draftValue('baseUrl', event.target.value)}
                        placeholder="https://api.example.com/v1"
                      />
                    </label>
                    <label>
                      API Key
                      <input
                        type="password"
                        autoComplete="off"
                        value={modelDraft.apiKey}
                        onChange={(event) => draftValue('apiKey', event.target.value)}
                      />
                    </label>
                    <label>
                      模型名称
                      <input
                        autoComplete="off"
                        value={modelDraft.model}
                        onChange={(event) => draftValue('model', event.target.value)}
                      />
                    </label>
                    <small>使用服务器允许的 HTTPS 地址。密钥仅保留在当前探索页面。</small>
                  </>
                )}
              </>
            )}
            {panel.name === 'rename' && (
              <label>
                卡片名称
                <input
                  ref={initialField}
                  value={renameDraft}
                  onChange={(event) => setRenameDraft(event.target.value)}
                />
              </label>
            )}
            {panel.name === 'delete' && <p>删除卡片「{panel.card?.title}」？</p>}
            {panelError && (
              <p className="explore-error" role="alert">
                {panelError}
              </p>
            )}
            <div className="explore-dialog-actions">
              <button
                type="button"
                className="explore-button"
                disabled={!!inflight}
                onClick={closePanel}
              >
                取消
              </button>
              <button
                type="submit"
                className={`explore-button ${panel.name === 'delete' ? 'explore-danger' : 'explore-primary'}`}
                disabled={busy}
              >
                {inflight
                  ? '正在处理…'
                  : panel.name === 'import'
                    ? '导入'
                    : panel.name === 'delete'
                      ? '删除卡片'
                      : '保存'}
              </button>
            </div>
          </form>
        </ExploreOverlay>
      )}

      {universe && UniverseComponent && (
        <div className="explore-universe-view">
          <UniverseComponent
            nodes={snapshot.mindNodes}
            highlightedNodeId={litNode}
            onOpenAnchor={openAnchor}
            onClose={closeUniverse}
          />
        </div>
      )}
      {feynman && FeynmanComponent && (
        <FeynmanComponent
          highlight={feynman}
          verify={verify}
          onVerified={onVerified}
          onClose={closeFeynman}
        />
      )}
    </div>
  );
}

export default function ExplorePage(props: ExplorePageProps) {
  const current = useRef({
    scope: props.scope,
    url: props.settings.url,
    token: props.settings.sessionToken,
    id: 0,
  });
  const { scope, settings } = props;
  if (
    current.current.scope !== scope ||
    current.current.url !== settings.url ||
    current.current.token !== settings.sessionToken
  ) {
    current.current = {
      scope,
      url: settings.url,
      token: settings.sessionToken,
      id: current.current.id + 1,
    };
  }
  return <ExploreSession key={current.current.id} {...props} />;
}

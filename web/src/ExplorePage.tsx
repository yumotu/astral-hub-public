import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from 'react';
import { BookMarked, FileText, KeyRound, Layers3, Palette, Plus, Trees, X } from 'lucide-react';
import { invalidateAPI } from './resource-cache';
import { useBackLayer } from './back-navigation';
import { CollectionDrawer } from './explore/CollectionDrawer';
import {
  hasOtherInsightWork,
  pruneDrafts,
  selectCards,
  startDraft,
  type InsightDraft,
} from './explore/insight-draft';
import { CollectionConflict, suggestedInsight, syncInsight } from './explore/collection';
import { editQuestion, pruneQuestions, type QuestionDrafts } from './explore/question-drafts';
import { legacyActiveCard, readingHistory, readingScope } from './explore/reading-position';
import { ExploreCardStage } from './explore/ExploreCardStage';
import { ExploreTreeRail, treeRows, type RailTab } from './explore/ExploreTreeRail';
import {
  displayTitle,
  locateQuote,
  MAX_QUESTION_LENGTH,
  MAX_SOURCE_LENGTH,
  type Conversation,
  type CreateConversation,
  type ExploreByok,
  type ExploreQuote,
  type ExploreSnapshot,
  type Highlight,
} from './explore/explore-types';
import type { Settings } from './types';
import { createImportWorkspace, type ImportWorkspace } from './explore/import-draft';
import './explore.css';

export type ExplorePageProps = {
  settings: Settings;
  scope: string;
  initialConversationId?: string;
  questionDrafts?: QuestionDrafts;
  imports?: ImportWorkspace;
  connected?: boolean;
  onTheme: () => void;
  onOpenLesson?: (id: string) => void;
  onOpenMemory?: (id: string) => void;
  themeLabel: string;
};

type DialogName = 'import' | 'model' | 'rename' | 'delete' | 'excerpt';
type Panel = {
  name: DialogName;
  card?: Conversation;
  excerpt?: Highlight;
  review?: 'changed' | 'missing' | 'unavailable';
};
type ActiveSelection = { id: string; jump?: ExploreQuote; focus?: 'composer' | 'reading' };
type RequestOptions = {
  method?: 'POST' | 'PATCH' | 'DELETE';
  body?: object;
  key?: string;
  model?: boolean;
  collection?: boolean;
};

const EMPTY: Pick<ExploreSnapshot, 'conversations' | 'highlights'> = {
  conversations: [],
  highlights: [],
};
const BLANK_CARD: CreateConversation = { relation: 'root', title: '新探索' };
const EMPTY_BYOK: ExploreByok = { baseUrl: '', apiKey: '', model: '' };
const DIALOG_LABELS: Record<DialogName, string> = {
  import: '导入文献',
  model: '探索模型',
  rename: '重命名卡片',
  delete: '删除卡片',
  excerpt: '移除摘录',
};

function errorText(error: unknown) {
  return error instanceof Error ? error.message : '请求失败，请检查连接后重试。';
}

class ExploreAccessError extends Error {}
class ExploreModelFailure extends Error {}
class ExploreMissingEntry extends Error {}
class ExploreConflict extends Error {}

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
    response = await fetch(new URL(`/api${options.collection ? '' : '/explore'}${path}`, server), {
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
    if (response.status === 401 || (response.status === 403 && (options.collection || !path)))
      throw new ExploreAccessError(
        response.status === 401
          ? '登录已失效，请重新登录星屿账号。'
          : '当前账号无权访问，请重新加载探索。',
      );
    data = await response.json();
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof ExploreAccessError) throw error;
    if (timeout.aborted)
      throw new Error(
        options.collection
          ? '同步超时。请重试以确认结果。'
          : '服务器响应超时。请刷新探索确认结果，输入已保留。',
      );
    if (error instanceof SyntaxError) throw new Error('服务器未返回可读取的探索数据。');
    throw new Error('无法连接星屿服务器，请检查连接后重试。');
  }
  signal.throwIfAborted();
  if (!response.ok) {
    if (options.collection) {
      if (response.status === 409) throw new CollectionConflict('记录冲突，请核对后重试。');
      throw new Error(`服务器未确认本次同步（${response.status}）。`);
    }
    const message = typeof data?.error === 'string' ? data.error : '服务器未能完成本次操作。';
    const safe = byok?.apiKey ? message.replaceAll(byok.apiKey, '[已隐藏]') : message;
    if (options.model && response.headers.get('Astral-Explore-Result') === 'failed')
      throw new ExploreModelFailure(safe);
    if (response.status === 404) throw new ExploreMissingEntry(safe);
    if (response.status === 409) throw new ExploreConflict(safe);
    throw new Error(safe);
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

function subscribeToNetwork(update: () => void) {
  window.addEventListener('online', update);
  window.addEventListener('offline', update);
  return () => {
    window.removeEventListener('online', update);
    window.removeEventListener('offline', update);
  };
}

function browserOnline() {
  return navigator.onLine;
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
  scope,
  settings,
  onTheme,
  onOpenLesson,
  onOpenMemory,
  themeLabel,
  connected,
  initialConversationId,
  questionDrafts,
  imports: workspace,
}: ExplorePageProps) {
  const [snapshot, setSnapshot] = useState(EMPTY);
  const [readingId, setReadingId] = useState('');
  const requested = useRef(initialConversationId);
  const [selection, setSelection] = useState<ActiveSelection | undefined>(() =>
    requested.current ? { id: requested.current, focus: 'reading' } : undefined,
  );
  const [drafts, setDrafts] = useState<Record<string, string>>(() =>
    Object.fromEntries(questionDrafts ?? []),
  );
  const [composeErrors, setComposeErrors] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(!!settings.sessionToken);
  const [loadError, setLoadError] = useState('');
  const [operationError, setOperationError] = useState('');
  const [notice, setNotice] = useState('');
  const [inflight, setInflight] = useState<string>();
  const [railTab, setRailTab] = useState<RailTab>('tree');
  const [collecting, setCollecting] = useState('');
  const [collections, setCollections] = useState(new Map<string, InsightDraft>());
  const [collectionBlocked, setCollectionBlocked] = useState(false);
  const collection = collections.get(collecting);
  const [drawer, setDrawer] = useState(false);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [panelError, setPanelError] = useState('');
  const [imports] = useState(() => workspace ?? createImportWorkspace());
  const {
    draft: importDraft,
    incoming,
    requested: importRequested,
  } = useSyncExternalStore(imports.subscribe, imports.read);
  const setImportDraft = imports.edit;
  const importButton = useRef<HTMLButtonElement>(null);
  const creations = useRef(new Map<string, string>());
  const [extracting, setExtracting] = useState(false);
  const extraction = useRef<AbortController | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [byok, setByok] = useState<ExploreByok | null>(null);
  const [modelDraft, setModelDraft] = useState(EMPTY_BYOK);
  const [useCustomModel, setUseCustomModel] = useState(false);
  const sessionRef = useRef<AbortController | null>(null);
  const busyRef = useRef(false);
  const readRef = useRef<AbortController | null>(null);
  const selectedRef = useRef(selection?.id);
  const attempts = useRef(new Map<string, ModelAttempt>());
  const returnFocus = useRef<HTMLElement | null>(null);
  const drawerToggle = useRef<HTMLButtonElement>(null);
  const drawerFocus = useRef<HTMLButtonElement>(null);
  const digestFocus = useRef<HTMLButtonElement>(null);
  const headerFocus = useRef<HTMLButtonElement>(null);
  const initialField = useRef<HTMLInputElement>(null);
  const small = useMobileRail();

  const auth = !!settings.sessionToken;
  const browserConnected = useSyncExternalStore(subscribeToNetwork, browserOnline);
  const online = browserConnected && !!connected;
  const onlineRef = useRef(online);
  onlineRef.current = online;
  const exact = snapshot.conversations.find((conversation) => conversation.id === selection?.id);
  // A stale PA link must not silently open a different record.
  const missingTarget = requested.current && selection?.id === requested.current && !exact;
  const active = missingTarget ? undefined : (exact ?? snapshot.conversations[0]);
  const deleting = panel?.name === 'delete' ? panel.card : undefined;
  const dependencies = deleting
    ? snapshot.highlights.filter((item) => item.conversationId === deleting.id)
    : [];
  const hasBranches =
    deleting &&
    snapshot.conversations.some(
      (c) => c.parentId === deleting.id || c.sourceConversationId === deleting.id,
    );
  const protectedExcerpts = dependencies.some((item) => item.status === 'digested');
  const panelButton = dependencies.length
    ? '查看待消化'
    : hasBranches
      ? '查看知识树'
      : panel?.review === 'changed'
        ? deleting
          ? '查看最新对话'
          : '用我的名称保存'
        : panel?.name === 'excerpt'
          ? '确认移除'
          : panel?.name === 'delete'
            ? '删除卡片'
            : panel?.name === 'import'
              ? '导入'
              : '保存';
  const draft = active ? (drafts[active.id] ?? '') : '';
  const busy = loading || !!inflight || !online || !auth;
  const backgroundChat =
    inflight?.startsWith('chat:') && inflight !== `chat:${active?.id}`
      ? snapshot.conversations.find(({ id }) => id === inflight.slice(5))
      : undefined;

  function activate(id: string, focus: ActiveSelection['focus'] = 'reading') {
    selectedRef.current = id;
    setSelection({ id, focus });
  }

  function jumpToSource(id: string, quote: ExploreQuote) {
    const card = snapshot.conversations.find((item) => item.id === id);
    const jump = card && locateQuote(card, quote);
    selectedRef.current = id;
    setSelection({ id, focus: 'reading', jump });
    setNotice(jump ? '' : '已打开来源卡片，旧引用缺少唯一位置，请在卡内核对。');
  }

  const pruneEditors = useCallback(
    (available: ReadonlySet<string>) => {
      if (questionDrafts) pruneQuestions(questionDrafts, available);
      for (const id of attempts.current.keys()) {
        if (!available.has(id)) attempts.current.delete(id);
      }
      const retain = (current: Record<string, string>) =>
        Object.fromEntries(Object.entries(current).filter(([id]) => available.has(id)));
      setDrafts(retain);
      setComposeErrors(retain);
    },
    [questionDrafts],
  );

  const revokeCollection = useCallback(
    (error: ExploreAccessError) => {
      creations.current.clear();
      pruneEditors(new Set());
      setCollections(new Map());
      setCollecting('');
      setCollectionBlocked(true);
      setLoadError(error.message);
      setNotice('');
    },
    [pruneEditors],
  );

  const refresh = useCallback(
    async (serverSettings: Settings) => {
      const session = sessionRef.current?.signal;
      if (!session || session.aborted || busyRef.current || readRef.current) return;
      const read = new AbortController();
      readRef.current = read;
      const signal = AbortSignal.any([session, read.signal]);
      setLoading(true);
      setLoadError('');
      try {
        const key = creations.current.get('blank');
        const [{ conversations, highlights, createdCardId }, id] = await Promise.all([
          request<ExploreSnapshot & { createdCardId?: string }>(serverSettings, '', signal, {
            key,
          }),
          readingScope(scope),
        ]);
        signal.throwIfAborted();
        setCollectionBlocked(false);
        const available = new Set(conversations.map((card) => card.id));
        if (key && createdCardId && creations.current.get('blank') === key) {
          creations.current.delete('blank');
          setOperationError('');
          setNotice(
            available.has(createdCardId)
              ? '上次新建的卡片已在知识树里。'
              : '上次新建的卡片已被删除。如有需要，可重新建卡。',
          );
        }
        pruneEditors(available);
        setCollections((current) => pruneDrafts(current, available));
        setReadingId(id);
        setSnapshot({ conversations, highlights });
        // Preserve explicit PA targets, even if a stale link points to a removed card.
        if (!requested.current || requested.current !== selectedRef.current) {
          const preferred =
            selectedRef.current ?? readingHistory.latest(id) ?? legacyActiveCard(scope);
          const next =
            conversations.find((card) => card.id === preferred)?.id ?? conversations[0]?.id;
          if (next !== selectedRef.current) {
            selectedRef.current = next;
            setSelection(next ? { id: next } : undefined);
          }
        }
      } catch (error) {
        if (!signal.aborted) {
          if (error instanceof ExploreAccessError) revokeCollection(error);
          else setLoadError(errorText(error));
        }
      } finally {
        if (readRef.current === read) {
          readRef.current = null;
          if (!session.aborted) setLoading(false);
        }
      }
    },
    [scope, pruneEditors, revokeCollection],
  );

  useLayoutEffect(() => {
    const controller = new AbortController();
    sessionRef.current = controller;
    return () => controller.abort();
  }, []);
  useEffect(() => {
    if (auth && online) void refresh(settings);
    else {
      readRef.current?.abort();
      readRef.current = null;
      setLoading(false);
    }
  }, [auth, online, refresh, settings]);
  useEffect(() => {
    if (!small) setDrawer(false);
  }, [small]);
  useEffect(() => {
    if (!importRequested || !auth || inflight || panel || collecting || drawer) return;
    imports.opened();
    // Give native dialog restoration a live target after leaving the inbox.
    // The item button disappears when its dialog closes.
    importButton.current?.focus({ preventScroll: true });
    rememberFocus(importButton.current);
    setPanelError('');
    setPanel({ name: 'import' });
  }, [imports, importRequested, auth, inflight, panel, collecting, drawer]);

  function rememberFocus(preferred?: HTMLElement | null) {
    returnFocus.current =
      preferred ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
  }
  function restoreFocus(preferred = returnFocus.current) {
    const session = sessionRef.current;
    const atClose = document.activeElement;
    requestAnimationFrame(() => {
      if (session !== sessionRef.current || session?.signal.aborted) return;
      // Do not steal focus from a field the user entered after dismissing the drawer.
      const current = document.activeElement;
      if (
        current &&
        current !== document.body &&
        current !== document.documentElement &&
        current !== atClose
      )
        return;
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
    if (panel?.name === 'import') imports.resolve(false);
    extraction.current?.abort();
    setExtracting(false);
    setPanel(null);
    setPanelError('');
    setModelDraft(EMPTY_BYOK);
    restoreFocus();
  }
  function closeCollection() {
    if (busyRef.current) return;
    setCollecting('');
    restoreFocus();
  }
  function receiptOpener(open?: (id: string) => void) {
    if (!open || active?.id !== collecting || collectionBlocked) return;
    return (id: string) => {
      const session = sessionRef.current;
      if (
        !session ||
        session.signal.aborted ||
        busyRef.current ||
        readRef.current ||
        !onlineRef.current ||
        !browserOnline()
      )
        return;
      open(id);
      setCollecting('');
    };
  }
  useBackLayer(!!collection, closeCollection, 90);
  useEffect(() => {
    if (collecting && !collection) {
      setCollecting('');
      setNotice('整理涉及的卡片已移除，本次整理已清除。');
      restoreFocus();
    }
  }, [collecting, collection]);
  useBackLayer(small && drawer, () => closeDrawer(), 82);
  useBackLayer(
    !!panel,
    () => {
      if (!busyRef.current) closePanel();
    },
    95,
  );

  async function run<T>(name: string, action: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const signal = sessionRef.current?.signal;
    if (!signal || signal.aborted) throw new DOMException('请求已取消。', 'AbortError');
    if (!onlineRef.current || !browserOnline()) throw new Error('探索当前离线，连接后可继续操作。');
    if (busyRef.current || readRef.current) throw new Error('上一项操作正在进行，请稍候。');
    busyRef.current = true;
    setInflight(name);
    setOperationError('');
    setNotice('');
    try {
      const result = await action(signal);
      signal.throwIfAborted();
      return result;
    } catch (error) {
      if (error instanceof ExploreAccessError && !signal.aborted) {
        revokeCollection(error);
        if (name.startsWith('collect:')) throw new DOMException('同步已停止。', 'AbortError');
      }
      throw error;
    } finally {
      busyRef.current = false;
      if (!signal.aborted) setInflight(undefined);
    }
  }

  // Validate once per explicit action, before either destination receives any content.
  function validateCollection(insight: string) {
    return run('collect:validate', async (signal) => {
      const { conversations, highlights } = await request<ExploreSnapshot>(settings, '', signal);
      const available = new Set(conversations.map((card) => card.id));
      const removed = snapshot.conversations.some((card) => !available.has(card.id));
      const changed =
        collection?.edited === undefined &&
        suggestedInsight(
          treeRows(conversations)
            .map(({ card }) => card)
            .filter(({ id }) => collection?.ids.has(id)),
          highlights,
        ) !== insight;
      if (!removed && !changed) return true;

      // A different client may have removed a card or changed the suggested text.
      pruneEditors(available);
      const retained = pruneDrafts(collections, available);
      const current = retained.get(collecting);
      if (current) retained.set(collecting, selectCards(current, current.ids));
      setCollections(retained);
      setSnapshot({ conversations, highlights });
      return false;
    });
  }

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
      const result = await run(target, (signal) => {
        // After dispatch, only this mounted editor can retry using its original key.
        questionDrafts?.delete(conversation.id);
        return request<{ conversation: Conversation }>(settings, '/chat', signal, {
          method: 'POST',
          body: { conversationId: conversation.id, text, ...(byok ? { byok } : {}) },
          key: attemptKey(conversation.id, text),
          model: true,
        });
      });
      if (sessionRef.current?.signal.aborted) return;
      attempts.current.delete(conversation.id);
      writeConversation(result.conversation);
      setDrafts((current) =>
        current[conversation.id] === text ? { ...current, [conversation.id]: '' } : current,
      );
      setComposeErrors((current) => ({ ...current, [conversation.id]: '' }));
    } catch (error) {
      // Only a recorded failure closes an attempt. A lost response must reuse the key.
      if (error instanceof ExploreModelFailure) attempts.current.delete(conversation.id);
      if (!sessionRef.current?.signal.aborted)
        setComposeErrors((current) => ({ ...current, [conversation.id]: errorText(error) }));
    }
  }

  // Import drafts and their uncertain receipts follow this workspace across pages.
  // Changing selection or retrying another operation must not displace a lost receipt.
  async function createEntry<T>(path: '/conversations' | '/highlights', body: object) {
    return run(path === '/conversations' ? 'create' : 'highlight', async (signal) => {
      const bytes = new TextEncoder().encode(JSON.stringify([path, body]));
      const hash = await crypto.subtle.digest('SHA-256', bytes);
      signal.throwIfAborted();
      const fingerprint = body === BLANK_CARD ? 'blank' : new Uint8Array(hash).join('.');
      const pending =
        'importText' in body && body.importText ? imports.receipts : creations.current;
      const key = pending.get(fingerprint) ?? crypto.randomUUID();
      pending.set(fingerprint, key);
      try {
        const result = await request<T>(settings, path, signal, { method: 'POST', body, key });
        pending.delete(fingerprint);
        return result;
      } catch (error) {
        if (error instanceof ExploreMissingEntry) {
          pending.delete(fingerprint);
          if (body === BLANK_CARD)
            throw new Error('上次新建的卡片已不存在。如有需要，请重新建卡。');
        }
        throw error;
      }
    });
  }

  async function create(
    input: CreateConversation,
    focus: ActiveSelection['focus'],
    autoQuestion?: string,
  ) {
    if (
      Array.from(input.anchor ?? '').length > MAX_SOURCE_LENGTH ||
      Array.from(input.importText ?? '').length > MAX_SOURCE_LENGTH
    ) {
      throw new Error(
        `正文或锚点最多 ${MAX_SOURCE_LENGTH.toLocaleString()} 个字符，请缩小范围后重试。`,
      );
    }
    const previous = selectedRef.current;
    const { conversation } = await createEntry<{ conversation: Conversation }>(
      '/conversations',
      input,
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
    void create(BLANK_CARD, 'composer').catch(setPageError);
  }

  async function applyQuote(
    action: 'child' | 'divergent' | 'highlight',
    quote: ExploreQuote,
    question?: string,
  ) {
    if (!active || !quote.text.trim() || busy) return false;
    const text = question?.trim() ? question : undefined;
    const samePosition = (offset?: number) =>
      offset === quote.sourceOffset ||
      (offset === undefined &&
        locateQuote(active, { ...quote, sourceOffset: undefined })?.sourceOffset ===
          quote.sourceOffset);
    if (
      Array.from(quote.text).length > MAX_SOURCE_LENGTH ||
      (text?.length ?? 0) > MAX_QUESTION_LENGTH
    )
      return false;

    try {
      if (action === 'highlight') {
        const existing = snapshot.highlights.find(
          (item) =>
            item.conversationId === active.id &&
            item.messageId === (quote.messageId ?? null) &&
            item.quote === quote.text &&
            samePosition(item.sourceOffset),
        );
        const highlight =
          existing ??
          (
            await createEntry<{ highlight: Highlight }>('/highlights', {
              conversationId: active.id,
              messageId: quote.messageId,
              quote: quote.text,
              sourceOffset: quote.sourceOffset,
            })
          ).highlight;
        sessionRef.current?.signal.throwIfAborted();
        writeHighlight(highlight);
        setRailTab('digest');
        setNotice(existing ? '这段原文已加入待消化。' : '已加入待消化。');
      } else {
        const existing = snapshot.conversations.find(
          (conversation) =>
            conversation.relation === action &&
            conversation.sourceConversationId === active.id &&
            conversation.sourceMessageId === (quote.messageId ?? null) &&
            conversation.anchor === quote.text &&
            samePosition(conversation.sourceOffset),
        );
        if (existing) {
          if (!text || (drafts[existing.id] ?? '').trim()) {
            if (text) {
              setOperationError('这张卡片已有未发送的问题，请先处理原有草稿。');
              return false;
            }
            activate(existing.id, 'composer');
          } else {
            activate(existing.id, 'reading');
            setDraft(existing.id, text);
            void send(existing, text);
          }
          setRailTab('tree');
        } else {
          await create(
            {
              relation: action,
              title: displayTitle(quote.text, '选区探索'),
              sourceConversationId: active.id,
              sourceMessageId: quote.messageId,
              anchor: quote.text,
              sourceOffset: quote.sourceOffset,
            },
            text ? 'reading' : 'composer',
            text,
          );
        }
      }
      return true;
    } catch (error) {
      setPageError(error);
      return false;
    }
  }

  function openPanel(name: DialogName, card?: Conversation) {
    if (name === 'model' ? !auth || !!inflight : busy) return;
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

  async function loadPdf(file: File) {
    if (extracting || busy || !sessionRef.current) return;
    const task = new AbortController();
    extraction.current = task;
    const signal = AbortSignal.any([task.signal, sessionRef.current.signal]);
    setExtracting(true);
    setPanelError('');
    try {
      const { pdfText } = await import('./explore/pdf-text');
      signal.throwIfAborted();
      const text = await pdfText(file, signal);
      signal.throwIfAborted();
      if (!text.trim()) {
        setPanelError('未提取到文字。扫描件请先做文字识别，再粘贴正文。');
        return;
      }
      setImportDraft((value) => ({
        ...value,
        text,
        title: value.title || file.name.replace(/\.pdf$/i, ''),
      }));
    } catch (error) {
      if (!signal.aborted)
        setPanelError(
          error instanceof RangeError ? error.message : '无法读取 PDF，请检查文件是否损坏或加密。',
        );
    } finally {
      if (!signal.aborted) setExtracting(false);
    }
  }

  // Reconcile the exact card. A failed read is never evidence that deletion succeeded.
  async function reviewCard(form: Panel, reason?: string) {
    const item = form.card;
    if (!item || busyRef.current || readRef.current) return;
    try {
      const { conversations, highlights } = await run('check-card', (signal) =>
        request<ExploreSnapshot>(settings, '', signal),
      );
      sessionRef.current?.signal.throwIfAborted();
      const latest = conversations.find((c) => c.id === item.id);
      const available = new Set(conversations.map((c) => c.id));
      pruneEditors(available);
      setCollections((current) => pruneDrafts(current, available));
      setSnapshot({ conversations, highlights });
      if (!latest) {
        const fallback = conversations.find((c) => c.id === item.parentId) ?? conversations[0];
        selectedRef.current = fallback?.id;
        setSelection(fallback ? { id: fallback.id, focus: 'reading' } : undefined);
        if (form.name === 'delete') {
          setPanel(null);
          setNotice('已重新核对，卡片已不存在。');
          if (!fallback) restoreFocus(headerFocus.current);
        } else {
          setPanel({ ...form, review: 'missing' });
          setPanelError('此卡片已不存在。输入的名称仍可复制。');
        }
        return;
      }
      const changed = latest.updatedAt !== item.updatedAt || form.review === 'changed';
      setPanel({ ...form, card: latest, review: changed ? 'changed' : undefined });
      setPanelError(changed ? '' : (reason ?? '已重新读取，卡片仍在。'));
    } catch (error) {
      if (sessionRef.current?.signal.aborted) return;
      setPanel({ ...form, review: 'unavailable' });
      setPanelError('暂时无法核对卡片，请重新读取。' + errorText(error));
    }
  }

  async function submitPanel() {
    if (extracting || (panel?.name === 'import' && incoming)) return;
    if (!panel || (panel.name === 'model' ? !auth || !!inflight : busy)) return;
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
          // The active prompt now targets a page-only model. Keep other cards independent.
          if (active) questionDrafts?.delete(active.id);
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
        await create(
          {
            relation: importDraft.sourceId ? 'divergent' : 'root',
            title: importDraft.title.trim() || '导入文献',
            sourceConversationId: importDraft.sourceId,
            importText: importDraft.text,
          },
          'reading',
        );
        sessionRef.current?.signal.throwIfAborted();
        imports.imported(importDraft);
        setPanel(null);
      } else if (panel.name === 'excerpt' && panel.excerpt) {
        const item = panel.excerpt;
        if (item.status !== 'pending') return;
        const url =
          '/highlights/' + encodeURIComponent(item.id) + '?revision=' + (item.revision ?? 0);
        await run('remove-excerpt', async (signal) => {
          try {
            const result = await request<{ ok: boolean }>(settings, url, signal, {
              method: 'DELETE',
            });
            if (result?.ok !== true) throw new Error('移除结果尚未确认，请重新读取。');
          } catch (error) {
            if (!(error instanceof ExploreMissingEntry)) throw error;
            // A completed delete may have lost its response. Only a fresh list confirms absence.
            const result = await request<ExploreSnapshot>(settings, '', signal);
            if (result.highlights.some((h) => h.id === item.id)) throw error;
          }
        });
        sessionRef.current?.signal.throwIfAborted();
        setSnapshot((current) => ({
          ...current,
          highlights: current.highlights.filter((h) => h.id !== item.id),
        }));
        setPanel(null);
        restoreFocus(digestFocus.current);
        setNotice('已移除摘录，原文和对话仍保留。');
      } else if (panel.card) {
        const item = panel.card;
        if (panel.review === 'unavailable' || panel.review === 'missing') return;
        const url = `/conversations/${encodeURIComponent(item.id)}?revision=${encodeURIComponent(item.updatedAt)}`;
        if (panel.name === 'rename') {
          if (!renameDraft.trim()) throw new Error('请填写卡片名称。');
          const { conversation } = await run('rename', (signal) =>
            request<{ conversation: Conversation }>(settings, url, signal, {
              method: 'PATCH',
              body: { title: renameDraft.trim() },
            }),
          );
          sessionRef.current?.signal.throwIfAborted();
          if (conversation?.id !== item.id) throw new Error('改名结果尚未确认，请重新读取。');
          writeConversation(conversation);
          closePanel();
        } else if (dependencies.length || hasBranches) {
          setPanel(null);
          setRailTab(dependencies.length ? 'digest' : 'tree');
          if (small) setDrawer(true);
          else restoreFocus(dependencies.length ? digestFocus.current : headerFocus.current);
        } else if (panel.review === 'changed') {
          setPanel(null);
          activate(item.id);
        } else {
          const result = await run('delete', (signal) =>
            request<{ ok: true }>(settings, url, signal, { method: 'DELETE' }),
          );
          sessionRef.current?.signal.throwIfAborted();
          if (result?.ok !== true) throw new Error('删除结果尚未确认，请重新读取。');
          setSnapshot((current) => ({
            ...current,
            conversations: current.conversations.filter(({ id }) => id !== item.id),
            highlights: current.highlights.filter(
              ({ conversationId }) => conversationId !== item.id,
            ),
          }));
          const available = new Set(snapshot.conversations.map((card) => card.id));
          available.delete(item.id);
          pruneEditors(available);
          setCollections((current) => pruneDrafts(current, available));
          const fallback =
            item.parentId ?? snapshot.conversations.find(({ id }) => id !== item.id)?.id;
          selectedRef.current = fallback;
          setSelection(fallback ? { id: fallback, focus: 'reading' } : undefined);
          setPanel(null);
          if (!fallback) restoreFocus(headerFocus.current);
        }
      }
    } catch (error) {
      if (sessionRef.current?.signal.aborted) return;
      if (
        panel.card &&
        (panel.name === 'delete' || panel.name === 'rename') &&
        (error instanceof ExploreConflict || error instanceof ExploreMissingEntry)
      ) {
        await reviewCard(panel, errorText(error));
      } else setPanelError(errorText(error));
    }
  }

  function draftValue(field: keyof ExploreByok, value: string) {
    setModelDraft((current) => ({ ...current, [field]: value }));
  }

  const rail = (
    <ExploreTreeRail
      conversations={snapshot.conversations}
      highlights={snapshot.highlights}
      activeId={active?.id}
      busy={busy}
      digestFocus={digestFocus}
      onRemove={(excerpt) => {
        if (busy || excerpt.status !== 'pending') return;
        rememberFocus();
        setPanelError('');
        setPanel({ name: 'excerpt', excerpt });
      }}
      tab={railTab}
      onTab={setRailTab}
      onSelect={(id, highlight) => {
        closeDrawer(false);
        if (highlight)
          return jumpToSource(id, {
            text: highlight.quote,
            messageId: highlight.messageId ?? undefined,
            sourceOffset: highlight.sourceOffset,
          });
        if (id === active?.id) restoreFocus(drawerToggle.current);
        else activate(id);
      }}
      onClose={small ? () => closeDrawer() : undefined}
      drawerFocus={small ? drawerFocus : undefined}
    />
  );

  const refreshButton = (
    <button
      type="button"
      className="explore-button"
      disabled={busy}
      onClick={() => void refresh(settings)}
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
            ref={importButton}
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
            aria-label="整理与沉淀"
            title="整理与沉淀"
            aria-haspopup="dialog"
            disabled={!active || !!inflight || loading || collectionBlocked}
            onClick={() => {
              rememberFocus();
              if (!active) return;
              if (!collections.has(active.id))
                setCollections(new Map(collections).set(active.id, startDraft(active.id)));
              setCollecting(active.id);
            }}
          >
            <BookMarked size={17} aria-hidden="true" />
            <span>整理</span>
          </button>
          <button
            type="button"
            className="explore-button"
            aria-label="配置探索模型"
            title={byok ? '探索模型：自定义 API' : '探索模型：系统模型'}
            disabled={!auth || !!inflight}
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
        {auth && !online && (
          <p className="explore-offline" role="status">
            探索当前离线。可以阅读已加载的卡片，连接后可继续保存和发送。
          </p>
        )}
        {backgroundChat && <p role="status">「{backgroundChat.title}」正在等待回复…</p>}
        {operationError && (
          <p className="explore-error" role="alert">
            {operationError}{' '}
            <button type="button" onClick={() => setOperationError('')} aria-label="关闭提示">
              <X size={14} aria-hidden="true" />
            </button>
          </p>
        )}
        {loadError && online && active && (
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

      <div className="explore-workspace">
        <ExploreCardStage
          readingScope={readingId}
          cards={snapshot.conversations}
          active={active}
          highlights={snapshot.highlights.filter(
            ({ conversationId }) => conversationId === active?.id,
          )}
          draft={draft}
          jump={selection?.id === active?.id ? selection?.jump : undefined}
          onJump={jumpToSource}
          focusTarget={selection?.focus}
          busy={busy}
          sending={!!active && inflight === `chat:${active.id}`}
          composeError={active ? composeErrors[active.id] : undefined}
          onDraft={(text) => {
            if (!active || collectionBlocked) return;
            setDraft(active.id, text);
            if (questionDrafts)
              editQuestion(
                questionDrafts,
                active.id,
                text,
                !!byok,
                attempts.current.get(active.id)?.value,
              );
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
          onSelection={applyQuote}
          emptyMessage={
            !auth ? (
              <p>登录星屿账号后即可使用探索。</p>
            ) : !online ? (
              <p>连接服务器后加载探索卡片。</p>
            ) : loading ? (
              <p role="status">正在加载探索卡片…</p>
            ) : loadError ? (
              <div role="alert" className="explore-empty-error">
                <p>{loadError}</p>
                {refreshButton}
              </div>
            ) : missingTarget ? (
              <>
                <p role="status">这条探索记录已删除或不可用。</p>
                <div className="explore-empty-actions">
                  {snapshot.conversations.length > 0 && (
                    <button
                      type="button"
                      className="explore-button"
                      onClick={() => activate(snapshot.conversations[0].id)}
                    >
                      打开最近的卡片
                    </button>
                  )}
                  {refreshButton}
                </div>
              </>
            ) : undefined
          }
        />
        {!small && rail}
      </div>

      {collection && (
        <ExploreOverlay id="explore-collection" title="整理与沉淀" drawer onClose={closeCollection}>
          <CollectionDrawer
            cards={snapshot.conversations}
            highlights={snapshot.highlights}
            draft={collection}
            onChange={(next) => setCollections((current) => new Map(current).set(collecting, next))}
            onDiscard={() => {
              const next = new Map(collections);
              next.delete(collecting);
              setCollections(next);
              closeCollection();
            }}
            onValidate={validateCollection}
            hasOtherDraft={
              Object.values(drafts).some((text) => text.trim()) ||
              !!(importDraft.title.trim() || importDraft.text.trim()) ||
              hasOtherInsightWork(collections, collecting)
            }
            onOpenLesson={receiptOpener(onOpenLesson)}
            onOpenMemory={receiptOpener(onOpenMemory)}
            online={online}
            busy={busy}
            onClose={closeCollection}
            onSync={(target, cards, text, retryOf, checkId) =>
              run('collect:' + target, (signal) =>
                syncInsight(
                  (path, body) => {
                    signal.throwIfAborted();
                    if (!onlineRef.current || !browserOnline())
                      throw new Error('当前离线，请连接后重试。');
                    return request(settings, path, signal, {
                      collection: true,
                      method: body ? 'POST' : undefined,
                      body,
                    });
                  },
                  target,
                  cards,
                  text,
                  retryOf,
                  checkId,
                ).then((receipt) => {
                  signal.throwIfAborted();
                  // The collection transport bypasses the generic API mutation cache.
                  invalidateAPI(settings, target === 'lesson' ? '/learning/lessons' : '/memory');
                  if (target === 'lesson' && receipt.status === 'generating')
                    setNotice('已提交生成请求，可前往学习页查看进度。');
                  return receipt;
                }),
              )
            }
          />
        </ExploreOverlay>
      )}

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
            panel.name === 'rename' || (panel.name === 'import' && !incoming)
              ? initialField
              : undefined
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
            {panel.name === 'import' && incoming && (
              <>
                <p role="status">已有未导入的草稿。替换后，原草稿的修改和关联将丢失。</p>
                <p>当前草稿 · {importDraft.title || '未命名文献'}</p>
                <p>{incoming.projectCaptureId ? '项目捕获' : '待整理'} · {incoming.title}</p>
                <div className="explore-dialog-actions">
                  <button
                    type="button"
                    className="explore-button"
                    onClick={() => imports.resolve(false)}
                  >
                    保留当前草稿
                  </button>
                  <button
                    type="button"
                    className="explore-button"
                    onClick={() => imports.resolve(true)}
                  >
                    {incoming.projectCaptureId ? '改用项目捕获原文' : '改用待整理原文'}
                  </button>
                </div>
              </>
            )}
            {panel.name === 'import' && !incoming && (
              <>
                {importDraft.projectCaptureId && (
                  <small role="status">
                    来自项目捕获。确认后仅导入标题和正文，原记录不变，不抓取链接。
                  </small>
                )}
                {importDraft.fromInbox && (
                  <small role="status">
                    来自待整理。确认后上传标题和正文，保留本机原件，不抓取链接。
                  </small>
                )}
                <label>
                  文献标题
                  <input
                    ref={initialField}
                    disabled={!!inflight}
                    value={importDraft.title}
                    onChange={(event) =>
                      setImportDraft((value) => ({ ...value, title: event.target.value }))
                    }
                    placeholder="如：论文方法与实验记录"
                  />
                </label>
                {!importDraft.fromInbox && !importDraft.projectCaptureId && (
                  <>
                    <label>
                      从 PDF 提取文本
                      <input
                        type="file"
                        accept=".pdf,application/pdf"
                        disabled={extracting || busy || !!importDraft.text}
                        onChange={(event) => {
                          const file = event.target.files?.[0];
                          event.target.value = '';
                          if (file) void loadPdf(file);
                        }}
                      />
                    </label>
                    <small role="status">
                      {extracting
                        ? '正在本机提取文本…'
                        : '仅提取文字层，请核对顺序和缺页。清空正文后可换文件，确认导入时只上传文本。'}
                    </small>
                  </>
                )}
                <label>
                  文献原文
                  <textarea
                    disabled={extracting || !!inflight}
                    rows={7}
                    value={importDraft.text}
                    onChange={(event) =>
                      setImportDraft((value) => ({
                        ...value,
                        text: event.target.value,
                        fromInbox: value.fromInbox && !!event.target.value,
                        projectCaptureId: event.target.value ? value.projectCaptureId : undefined,
                      }))
                    }
                    placeholder="粘贴长文、文献或 PDF 提取文本。用 [[术语]] 标记可继续深挖的概念。"
                  />
                </label>
                <small
                  className={
                    Array.from(importDraft.text).length > MAX_SOURCE_LENGTH ? 'explore-error' : ''
                  }
                >
                  {Array.from(importDraft.text).length.toLocaleString()} /{' '}
                  {MAX_SOURCE_LENGTH.toLocaleString()}
                </small>
                {(active || importDraft.sourceId) && (
                  <label className="explore-check">
                    <input
                      type="checkbox"
                      disabled={!!inflight}
                      checked={!!importDraft.sourceId}
                      onChange={(event) => {
                        const sourceId = event.target.checked ? active?.id : undefined;
                        setImportDraft((value) => ({ ...value, sourceId }));
                      }}
                    />{' '}
                    {importDraft.sourceId && importDraft.sourceId !== active?.id
                      ? '关联原卡片：' +
                        (snapshot.conversations.find((c) => c.id === importDraft.sourceId)?.title ??
                          '原卡片不可用')
                      : '作为当前卡片的关联卡'}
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
                  disabled={!!inflight}
                  value={renameDraft}
                  readOnly={panel.review === 'missing'}
                  onChange={(event) => setRenameDraft(event.target.value)}
                />
              </label>
            )}
            {panel.name === 'excerpt' && panel.excerpt && (
              <>
                <p>从待消化中移除这条摘录？原文、对话和其他摘录都会保留。</p>
                <blockquote className="explore-excerpt-check" tabIndex={0}>
                  {panel.excerpt.quote}
                </blockquote>
              </>
            )}
            {panel.name === 'rename' && panel.review === 'changed' && (
              <p role="alert">卡片已更新。最新名称为「{panel.card?.title}」，你的输入已保留。</p>
            )}
            {deleting &&
              (dependencies.length || hasBranches ? (
                <>
                  <p>暂时无法删除「{deleting.title}」。</p>
                  {dependencies.length > 0 && (
                    <p>还有 {dependencies.length} 条摘录。可在待消化中核对并移除未消化的摘录。</p>
                  )}
                  {protectedExcerpts && <p>已消化的摘录关联了知识节点，无法在这里移除。</p>}
                  {hasBranches && <p>还有衍生卡片，请先在知识树中核对。</p>}
                </>
              ) : panel.review === 'changed' ? (
                <p role="alert">
                  「{deleting.title}」有新内容，本次未删除。请查看最新对话后再决定。
                </p>
              ) : (
                <p>删除卡片「{deleting.title}」？</p>
              ))}
            {panelError && (
              <p className="explore-error" role="alert">
                {panelError}
              </p>
            )}
            {!(panel.name === 'import' && incoming) && (
              <div className="explore-dialog-actions">
                {panel.card && panelError && panel.review !== 'missing' && (
                  <button
                    type="button"
                    className="explore-button"
                    disabled={busy}
                    onClick={() => void reviewCard(panel)}
                  >
                    重新读取
                  </button>
                )}
                {panel.name === 'excerpt' && panelError && (
                  <button
                    type="button"
                    className="explore-button"
                    disabled={busy}
                    onClick={() => {
                      closePanel();
                      void refresh(settings);
                    }}
                  >
                    重新读取
                  </button>
                )}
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
                  className={`explore-button ${panel.name === 'excerpt' || (deleting && !panel.review && !dependencies.length && !hasBranches) ? 'explore-danger' : 'explore-primary'}`}
                  disabled={
                    extracting ||
                    panel.review === 'missing' ||
                    panel.review === 'unavailable' ||
                    (panel.name === 'model' ? !!inflight : busy)
                  }
                >
                  {inflight ? '正在处理…' : panelButton}
                </button>
              </div>
            )}
          </form>
        </ExploreOverlay>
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

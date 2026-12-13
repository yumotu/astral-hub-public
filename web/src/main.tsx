import { useState, useEffect, useRef, useCallback, useMemo, Suspense } from 'react';
import { lazyPage as lazy } from './shell/lazy-page';
import { createRoot } from 'react-dom/client';
import type { QuestionDrafts } from './explore/question-drafts';
import { createProjectEditors } from './project-editors';
import { createPiWorkspaceDrafts } from './pi-workspace-drafts';
import { createImportWorkspace } from './explore/import-draft';
import type { PaDrafts } from './pa-unsent-drafts';
import { DesktopWindowBar } from './DesktopWindowBar';
import { MobilePanelsProvider, useMobilePanels } from './MobilePanels';
import { PiTasksProvider } from './pi-tasks';
import { resourceScope, warmResourceCache, peekAPI } from './resource-cache';
import { useBackLayer } from './back-navigation';
import {
  Sparkle,
  Puzzle,
  Settings as SettingsIcon,
  ArrowUpRight,
  RefreshCw,
  Check,
  X,
  ChevronRight,
  Menu,
  Sun,
  Moon,
  Search,
  UserRound,
  CalendarCheck,
  ChevronDown,
  MessageSquare,
} from 'lucide-react';
import {
  deck,
  loadEntries,
  loadSettings,
  api,
  mergeEntries,
  dateLabel,
  persistSettings,
  loadPlugins,
  loadPluginLayout,
  persistPluginLayout,
  loadStartupPage,
  persistStartupPage,
  scopedStorageKey,
  loadScopedAI,
} from './data';
import type { Page, Reading, Entry, Settings, Plugin, SyncStatus, AuthSession } from './types';
import type { PluginLayout } from './data';
import { loadSession, persistSession, accountScope, serverIdentity } from './session';
import { AccountPage } from './AccountPage';
import { isInvestmentDemo } from './investment-demo-route';
import type { AssistantOpenRequest } from './PiPage';
import type { SuperAgentFollowRequest } from './SuperAgentPersonalPanel';
import type { FocusRadarItem } from './FocusRadarPage';
import { MobileBottomNav } from './MobileBottomNav';
import { CommandPalette } from './CommandPalette';
import type { PaletteEntry } from './CommandPalette';
import { SettingsPage, type SettingsGroup } from './SettingsPage';
import { DeckThemeContext } from './Cards';
import type { DeckTheme } from './Cards';
import './motion.css';
import './style.css';
import './theme.css';
import './assistant-deepseek.css';
import './assistant-workspace.css';
import './assistant-activity.css';
import './conversation-management.css';
import './file-preview.css';
import { ThemeProvider, useTheme } from './Theme';
import { useNotifications } from './notifications';
import { NotificationButton } from './NotificationCenter';
import { useAgendaCalendarSync } from './useAgendaCalendar';
import { useAgendaReminderLifecycle } from './useAgendaReminder';
import {
  appEntryFromLaunchSearch,
  appDestinationSchema,
  destinationFromNotification,
  type AppDestination,
} from '../../shared/app-entry.mjs';
import { briefingFollowRequest } from '../../shared/notification-target.mjs';
import {
  appEntryInbox,
  EXPLORE_PAGE,
  listenAppEntry,
  type AppEntry,
  type EntryRejection,
  type ShellPage,
} from './app-entry';
import { CaptureInbox, CaptureInboxButton } from './CaptureInbox';
import { AssistantEntry } from './shell/AssistantEntry';
import {
  createCaptureDeliveries,
  createCaptureInbox,
  type CaptureDestination,
  type CaptureEntry,
} from '../../shared/capture-inbox.mjs';
import type { ComposerPrefill } from './ComposerNotice';
import { useUnread, UnreadBadge } from './unread';

import { builtinSidebarPlugins, nav, type SidebarPlugin } from './shell/navigation';
import { SidebarPluginShelf } from './shell/SidebarPluginShelf';
import type { TarotTab } from './TarotViews';
import './notifications.css';
import './icons.css';
import './chat-layout.css';
import './page-kit.css';
import './tarot.css';
import './plugins.css';
import './settings.css';

/** 命令面板快捷键提示：Mac 显示 ⌘，其它平台显示 Ctrl。 */
function shortcutKeyLabel() {
  if (typeof navigator === 'undefined') return 'Ctrl';
  const platform =
    (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ||
    navigator.platform ||
    '';
  return /mac|iphone|ipad|ipod/i.test(platform) ? '⌘' : 'Ctrl';
}

/** 命令面板「最近会话」行：只用到壳层需要的字段。 */
type PaletteConversation = {
  id: string;
  title?: string | null;
  updatedAt: string;
  archivedAt?: string | null;
  active: { origin: 'server' | 'computer' | 'remote'; nativeId: string };
};

function App({ resetDemo }: { resetDemo?: () => void }) {
  const [connection, setConnection] = useState<Settings>(() => {
    const s = loadSettings();
    return { ...s, ...loadScopedAI(accountScope(s, loadSession(s))) };
  });
  const [session, setSession] = useState<AuthSession | null>(() => loadSession(connection));
  useAgendaReminderLifecycle({ ...connection, sessionToken: session?.token }, session?.user.id);
  function changeSession(next: AuthSession | null) {
    persistSession(next);
    setSession(next);
    // 登录前可能刚保存了新的服务器地址，用队列中的最新连接配置绑定会话。
    setConnection((current) => {
      const clean = next ? { ...current, token: '', remember: false } : current;
      const scope = accountScope(clean, next);
      const scoped = scope === current.aiScope ? clean : { ...clean, ...loadScopedAI(scope) };
      persistSettings(scoped);
      return scoped;
    });
  }
  function saveConnection(s: Settings) {
    let next = { ...s, sessionToken: undefined };
    if (serverIdentity(next) !== serverIdentity(connection))
      next = { ...next, ...loadScopedAI(accountScope(next, loadSession(next))) };
    persistSettings(next);
    setConnection(next);
    if (serverIdentity(next) !== serverIdentity(connection)) setSession(loadSession(next));
  }
  // 减动效标记：motion.css 的循环动画停止规则依赖 html[data-motion="reduced"]。
  useEffect(() => {
    const root = document.documentElement;
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => {
      if (query.matches) root.setAttribute('data-motion', 'reduced');
      else root.removeAttribute('data-motion');
    };
    sync();
    query.addEventListener('change', sync);
    return () => {
      query.removeEventListener('change', sync);
      root.removeAttribute('data-motion');
    };
  }, []);
  const scope = accountScope(connection, session);
  return (
    <MobilePanelsProvider key={scope}>
      <PiTasksProvider
        key={resourceScope({ ...connection, sessionToken: session?.token })}
        settings={{ ...connection, sessionToken: session?.token }}
        enabled={!!session}
      >
        <Workspace
          key={scope}
          scope={scope}
          resetDemo={resetDemo}
          session={session}
          settings={{ ...connection, sessionToken: session?.token }}
          changeSession={changeSession}
          saveConnection={saveConnection}
        />
      </PiTasksProvider>
    </MobilePanelsProvider>
  );
}
const captureDeliveries = createCaptureDeliveries();
let signedOutEntry: { server: string; capture?: CaptureEntry } | null = null;

function Workspace({
  scope,
  resetDemo,
  session,
  settings,
  changeSession,
  saveConnection,
}: {
  scope: string;
  resetDemo?: () => void;
  session: AuthSession | null;
  settings: Settings;
  changeSession: (s: AuthSession | null) => void;
  saveConnection: (s: Settings) => void;
}) {
  const [dphExecutionId,setDphExecutionId] = useState<string|null>(null);
  const [startupPage, setStartupPage] = useState(() => loadStartupPage(scope));
  // seq 每次递增：已经停在设置页时再次定位到同一分组，也要重新滚动过去。
  const [settingsGroupRequest, setSettingsGroupRequest] = useState<{ group: SettingsGroup; seq: number } | null>(null);
  const settingsGroupSeq = useRef(0);
  const homePage = startupPage === 'conversation' ? 'pi' : startupPage;
  const [page, setPage] = useState<ShellPage>(() =>
    (() => {
      const demo = new URLSearchParams(location.search).get('demo');
      if (demo === 'mail-schedule') return 'workspace';
      if (demo === 'superagent') return 'superagent';
      if (demo === 'investment') return 'investment';
      if (demo === 'yushe') return 'yushe';
      return homePage === 'personal-agent' && !session ? 'account' : homePage;
    })(),
  );
  const mobilePreview = new URLSearchParams(location.search).get('mobile') === '1';
  const [followRequest, setFollowRequest] = useState<SuperAgentFollowRequest>();
  const [recordTarget, setRecordTarget] = useState<
    | { page: 'explore' | 'learning' | 'personal-agent'; id: string }
    | { page: 'workspace'; capture: Extract<CaptureDestination, { kind: 'project' }> }
  >();
  useEffect(() => {
    if (recordTarget && recordTarget.page !== page) setRecordTarget(undefined);
  }, [recordTarget, page]);
  const isConversationPage = page === 'pi' || page === 'superagent' || page === 'focus-radar';
  const investmentScope = JSON.stringify([serverIdentity(settings), session?.user.id || 'guest']);
  const pageHistory = useRef<ShellPage[]>([]);
  const unread = useUnread(settings, !!session);
  const [mailNotice, setMailNotice] = useState<{
    id: string;
    mailbox: string;
    uid: number;
    revision: string;
    uidValidity: string;
  } | null>(null);
  const [contactNotice, setContactNotice] = useState<{ id: string; contactId?: string } | null>(
    null,
  );
  const entryAlive = useRef(true);
  const navigationIntent = useRef(0);
  useEffect(() => {
    entryAlive.current = true;
    return () => {
      entryAlive.current = false;
    };
  }, []);
  const entryIdentity = useRef('');
  entryIdentity.current = `${settings.url}\n${session?.user.id || ''}\n${settings.sessionToken || ''}`;
  const entrySession = useRef(session);
  entrySession.current = session;
  const entryServer = useRef('');
  entryServer.current = serverIdentity(settings);
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  function applyDestination(destination: AppDestination, briefingsPage: 'personal-agent' | 'superagent' = 'personal-agent') {
    if (destination.type === 'page') {
      navigate(destination.page === 'superagent' && destination.view !== 'legacy'
        ? 'personal-agent'
        : destination.page);
      return;
    }
    if (destination.type === 'target') {
      const { target, noticeId } = destination;
      const briefing = briefingFollowRequest(target);
      if (briefing) {
        openPersonal(briefing, briefingsPage);
        return;
      }
      if (target.type === 'mail') {
        navigate('mail');
        setMailNotice({ id: noticeId, ...target });
        return;
      }
      if (target.type !== 'contact' && target.type !== 'contacts') return;
      navigate('social');
      setContactNotice({
        id: noticeId,
        ...(target.type === 'contact' ? { contactId: target.contactId } : {}),
      });
      return;
    }
    openAssistantConversation(destination.id);
  }
  // Links, notification taps and other apps enter here. An entry only opens a page or fills the composer.
  async function openEntry(entry: AppEntry | AppDestination, capture?: CaptureEntry) {
    const intent = ++navigationIntent.current;
    if (entry.type === 'draft') {
      // The text belongs to the account that was signed in when it arrived.
      const draft = { ...entry, id: capture?.id ?? crypto.randomUUID(), owner: session?.user.id || '', server: serverIdentity(settings) };
      setComposerPrefills((queue) => queue.some((item) => item.id === draft.id) ? queue : [...queue, draft]);
      setPausedShare('');
      if (capture && session) setIncomingCaptures((entries) => [capture, ...entries]);
      setPage('pi');
      return;
    }
    if (entry.type !== 'notification') {
      applyDestination(entry);
      return;
    }
    const identity = entryIdentity.current;
    const current = () => entryAlive.current && entryIdentity.current === identity &&
      navigationIntent.current === intent;
    const value = await api<{ notification: import('./notifications').AppNotification }>(
      settings,
      '/notifications/' + entry.id,
    ).catch((cause) => {
      if (current()) throw cause;
    });
    // A newer tap or a manual navigation supersedes both late destinations and late errors.
    if (!current()) return;
    if (value?.notification?.id !== entry.id) throw new Error('通知记录不匹配，请重新打开。');
    applyDestination(destinationFromNotification(value.notification));
  }
  const openEntryRef = useRef(openEntry);
  openEntryRef.current = openEntry;
  const notifications = useNotifications(settings, session?.user.id, openEntry);
  const phoneCalendar = useAgendaCalendarSync(settings, session?.user.id);
  // App is keyed by account scope. Keep unconfirmed shares in memory only.
  const [composerPrefills, setComposerPrefills] = useState<ComposerPrefill[]>([]);
  const [pausedShare, setPausedShare] = useState('');
  const [assistantOpenRequest, setAssistantOpenRequest] = useState<AssistantOpenRequest | null>(null);
  const [incomingCaptures, setIncomingCaptures] = useState<CaptureEntry[]>([]);
  // Lets the sign-in page say that a shared text is waiting for the account.
  const [shareWaiting, setShareWaiting] = useState(false);
  useEffect(() => {
    // Web and desktop launch links keep their addresses and share the entry handling.
    const entry = session ? appEntryFromLaunchSearch(location.search) : null;
    if (entry) void openEntryRef.current(entry).catch(() => {});
  }, [session?.user.id, settings.url]);
  useEffect(
    () =>
      listenAppEntry(
        (entry, capture) => {
          if (capture) {
            if (!captureDeliveries.accept(capture.id)) return;
            if (entrySession.current) {
              try {
                if (createCaptureInbox(localStorage, entryServer.current, entrySession.current.user.id).has(capture.id)) return;
              } catch {
                // The existing composer can still receive text when local storage fails.
              }
            }
          }
          const ready = appEntryInbox.receive(entry, !!entrySession.current);
          signedOutEntry = !ready ? { server: entryServer.current, capture } : null;
          if (!ready) {
            setShareWaiting(appEntryInbox.waiting()?.type === 'draft');
            navigateRef.current('account');
            return;
          }
          void openEntryRef.current(ready, capture).catch(() => {});
        },
        undefined,
        (reason: EntryRejection) =>
          setNotice(
            reason === 'blank'
              ? '分享的内容是空白的，没有带入。'
              : '只能带入文字，这次分享的内容不支持。',
          ),
      ),
    [],
  );
  useEffect(() => {
    if (!session) return;
    const entry = appEntryInbox.take();
    const waiting = signedOutEntry;
    signedOutEntry = null;
    if (entry) {
      setShareWaiting(false);
      if (waiting?.server !== serverIdentity(settings)) return;
      void openEntryRef.current(entry, waiting?.capture).catch(() => {});
    }
  }, [session?.user.id, settings.url]);
  const { appearance, toggle: toggleTheme } = useTheme();
  const [deckTheme, setDeckTheme] = useState<DeckTheme>(() => {
    try {
      return localStorage.getItem('astral.deckTheme') === 'modern' ? 'modern' : 'classic';
    } catch {
      return 'classic';
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem('astral.deckTheme', deckTheme);
    } catch {}
  }, [deckTheme]);
  const { displayPanel: mobilePanel, setPanel: setMobilePanel, sectionTrigger } = useMobilePanels();
  const mobileNav = mobilePanel === 'workspace';
  const setMobileNav = (open: boolean) => setMobilePanel(open ? 'workspace' : null);
  const [activePluginId, setActivePluginId] = useState('');
  const [entries, setEntries] = useState<Entry[]>(() => loadEntries(scope));
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [notice, setNotice] = useState('');
  const [syncing, setSyncing] = useState(false);
  const [lastSync, setLastSync] = useState('');
  const [plugins, setPlugins] = useState<Plugin[]>(() => loadPlugins(scope));
  const [pluginSync, setPluginSync] = useState<'idle' | 'loading' | 'error'>('idle');
  const [pluginLayout, setPluginLayout] = useState<PluginLayout>(() => loadPluginLayout(scope));
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [caretakerUnread, setCaretakerUnread] = useState(0);
  const legacyCaretaker = page === 'superagent' || page === 'focus-radar';
  useEffect(() => {
    // The visible legacy page supplies the same badge while it owns the subscription.
    if (!session || legacyCaretaker) return;
    const controller = new AbortController();
    let refreshing = false;
    let queued = false;
    const refresh = async () => {
      if (controller.signal.aborted || document.hidden) return;
      if (refreshing) {
        queued = true;
        return;
      }
      refreshing = true;
      try {
        const { unreadCount } = await api<{ unreadCount: number }>(
          settings, '/focus-radar/unread', undefined, 'GET', false,
          { fresh: true, signal: controller.signal, timeout: 15000 },
        );
        if (!controller.signal.aborted) setCaretakerUnread(unreadCount);
      } catch {
      } finally {
        refreshing = false;
        if (queued) {
          queued = false;
          void refresh();
        }
      }
    };
    void refresh();
    const timer = window.setInterval(refresh, 12000);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('astral:unread-change', refresh);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('astral:unread-change', refresh);
    };
  }, [legacyCaretaker, session, settings]);
  const [recentConversationSnapshot, setRecentConversations] = useState<{
    scope: string; rows: PaletteConversation[];
  }>();
  const paletteScope = session ? JSON.stringify([serverIdentity(settings), session.user.id]) : '';
  const recentConversations = recentConversationSnapshot?.scope === paletteScope
    ? recentConversationSnapshot.rows : undefined;
  const entriesRef = useRef(entries);
  const syncLock = useRef(false);
  const history = entries
    .filter((e) => !e.deleted && e.data)
    .map((e) => e.data!)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  useEffect(() => {
    entriesRef.current = entries;
    try {
      localStorage.setItem(scopedStorageKey('entries', scope), JSON.stringify(entries));
    } catch {
      setNotice('设备存储已满，最新记录未能持久保存。请先导出记录。');
    }
  }, [entries]);
  useEffect(() => {
    if (notice) {
      const t = setTimeout(() => setNotice(''), 6500);
      return () => clearTimeout(t);
    }
  }, [notice]);
  const syncPlugins = useCallback(async (s: Settings) => {
    setPluginSync('loading');
    try {
      const p = await api<{ plugins: Plugin[] }>(s, '/plugins');
      setPlugins((current) => [
        ...new Map([...current, ...p.plugins].map((p) => [p.id, p])).values(),
      ]);
      setPluginSync('idle');
    } catch {
      setPluginSync('error');
    }
  }, []);
  const refresh = useCallback(
    async (s: Settings) => {
      const result = await api<SyncStatus>(s, '/status');
      setStatus(result);
      // 插件列表读不到不等于服务器没连上：连接状态保留，插件页单独提示重新同步。
      await syncPlugins(s);
      return result;
    },
    [syncPlugins],
  );
  useEffect(() => {
    setStatus(null);
    if (settings.sessionToken || settings.token) refresh(settings).catch(() => setStatus(null));
  }, [settings, refresh]);
  const sync = useCallback(
    async (quiet = false) => {
      if (syncLock.current) return;
      syncLock.current = true;
      setSyncing(true);
      try {
        const snapshot = entriesRef.current;
        let remote: Entry[] = [];
        for (let i = 0; i < Math.max(snapshot.length, 1); i += 25) {
          const response = await api<{ entries: Entry[] }>(settings, '/sync', {
            entries: snapshot.slice(i, i + 25),
          });
          remote = response.entries;
        }
        setEntries((current) => mergeEntries(current, remote));
        setLastSync(new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }));
        if (!quiet) setNotice('记录已与个人服务器同步。');
      } catch (e) {
        if (!quiet) setNotice((e as Error).message);
      } finally {
        syncLock.current = false;
        setSyncing(false);
      }
    },
    [settings],
  );
  useEffect(() => {
    if (!settings.autoSync || !(settings.sessionToken || settings.token)) return;
    const run = () => {
      if (document.visibilityState === 'visible') void sync(true);
    };
    run();
    const timer = setInterval(run, 30000);
    window.addEventListener('online', run);
    window.addEventListener('focus', run);
    return () => {
      clearInterval(timer);
      window.removeEventListener('online', run);
      window.removeEventListener('focus', run);
    };
  }, [settings.autoSync, settings.token, sync]);
  function saveReading(r: Reading) {
    setEntries((es) =>
      es.some((e) => e.id === r.id) ? es : [...es, { id: r.id, deleted: false, data: r }],
    );
    setNotice('已存入你的占卜手记。');
  }
  useEffect(() => {
    try {
      localStorage.setItem(scopedStorageKey('plugins', scope), JSON.stringify(plugins));
    } catch {
      setNotice('插件未能保存，请检查本机存储空间。');
    }
  }, [plugins]);
  useEffect(() => {
    try {
      persistPluginLayout(scope, pluginLayout);
    } catch {
      setNotice('插件布局未能保存，请检查本机存储空间。');
    }
  }, [pluginLayout, scope]);
  // Cmd+K / Ctrl+K 打开命令面板；输入法组字与按住连发不触发。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat) return;
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      if (event.key.toLowerCase() !== 'k' || document.querySelector('.yushe-confirm:modal')) return;
      event.preventDefault();
      setPaletteOpen((open) => !open);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
  useBackLayer(paletteOpen, () => setPaletteOpen(false), 95);
  // 面板打开后读取最近更新的对话：先用缓存快照，再用最新结果替换；失败时不新增条目。
  useEffect(() => {
    if (!paletteOpen || !session) return;
    let live = true;
    const path = '/assistant/conversations?targets=deferred';
    const pick = (rows: PaletteConversation[] | undefined) => {
      const seen = new Set<string>();
      return [...(rows || [])]
        .filter((row) => !row.archivedAt && !!row.active?.nativeId)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .filter((row) => {
          const key = `${row.active.origin}:${row.active.nativeId}`;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        })
        .slice(0, 6);
    };
    const cached = peekAPI<{ conversations: PaletteConversation[] }>(settings, path);
    if (cached) setRecentConversations({ scope: paletteScope, rows: pick(cached.conversations) });
    void api<{ conversations: PaletteConversation[] }>(settings, path, undefined, undefined, false, {
      fresh: true,
      timeout: 12000,
    })
      .then((result) => {
        if (live) setRecentConversations({ scope: paletteScope, rows: pick(result.conversations) });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [paletteOpen, session, settings, paletteScope]);
  function saveSettings(s: Settings) {
    saveConnection(s);
    setNotice('本机设置已保存，AI 密钥不会同步。');
  }
  function navigate(p: ShellPage, group?: SettingsGroup) {
    ++navigationIntent.current;
    if (p === 'pet') p = homePage;
    if (!session && (p === 'personal-agent' || p === 'superagent' || p === 'focus-radar')) p = 'account';
    if (p === 'mail') setMailNotice(null);
    if (p === 'social') setContactNotice(null);
    if (p === 'superagent' || p === 'personal-agent') setFollowRequest(undefined);
    if (p !== page) pageHistory.current = [...pageHistory.current.slice(-19), page];
    if (p === 'settings' && group) {
      settingsGroupSeq.current += 1;
      setSettingsGroupRequest({ group, seq: settingsGroupSeq.current });
    }
    setPage(p);
    setMobileNav(false);
    // 定位到分组时由设置页自己滚动到目标，不再先滚回页面顶部。
    if (p !== 'settings' || !group) window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  function openPersonal(
    request: SuperAgentFollowRequest,
    destination: 'personal-agent' | 'superagent' = page === 'superagent' ? 'superagent' : 'personal-agent',
  ) {
    navigate(destination);
    setFollowRequest(request);
  }
  // Scoped to this Workspace, never serialized with account settings or restored on reload.
  const unsentDrafts = useMemo<PaDrafts>(() => ({ entries: new Map() }), [scope, session?.user.id]);
  const questionDrafts = useMemo<QuestionDrafts>(
    () => new Map(),
    [scope, session?.user.id, settings.url, settings.sessionToken],
  );
  const projectEditors = useMemo(createProjectEditors, [scope, session?.user.id, settings.url, settings.sessionToken]);
  const piDrafts = useMemo(createPiWorkspaceDrafts, [scope, session?.user.id, settings.url, settings.sessionToken]);
  const exploreImports = useMemo(createImportWorkspace, [scope, session?.user.id, settings.url, settings.sessionToken]);
  function openRecord(page: 'explore' | 'learning' | 'personal-agent', id: string) {
    setRecordTarget({ page, id });
    navigate(page);
  }
  const personalAgentProps = {
    unsentDrafts,
    onOpenConnection: () => navigate('settings', 'connection'),
    initialMemoryId: recordTarget?.page === 'personal-agent' ? recordTarget.id : undefined,
    scope,
    settings,
    connected: !!status,
    followRequest,
    onAssistant: () => navigate('pi'),
    onLegacy: () => {
      navigate('superagent');
      setFollowRequest(followRequest);
    },
    onNavigate: navigate,
    onOpenRecord: openRecord,
    onNotice: setNotice,
    onOpenSource: openFocusRadarSource,
    onOpenTask: openSubagentConversation,
    onOpenNavigation: () => setMobileNav(true),
  };
  function openPlugin(id: string) {
    setActivePluginId(id);
    navigate('plugins');
  }
  function openFocusRadarSource(item: FocusRadarItem) {
    if (!item.target) return;
    const target = item.target;
    const destination = appDestinationSchema.safeParse(
      target.type === 'assistant'
        ? { type: 'conversation', id: target.conversationId, taskId: target.taskId }
        : { type: 'target', target, noticeId: item.noticeId },
    );
    if (destination.success) applyDestination(destination.data, 'superagent');
  }
  function openAssistantConversation(
    nativeId: string,
    origin?: AssistantOpenRequest['origin'],
  ) {
    if (session) {
      setAssistantOpenRequest({ nativeId, origin, owner: session.user.id, server: serverIdentity(settings) });
    }
    navigate('pi');
  }
  function openSubagentConversation(
    conversationId: string,
    origin: 'server' | 'computer' | 'remote' | 'dph' = 'server',
  ) {
    if (origin === 'dph') {
      setDphExecutionId(conversationId);
      return;
    }
    openAssistantConversation(conversationId, origin);
  }
  const sidebarPlugins: SidebarPlugin[] = [
    ...builtinSidebarPlugins.map((plugin) => plugin.id === 'mail' ? { ...plugin, badge: unread.mail?.count ?? 0 } : plugin),
    ...plugins.map((plugin) => ({
      id: plugin.id,
      name: plugin.name,
      description: plugin.description,
      page: 'plugins' as Page,
      builtin: false,
      icon: Puzzle,
    })),
  ];
  useBackLayer(
    page !== 'pi',
    () => {
      if (page === 'plugins' && activePluginId) {
        setActivePluginId('');
        return;
      }
      ++navigationIntent.current;
      setPage(pageHistory.current.pop() || 'pi');
      setMobilePanel(null);
      window.scrollTo({ top: 0 });
    },
    10,
  );
  const tarotActive = ['tarot', 'gallery', 'history'].includes(page);
  // 切换塔罗分页时整个页面会重新挂载，用这个标记记住“切换后把焦点放到新标签上”。
  const tarotTabFocus = useRef(false);
  // 顶栏面包屑与命令面板共用的页面名称。
  const pageLabel = tarotActive
    ? '塔罗'
    : page === 'plugins' && activePluginId
      ? plugins.find((p) => p.id === activePluginId)?.name || '插件'
      : (
          {
            pi: '智能助手',
            superagent: 'SuperAgent',
            'personal-agent': '星屿',
            workspace: '工作台',
            [EXPLORE_PAGE]: '探索',
            mail: '邮件',
            investment: '投资研究',
            'focus-radar': '关注雷达',
            learning: '学习',
            yushe: '鱼社管家',
            social: '联系人',
            plugins: '插件管理',
            account: '我的账号',
            settings: '连接与设置',
          } as Record<string, string>
        )[page];
  const shortcutKey = shortcutKeyLabel();
  const shellActions = (
    <div className="topbar-actions">
      <button
        type="button"
        className="cmdk-trigger"
        aria-label="打开命令面板"
        aria-haspopup="dialog"
        aria-expanded={paletteOpen}
        title={`打开命令面板（${shortcutKey} K）`}
        onClick={() => setPaletteOpen(true)}
      >
        <Search size={16} aria-hidden="true" />
        <span className="cmdk-trigger-keys" aria-hidden="true">
          <kbd>{shortcutKey}</kbd>
          <kbd>K</kbd>
        </span>
      </button>
      <NotificationButton model={notifications} />
      <CaptureInboxButton />
      {page !== EXPLORE_PAGE && (
        <button
          className="global-theme-toggle"
          aria-label={appearance === 'dark' ? '切换为浅色主题' : '切换为深色主题'}
          onClick={toggleTheme}
        >
          {appearance === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
          <span>{appearance === 'dark' ? '浅色' : '深色'}</span>
        </button>
      )}
      <button
        className={`connection-pill ${status ? 'connected' : ''}`}
        aria-label={status ? '个人服务器已连接，打开连接设置' : '连接个人服务器'}
        onClick={() => navigate('settings', 'connection')}
      >
        <span className="connection-dot" />
        <span className="connection-label">{status ? '个人服务器已连接' : '连接个人服务器'}</span>
        <ArrowUpRight size={12} />
      </button>
    </div>
  );
  // 命令面板的动作经由 ref 调用，避免 useMemo 捕获过期的闭包。
  const paletteActions = useRef({
    navigate,
    openPlugin,
    openSubagentConversation,
    toggleTheme,
    openPersonal,
  });
  paletteActions.current = {
    navigate,
    openPlugin,
    openSubagentConversation,
    toggleTheme,
    openPersonal,
  };
  const paletteEntries = useMemo<PaletteEntry[]>(() => {
    const pageEntries: PaletteEntry[] = nav.map((item) => ({
      key: `page:${item.id}`,
      group: '页面',
      label: item.label,
      hint: item.description,
      icon: <item.icon size={16} />,
      keywords: item.id === 'personal-agent' ? '管家 SuperAgent PA Chronicle 记忆 关怀' : item.description,
      run: () => paletteActions.current.navigate(item.id),
    }));
    pageEntries.push(
      {
        key: 'page:settings',
        group: '页面',
        label: '连接与设置',
        hint: '服务器、助手与通知',
        icon: <SettingsIcon size={16} />,
        keywords: '设置 连接 服务器 助手 通知',
        run: () => paletteActions.current.navigate('settings'),
      },
      {
        key: 'page:account',
        group: '页面',
        label: '我的账号',
        hint: '资料与登录',
        icon: <UserRound size={16} />,
        keywords: '账号 登录 头像 资料',
        run: () => paletteActions.current.navigate('account'),
      },
      {
        key: 'page:plugins',
        group: '页面',
        label: '插件管理',
        hint: '安装与管理插件',
        icon: <Puzzle size={16} />,
        keywords: '插件 安装 管理',
        run: () => paletteActions.current.navigate('plugins'),
      },
    );
    const pluginEntries: PaletteEntry[] = [
      ...builtinSidebarPlugins.map((plugin) => ({
        key: `plugin:${plugin.id}`,
        group: '插件' as const,
        label: plugin.name,
        hint: plugin.description,
        icon: <plugin.icon size={16} />,
        keywords: plugin.description,
        run: () => paletteActions.current.navigate(plugin.page),
      })),
      ...plugins.map((plugin) => ({
        key: `plugin:${plugin.id}`,
        group: '插件' as const,
        label: plugin.name,
        hint: plugin.description || '自定义插件',
        icon: <Puzzle size={16} />,
        keywords: plugin.description,
        run: () => paletteActions.current.openPlugin(plugin.id),
      })),
    ];
    const conversationEntries: PaletteEntry[] = (recentConversations || []).map((conversation) => ({
      key: `conversation:${conversation.active.origin}:${conversation.active.nativeId}`,
      group: '最近会话',
      label: conversation.title?.trim() || '未命名对话',
      hint: dateLabel(conversation.updatedAt),
      icon: <MessageSquare size={16} />,
      keywords: '最近 会话 对话',
      run: () =>
        paletteActions.current.openSubagentConversation(
          conversation.active.nativeId,
          conversation.active.origin,
        ),
    }));
    const actionEntries: PaletteEntry[] = [
      {
        key: 'action:theme',
        group: '快捷操作',
        label: appearance === 'dark' ? '切换为浅色主题' : '切换为深色主题',
        hint: '立即生效',
        icon: appearance === 'dark' ? <Sun size={16} /> : <Moon size={16} />,
        keywords: '主题 深色 浅色 外观',
        run: () => paletteActions.current.toggleTheme(),
      },
      {
        key: 'action:cycles',
        group: '快捷操作',
        label: '打开个人周期面板',
        hint: '周期简报与跟进',
        icon: <RefreshCw size={16} />,
        keywords: '周期 简报 跟进 superagent',
        run: () => paletteActions.current.openPersonal({ tab: 'briefings' }),
      },
      {
        key: 'action:settings',
        group: '快捷操作',
        label: '打开连接与设置',
        hint: '服务器与助手',
        icon: <SettingsIcon size={16} />,
        keywords: '连接 设置 服务器',
        run: () => paletteActions.current.navigate('settings', 'connection'),
      },
    ];
    return [...pageEntries, ...pluginEntries, ...conversationEntries, ...actionEntries];
  }, [plugins, recentConversations, appearance]);
  const view = (
    <DeckThemeContext.Provider value={deckTheme}>
      <div className={`shell deepseek-shell ${mobilePreview ? 'mobile-preview' : ''}`} data-mobile-panel={mobilePanel || undefined}>
        <aside className={`sidebar ${mobileNav ? 'open' : ''}`} aria-label="星屿导航">
          <button
            className="icon-btn mobile-nav-close"
            aria-label="收起星屿导航"
            onClick={() => setMobileNav(false)}
          >
            <X size={19} />
          </button>
          <a
            href="#"
            className="brand"
            onClick={(e) => {
              e.preventDefault();
              navigate('pi');
            }}
          >
            <span className="brand-symbol">
              <img src="./icon.svg?v=0.8.3" width="28" height="28" alt="" aria-hidden="true" />
            </span>
            <span>
              星屿<small>ASTRAL SPACE</small>
            </span>
          </a>
          <div className="workspace-label">工作空间</div>
          <nav aria-label="主导航">
            {nav.map((n) => (
              <button
                key={n.id}
                type="button"
                className={`nav-item ${page === n.id ? 'active' : ''}`}
                aria-label={n.id === 'personal-agent' && caretakerUnread
                  ? `${n.label}，${caretakerUnread > 99 ? '99+' : caretakerUnread} 条未读`
                  : n.label}
                aria-current={page === n.id ? 'page' : undefined}
                onClick={() => navigate(n.id)}
              >
                <n.icon size={19} aria-hidden="true" />
                <span className="nav-item-copy">
                  <b>{n.label}</b>
                  <small>{n.description}</small>
                </span>
                <span className="nav-rail-label" aria-hidden="true">
                  {n.rail}
                </span>
                {n.id === 'social' && (
                  <UnreadBadge
                    count={(unread.social?.messages || 0) + (unread.social?.requests || 0)}
                    label="条未读消息或联系人申请"
                  />
                )}
                {n.id === 'personal-agent' && (
                  <UnreadBadge count={caretakerUnread} label="条未读动态" />
                )}
                {n.id === 'pi' && <span className="nav-dot" />}
              </button>
            ))}
            <SidebarPluginShelf
              plugins={sidebarPlugins}
              layout={pluginLayout}
              updateLayout={setPluginLayout}
              page={page}
              activePluginId={activePluginId}
              scope={scope}
              openPlugin={(plugin) => {
                if (plugin.builtin) {
                  navigate(plugin.page);
                } else {
                  openPlugin(plugin.id);
                }
              }}
              openManager={() => {
                setActivePluginId('');
                navigate('plugins');
              }}
            />
          </nav>
          <div className="sidebar-bottom">
            {resetDemo && (
              <button type="button" className="full-demo-reset" aria-label="演示模式 · 重置仿真数据" onClick={resetDemo}>
                <RefreshCw size={16} aria-hidden="true" />
                <span>演示模式 · 重置仿真数据</span>
              </button>
            )}
            <button
              className={page === 'settings' ? 'active' : ''}
              title="连接与设置"
              onClick={() => navigate('settings')}
            >
              <SettingsIcon size={18} />
              <span className="sidebar-bottom-label">连接与设置</span>
            </button>
            <button
              className="profile"
              title={session?.user.displayName || '我的个人空间'}
              onClick={() => navigate('account')}
            >
              <div className="avatar">{session?.user.displayName.slice(0, 1) || '屿'}</div>
              <span className="profile-copy">
                {session?.user.displayName || '我的个人空间'}
                <small>{session ? '@' + session.user.username : '登录以连接朋友'}</small>
              </span>
              <span className={`presence ${status ? 'online' : ''}`} />
            </button>
          </div>
        </aside>
        <button
          className={`nav-scrim ${mobileNav ? 'is-open' : ''}`}
          tabIndex={mobileNav ? 0 : -1}
          aria-hidden={!mobileNav}
          aria-label="关闭导航"
          onClick={() => setMobileNav(false)}
        />
        <div
        className={`workspace ${isConversationPage ? 'assistant-workspace' : ''} ${page === 'mail' ? 'mail-workspace' : ''} ${page === 'workspace' ? 'mail-schedule-workspace' : ''} ${page === 'investment' ? 'investment-workspace' : ''} ${page === 'plugins' || page === 'mail' || page === 'workspace' || page === 'investment' || page === 'yushe' ? 'plugin-workspace' : ''} ${page === 'yushe' ? 'yushe-workspace' : ''}`}
        >
          {page !== 'pi' && page !== 'personal-agent' && (
            <header className={`topbar${sectionTrigger ? ' has-section-trigger' : ''}`}>
              <div className="crumb">
                <button
                  className="mobile-menu icon-btn"
                  aria-label="打开导航"
                  onClick={() => setMobileNav(true)}
                >
                  <Menu size={22} />
                </button>
                <span>我的空间</span>
                <ChevronRight size={13} />
                <b>{pageLabel}</b>
                {sectionTrigger && (
                  <button
                    type="button"
                    className="page-section-trigger"
                    aria-haspopup="dialog"
                    aria-expanded={mobilePanel === 'sections'}
                    aria-label={`打开${sectionTrigger.title}`}
                    onClick={() => setMobilePanel(mobilePanel === 'sections' ? null : 'sections')}
                  >
                    <span className="page-section-trigger-label">{sectionTrigger.label}</span>
                    {!!sectionTrigger.badge && (
                      <span className="page-section-trigger-badge">
                        {sectionTrigger.badge > 99 ? '99+' : sectionTrigger.badge}
                      </span>
                    )}
                    <ChevronDown size={15} aria-hidden="true" />
                  </button>
                )}
              </div>
              {shellActions}
            </header>
          )}
          <main
            className={tarotActive ? 'tarot-main page-kit' : isConversationPage ? 'assistant-main' : page === 'mail' ? 'mail-main' : page === 'workspace' ? 'mail-schedule-main' : page === 'investment' ? 'investment-main' : page === 'yushe' ? 'yushe-main' : page === 'plugins' ? 'plugins-main page-kit' : ''}
            data-panel-swipe={!isConversationPage ? '' : undefined}
            key={page === 'plugins' ? `${page}:${activePluginId}` : page}
          >
            <Suspense fallback={<PageLoading label={pageLabel} />}>
              {tarotActive && (
                <TarotHeader
                  page={page as TarotTab}
                  counts={{ gallery: deck.length, history: history.length }}
                  syncLabel={
                    lastSync ? `最近同步于 ${lastSync}` : '记录保存在当前设备，可同步至个人服务器'
                  }
                  theme={deckTheme}
                  navigate={navigate}
                  focusTab={tarotTabFocus}
                />
              )}
              {tarotActive ? (
                <div id="tarot-panel" role="tabpanel" aria-labelledby={`tarot-tab-${page}`}>
                  {page === 'tarot' ? (
                    <Tarot
                      aiConfigured={
                        settings.aiMode === 'local' ? !!settings.apiKey.trim() : !!status?.aiConfigured
                      }
                      settings={settings}
                      save={saveReading}
                      openSettings={() => navigate('settings', 'connection')}
                    />
                  ) : page === 'gallery' ? (
                    <Gallery theme={deckTheme} onThemeChange={setDeckTheme} />
                  ) : page === 'history' ? (
                    <History
                      readings={history}
                      remove={(id) => {
                        setEntries((es) =>
                          es.map((e) => (e.id === id ? { id, deleted: true, data: null } : e)),
                        );
                        setNotice('已删除记录；同步后其他设备也会删除。');
                      }}
                      start={() => navigate('tarot')}
                      sync={() => sync()}
                      syncing={syncing}
                    />
                  ) : null}
                </div>
              ) : page === 'plugins' ? (
                <Plugins
                  selectedId={activePluginId}
                  openPlugin={openPlugin}
                  openTarot={() => navigate('tarot')}
                  openLearning={() => navigate('learning')}
                  plugins={plugins}
                  updatePlugins={setPlugins}
                  settings={settings}
                  theme={appearance}
                  user={session?.user}
                  connected={!!status}
                  pluginSync={pluginSync}
                  syncPlugins={() => void syncPlugins(settings)}
                  notify={setNotice}
                  openSettings={() => navigate('settings', 'connection')}
                />
              ) : page === 'account' ? (
                <AccountPage
                  settings={settings}
                  session={session}
                  changeSession={changeSession}
                  saveSettings={saveSettings}
                  notify={setNotice}
                  loginHint={shareWaiting ? '登录后会把分享的文字带入新对话。' : ''}
                />
              ) : page === 'social' ? (
                <SocialPage
                  offlineDemo={!!resetDemo}
                  openTarget={contactNotice}
                  key={`${serverIdentity(settings)}:${session?.user.id || 'guest'}`}
                  settings={settings}
                  session={session}
                  login={() => navigate('account')}
                  notify={setNotice}
                />
              ) : page === 'pi' ? (
                <AssistantEntry
                  key={piDrafts.instance}
                  workspaceDrafts={piDrafts}
                  settings={settings}
                  session={session}
                  login={() => navigate('account')}
                  shellActions={shellActions}
                  openNavigation={() => setMobileNav(true)}
                  openRequest={assistantOpenRequest}
                  requestShown={(request) => setAssistantOpenRequest((current) => current === request ? null : current)}
                  prefills={composerPrefills}
                  pausedShare={pausedShare}
                  pauseShare={setPausedShare}
                  prefillShown={(id) => setComposerPrefills((queue) => queue.filter((item) => item.id !== id))}
                  nextShare={(id) => setComposerPrefills((queue) =>
                    queue.length > 1 && queue[0].id === id ? [...queue.slice(1), queue[0]] : queue)}
                />
              ) : page === EXPLORE_PAGE ? (
                <Suspense fallback={<p role="status">正在打开探索…</p>}>
                  <ExplorePage
                    questionDrafts={questionDrafts}
                    imports={exploreImports}
                    settings={settings}
                    scope={scope}
                    initialConversationId={recordTarget?.page === 'explore' ? recordTarget.id : undefined}
                    onOpenLesson={(id) => openRecord('learning', id)}
                    onOpenMemory={(id) => openRecord('personal-agent', id)}
                    connected={!!session && !!status}
                    onTheme={toggleTheme}
                    themeLabel={appearance === 'dark' ? '切换为浅色主题' : '切换为深色主题'}
                  />
                </Suspense>
              ) : page === 'personal-agent' ? (
                <Suspense fallback={<p role="status">正在打开 Personal Agent…</p>}>
                  <PersonalAgentPage key={scope} {...personalAgentProps} shellActions={shellActions} />
                </Suspense>
              ) : legacyCaretaker ? (
                <SuperAgentCaretaker connected={!!status}
                  key={`${page}:${scope}`}
                  fullPage
                  initialFollowOpen={page === 'focus-radar'}
                  followRequest={page === 'superagent' ? followRequest : undefined}
                  scope={scope}
                  settings={settings}
                  onNavigate={navigate}
                  onNotice={setNotice}
                  onOpenSource={openFocusRadarSource}
                  onUnreadChange={setCaretakerUnread}
                  onOpenTask={openSubagentConversation}
                  onOpenNavigation={() => setMobileNav(true)}
                />
              ) : page === 'workspace' ? (
                <MailSchedulePage
                  editorStore={projectEditors}
                  openExplore={(source) => {
                    if (exploreImports.offerProject(source)) navigate(EXPLORE_PAGE);
                  }}
                  settings={settings}
                  initialCapture={recordTarget?.page === 'workspace' ? recordTarget.capture : undefined}
                  openMail={() => navigate('mail')}
                  openPersonal={(tab, agendaItemId) => openPersonal({ tab, agendaItemId })}
                  openConversation={(conversationId, title, origin) => {
                    if (origin === 'computer' || origin === 'remote' || origin === 'dph') {
                      openSubagentConversation(conversationId, origin);
                      return;
                    }
                    if (/^[a-f0-9-]{36}$/.test(conversationId)) openAssistantConversation(conversationId);
                    else setNotice(`「${title}」没有可直接打开的对话。`);
                  }}
                />
              ) : page === 'learning' ? (
                <LearningPage
                  key={`${serverIdentity(settings)}:${session?.user.id || 'guest'}`}
                  initialLessonId={recordTarget?.page === 'learning' ? recordTarget.id : undefined}
                  settings={settings}
                  session={session}
                  login={() => navigate('account')}
                />
              ) : page === 'mail' ? (
                <MailPage
                  openTarget={mailNotice}
                  key={`${serverIdentity(settings)}:${session?.user.id || 'guest'}`}
                  settings={settings}
                  session={session}
                  login={() => navigate('account')}
                />
              ) : page === 'investment' ? (
                <InvestmentPage
                  key={investmentScope}
                  settings={settings}
                  scope={investmentScope}
                  onOpenResearch={session ? (nativeId) => openAssistantConversation(nativeId, 'remote') : undefined}
                />
              ) : page === 'yushe' ? (
                <YushePage settings={settings} />
              ) : (
                <SettingsPage
                  admin={session?.user.role === 'owner'}
                  notifications={notifications}
                  settings={settings}
                  save={saveSettings}
                  test={refresh}
                  status={status}
                  sync={() => sync()}
                  syncing={syncing}
                  count={history.length}
                  lastSync={lastSync}
                  notify={setNotice}
                  startupPage={startupPage}
                  groupRequest={settingsGroupRequest}
                  openAccount={() => navigate('account')}
                  setStartupPage={(next) => {
                    persistStartupPage(scope, next);
                    setStartupPage(next);
                    setNotice(next === 'workspace' ? '启动页已设为工作台。' : '启动页已设为上次对话。');
                  }}
                />
              )}
            </Suspense>
            {!isConversationPage && page !== EXPLORE_PAGE && (
              <footer>
                <span>
                  <Sparkle size={12} aria-hidden="true" /> 星屿 · 你的智能工作空间
                </span>
                <span>连接助手、朋友与你的工具。</span>
              </footer>
            )}
          </main>
        </div>
        {phoneCalendar.notice ? (
          <div className="toast" role="status">
            <CalendarCheck size={17} />
            <button type="button" className="sa-calendar-toast-text"
              onClick={() => { phoneCalendar.dismiss(); openPersonal({ tab: 'agenda' }); }}>{phoneCalendar.notice}</button>
            <button aria-label="关闭通知" onClick={phoneCalendar.dismiss}>
              <X size={14} />
            </button>
          </div>
        ) : notice && (
          <div className="toast" role="status">
            <Check size={17} />
            {notice}
            <button aria-label="关闭通知" onClick={() => setNotice('')}>
              <X size={14} />
            </button>
          </div>
        )}
        {dphExecutionId && (
          <Suspense fallback={<PageLoading label="执行记录" />}>
            <SuperAgentDphExecution settings={settings} taskId={dphExecutionId} onClose={() => setDphExecutionId(null)} />
          </Suspense>
        )}
        <MobileBottomNav
          page={page}
          moreOpen={mobileNav}
          unread={{
            social: (unread.social?.messages || 0) + (unread.social?.requests || 0),
            mail: unread.mail?.count ?? 0,
            superagent: caretakerUnread,
          }}
          onNavigate={navigate}
          onMore={() => setMobileNav(!mobileNav)}
        />
        <CommandPalette
          open={paletteOpen}
          entries={paletteEntries}
          onClose={() => setPaletteOpen(false)}
        />
      </div>
    </DeckThemeContext.Provider>
  );
  if (!session) return view;
  return (
    <CaptureInbox
      key={JSON.stringify([serverIdentity(settings), session.user.id])}
      server={serverIdentity(settings)}
      owner={session.user.id}
      incoming={incomingCaptures}
      clearIncoming={(id) => setIncomingCaptures((entries) => entries.filter((entry) => entry.id !== id))}
      request={(path, signal, body) => api(
        { ...settings, token: '', sessionToken: session.token }, path, body,
        body ? 'POST' : 'GET', false, { signal, fresh: true },
      )}
      agendaChanged={() => window.dispatchEvent(new Event('astral:agenda-changed'))}
      onOpenAgenda={(agendaItemId) => openPersonal({ tab: 'agenda', agendaItemId }, 'personal-agent')}
      onOpenExplore={(source) => {
        if (exploreImports.offer(source)) navigate(EXPLORE_PAGE);
      }}
      onOpenProject={(capture) => {
        setRecordTarget({ page: 'workspace', capture });
        navigate('workspace');
      }}
    >
      {view}
    </CaptureInbox>
  );
}

function PageLoading({ label }: { label: string }) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const id = window.setTimeout(() => setVisible(true), 180);
    return () => window.clearTimeout(id);
  }, []);
  return visible ? <p role="status">正在打开{label}…</p> : null;
}

const TarotHeader = lazy(() => import('./TarotViews').then(({ TarotHeader }) => ({ default: TarotHeader })));
const Tarot = lazy(() => import('./TarotViews').then(({ Tarot }) => ({ default: Tarot })));
const History = lazy(() => import('./TarotViews').then(({ History }) => ({ default: History })));
const Gallery = lazy(() => import('./Gallery').then(({ Gallery }) => ({ default: Gallery })));
const Plugins = lazy(() => import('./PluginsPage'));
const LearningPage = lazy(() => import('./LearningPage').then(({ LearningPage }) => ({ default: LearningPage })));
const SocialPage = lazy(async () => {
  const [{ SocialPage }] = await Promise.all([import('./SocialPage'), import('./social.css')]);
  return { default: SocialPage };
});
const MailPage = lazy(async () => {
  const [{ MailPage }] = await Promise.all([import('./MailPage'), import('./mail-workspace.css')]);
  return { default: MailPage };
});
const MailSchedulePage = lazy(async () => {
  const [{ MailSchedulePage }] = await Promise.all([import('./MailSchedulePage'), import('./mail-schedule.css')]);
  return { default: MailSchedulePage };
});
const SuperAgentCaretaker = lazy(async () => {
  const [{ SuperAgentCaretaker }] = await Promise.all([import('./SuperAgentCaretaker'), import('./superagent-caretaker.css')]);
  return { default: SuperAgentCaretaker };
});
const SuperAgentDphExecution = lazy(() => import('./SuperAgentDphExecution').then(({ SuperAgentDphExecution }) => ({ default: SuperAgentDphExecution })));
const YushePage = lazy(() => import('./YushePage').then(({ YushePage }) => ({ default: YushePage })));
const loadInvestmentPage = () => Promise.all([import('./InvestmentPage'), import('./investment.css')]).then(([module]) => module);
const InvestmentPage = lazy(() => loadInvestmentPage().then(({ InvestmentPage }) => ({ default: InvestmentPage })));
const PersonalAgentPage = lazy(() => import('./PersonalAgentPage'));
const ExplorePage = lazy(() => import('./ExplorePage'));
async function mountApp() {
  const params = new URLSearchParams(location.search);
  const demo = params.get('demo');
  const fullDemo = demo === 'full' || import.meta.env.VITE_FORCE_FULL_DEMO === '1'
    ? (await Promise.all([import('./full-demo-runtime'), import('./full-demo.css')]))[0]
    : null;
  await fullDemo?.installFullDemoRuntime();
  if (!fullDemo && (demo === 'personal-agent' || (demo === 'superagent' && params.get('view') !== 'legacy'))) {
    createRoot(document.getElementById('root')!).render(
      <ThemeProvider>
        <Suspense fallback={<p role="status">正在打开 Personal Agent…</p>}>
          <PersonalAgentPage demo />
        </Suspense>
      </ThemeProvider>,
    );
    return;
  }
  if (!fullDemo && isInvestmentDemo()) {
    const { InvestmentDemoPreview } = await loadInvestmentPage();
    createRoot(document.getElementById('root')!).render(<ThemeProvider><InvestmentDemoPreview /></ThemeProvider>);
    return;
  }
  // Hydrate local display data before the first component state initializer
  // reads it. This performs no network request and restores no authorization.
  const settings = loadSettings();
  const session = loadSession(settings);
  if (session?.token || settings.token)
    await warmResourceCache({ ...settings, sessionToken: session?.token });
  createRoot(document.getElementById('root')!).render(
    <ThemeProvider>
      <DesktopWindowBar />
      <App resetDemo={fullDemo?.resetFullDemo} />
    </ThemeProvider>,
  );
}
void mountApp();

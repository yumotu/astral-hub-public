import React, { useState, useEffect, useRef, useCallback, useMemo, lazy, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { DesktopWindowBar } from './DesktopWindowBar';
import { MobilePanelsProvider, useMobilePanels, useOptionalMobilePanels } from './MobilePanels';
import { PageSectionPanel } from './PageSectionPanel';
import { PiTasksProvider } from './pi-tasks';
import { resourceScope, warmResourceCache, peekAPI } from './resource-cache';
import { useBackLayer } from './back-navigation';
import {
  Sparkles,
  Sparkle,
  Layers,
  BookOpen,
  Puzzle,
  Settings as SettingsIcon,
  ArrowUpRight,
  ArrowRight,
  ArrowLeft,
  RefreshCw,
  Cloud,
  Check,
  Plus,
  X,
  Download,
  Trash2,
  Wifi,
  ChevronRight,
  Menu,
  LoaderCircle,
  Sun,
  Moon,
  Shield,
  Copy,
  Search,
  GalleryVerticalEnd,
  Users,
  Bot,
  UserRound,
  Mail,
  Eye,
  EyeOff,
  WandSparkles,
  Pencil,
  CheckCircle2,
  LineChart,
  CalendarDays,
  CalendarCheck,
  GripVertical,
  ChevronUp,
  ChevronDown,
  Fish,
  Radar,
  Orbit,
  MessageSquare,
  ChevronLeft,
  LayoutGrid,
  CircleAlert,
  Ellipsis,
} from 'lucide-react';
import {
  deck,
  spreads,
  loadEntries,
  loadSettings,
  api,
  localDraw,
  mergeEntries,
  dateLabel,
  validateSettings,
  persistSettings,
  loadPlugins,
  loadPluginLayout,
  persistPluginLayout,
  loadStartupPage,
  persistStartupPage,
  scopedStorageKey,
  loadScopedAI,
} from './data';
import { pluginSchema } from '../../shared/deck.mjs';
import examplePlugin from '../../server/plugins/journal.example.json';
import type {
  Page,
  Reading,
  Entry,
  Settings,
  Plugin,
  Spread,
  SyncStatus,
  AuthSession,
  User,
} from './types';
import type { PluginLayout } from './data';
import { loadSession, persistSession, accountScope, serverIdentity } from './session';
import { AccountPage } from './AccountPage';
import { isInvestmentDemo } from './investment-demo-route';
import { saveUnifiedSelection, unifiedSelectionKey } from '../../shared/unified-selection.mjs';
import type { SuperAgentFollowRequest } from './SuperAgentPersonalPanel';
import type { FocusRadarItem } from './FocusRadarPage';
import { PluginPackageImport, PluginPackagePage, PluginPackages } from './PluginPackages';
import type { PackageNotice, PackageView } from './PluginPackages';
import { MobileBottomNav } from './MobileBottomNav';
import { CommandPalette } from './CommandPalette';
import type { PaletteEntry } from './CommandPalette';
import { interpretReading, runAIPlugin, tarotQuestions } from './ai';
import { SettingsPage, type SettingsGroup } from './SettingsPage';
import { Gallery } from './Gallery';
import { CardVisual, DeckThemeContext } from './Cards';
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
import {
  createCaptureDeliveries,
  createCaptureInbox,
  type CaptureEntry,
} from '../../shared/capture-inbox.mjs';
import type { ComposerPrefill } from './ComposerNotice';
import { useUnread, UnreadBadge } from './unread';
import './notifications.css';
import './icons.css';
import './chat-layout.css';
import './page-kit.css';
import './tarot.css';
import './plugins.css';
import './settings.css';

type SidebarPlugin = {
  id: string;
  name: string;
  description: string;
  page: Page;
  builtin: boolean;
  icon: typeof Layers;
  badge?: number;
};

const builtinSidebarPlugins: SidebarPlugin[] = [
  { id: 'tarot', name: '塔罗', description: '抽牌、图鉴与手记', page: 'tarot', builtin: true, icon: Layers },
  { id: 'mail', name: '邮件', description: '收件箱与邮件助手', page: 'mail', builtin: true, icon: Mail },
  { id: 'investment', name: '投资研究', description: '基金、股票与组合', page: 'investment', builtin: true, icon: LineChart },
  { id: 'builtin:focus-radar', name: '关注雷达', description: 'SuperAgent 动态视图', page: 'focus-radar', builtin: true, icon: Radar },
  { id: 'learning', name: '学习', description: '讲解、练习与错题本', page: 'learning', builtin: true, icon: BookOpen },
  { id: 'yushe', name: '鱼社', description: 'QQ、B站与共享记忆', page: 'yushe', builtin: true, icon: Fish },
];

/** 插件区折叠状态按账号单独保存；写入新的本地键，不改动 astral.plugin-layout 的结构。 */
function pluginShelfStorageKey(scope: string) {
  return scopedStorageKey('plugin-shelf', scope);
}
function loadPluginShelfCollapsed(scope: string) {
  try {
    return localStorage.getItem(pluginShelfStorageKey(scope)) === 'collapsed';
  } catch {
    return false;
  }
}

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

function CardBack({ small = false }: { small?: boolean }) {
  return (
    <img
      className={`card-back-image ${small ? 'small' : ''}`}
      src="./cards/back.svg"
      alt="星屿牌背 · 星轨与月相"
      draggable={false}
    />
  );
}
function FaceCard({ card, index }: { card: Reading['cards'][number]; index: number }) {
  const info = deck.find((c) => c.id === card.id)!;
  return (
    <div className="face-wrap" style={{ animationDelay: `${index * 0.12}s` }}>
      <div className="position-label">
        0{index + 1} <span>{card.position}</span>
      </div>
      <CardVisual id={card.id} className={card.reversed ? 'is-reversed' : ''} />
      <span className="orientation">
        {card.reversed ? '逆位 · 换一个角度' : '正位 · 顺着这份能量'}
      </span>
    </div>
  );
}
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
    localStorage.setItem(
      `astral.pi.last:${settings.url}:${session?.user.id || 'guest'}`,
      destination.id,
    );
    window.dispatchEvent(
      new CustomEvent('astral-open-pi', { detail: { conversationId: destination.id } }),
    );
    navigate('pi');
  }
  // Links, notification taps and other apps enter here. An entry only opens a page or fills the composer.
  async function openEntry(entry: AppEntry | AppDestination, capture?: CaptureEntry) {
    if (entry.type === 'draft') {
      // The text belongs to the account that was signed in when it arrived.
      setComposerPrefill({ ...entry, id: capture?.id ?? crypto.randomUUID(), owner: session?.user.id || '' });
      if (capture && session) setIncomingCaptures((entries) => [capture, ...entries]);
      setPage('pi');
      return;
    }
    if (entry.type !== 'notification') {
      applyDestination(entry);
      return;
    }
    const identity = entryIdentity.current;
    const value = await api<{ notification: import('./notifications').AppNotification }>(
      settings,
      '/notifications/' + entry.id,
    );
    // The account may have changed while the request was in flight.
    if (!entryAlive.current || entryIdentity.current !== identity) return;
    applyDestination(destinationFromNotification(value.notification));
  }
  const openEntryRef = useRef(openEntry);
  openEntryRef.current = openEntry;
  const notifications = useNotifications(settings, session?.user.id, openEntry);
  const phoneCalendar = useAgendaCalendarSync(settings, session?.user.id);
  const [composerPrefill, setComposerPrefill] = useState<ComposerPrefill | null>(null);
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
  const [recentConversations, setRecentConversations] = useState<PaletteConversation[]>([]);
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
    if (cached) setRecentConversations(pick(cached.conversations));
    void api<{ conversations: PaletteConversation[] }>(settings, path, undefined, undefined, false, {
      fresh: true,
      timeout: 12000,
    })
      .then((result) => {
        if (live) setRecentConversations(pick(result.conversations));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [paletteOpen, session, settings]);
  function saveSettings(s: Settings) {
    saveConnection(s);
    setNotice('本机设置已保存，AI 密钥不会同步。');
  }
  function navigate(p: ShellPage, group?: SettingsGroup) {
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
  function openPersonal(request: SuperAgentFollowRequest, destination: 'personal-agent' | 'superagent' = 'superagent') {
    navigate(destination);
    setFollowRequest(request);
  }
  const personalAgentProps = {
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
  function openSubagentConversation(conversationId: string, origin: 'server' | 'computer' | 'remote' | 'dph' = 'server') {
    if(origin==='dph'){setDphExecutionId(conversationId);return;}
    if (session) {
      const key = unifiedSelectionKey(serverIdentity(settings), session.user.id);
      if (!saveUnifiedSelection(localStorage, key, { origin, nativeId: conversationId })) {
        setNotice('对话位置未能保存，请从项目列表打开。');
        return;
      }
      localStorage.removeItem(key + ':preparation-selection');
    }
    if (origin !== 'server') { navigate('pi'); return; }
    applyDestination({ type: 'conversation', id: conversationId });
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
            'personal-agent': 'Personal Agent',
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
  // 图标栏形态只显示图标与短标签。
  const nav: { id: ShellPage; label: string; rail: string; description: string; icon: typeof Orbit }[] = [
    { id: 'personal-agent', label: 'Personal Agent', rail: '管家', description: '对话与个人记录', icon: Sparkles },
    {
      id: 'pi',
      label: '智能助手',
      rail: '助手',
      description: 'Pi · DSH 深度会话',
      icon: MessageSquare,
    },
    {
      id: EXPLORE_PAGE,
      label: '探索',
      rail: '探索',
      description: '层级对话与知识锚点',
      icon: Orbit,
    },
    {
      id: 'workspace',
      label: '工作台',
      rail: '工作台',
      description: '日程与待办',
      icon: CalendarDays,
    },
    { id: 'social', label: '联系人', rail: '联系人', description: '消息与好友申请', icon: Users },
  ];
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
    const conversationEntries: PaletteEntry[] = recentConversations.map((conversation) => ({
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
          {page !== 'pi' && (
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
            <Suspense fallback={<PageLoading label={pageLabel} />}>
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
                <PiPage
                  key={`${serverIdentity(settings)}:${session?.user.id || 'guest'}`}
                  settings={settings}
                  session={session}
                  login={() => navigate('account')}
                  shellActions={shellActions}
                  openNavigation={() => setMobileNav(true)}
                  prefill={composerPrefill}
                  prefillShown={() => setComposerPrefill(null)}
                />
              ) : page === EXPLORE_PAGE ? (
                <Suspense fallback={<p role="status">正在打开探索…</p>}>
                  <ExplorePage
                    settings={settings}
                    scope={scope}
                    connected={!!session && !!status}
                    onTheme={toggleTheme}
                    themeLabel={appearance === 'dark' ? '切换为浅色主题' : '切换为深色主题'}
                  />
                </Suspense>
              ) : page === 'personal-agent' ? (
                <Suspense fallback={<p role="status">正在打开 Personal Agent…</p>}>
                  <PersonalAgentPage key={scope} {...personalAgentProps} />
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
                  settings={settings}
                  openMail={() => navigate('mail')}
                  openPersonal={(tab, agendaItemId) => openPersonal({ tab, agendaItemId })}
                  openConversation={(conversationId, title, origin) => {
                    if (origin === 'computer' || origin === 'remote' || origin === 'dph') {
                      openSubagentConversation(conversationId, origin);
                      return;
                    }
                    navigate('pi');
                    if (/^[a-f0-9-]{36}$/.test(conversationId)) {
                      localStorage.setItem(
                        `astral.pi.last:${settings.url}:${session?.user.id || 'guest'}`,
                        conversationId,
                      );
                      window.dispatchEvent(
                        new CustomEvent('astral-open-pi', { detail: { conversationId } }),
                      );
                    } else setNotice(`「${title}」没有可直接打开的对话。`);
                  }}
                />
              ) : page === 'learning' ? (
                <LearningPage
                  key={`${serverIdentity(settings)}:${session?.user.id || 'guest'}`}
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
                  onOpenResearch={session ? (nativeId) => {
                    const key = unifiedSelectionKey(serverIdentity(settings), session.user.id);
                    if (!saveUnifiedSelection(localStorage, key, { origin: 'remote', nativeId })) {
                      setNotice('无法切换到此 DPH 对话，请从对话列表打开。');
                      return;
                    }
                    // Deselect any preparation overlay while retaining its draft journal.
                    localStorage.removeItem(key + ':preparation-selection');
                    navigate('pi');
                  } : undefined}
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
    >
      {view}
    </CaptureInbox>
  );
}

function SidebarPluginShelf({
  plugins,
  layout,
  updateLayout,
  page,
  activePluginId,
  scope,
  openPlugin,
  openManager,
}: {
  plugins: SidebarPlugin[];
  layout: PluginLayout;
  updateLayout: (next: PluginLayout) => void;
  page: ShellPage;
  activePluginId: string;
  scope: string;
  openPlugin: (plugin: SidebarPlugin) => void;
  openManager: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [collapsed, setCollapsed] = useState(() => loadPluginShelfCollapsed(scope));
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  useEffect(() => {
    try {
      localStorage.setItem(pluginShelfStorageKey(scope), collapsed ? 'collapsed' : 'expanded');
    } catch {}
  }, [collapsed, scope]);
  const byId = new Map(plugins.map((plugin) => [plugin.id, plugin]));
  const orderedIds = [
    ...layout.order.filter((id) => byId.has(id)),
    ...plugins.map((plugin) => plugin.id).filter((id) => !layout.order.includes(id)),
  ];
  const ordered = orderedIds.map((id) => byId.get(id)!).filter(Boolean);
  const hidden = new Set(layout.hidden);
  const visible = ordered.filter((plugin) => !hidden.has(plugin.id));
  const hiddenPlugins = ordered.filter((plugin) => hidden.has(plugin.id));
  function patchLayout(patch: Partial<PluginLayout>) {
    updateLayout({ ...layout, ...patch });
  }
  function reorder(fromId: string, toId: string) {
    if (fromId === toId) return;
    const from = orderedIds.indexOf(fromId);
    const to = orderedIds.indexOf(toId);
    if (from < 0 || to < 0) return;
    const next = [...orderedIds];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    patchLayout({ order: next });
  }
  function moveVisible(pluginId: string, offset: -1 | 1) {
    const index = visible.findIndex((plugin) => plugin.id === pluginId);
    const target = visible[index + offset];
    if (index < 0 || !target) return;
    reorder(pluginId, target.id);
  }
  function hide(pluginId: string) {
    patchLayout({ hidden: [...new Set([...layout.hidden, pluginId])] });
  }
  function show(pluginId: string) {
    patchLayout({ hidden: layout.hidden.filter((id) => id !== pluginId) });
  }
  return (
    <section
      className={`sidebar-plugin-shelf ${editing ? 'is-editing' : ''}`}
      aria-label="插件入口"
      data-collapsed={collapsed ? 'true' : 'false'}
    >
      <div className="sidebar-plugin-heading">
        <div>
          <span>插件</span>
          <small>{visible.length} 个已载入</small>
        </div>
        <div className="sidebar-plugin-heading-actions">
          <button
            type="button"
            className="sidebar-plugin-collapse"
            aria-label={collapsed ? '展开插件入口' : '折叠插件入口'}
            aria-expanded={!collapsed}
            onClick={() => setCollapsed((value) => !value)}
          >
            {collapsed ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
          </button>
          <button
            type="button"
            className={editing ? 'is-active' : ''}
            aria-label={editing ? '完成插件整理' : '整理插件入口'}
            onClick={() => setEditing((value) => !value)}
          >
            {editing ? <Check size={15} /> : <Pencil size={14} />}
          </button>
          <button type="button" aria-label="载入插件" onClick={openManager}>
            <Plus size={16} />
          </button>
        </div>
      </div>
      <div className="sidebar-plugin-list">
        {visible.map((plugin, index) => {
          const Icon = plugin.icon;
          return (
            <div
              className={`sidebar-plugin-entry ${dragOverId === plugin.id ? 'is-drag-over' : ''}`}
              key={plugin.id}
              draggable={editing}
              onDragStart={(event) => {
                if (!editing) return;
                setDraggedId(plugin.id);
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('text/plain', plugin.id);
              }}
              onDragOver={(event) => {
                if (!editing || !draggedId || draggedId === plugin.id) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = 'move';
                setDragOverId(plugin.id);
              }}
              onDragLeave={() => {
                if (dragOverId === plugin.id) setDragOverId(null);
              }}
              onDrop={(event) => {
                event.preventDefault();
                const fromId = draggedId || event.dataTransfer.getData('text/plain');
                if (fromId) reorder(fromId, plugin.id);
                setDraggedId(null);
                setDragOverId(null);
              }}
              onDragEnd={() => {
                setDraggedId(null);
                setDragOverId(null);
              }}
            >
              {editing && <GripVertical className="sidebar-plugin-grip" size={15} aria-label="拖动排序" />}
              <button
                type="button"
                className={`sidebar-plugin-button ${page === plugin.page && (plugin.builtin || activePluginId === plugin.id) ? 'active' : ''}`}
                aria-label={`打开插件 ${plugin.name}`}
                aria-current={page === plugin.page && (plugin.builtin || activePluginId === plugin.id) ? 'page' : undefined}
                onClick={() => openPlugin(plugin)}
              >
                <span className="sidebar-plugin-icon"><Icon size={17} /></span>
                <span className="sidebar-plugin-copy"><b>{plugin.name}</b><small>{plugin.description}</small></span>
                {typeof plugin.badge === 'number' && plugin.badge > 0 ? <UnreadBadge count={plugin.badge} label="封收件箱未读邮件" /> : plugin.builtin ? <span className="sidebar-plugin-state" aria-label="内置插件" /> : <span className="sidebar-plugin-custom">自定义</span>}
              </button>
              {editing && (
                <div className="sidebar-plugin-edit-actions">
                  <button type="button" aria-label={`将插件 ${plugin.name} 上移`} disabled={index === 0} onClick={() => moveVisible(plugin.id, -1)}><ChevronUp size={13} /></button>
                  <button type="button" aria-label={`将插件 ${plugin.name} 下移`} disabled={index === visible.length - 1} onClick={() => moveVisible(plugin.id, 1)}><ChevronDown size={13} /></button>
                  <button type="button" aria-label={`隐藏插件 ${plugin.name}`} onClick={() => hide(plugin.id)}><EyeOff size={13} /></button>
                </div>
              )}
            </div>
          );
        })}
      </div>
      {editing && hiddenPlugins.length > 0 && (
        <div className="sidebar-plugin-hidden">
          <div className="sidebar-plugin-hidden-heading">已隐藏</div>
          {hiddenPlugins.map((plugin) => {
            const Icon = plugin.icon;
            return (
              <div className="sidebar-plugin-hidden-item" key={plugin.id}>
                <span className="sidebar-plugin-icon"><Icon size={15} /></span>
                <span>{plugin.name}</span>
                <button type="button" aria-label={`显示插件 ${plugin.name}`} onClick={() => show(plugin.id)}><Eye size={14} /></button>
              </div>
            );
          })}
        </div>
      )}
      {!editing && <button type="button" className="sidebar-plugin-manage" onClick={openManager}><Plus size={15} />载入或管理插件</button>}
    </section>
  );
}

const TAROT_TABS = [
  { id: 'tarot', label: '抽牌', description: '选牌阵，提出问题', icon: WandSparkles },
  { id: 'gallery', label: '图鉴', description: '78 张牌的含义', icon: LayoutGrid },
  { id: 'history', label: '手记', description: '每次占卜的记录', icon: BookOpen },
] as const;
type TarotTab = (typeof TAROT_TABS)[number]['id'];

/** 抽牌、图鉴、手记三个分页共用的页头和分段标签。 */
function TarotHeader({
  page,
  counts,
  syncLabel,
  theme,
  navigate,
  focusTab,
}: {
  page: TarotTab;
  counts: { gallery: number; history: number };
  syncLabel: string;
  theme: DeckTheme;
  navigate: (page: Page) => void;
  /** 方向键切换分页后，把焦点移到新的标签上。 */
  focusTab: { current: boolean };
}) {
  const mobilePanels = useOptionalMobilePanels();
  const index = TAROT_TABS.findIndex((t) => t.id === page);
  const head =
    page === 'tarot'
      ? {
          eyebrow: 'A LITTLE CLARITY WITHIN',
          title: ['向内看，', '答案自会浮现。'],
          sub: '让一场小小的抽牌，成为与自己认真对话的开始。',
        }
      : page === 'gallery'
        ? {
            eyebrow:
              theme === 'classic'
                ? 'RIDER · WAITE · SMITH · CLASSIC TAROT'
                : 'THE INNER CONSTELLATION · ORIGINAL TAROT',
            title: ['一副牌，', '七十八种看见。'],
            sub:
              theme === 'classic'
                ? '人物、旅途与古老象征。用经典韦特的七十八幅场景，重新看见此刻。'
                : '星屿 · 内在星图。以星轨、自然与古老符号，描绘属于此刻的内心风景。',
          }
        : {
            eyebrow: 'LITTLE NOTES, GENTLE GROWTH',
            title: ['把每次看见，', '留给以后的自己。'],
            sub: `共 ${counts.history} 篇手记 · ${syncLabel}`,
          };
  useEffect(() => {
    if (!focusTab.current) return;
    focusTab.current = false;
    document.getElementById(`tarot-tab-${page}`)?.focus();
  }, []);
  function tabKeys(e: React.KeyboardEvent) {
    const last = TAROT_TABS.length - 1;
    const target =
      e.key === 'ArrowRight'
        ? Math.min(last, index + 1)
        : e.key === 'ArrowLeft'
          ? Math.max(0, index - 1)
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? last
              : index;
    if (target === index) return;
    e.preventDefault();
    focusTab.current = true;
    navigate(TAROT_TABS[target].id);
  }
  return (
    <>
      {mobilePanels && (
        <PageSectionPanel
          title="塔罗栏目"
          trigger={TAROT_TABS[index]?.label ?? '抽牌'}
          sections={TAROT_TABS.map(({ id, label, description, icon: Icon }) => ({
            id,
            label,
            description,
            icon: <Icon size={19} aria-hidden="true" />,
            ...(id === 'gallery'
              ? { count: counts.gallery }
              : id === 'history'
                ? { count: counts.history }
                : {}),
          }))}
          active={page}
          onSelect={(id) => navigate(id as TarotTab)}
        />
      )}
      <header className="tarot-head">
        <div className="eyebrow">
          <span aria-hidden="true" />
          {head.eyebrow}
        </div>
        <h1 className="tarot-title">
          <span>{head.title[0]}</span> <em>{head.title[1]}</em>
        </h1>
        <p>{head.sub}</p>
      </header>
      <div
        className="tarot-tabs"
        role="tablist"
        aria-label="塔罗功能"
        style={{ '--tab': index } as React.CSSProperties}
      >
        <span className="tarot-tabs-pill" aria-hidden="true" />
        {TAROT_TABS.map((t) => (
          <button
            key={t.id}
            id={`tarot-tab-${t.id}`}
            type="button"
            role="tab"
            aria-selected={page === t.id}
            aria-controls="tarot-panel"
            tabIndex={page === t.id ? 0 : -1}
            className="tarot-tab"
            onClick={() => navigate(t.id)}
            onKeyDown={tabKeys}
          >
            {t.id === 'tarot' ? (
              <WandSparkles aria-hidden="true" />
            ) : t.id === 'gallery' ? (
              <LayoutGrid aria-hidden="true" />
            ) : (
              <BookOpen aria-hidden="true" />
            )}
            <span>{t.label}</span>
            {t.id !== 'tarot' && (
              <span className="tarot-tab-count page-num">
                {t.id === 'gallery' ? counts.gallery : counts.history}
              </span>
            )}
          </button>
        ))}
      </div>
    </>
  );
}

function Tarot({
  aiConfigured,
  settings,
  save,
  openSettings,
}: {
  aiConfigured: boolean;
  settings: Settings;
  save: (r: Reading) => void;
  openSettings: () => void;
}) {
  const [spread, setSpread] = useState<Spread>('three');
  const [question, setQuestion] = useState('');
  const [reading, setReading] = useState<Reading | null>(null);
  const [selected, setSelected] = useState<number[]>([]);
  const [phase, setPhase] = useState<'idle' | 'drawing' | 'revealed' | 'result'>('idle');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const resultRef = useRef<HTMLElement>(null);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [suggestionState, setSuggestionState] = useState<'idle' | 'loading' | 'ready' | 'error'>(
    'idle',
  );
  const [suggestionError, setSuggestionError] = useState('');
  const suggestionRequest = useRef(0);
  const previousSuggestions = useRef<string[]>([]);
  async function refreshSuggestions() {
    if (!aiConfigured) return;
    const request = ++suggestionRequest.current;
    setSuggestionState('loading');
    setSuggestionError('');
    try {
      const result = await tarotQuestions(settings, previousSuggestions.current);
      if (suggestionRequest.current !== request) return;
      previousSuggestions.current = result.questions;
      setSuggestions(result.questions);
      setSuggestionState('ready');
    } catch (e) {
      if (suggestionRequest.current !== request) return;
      setSuggestionState('error');
      setSuggestionError((e as Error).message);
    }
  }
  useEffect(() => {
    previousSuggestions.current = [];
    setSuggestions([]);
    if (aiConfigured) void refreshSuggestions();
    else {
      setSuggestionState('idle');
      setSuggestionError('');
    }
    return () => {
      suggestionRequest.current++;
    };
  }, [
    aiConfigured,
    settings.aiMode,
    settings.model,
    settings.aiScope,
    settings.sessionToken,
    settings.url,
    settings.apiKey,
  ]);
  const count = spreads[spread].positions.length;
  async function start() {
    if (!question.trim()) return;
    setError('');
    setBusy('shuffle');
    try {
      const r = localDraw(question.trim(), spread);
      setReading(r);
      setSelected([]);
      setPhase('drawing');
      setSaved(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }
  function pick(index: number) {
    if (phase !== 'drawing' || selected.includes(index) || selected.length >= count) return;
    const next = [...selected, index];
    setSelected(next);
    if (next.length === count) setPhase('revealed');
  }
  async function analyze() {
    if (!reading) return;
    setBusy('analyze');
    setError('');
    try {
      const r = await interpretReading(
        settings,
        saved ? { ...reading, id: crypto.randomUUID() } : reading,
      );
      setReading(r);
      setPhase('result');
      save(r);
      setSaved(true);
      setTimeout(
        () => resultRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
        100,
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }
  function localResult() {
    if (!reading) return;
    setPhase('result');
    if (!saved) {
      save(reading);
      setSaved(true);
    }
    setTimeout(
      () => resultRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
      100,
    );
  }
  function reset() {
    setPhase('idle');
    setReading(null);
    setSelected([]);
    setError('');
    setSaved(false);
    void refreshSuggestions();
  }
  const drawing = phase === 'idle' || phase === 'drawing';
  return (
    <div className="tarot-draw-page" data-phase={phase}>
      <div className="tarot-layout">
        <div className="tarot-column">
          <section className="page-card tarot-card" aria-labelledby="tarot-intention-title">
            <div className="page-card-head">
              <span className="tarot-step page-num" aria-hidden="true">
                01
              </span>
              <h2 id="tarot-intention-title">留一个问题给自己</h2>
              <small className="tarot-head-label">THE INTENTION</small>
            </div>
            <div className="tarot-card-body">
              <div className="tarot-field-head">
                <label className="tarot-label" htmlFor="question">
                  此刻，你想探索什么？
                </label>
                <span className="tarot-note page-num">{question.length} / 1000</span>
              </div>
              <textarea
                id="question"
                className="standard-input tarot-question"
                maxLength={1000}
                value={question}
                disabled={phase !== 'idle'}
                onChange={(e) => setQuestion(e.target.value)}
                placeholder={'关于关系、成长、未来的选择……\n也可以，只是想听听此刻的自己。'}
              />
              <div className="tarot-subhead">
                <span id="tarot-suggestions-label">
                  {suggestionState === 'loading' ? '正在生成推荐问题…' : 'AI 推荐问题'}
                </span>
                <button
                  type="button"
                  className="page-link"
                  onClick={() => void refreshSuggestions()}
                  disabled={!aiConfigured || phase !== 'idle' || suggestionState === 'loading'}
                >
                  <RefreshCw size={14} className={suggestionState === 'loading' ? 'spin' : ''} />
                  换一组
                </button>
              </div>
              {aiConfigured && (
                <div
                  className="tarot-chips"
                  aria-labelledby="tarot-suggestions-label"
                  aria-busy={suggestionState === 'loading'}
                >
                  {suggestionState === 'loading' && !suggestions.length ? (
                    <>
                      <span className="tarot-chip tarot-chip-sk page-sk" />
                      <span className="tarot-chip tarot-chip-sk page-sk" />
                      <span className="tarot-chip tarot-chip-sk page-sk" />
                    </>
                  ) : (
                    suggestions.map((q) => (
                      <button
                        key={q}
                        type="button"
                        className="tarot-chip"
                        disabled={phase !== 'idle'}
                        onClick={() => setQuestion(q)}
                      >
                        <span>{q}</span>
                        <ArrowUpRight size={14} aria-hidden="true" />
                      </button>
                    ))
                  )}
                </div>
              )}
              {suggestionError && (
                <p className="page-help" role="status">
                  <CircleAlert size={14} aria-hidden="true" />
                  <span>{suggestionError}</span>
                </p>
              )}
              {!aiConfigured && (
                <p className="page-help" role="status">
                  <span>
                    连接 AI 后自动生成推荐问题，也可以直接输入。{' '}
                    <button type="button" className="page-link" onClick={openSettings}>
                      连接设置
                      <ArrowUpRight size={14} aria-hidden="true" />
                    </button>
                  </span>
                </p>
              )}
              <div className="tarot-field-head">
                <span className="tarot-label" id="tarot-spread-label">
                  选择你的牌阵
                </span>
                <span className="tarot-note">78 张完整牌组 · 含正逆位</span>
              </div>
              <div
                className="tarot-spreads"
                role="radiogroup"
                aria-labelledby="tarot-spread-label"
              >
                {(['single', 'three'] as Spread[]).map((s) => (
                  <button
                    key={s}
                    type="button"
                    role="radio"
                    aria-checked={spread === s}
                    className="tarot-spread"
                    disabled={phase !== 'idle'}
                    onClick={() => setSpread(s)}
                  >
                    <span className={`tarot-spread-mini ${s}`} aria-hidden="true">
                      <i />
                      {s === 'three' && (
                        <>
                          <i />
                          <i />
                        </>
                      )}
                    </span>
                    <span className="tarot-spread-copy">
                      <b>{spreads[s].name}</b>
                      <small>{s === 'three' ? '过去 · 现在 · 未来' : '一张牌，一份此刻的指引'}</small>
                    </span>
                    <span className="tarot-radio" aria-hidden="true" />
                  </button>
                ))}
              </div>
            </div>
            <div className="tarot-card-foot">
              <span className="tarot-foot-note">
                <Shield size={14} aria-hidden="true" />
                属于你的问题，留在你的空间
              </span>
              {phase === 'idle' && (
                <button
                  type="button"
                  className="primary"
                  disabled={!question.trim() || !!busy}
                  onClick={start}
                >
                  {busy ? (
                    <LoaderCircle size={16} className="spin" aria-hidden="true" />
                  ) : (
                    <Sparkles size={16} aria-hidden="true" />
                  )}
                  {busy ? '正在洗牌' : '开始抽牌'}
                </button>
              )}
            </div>
          </section>

          <section
            ref={resultRef}
            className="page-card tarot-card"
            aria-labelledby="tarot-draw-title"
          >
            <div className="page-card-head">
              <span className="tarot-step page-num" aria-hidden="true">
                02
              </span>
              <h2 id="tarot-draw-title">
                {phase === 'idle'
                  ? '让直觉，选一张牌'
                  : phase === 'drawing'
                    ? `轻触牌面，选出 ${count} 张牌`
                    : '你抽到的，是此刻的回声'}
              </h2>
              <small>
                {phase === 'drawing'
                  ? `${selected.length} / ${count} 张已选`
                  : phase === 'idle'
                    ? '静心 · 默念 · 抽牌'
                    : `${spreads[reading?.spread || spread].name} · ${reading?.cards.length ?? count} 张牌`}
              </small>
            </div>
            <div className="tarot-card-body tarot-draw-body" data-phase={phase}>
              {drawing ? (
                <>
                  <div className={`card-fan ${phase === 'drawing' ? 'selectable' : ''}`}>
                    {Array.from({ length: 7 }, (_, i) => (
                      <button
                        key={i}
                        type="button"
                        className={`fan-card ${selected.includes(i) ? 'picked' : ''}`}
                        style={{ '--i': i - 3 } as React.CSSProperties}
                        disabled={phase !== 'drawing' || selected.includes(i)}
                        onClick={() => pick(i)}
                        aria-label={`抽取第 ${i + 1} 张牌`}
                      >
                        <CardBack />
                        {selected.includes(i) && (
                          <span className="picked-label">
                            <Check size={17} aria-hidden="true" />
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                  <p className="tarot-callout">
                    <Sparkles size={15} aria-hidden="true" />
                    {phase === 'idle'
                      ? '把问题轻放在心里，准备好了就开始吧。'
                      : '没有标准答案，选择让你停留的那张。'}
                  </p>
                  {phase === 'drawing' && (
                    <button type="button" className="page-link" onClick={reset}>
                      <RefreshCw size={14} aria-hidden="true" />
                      重新整理思绪
                    </button>
                  )}
                </>
              ) : (
                reading && (
                  <ReadingView
                    reading={reading}
                    actions={
                      <>
                        <button
                          type="button"
                          className="primary"
                          disabled={!!busy || !aiConfigured}
                          onClick={analyze}
                        >
                          {busy === 'analyze' ? (
                            <LoaderCircle size={16} className="spin" aria-hidden="true" />
                          ) : (
                            <Sparkles size={16} aria-hidden="true" />
                          )}
                          {busy === 'analyze'
                            ? '正在细读你的牌阵…'
                            : saved && reading.source === 'deepseek'
                              ? '重新生成解读'
                              : 'DeepSeek 为我解读'}
                        </button>
                        {saved ? (
                          <span className="page-pill" data-tone="success" role="status">
                            已存入手记
                          </span>
                        ) : (
                          <button
                            type="button"
                            className="secondary"
                            disabled={!!busy}
                            onClick={localResult}
                          >
                            查看本地牌义并保存
                          </button>
                        )}
                        <button type="button" className="page-link" disabled={!!busy} onClick={reset}>
                          <RefreshCw size={14} aria-hidden="true" />
                          新的一次抽牌
                        </button>
                      </>
                    }
                  >
                    {!aiConfigured && (
                      <p className="page-help">
                        <span>
                          {settings.aiMode === 'server'
                            ? '连接个人服务器后即可解读；API Key 由服务器保管。'
                            : '在本机填写 DeepSeek 密钥，即可直连解读。'}{' '}
                          <button type="button" className="page-link" onClick={openSettings}>
                            去设置
                            <ArrowUpRight size={14} aria-hidden="true" />
                          </button>
                        </span>
                      </p>
                    )}
                  </ReadingView>
                )
              )}
              {error && (
                <p className="page-alert" role="alert">
                  {error}
                </p>
              )}
            </div>
            <div className="tarot-card-foot">
              <span className="tarot-foot-note">
                塔罗是一面镜子，帮助你看见可能；人生的方向，始终由你掌握。
              </span>
            </div>
          </section>
        </div>
        <aside className="tarot-moment" aria-hidden="true">
          <div className="moment-top">
            <Sun size={18} />
            <span>A MOMENT FOR YOU</span>
            <span><Sparkles size={15} /></span>
          </div>
          <h3>
            先深呼吸，
            <br />
            再听见心里的声音。
          </h3>
          <p>
            不必急着找到正确答案。
            <br />
            把注意力轻轻带回自己，
            <br />
            让直觉带你走近此刻。
          </p>
          <div className="moment-art">
            <div className="moon-shape" />
            <div className="horizon h1" />
            <div className="horizon h2" />
            <Sparkles className="mstar one" size={24} />
            <Sparkles className="mstar two" size={16} />
          </div>
          <small>THE UNIVERSE WITHIN YOU</small>
        </aside>
      </div>
    </div>
  );
}

/** 抽好的牌与对应的解读。宽度足够时牌面在左、解读在右，窄屏上下排列。 */
function ReadingView({
  reading,
  actions,
  children,
  showQuestion = true,
}: {
  reading: Reading;
  actions?: React.ReactNode;
  children?: React.ReactNode;
  /** 手记详情已经把问题作为标题显示，不再重复一遍。 */
  showQuestion?: boolean;
}) {
  return (
    <div className="tarot-result" data-count={reading.cards.length}>
      {showQuestion && <p className="tarot-quote">“ {reading.question} ”</p>}
      <div className="tarot-result-grid">
        <div className="tarot-result-cards">
          <div className="revealed-cards">
            {reading.cards.map((c, i) => (
              <FaceCard key={c.id} card={c} index={i} />
            ))}
          </div>
        </div>
        <div className="tarot-result-body">
          <ReadingDetail reading={reading} />
          {actions && <div className="tarot-actions">{actions}</div>}
          {children}
        </div>
      </div>
    </div>
  );
}

function ReadingDetail({ reading }: { reading: Reading }) {
  const ai = !!reading.analysis;
  return (
    <section className="tarot-reading" aria-label={ai ? '给你的解读' : '来自牌面的提醒'}>
      <div className="page-card-head tarot-reading-head">
        <Sparkles size={16} aria-hidden="true" />
        <h2>{ai ? '给你的解读' : '来自牌面的提醒'}</h2>
        <span className="page-pill" data-tone={ai ? 'accent' : undefined}>
          {ai ? `AI 解读 · ${reading.model || 'AI'}` : '本地牌义 · 非 AI 解读'}
        </span>
      </div>
      <p className="tarot-summary">
        {reading.analysis?.summary ||
          '这些是牌面的象征词，试着观察：哪些与你的现状产生共鸣？哪些让你想换个角度看待问题？'}
      </p>
      <div className="tarot-interpretations">
        {reading.cards.map((c, i) => {
          const info = deck.find((d) => d.id === c.id)!;
          return (
            <article key={c.id}>
              <span className="tarot-interpretation-no page-num" aria-hidden="true">
                {String(i + 1).padStart(2, '0')}
              </span>
              <div>
                <h3>
                  {reading.analysis?.cards[i]?.title ||
                    `${c.position} · ${info.name}（${c.reversed ? '逆位' : '正位'}）`}
                </h3>
                <p>
                  {reading.analysis?.cards[i]?.text || (c.reversed ? info.reversed : info.upright)}
                </p>
              </div>
            </article>
          );
        })}
      </div>
      {reading.analysis && (
        <div className="tarot-advice">
          <b>把启发，变成小小的行动</b>
          <ul>
            {reading.analysis.advice.map((a, i) => (
              <li key={i}>{a}</li>
            ))}
          </ul>
        </div>
      )}
      <p className="tarot-reading-note">解读供娱乐与自我反思，请结合现实信息做出判断。</p>
    </section>
  );
}

function History({
  readings,
  remove,
  start,
  sync,
  syncing,
}: {
  readings: Reading[];
  remove: (id: string) => void;
  start: () => void;
  sync: () => void;
  syncing: boolean;
}) {
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<Reading | null>(null);
  const [confirm, setConfirm] = useState('');
  const backRef = useRef<HTMLButtonElement>(null);
  // 打开详情的那篇手记：返回列表后把焦点还给它。
  const openerRef = useRef<string | null>(null);
  useBackLayer(!!selected, close, 40);
  function open(r: Reading) {
    openerRef.current = r.id;
    setSelected(r);
  }
  function close() {
    setSelected(null);
  }
  useEffect(() => {
    if (selected) backRef.current?.focus();
    else if (openerRef.current) {
      (document.querySelector(`.tarot-note[data-note="${openerRef.current}"] .tarot-note-open`) as HTMLButtonElement | null)?.focus();
      openerRef.current = null;
    }
  }, [selected]);
  function download() {
    const blob = new Blob(
      [JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), readings }, null, 2)],
      { type: 'application/json' },
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `astral-readings-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  if (selected)
    return (
      <div className="tarot-history-detail">
        <button ref={backRef} type="button" className="page-link" onClick={close}>
          <ChevronLeft size={14} aria-hidden="true" />
          返回占卜手记
        </button>
        <section className="page-card tarot-card" aria-label="手记详情">
          <div className="tarot-card-body">
            <div className="tarot-note-meta">
              <time dateTime={selected.createdAt}>{dateLabel(selected.createdAt)}</time>
              <span>{spreads[selected.spread].name}</span>
              <span className="page-pill" data-tone={selected.source === 'deepseek' ? 'accent' : undefined}>
                {selected.source === 'deepseek' ? 'AI 解读' : '本地牌义'}
              </span>
            </div>
            <h2 className="tarot-note-title tarot-note-detail-title">{selected.question}</h2>
            <ReadingView reading={selected} showQuestion={false} />
          </div>
        </section>
      </div>
    );
  const list = readings.filter((r) =>
    (
      r.question + r.cards.map((c) => deck.find((d) => d.id === c.id)?.name).join('')
    ).includes(query.trim()),
  );
  return (
    <div className="tarot-history">
      <div className="tarot-toolbar">
        <div className="tarot-search">
          <Search size={16} aria-hidden="true" />
          <input
            type="text"
            inputMode="search"
            aria-label="搜索占卜手记"
            placeholder="寻找一个问题或一张牌…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <button type="button" className="secondary" onClick={download} disabled={!readings.length}>
          <Download size={16} aria-hidden="true" />
          导出
        </button>
        <button type="button" className="secondary" onClick={sync} disabled={syncing}>
          <RefreshCw className={syncing ? 'spin' : ''} size={16} aria-hidden="true" />
          {syncing ? '正在同步' : '同步记录'}
        </button>
      </div>
      {!readings.length ? (
        <div className="page-card">
          <div className="page-empty">
            <span className="page-empty-icon" aria-hidden="true">
              <BookOpen />
            </span>
            <strong>你的故事，从第一张牌开始</strong>
            <p>完成抽牌并保存解读后，会在这里留下一页。</p>
            <button type="button" className="primary" onClick={start}>
              开始一次抽牌
              <ArrowRight size={16} aria-hidden="true" />
            </button>
          </div>
        </div>
      ) : !list.length ? (
        <div className="page-card">
          <div className="page-empty">
            <span className="page-empty-icon" aria-hidden="true">
              <Search />
            </span>
            <strong>没有找到这篇手记</strong>
            <p>换个问题里的词，或者一张牌的名字试试。</p>
            <button type="button" className="secondary" onClick={() => setQuery('')}>
              清除搜索
            </button>
          </div>
        </div>
      ) : (
        <ul className="tarot-notes">
          {list.map((r) => (
            <li key={r.id} className="page-card tarot-note" data-note={r.id}>
              <div className="tarot-note-meta">
                <time dateTime={r.createdAt}>{dateLabel(r.createdAt)}</time>
                <span className="page-pill" data-tone={r.source === 'deepseek' ? 'accent' : undefined}>
                  {r.source === 'deepseek' ? 'AI 解读' : '本地牌义'}
                </span>
              </div>
              <button
                type="button"
                className="tarot-note-open"
                aria-label={`翻开手记：${r.question}`}
                onClick={() => open(r)}
              >
                <span className="tarot-note-title">{r.question}</span>
                <span className="tarot-note-cards">
                  {r.cards.map((c) => (
                    <span key={c.id} className="tarot-card-name">
                      <i aria-hidden="true"><Sparkles size={11} /></i>
                      {deck.find((d) => d.id === c.id)?.name}
                      <small>{c.reversed ? '逆' : '正'}</small>
                    </span>
                  ))}
                </span>
                <span className="page-link">
                  翻开这一页
                  <ArrowUpRight size={14} aria-hidden="true" />
                </span>
              </button>
              <div className="tarot-note-foot">
                <span>{spreads[r.spread].name}</span>
                {confirm === r.id ? (
                  <span className="tarot-delete" role="group" aria-label="确认删除这篇手记">
                    删除后同步至其他设备
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => {
                        remove(r.id);
                        setConfirm('');
                      }}
                    >
                      确认删除
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label="取消删除"
                      onClick={() => setConfirm('')}
                    >
                      <X size={14} aria-hidden="true" />
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={`删除手记：${r.question}`}
                    onClick={() => setConfirm(r.id)}
                  >
                    <Trash2 size={15} aria-hidden="true" />
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
type PluginErrorScope = 'editor' | 'run' | 'remove';
function Plugins({
  selectedId,
  openPlugin,
  openTarot,
  openLearning,
  plugins,
  updatePlugins,
  settings,
  theme,
  user,
  connected,
  pluginSync,
  syncPlugins,
  notify,
  openSettings,
}: {
  selectedId: string;
  openPlugin: (id: string) => void;
  openTarot: () => void;
  openLearning: () => void;
  plugins: Plugin[];
  updatePlugins: (plugins: Plugin[]) => void;
  settings: Settings;
  theme: 'light' | 'dark';
  user: User | undefined;
  connected: boolean;
  /** 服务器上的插件列表：读取中、读取失败，或没有在读取。没有连接服务器时不会读取。 */
  pluginSync: 'idle' | 'loading' | 'error';
  syncPlugins: () => void;
  notify: (s: string) => void;
  openSettings: () => void;
}) {
  const [editor, setEditor] = useState(false);
  const [manifest, setManifest] = useState(JSON.stringify(examplePlugin, null, 2));
  const [active, setActive] = useState<Plugin | null>(
    () => plugins.find((p) => p.id === selectedId) || null,
  );
  const [input, setInput] = useState('');
  const [output, setOutput] = useState('');
  const [error, setError] = useState<{ scope: PluginErrorScope; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [menu, setMenu] = useState<string | null>(null);
  const [deleting, setDeleting] = useState('');
  const [wishOpen, setWishOpen] = useState(false);
  const [wish, setWish] = useState('');
  const [wishTarget, setWishTarget] = useState<Plugin | null>(null);
  const [wishDraft, setWishDraft] = useState<Plugin | null>(null);
  const [wishBusy, setWishBusy] = useState(false);
  const [wishError, setWishError] = useState('');
  const [wishPreview, setWishPreview] = useState(false);
  const [draggedPluginId, setDraggedPluginId] = useState<string | null>(null);
  const [dragOverPluginId, setDragOverPluginId] = useState<string | null>(null);
  const [packagePage, setPackagePage] = useState<PackageView | null>(null);
  const [packageFlow, setPackageFlow] = useState(false);
  const [packageNotice, setPackageNotice] = useState<PackageNotice | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const wishButton = useRef<HTMLButtonElement | null>(null);
  const editorButton = useRef<HTMLButtonElement | null>(null);
  const panel = editor ? 'editor' : wishOpen ? 'wish' : null;
  // 面板在工具栏下方打开：把视口带到面板，光标直接落进输入框。
  useEffect(() => {
    if (!panel) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const element = panelRef.current;
    element?.scrollIntoView({ block: 'start', behavior: reduce ? 'auto' : 'smooth' });
    element?.querySelector<HTMLTextAreaElement>('textarea')?.focus({ preventScroll: true });
  }, [panel, wishTarget?.id]);
  // 点到卡片菜单以外的地方时收起菜单。
  useEffect(() => {
    if (!menu) return;
    const close = (e: PointerEvent) => {
      if ((e.target as Element | null)?.closest?.('.plugin-menu, .plugin-more')) return;
      setMenu(null);
      setDeleting('');
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [menu]);

  function reorderPlugin(fromId: string, toId: string) {
    if (fromId === toId) return;
    const from = plugins.findIndex((plugin) => plugin.id === fromId);
    const to = plugins.findIndex((plugin) => plugin.id === toId);
    if (from < 0 || to < 0) return;
    const next = [...plugins];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    updatePlugins(next);
  }

  function movePluginBy(pluginId: string, offset: -1 | 1) {
    const index = plugins.findIndex((plugin) => plugin.id === pluginId);
    const target = index + offset;
    if (index < 0 || target < 0 || target >= plugins.length) return;
    reorderPlugin(pluginId, plugins[target].id);
  }
  // 菜单收起后，焦点回到这张卡片的「更多操作」按钮。
  function closeMenu() {
    // 「更多操作」按钮不会随菜单卸载，可以直接把焦点放回去。
    document.getElementById(`plugin-more-${menu ?? ''}`)?.focus();
    setMenu(null);
    setDeleting('');
  }
  // 取消移除后回到菜单，焦点落在「移除」上。
  function cancelRemove(id: string) {
    setDeleting('');
    requestAnimationFrame(() => document.getElementById(`plugin-remove-${id}`)?.focus());
  }
  async function savePlugin(p: Plugin) {
    if (connected) await api(settings, '/plugins', p);
    updatePlugins([...plugins.filter((item) => item.id !== p.id), p]);
  }
  function openWish(target: Plugin | null = null) {
    setWishTarget(target);
    setWish('');
    setWishDraft(null);
    setWishError('');
    setWishPreview(false);
    setWishOpen(true);
    setEditor(false);
    setActive(null);
    setMenu(null);
    setDeleting('');
  }
  function openEditor() {
    setEditor(true);
    setActive(null);
    setError((current) => (current?.scope === 'editor' ? null : current));
    setWishOpen(false);
    setMenu(null);
    setDeleting('');
  }
  function closePanel(which: 'wish' | 'editor') {
    if (which === 'wish') setWishOpen(false);
    else setEditor(false);
    (which === 'wish' ? wishButton : editorButton).current?.focus();
  }
  async function generateWish() {
    if (!connected) {
      setWishError('许愿生成需要个人服务器的 DeepSeek。请先连接服务器，或手动接入 JSON 插件。');
      return;
    }
    if (wish.trim().length < 2) {
      setWishError('再多说一点你想要什么。');
      return;
    }
    setWishBusy(true);
    setWishError('');
    setWishDraft(null);
    try {
      const result = await api<{ plugin: Plugin }>(
        settings,
        wishTarget ? `/plugins/${encodeURIComponent(wishTarget.id)}/wish` : '/plugins/wish',
        { wish: wish.trim() },
      );
      setWishDraft(result.plugin);
    } catch (e) {
      setWishError((e as Error).message);
    } finally {
      setWishBusy(false);
    }
  }
  async function installWish() {
    if (!wishDraft) return;
    setWishError('');
    try {
      const p = pluginSchema.parse(wishDraft);
      await savePlugin(p);
      notify(wishTarget ? '插件已按愿望修改。' : '许愿插件已安装并启用。');
      setWishOpen(false);
      setWishTarget(null);
      setWishDraft(null);
      setWish('');
      wishButton.current?.focus();
    } catch (e) {
      setWishError((e as Error).message);
    }
  }
  async function install() {
    setError((current) => (current?.scope === 'editor' ? null : current));
    setBusy(true);
    try {
      const p = pluginSchema.parse(JSON.parse(manifest));
      await savePlugin(p);
      setEditor(false);
      editorButton.current?.focus();
      notify(connected ? '插件已保存到本机并同步配置。' : '插件已在本机启用，无需服务器即可运行。');
    } catch (e) {
      setError({
        scope: 'editor',
        text: e instanceof SyntaxError ? 'JSON 格式有误，请检查括号和引号。' : (e as Error).message,
      });
    } finally {
      setBusy(false);
    }
  }
  async function run() {
    if (!active) return;
    setError((current) => (current?.scope === 'run' ? null : current));
    setOutput('');
    setBusy(true);
    try {
      setOutput(await runAIPlugin(settings, active, input));
    } catch (e) {
      setError({ scope: 'run', text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }
  async function uninstall(id: string) {
    try {
      if (connected) await api(settings, `/plugins/${id}`, undefined, 'DELETE');
      updatePlugins(plugins.filter((p) => p.id !== id));
      notify('插件已移除。');
    } catch (e) {
      setError({ scope: 'remove', text: (e as Error).message });
    } finally {
      setMenu(null);
      setDeleting('');
    }
  }
  if (packagePage)
    return (
      <PluginPackagePage
        pkg={packagePage}
        settings={settings}
        theme={theme}
        onBack={() => setPackagePage(null)}
      />
    );
  if (packageFlow)
    return (
      <PluginPackageImport
        settings={settings}
        onClose={(notice) => {
          setPackageNotice(notice);
          setPackageFlow(false);
        }}
      />
    );
  const builtinCards = [
  {
    name: '塔罗占卜',
    description: '78 张牌与此刻的你相遇，从牌面里寻找另一种看待生活的方式。',
    meta: '抽牌 · 图鉴 · 手记',
    open: '打开塔罗',
    run: openTarot,
    icon: Layers,
  },
  {
    name: '学习',
    description: '按知识点讲解与练习，选择题精确判分、问答题智能批改，保留错题与复习记录。',
    meta: '讲解 · 练习 · 错题本',
    open: '打开学习',
    run: openLearning,
    icon: BookOpen,
  },
];
  const syncing = connected && pluginSync === 'loading';
  return (
    <>
      <div className={`plugins-head${active ? '' : ' plugins-overview-heading'}`}>
        {active ? (
          <>
            <h1 className="plugins-title">{active.name}</h1>
            <p>{active.description}</p>
          </>
        ) : (
          <>
            <div className="eyebrow">A SPACE THAT GROWS WITH YOU</div>
            <h1 className="plugins-title">
              <span>让工作空间，</span> <em>多一点可能。</em>
            </h1>
            <p>管理已安装的插件，每个插件也可以从左侧直接打开。</p>
          </>
        )}
      </div>
      <PluginPackages
        settings={settings}
        user={user}
        notice={packageNotice}
        onNotice={setPackageNotice}
        onImport={() => setPackageFlow(true)}
        onOpen={(pkg) => {
          setPackageNotice(null);
          setPackagePage(pkg);
        }}
      />
      {!selectedId && (
        <>
          <div className="plugins-toolbar">
            <p className="plugins-count">
              <span className="page-dot" aria-hidden="true" />
              {syncing ? (
                <span role="status">正在同步服务器上的插件…</span>
              ) : (
                <span>
                  <b className="page-num">{plugins.length + builtinCards.length}</b> 个插件 ·
                  同一个 DeepSeek 连接
                </span>
              )}
            </p>
            {plugins.length > 1 && <span className="plugins-order-hint">拖动卡片调整顺序</span>}
            <div className="plugins-actions">
              <button
                type="button"
                className="secondary"
                ref={wishButton}
                aria-expanded={wishOpen}
                aria-controls="plugin-panel-wish"
                onClick={() => (wishOpen ? closePanel('wish') : openWish())}
              >
                <WandSparkles size={16} />
                许愿接入
              </button>
              <button
                type="button"
                className="primary"
                ref={editorButton}
                aria-expanded={editor}
                aria-controls="plugin-panel-editor"
                onClick={() => (editor ? closePanel('editor') : openEditor())}
              >
                <Plus size={16} />
                接入自定义插件
              </button>
            </div>
          </div>
          {connected && pluginSync === 'error' && (
            <div className="page-alert plugins-sync-error" role="alert">
              <CircleAlert size={16} aria-hidden="true" />
              <span>服务器上的插件没有同步下来，本机的插件照常可用。</span>
              <button type="button" className="secondary" onClick={syncPlugins}>
                重新同步
              </button>
            </div>
          )}
          {wishOpen && (
            <section
              className="page-card plugin-panel"
              id="plugin-panel-wish"
              aria-labelledby="plugin-wish-title"
              ref={panelRef}
            >
              <div className="page-card-head">
                <h2 id="plugin-wish-title">
                  <WandSparkles size={16} aria-hidden="true" />
                  {wishTarget ? `许愿修改「${wishTarget.name}」` : '许愿接入一个新插件'}
                </h2>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="关闭许愿面板"
                  onClick={() => closePanel('wish')}
                >
                  <X size={18} />
                </button>
              </div>
              <div className="plugin-panel-body">
                <p className="plugin-help">
                  用一句话说清你想要的能力、语气或输出形式。DeepSeek
                  会生成一份可预览的提示词，不会立即保存。
                </p>
                {wishTarget && (
                  <div className="plugin-target">
                    <Pencil size={14} aria-hidden="true" />
                    正在修改：{wishTarget.name}
                    <span>id 保持不变</span>
                  </div>
                )}
                <label className="field-label" htmlFor="plugin-wish">
                  你的愿望
                </label>
                <textarea
                  id="plugin-wish"
                  className="standard-textarea plugin-wish-input"
                  value={wish}
                  onChange={(e) => {
                    setWish(e.target.value);
                    setWishError('');
                  }}
                  maxLength={2000}
                  aria-invalid={!!wishError}
                  placeholder={
                    wishTarget
                      ? '例如：语气再温柔一点，输出改成三小段，最后留一句给明天的提醒。'
                      : '例如：我想要一个把梦境整理成象征解读的插件，语气安静，不要下结论。'
                  }
                />
                <div className="plugin-examples">
                  <span className="plugin-examples-label">试试：</span>
                  {[
                    '把每天最想记住的一件小事写成温柔的手记',
                    '把梦境整理成象征解读，不要下确定结论',
                    '把零散想法整理成三条可执行的下一步',
                  ].map((example) => (
                    <button
                      type="button"
                      className="secondary"
                      key={example}
                      onClick={() => {
                        setWish(example);
                        setWishError('');
                      }}
                    >
                      {example}
                    </button>
                  ))}
                </div>
                <div className="plugin-panel-actions">
                  <button
                    type="button"
                    className="primary"
                    disabled={wishBusy || !wish.trim() || !connected}
                    onClick={generateWish}
                  >
                    {wishBusy ? (
                      <LoaderCircle className="spin" size={16} />
                    ) : (
                      <WandSparkles size={16} />
                    )}
                    让 DeepSeek 写出提示词
                  </button>
                  {!connected && (
                    <span className="plugin-hint">许愿生成需要连接个人服务器的 DeepSeek。</span>
                  )}
                </div>
                {wishError && (
                  <p className="page-field-error plugin-error" role="alert">
                    <CircleAlert size={14} aria-hidden="true" />
                    {wishError}
                  </p>
                )}
                {wishDraft && (
                  <div className="plugin-draft">
                    <div className="plugin-draft-head">
                      <span className="plugin-draft-icon" aria-hidden="true">
                        <Sparkles size={18} />
                      </span>
                      <div className="plugin-draft-copy">
                        <h3>{wishDraft.name}</h3>
                        <p>{wishDraft.description}</p>
                        <span className="page-pill">
                          {wishDraft.id} · {wishDraft.icon}
                        </span>
                      </div>
                    </div>
                    <div className="plugin-draft-block">
                      <span className="plugin-draft-label">输入标签</span>
                      <p className="plugin-draft-value">{wishDraft.inputLabel}</p>
                    </div>
                    <div className="plugin-draft-block">
                      <span className="plugin-draft-label">系统提示词</span>
                      <pre className="plugin-prompt">{wishDraft.prompt}</pre>
                    </div>
                    <div className="plugin-panel-actions">
                      <button type="button" className="primary" onClick={installWish}>
                        <CheckCircle2 size={16} />
                        {wishTarget ? '保存修改' : '安装并启用'}
                      </button>
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => setWishPreview(!wishPreview)}
                      >
                        {wishPreview ? '收起 JSON' : '查看 JSON'}
                      </button>
                      <button
                        type="button"
                        className="page-link"
                        disabled={wishBusy}
                        onClick={generateWish}
                      >
                        重新生成
                      </button>
                    </div>
                    {wishPreview && (
                      <textarea
                        className="plugin-code plugin-code-readonly"
                        aria-label="插件配置 JSON"
                        readOnly
                        value={JSON.stringify(wishDraft, null, 2)}
                      />
                    )}
                    <p className="plugin-hint">安装后可以随时移除。</p>
                  </div>
                )}
              </div>
            </section>
          )}
          {editor && (
            <section
              className="page-card plugin-panel"
              id="plugin-panel-editor"
              aria-labelledby="plugin-editor-title"
              ref={panelRef}
            >
              <div className="page-card-head">
                <h2 id="plugin-editor-title">
                  <Puzzle size={16} aria-hidden="true" />
                  接入一个新插件
                </h2>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="关闭插件编辑"
                  onClick={() => closePanel('editor')}
                >
                  <X size={18} />
                </button>
              </div>
              <div className="plugin-panel-body">
                <p className="plugin-help">
                  填写 JSON 配置，定义输入和 AI 的工作方式。下面的「心绪手记」可以直接作为第一个插件安装。
                </p>
                <label className="field-label" htmlFor="plugin-json">
                  插件配置 · JSON
                </label>
                <textarea
                  id="plugin-json"
                  className="plugin-code"
                  value={manifest}
                  onChange={(e) => {
                    setManifest(e.target.value);
                    setError((current) => (current?.scope === 'editor' ? null : current));
                  }}
                  aria-invalid={error?.scope === 'editor'}
                  spellCheck={false}
                />
                {error?.scope === 'editor' && (
                  <p className="page-field-error plugin-error" role="alert">
                    <CircleAlert size={14} aria-hidden="true" />
                    {error.text}
                  </p>
                )}
                <div className="plugin-panel-actions">
                  <button type="button" className="primary" disabled={busy} onClick={install}>
                    {busy ? (
                      <LoaderCircle className="spin" size={16} />
                    ) : (
                      <Plus size={16} />
                    )}
                    保存并启用
                  </button>
                  <label className="secondary file-button">
                    导入 JSON
                    <input
                      type="file"
                      accept=".json,application/json"
                      onChange={async (e) => {
                        const f = e.target.files?.[0];
                        if (!f) return;
                        if (f.size > 20000) {
                          setError({ scope: 'editor', text: '配置文件过大，请控制在 20 KB 内。' });
                          return;
                        }
                        setManifest(await f.text());
                      }}
                    />
                  </label>
                  <button
                    type="button"
                    className="page-link"
                    onClick={() => {
                      setManifest(JSON.stringify(examplePlugin, null, 2));
                      setError((current) => (current?.scope === 'editor' ? null : current));
                    }}
                  >
                    恢复示例
                  </button>
                </div>
                <p className="plugin-hint">
                  v1 支持 ai.text 能力。AI 使用设置中选择的调用方式，密钥不会包含在插件配置或同步数据中。
                </p>
              </div>
            </section>
          )}
          {error?.scope === 'remove' && (
            <div className="page-alert" role="alert">
              {error.text}
            </div>
          )}
          <div className="plugin-grid">
            {builtinCards.map((card) => (
              <article className="plugin-item" data-builtin="true" key={card.name}>
                <div className="plugin-card-top">
                  <span className="plugin-icon" aria-hidden="true">
                    <card.icon size={24} />
                  </span>
                </div>
                <div className="plugin-tags">
                  <span className="page-pill" data-tone="success">
                    内置 · 已启用
                  </span>
                </div>
                <h2>{card.name}</h2>
                <p>{card.description}</p>
                <div className="plugin-meta">{card.meta}</div>
                <div className="plugin-foot">
                  <button type="button" className="plugin-open" onClick={card.run}>
                    {card.open}
                    <ArrowUpRight size={14} aria-hidden="true" />
                  </button>
                </div>
              </article>
            ))}
            {plugins.map((p, index) => (
              <article
                className={`plugin-item plugin-item-draggable ${
                  dragOverPluginId === p.id ? 'is-drag-over' : ''
                }`}
                key={p.id}
                draggable={!editor && !wishOpen}
                onDragStart={(event) => {
                  if (editor || wishOpen) return;
                  setDraggedPluginId(p.id);
                  event.dataTransfer.effectAllowed = 'move';
                  event.dataTransfer.setData('text/plain', p.id);
                }}
                onDragOver={(event) => {
                  if (!draggedPluginId || draggedPluginId === p.id) return;
                  event.preventDefault();
                  event.dataTransfer.dropEffect = 'move';
                  setDragOverPluginId(p.id);
                }}
                onDragLeave={() => {
                  if (dragOverPluginId === p.id) setDragOverPluginId(null);
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  const fromId = draggedPluginId || event.dataTransfer.getData('text/plain');
                  if (fromId) reorderPlugin(fromId, p.id);
                  setDraggedPluginId(null);
                  setDragOverPluginId(null);
                }}
                onDragEnd={() => {
                  setDraggedPluginId(null);
                  setDragOverPluginId(null);
                }}
              >
                <div className="plugin-card-top">
                  <span className="plugin-icon" aria-hidden="true">
                    <Sparkles size={24} />
                  </span>
                  <button
                    type="button"
                    className="icon-btn plugin-more"
                    aria-haspopup="true"
                    aria-expanded={menu === p.id}
                    aria-controls={`plugin-menu-${p.id}`}
                    id={`plugin-more-${p.id}`}
                    aria-label={`「${p.name}」的更多操作`}
                    onClick={() => {
                      if (menu === p.id) closeMenu();
                      else {
                        setMenu(p.id);
                        setDeleting('');
                      }
                    }}
                  >
                    <Ellipsis size={18} />
                  </button>
                </div>
                <div className="plugin-tags">
                  <span className="page-pill">自定义 · 已启用</span>
                </div>
                <h2>{p.name}</h2>
                <p>{p.description}</p>
                <div className="plugin-meta">{p.inputLabel}</div>
                {menu === p.id ? (
                  <div
                    className="plugin-menu"
                    id={`plugin-menu-${p.id}`}
                    role="group"
                    aria-label="更多操作"
                    onKeyDown={(event) => {
                      if (event.key === 'Escape') {
                        event.stopPropagation();
                        if (deleting === p.id) cancelRemove(p.id);
                        else closeMenu();
                      }
                    }}
                  >
                    {deleting === p.id ? (
                      <>
                        <span className="plugin-menu-text">
                          移除「{p.name}」后，需要重新接入才能再次使用。
                        </span>
                        <button
                          type="button"
                          className="secondary"
                          onClick={() => uninstall(p.id)}
                        >
                          确认移除
                        </button>
                        <button
                          type="button"
                          className="secondary"
                          id={`plugin-cancel-${p.id}`}
                          onClick={() => cancelRemove(p.id)}
                        >
                          取消
                        </button>
                      </>
                    ) : (
                      <>
                        <button type="button" className="secondary" onClick={() => openWish(p)}>
                          <Pencil size={14} aria-hidden="true" />
                          许愿修改
                        </button>
                        <button
                          type="button"
                          className="secondary"
                          aria-label={`将插件 ${p.name} 上移`}
                          disabled={index === 0}
                          onClick={() => movePluginBy(p.id, -1)}
                        >
                          <ChevronUp size={14} aria-hidden="true" />
                          上移
                        </button>
                        <button
                          type="button"
                          className="secondary"
                          aria-label={`将插件 ${p.name} 下移`}
                          disabled={index === plugins.length - 1}
                          onClick={() => movePluginBy(p.id, 1)}
                        >
                          <ChevronDown size={14} aria-hidden="true" />
                          下移
                        </button>
                        <button
                          type="button"
                          className="secondary plugin-menu-danger"
                          id={`plugin-remove-${p.id}`}
                          onClick={() => {
                            setDeleting(p.id);
                            // 进入确认后焦点落在「取消」上：再按一次回车不会误删。
                            requestAnimationFrame(() =>
                              document.getElementById(`plugin-cancel-${p.id}`)?.focus(),
                            );
                          }}
                        >
                          <Trash2 size={14} aria-hidden="true" />
                          移除
                        </button>
                      </>
                    )}
                  </div>
                ) : (
                  <div className="plugin-foot">
                    <button
                      type="button"
                      className="plugin-open"
                      onClick={() => {
                        openPlugin(p.id);
                      }}
                    >
                      打开插件
                      <ArrowUpRight size={14} aria-hidden="true" />
                    </button>
                    <span
                      className="plugin-drag-handle"
                      role="img"
                      aria-label="拖动插件排序"
                      title="拖动调整顺序"
                    >
                      <GripVertical size={16} aria-hidden="true" />
                    </span>
                  </div>
                )}
              </article>
            ))}
            <button
              type="button"
              className="plugin-add"
              aria-expanded={wishOpen}
              aria-controls="plugin-panel-wish"
              onClick={() => openWish()}
            >
              <span className="plugin-add-icon" aria-hidden="true">
                <WandSparkles size={26} />
              </span>
              <b>{plugins.length ? '许愿一个新插件' : '还没有自定义插件'}</b>
              <span>
                {plugins.length
                  ? '说清你想要什么，DeepSeek 帮你把提示词写出来。'
                  : '接入一个自定义插件，或者向 DeepSeek 许愿一个。'}
              </span>
            </button>
          </div>
        </>
      )}
      {active && (
        <section className="page-card plugin-run" aria-label={active.name}>
          <div className="page-card-head">
            <h2>
              <Sparkles size={16} aria-hidden="true" />
              {active.name}
            </h2>
            <button
              type="button"
              className="icon-btn plugin-close"
              aria-label="关闭插件"
              onClick={() => openPlugin('')}
            >
              <X size={18} />
            </button>
          </div>
          <label className="field-label" htmlFor="plugin-input">
            {active.inputLabel}
          </label>
          <textarea
            id="plugin-input"
            className="standard-textarea"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            maxLength={5000}
            placeholder={active.inputPlaceholder}
          />
          {error?.scope === 'run' && (
            <p className="page-field-error plugin-error" role="alert">
              <CircleAlert size={14} aria-hidden="true" />
              {error.text}
            </p>
          )}
          <button
            type="button"
            className="primary plugin-run-button"
            disabled={!input.trim() || busy}
            onClick={run}
          >
            {busy ? (
              <LoaderCircle className="spin" size={16} />
            ) : (
              <Sparkles size={16} />
            )}
            生成内容
          </button>
          {output && (
            <div className="plugin-output">
              {output}
              <p className="page-help">本次插件输出仅在当前页面展示，刷新页面会清除。</p>
            </div>
          )}
        </section>
      )}
      {!connected && (
        <div className="page-inline plugin-banner">
          <span className="page-inline-icon" aria-hidden="true">
            <Cloud size={18} />
          </span>
          <span className="page-inline-copy">
            {settings.aiMode === 'server'
              ? '连接个人服务器即可使用服务器 AI；也可在设置切换到本机直连。'
              : '当前选择本机直连，插件使用本机 API Key。'}
          </span>
          <button type="button" className="page-link plugin-banner-link" onClick={openSettings}>
            连接服务器
            <ArrowRight size={14} aria-hidden="true" />
          </button>
        </div>
      )}
      {!selectedId && (
        <p className="page-help plugin-caption">
          <Shield size={15} aria-hidden="true" />
          插件配置保存在本机，可同步到个人服务器；AI 使用设置中选择的调用方式。
        </p>
      )}
    </>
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

const PiPage = lazy(() => import('./PiPage').then(({ PiPage }) => ({ default: PiPage })));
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

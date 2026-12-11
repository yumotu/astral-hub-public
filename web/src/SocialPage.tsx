import './SocialPage.css';
import { useBackLayer } from './back-navigation';
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import {
  Users,
  MessageCircle,
  MapPin,
  UserPlus,
  Send,
  Check,
  X,
  LoaderCircle,
  RefreshCw,
  ShieldCheck,
  Map as MapIcon,
  ChevronLeft,
  CircleAlert,
} from 'lucide-react';
import { Capacitor } from '@capacitor/core';
import { Geolocation } from '@capacitor/geolocation';
import { api, dateLabel } from './data';
import { UnreadBadge } from './unread';
import { useOptionalMobilePanels } from './MobilePanels';
import { PageSectionPanel } from './PageSectionPanel';
import type { AuthSession, Settings, SocialOverview, DirectMessage } from './types';
const ContactMap = lazy(() => import('./ContactMap').then((m) => ({ default: m.ContactMap })));

const TABS = ['chat', 'contacts', 'map'] as const;
type Tab = (typeof TABS)[number];
// 联系人的栏目。手机上从右侧栏目面板切换，不再在页面顶部占一行。
const SOCIAL_SECTIONS = [
  { id: 'chat', label: '聊天', description: '联系人之间的私聊会话', icon: MessageCircle },
  { id: 'contacts', label: '联系人', description: '好友申请与位置分享状态', icon: Users },
  { id: 'map', label: '地图', description: '谁分享了自己的位置', icon: MapPin },
] as const;
// 头像底色在几种全局颜色之间轮流取，同一位联系人始终是同一种。
const TINTS = ['accent', 'success', 'warning', 'danger', 'info'] as const;
const NARROW_LAYOUT = '(max-width: 768px)';
type Slide = '' | 'opening' | 'closing' | 'reset';

function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(
    () =>
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia(query).matches,
  );
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia(query);
    const sync = () => setMatches(media.matches);
    sync();
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, [query]);
  return matches;
}

/** 对话区填满首屏剩下的高度：量出它到页面顶部的距离，自身不写死高度。 */
function useFillHeight<T extends HTMLElement>() {
  const node = useRef<T | null>(null);
  const [offset, setOffset] = useState<number | null>(null);
  const ref = useCallback((element: T | null) => {
    node.current = element;
    setOffset(null);
    if (!element) return;
    const measure = () => setOffset(Math.ceil(element.getBoundingClientRect().top + window.scrollY));
    // 入场动画会平移页面容器，动画结束后再量一次。
    const late = window.setTimeout(measure, 450);
    measure();
    const observer = new ResizeObserver(measure);
    for (let sibling = element.previousElementSibling; sibling; sibling = sibling.previousElementSibling)
      observer.observe(sibling);
    window.addEventListener('resize', measure);
    return () => {
      window.clearTimeout(late);
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, []);
  return { ref, node, offset };
}

function tintOf(id: string) {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return TINTS[hash % TINTS.length];
}
const dayOf = (date: Date) => `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
const clock = (date: Date) =>
  `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
function dayName(date: Date, today: Date) {
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (dayOf(date) === dayOf(today)) return '今天';
  if (dayOf(date) === dayOf(yesterday)) return '昨天';
  return date.getFullYear() === today.getFullYear()
    ? `${date.getMonth() + 1}月${date.getDate()}日`
    : `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
}
/** 会话列表里的时间：今天只显示时刻，昨天显示「昨天」，更早的显示日期。 */
function shortTime(value: string) {
  const date = new Date(value),
    today = new Date(),
    yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (dayOf(date) === dayOf(today)) return clock(date);
  if (dayOf(date) === dayOf(yesterday)) return '昨天';
  return date.getFullYear() === today.getFullYear()
    ? `${date.getMonth() + 1}月${date.getDate()}日`
    : `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`;
}

function Pill({ tone, children }: { tone?: (typeof TINTS)[number]; children: string }) {
  return (
    <span className="page-pill" data-tone={tone}>
      {children}
    </span>
  );
}

function EmptyState({
  icon,
  title,
  text,
  action,
}: {
  icon: ReactNode;
  title: string;
  text: string;
  action?: ReactNode;
}) {
  return (
    <div className="page-empty">
      <span className="page-empty-icon" aria-hidden="true">
        {icon}
      </span>
      <strong>{title}</strong>
      <p>{text}</p>
      {action}
    </div>
  );
}

function Skeleton({ detail }: { detail: boolean }) {
  const bar = (kind: string) => <span className={`page-sk ${kind}`} />;
  const rows = Array.from({ length: 5 }, (_, index) => (
    <span className="page-sk-row" key={index}>
      {bar('page-sk-avatar')}
      <span className="page-sk-lines">
        {bar('page-sk-line')}
        {bar('page-sk-line page-sk-short')}
      </span>
    </span>
  ));
  const bubbles = Array.from({ length: 6 }, (_, index) =>
    bar(`social-sk-bubble${index % 3 === 2 ? ' is-mine' : ''}${index % 2 ? ' page-sk-short' : ''}`),
  );
  return (
    <div className="social-chat social-skeleton" role="status" data-view="list">
      <span className="sr-only">正在读取联系人…</span>
      <section className="social-pane social-list" aria-hidden="true">
        <div className="social-pane-head">{bar('page-sk-title')}</div>
        <div className="social-sk-list">{rows}</div>
      </section>
      {detail && (
        <section className="social-pane social-sk-detail" aria-hidden="true">
          <div className="social-pane-head">{bar('page-sk-title')}</div>
          <div className="social-sk-msgs">{bubbles}</div>
        </section>
      )}
    </div>
  );
}

export function SocialPage({
  settings,
  session,
  login,
  notify,
  openTarget,
  offlineDemo = false,
}: {
  settings: Settings;
  session: AuthSession | null;
  login: () => void;
  notify: (s: string) => void;
  offlineDemo?: boolean;
  openTarget?: { id: string; contactId?: string } | null;
}) {
  const mobilePanels = useOptionalMobilePanels();
  const [tab, setTab] = useState<Tab>('chat'),
    [overview, setOverview] = useState<SocialOverview | null>(null),
    [fail, setFail] = useState<{ scope: string; text: string } | null>(null),
    [busy, setBusy] = useState('');
  const [username, setUsername] = useState(''),
    [selected, setSelected] = useState(''),
    [messages, setMessages] = useState<DirectMessage[]>([]),
    [draft, setDraft] = useState('');
  const [loadMap, setLoadMap] = useState(false),
    [duration, setDuration] = useState<15 | 60>(15),
    [older, setOlder] = useState(false);
  const [addOpen, setAddOpen] = useState<boolean | null>(null),
    [focusAdd, setFocusAdd] = useState(false),
    [slide, setSlide] = useState<Slide>('');
  const narrow = useMediaQuery(NARROW_LAYOUT),
    fill = useFillHeight<HTMLDivElement>(),
    durationLabel = useId();
  const selectedRef = useRef(selected),
    scroll = useRef<HTMLDivElement>(null),
    pendingId = useRef<string | null>(null),
    composer = useRef<HTMLTextAreaElement>(null),
    addInput = useRef<HTMLInputElement>(null),
    backButton = useRef<HTMLButtonElement>(null),
    openedFrom = useRef(''),
    loadedFor = useRef(''),
    slideTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  selectedRef.current = selected;
  const opened = useRef('');
  useEffect(() => {
    if (!openTarget || !overview || opened.current === openTarget.id) return;
    opened.current = openTarget.id;
    if (openTarget.contactId && overview.contacts.some((c) => c.id === openTarget.contactId)) {
      setTab('chat');
      openConversation(openTarget.contactId);
    } else {
      setTab('contacts');
      setSelected('');
    }
  }, [openTarget, overview]);
  useBackLayer(!!selected, closeConversation, 40);
  useBackLayer(tab !== 'chat', () => setTab('chat'), 30);
  const refresh = useCallback(async () => {
    const next = await api<SocialOverview>(settings, '/social/overview');
    setOverview(next);
    setFail(null);
  }, [settings]);
  useEffect(() => {
    if (!session) return;
    let alive = true;
    const run = async () => {
      if (document.visibilityState === 'hidden') return;
      try {
        const next = await api<SocialOverview>(settings, '/social/overview');
        if (alive) {
          setOverview(next);
          setFail(null);
        }
      } catch (e) {
        if (alive) setFail({ scope: 'page', text: (e as Error).message });
      }
    };
    void run();
    const timer = setInterval(run, 5000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [session, settings]);
  useEffect(() => {
    setMessages([]);
    setOlder(false);
    setDraft('');
    pendingId.current = null;
    if (!session || !selected) return;
    let alive = true,
      inFlight = false;
    const run = async () => {
      if (inFlight || document.visibilityState === 'hidden') return;
      inFlight = true;
      try {
        const r = await api<{ messages: DirectMessage[] }>(
          settings,
          `/social/messages/${selected}`,
        );
        if (alive)
          setMessages((old) => {
            const ids = new Set(r.messages.map((m) => m.id));
            return [...old.filter((m) => !ids.has(m.id)), ...r.messages].sort(
              (a, b) => a.seq - b.seq,
            );
          });
      } catch (e) {
        if (alive) setFail({ scope: 'page', text: (e as Error).message });
      } finally {
        inFlight = false;
      }
    };
    void run();
    const timer = setInterval(run, 4000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [selected, session, settings]);
  useEffect(() => {
    const area = scroll.current;
    if (!area) return;
    // 刚打开一段对话时直接停在最新一条，之后新消息到达才平滑滚动。
    const jump = loadedFor.current !== selected;
    loadedFor.current = selected;
    if (!older) area.scrollTo({ top: area.scrollHeight, behavior: jump ? 'auto' : 'smooth' });
  }, [messages.at(-1)?.seq, selected]);
  useLayoutEffect(() => {
    const area = composer.current;
    if (!area) return;
    area.style.height = 'auto';
    area.style.height = Math.min(area.scrollHeight, 132) + 'px';
  }, [draft, selected]);
  useEffect(() => {
    const through = messages.at(-1)?.seq;
    if (!session || !selected || !through || older) return;
    let live = true;
    const mark = async () => {
      if (document.visibilityState === 'hidden' || !document.hasFocus()) return;
      try {
        const result = await api<{ unread: number }>(
          settings,
          `/social/messages/${selected}/read`,
          { through },
        );
        if (live) {
          setOverview((old) =>
            old
              ? {
                  ...old,
                  contacts: old.contacts.map((c) =>
                    c.id === selected ? { ...c, unread: result.unread } : c,
                  ),
                }
              : old,
          );
        }
      } catch (e) {
        if (live) setFail({ scope: 'page', text: (e as Error).message });
      }
    };
    void mark();
    document.addEventListener('visibilitychange', mark);
    window.addEventListener('focus', mark);
    return () => {
      live = false;
      document.removeEventListener('visibilitychange', mark);
      window.removeEventListener('focus', mark);
    };
  }, [selected, messages.at(-1)?.seq, older, settings, session]);
  useEffect(() => {
    if (selected && overview && !overview.contacts.some((u) => u.id === selected)) {
      setSelected('');
      setSlide('');
    }
  }, [overview, selected]);
  useEffect(() => () => clearTimeout(slideTimer.current), []);
  // 宽窄布局切换后不再补做滑动。
  useEffect(() => {
    if (narrow) return;
    clearTimeout(slideTimer.current);
    setSlide('');
  }, [narrow]);
  // 开场先按「停在右侧」计算一次样式，滑动才会从右侧开始；收起结束后同样直接归位。
  useLayoutEffect(() => {
    if ((slide !== 'opening' && slide !== 'reset') || !fill.node.current) return;
    void fill.node.current.offsetWidth;
    setSlide('');
  }, [slide, fill.node]);
  useEffect(() => {
    if (slide !== '' || !narrow) return;
    if (selected) backButton.current?.focus({ preventScroll: true });
    else if (openedFrom.current) {
      document.getElementById('social-conv-' + openedFrom.current)?.focus({ preventScroll: true });
      openedFrom.current = '';
    }
  }, [slide, narrow, selected]);
  useEffect(() => {
    if (!focusAdd) return;
    setFocusAdd(false);
    addInput.current?.focus({ preventScroll: true });
  }, [focusAdd, tab]);
  function openConversation(id: string) {
    if (selected === id) return;
    setSelected(id);
    if (!narrow) return;
    clearTimeout(slideTimer.current);
    setSlide('opening');
  }
  function closeConversation() {
    if (!selected) return;
    openedFrom.current = selected;
    setSelected('');
    if (!narrow) return;
    clearTimeout(slideTimer.current);
    setSlide('closing');
    const ms =
      parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--dur-drawer')) || 260;
    slideTimer.current = setTimeout(() => setSlide('reset'), ms + 60);
  }
  async function task(name: string, fn: () => Promise<void>) {
    setFail(null);
    setBusy(name);
    try {
      await fn();
    } catch (e) {
      setFail({ scope: name, text: (e as Error).message });
    } finally {
      setBusy('');
    }
  }
  async function share() {
    await task('location', async () => {
      // 仅由“分享此刻位置”按钮触发一次权限请求，不启动后台追踪。
      let coords: { latitude: number; longitude: number; accuracy: number };
      try {
        if (offlineDemo) {
          coords = { latitude: 31.23, longitude: 121.47, accuracy: 800 };
        } else if (Capacitor.isNativePlatform()) {
          await Geolocation.requestPermissions({ permissions: ['coarseLocation'] });
          coords = (
            await Geolocation.getCurrentPosition({
              enableHighAccuracy: false,
              timeout: 15000,
              maximumAge: 60000,
            })
          ).coords;
        } else {
          if (!window.isSecureContext || !navigator.geolocation) throw new Error('unavailable');
          coords = (
            await new Promise<GeolocationPosition>((resolve, reject) =>
              navigator.geolocation.getCurrentPosition(resolve, reject, {
                enableHighAccuracy: false,
                timeout: 15000,
                maximumAge: 60000,
              }),
            )
          ).coords;
        }
      } catch {
        throw new Error(
          '未能获取位置。请允许本次定位并开启系统定位；网页需使用 HTTPS 或 localhost。',
        );
      }
      await api(settings, '/social/location', {
        latitude: coords.latitude,
        longitude: coords.longitude,
        accuracy: coords.accuracy,
        ttlMinutes: duration,
      });
      await refresh();
      notify('已分享此刻的近似位置，到期自动停止。');
    });
  }
  if (!session)
    return (
      <>
        <div className="page-heading compact">
          <div className="eyebrow">A LITTLE CLOSER</div>
          <h1>
            让相遇，<em>有一处安放。</em>
          </h1>
          <p>与朋友聊天，在地图上分享此刻。</p>
        </div>
        <section className="surface signed-out">
          <Users size={34} />
          <h2>先登录你的账号</h2>
          <p>聊天和位置仅向双方接受的联系人开放。</p>
          <button className="primary" onClick={login}>
            登录或注册
          </button>
        </section>
      </>
    );
  const contacts = overview?.contacts || [],
    contact = contacts.find((u) => u.id === selected),
    liveLocations = (overview?.locations || []).filter((p) => Date.parse(p.expiresAt) > Date.now()),
    own = liveLocations.find((p) => p.userId === session.user.id),
    unreadMessages = contacts.reduce((sum, u) => sum + (u.unread || 0), 0),
    tabIndex = Math.max(0, TABS.indexOf(tab)),
    pageError = fail && fail.scope !== 'add' ? fail.text : '',
    addError = fail?.scope === 'add' ? fail.text : '',
    listHidden = narrow && !!contact,
    detailHidden = narrow && !contact;
  const names = Object.fromEntries([
    ...contacts.map((u) => [u.id, u.displayName]),
    [session.user.id, '我'],
  ]);
  // 还没有任何联系人和申请时，添加表单默认展开；之后由「添加朋友」按钮控制。
  const showAddForm =
    addOpen ?? (!!overview && !contacts.length && !overview.incoming.length && !overview.outgoing.length);
  const avatar = (who: { id: string; displayName: string }, small = false) => (
    <span
      className={`social-avatar${small ? ' social-avatar-sm' : ''}`}
      style={{ '--tint': `var(--${tintOf(who.id)})` } as CSSProperties}
      aria-hidden="true"
    >
      {who.displayName.slice(0, 1)}
    </span>
  );
  const errorCard = pageError && !overview && (
    <div className="page-card page-error" role="alert">
      <div className="page-error-head">
        <CircleAlert size={16} aria-hidden="true" />
        <b>联系人加载失败</b>
      </div>
      <p>{pageError}</p>
      <div>
        <button
          type="button"
          className="secondary"
          disabled={!!busy}
          onClick={() => void task('refresh', refresh)}
        >
          <RefreshCw size={15} aria-hidden="true" /> 重试
        </button>
      </div>
    </div>
  );
  function switchTab(next: Tab, focus = false) {
    setTab(next);
    if (focus) document.getElementById('social-tab-' + next)?.focus();
  }
  function toggleAdd() {
    if (tab === 'contacts' && showAddForm) {
      setAddOpen(false);
      return;
    }
    setAddOpen(true);
    setTab('contacts');
    setFocusAdd(true);
  }
  function tabKeys(event: KeyboardEvent<HTMLButtonElement>) {
    const current = TABS.indexOf(tab);
    let next = current;
    if (event.key === 'ArrowRight') next = (current + 1) % TABS.length;
    else if (event.key === 'ArrowLeft') next = (current + TABS.length - 1) % TABS.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = TABS.length - 1;
    else return;
    event.preventDefault();
    switchTab(TABS[next], true);
  }
  const sectionCounts: Partial<Record<Tab, number>> = overview
    ? {
        chat: unreadMessages,
        contacts: overview.incoming.length,
        map: liveLocations.length,
      }
    : {};
  return (
    <div className="social-page page-kit">
      {mobilePanels && (
        <PageSectionPanel
          title="联系人栏目"
          trigger={SOCIAL_SECTIONS.find((item) => item.id === tab)?.label ?? '聊天'}
          badge={unreadMessages + (overview?.incoming.length || 0)}
          sections={SOCIAL_SECTIONS.map(({ id, label, description, icon: Icon }) => ({
            id,
            label,
            description,
            icon: <Icon size={19} aria-hidden="true" />,
            ...(sectionCounts[id] === undefined ? {} : { count: sectionCounts[id] }),
          }))}
          active={tab}
          onSelect={(id) => switchTab(id as Tab)}
        />
      )}
      <header className="social-head">
        <div className="social-head-copy">
          <div className="eyebrow">A LITTLE CLOSER</div>
          <h1 className="social-title">
            <span>把日常，</span>
            <em>分享给在意的人。</em>
          </h1>
          <p>联系人之间的私聊，以及由你决定的位置分享。</p>
        </div>
        <div className="social-head-actions">
          <button
            type="button"
            className="icon-btn"
            aria-label="刷新联系人"
            disabled={!!busy}
            onClick={() => void task('refresh', refresh)}
          >
            <RefreshCw size={18} aria-hidden="true" />
          </button>
          {(tab === 'contacts' || (tab === 'chat' && !!overview && !contacts.length)) && (
            <button type="button" className="primary" onClick={toggleAdd}>
              <UserPlus size={16} aria-hidden="true" />
              {tab === 'contacts' && showAddForm ? '收起' : '添加朋友'}
            </button>
          )}
        </div>
      </header>
      <div
        className="social-tabbar"
        role="tablist"
        aria-label="联系人功能"
        style={{ '--tab': tabIndex } as CSSProperties}
      >
        <span className="social-tab-pill" aria-hidden="true" />
        <button
          type="button"
          role="tab"
          id="social-tab-chat"
          className="social-tab"
          aria-selected={tab === 'chat'}
          aria-controls="social-panel"
          tabIndex={tab === 'chat' ? 0 : -1}
          onClick={() => switchTab('chat')}
          onKeyDown={tabKeys}
        >
          <MessageCircle size={16} aria-hidden="true" />
          <span>聊天</span>
          {unreadMessages > 0 && (
            <span className="page-badge" aria-label={`${unreadMessages} 条未读消息`}>
              {unreadMessages > 99 ? '99+' : unreadMessages}
            </span>
          )}
        </button>
        <button
          type="button"
          role="tab"
          id="social-tab-contacts"
          className="social-tab"
          aria-selected={tab === 'contacts'}
          aria-controls="social-panel"
          tabIndex={tab === 'contacts' ? 0 : -1}
          onClick={() => switchTab('contacts')}
          onKeyDown={tabKeys}
        >
          <Users size={16} aria-hidden="true" />
          <span>联系人</span>
          <UnreadBadge count={overview?.incoming.length} label="个联系人申请" />
        </button>
        <button
          type="button"
          role="tab"
          id="social-tab-map"
          className="social-tab"
          aria-selected={tab === 'map'}
          aria-controls="social-panel"
          tabIndex={tab === 'map' ? 0 : -1}
          onClick={() => switchTab('map')}
          onKeyDown={tabKeys}
        >
          <MapPin size={16} aria-hidden="true" />
          <span>地图</span>
        </button>
      </div>
      {pageError && (overview || tab === 'map') && (
        <div className="page-alert" role="alert">
          {pageError}
        </div>
      )}
      <div
        className="social-panel"
        role="tabpanel"
        id="social-panel"
        aria-labelledby={`social-tab-${tab}`}
        data-tab={tab}
      >
        {tab === 'chat' ? (
          !overview ? (
            errorCard || <Skeleton detail={!narrow} />
          ) : !contacts.length ? (
            <div className="page-card">
              <EmptyState
                icon={<Users />}
                title="还没有联系人"
                text="添加一位朋友，开始跨设备同步的聊天。"
                action={
                  <button type="button" className="primary" onClick={toggleAdd}>
                    <UserPlus size={16} aria-hidden="true" />
                    添加朋友
                  </button>
                }
              />
            </div>
          ) : (
            <div
              className="social-chat"
              data-view={contact ? 'detail' : 'list'}
              data-anim={slide || undefined}
              ref={fill.ref}
              style={
                fill.offset == null
                  ? undefined
                  : ({ '--social-top': `${fill.offset}px` } as CSSProperties)
              }
            >
              <section
                className="social-pane social-list"
                role="region"
                aria-label="对话列表"
                inert={listHidden}
                aria-hidden={listHidden || undefined}
              >
                <div className="social-pane-head">
                  <h2>对话</h2>
                  <small className="page-num">{contacts.length}</small>
                </div>
                <div className="social-scroll">
                  <ul className="social-convs">
                    {contacts.map((u) => (
                      <li key={u.id}>
                        <button
                          type="button"
                          id={'social-conv-' + u.id}
                          className="social-conv"
                          aria-current={selected === u.id ? 'true' : undefined}
                          disabled={!!busy}
                          onClick={() => openConversation(u.id)}
                        >
                          {avatar(u)}
                          <span className="social-conv-text">
                            <span className="social-conv-name">{u.displayName}</span>
                            <span className="social-conv-preview">
                              {u.latest?.content || '说声你好吧'}
                            </span>
                          </span>
                          <span className="social-conv-side">
                            {u.latest && (
                              <time className="social-conv-time page-num" dateTime={u.latest.createdAt}>
                                {shortTime(u.latest.createdAt)}
                              </time>
                            )}
                            {!!u.unread && (
                              <span className="page-badge" aria-label={`${u.unread} 条未读`}>
                                {u.unread > 99 ? '99+' : u.unread}
                              </span>
                            )}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              </section>
              <section
                className="social-pane social-detail"
                role="region"
                aria-label="聊天详情"
                inert={detailHidden}
                aria-hidden={detailHidden || undefined}
              >
                {contact ? (
                  <>
                    <header className="social-detail-head">
                      <button
                        type="button"
                        className="icon-btn social-back"
                        ref={backButton}
                        aria-label="返回联系人列表"
                        onClick={closeConversation}
                      >
                        <ChevronLeft size={18} aria-hidden="true" />
                      </button>
                      {avatar(contact, true)}
                      <div className="social-detail-id">
                        <h2>{contact.displayName}</h2>
                        <div className="social-detail-meta">
                          <Pill tone="accent">联系人私聊</Pill>
                          <span>
                            @{contact.username}
                            {contact.city ? ` · ${contact.city}` : ''}
                          </span>
                        </div>
                      </div>
                    </header>
                    <div className="social-msgs" ref={scroll}>
                      <div className="social-msgs-inner">
                        {messages.length >= 100 && (
                          <button
                            type="button"
                            className="text-link social-older"
                            disabled={!!busy}
                            onClick={() =>
                              void task('older', async () => {
                                const peer = selected;
                                const r = await api<{ messages: DirectMessage[] }>(
                                  settings,
                                  `/social/messages/${peer}?before=${messages[0].seq}`,
                                );
                                if (selectedRef.current === peer) {
                                  setOlder(true);
                                  setMessages((old) => [...r.messages, ...old]);
                                  if (!r.messages.length) notify('已到最早的消息。');
                                }
                              })
                            }
                          >
                            加载更早消息
                          </button>
                        )}
                        {!messages.length && (
                          <EmptyState
                            icon={<MessageCircle />}
                            title="从一句问候开始。"
                            text="发一条消息，这段对话会同步到你已登录的设备。"
                          />
                        )}
                        {messages.map((m, index) => {
                          const date = new Date(m.createdAt),
                            previous = messages[index - 1],
                            first =
                              !previous || dayOf(date) !== dayOf(new Date(previous.createdAt));
                          return (
                            <div className="social-msg-group" key={m.seq}>
                              {first && (
                                <div className="social-day">
                                  <span>{dayName(date, new Date())}</span>
                                </div>
                              )}
                              <div
                                className={`social-msg${m.senderId === session.user.id ? ' is-mine' : ''}`}
                              >
                                <div className="social-bubble">{m.content}</div>
                                <time className="social-msg-time page-num" dateTime={m.createdAt}>
                                  {clock(date)}
                                </time>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                    <form
                      className="social-composer"
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (!draft.trim() || busy) return;
                        const peer = selected,
                          input = draft;
                        pendingId.current ||= crypto.randomUUID();
                        const id = pendingId.current;
                        void task('send', async () => {
                          const r = await api<{ messages: DirectMessage[] }>(
                            settings,
                            `/social/messages/${peer}`,
                            { id, content: input },
                          );
                          if (selectedRef.current === peer) {
                            setMessages((old) => {
                              const ids = new Set(r.messages.map((m) => m.id));
                              return [...old.filter((m) => !ids.has(m.id)), ...r.messages].sort(
                                (a, b) => a.seq - b.seq,
                              );
                            });
                            setDraft('');
                            pendingId.current = null;
                            setOlder(false);
                          }
                        });
                      }}
                    >
                      <textarea
                        ref={composer}
                        aria-label="聊天消息"
                        rows={1}
                        maxLength={5000}
                        enterKeyHint="send"
                        placeholder={`给 ${contact.displayName} 发消息…`}
                        value={draft}
                        disabled={!!busy}
                        onChange={(e) => {
                          setDraft(e.target.value);
                          pendingId.current = null;
                        }}
                        onKeyDown={(e) => {
                          // 回车发送，Shift+回车换行；输入法选字时的回车不算。
                          if (
                            e.key !== 'Enter' ||
                            e.shiftKey ||
                            e.nativeEvent.isComposing ||
                            e.keyCode === 229
                          )
                            return;
                          e.preventDefault();
                          if (draft.trim() && !busy) e.currentTarget.form?.requestSubmit();
                        }}
                      />
                      <button
                        type="submit"
                        className="primary"
                        aria-label="发送消息"
                        disabled={!!busy || !draft.trim()}
                      >
                        {busy === 'send' ? (
                          <LoaderCircle className="spin" size={16} aria-hidden="true" />
                        ) : (
                          <Send size={16} aria-hidden="true" />
                        )}
                        发送
                      </button>
                    </form>
                  </>
                ) : (
                  <EmptyState
                    icon={<MessageCircle />}
                    title="选一位朋友，聊聊此刻。"
                    text="消息会同步到你已登录的设备。"
                  />
                )}
              </section>
            </div>
          )
        ) : tab === 'contacts' ? (
          !overview ? (
            errorCard || <Skeleton detail={false} />
          ) : (
            <div className="social-contacts">
              <form
                className="page-card social-add"
                hidden={!showAddForm}
                onSubmit={(e) => {
                  e.preventDefault();
                  void task('add', async () => {
                    await api(settings, '/social/contacts', { username });
                    setUsername('');
                    await refresh();
                    notify('联系人申请已发送。');
                  });
                }}
              >
                <div className="social-add-head">
                  <h2>
                    <UserPlus size={18} aria-hidden="true" />
                    添加联系人
                  </h2>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label="收起添加联系人"
                    onClick={() => setAddOpen(false)}
                  >
                    <X size={16} aria-hidden="true" />
                  </button>
                </div>
                <label className="social-field">
                  <span>对方的完整用户名</span>
                  <input
                    ref={addInput}
                    id="contact-username"
                    className="standard-input"
                    required
                    minLength={3}
                    maxLength={32}
                    placeholder="例如 astral_friend"
                    autoComplete="off"
                    aria-invalid={addError ? 'true' : undefined}
                    aria-describedby="contact-username-help"
                    value={username}
                    onChange={(e) => {
                      setUsername(e.target.value.toLowerCase());
                      if (addError) setFail(null);
                    }}
                  />
                </label>
                <p className="page-help" id="contact-username-help">
                  把你的用户名 @{session.user.username} 告诉朋友。对方接受申请后，就能聊天。
                </p>
                {addError && (
                  <p className="page-field-error" role="alert">
                    {addError}
                  </p>
                )}
                <div className="social-add-actions">
                  <button type="submit" className="primary" disabled={!!busy}>
                    <Send size={16} aria-hidden="true" />
                    发送申请
                  </button>
                </div>
              </form>
              {pageError && (
                <div className="page-alert" role="alert">
                  {pageError}
                </div>
              )}
              {(overview.incoming.length > 0 || overview.outgoing.length > 0) && (
                <section
                  className="page-card page-card-block"
                  aria-labelledby="social-requests-title"
                >
                  <div className="page-card-head">
                    <h2 id="social-requests-title">联系人申请</h2>
                    <small className="page-num">
                      {overview.incoming.length + overview.outgoing.length}
                    </small>
                  </div>
                  <ul className="social-rows">
                    {overview.incoming.map((u) => (
                      <li className="social-row" key={u.id}>
                        {avatar(u, true)}
                        <div className="social-row-copy">
                          <b>{u.displayName}</b>
                          <small className="social-row-meta">
                            <Pill tone="warning">希望添加你</Pill>
                            <span>@{u.username}</span>
                          </small>
                        </div>
                        <div className="social-row-actions">
                          <button
                            type="button"
                            className="icon-btn"
                            aria-label={`接受 ${u.displayName} 的申请`}
                            disabled={!!busy}
                            onClick={() =>
                              void task('accept', async () => {
                                await api(settings, `/social/contacts/${u.id}`, { accept: true });
                                await refresh();
                              })
                            }
                          >
                            <Check size={18} aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            className="icon-btn"
                            aria-label={`拒绝 ${u.displayName} 的申请`}
                            disabled={!!busy}
                            onClick={() =>
                              void task('reject', async () => {
                                await api(settings, `/social/contacts/${u.id}`, { accept: false });
                                await refresh();
                              })
                            }
                          >
                            <X size={18} aria-hidden="true" />
                          </button>
                        </div>
                      </li>
                    ))}
                    {overview.outgoing.map((u) => (
                      <li className="social-row" key={u.id}>
                        {avatar(u, true)}
                        <div className="social-row-copy">
                          <b>{u.displayName}</b>
                          <small className="social-row-meta">
                            <Pill>等待接受</Pill>
                            <span>@{u.username}</span>
                          </small>
                        </div>
                        <div className="social-row-actions">
                          <button
                            type="button"
                            className="text-link"
                            disabled={!!busy}
                            onClick={() =>
                              void task('cancel', async () => {
                                await api(settings, `/social/contacts/${u.id}`, undefined, 'DELETE');
                                await refresh();
                              })
                            }
                          >
                            撤回
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              {contacts.length ? (
                <ul className="social-contact-grid">
                  {contacts.map((u) => (
                    <li className="page-card social-contact" key={u.id}>
                      <div className="social-contact-top">
                        {avatar(u)}
                        <div className="social-contact-id">
                          <h2>{u.displayName}</h2>
                          <small>@{u.username}</small>
                        </div>
                      </div>
                      {u.bio && <p className="social-contact-bio">{u.bio}</p>}
                      <div className="social-contact-foot">
                        <span className="social-contact-city">
                          {u.city && (
                            <>
                              <MapPin size={14} aria-hidden="true" />
                              <span>{u.city}</span>
                            </>
                          )}
                        </span>
                        <button
                          type="button"
                          className="secondary"
                          aria-label={`给${u.displayName}发消息`}
                          onClick={() => {
                            openConversation(u.id);
                            setTab('chat');
                          }}
                        >
                          <Send size={15} aria-hidden="true" />
                          发消息
                          {!!u.unread && (
                            <span className="page-badge" aria-label={`${u.unread} 条未读`}>
                              {u.unread > 99 ? '99+' : u.unread}
                            </span>
                          )}
                        </button>
                      </div>
                      <details className="social-more">
                        <summary>更多</summary>
                        <p>移除后双方无法继续聊天和查看共享位置。</p>
                        <button
                          type="button"
                          className="text-link danger"
                          disabled={!!busy}
                          onClick={() =>
                            void task('remove', async () => {
                              await api(settings, `/social/contacts/${u.id}`, undefined, 'DELETE');
                              await refresh();
                            })
                          }
                        >
                          确认移除联系人
                        </button>
                      </details>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="page-card">
                  <EmptyState
                    icon={<Users />}
                    title="还没有联系人"
                    text={`把你的用户名 @${session.user.username} 告诉朋友，或者在这里发送申请。`}
                    action={
                      <button type="button" className="secondary" onClick={() => setAddOpen(true)}>
                        <UserPlus size={16} aria-hidden="true" />
                        添加朋友
                      </button>
                    }
                  />
                </div>
              )}
            </div>
          )
        ) : (
          <div className="social-map-grid">
            <section className="page-card social-map" aria-label="联系人分享的位置">
              {loadMap ? (
                <Suspense fallback={<div className="social-inline-empty">正在准备地图…</div>}>
                  <ContactMap locations={liveLocations} names={names} offlineDemo={offlineDemo} />
                </Suspense>
              ) : (
                <div className="social-map-placeholder">
                  <span className="page-empty-icon" aria-hidden="true">
                    <MapIcon />
                  </span>
                  <strong>看看朋友分享的位置</strong>
                  <p>
                    {offlineDemo ? '演示地图使用合成坐标。' : '地图由 OpenStreetMap 提供。加载后会向地图服务请求当前视野的底图，分享位置无需先加载地图。'}
                  </p>
                  <button type="button" className="secondary" onClick={() => setLoadMap(true)}>
                    加载地图
                  </button>
                </div>
              )}
            </section>
            <section className="page-card social-share" aria-labelledby="social-share-title">
              <div className="social-share-top">
                <div>
                  <h2 id="social-share-title">位置分享</h2>
                  <p className="social-share-state" role="status">
                    {own ? '你正在分享位置' : '位置分享已关闭'}
                  </p>
                </div>
                <Pill tone={own ? 'success' : undefined}>{own ? '近似位置' : '默认关闭'}</Pill>
              </div>
              <p className="page-help">
                <ShieldCheck size={14} aria-hidden="true" />
                <span>
                  仅对已接受的联系人可见。每次只获取一次近似位置，不会持续追踪或保存路线；坐标约化到
                  100 米量级，实际精度可能更低。
                </span>
              </p>
              {own && (
                <p className="page-help">
                  <span>
                    本次有效至 {dateLabel(own.expiresAt)}，到期自动停止。停止后，联系人下一次刷新即移除。
                  </span>
                </p>
              )}
              <div className="social-share-duration">
                <span id={durationLabel}>分享有效期</span>
                <div className="page-seg" role="group" aria-labelledby={durationLabel}>
                  <button type="button" aria-pressed={duration === 15} onClick={() => setDuration(15)}>
                    15 分钟
                  </button>
                  <button type="button" aria-pressed={duration === 60} onClick={() => setDuration(60)}>
                    1 小时
                  </button>
                </div>
              </div>
              <div className="social-share-actions">
                <button
                  type="button"
                  className="primary"
                  disabled={!!busy}
                  onClick={() => void share()}
                >
                  {busy === 'location' ? (
                    <LoaderCircle className="spin" size={16} aria-hidden="true" />
                  ) : (
                    <MapPin size={16} aria-hidden="true" />
                  )}
                  {own ? '更新此刻位置' : '分享此刻位置'}
                </button>
                {own && (
                  <button
                    type="button"
                    className="secondary"
                    disabled={!!busy}
                    onClick={() =>
                      void task('stop', async () => {
                        await api(settings, '/social/location', undefined, 'DELETE');
                        await refresh();
                        notify('位置分享已停止。');
                      })
                    }
                  >
                    停止分享
                  </button>
                )}
              </div>
            </section>
            <section className="page-card social-sharing" aria-labelledby="social-sharing-title">
              <div className="page-card-head">
                <h2 id="social-sharing-title">正在分享</h2>
                <small className="page-num">{liveLocations.length}</small>
              </div>
              {!liveLocations.length && (
                <p className="page-help" role={overview ? undefined : 'status'}>
                  <span>
                    {overview
                      ? '现在还没有人分享位置。朋友主动分享后，会出现在这里。'
                      : '正在读取位置分享…'}
                  </span>
                </p>
              )}
              <ul className="social-rows">
                {liveLocations.map((p) => (
                  <li className="social-row" key={p.userId}>
                    <span
                      className={`social-dot${p.userId === session.user.id ? ' is-me' : ''}`}
                      aria-hidden="true"
                    >
                      <MapPin size={16} />
                    </span>
                    <div className="social-row-copy">
                      <b>{names[p.userId] || '联系人'}</b>
                      <small className="page-num">
                        {p.latitude.toFixed(3)}, {p.longitude.toFixed(3)} · 约 {Math.round(p.accuracy)}{' '}
                        米范围 · {dateLabel(p.updatedAt)} 更新 · {dateLabel(p.expiresAt)} 失效
                      </small>
                    </div>
                    {p.userId === session.user.id && <Pill tone="success">我</Pill>}
                  </li>
                ))}
              </ul>
            </section>
          </div>
        )}
      </div>
    </div>
  );
}

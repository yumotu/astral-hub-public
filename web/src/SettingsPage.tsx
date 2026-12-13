import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  BarChart3,
  Bell,
  Bot,
  Check,
  Cloud,
  Copy,
  KeyRound,
  LayoutDashboard,
  LoaderCircle,
  Palette,
  RefreshCw,
  ShieldCheck,
  Wifi,
} from 'lucide-react';
import { PaSendSettings } from './PaSendSettings';
import { testConfiguredAI } from './ai';
import { validateSettings } from './data';
import type { Settings, StartupPage, SyncStatus } from './types';
import { useAssistantPreferences } from './assistant-preferences';
import { NotificationSettings } from './NotificationCenter';
import { AppUpdates } from './AppUpdates';
import type { NotificationModel } from './notifications';
import { MobileNavigationSettings, useOptionalMobilePanels } from './MobilePanels';
import { PageSectionPanel } from './PageSectionPanel';
import { ThemeSettings } from './Theme';
import { UsagePanel } from './UsagePanel';
import { AdminPermissions } from './AdminPermissions';
import { MemorySettings } from './MemorySettings';
import './SettingsPage.css';

const GROUPS = [
  {
    id: 'appearance',
    icon: Palette,
    name: '外观与操作',
    summary: '配色、启动页、滑动',
    desc: '配色、启动页和手机上的滑动方式，只影响当前设备。',
  },
  {
    id: 'assistant',
    icon: Bot,
    name: '助手与记忆',
    summary: '回复方式与长期记忆',
    desc: '助手怎样回复，以及它在跨对话、跨设备之间记住的内容。',
  },
  {
    id: 'connection',
    icon: Cloud,
    name: '连接与服务',
    summary: '调用方式与同步',
    desc: 'DeepSeek 的调用方式、个人服务器与数据同步。',
  },
  {
    id: 'notifications',
    icon: Bell,
    name: '通知',
    summary: '权限与提醒方式',
    desc: '哪些事情会提醒你，以及通知在这台设备上如何出现。',
  },
  {
    id: 'account',
    icon: ShieldCheck,
    name: '账号与管理',
    summary: '密码与项目授权',
    desc: '登录安全，以及管理员对服务器项目的授权。',
  },
  {
    id: 'usage',
    icon: BarChart3,
    name: '更新与用量',
    summary: '更新、用量与费用',
    desc: '客户端更新，以及各账户的 Token 用量与估算费用。',
  },
] as const;
export type SettingsGroup = (typeof GROUPS)[number]['id'];
const GROUP_IDS: SettingsGroup[] = GROUPS.map((group) => group.id);
const NARROW = '(max-width: 1100px)';

type Feedback = { card: 'ai' | 'server'; kind: 'error' | 'success'; text: string };

function CardFeedback({ card, feedback }: { card: Feedback['card']; feedback: Feedback | null }) {
  const success = feedback?.card === card && feedback.kind === 'success' ? feedback.text : '';
  const error = feedback?.card === card && feedback.kind === 'error' ? feedback.text : '';
  return (
    <>
      <p className={`st-feedback${success ? ' is-ok' : ''}`} role="status" aria-atomic="true">
        {success && (
          <>
            <Check size={15} aria-hidden="true" />
            {success}
          </>
        )}
      </p>
      {error && (
        <p className="st-feedback is-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

export function SettingsPage({
  settings,
  save,
  test,
  status,
  sync,
  syncing,
  count,
  lastSync,
  notify,
  notifications,
  admin = false,
  startupPage,
  setStartupPage,
  openAccount,
  groupRequest = null,
}: {
  settings: Settings;
  save: (s: Settings) => void;
  test: (s: Settings) => Promise<SyncStatus>;
  status: SyncStatus | null;
  sync: () => void;
  syncing: boolean;
  count: number;
  lastSync: string;
  notify: (s: string) => void;
  notifications: NotificationModel;
  admin?: boolean;
  startupPage: StartupPage;
  setStartupPage: (page: StartupPage) => void;
  openAccount: () => void;
  groupRequest?: { group: SettingsGroup; seq: number } | null;
}) {
  const mobilePanels = useOptionalMobilePanels();
  const [draft, setDraft] = useState(settings);
  const { showThinking, setShowThinking, messageMode, setMessageMode } = useAssistantPreferences();
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [busy, setBusy] = useState('');
  const [active, setActive] = useState<SettingsGroup>('appearance');
  const pinnedUntil = useRef(0);
  const pendingPanelGroup = useRef<SettingsGroup | null>(null);
  const groupRefs = useRef<Partial<Record<SettingsGroup, HTMLElement | null>>>({});
  const tabsRef = useRef<HTMLElement>(null);
  const mainRef = useRef<HTMLDivElement>(null);
  const align = useRef<{ group: SettingsGroup | null; until: number }>({ group: null, until: 0 });

  function field(key: keyof Settings, value: string | boolean) {
    setDraft((s) => ({ ...s, [key]: value }));
    setFeedback(null);
  }
  function persist(card: Feedback['card']) {
    try {
      save(draft);
      setFeedback({ card, kind: 'success', text: '本机配置已保存。' });
    } catch (e) {
      setFeedback({ card, kind: 'error', text: (e as Error).message });
    }
  }
  async function testAI() {
    setBusy('ai');
    setFeedback(null);
    try {
      validateSettings(draft);
      await testConfiguredAI(draft);
      if (draft.aiMode === 'server') await test(draft);
      save(draft);
      setFeedback({
        card: 'ai',
        kind: 'success',
        text:
          draft.aiMode === 'server'
            ? '服务器已连接 DeepSeek，设备无需填写 API Key。'
            : '本机已直接连接 DeepSeek，密钥有效。',
      });
    } catch (e) {
      setFeedback({ card: 'ai', kind: 'error', text: (e as Error).message });
    } finally {
      setBusy('');
    }
  }
  async function connect() {
    setBusy('sync');
    setFeedback(null);
    try {
      validateSettings(draft);
      await test(draft);
      save(draft);
      setFeedback({
        card: 'server',
        kind: 'success',
        text:
          draft.aiMode === 'server'
            ? '服务器连接成功，可使用服务器 AI 与数据同步。'
            : '同步服务连接成功。AI 请求由本机直连。',
      });
    } catch (e) {
      setFeedback({ card: 'server', kind: 'error', text: (e as Error).message });
    } finally {
      setBusy('');
    }
  }
  function inset() {
    const tabs = tabsRef.current;
    return tabs?.offsetParent ? tabs.offsetHeight + 12 : 16;
  }
  function goTo(group: SettingsGroup, focus: boolean) {
    const target = groupRefs.current[group];
    if (!target) return;
    setActive(group);
    // 平滑滚动期间目录高亮保持为用户点选的分组，滚动停下后再交给滚动位置决定。
    pinnedUntil.current = Date.now() + 800;
    // 跳转后的短时间内，上方卡片的内容可能还在异步加载；内容高度一变就朝修正后的位置重新滚动。
    align.current = { group, until: Date.now() + 1500 };
    scrollToEnd(group);
    if (focus) target.focus({ preventScroll: true });
  }
  function scrollToEnd(group: SettingsGroup) {
    const target = groupRefs.current[group];
    if (!target) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({
      top: Math.max(0, target.getBoundingClientRect().top + window.scrollY - inset()),
      behavior: reduce ? 'auto' : 'smooth',
    });
  }

  useLayoutEffect(() => {
    if (!groupRequest) return;
    // Let the command panel finish closing and restoring scroll/focus first.
    const frame = requestAnimationFrame(() => goTo(groupRequest.group, true));
    return () => cancelAnimationFrame(frame);
  }, [groupRequest]);

  useEffect(() => {
    if (mobilePanels?.displayPanel || !pendingPanelGroup.current) return;
    const group = pendingPanelGroup.current;
    pendingPanelGroup.current = null;
    // 父组件的滚动锁清理后，减动效时直接定位，其余情况下等一帧再开始滚动。
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      goTo(group, true);
      return;
    }
    const frame = requestAnimationFrame(() => goTo(group, true));
    return () => cancelAnimationFrame(frame);
  }, [mobilePanels?.displayPanel]);

  useEffect(() => {
    const main = mainRef.current;
    if (!main || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      const { group, until } = align.current;
      if (!group) return;
      const target = groupRefs.current[group];
      if (!target) return;
      if (Date.now() > until) {
        align.current.group = null;
        return;
      }
      if (Math.abs(target.getBoundingClientRect().top - inset()) > 1) scrollToEnd(group);
    });
    // 用户自己滚动时不再校正位置。
    const cancel = () => {
      align.current.until = 0;
    };
    window.addEventListener('wheel', cancel, { passive: true });
    window.addEventListener('touchstart', cancel, { passive: true });
    window.addEventListener('keydown', cancel);
    observer.observe(main);
    return () => {
      observer.disconnect();
      window.removeEventListener('wheel', cancel);
      window.removeEventListener('touchstart', cancel);
      window.removeEventListener('keydown', cancel);
    };
  }, []);

  useEffect(() => {
    let frame = 0;
    const narrow = window.matchMedia(NARROW);
    const update = () => {
      frame = 0;
      if (Date.now() < pinnedUntil.current) return;
      const tabs = tabsRef.current;
      const line = (narrow.matches && tabs?.offsetParent ? tabs.offsetHeight : 0) + 24;
      let current: SettingsGroup = GROUP_IDS[0];
      for (const id of GROUP_IDS) {
        const element = groupRefs.current[id];
        if (element && element.getBoundingClientRect().top <= line) current = id;
      }
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) {
        current = GROUP_IDS[GROUP_IDS.length - 1];
      }
      setActive(current);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
    };
  }, []);

  useEffect(() => {
    const tabs = tabsRef.current;
    const chip = tabs?.querySelector<HTMLElement>(`[data-group="${active}"]`);
    if (!tabs || !chip || !tabs.offsetParent) return;
    const left = chip.offsetLeft;
    const right = left + chip.offsetWidth;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const behavior = reduce ? 'auto' : 'smooth';
    if (left < tabs.scrollLeft + 8) tabs.scrollTo({ left: Math.max(0, left - 8), behavior });
    else if (right > tabs.scrollLeft + tabs.clientWidth - 8) {
      tabs.scrollTo({ left: right - tabs.clientWidth + 8, behavior });
    }
  }, [active]);

  const server = draft.aiMode === 'server';
  return (
    <div className="page-settings">
      {mobilePanels && (
        <PageSectionPanel
          title="设置分组"
          trigger={GROUPS.find((item) => item.id === active)?.name ?? '外观与操作'}
          sections={GROUPS.map(({ id, name, desc, icon: Icon }) => ({
            id,
            label: name,
            description: desc,
            icon: <Icon size={19} aria-hidden="true" />,
          }))}
          active={active}
          onSelect={(id) => {
            const group = id as SettingsGroup;
            setActive(group);
            pinnedUntil.current = Date.now() + 800;
            if (mobilePanels.displayPanel) {
              pendingPanelGroup.current = group;
            } else {
              goTo(group, true);
            }
          }}
        />
      )}
      <header className="st-hero">
        <h1>连接与设置</h1>
        <p>外观、助手、连接与通知都在这里，改动会保存在当前设备或个人服务器。</p>
      </header>
      <nav className="st-tabs" aria-label="设置分组" ref={tabsRef}>
        {GROUPS.map((group) => {
          const Icon = group.icon;
          return (
            <button
              key={group.id}
              type="button"
              className="st-tab"
              data-group={group.id}
              aria-controls={`st-group-${group.id}`}
              aria-current={active === group.id ? 'true' : undefined}
              onClick={() => goTo(group.id, true)}
            >
              <Icon size={15} aria-hidden="true" />
              <span>{group.name}</span>
            </button>
          );
        })}
      </nav>
      <div className="st-layout">
        <nav className="st-dir" aria-label="设置分组">
          {GROUPS.map((group) => {
            const Icon = group.icon;
            return (
              <button
                key={group.id}
                type="button"
                className="st-dir-item"
                data-group={group.id}
                aria-controls={`st-group-${group.id}`}
                aria-current={active === group.id ? 'true' : undefined}
                onClick={() => goTo(group.id, true)}
              >
                <Icon size={18} aria-hidden="true" />
                <b>{group.name}</b>
                <small>{group.summary}</small>
              </button>
            );
          })}
        </nav>
        <div className="st-main" ref={mainRef}>
          <section
            className="st-group"
            id="st-group-appearance"
            tabIndex={-1}
            aria-labelledby="st-title-appearance"
            ref={(element) => {
              groupRefs.current.appearance = element;
            }}
          >
            <div className="st-group-head">
              <h2 id="st-title-appearance">
                <Palette size={18} aria-hidden="true" />
                <span>外观与操作</span>
              </h2>
              <p>配色、启动页和手机上的滑动方式，只影响当前设备。</p>
            </div>
            <div className="st-group-cards">
              <ThemeSettings />
              <section className="surface" aria-labelledby="st-c-startup">
                <div className="section-title">
                  <LayoutDashboard size={21} />
                  <h2 id="st-c-startup">启动页</h2>
                  <span className="tag">当前设备 · 立即生效</span>
                </div>
                <p className="field-help">
                  选择打开星屿时进入的首页。
                </p>
                <div className="startup-page-options" role="group" aria-label="启动页选择">
                  <button
                    type="button"
                    aria-pressed={startupPage === 'personal-agent'}
                    onClick={() => setStartupPage('personal-agent')}
                  >
                    <span className="st-option-icon" aria-hidden="true">
                      <Bot size={17} />
                    </span>
                    <span className="st-option-copy">
                      <strong>Personal Agent</strong>
                      <small>打开个人助理首页</small>
                    </span>
                  </button>
                  <button
                    type="button"
                    aria-pressed={startupPage === 'workspace'}
                    onClick={() => setStartupPage('workspace')}
                  >
                    <span className="st-option-icon" aria-hidden="true">
                      <LayoutDashboard size={17} />
                    </span>
                    <span className="st-option-copy">
                      <strong>工作台</strong>
                      <small>今日待办、邮件事项与风险</small>
                    </span>
                  </button>
                  <button
                    type="button"
                    aria-pressed={startupPage === 'conversation'}
                    onClick={() => setStartupPage('conversation')}
                  >
                    <span className="st-option-icon" aria-hidden="true">
                      <Bot size={17} />
                    </span>
                    <span className="st-option-copy">
                      <strong>上次对话</strong>
                      <small>继续上次智能助手上下文</small>
                    </span>
                  </button>
                </div>
              </section>
              {mobilePanels && <MobileNavigationSettings />}
            </div>
          </section>

          <section
            className="st-group"
            id="st-group-assistant"
            tabIndex={-1}
            aria-labelledby="st-title-assistant"
            ref={(element) => {
              groupRefs.current.assistant = element;
            }}
          >
            <div className="st-group-head">
              <h2 id="st-title-assistant">
                <Bot size={18} aria-hidden="true" />
                <span>助手与记忆</span>
              </h2>
              <p>助手怎样回复，以及它在跨对话、跨设备之间记住的内容。</p>
            </div>
            <div className="st-group-cards">
              <section className="surface" aria-labelledby="st-c-assistant">
                <div className="section-title">
                  <Bot size={21} />
                  <h2 id="st-c-assistant">智能助手偏好</h2>
                  <span className="tag">当前设备 · 立即生效</span>
                </div>
                <PaSendSettings settings={settings} />
                <label className="check-line">
                  <input
                    type="checkbox"
                    checked={showThinking}
                    onChange={(event) => setShowThinking(event.target.checked)}
                  />
                  <span>
                    显示思考过程
                    <small>展开查看模型实际返回的思考内容。思考强度在聊天输入区调节。</small>
                  </span>
                </label>
                <label className="field-label" htmlFor="pi-message-mode">
                  连续发送
                </label>
                <div className="st-select">
                  <select
                    id="pi-message-mode"
                    className="standard-input"
                    value={messageMode}
                    aria-describedby="pi-message-mode-help"
                    onChange={(event) => setMessageMode(event.target.value as 'steer' | 'queue')}
                  >
                    <option value="steer">补充当前任务（默认）</option>
                    <option value="queue">等待下一条</option>
                  </select>
                </div>
                <p className="field-help" id="pi-message-mode-help">
                  {messageMode === 'steer'
                    ? '点击即向当前 Agent 发送补充，在当前工具步骤结束后的下一次模型调用读取，无需等待整个任务完成。'
                    : '新指令排入队列，等待当前任务完成后再执行；排队消息可编辑或撤回。'}
                </p>
              </section>
              <MemorySettings settings={settings} />
              <section className="surface" aria-labelledby="st-c-sync">
                <div className="section-title">
                  <Cloud size={21} />
                  <h2 id="st-c-sync">记忆，跨过设备的边界</h2>
                </div>
                <div className="st-sync">
                  <dl className="st-sync-stats">
                    <div>
                      <dt>本机手记</dt>
                      <dd>
                        <b>{count}</b> 篇
                      </dd>
                    </div>
                    <div>
                      <dt>同步状态</dt>
                      <dd>{lastSync ? `最近同步 ${lastSync}` : '尚未同步'}</dd>
                    </div>
                  </dl>
                  <button
                    className="secondary"
                    disabled={syncing || !(settings.sessionToken || settings.token)}
                    onClick={sync}
                  >
                    <RefreshCw className={syncing ? 'spin' : ''} size={16} />
                    立即同步
                  </button>
                </div>
              </section>
            </div>
          </section>

          <section
            className="st-group"
            id="st-group-connection"
            tabIndex={-1}
            aria-labelledby="st-title-connection"
            ref={(element) => {
              groupRefs.current.connection = element;
            }}
          >
            <div className="st-group-head">
              <h2 id="st-title-connection">
                <Cloud size={18} aria-hidden="true" />
                <span>连接与服务</span>
              </h2>
              <p>DeepSeek 的调用方式、个人服务器与数据同步。</p>
            </div>
            <div className="st-group-cards">
              <section className="surface" aria-labelledby="st-c-ai">
                <div className="section-title">
                  <KeyRound size={21} />
                  <h2 id="st-c-ai">DeepSeek 调用方式</h2>
                  <span className="tag">{server ? '服务器调用' : '本机直连'}</span>
                </div>
                <label className="field-label" htmlFor="ai-mode">
                  调用方式
                </label>
                <div className="st-select">
                  <select
                    id="ai-mode"
                    className="standard-input"
                    value={draft.aiMode}
                    onChange={(e) => field('aiMode', e.target.value)}
                  >
                    <option value="server">服务器调用（推荐）</option>
                    <option value="local">本机直连</option>
                  </select>
                </div>
                {server ? (
                  <>
                    <p className="field-help">
                      API Key 仅保存在个人服务器。设备使用下方访问令牌发起解读，密钥不会下发到设备。
                    </p>
                    <p className="inline-hint">
                      {status?.aiConfigured
                        ? `服务器已配置模型：${status.model}`
                        : '先填写下方服务器地址与访问令牌，再测试连接。'}
                    </p>
                    <p className="field-help">测试读取模型列表，不生成解读。先完成下方服务器连接设置。</p>
                  </>
                ) : (
                  <>
                    <label className="field-label" htmlFor="local-api-key">
                      DeepSeek API Key
                    </label>
                    <input
                      id="local-api-key"
                      className="standard-input"
                      type="password"
                      autoComplete="off"
                      value={draft.apiKey}
                      onChange={(e) => field('apiKey', e.target.value)}
                      placeholder="sk-… 只在当前设备使用"
                    />
                    <p className="field-help">
                      发送至 api.deepseek.com，不经过你的同步服务器，也不加入跨设备同步。
                    </p>
                    <label className="field-label" htmlFor="local-model">
                      模型名称
                    </label>
                    <input
                      id="local-model"
                      className="standard-input"
                      value={draft.model}
                      onChange={(e) => field('model', e.target.value)}
                      placeholder="deepseek-flash"
                      list="deepseek-models"
                    />
                    <datalist id="deepseek-models">
                      <option value="deepseek-flash" />
                      <option value="deepseek-v4-pro" />
                    </datalist>
                    <label className="checkbox-row">
                      <input
                        type="checkbox"
                        checked={draft.rememberKey}
                        onChange={(e) => field('rememberKey', e.target.checked)}
                      />
                      <span>
                        在此设备保存 API Key
                        <small>
                          默认仅在当前会话使用。勾选后保存到本机浏览器／应用存储，其他设备需分别填写。
                        </small>
                      </span>
                    </label>
                    <p className="field-help">测试仅读取模型列表，不生成解读。无需同步服务器也能抽牌、解读和运行插件。</p>
                  </>
                )}
                <div className="st-foot">
                  <CardFeedback card="ai" feedback={feedback} />
                  <div className="action-row st-actions">
                    <button
                      className="primary"
                      disabled={!!busy || (server && !(draft.sessionToken || draft.token)) || (!server && !draft.apiKey.trim())}
                      onClick={testAI}
                    >
                      {busy === 'ai' ? (
                        <LoaderCircle className="spin" size={16} />
                      ) : (
                        <Wifi size={16} />
                      )}
                      {server ? '测试服务器 AI' : '测试本机直连'}
                    </button>
                    <button className="secondary" onClick={() => persist('ai')}>
                      {server ? '保存调用方式' : '保存本机配置'}
                    </button>
                    {!server && (
                      <a
                        className="text-link"
                        href="https://platform.deepseek.com/api_keys"
                        target="_blank"
                        rel="noreferrer"
                      >
                        获取密钥
                        <ArrowUpRight size={13} />
                      </a>
                    )}
                  </div>
                </div>
              </section>
              <section className="surface" aria-labelledby="st-c-server">
                <div className="section-title">
                  <Cloud size={21} />
                  <h2 id="st-c-server">个人服务器</h2>
                  <span className="tag">{status ? '已连接' : '可选'}</span>
                </div>
                <label className="field-label" htmlFor="server-url">
                  同步服务器地址
                </label>
                <input
                  id="server-url"
                  type="url"
                  className="standard-input"
                  value={draft.url}
                  onChange={(e) => field('url', e.target.value)}
                  placeholder="https://astral.example.com"
                />
                <p className="field-help">
                  网页版留空可连接本站；桌面、安卓填写 HTTPS 地址。SSH 隧道可填
                  http://127.0.0.1:8789。服务器模式下也使用此地址请求 AI。
                </p>
                <p className="field-help">
                  推荐先在左侧「我的账号」登录。账号按用户隔离手记、插件与 Pi
                  对话，普通成员无需获得管理员令牌。
                </p>
                <details className="st-details">
                  <summary>旧版设备令牌连接</summary>
                  <div className="st-details-body">
                    <label className="field-label" htmlFor="server-token">
                      管理员设备令牌（兼容旧版，可留空）
                    </label>
                    <input
                      id="server-token"
                      className="standard-input"
                      type="password"
                      autoComplete="off"
                      value={draft.token}
                      onChange={(e) => field('token', e.target.value)}
                      placeholder="已登录账号无需填写；管理员可使用 APP_TOKEN"
                    />
                    <label className="checkbox-row">
                      <input
                        type="checkbox"
                        checked={draft.remember}
                        onChange={(e) => field('remember', e.target.checked)}
                      />
                      <span>
                        在此设备记住管理员令牌
                        <small>用于数据同步和服务器 AI，与 DeepSeek API Key 相互独立。</small>
                      </span>
                    </label>
                  </div>
                </details>
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={draft.autoSync}
                    onChange={(e) => field('autoSync', e.target.checked)}
                  />
                  <span>
                    自动同步占卜手记
                    <small>
                      前台每 30 秒检查一次。同步包含问题、牌阵与已生成解读，不包含 API Key。
                    </small>
                  </span>
                </label>
                <div className="st-foot">
                  <CardFeedback card="server" feedback={feedback} />
                  <div className="action-row st-actions">
                    <button
                      className="primary"
                      disabled={!!busy || !(draft.sessionToken || draft.token)}
                      onClick={connect}
                    >
                      {busy === 'sync' ? (
                        <LoaderCircle className="spin" size={16} />
                      ) : (
                        <Cloud size={16} />
                      )}
                      测试并保存同步连接
                    </button>
                    <button className="secondary" onClick={() => persist('server')}>
                      保存设置
                    </button>
                  </div>
                </div>
              </section>
              <section className="surface device-card" aria-labelledby="st-c-device">
                <div className="section-title">
                  <ShieldCheck size={21} />
                  <h2 id="st-c-device">各自负责，连接自由</h2>
                </div>
                <div>
                  <span>当前设备</span>
                  <b>抽牌、记录与模式选择</b>
                </div>
                <div>
                  <span>DeepSeek</span>
                  <b>{server ? '由个人服务器请求' : '由设备直接请求'}</b>
                </div>
                <div>
                  <span>个人服务器</span>
                  <b>同步与可选 AI 服务</b>
                </div>
                <div>
                  <span>社交功能</span>
                  <b>联系人私聊与地图</b>
                </div>
                <p className="field-help">
                  通过「我的账号」登录后，可在「联系人与地图」私聊或主动分享位置，也可使用 Pi 智能助手。
                </p>
              </section>
              <section className="surface" aria-labelledby="st-c-key">
                <div className="section-title">
                  <KeyRound size={21} />
                  <h2 id="st-c-key">密钥按模式保存</h2>
                </div>
                <p className="field-help">
                  服务器调用时，密钥由个人服务器保管，不下发到设备。本机直连时，密钥只在当前设备使用，不加入同步。
                </p>
              </section>
              <section className="surface setup-guide" aria-labelledby="st-c-setup">
                <div className="section-title">
                  <Cloud size={21} />
                  <h2 id="st-c-setup">部署同步服务</h2>
                </div>
                <ol>
                  <li>
                    运行 <code>npm run init</code>，在服务器生成 <code>APP_TOKEN</code>。
                  </li>
                  <li>部署服务并配置 HTTPS 或 SSH 隧道。服务器模式需在服务器配置 DeepSeek 密钥。</li>
                  <li>
                    各设备连接同一服务器并登录自己的账号；朋友使用管理员生成的邀请码注册。本机模式另外填写
                    API Key。
                  </li>
                </ol>
                <button
                  className="text-link"
                  onClick={() =>
                    navigator.clipboard
                      ?.writeText('npm ci\nnpm run init\nnpm run build\nnpm start')
                      .then(() => notify('启动命令已复制。'))
                      .catch(() => notify('请查看项目 README。'))
                  }
                >
                  复制启动命令
                  <Copy size={14} />
                </button>
              </section>
            </div>
          </section>

          <section
            className="st-group"
            id="st-group-notifications"
            tabIndex={-1}
            aria-labelledby="st-title-notifications"
            ref={(element) => {
              groupRefs.current.notifications = element;
            }}
          >
            <div className="st-group-head">
              <h2 id="st-title-notifications">
                <Bell size={18} aria-hidden="true" />
                <span>通知</span>
              </h2>
              <p>哪些事情会提醒你，以及通知在这台设备上如何出现。</p>
            </div>
            <div className="st-group-cards">
              <NotificationSettings model={notifications} />
            </div>
          </section>

          <section
            className="st-group"
            id="st-group-account"
            tabIndex={-1}
            aria-labelledby="st-title-account"
            ref={(element) => {
              groupRefs.current.account = element;
            }}
          >
            <div className="st-group-head">
              <h2 id="st-title-account">
                <ShieldCheck size={18} aria-hidden="true" />
                <span>账号与管理</span>
              </h2>
              <p>登录安全，以及管理员对服务器项目的授权。</p>
            </div>
            <div className="st-group-cards">
              <section className="surface" aria-labelledby="st-c-account">
                <div className="section-title">
                  <ShieldCheck size={21} />
                  <h2 id="st-c-account">账号安全</h2>
                </div>
                <p className="field-help">
                  修改密码、选择是否在这台设备保持登录，都在「我的账号」里进行。
                </p>
                <div className="action-row">
                  <button className="secondary" onClick={openAccount}>
                    打开我的账号
                    <ArrowRight size={15} />
                  </button>
                </div>
              </section>
              {admin && <AdminPermissions settings={settings} />}
            </div>
          </section>

          <section
            className="st-group"
            id="st-group-usage"
            tabIndex={-1}
            aria-labelledby="st-title-usage"
            ref={(element) => {
              groupRefs.current.usage = element;
            }}
          >
            <div className="st-group-head">
              <h2 id="st-title-usage">
                <BarChart3 size={18} aria-hidden="true" />
                <span>更新与用量</span>
              </h2>
              <p>客户端更新，以及各账户的 Token 用量与估算费用。</p>
            </div>
            <div className="st-group-cards">
              <AppUpdates settings={settings} />
              <UsagePanel settings={settings} />
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

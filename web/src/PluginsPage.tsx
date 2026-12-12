import { useState, useEffect, useRef } from 'react';
import {
  Sparkles,
  Layers,
  BookOpen,
  Puzzle,
  ArrowUpRight,
  ArrowRight,
  Cloud,
  Plus,
  X,
  Trash2,
  LoaderCircle,
  Shield,
  WandSparkles,
  Pencil,
  CheckCircle2,
  GripVertical,
  ChevronUp,
  ChevronDown,
  CircleAlert,
  Ellipsis,
} from 'lucide-react';
import { api } from './data';
import { pluginSchema } from '../../shared/deck.mjs';
import examplePlugin from '../../server/plugins/journal.example.json';
import type { Settings, Plugin, User } from './types';
import { PluginPackageImport, PluginPackagePage, PluginPackages } from './PluginPackages';
import type { PackageNotice, PackageView } from './PluginPackages';
import { runAIPlugin } from './ai';

type PluginErrorScope = 'editor' | 'run' | 'remove';
export default function Plugins({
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

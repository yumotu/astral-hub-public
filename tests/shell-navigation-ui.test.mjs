import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = (name) => readFile(new URL(`../web/src/${name}`, import.meta.url), 'utf8');

test('shell mounts motion.css before style.css and keeps the primary navigation contract', async () => {
  const main = await read('main.tsx');
  const panels = await read('MobilePanels.tsx');

  // 动效令牌必须在基础样式之前生效。
  assert.match(main, /import '\.\/motion\.css';\nimport '\.\/style\.css';/);
  // 底部导航与命令面板挂载在壳层里。
  assert.match(main, /<MobileBottomNav\b/);
  assert.match(main, /<CommandPalette\b/);
  assert.match(main, /superagent: caretakerUnread/);
  const navigation = await read('shell/navigation.ts');
  // 主导航五项带副标题、短标签、aria-current 与可访问名称。
  for (const label of ['星屿', '智能助手', '探索', '工作台', '联系人'])
    assert.ok(navigation.includes(`label: '${label}'`), `missing nav label ${label}`);
  assert.match(navigation, /rail: '星屿'/);
  assert.match(main, /aria-current=\{page === n\.id \? 'page' : undefined\}/);
  assert.match(main, /className=\{`nav-item \$\{page === n\.id \? 'active' : ''\}`\}/);
  // 关注雷达明确是 SuperAgent 的动态视图。
  assert.match(navigation, /name: '关注雷达', description: 'SuperAgent 动态视图'/);
  // 冗余装饰块彻底移除。
  assert.doesNotMatch(main, /sidebar-note/);
  // 汉堡按钮保留在 DOM 供原生测试点击，但不再由 CSS 显示。
  assert.match(main, /aria-label="打开导航"/);
  // 壳层断点统一到 768：抽屉阈值随底部导航一起放宽。
  assert.match(panels, /side === 'workspace' && innerWidth > 768/);
  assert.doesNotMatch(panels, /innerWidth > 700/);
});

test('bottom nav keeps the SuperAgent dot apart from the 「更多」 counter', async () => {
  const nav = await read('MobileBottomNav.tsx');
  const css = await read('mobile-navigation.css');

  // 「更多」只汇总联系人与邮件，管家的未读不再混入这个数字。
  assert.match(nav, /\['social', 'mail'\] as const/);
  assert.doesNotMatch(nav, /\['social', 'mail', 'superagent'\]/);
  // 管家有未读时只在 SuperAgent 标签上显示红点，数量写进可访问名称。
  assert.match(nav, /index === 0 && superagentUnread && <span className="tab-dot" aria-hidden="true" \/>/);
  assert.match(nav, /条未读`/);
  assert.match(css, /nav\.mobile-bottom-nav \.tab-dot \{[^}]*background: var\(--danger\)/);
});

test('command palette exposes Cmd/Ctrl+K, the shared trigger and grouped entries', async () => {
  const main = await read('main.tsx');

  assert.match(main, /event\.metaKey \|\| event\.ctrlKey/);
  assert.match(main, /event\.key\.toLowerCase\(\) !== 'k'/);
  assert.match(main, /window\.addEventListener\('keydown', onKeyDown\)/);
  assert.match(main, /window\.removeEventListener\('keydown', onKeyDown\)/);
  assert.match(main, /useBackLayer\(paletteOpen, \(\) => setPaletteOpen\(false\), 95\)/);
  assert.match(main, /aria-label="打开命令面板"/);
  assert.match(main, /aria-haspopup="dialog"/);
  assert.match(main, /aria-expanded=\{paletteOpen\}/);
  assert.match(main, /className="cmdk-trigger"/);
  // 条目来源：页面、插件、最近会话（服务端目录）、快捷操作。
  assert.match(main, /group: '页面'/);
  assert.match(main, /group: '插件'/);
  assert.match(main, /group: '最近会话'/);
  assert.match(main, /\/assistant\/conversations\?targets=deferred/);
  assert.match(main, /group: '快捷操作'/);
  assert.match(main, /打开个人周期面板/);
  assert.match(main, /useMemo<PaletteEntry\[\]>/);
});

test('sidebar plugin shelf collapses to an icon grid with a per-account preference', async () => {
  const main = await read('shell/SidebarPluginShelf.tsx');
  const css = await read('assistant-deepseek.css');

  assert.match(main, /aria-label=\{collapsed \? '展开插件入口' : '折叠插件入口'\}/);
  assert.match(main, /aria-expanded=\{!collapsed\}/);
  assert.match(main, /data-collapsed=\{collapsed \? 'true' : 'false'\}/);
  assert.match(main, /scopedStorageKey\('plugin-shelf', scope\)/);
  assert.match(main, /aria-label=\{`打开插件 \$\{plugin\.name\}`\}/);
  assert.doesNotMatch(main, /title=\{`打开插件 \$\{plugin\.name\}`\}/);
  assert.match(css, /\[data-collapsed='true'\]/);
  assert.match(css, /\.nav-item\[aria-current='page'\]/);
  assert.match(css, /\.nav-rail-label/);
});

test('sidebar keeps vertical scrolling without reserving space for native scrollbars', async () => {
  const css = await read('style.css');
  const nav = css.match(/\.sidebar nav \{([^}]+)\}/)?.[1] ?? '';

  assert.match(nav, /overflow-y: auto;/);
  assert.match(nav, /overflow-x: hidden;/);
  assert.match(nav, /scrollbar-width: none;/);
  assert.match(css, /\.sidebar nav::-webkit-scrollbar \{\s*display: none;/);
});

test('both headers share one topbar height and one shared action cluster', async () => {
  const style = await read('style.css');
  const workspaceCss = await read('assistant-workspace.css');
  const icons = await read('icons.css');

  assert.match(style, /\.topbar \{[^}]*height: var\(--topbar-height\);/);
  assert.match(style, /\.topbar \{[^}]*padding: 0 20px;/);
  assert.match(
    workspaceCss,
    /\.assistant-workspace-heading \{[^}]*height: var\(--topbar-height\);/,
  );
  assert.match(icons, /height: calc\(var\(--topbar-height\) \+ env\(safe-area-inset-top\)\)/);
  // 智能助手头部不再为共用控件簇特设样式。
  assert.doesNotMatch(workspaceCss, /\.workspace-header-actions \.global-theme-toggle/);
  assert.doesNotMatch(workspaceCss, /\.workspace-header-actions \.connection-pill/);
  assert.match(workspaceCss, /\.workspace-header-actions \{[^}]*margin-left: auto;/);
  // 移动端两套头部共用紧凑控件。
  assert.match(icons, /:is\(\.topbar, \.assistant-workspace-heading\) \.connection-pill/);
  assert.match(icons, /\.topbar-actions \{[^}]*gap: 6px;/);
  assert.match(style, /\.cmdk-trigger \{[^}]*height: 32px;/);
});

test('bottom navigation reserves space on scroll pages, flex pages and the toast', async () => {
  const style = await read('style.css');

  assert.match(style, /@media \(max-width: 768px\) \{/);
  assert.match(
    style,
    /\.workspace > main \{[^}]*padding-bottom: calc\(var\(--bottom-nav-space, 0px\) \+ 24px\)/,
  );
  assert.match(
    style,
    /\.workspace\.assistant-workspace \{[^}]*padding-bottom: var\(--bottom-nav-space, 0px\)/,
  );
  assert.match(style, /\.toast \{[^}]*bottom: calc\(var\(--bottom-nav-space, 0px\) \+ 16px\)/);
});

test('shell z-index values only use the shared tokens', async () => {
  for (const name of [
    'style.css',
    'assistant-workspace.css',
    'assistant-deepseek.css',
    'icons.css',
  ]) {
    const css = await read(name);
    assert.doesNotMatch(css, /z-index:\s*[1-9][0-9]*\s*;/, `${name} keeps a numeric z-index`);
    assert.doesNotMatch(css, /transition:\s*all\b/, `${name} transitions everything`);
  }
});

test('reduced motion preference is mirrored onto the document element', async () => {
  const main = await read('main.tsx');

  assert.match(main, /matchMedia\('\(prefers-reduced-motion: reduce\)'\)/);
  assert.match(main, /setAttribute\('data-motion', 'reduced'\)/);
  assert.match(main, /removeAttribute\('data-motion'\)/);
  assert.match(main, /query\.addEventListener\('change', sync\)/);
  assert.match(main, /query\.removeEventListener\('change', sync\)/);
});

test('the shell defers tarot, gallery and plugin management until navigation', async () => {
  const main = await read('main.tsx');
  assert.ok(main.trimEnd().split('\n').length < 1600);
  for (const [component, module] of [
    ['TarotHeader', 'TarotViews'],
    ['Tarot', 'TarotViews'],
    ['History', 'TarotViews'],
    ['Gallery', 'Gallery'],
    ['Plugins', 'PluginsPage'],
  ]) {
    assert.ok(main.includes(`const ${component} = lazy(() => import('./${module}')`), component);
    assert.ok(main.indexOf(`<${component}`) > main.indexOf('<Suspense fallback={<PageLoading'));
  }
  assert.doesNotMatch(main, /function (?:Tarot|ReadingView|ReadingDetail|History|Plugins|SidebarPluginShelf)\(/);
  assert.match(main, /import \{ SidebarPluginShelf \} from '\.\/shell\/SidebarPluginShelf'/);
});

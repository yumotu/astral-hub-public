import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = (name) => readFile(new URL(`../web/src/${name}`, import.meta.url), 'utf8');
const script = (name) => readFile(new URL(`../scripts/verification/${name}`, import.meta.url), 'utf8');
// 断点只允许这几档。
const BREAKPOINTS = ['360', '480', '768', '1100', '1101', '1200'];
const mediaWidths = (css) => [
  ...css.matchAll(/@media \((?:max|min)-width: (\d+)px\)/g),
].map((match) => match[1]);

test('the plugins page uses the page kit and keeps drag ordering with button alternatives', async () => {
  const main = await read('main.tsx');
  const plugins = await read('PluginsPage.tsx');
  const css = await read('plugins.css');
  assert.match(main, /import '\.\/page-kit\.css';\nimport '\.\/tarot\.css';\nimport '\.\/plugins\.css';/);
  assert.match(main, /page === 'plugins' \? 'plugins-main page-kit'/);
  // 整张卡片可以拖动，菜单里保留上移、下移作为不用拖动的办法。
  assert.match(plugins, /draggable=\{!editor && !wishOpen\}/);
  assert.match(plugins, /className="plugin-drag-handle"\s+role="img"\s+aria-label="拖动插件排序"/);
  assert.match(plugins, /aria-label=\{`将插件 \$\{p\.name\} 上移`\}/);
  assert.match(plugins, /aria-label=\{`将插件 \$\{p\.name\} 下移`\}/);
  assert.match(css, /\.plugin-item-draggable\.is-drag-over \{/);
  assert.match(css, /\.plugin-drag-handle \{/);
  // 网格：宽于 1100px 三列，769–1100px 两列，不宽于 768px 一列。
  assert.match(css, /\.plugin-grid \{\s*display: grid;\s*grid-template-columns: repeat\(3, minmax\(0, 1fr\)\);/);
  assert.match(css, /@media \(max-width: 1100px\) \{\s*\.plugin-grid \{\s*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);/);
  assert.match(css, /@media \(max-width: 768px\) \{\s*\.plugin-grid \{\s*grid-template-columns: minmax\(0, 1fr\);/);
  // 许愿与接入面板的按钮会展开、收起，关闭后焦点回到按钮。
  assert.match(plugins, /aria-expanded=\{wishOpen\}\s+aria-controls="plugin-panel-wish"/);
  assert.match(plugins, /aria-expanded=\{editor\}\s+aria-controls="plugin-panel-editor"/);
  assert.match(plugins, /aria-label="关闭许愿面板"\s+onClick=\{\(\) => closePanel\('wish'\)\}/);
  assert.match(plugins, /\(which === 'wish' \? wishButton : editorButton\)\.current\?\.focus\(\);/);
});

test('the plugins page reports the server sync instead of failing silently', async () => {
  const main = await read('main.tsx');
  const plugins = await read('PluginsPage.tsx');
  // 插件列表读不到时，连接状态保留，插件页单独提示并可以重新同步。
  assert.match(main, /const \[pluginSync, setPluginSync\] = useState<'idle' \| 'loading' \| 'error'>\('idle'\);/);
  assert.match(main, /setPluginSync\('loading'\);[\s\S]*?setPluginSync\('idle'\);[\s\S]*?\} catch \{\s*setPluginSync\('error'\);/);
  assert.match(main, /setStatus\(result\);[\s\S]*?await syncPlugins\(s\);\s+return result;/);
  // 读取连接状态的函数自己不再读取插件列表。
  const refresh = /const refresh = useCallback\(([\s\S]*?)\n  \);/.exec(main)?.[1] ?? '';
  assert.doesNotMatch(refresh, /\/plugins/);
  assert.match(refresh, /await syncPlugins\(s\);/);
  assert.match(plugins, /const syncing = connected && pluginSync === 'loading';/);
  assert.match(plugins, /<span role="status">正在同步服务器上的插件…<\/span>/);
  assert.match(plugins, /className="page-alert plugins-sync-error" role="alert"/);
  assert.match(plugins, /<button type="button" className="secondary" onClick=\{syncPlugins\}>\s*重新同步/);
  // 三个内置插件始终在，没有自定义插件时虚线卡片说明这一点。
  assert.match(plugins, /<b>\{plugins\.length \? '许愿一个新插件' : '还没有自定义插件'\}<\/b>/);
});

test('plugin styles live in their own file and use tokens', async () => {
  const css = await read('plugins.css');
  const base = await read('style.css');
  const shell = await read('assistant-deepseek.css');
  for (const name of ['plugin-grid', 'plugin-item', 'plugin-add', 'plugin-drag-handle', 'plugin-output', 'code-editor', 'info-caption'])
    assert.ok(!new RegExp(`\\.${name}[\\s.,:>{\\[]`).test(base), `style.css 仍有 .${name} 的规则`);
  for (const name of ['wish-panel', 'wish-target', 'wish-input', 'wish-draft', 'wish-prompt', 'plugin-item'])
    assert.ok(!new RegExp(`\\.${name}[\\s.,:>{\\[]`).test(shell), `assistant-deepseek.css 仍有 .${name} 的规则`);
  // 其他页面仍在使用的通用规则保留。
  assert.match(base, /\.info-banner \{/);
  assert.match(base, /\.file-button input \{/);
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b/i);
  assert.doesNotMatch(css, /!important/);
  assert.doesNotMatch(css, /border-radius: ([3-9]|\d{2,})px/);
  assert.deepEqual(mediaWidths(css).filter((width) => !BREAKPOINTS.includes(width)), []);
  // 切换只改变位置和透明度。
  for (const name of ['plugin-item-draggable', 'plugin-add', 'plugin-drag-handle', 'plugin-open']) {
    const block = new RegExp(`\\.${name}[^{]*\\{[^}]*transition:([^;]*);`).exec(css)?.[1] ?? '';
    assert.doesNotMatch(block, /(?<!-)(width|height|margin|padding|top|left|right|bottom)\b/, `${name} 的过渡包含布局属性`);
  }
});

test('each operation on the account page disables only its own button', async () => {
  const page = await read('AccountPage.tsx');
  assert.match(page, /async function task\(name: string, fn: \(\) => Promise<void>\)/);
  assert.match(page, /setBusy\(name\);/);
  assert.match(page, /setBusy\(\(current\) => \(current === name \? null : current\)\);/);
  for (const name of ['auth', 'profile', 'invite', 'copy', 'password', 'logout'])
    assert.ok(page.includes(`task('${name}',`), `缺少 ${name} 操作`);
  for (const name of ['auth', 'profile', 'invite', 'password', 'logout'])
    assert.ok(page.includes(`disabled={busy === '${name}'}`), `${name} 的按钮没有按自己的忙碌状态禁用`);
  assert.doesNotMatch(page, /disabled=\{busy\}/);
  assert.match(page, /\{busy === 'auth' \? \(/);
  // 邀请码框的圆角使用全局值；页面与外壳在同一个宽度（768px）切到手机布局。
  const base = await read('style.css');
  assert.match(base, /\.invite-result \{[^}]*border-radius: var\(--radius-md\);/);
  assert.match(base, /@media \(max-width: 768px\) \{[^@]*\.account-grid \{\s*grid-template-columns: 1fr;/);
  assert.doesNotMatch(base, /@media \(max-width: 700px\) \{[^@]*\.account-grid/);
  // 主内容区的内边距也在 768px 收窄，设置页标签行的留白与它保持一致。
  assert.match(base, /@media \(max-width: 768px\) \{\s*main \{\s*padding: 30px 20px 0;/);
  assert.doesNotMatch(base, /@media \(max-width: 700px\) \{[^@]*\n  main \{/);
  const settings = await read('settings.css');
  assert.match(settings, /@media \(max-width: 768px\) \{\s*\.page-settings \{\s*--st-bleed: 20px;/);
  assert.doesNotMatch(settings, /@media \(max-width: 700px\)/);
});

test('on phones the notification list is a panel that slides down from the top', async () => {
  const source = await read('NotificationCenter.tsx');
  const css = await read('notifications.css');
  // 仍然是一个 details 元素：返回键的处理靠它找到并收起通知列表。
  assert.match(source, /<details className="notification-center" ref=\{ref\} onToggle=/);
  assert.match(await read('MobilePanels.tsx'), /details\.notification-center\[open\]/);
  assert.match(source, /if \(!open \|\| !window\.matchMedia\('\(max-width: 480px\)'\)\.matches\) return;\s+return lockBodyScroll\(\);/);
  assert.match(source, /<div className="notification-scrim" aria-hidden="true" onClick=\{close\} \/>/);
  assert.match(source, /className="notification-close" aria-label="关闭通知" onClick=\{close\}/);
  assert.match(source, /ref\.current\.querySelector\('summary'\)\?\.focus\(\);/);
  // 遮罩与关闭按钮只在手机上出现；面板的时长与缓动和抽屉相同。
  assert.match(css, /\.notification-scrim,\s*\.notification-close \{\s*display: none;/);
  const phone = css.slice(css.indexOf('@media (max-width: 480px)'));
  assert.match(phone, /\.notification-scrim \{\s*display: block;\s*position: fixed;\s*inset: 0;/);
  assert.match(phone, /\.notification-list \{[^}]*position: fixed;[^}]*top: calc\(env\(safe-area-inset-top, 0px\) \+ 8px\);[^}]*left: 8px;[^}]*animation: notification-panel-in var\(--dur-drawer\) var\(--ease-out-expo\) both;/);
  assert.match(phone, /\.notification-close \{\s*display: inline-flex;/);
  const keyframes = /@keyframes notification-panel-in \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? '';
  assert.match(keyframes, /transform: translate3d\(0, -100%, 0\);/);
  assert.doesNotMatch(keyframes, /(?<!-)(width|height|margin|padding|top|left|right|bottom)\b/);
});

test('the focus radar uses global colours and the shared breakpoints', async () => {
  const css = await read('focus-radar.css');
  assert.match(css, /--radar-accent: var\(--accent\);\s*--radar-tint: var\(--accent-soft\);\s*--radar-assistant: var\(--info\);\s*--radar-assistant-tint: var\(--info-bg\);/);
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b/i);
  assert.doesNotMatch(css, /data-theme='dark'/);
  assert.match(css, /@media \(max-width: 768px\) \{\s*\.focus-radar-layout \{\s*grid-template-columns: minmax\(0, 1fr\);/);
  assert.match(css, /@media \(max-width: 480px\) \{\s*\.focus-radar-header \{/);
  assert.deepEqual(mediaWidths(css).filter((width) => !BREAKPOINTS.includes(width)), []);
});

test('usage tables become cards on phones and numbers are tabular', async () => {
  const panel = await read('UsagePanel.tsx');
  const css = await read('assistant-workspace.css');
  // 同一份数据同时输出表格与卡片，由样式决定显示哪一种。
  assert.match(panel, /function UsageTable\(\{\s*label,\s*caption,\s*columns,\s*rows,/);
  assert.match(panel, /<div className="usage-table-scroll">\s*<table aria-label=\{label\}>/);
  assert.match(panel, /<ul className="usage-cards" aria-label=\{label\}>/);
  assert.match(panel, /label="各账户合计"/);
  assert.match(panel, /label="DeepSeek 官方单价"/);
  // 首次读取时说明正在读取。
  assert.match(panel, /\{busy && !report && \(\s*<p className="usage-status" role="status">/);
  assert.match(panel, /正在读取所选日期的用量…/);
  // 零费用显示为 ¥0。
  assert.match(panel, /'¥' \+ \(v\.replace\(\/0\+\$\/, ''\)\.replace\(\/\\\.\$\/, ''\) \|\| '0'\);/);
  assert.match(css, /\.usage-num \{\s*font-variant-numeric: tabular-nums;/);
  assert.match(css, /\.usage-cards \{\s*display: none;/);
  assert.match(css, /@media \(max-width: 768px\) \{\s*\.usage-table-scroll \{\s*display: none;/);
  assert.match(css, /\.usage-cards > li \{[^}]*border-radius: var\(--radius-md\);/);
  assert.doesNotMatch(css, /@media \(max-width: 400px\)/);
});

test('the browser acceptance covers the five pages with normal, dense and empty data', async () => {
  const run = await script('misc-pages-browser.mjs');
  for (const tag of ["'normal'", "'dense'", "'empty'"]) assert.ok(run.includes(`await runCombo(browser, app, combo, ${tag}`), `缺少 ${tag} 一轮`);
  assert.match(run, /sync\.slow = await syncProbe\(browser, app, 'slow'\);\s+sync\.failed = await syncProbe\(browser, app, 'failed'\);/);
  // 用量报告在离线环境里全是 0，排版检查用的合成报告只存在于验收脚本里。
  assert.match(run, /const mockReport = \{/);
  assert.match(run, /route\.fulfill\(\{ status: 200, contentType: 'application\/json', body: JSON\.stringify\(mockReport\) \}\)/);
  const usage = await read('UsagePanel.tsx');
  assert.doesNotMatch(usage, /stepshot|wanfeng/);
});

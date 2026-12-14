import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';

const read = (name) => readFile(new URL(`../web/src/${name}`, import.meta.url), 'utf8');
const script = (name) => readFile(new URL(`../scripts/verification/${name}`, import.meta.url), 'utf8');
// 断点只允许这几档。
const BREAKPOINTS = ['360', '480', '768', '1100', '1101', '1200'];
const mediaWidths = (css) => [
  ...css.matchAll(/@media \((?:max|min)-width: (\d+)px\)/g),
].map((match) => match[1]);

async function files() {
  const names = (await readdir(new URL('../web/src/', import.meta.url))).filter((name) =>
    /\.(css|tsx)$/.test(name),
  );
  return Object.fromEntries(await Promise.all(names.map(async (name) => [name, await read(name)])));
}

test('the three content pages share one kit and load their styles after the base rules', async () => {
  const main = await read('main.tsx');
  assert.match(main, /import '\.\/style\.css';\nimport '\.\/theme\.css';[\s\S]*import '\.\/page-kit\.css';\nimport '\.\/tarot\.css';/);
  assert.match(main, /const SocialPage = lazy[\s\S]*?Promise\.all\(\[import\('\.\/SocialPage'\), import\('\.\/social\.css'\)\]\)/);
  assert.match(main, /tarotActive \? 'tarot-main page-kit' :/);
  assert.match(await read('SocialPage.tsx'), /className="social-page page-kit"/);
  assert.match(await read('LearningPage.tsx'), /className="learning-page page-kit"/);
  // 两个页面各自的手机样式表已经并入各自的样式文件。
  for (const name of ['social-mobile.css', 'tarot-mobile.css'])
    assert.ok(!(await files())[name], `${name} 仍然存在`);
  assert.doesNotMatch(main, /social-mobile\.css|tarot-mobile\.css/);
});

test('phones slide between the conversation list and the chat, hiding the inactive side', async () => {
  const page = await read('SocialPage.tsx');
  const css = await read('social.css');
  assert.match(page, /const NARROW_LAYOUT = '\(max-width: 768px\)';/);
  // 隐藏的一侧不可聚焦、读屏软件不读取。
  assert.match(page, /inert=\{listHidden\}/);
  assert.match(page, /inert=\{detailHidden\}\s+aria-hidden=\{detailHidden \|\| undefined\}/);
  assert.match(css, /@media \(max-width: 768px\)\s*\{[\s\S]*?\.social-list,\s*\.social-detail \{\s*grid-column: 1;\s*grid-row: 1;/);
  assert.match(css, /\.social-chat\[data-view='list'\] \.social-detail \{[^}]*visibility: hidden;[^}]*pointer-events: none;/);
  assert.match(css, /\.social-chat\[data-anim='opening'\] \.social-detail \{[^}]*transition: none;[^}]*translate3d\(100%, 0, 0\)/);
  // 切换只改变位置和透明度。
  const pane = /\.social-pane \{\s*transition:([^;]*);/.exec(css)?.[1] ?? '';
  assert.match(pane, /transform/);
  assert.match(pane, /opacity/);
  assert.doesNotMatch(pane, /width|height|margin|padding|top|left/);
  // 对话区的高度按它到页面顶部的距离计算，不再写死。
  assert.match(
    css,
    /height: max\(\s*320px,\s*calc\(var\(--app-viewport-height, 100dvh\) - var\(--social-top, 100dvh\) - var\(--social-bottom\)\)/,
  );
  for (const [name, text] of Object.entries(await files()))
    assert.doesNotMatch(text, /100dvh - 240px/, `${name} 仍有写死的对话区高度`);
});

test('tabs in the three pages are real tabs that follow the arrow keys', async () => {
  for (const [name, panel] of [
    ['SocialPage.tsx', 'social-panel'],
    ['LearningPage.tsx', 'learning-panel'],
  ]) {
    const text = await read(name);
    assert.match(text, /role="tablist"/);
    assert.match(text, /role="tabpanel"/);
    // 只数 JSX 里的标签元素，不数字符串里的选择器。
    const tabs = (text.match(/^\s+role="tab"$/gm) || []).length;
    if (name === 'LearningPage.tsx') {
      assert.equal(tabs, 1, '学习栏目使用统一的标签模板');
      assert.match(text, /LEARNING_SECTIONS\.map\(\(\{ id, label, icon: Icon \}\) => \(\s*<button/);
      for (const label of ['今日复习', '知识卡片', '错题本'])
        assert.ok(text.includes(`label: '${label}'`), `缺少学习栏目 ${label}`);
    } else assert.ok(tabs >= 2, `${name} 的标签不足两个`);
    assert.equal((text.match(new RegExp(`aria-controls="${panel}"`, 'g')) || []).length, tabs);
    assert.match(text, /onKeyDown=\{tabKeys\}/);
    assert.match(text, /event\.key === 'ArrowRight'/);
  }
  const main = await read('main.tsx');
  const views = await read('TarotViews.tsx');
  assert.match(views, /className="tarot-tabs"\s+role="tablist"/);
  assert.match(views, /role="tab"\s+aria-selected=\{page === t\.id\}\s+aria-controls="tarot-panel"/);
  assert.match(main, /<div id="tarot-panel" role="tabpanel" aria-labelledby=\{`tarot-tab-\$\{page\}`\}>/);
  assert.match(views, /e\.key === 'ArrowRight'/);
  // 图鉴与手记的标签显示真实的数量。
  assert.match(main, /counts=\{\{ gallery: deck\.length, history: history\.length \}\}/);
});

test('pet status colours and the page kit use global tokens', async () => {
  const yushe = await read('yushe.css');
  assert.match(yushe, /\.yushe-online\.is-online \{ color: var\(--success\); \}/);
  assert.match(yushe, /\.yushe-online\.is-warning \{ color: var\(--warning\); \}/);
  const kit = await read('page-kit.css');
  for (const name of ['page-card', 'page-pill', 'page-badge', 'page-empty', 'page-alert', 'page-help', 'page-sk'])
    assert.ok(kit.includes(`.${name}`), `缺少通用组件 .${name}`);
  assert.doesNotMatch(kit, /#[0-9a-f]{3,8}\b/i);
  assert.doesNotMatch(kit, /!important/);
  for (const name of ['page-kit.css', 'social.css', 'learning.css', 'tarot.css'])
    assert.deepEqual(mediaWidths(await read(name)).filter((width) => !BREAKPOINTS.includes(width)), [], `${name} 使用了约定之外的断点`);
});

test('the learning page shows a loading state and keeps its form padding', async () => {
  const library = await read('learning/LessonLibrary.tsx');
  const wrong = await read('learning/WrongBook.tsx');
  const exercise = await read('learning/Exercise.tsx');
  assert.match(library, /className="sr-only" role="status">\s*正在加载学习记录/);
  assert.match(wrong, /className="sr-only" role="status">\s*正在加载错题本/);
  const css = await read('learning.css');
  assert.match(css, /\.learning-tabbar \{[^}]*position: sticky;[^}]*top: 0;/);
  assert.match(css, /\.learning-form-body \{[^}]*padding: 16px;/);
  assert.doesNotMatch(css, /!important/);
  // 已有判题结果时不再显示灰掉的「提交答案」。
  assert.match(exercise, /\{!result && \(\s*<div className="learning-q-actions">/);
});

test('the tarot pages wrap titles between phrases and stack spreads on narrow phones', async () => {
  const main = await read('TarotViews.tsx');
  assert.match(main, /<span>\{head\.title\[0\]\}<\/span> <em>\{head\.title\[1\]\}<\/em>/);
  const css = await read('tarot.css');
  assert.match(css, /\.tarot-title span,\s*\.tarot-title em \{\s*display: inline-block;/);
  assert.match(css, /@media \(max-width: 480px\) \{[\s\S]*?\.tarot-spreads \{\s*grid-template-columns: minmax\(0, 1fr\);/);
  assert.match(css, /@media \(max-width: 360px\) \{[\s\S]*?\.tarot-main h1\.tarot-title \{\s*font-size: 20px;/);
  // 牌面翻开以后，牌面与解读并排；抽牌区的宽度由容器决定，牌堆随之缩放。
  assert.match(css, /\.tarot-draw-body \{[^}]*container-type: inline-size;/);
  assert.match(css, /--fan-step: min\(66px, 8\.6cqw\);/);
  // 圆角与颜色都用全局的值；只允许牌阵示意图里 2px 的小圆角。
  assert.doesNotMatch(css, /border-radius: ([3-9]|\d{2,})px/);
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b/i);
  // 图鉴的牌面网格与牌面样式使用同一组断点和圆角。
  const base = await read('style.css');
  for (const width of ['1100', '768', '480'])
    assert.match(base, new RegExp(`@media \\(max-width: ${width}px\\) \\{\\s*\\.card-gallery \\{`));
  assert.doesNotMatch(base, /@media \(max-width: (950|1150|700)px\) \{\s*\.card-gallery \{/);
  assert.match(base, /\.deck-intro \{[^}]*border-radius: var\(--radius-lg\);/);
  assert.match(base, /\.card-modal \{[^}]*border-radius: var\(--radius-lg\);/);
  assert.match(base, /\.surface \{[^}]*border-radius: var\(--radius-md\);/);
});

test('styles that only matched the old contacts and tarot markup are gone', async () => {
  const base = await read('style.css');
  for (const name of [
    'ritual-panel',
    'draw-panel',
    'card-fan',
    'fan-card',
    'spread-choice',
    'question-box',
    'moment-panel',
    'history-item',
    'reading-detail',
    'plugin-local-nav',
    'deck-theme-picker',
    'person-row',
    'contact-remove',
    'map-surface',
    'community-toolbar',
  ])
    assert.ok(!new RegExp(`\\.${name}[\\s.,:>{\\[]`).test(base), `style.css 仍有 .${name} 的规则`);
  // 其他页面仍在使用的通用规则保留。
  for (const name of ['.surface {', '.section-title {', '.text-link {', '.action-row {', '.card-gallery {', '.classic-card {'])
    assert.ok(base.includes(name), `style.css 丢失了通用规则 ${name}`);
  // 打开详情后关闭时，焦点回到打开它的位置。
  const main = await read('TarotViews.tsx');
  assert.match(main, /\.tarot-note\[data-note="\$\{openerRef\.current\}"\] \.tarot-note-open/);
  assert.match(await read('Gallery.tsx'), /openerRef\.current\.focus\(\);/);
});

test('the browser acceptance covers the three pages with normal, dense and empty data', async () => {
  const run = await script('pages-browser.mjs');
  assert.match(run, /const RUNS = \{ social, learning, tarot \};/);
  for (const tag of ['normal', 'dense', 'empty']) assert.ok(run.includes(`tag: '${tag}'`), `缺少 ${tag} 一轮`);
  // 离线启动时按需写入联系人、学习和塔罗的合成数据。
  assert.match(await script('offline-app.mjs'), /pages = false,/);
  assert.match(await script('offline-app.mjs'), /pagesFixture\.seedPages\(\{ app, server, account: owner, dense: pages === 'dense' \}\);/);
  // 合成账号的口令不可用于登录。
  const fixture = await script('pages-fixture.mjs');
  assert.match(fixture, /unusable-/);
  assert.doesNotMatch(fixture, /password: '[^u]/);
});

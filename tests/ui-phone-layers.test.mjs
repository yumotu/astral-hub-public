import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { gestureRange } from '../shared/mobile-navigation.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
// 断言源码里有一段写法。不直接用 assert.match：失败时它会把整个文件打印出来。
const has = (source, pattern, message) => assert.ok(pattern.test(source), `${message}\n缺少：${pattern}`);
const block = (source, media) => {
  const start = source.indexOf(`@media ${media} {`);
  assert.ok(start >= 0, `找不到 ${media}`);
  return source.slice(start, source.indexOf('\n}\n', start));
};

test('phones swipe from anywhere on the screen by default and the range setting offers it first', async () => {
  const engine = await read('shared/mobile-navigation.mjs');
  const panels = await read('web/src/MobilePanels.tsx');
  // 默认档位是「全屏」；读不出有效档位时也回到「全屏」，而不是关闭滑动。
  has(engine, /export const FULL_SCREEN_RANGE = -1;/, '引擎要定义「全屏」档');
  assert.equal(gestureRange(undefined), -1);
  assert.equal(gestureRange('bad'), -1);
  // 以前保存过的边缘档位和「关闭」继续有效，升级后不用重新设置。
  assert.deepEqual(['0', '24', '40', '64'].map(gestureRange), [0, 24, 40, 64]);
  has(panels, /localStorage\.getItem\(storageKey\) \?\? FULL_SCREEN_RANGE/, '没有保存过设置时默认「全屏」');
  const options = /<select[\s\S]*?<\/select>/.exec(panels)?.[0] ?? '';
  has(options, /<option value=\{FULL_SCREEN_RANGE\}>全屏 · 推荐<\/option>/, '设置里要有「全屏」');
  has(options, /<option value=\{0\}>关闭滑动，使用导航按钮<\/option>/, '设置里要能关闭滑动');
  // 「全屏」排在第一位。
  assert.ok(options.indexOf('FULL_SCREEN_RANGE') < options.indexOf('value={24}'));
});

test('pages register a section panel and the topbar shows the trigger in its place', async () => {
  const panel = await read('web/src/PageSectionPanel.tsx');
  const main = await read('web/src/main.tsx');
  const panels = await read('web/src/MobilePanels.tsx');
  // 页面登记顶栏按钮的文字与面板标题，壳层据此画按钮；宽于 768px 时什么都不渲染。
  has(panel, /registerSections\(\{ key, label: trigger, title, badge \}\)/, '页面要向壳层登记栏目');
  has(panel, /if \(!compact\) return null;/, '宽屏上不渲染栏目面板');
  has(panel, /inert=\{!open\}/, '收起的面板不能被点到');
  has(panels, /type Panel = 'workspace' \| 'conversations' \| 'sections' \| null;/, '壳层要认识栏目面板');
  has(panels, /export function useOptionalMobilePanels\(\)/, '没有壳层的页面也能使用');
  const topbar = /<header className=\{`topbar\$\{sectionTrigger \? ' has-section-trigger' : ''\}`\}>[\s\S]*?<\/header>/.exec(main)?.[0];
  assert.ok(topbar, '顶栏里要有栏目按钮');
  has(topbar, /aria-haspopup="dialog"/, '栏目按钮要说明自己打开一个面板');
  has(topbar, /aria-expanded=\{mobilePanel === 'sections'\}/, '栏目按钮要反映面板是否打开');
  has(topbar, /setMobilePanel\(mobilePanel === 'sections' \? null : 'sections'\)/, '点栏目按钮打开或收起面板');
});

test('the workspace page moves its tab row into the section panel on phones', async () => {
  const page = await read('web/src/MailSchedulePage.tsx');
  const css = await read('web/src/mail-schedule.css');
  has(page, /<PageSectionPanel\s+title="工作台栏目"\s+trigger=\{/, '工作台要用栏目面板');
  const views = /const VIEWS = \[([\s\S]*?)\n\] as const;/.exec(page)?.[1] ?? '';
  const ids = [...views.matchAll(/^\s*\{ id: '([a-z]+)'/gm)].map((match) => match[1]);
  assert.deepEqual(ids, ['overview', 'conversations', 'long', 'schedules', 'finance', 'tasks', 'inbox']);
  // 栏目行与页头的说明、数据来源条在手机上不再显示，由顶栏按钮和栏目面板代替。
  const phone = block(css, '(max-width: 768px)');
  has(phone, /\.mail-schedule-heading-copy,\s*\.mail-schedule-live-banner,\s*\.mail-schedule-tabs \{\s*display: none;/, '手机上不显示页头说明、数据来源条和栏目行');
  // 邮件行把发件人和时间分开写，窄栏里才能只留发件人。
  has(page, /<span className="mail-schedule-mail-sender">\{mail\.sender\}<\/span><span className="mail-schedule-mail-time">/, '邮件行的发件人和时间要分开');
});

test('the workspace overview splits into columns on phones and only trims content inside those columns', async () => {
  const css = await read('web/src/mail-schedule.css');
  const twoColumns = block(css, '(min-width: 344px) and (max-width: 768px)');
  const threeColumns = block(css, '(min-width: 506px) and (max-width: 768px)');
  has(twoColumns, /\.workbench-screen-grid,\s*\.workbench-overview-grid \{\s*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);/, '够宽的手机排两栏');
  has(twoColumns, /\.mail-schedule-metrics \{\s*grid-template-columns: repeat\(3, minmax\(0, 1fr\)\);/, '统计卡片一行三张');
  has(threeColumns, /\.workbench-screen-grid \{\s*grid-template-columns: repeat\(3, minmax\(0, 1fr\)\);/, '更宽的手机首屏排三栏');
  // 窄栏里省掉的内容只影响概览里的分栏：完整的步骤、运行时间和邮件摘要在各自的栏目里照常显示。
  has(twoColumns, /\.workbench-overview-grid \.workbench-long-steps \{\s*display: none;/, '概览的窄栏里不显示长期任务的步骤清单');
  has(twoColumns, /\.workbench-overview-grid \.workbench-schedule-main span \{\s*display: none;/, '概览的窄栏里不显示定时任务的运行时间');
  for (const selector of ['.mail-schedule-mail-icon', '.mail-schedule-mail-main > span', '.mail-schedule-mail-time']) {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    has(twoColumns, new RegExp(`\\.workbench-screen-grid ${escaped},?\\s*(?:\\n\\s*[^{]+,?)*\\{\\s*display: none;`), `概览的窄栏里不显示 ${selector}`);
    // 同一条规则不能不带前缀：收件箱栏目的邮件行要保持完整。
    assert.ok(!new RegExp(`\\n  ${escaped},?\\n`).test(twoColumns), `${selector} 的隐藏规则必须限定在概览分栏里`);
  }
  // 「长期任务」「定时任务」栏目的面板不在分栏容器里，基础样式照旧。
  has(css, /\n\.workbench-long-steps \{\s*display: flex;/, '长期任务的步骤清单基础样式是显示的');
  assert.ok(!/\n\.workbench-schedule-main span \{[^}]*display: none/.test(css));
});

test('the caretaker page uses the section drawer inside the app and keeps its own header in the standalone demo', async () => {
  const page = await read('web/src/SuperAgentCaretaker.tsx');
  const personal = await read('web/src/SuperAgentPersonalPanel.tsx');
  const css = await read('web/src/superagent-caretaker.css');
  // 应用里的演示模式（?demo=superagent&view=legacy）同样在壳层里，也走栏目面板；独立演示页没有壳层，取不到它。
  has(page, /const sectionDrawer = compactLayout && !!mobilePanels;/, '手机布局下有壳层就使用栏目面板');
  // 「关注雷达」是带着个人助理面板打开的管家页。
  has(page, /if \(sectionDrawer && initialFollowOpen\) setShellPanel\?\.\('sections'\);/, '进入「关注雷达」时打开栏目面板');
  has(page, /mobilePanels\.setPanel\(next \? 'sections' : null\)/, '应用里打开个人助理就是打开栏目面板');
  has(page, /<PageSectionPanel title="个人助理" trigger="个人助理" badge=\{unread\}>/, '个人助理登记为栏目面板');
  has(page, /<SuperAgentPersonalPanel[^>]*embedded/, '面板里的个人助理不重复显示页头');
  has(personal, /embedded = false/, '个人助理面板支持嵌入模式');
  // 独立演示页没有壳层：照旧显示自己的页头。隐藏规则只对应用内的页面生效。
  has(css, /@media \(max-width: 768px\) \{\s*\.deepseek-shell \.superagent-caretaker\.is-page \.superagent-chat-header \{\s*display: none;\s*\}\s*\}/, '应用内的个人助理页不显示自己的页头');
});

test('the five additional pages register phone sections without fabricated counts', async () => {
  for (const [file, title] of [
    ['web/src/InvestmentPage.tsx', '投资研究栏目'],
    ['web/src/LearningPage.tsx', '学习栏目'],
    ['web/src/SocialPage.tsx', '联系人栏目'],
    ['web/src/SettingsPage.tsx', '设置分组'],
    ['web/src/TarotViews.tsx', '塔罗栏目'],
  ]) {
    const source = await read(file);
    assert.ok(source.includes(`title="${title}"`), `${file} 缺少栏目面板`);
    has(source, /useOptionalMobilePanels\(\)/, `${file} 要兼容独立渲染`);
  }
  const investment = await read('web/src/InvestmentPage.tsx');
  has(investment, /market: dashboard\.market_areas\?\.length \|\| undefined,/, '市场回退卡片不显示误导性数量');
  const learning = await read('web/src/LearningPage.tsx');
  has(learning, /settled\.lessons && !lessonsNext/, '课程存在未加载分页时不显示数量');
  has(learning, /settled\.wrong && !wrongNext/, '错题存在未加载分页时不显示数量');
  const settings = await read('web/src/SettingsPage.tsx');
  assert.ok(!settings.includes('groupCounts'), '设置分组不显示未经核对的固定数量');
  has(settings, /pendingPanelGroup\.current/, '设置分组需等面板关闭后滚动');
});

test('mail uses real folder data in the phone drawer and retains standalone selection', async () => {
  const mail = await read('web/src/MailPage.tsx');
  const css = await read('web/src/mail-workspace.css');
  has(mail, /useOptionalMobilePanels\(\)/, '独立邮件页面可继续运行');
  has(mail, /leading=\{<div className="mail-section-account">\{account\.address\}<\/div>\}/, '栏目显示当前邮箱地址');
  has(mail, /sections=\{mailboxes\.map\(\(box\)/, '栏目使用真实邮箱文件夹');
  has(mail, /count: box\.unread/, '栏目仅展示接口返回的未读数');
  has(mail, /onSelect=\{changeMailbox\}/, '栏目选择复用真实切换');
  has(mail, /className="mail-mobile-folder"/, '保留独立页面的文件夹选择器');
  has(css, /\.has-phone-sections \.mail-mobile-folder/, '只在壳层中隐藏原选择器');
  has(mail, /aria-label="返回邮件上一级"/, '保留邮件返回按钮');
});

test('swipes do not start on open overlays, backdrops or dropdowns', async () => {
  const panels = await read('web/src/MobilePanels.tsx');
  const target = /const OVERLAY_TARGET =\n  '([^']+)';/.exec(panels)?.[1] ?? '';
  // 外壳自己的三个遮罩除外：在它们上面滑动用来收起面板。
  assert.equal(
    target,
    '[class*="-backdrop"],[class*="-overlay"],[class*="-scrim"]:not(.nav-scrim):not(.project-navigation-scrim):not(.page-section-scrim)',
  );
  has(panels, /document\.querySelectorAll\('\[aria-modal="true"\]'\)\]\.some\(\(node\) => node\.getClientRects\(\)\.length > 0\)/, '弹窗打开时不触发滑动');
  has(panels, /if \(fullScreen && \(scrollsSideways\(target\) \|\| onOverlay\(target\)\)\) return;/, '「全屏」档要应用浮层保护和横向滚动保护');
});

test('the phone layers acceptance drives real touch events, keeps personal paths out and fails when a check fails', async () => {
  const script = await read('scripts/verification/phone-layers-browser.mjs');
  assert.ok(!/\/Users\/|\/home\//.test(script), '验收脚本里不能有个人路径');
  has(script, /await import\(process\.env\.ASTRAL_PLAYWRIGHT_MODULE\)/, '浏览器依赖从环境变量读取');
  has(script, /hasTouch: true,\s*isMobile: true,/, '按手机模拟');
  has(script, /Input\.dispatchTouchEvent/, '用真实触摸事件滑动');
  has(script, /\[375, 812, 'light'\],\s*\[320, 568, 'light'\],\s*\[375, 812, 'dark'\],\s*\[600, 900, 'light'\],/, '默认跑四种尺寸与主题');
  for (const name of [
    '个人助理：左滑打开栏目面板',
    '工作台：左滑打开栏目面板',
    '工作台：栏目面板列出七个栏目',
    '浮层保护：在弹窗遮罩上滑动不打开面板',
    '浮层保护：弹窗打开时，在弹窗外的页面上滑动不打开面板',
    '智能助手：右滑打开星屿导航',
    '关注雷达：进入时个人助理面板打开并显示雷达',
  ])
    assert.ok(script.includes(name), `缺少检查：${name}`);
  has(script, /process\.exit\(failed \? 1 : 0\);/, '有检查未通过时退出码不为 0');
});

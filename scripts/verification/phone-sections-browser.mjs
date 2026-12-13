// 离线验收五个页面的手机栏目、真实触摸、空数据和桌面导航。
// node scripts/verification/phone-sections-browser.mjs [dist目录] [截图目录]
// ASTRAL_PLAYWRIGHT_MODULE 指定 playwright-core；ASTRAL_SECTIONS_EMPTY=1 不注入联系人、学习、塔罗样例。
// 投资持仓始终使用工作台合成数据，设置使用合成账号。
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const dist = resolve(process.argv[2] || join(root, 'dist'));
const out = resolve(process.argv[3] || join(tmpdir(), 'astral-phone-sections'));
const empty = process.env.ASTRAL_SECTIONS_EMPTY === '1';
const specs = [
  { id: 'investment', entry: '打开插件 投资研究', title: '投资研究栏目', target: '市场态势', count: 4, tabs: '.investment-tabs' },
  { id: 'learning', entry: '打开插件 学习', title: '学习栏目', target: '错题本', count: 3, tabs: '.learning-tabs[role="tablist"]' },
  { id: 'tarot', entry: '打开插件 塔罗', title: '塔罗栏目', target: empty ? '手记' : '图鉴', count: 3, tabs: '.tarot-tabs' },
  { id: 'social', entry: /^联系人/, title: '联系人栏目', target: '联系人', count: 3, tabs: '.social-tabbar' },
  { id: 'settings', entry: '连接与设置', title: '设置分组', target: '通知', count: 6, tabs: '.st-tabs' },
];
const matrix = [[320, 568, 'light'], [320, 568, 'dark'], [375, 812, 'light'], [375, 812, 'dark'], [1360, 900, 'light'], [1360, 900, 'dark']];
const checks = [];
const check = (tag, name, ok, detail = '') => checks.push({ tag, name, ok: !!ok, detail });
await mkdir(out, { recursive: true });
const app = await startOfflineApp({ repoRoot: root, distDir: dist, tag: 'phone-sections', pages: !empty });
const chromium = await loadChromium();
const browser = await chromium.launch({ executablePath: chromePath, headless: true });
try {
  for (const [width, height, theme] of matrix) {
    const tag = `${width}x${height}-${theme}`;
    const context = await browser.newContext({ viewport: { width, height }, locale: 'zh-CN', colorScheme: theme, hasTouch: width <= 768, isMobile: width <= 768 });
    await signInContext(context, { server: app.server, owner: app.owner, theme, autoSync: true });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const client = await context.newCDPSession(page);
    const swipe = async (x, dx) => {
      const point = (value) => [{ x: Math.round(value), y: 25, id: 1 }];
      for (let attempt = 0; attempt < 4; attempt++) {
        const before = await page.locator('.page-section-panel.is-open').count();
        const started = Date.now();
        await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(x) });
        for (let step = 1; step <= 4; step++)
          await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: point(x + dx * step / 4) });
        await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        const duration = Date.now() - started;
        await page.waitForTimeout(650);
        if (duration < 650 || before !== await page.locator('.page-section-panel.is-open').count()) return;
        console.log(`${tag}: 触摸耗时 ${duration}ms 且状态未变化，重新发送`);
      }
      throw new Error('触摸事件连续四次超时');
    };
    await page.goto(app.server, { waitUntil: 'domcontentloaded' });
    await page.locator('.shell').waitFor();
    for (const spec of specs) {
      try {
        const sidebar = page.locator('aside.sidebar');
        if (width <= 768) {
          await page.locator('nav.mobile-bottom-nav').getByRole('button', { name: /^更多/ }).click();
          await page.locator('aside.sidebar.open').waitFor({ state: 'visible' });
        }
        const nav = spec.id === 'settings' ? sidebar.locator('.sidebar-bottom') : sidebar.getByRole('navigation', { name: '主导航' });
        await nav.getByRole('button', { name: spec.entry, exact: typeof spec.entry === 'string' }).first().click({ timeout: 10000 });
        await page.waitForTimeout(900);
        const tabs = page.locator(spec.tabs).first();
        if (spec.id === 'learning') {
          // The tab bar also contains filters and live job status on mobile.
          const names = await tabs.locator('[role=tab] > span:not(.learning-tab-count)').allTextContents();
          check(tag, '学习标签完整', names.map(item => item.trim()).join('/') === '今日复习/知识卡片/错题本', names.join('/'));
          check(tag, '筛选学习内容入口可见', await page.getByRole('button', { name: '筛选学习内容' }).isVisible());
        }
        if (width > 768) {
          check(tag, spec.id + ' 桌面导航可见', await (spec.id === 'settings' ? page.locator('.st-dir') : tabs).isVisible());
          check(tag, spec.id + ' 桌面栏目按钮隐藏', await page.locator('.page-section-trigger').count() === 0);
          continue;
        }
        const trigger = page.locator('.page-section-trigger');
        await trigger.waitFor({ state: 'visible', timeout: 10000 });
        check(tag, spec.id + ' 顶部标签隐藏', !(await tabs.isVisible()));
        await swipe(width * .8, -width * .6);
        const panel = page.locator('.page-section-panel.is-open');
        await panel.waitFor({ state: 'visible', timeout: 4000 });
        check(tag, spec.id + ' 左滑打开栏目', true);
        await swipe(width * .4, width * .5);
        check(tag, spec.id + ' 右滑收起栏目', await page.locator('.page-section-panel.is-open').count() === 0);
        await trigger.click();
        await panel.waitFor({ state: 'visible' });
        const count = await panel.locator('.page-section-item').count();
        if (spec.id === 'learning') {
          for (const title of ['今日复习', '知识卡片', '错题本']) {
            check(tag, '学习栏目可见 ' + title, await panel.getByText(title, { exact: true }).isVisible());
          }
        }
        check(tag, spec.id + ' 栏目数', count === spec.count, String(count));
        check(tag, spec.id + ' 面板标题', (await panel.getAttribute('aria-label')) === spec.title);
        const item = panel.locator('.page-section-item').filter({ has: page.locator('b').getByText(spec.target, { exact: true }) }).first();
        await item.click();
        await page.waitForTimeout(1200);
        check(tag, spec.id + ' 选择后收起', await page.locator('.page-section-panel.is-open').count() === 0);
        const label = await trigger.innerText();
        check(tag, spec.id + ' 栏目切换', label.includes(spec.target), label);
        if (empty && ['social', 'learning', 'tarot'].includes(spec.id)) {
          const emptyText = { social: '还没有联系人', learning: '错题本是空的', tarot: '你的故事，从第一张牌开始' }[spec.id];
          check(tag, spec.id + ' 空状态可见', await page.getByText(emptyText, { exact: false }).first().isVisible());
        }
        if (spec.id === 'settings') {
          const top = await page.locator('#st-group-notifications').evaluate((element) => element.getBoundingClientRect().top);
          check(tag, '设置滚动至通知', top >= 0 && top < 200, `${Math.round(top)}px`);
        }
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        check(tag, spec.id + ' 无横向溢出', overflow <= 0, `${overflow}px`);
        await page.screenshot({ path: join(out, `${tag}-${spec.id}.png`) });
      } catch (error) {
        check(tag, spec.id + ' 操作', false, String(error.message).split('\n')[0]);
        await page.keyboard.press('Escape');
      }
    }
    check(tag, '无页面异常', errors.length === 0, errors.join('; ').slice(0, 250));
    await context.close();
  }
} finally {
  await browser.close();
  await app.close();
}
await writeFile(join(out, 'results.json'), JSON.stringify({ unseededPages: empty ? ['social', 'learning', 'tarot'] : [], checks }, null, 2));
for (const item of checks.filter((item) => !item.ok)) console.log('FAIL', item.tag, item.name, item.detail);
const failed = checks.filter((item) => !item.ok).length;
console.log(`检查 ${checks.length} 项，通过 ${checks.length - failed} 项，未通过 ${failed} 项；空数据 ${empty}`);
process.exitCode = failed ? 1 : 0;

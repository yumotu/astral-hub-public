// Run against a production build with a local Playwright installation and Chrome.
// ASTRAL_PLAYWRIGHT_MODULE=/path/to/playwright-core/index.mjs node scripts/verification/workbench-acceptance-browser.mjs dist /tmp/astral-workbench
// Add --demo to open the seeded workbench at 375px in an interactive Chrome window.
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const demo = process.argv.includes('--demo');
const [dist = resolve(repoRoot, 'dist'), output = resolve(tmpdir(), 'astral-workbench')] =
  process.argv.slice(2).filter((argument) => argument !== '--demo');
const outputDir = resolve(output);
const widths = [[320, 568], [375, 812], [1360, 900]];
const themes = ['light', 'dark'];
const modes = ['normal', 'empty', 'partial-failure', 'source-retry'];
const scenarioFilter = process.env.ASTRAL_WORKBENCH_SCENARIO;
const taskTitle = '工作台验收：核对项目计划';
const emptyData = new Map([
  ['/api/pi/tasks', { tasks: [] }],
  ['/api/pi/conversations', { conversations: [] }],
  ['/api/superagent/tasks', { tasks: [] }],
  ['/api/superagent/agenda', { items: [] }],
  ['/api/superagent/briefing', { schedule: null }],
  ['/api/superagent/cycles', { plans: [] }],
  ['/api/goals', { goals: [] }],
  ['/api/investment/holdings', { holdings: [], summary: {} }],
  ['/api/investment/schedules', { schedules: [] }],
  ['/api/mail/messages', { messages: [] }],
]);
const checks = [];

await mkdir(outputDir, { recursive: true });
const chromium = await loadChromium();
let browser;

try {
  browser = await chromium.launch({ executablePath: chromePath, headless: !demo });
  if (demo) {
    await withWorkbench(async (app) => {
      const context = await newContext(app, 375, 812, 'light');
      await mockScenario(context, app, 'normal', []);
      const page = await context.newPage();
      await showWorkbench(page, app, true);
      console.log('隔离演示已打开。在「今日时间轴」打开对话任务后，可以测试 Esc、Tab 和返回。关闭窗口后结束。');
      await page.waitForEvent('close', { timeout: 0 });
    });
  } else {
    for (const [width, height] of widths) {
      for (const theme of themes) {
        const cases = modes.filter((mode) => !scenarioFilter || scenarioFilter === `${width}px/${theme}/${mode}`);
        if (!cases.length) continue;
        // 邮件接口按账号限流，每组视口和主题使用一套独立的合成账号。
        await withWorkbench(async (app) => {
          for (const mode of cases) await runScenario(app, width, height, theme, mode);
        });
      }
    }
    await writeFile(resolve(outputDir, 'results.json'), JSON.stringify(checks, null, 2) + '\n');
    if (!checks.length) throw new Error('没有符合 ASTRAL_WORKBENCH_SCENARIO 的组合。');
    const failures = checks.filter(({ ok }) => !ok);
    for (const { scenario, name, detail } of failures) console.error(`${scenario} ${name}: ${detail}`);
    console.log(`${checks.length - failures.length}/${checks.length} 项通过，${failures.length} 项失败`);
    if (failures.length) process.exitCode = 1;
  }
} finally {
  await browser?.close();
}

async function withWorkbench(run) {
  const app = await startOfflineApp({ repoRoot, distDir: resolve(dist), tag: 'workbench-acceptance' });
  try {
    await run(app);
  } finally {
    await app.close();
  }
}

async function newContext(app, width, height, theme) {
  const mobile = width <= 768;
  const context = await browser.newContext({
    viewport: { width, height },
    isMobile: mobile,
    hasTouch: mobile,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    colorScheme: theme,
  });
  await signInContext(context, { ...app, theme });
  return context;
}

async function showWorkbench(page, app, mobile) {
  await page.goto(app.server, { waitUntil: 'domcontentloaded' });
  const menu = mobile ? page.locator('nav.mobile-bottom-nav') : page.locator('aside.sidebar nav[aria-label="主导航"]');
  await menu.getByRole('button', { name: /^工作台/ }).click();
  await page.locator('.workbench-metrics').waitFor();
}

async function mockScenario(context, app, mode, external, counts = new Map(), failed = new Set()) {
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== app.server) {
      external.push(url.origin);
      await route.abort();
      return;
    }
    if (mode === 'source-retry') {
      const key = url.pathname;
      counts.set(key, (counts.get(key) || 0) + 1);
      if (failed.has(key)) return route.fulfill({ status: 503, json: { error: '暂不可用' } });
      if (key === '/api/pi/tasks') return route.fulfill({ json: { tasks: [{
        id: 'healthy-task', conversationId: 'synthetic-session', createdAt: new Date().toISOString(),
        input: '正常的运行中对话', status: 'running',
      }] } });
      if (key === '/api/mail/account') return route.fulfill({ json: { account: { configured: true } } });
      if (key === '/api/mail/messages') return route.fulfill({ json: { messages: [
        { uid: 17, subject: '恢复后的收件箱', seen: false },
      ] } });
      if (emptyData.has(key)) return route.fulfill({ json: emptyData.get(key) });
    }
    if (mode === 'empty' && emptyData.has(url.pathname)) {
      if (url.pathname === '/api/mail/messages') {
        const response = await route.fetch();
        await route.fulfill({ response, json: { ...await response.json(), messages: [] } });
        return;
      }
      await route.fulfill({ json: emptyData.get(url.pathname) });
      return;
    }
    if (mode === 'normal' && url.pathname === '/api/pi/tasks') {
      const response = await route.fetch();
      const data = await response.json();
      const task = {
        id: 'workbench-drawer-fixture',
        input: taskTitle,
        status: 'waiting_user',
        createdAt: new Date().toISOString(),
      };
      await route.fulfill({ response, json: { ...data, tasks: [task, ...(data.tasks ?? [])] } });
      return;
    }
    if (mode === 'partial-failure') {
      if (url.pathname === '/api/investment/holdings') {
        await route.fulfill({ status: 503, json: { error: '合成行情服务不可用' } });
        return;
      }
      if (url.pathname === '/api/pi/tasks' || url.pathname === '/api/superagent/tasks') {
        await route.fulfill({ json: { tasks: [] } });
        return;
      }
    }
    await route.continue();
  });
}

async function runScenario(app, width, height, theme, mode) {
  const scenario = `${width}px/${theme}/${mode}`;
  const check = (name, ok, detail = '') => checks.push({ scenario, name, ok, detail });
  const shot = (page, name) => page.screenshot({ path: resolve(outputDir, `${width}-${theme}-${mode}-${name}.png`) });
  const mobile = width <= 768;
  const context = await newContext(app, width, height, theme);
  const errors = [];
  const external = [];
  const counts = new Map();
  const failed = new Set(['/api/superagent/agenda', '/api/superagent/cycles', '/api/mail/messages']);
  await mockScenario(context, app, mode, external, counts, failed);
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    await showWorkbench(page, app, mobile);
    const workspace = page.locator('.mail-schedule-page');
    const columns = await page.locator('.workbench-screen-grid').evaluate((node) =>
      getComputedStyle(node).gridTemplateColumns.split(' ').length,
    );
    check('首屏栏目排列', columns === (width === 320 ? 1 : width === 375 ? 2 : 3), String(columns));

    if (mode === 'source-retry') {
      const retry = label => workspace.getByRole('button', { name: '重新读取' + label, exact: true });
      await workspace.locator('.workbench-agent-title').filter({ hasText: '正常的运行中对话' }).waitFor();
      // The status banner is desktop-only. Recovery controls must be visible at all widths.
      await workspace.locator('.mail-schedule-live-banner:not([data-state="loading"])').waitFor({ state: 'attached' });
      check('有运行中的会话时仍标出接口失败', await workspace.locator('[data-state="partial"]').count() === 1);
      check('未读成功不能显示空状态', !await workspace.getByText(/暂无周期计划|没有可展示的邮件事项|0 封邮件事项/).count());
      await workspace.getByText(/部分真实数据暂时不可用/).first().click();
      await retry('收件箱摘要').waitFor();
      await checkHorizontalOverflow(page, check, '按来源重试');
      await shot(page, 'sources');
      const calls = key => counts.get('/api/' + key);
      const accountCalls = calls('mail/account');
      const taskCalls = calls('pi/tasks');
      const cycleCalls = calls('superagent/cycles');
      failed.delete('/api/mail/messages');
      await retry('收件箱摘要').click();
      await workspace.getByText('恢复后的收件箱').first().waitFor();
      check('只重读收件箱，不重查邮箱账号或其他来源', calls('mail/account') === accountCalls &&
        calls('pi/tasks') === taskCalls && calls('superagent/cycles') === cycleCalls);
      failed.delete('/api/superagent/cycles');
      await retry('周期计划').click();
      await workspace.getByText('暂无周期计划', { exact: true }).waitFor();
      check('最后一个来源恢复前仍提示失败', await retry('日程与待办').isVisible());
      failed.clear();
      await retry('日程与待办').click();
      await workspace.getByText('当前账号数据', { exact: true }).waitFor({ state: 'attached' });
      await workspace.getByText(/部分真实数据暂时不可用/).waitFor({ state: 'detached' });
      check('健康的对话未重新请求', calls('pi/tasks') === taskCalls);
      check('全部恢复后清掉错误', !await workspace.locator('[data-state="partial"]').count());
      await shot(page, 'recovered');
      return;
    }

    if (mode === 'normal') {
      await workspace.locator('.mail-schedule-mail-row').first().waitFor();
      await shot(page, 'overview');
      const task = workspace.locator('.mail-schedule-timeline-row').filter({ hasText: taskTitle });
      await task.press('Enter');
      const drawer = page.getByRole('dialog', { name: '任务详情' });
      await drawer.waitFor();
      check('任务详情打开后接管焦点', await drawer.evaluate((node) => node.contains(document.activeElement)));
      const close = drawer.getByRole('button', { name: mobile ? '返回' : '关闭任务详情', exact: true });
      await close.focus();
      const lastButton = drawer.locator('button:enabled').last();
      await close.press('Shift+Tab');
      check('Shift+Tab 留在详情内', await lastButton.evaluate((node) => node === document.activeElement));
      await page.keyboard.press('Tab');
      check('Tab 回到详情首个按钮', await close.evaluate((node) => node === document.activeElement));
      await shot(page, 'drawer');
      await page.keyboard.press('Escape');
      let hidden = true;
      try {
        await drawer.waitFor({ state: 'hidden', timeout: 1000 });
      } catch {
        hidden = false;
      }
      check('Esc 关闭任务详情', hidden);
      if (!hidden) await close.click();
      await drawer.waitFor({ state: 'hidden' });
      check('关闭后返回原任务焦点', await task.evaluate((node) => node === document.activeElement));

      if (mobile) {
        await task.press('Enter');
        await drawer.waitFor();
        const handled = await page.evaluate(() => !window.dispatchEvent(new Event('astral-native-back', { cancelable: true })));
        check('模拟安卓返回事件由任务详情处理', handled);
        if (!handled) await close.click();
        await drawer.waitFor({ state: 'hidden' });
        check('返回事件后焦点回到原任务', await task.evaluate((node) => node === document.activeElement));
      }

      if (mobile) {
        await page.locator('.page-section-trigger').click();
        const sections = page.locator('.page-section-panel .page-section-item');
        await sections.filter({ hasText: '邮件事项' }).waitFor();
        check('移动栏目有七项', await sections.count() === 7);
        await sections.filter({ hasText: '邮件事项' }).click();
      } else {
        await workspace.getByRole('navigation', { name: '工作台视图' }).getByRole('button', { name: '邮件事项' }).click();
      }
      await workspace.locator('.mail-schedule-mail-list.expanded .mail-schedule-mail-row').first().waitFor();
      check('切换到邮件事项', true);
    } else if (mode === 'empty') {
      for (const message of ['今天暂无安排', '没有可展示的邮件事项', '管家还没有动态', '暂无持仓数据']) {
        await workspace.getByText(message, { exact: true }).waitFor();
        check(message, true);
      }
    } else {
      await workspace.getByRole('alert').getByText(/部分真实数据暂时不可用/).waitFor();
      await workspace.locator('.mail-schedule-mail-row').first().waitFor();
      check('服务异常时保留可用邮件并提示', true);
    }

    await shot(page, 'workbench');
    await checkHorizontalOverflow(page, check, '工作台');
    if (mobile) await page.locator('nav.mobile-bottom-nav').getByRole('button', { name: /^更多/ }).click();
    await page.locator('aside.sidebar').getByRole('button', { name: '打开插件 邮件', exact: true }).click();
    const list = page.locator('.mail-list-panel');
    const detail = page.locator('.mail-detail-panel');
    if (mode === 'empty') {
      await list.getByText('这个文件夹没有可显示的邮件。', { exact: true }).waitFor();
      check('邮箱显示空列表', true);
    } else {
      const row = mode === 'normal' ? list.locator('.mail-row').first() : list.locator('.mail-row').filter({ hasText: '跨部门采购审批时限压缩' });
      await row.waitFor();
      const subject = await row.locator('strong').innerText();
      await row.press('Enter');
      await detail.getByRole('heading', { name: subject, exact: true }).waitFor();
      check('Enter 打开正确的邮件详情', true);
      check('详情打开后列表的可访问状态', (await list.getAttribute('inert') !== null) === mobile);
      if (mobile) {
        const properties = (node) => getComputedStyle(node).transitionProperty.split(/,\s*/);
        const detailTransitions = await detail.evaluate(properties);
        const listTransitions = await list.evaluate(properties);
        check('窄屏详情滑入、列表位移并淡出', detailTransitions.includes('transform') &&
          listTransitions.includes('transform') && listTransitions.includes('opacity'));
      }
      await checkHorizontalOverflow(page, check, '邮件详情');
      await shot(page, 'mail');
      await page.keyboard.press('Escape');
      await detail.getByText('选择一封邮件查看正文、摘要或起草回复。', { exact: true }).waitFor({ state: mobile ? 'attached' : 'visible' });
      check('Esc 返回列表并解除 inert', await list.getAttribute('inert') === null);
      check('返回后详情的可访问状态', (await detail.getAttribute('inert') !== null) === mobile);
    }
    await checkHorizontalOverflow(page, check, '邮件页');
  } catch (error) {
    check('完成当前场景', false, error.message);
    await shot(page, 'error').catch(() => {});
  } finally {
    check('无页面脚本异常', errors.length === 0, errors.join('\n'));
    check('无外部网络请求', external.length === 0, external.join('\n'));
    await context.close();
  }
}

async function checkHorizontalOverflow(page, check, area) {
  const dimensions = await page.evaluate(() => {
    const { clientWidth, scrollWidth } = document.documentElement;
    const overflow = scrollWidth - clientWidth;
    const outside = overflow > 0 ? [...document.querySelectorAll('main *')]
      .filter((node) => node.getBoundingClientRect().right > clientWidth + 1)
      .slice(0, 8)
      .map((node) => ({ tag: node.tagName, class: node.getAttribute('class'), right: Math.round(node.getBoundingClientRect().right) }))
      : [];
    return { clientWidth, scrollWidth, outside };
  });
  check(`${area}无页面横向溢出`, dimensions.scrollWidth <= dimensions.clientWidth, JSON.stringify(dimensions));
}

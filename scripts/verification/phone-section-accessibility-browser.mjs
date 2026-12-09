// 离线验证手机栏目的键盘焦点、系统返回事件和减弱动态效果。
// node scripts/verification/phone-section-accessibility-browser.mjs [dist目录] [截图目录]
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const distDir = resolve(process.argv[2] || join(repoRoot, 'dist'));
const output = resolve(process.argv[3] || join(tmpdir(), 'astral-phone-section-accessibility'));
const matrix = [
  { width: 320, height: 568, theme: 'light', reducedMotion: 'no-preference' },
  { width: 320, height: 568, theme: 'dark', reducedMotion: 'reduce' },
  { width: 375, height: 812, theme: 'light', reducedMotion: 'no-preference' },
  { width: 375, height: 812, theme: 'dark', reducedMotion: 'reduce' },
];
const results = [];
const measurements = [];
await mkdir(output, { recursive: true });
const chromium = await loadChromium();
const app = await startOfflineApp({ repoRoot, distDir, tag: 'phonekeyboard' });
let browser;

async function fromSidebar(page, entry, area, destination) {
  await page.locator('nav.mobile-bottom-nav').getByRole('button', { name: /^更多/ }).click();
  await page.locator('aside.sidebar.open').locator(area).getByRole('button', { name: entry }).first().click();
  await page.locator(destination).waitFor();
}

const nativeBack = (page) => page.evaluate(() =>
  !window.dispatchEvent(new Event('astral-native-back', { cancelable: true })),
);
const focused = (locator) => locator.evaluate((element) => element === document.activeElement);

try {
  browser = await chromium.launch({ executablePath: chromePath, headless: true });
  for (const { width, height, theme, reducedMotion } of matrix) {
    const tag = `${width}x${height}-${theme}-${reducedMotion}`;
    const context = await browser.newContext({
      viewport: { width, height }, isMobile: true, hasTouch: true,
      locale: 'zh-CN', colorScheme: theme, reducedMotion,
    });
    try {
      await signInContext(context, { ...app, theme });
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      // The shared workbench fixture may generate notifications while seeding its data.
      // Serve an explicit empty inbox while keeping the settings and learning APIs local.
      await page.route(app.server + '/api/notifications', (route) =>
        route.fulfill({ json: { notifications: [], unread: 0, cursor: 0 } }),
      );
      const check = (name, condition) => results.push({ tag, name, ok: Boolean(condition) });
      const trigger = page.locator('.page-section-trigger');
      const panel = page.locator('.page-section-panel');
      const close = panel.getByRole('button', { name: '收起栏目面板' });
      const openByKey = async () => {
        await trigger.focus();
        await page.keyboard.press('Enter');
        await close.waitFor();
      };
      const waitFocused = (selector) => page.waitForFunction(
        (query) => document.activeElement === document.querySelector(query),
        selector,
        { timeout: 1000 },
      ).then(() => true, () => false);
      const waitClosed = () => page.waitForFunction(
        () => document.querySelector('.page-section-trigger')?.getAttribute('aria-expanded') === 'false',
      );
      const measureClosed = async (state) => {
        await panel.waitFor({ state: 'hidden' });
        const geometry = await panel.evaluate((element) => ({
          clientWidth: document.documentElement.clientWidth,
          scrollWidth: document.documentElement.scrollWidth,
          panelRight: element.getBoundingClientRect().right,
          panelVisibility: getComputedStyle(element).visibility,
        }));
        measurements.push({ tag, state, ...geometry });
        check(`${state}，页面无横向溢出`, geometry.scrollWidth <= geometry.clientWidth);
      };
      const restoreFocus = () => waitFocused('.page-section-trigger');

      await page.goto(app.server, { waitUntil: 'domcontentloaded' });
      await fromSidebar(page, '连接与设置', '.sidebar-bottom', '.page-settings');
      check('闭合时栏目不可聚焦', await panel.getAttribute('inert') !== null);
      await measureClosed('设置：栏目关闭');
      await openByKey();
      const initialFocus = await waitFocused('.page-section-panel-header button');
      check('Enter 打开并聚焦收起按钮', initialFocus);
      if (initialFocus) {
        await page.keyboard.press('Tab');
        check('Tab 进入第一个栏目', await focused(panel.locator('.page-section-item').first()));
        await page.keyboard.press('Shift+Tab');
        check('Shift+Tab 回到收起按钮', await focused(close));
      }
      await close.focus();
      await page.keyboard.press('Escape');
      await waitClosed();
      check('Esc 关闭并还原焦点', await restoreFocus());

      await openByKey();
      await close.focus();
      check('安卓返回事件由栏目消费', await nativeBack(page));
      await waitClosed();
      check('安卓返回后焦点回到栏目按钮', await restoreFocus());
      check('安卓返回只关闭栏目并停留在设置页', await page.locator('.page-settings').isVisible());

      await openByKey();
      const motion = await panel.evaluate((element) => ({
        system: matchMedia('(prefers-reduced-motion: reduce)').matches,
        durations: getComputedStyle(element).transitionDuration.split(',').map(parseFloat),
      }));
      check('系统动效偏好驱动实际栏目的过渡', reducedMotion === 'reduce'
        ? motion.system && motion.durations.every((value) => value <= 0.001)
        : !motion.system && motion.durations.some((value) => value > 0.001));
      const item = panel.locator('.page-section-item').filter({ hasText: '通知' });
      await item.focus();
      await page.keyboard.press('Enter');
      await waitClosed();
      const group = page.locator('#st-group-notifications');
      await page.waitForFunction(() => {
        const top = document.getElementById('st-group-notifications')?.getBoundingClientRect().top;
        return typeof top === 'number' && top >= 0 && top < 200;
      });
      await trigger.getByText('通知', { exact: true }).waitFor();
      check('键盘选中通知分组', true);
      check('键盘选中后焦点到达通知分组', await focused(group));
      await page.screenshot({ path: join(output, `${tag}-settings-notifications.png`) });

      const bell = page.locator('details.notification-center > summary[aria-label^="通知中心"]');
      await bell.focus();
      const inbox = page.waitForResponse((response) => response.url() === app.server + '/api/notifications');
      await page.keyboard.press('Enter');
      const response = await inbox;
      const notice = page.locator('details.notification-center[open]');
      await notice.locator('.notification-list').waitFor();
      const emptyNotice = notice.getByText('新邮件、联系人消息、需要回复和插件通知会保存在这里。');
      await emptyNotice.waitFor();
      check('通知为空并且全部已读按钮禁用',
        response.ok() && (await response.json()).notifications.length === 0
        && await notice.getByRole('button', { name: '全部通知标为已读' }).isDisabled());
      const noticeMotion = await notice.locator('.notification-list').evaluate((element) =>
        parseFloat(getComputedStyle(element).animationDuration),
      );
      check('通知面板响应系统减少动效', reducedMotion === 'reduce' ? noticeMotion <= 0.001 : noticeMotion > 0.001);
      await page.screenshot({ path: join(output, `${tag}-notifications-empty.png`) });
      await notice.getByRole('button', { name: '关闭通知' }).focus();
      await page.keyboard.press('Escape');
      check('通知中心消费 Esc 并恢复铃铛焦点',
        await notice.count() === 0 && await focused(bell));
      if (await notice.count()) await nativeBack(page);
      await bell.focus();
      await page.keyboard.press('Enter');
      await notice.waitFor();
      check('通知中心消费安卓返回', await nativeBack(page));
      check('通知返回后焦点回到铃铛', await notice.count() === 0 && await focused(bell));
      check('通知返回保留设置页面', await group.isVisible());

      const wrongRecords = '**/api/learning/wrong*';
      let outage = true;
      await page.route(wrongRecords, (route) => outage
        ? route.fulfill({ status: 503, json: { error: '离线验收：错题接口暂不可用' } })
        : route.continue());
      await fromSidebar(page, '打开插件 学习', 'nav[aria-label="主导航"]', '.learning-page');
      await openByKey();
      await panel.locator('.page-section-item').filter({ hasText: '错题本' }).click();
      const wrongTab = page.getByRole('tabpanel', { name: '错题本' });
      const failure = wrongTab.getByText('错题本没有加载出来');
      const retry = wrongTab.getByRole('button', { name: '重新加载' });
      const emptyWrong = wrongTab.getByText('错题本是空的');
      await failure.waitFor();
      check('错题读取异常显示重试而非空态',
        await retry.isVisible() && !await emptyWrong.isVisible());
      await measureClosed('学习：错题本接口故障，栏目关闭');
      await page.screenshot({ path: join(output, `${tag}-learning-unavailable.png`) });
      outage = false;
      await retry.click();
      await emptyWrong.waitFor();
      check('重试成功后显示真实空态', !await failure.isVisible());
      check('手机上不显示桌宠悬浮层', await page.locator('.pet-overlay').count() === 0);
      check('没有页面脚本异常', errors.length === 0);
      assert.ok(await group.count() === 0, '切换学习页之后设置页已离开');
    } catch (error) {
      results.push({ tag, name: String(error.message).slice(0, 600), ok: false });
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  await app.close();
}

await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2) + '\n');
await writeFile(join(output, 'measurements.json'), JSON.stringify(measurements, null, 2) + '\n');
const failures = results.filter((record) => !record.ok);
for (const { tag, name } of failures) console.error('FAIL', tag, name);
console.log(`检查 ${results.length} 项，通过 ${results.length - failures.length} 项，未通过 ${failures.length} 项`);
process.exitCode = failures.length ? 1 : 0;

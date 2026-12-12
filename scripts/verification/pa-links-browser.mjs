// Verify PA links against real local records, with no model or remote service.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const distDir = resolve(process.argv[2] || join(repoRoot, 'dist'));
const output = resolve(process.argv[3] || '/tmp/astral-pa-links');
await mkdir(output, { recursive: true });
const chromium = await loadChromium();
const browser = await chromium.launch({ executablePath: chromePath, headless: true });
const results = [];
try {
  for (const [width, height] of [
    [1280, 800],
    [390, 844],
  ]) {
    const app = await startOfflineApp({ repoRoot, distDir, tag: 'pa-links', pages: 'normal' });
    const mobile = width < 600;
    const context = await browser.newContext({
      viewport: { width, height },
      isMobile: mobile,
      hasTouch: mobile,
    });
    const errors = [];
    const external = [];
    async function api(path, method = 'GET', body) {
      const response = await fetch(app.server + '/api' + path, {
        method,
        headers: { Authorization: 'Bearer ' + app.owner.token, 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      });
      assert.ok(response.ok, method + ' ' + path + ' returned ' + response.status);
      if (response.status !== 204) return response.json();
    }
    try {
      for (const title of ['关于行星的笔记', '有关恒星的记录']) {
        await api('/explore/conversations', 'POST', {
          title,
          relation: 'root',
          importText: '合成资料 · ' + title,
        });
      }
      const { conversations } = await api('/explore');
      const [first, second] = conversations;
      assert.notEqual(first.id, second.id);
      await signInContext(context, { ...app, theme: mobile ? 'dark' : 'light' });
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      page.on('pageerror', (e) => errors.push(e.message));
      await page.route(/^https?:/, (route) => {
        const url = new URL(route.request().url());
        if (url.origin === app.server) return route.continue();
        external.push(url.origin);
        return route.abort();
      });
      const nav = page.locator(mobile ? '.mobile-bottom-nav' : 'aside.sidebar');
      const go = (name) => nav.getByRole('button', { name }).click();
      const pa = page.locator('.pa-conversation');
      async function query(kind, question) {
        await pa.getByRole('textbox', { name: '给 Personal Agent 写消息' }).fill(question);
        await pa.getByRole('button', { name: '发送消息' }).click();
        const links = pa.locator('[data-query="' + kind + '"] .pa-inline button');
        await links.nth(1).waitFor();
        return links;
      }
      async function capture(name) {
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await page.screenshot({
          path: join(output, width + '-' + name + '.png'),
          animations: 'disabled',
        });
      }
      await page.goto(app.server);
      await pa.waitFor();
      const active = page.locator('.explore-card[data-role="active"]');
      const heading = active.locator('#explore-card-title');
      await go(/^探索$/);
      await heading.waitFor();
      assert.equal(await heading.innerText(), first.title);
      await go(/^星屿(?:，|$)/);
      const links = await query('explore', '查看探索记录');
      assert.equal(await links.nth(1).locator('strong').innerText(), second.title);
      await links.nth(1).click();
      await heading.waitFor();
      assert.equal(await heading.innerText(), second.title);
      await capture('exact-explore');
      await go(/^星屿(?:，|$)/);
      const stale = await query('explore', '查看探索记录');
      await api('/explore/conversations/' + first.id, 'DELETE');
      await stale.first().click();
      await active.getByText(/这条探索记录已删除或不可用/).waitFor();
      assert.equal(await heading.count(), 0);
      await capture('missing-explore');
      await active.getByRole('button', { name: '打开最近的卡片' }).click();
      await heading.waitFor();
      assert.equal(await heading.innerText(), second.title);
      await go(/^星屿(?:，|$)/);
      await go(/^探索$/);
      await heading.waitFor();
      assert.equal(await heading.innerText(), second.title);
      const { lessons } = await api('/learning/lessons');
      const lessonTitle = page.locator('#learning-lesson-title');
      for (const index of [0, 1]) {
        await go(/^星屿(?:，|$)/);
        const choices = await query('learning', '查看学习进度');
        assert.equal(await choices.nth(index).locator('strong').innerText(), lessons[index].title);
        await choices.nth(index).click();
        await lessonTitle.waitFor();
        assert.equal(await lessonTitle.innerText(), lessons[index].title);
      }
      await capture('exact-lesson');
      // A warm list and cached lesson must not hide a failed direct detail GET.
      // Retry the same record both via its row and the independent error action.
      await go(/^星屿(?:，|$)/);
      const retryLinks = await query('learning', '查看学习进度');
      let reads = 0;
      await page.route('**/api/learning/lessons/' + lessons[1].id, async (route) => {
        reads++;
        if (reads <= 2 || reads === 4)
          return route.fulfill({ status: 503, json: { error: '合成课程读取中断 ' + reads } });
        if (reads === 3)
          return route.fulfill({ json: { lesson: { ...lessons[1], status: 'generating' } } });
        await route.continue();
      });
      await retryLinks.nth(1).click();
      const section = page.locator('.learning-page');
      await section.getByText(/合成课程读取中断 1/).waitFor();
      assert.equal(await lessonTitle.count(), 0);
      await section.locator('.learning-record-row[aria-current="true"]').click();
      await section.getByText(/合成课程读取中断 2/).waitFor();
      const retry = section.getByRole('button', { name: '重新读取课程' });
      await retry.click();
      await section.locator('.learning-generating').waitFor();
      await section.getByText(/合成课程读取中断 4/).waitFor();
      await capture('lesson-poll-interrupted');
      await retry.click();
      await section.locator('.learning-lesson .learning-q').first().waitFor();
      assert.equal(await lessonTitle.innerText(), lessons[1].title);
      assert.equal(await retry.count(), 0);
      assert.equal(reads, 5);
      await capture('lesson-recovered');
      await go(/^星屿(?:，|$)/);
      const old = await query('learning', '查看学习进度');
      // Invalidate a previously cached detail to exercise the vanished-record case.
      await page.route('**/api/learning/lessons/' + lessons[0].id, (route) =>
        route.fulfill({ status: 404, json: { error: '学习记录不存在。' } }),
      );
      await old.first().click();
      await page
        .locator('.learning-page')
        .getByText(/这条学习记录已删除或不可用/)
        .waitFor();
      assert.equal(await lessonTitle.count(), 0);
      await capture('missing-lesson');
      await go(/^星屿(?:，|$)/);
      const composer = pa.getByRole('textbox', { name: '给 Personal Agent 写消息' });
      const unfinished = '稍等，先核对一下日程';
      await composer.fill(unfinished);
      // The main workbench actions should be usable even with no previous report.
      // Opening the panel is read-only. Creating or running a plan is separate.
      const planWrites = [];
      page.on('request', (r) => {
        if (r.method() !== 'GET' && /\/api\/superagent\/(agenda|cycles)(?:$|\/)/.test(r.url()))
          planWrites.push(r.method() + ' ' + new URL(r.url()).pathname);
      });
      async function panel(title, label) {
        const dialog = page.getByRole('dialog', { name: title, exact: true });
        await dialog.waitFor();
        await dialog.getByRole('region', { name: label, exact: true }).waitFor();
        assert.equal(await pa.count(), 1);
        await capture('panel-' + title);
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden' });
        await pa.waitFor();
        assert.equal(await composer.inputValue(), unfinished);
      }
      await go(/^工作台/);
      const workbench = page.locator('.mail-schedule-panel-actions');
      await workbench.getByRole('button', { name: '日程与待办' }).click();
      await panel('日程与待办', '个人日程和待办');
      await go(/^工作台/);
      await workbench.getByRole('button', { name: '周期简报' }).click();
      await panel('周期计划', '周期计划管理');
      await page.keyboard.press('Control+k');
      const command = page.getByRole('combobox', { name: '搜索命令' });
      await command.fill('打开个人周期面板');
      await command.press('Enter');
      await panel('周期计划', '周期计划管理');
      assert.deepEqual(planWrites, []);
      assert.deepEqual(errors, []);
      assert.deepEqual(external, []);
      results.push({
        width,
        height,
        explore: ['exact', 'missing', 'return'],
        learning: ['exact', 'same-row-retry', 'detail-retry', 'poll-retry', 'missing'],
        recoveryReads: reads,
        schedule: ['workbench-agenda', 'workbench-cycles', 'command-cycles'],
        planWrites,
        errors,
        external,
      });
    } finally {
      await context.close();
      await app.close();
    }
  }
} finally {
  await browser.close();
  await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2));
}
console.log(JSON.stringify(results));

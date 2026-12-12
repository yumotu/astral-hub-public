// Local HTTP + disposable SQLite. No manual launches, devices or model calls.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const distDir = resolve(process.argv[2] || 'dist');
const out = resolve(process.argv[3] || '/tmp/astral-cycle-history');
await mkdir(out, { recursive: true });
const chromium = await loadChromium();
const browser = await chromium.launch({ executablePath: chromePath });
const button = (root, name) => root.getByRole('button', { name, exact: true });
const endpoint = '/api/superagent/cycles';
const results = [];

async function verify(width) {
  const ids = [];
  const pending = randomUUID();
  let pendingKey;
  let add;
  const app = await startOfflineApp({
    repoRoot,
    distDir,
    tag: 'cyclehistory',
    seed({ db, ownerId }) {
      const plan = db
        .prepare('SELECT id,config FROM personal_schedules WHERE owner=? LIMIT 1')
        .get(ownerId);
      pendingKey = [ownerId, plan.id];
      const insert =
        db.prepare(`INSERT INTO personal_schedule_runs(owner,id,plan_id,slot,task_id,status,summary,scheduled_at,config,notified)
    VALUES(?,?,?,?,?,'succeeded',?,?,?,1)`);
      add = (n) => {
        const id = randomUUID();
        insert.run(
          ownerId,
          id,
          plan.id,
          n === 32 ? 'manual:' + pending : id,
          randomUUID(),
          '合成记录 ' + n,
          1700000000000,
          plan.config,
        );
        ids.unshift(id);
      };
      for (let n = 1; n <= 103; n++) add(n);
    },
  });
  const mobile = width < 600;
  const ctx = await browser.newContext({
    viewport: { width, height: mobile ? 800 : 900 },
    isMobile: mobile,
    hasTouch: mobile,
    reducedMotion: 'reduce',
  });
  const errors = [],
    requests = [];
  let fault = 503;
  const blocked = Promise.withResolvers();
  try {
    await signInContext(ctx, { ...app, theme: mobile ? 'dark' : 'light' });
    await ctx.addInitScript(
      ({ server, pendingKey, pending }) => {
        if (location.origin === server)
          sessionStorage.setItem(
            'astral.cycle.pending:' + JSON.stringify([server, ...pendingKey]),
            pending,
          );
      },
      { server: app.server, pendingKey, pending },
    );
    const page = await ctx.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', (e) => errors.push(e.message));
    await ctx.route(/^https?:/, async (route) => {
      const req = route.request(),
        url = new URL(req.url());
      if (url.origin !== app.server) {
        errors.push('external');
        return route.abort();
      }
      if (!url.pathname.startsWith(endpoint)) return route.continue();
      if (req.method() !== 'GET') {
        errors.push(req.method());
        return route.abort();
      }
      if (url.pathname !== endpoint + '/reports') return route.continue();
      requests.push(url.searchParams.get('before'));
      if (fault === -1) {
        await blocked.promise;
        return route.continue().catch(() => {});
      }
      if (fault) {
        const status = fault;
        fault = 0;
        return route.fulfill({ status, json: { error: '模拟翻页失败' } });
      }
      return route.continue();
    });
    await page.goto(app.server);
    await page.locator('.pa-conversation').waitFor();
    await page.keyboard.press('Control+k');
    await page.getByRole('combobox', { name: '搜索命令' }).fill('打开个人周期面板');
    await page.getByRole('option', { name: /打开个人周期面板/ }).click();
    const section = page.getByRole('region', { name: '周期计划管理' }).locator('.sa-cycle-reports');
    const rows = section.locator('.sa-cycle-report');
    const older = button(section, '更早运行');
    const back = button(section, '回到最新');
    const heading = section.getByRole('heading');
    async function pageAt(first, count) {
      await rows.first().waitFor();
      const list = await rows.locator('p').allTextContents();
      assert.deepEqual(
        list,
        Array.from({ length: count }, (_, n) => '合成记录 ' + (first - n)),
      );
      assert.ok(
        await section.evaluate(
          (el) =>
            el.scrollWidth <= el.clientWidth + 1 &&
            document.documentElement.scrollWidth <= window.innerWidth,
        ),
      );
    }
    await button(section, '查看全部运行').click();
    await pageAt(103, 50);
    await button(section, '返回翻页栏').press('Enter');
    assert.ok(await heading.evaluate((el) => el === document.activeElement));
    assert.equal(requests.length, 0);
    await older.press('Enter');
    await section.getByText('翻页失败，当前记录已保留。').waitFor();
    await pageAt(103, 50);
    await button(section, '重试翻页').click();
    await section.getByText(/第 2 页/).waitFor();
    assert.equal(requests[0], ids[49]);
    assert.equal(requests[1], requests[0]);
    await pageAt(53, 50);
    assert.ok(await heading.evaluate((el) => el === document.activeElement));
    await rows.first().locator('summary').press('Enter');
    const refreshed = page.waitForResponse(
      (res) => new URL(res.url()).pathname === endpoint && res.request().method() === 'GET',
    );
    add(104);
    await refreshed;
    await pageAt(53, 50);
    assert.equal(await rows.locator('p:visible').count(), 1);
    await page.screenshot({ path: join(out, width + '-history.png'), animations: 'disabled' });
    await button(page, '查看本次报告').click();
    const target = rows.filter({ hasText: '合成记录 32' });
    await target.locator('p').waitFor();
    assert.ok(await target.locator('summary').evaluate((el) => el === document.activeElement));
    await button(page, '已核对本次结果').click();
    await button(page, '查看本次报告').waitFor({ state: 'hidden' });
    await pageAt(53, 50);
    await older.click();
    await section.getByText(/第 3 页/).waitFor();
    await pageAt(3, 3);
    assert.equal(await older.count(), 0);
    await button(section, '较新一页').click();
    await section.getByText(/第 2 页/).waitFor();
    await pageAt(53, 50);
    fault = 404;
    await older.click();
    await section.getByText('历史记录已变化，请回到最新。').waitFor();
    await pageAt(53, 50);
    await back.click();
    await pageAt(104, 50);
    fault = -1;
    await older.click();
    await section.getByText('正在读取运行记录…').waitFor();
    await button(section, '收起记录').click();
    blocked.resolve();
    await button(section, '查看全部运行').click();
    await pageAt(104, 50);
    assert.deepEqual(errors, []);
    results.push({
      width,
      first: 50,
      second: 50,
      last: 3,
      refresh: 104,
      recovered: [503, 404],
      reads: requests.length,
      recoveredManualReport: 32,
      errors,
    });
  } finally {
    blocked.resolve();
    await ctx.close();
    await app.close();
  }
}
try {
  for (const width of [320, 390, 1360]) await verify(width);
  await writeFile(join(out, 'results.json'), JSON.stringify(results, null, 2) + '\n');
  console.log(JSON.stringify(results));
} finally {
  await browser.close();
}

// Local synthetic account. Pause all executors, simulate a grant in the UI, use real SQLite for revisions and reports.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSuperAgent } from '../../server/superagent.mjs';
import { chromePath, loadChromium, startOfflineApp, signInContext } from './offline-app.mjs';
const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const distDir = resolve(process.argv[2] || 'dist');
const output = resolve(process.argv[3] || '/tmp/astral-cycle-confirm');
await mkdir(output, { recursive: true });
const browser = await (await loadChromium()).launch({ executablePath: chromePath });
const endpoint = '/api/superagent/cycles';
const button = (root, name) => root.getByRole('button', { name, exact: true });
const results = [];
async function verify(width) {
  const mobile = width < 700;
  const id = randomUUID(),
    taskId = randomUUID();
  let settle;
  const app = await startOfflineApp({
    repoRoot,
    distDir,
    tag: 'cycleconfirm',
    seed({ db, ownerId }) {
      const ledger = createSuperAgent(db);
      const [a, b] = db
        .prepare('SELECT id,config FROM personal_schedules WHERE owner=? ORDER BY rowid')
        .all(ownerId);
      ledger.create(ownerId, { id: taskId, title: '早期报告', input: '仅合成数据', runtime: 'Pi' });
      ledger.report(ownerId, taskId, {
        status: 'waiting_user',
        revision: 1,
        attention: '这是第 51 条待确认运行',
      });
      const insert =
        db.prepare(`INSERT INTO personal_schedule_runs(owner,id,plan_id,slot,task_id,status,scheduled_at,config,notified)
   VALUES(?,?,?,?,?,?,?,?,1)`);
      insert.run(
        ownerId,
        randomUUID(),
        a.id,
        'old',
        taskId,
        'waiting_user',
        1700000000000,
        a.config,
      );
      for (let i = 0; i < 50; i++)
        insert.run(
          ownerId,
          randomUUID(),
          b.id,
          'new' + i,
          randomUUID(),
          'succeeded',
          1700000000001,
          b.config,
        );
      settle = () => ledger.report(ownerId, taskId, { status: 'cancelled', revision: 2 });
    },
  });
  const ctx = await browser.newContext({
    viewport: { width, height: mobile ? 844 : 900 },
    isMobile: mobile,
    hasTouch: mobile,
    reducedMotion: 'reduce',
  });
  const writes = [],
    errors = [];
  const request = async (method, fields) => {
    const response = await fetch(app.server + endpoint + (method === 'PATCH' ? '/' + id : ''), {
      method,
      headers: { Authorization: 'Bearer ' + app.owner.token, 'Content-Type': 'application/json' },
      body: fields && JSON.stringify(fields),
    });
    assert.ok(response.ok, method + ' ' + response.status);
    return response.json();
  };
  try {
    const name = '确认版本测试';
    await request('POST', {
      id,
      name,
      prompt: '原任务',
      template: 'custom',
      cadence: 'daily',
      time: '08:30',
      timezone: 'Asia/Shanghai',
      target: { kind: 'server', runtime: 'Pi', projectId: null },
      enabled: false,
    });
    await signInContext(ctx, { ...app, theme: mobile ? 'dark' : 'light' });
    const page = await ctx.newPage();
    page.setDefaultTimeout(9500);
    let grant = 'first',
      race = false;
    page.on('pageerror', (e) => errors.push(e.message));
    await ctx.route(/^https?:/, async (route) => {
      const req = route.request(),
        url = new URL(req.url());
      if (url.origin !== app.server) {
        errors.push('external');
        return route.abort();
      }
      if (
        url.pathname.startsWith('/api/superagent/') &&
        req.method() !== 'GET' &&
        !url.pathname.startsWith(endpoint)
      ) {
        errors.push('unexpected task mutation');
        return route.abort();
      }
      if (!url.pathname.startsWith(endpoint)) return route.continue();
      if (req.method() === 'GET' && url.pathname === endpoint) {
        const response = await route.fetch(),
          snap = await response.json();
        const plan = snap.plans.find((p) => p.id === id);
        if (plan) {
          plan.backgroundLeaseId = grant;
          plan.authorization = { active: true, scope: 'scheduled', expiresAt: null };
        }
        return route.fulfill({ json: snap });
      }
      if (req.method() !== 'DELETE' || url.pathname !== endpoint + '/' + id) {
        errors.push(req.method() + ' unexpected cycle operation');
        return route.abort();
      }
      writes.push(req.postDataJSON().revision);
      if (race) {
        race = false;
        await request('PATCH', { revision: 2, prompt: '确认和送达之间修改' });
      }
      return route.continue();
    });
    await page.goto(app.server);
    await page.locator('.pa-conversation').waitFor();
    await page.keyboard.press('Control+k');
    await page.getByRole('combobox', { name: '搜索命令' }).fill('打开个人周期面板');
    await page.getByRole('option', { name: /打开个人周期面板/ }).click();
    const panel = page.getByRole('region', { name: '周期计划管理' });
    const card = panel.locator('.sa-cycle').filter({ hasText: name });
    const confirm = button(card, '确认删除');
    const stale = card.getByText(/原确认已失效/);
    async function shot(label, el) {
      await el.evaluate((e) => e.scrollIntoView({ block: 'center', behavior: 'instant' }));
      assert.ok(
        await panel.evaluate(
          (el) =>
            el.scrollWidth <= el.clientWidth + 1 &&
            document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await page.screenshot({
        path: join(output, width + '-' + label + '.png'),
        animations: 'disabled',
      });
    }
    await panel.getByText(/4 个计划 · 1 项待确认/).waitFor();
    await button(panel, '查看待确认运行').click();
    const opened = panel.locator('.sa-cycle-report[open]');
    await opened.getByText('这是第 51 条待确认运行').waitFor();
    assert.ok(await opened.locator('summary').evaluate((el) => el === document.activeElement));
    await shot('waiting', opened);
    const read = page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === '/api/superagent/tasks/' + taskId &&
        r.request().method() === 'GET',
    );
    await button(opened, '查看待确认任务').click();
    assert.equal((await read).status(), 200);
    const task = page.locator('#pa-current-task');
    await task.getByText('早期报告', { exact: true }).waitFor();
    await page.waitForFunction(() => document.activeElement?.id === 'pa-current-task');
    assert.deepEqual(writes, []);
    await page.keyboard.press('Control+k');
    await page.getByRole('combobox', { name: '搜索命令' }).fill('打开个人周期面板');
    await page.getByRole('option', { name: /打开个人周期面板/ }).click();
    await button(panel, '查看待确认运行').click();
    await opened.getByText('这是第 51 条待确认运行').waitFor();
    settle();
    await panel.getByText('当前没有待确认的运行。').waitFor();
    await panel.getByText(/4 个计划 · 0 项待确认/).waitFor();
    await button(panel, '返回最近运行').click();
    await button(card, '删除').click();
    await request('PATCH', { revision: 1, prompt: '仅修改任务说明' });
    await stale.waitFor();
    assert.ok(await confirm.isDisabled());
    assert.deepEqual(writes, []);
    await shot('stale', stale);
    await button(card, '取消').click();
    await button(card, '撤销后台授权').click();
    grant = 'changed';
    await stale.waitFor();
    assert.ok(await button(card, '确认撤销').isDisabled());
    await button(card, '取消').click();
    assert.deepEqual(writes, []);
    race = true;
    await button(card, '删除').click();
    const conflict = page.waitForResponse(
      (r) => r.request().method() === 'DELETE' && r.status() === 409,
    );
    const refreshed = page.waitForResponse(
      async (r) =>
        r.request().method() === 'GET' &&
        new URL(r.url()).pathname === endpoint &&
        (await r.json()).plans.some((p) => p.id === id && p.revision === 3),
    );
    await confirm.click();
    await conflict;
    await refreshed;
    await panel.getByText(/计划已更新，请刷新/).waitFor();
    assert.deepEqual(writes, [2]);
    await button(card, '删除').click();
    await confirm.click();
    await card.waitFor({ state: 'detached' });
    assert.deepEqual(writes, [2, 3]);
    assert.ok(!(await request('GET')).plans.find((p) => p.id === id));
    assert.deepEqual(errors, []);
    results.push({
      width,
      waitingAt: 51,
      exactTaskFocused: true,
      resolved: true,
      staleDeleteBlocked: true,
      changedGrantBlocked: true,
      revisions: writes,
      errors,
    });
  } finally {
    await ctx.close();
    await app.close();
  }
}
try {
  for (const width of [390, 1360, 320]) {
    await verify(width);
    console.log('PASS', width);
  }
  await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2) + '\n');
} finally {
  await browser.close();
}

// Real PA shell with a loopback account. Never forward a manual trigger to an executor.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const distDir = resolve(process.argv[2] || 'dist');
const out = resolve(process.argv[3] || '/tmp/astral-cycle-receipts');
await mkdir(out, { recursive: true });
const chromium = await loadChromium();
const browser = await chromium.launch({ executablePath: chromePath });
const endpoint = '/api/superagent/cycles';
const button = (parent, name) => parent.getByRole('button', { name, exact: true });
const results = [];

async function verify(width) {
  const app = await startOfflineApp({ repoRoot, distDir, tag: 'cyclereceipts' });
  const mobile = width < 700;
  const ctx = await browser.newContext({ viewport: { width, height: mobile ? 844 : 900 }, isMobile: mobile, hasTouch: mobile });
  const page = await ctx.newPage();
  page.setDefaultTimeout(6500);
  const planId = randomUUID();
  const errors = [], requests = [], checks = [];
  const runs = new Map();
  let mode = 'lost', visible = false;
  const plan = {
    id: planId, name: '观测计划', template: 'custom', prompt: '合成示例', cadence: 'once',
    date: '2001-01-01', time: '12:00', timezone: 'Asia/Shanghai', enabled: false,
    target: { kind: 'server', runtime: 'Pi', projectId: null },
  };
  try {
    const seed = await fetch(app.server + endpoint, {
      headers: { Authorization: 'Bearer ' + app.owner.token, 'Content-Type': 'application/json' },
      method: 'POST', body: JSON.stringify(plan),
    });
    assert.equal(seed.status, 201);
    await seed.json();
    await signInContext(ctx, { ...app, theme: mobile ? 'dark' : 'light' });
    page.on('pageerror', e => errors.push(e.message));
    await ctx.route(/^https?:/, async route => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin !== app.server) { errors.push('external'); return route.abort(); }
      if (!url.pathname.startsWith(endpoint)) return route.continue();
      if (req.method() === 'GET') {
        const response = await route.fetch();
        const snapshot = await response.json();
        const history = visible ? [...runs.values()].reverse() : [];
        // Newer reports with the same title and timestamp hide the matching
        // manual report below the compact list. Only the exact slot may open.
        const newer = history.length ? ['a', 'b'].map(key => ({
          ...history[0], id: 'auto-' + key, slot: 'daily:' + key, summary: '同名自动报告 ' + key,
        })) : [];
        return route.fulfill({ json: { ...snapshot, runs: [...newer, ...history] } });
      }
      // The only PATCH allowed through is resuming a spent, paused one-off.
      if (req.method() === 'PATCH' && url.pathname === endpoint + '/' + planId && req.postDataJSON().enabled === true)
        return route.continue();
      if (req.method() !== 'POST' || url.pathname !== endpoint + '/' + planId + '/run') {
        errors.push('unexpected mutation');
        return route.abort();
      }
      const { id } = req.postDataJSON();
      requests.push(id);
      if (mode === 'merged') return route.fulfill({ status: 202, json: { run: { merged: true } } });
      if (!runs.has(id)) runs.set(id, {
        id: randomUUID(), planId, title: plan.name, taskId: randomUUID(), slot: 'manual:' + id,
        scheduledAt: new Date().toISOString(), usage: {}, origin: 'server',
        status: ['lost', 'mismatch'].includes(mode) ? 'succeeded' : mode, summary: '合成报告 ' + (runs.size + 1),
      });
      if (mode === 'lost') return route.fulfill({ status: 503, json: { error: '模拟回执中断' } });
      const run = runs.get(id);
      return route.fulfill({ status: 202, json: { run: mode === 'mismatch' ? { ...run, slot: 'manual:' + randomUUID() } : run } });
    });
    const panel = page.getByRole('region', { name: '周期计划管理' });
    const card = panel.locator('.sa-cycle').filter({ hasText: plan.name });
    const open = async () => {
      await page.goto(app.server);
      await page.locator('.pa-conversation').waitFor();
      await page.keyboard.press('Control+k');
      await page.getByRole('combobox', { name: '搜索命令' }).fill('打开个人周期面板');
      await page.getByRole('option', { name: /打开个人周期面板/ }).click();
      await card.waitFor();
    };
    const shot = async label => {
      await card.scrollIntoViewIfNeeded();
      assert.ok(await card.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth));
      await page.screenshot({ path: join(out, width + '-' + label + '.png'), animations: 'disabled' });
    };
    const run = button(card, '立即运行'), retry = button(card, '按原编号重试'), ack = button(card, '已核对本次结果');
    const notice = text => panel.locator('.sa-cycles-notice').filter({ hasText: text }).waitFor();
    await open();
    await button(card, '恢复').click();
    await panel.getByRole('alert').filter({ hasText: '未来时间' }).waitFor();
    await card.getByText('已暂停', { exact: true }).waitFor();
    checks.push('spent-once-resume-blocked');

    await run.click();
    await retry.waitFor();
    assert.equal(requests.length, 1);
    await open();
    await retry.waitFor();
    assert.equal(requests.length, 1);
    await shot('lost');
    mode = 'succeeded';
    await retry.click();
    await notice('已完成');
    assert.equal(requests[1], requests[0]);
    assert.equal(runs.size, 1);
    checks.push('same-id-after-reload');

    mode = 'lost';
    await run.click();
    await retry.waitFor();
    assert.notEqual(requests[2], requests[0]);
    visible = true;
    await open();
    await ack.waitFor();
    await card.getByText(/上次手动运行已完成/).waitFor();
    assert.equal(await run.count(), 0);
    await shot('received');
    assert.equal(await panel.locator('.sa-cycle-report').count(), 2);
    await button(card, '查看本次报告').click();
    const opened = panel.locator('.sa-cycle-report[open]');
    await opened.getByText('合成报告 2', { exact: true }).waitFor();
    assert.equal(await opened.count(), 1);
    assert.ok(await opened.locator('summary').evaluate(el => document.activeElement === el));
    await page.screenshot({ path: join(out, width + '-exact-report.png'), animations: 'disabled' });
    await page.keyboard.press('Enter');
    await opened.waitFor({ state: 'detached' });
    await page.waitForResponse(r => r.url() === app.server + endpoint && r.request().method() === 'GET');
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await opened.count(), 0);
    checks.push('open-exact-report-no-poll-reopen');
    await ack.click();
    await notice('未发起新的运行');
    assert.equal(requests.length, 3);
    checks.push('report-matched-without-dispatch');

    visible = false;
    mode = 'mismatch';
    await run.click();
    await panel.getByRole('alert').filter({ hasText: '回执不匹配' }).waitFor();
    mode = 'succeeded';
    await retry.click();
    await notice('已完成');
    assert.equal(requests[3], requests[4]);
    assert.equal(runs.size, 3);
    checks.push('reject-mismatched-slot');

    visible = true;
    for (const [status, label] of [['merged','已合并'], ['queued','已排队'], ['failed','运行失败'], ['unknown','结果待核对']]) {
      mode = status;
      await run.click();
      await notice(label);
      assert.doesNotMatch(await panel.innerText(), /已安排本次运行/);
      if (status === 'unknown') {
        await ack.waitFor();
        await shot('unknown');
        await ack.click();
        await notice('未发起新的运行');
      }
      checks.push(status);
    }
    assert.equal(requests.length, 9);
    assert.equal(new Set(requests).size, 7);
    assert.deepEqual(errors, []);
    results.push({ width, checks, errors, requests: requests.length, distinctIds: new Set(requests).size });
  } catch (error) {
    await page.screenshot({ path: join(out, width + '-error.png') }).catch(() => {});
    throw error;
  } finally {
    await ctx.close();
    await app.close();
  }
}
try {
  for (const width of [390, 1280]) await verify(width);
  await writeFile(join(out, 'results.json'), JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results));
} finally {
  await browser.close();
}

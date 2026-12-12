// Real isolated schedules with notifications routed to a seeded manual report.
// All schedules stay paused. Manual generation reads only synthetic agenda data.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const output = resolve(process.argv[3] || '/tmp/astral-briefing-editor');
await mkdir(output, { recursive: true });
const root = fileURLToPath(new URL('../..', import.meta.url));
const app = await startOfflineApp({
  repoRoot: root,
  distDir: resolve(process.argv[2] || 'dist'),
  tag: 'briefedit',
});
const endpoint = '/api/superagent/briefing';
const button = (root, name) => root.getByRole('button', { name, exact: true });
const results = [],
  failures = [];
let browser;
async function call(body, method = body ? 'PUT' : 'GET') {
  const response = await fetch(app.server + endpoint + (method === 'POST' ? '/run' : ''), {
    method,
    headers: { Authorization: 'Bearer ' + app.owner.token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  assert.ok(response.ok, 'fixture endpoint ' + response.status);
  return response.json();
}
const reportId = randomUUID(),
  notification = randomUUID();
try {
  await call({ id: reportId }, 'POST');
  browser = await (await loadChromium()).launch({ executablePath: chromePath });
  for (const width of [320, 1280]) {
    for (const scenario of [
      'report',
      'save',
      'conflict',
      'adopt',
      'retry',
      'lost',
      'manual',
      'missing',
    ]) {
      try {
        await inspect(width, scenario);
      } catch (error) {
        failures.push({ width, scenario, error: error.message.slice(0, 300) });
        console.error(width, scenario, error.message.slice(0, 155));
      }
    }
  }
  assert.deepEqual(failures, []);
} finally {
  await browser?.close();
  await app.close();
  await writeFile(join(output, 'results.json'), JSON.stringify({ results, failures }, null, 2));
}

async function inspect(width, scenario) {
  const mobile = width < 700;
  const context = await browser.newContext({
    viewport: { width, height: mobile ? 740 : 860 },
    isMobile: mobile,
    hasTouch: mobile,
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
  });
  const gate = Promise.withResolvers();
  const errors = [],
    puts = [],
    runs = [];
  try {
    const previous = await call();
    const seed = {
      revision: previous.schedule?.revision ?? 0,
      enabled: false,
      cadence: 'daily',
      time: '08:00',
      weekday: 1,
      timezone: 'Asia/Shanghai',
    };
    const initial = await call(seed);
    const { revision } = initial.schedule;
    await signInContext(context, { ...app, theme: mobile ? 'dark' : 'light' });
    const page = await context.newPage();
    page.setDefaultTimeout(4000);
    page.on('pageerror', (e) => errors.push(e.message));
    await context.route('**/*', async (route) => {
      const req = route.request(),
        url = new URL(req.url());
      if (url.origin !== app.server) {
        errors.push('external');
        return route.abort();
      }
      if (url.pathname === '/api/notifications/' + notification)
        return route.fulfill({
          json: {
            notification: {
              id: notification,
              target: { type: 'superagent-briefing', runId: reportId },
            },
          },
        });
      if (url.pathname === endpoint && req.method() === 'PUT') {
        const data = req.postDataJSON();
        puts.push(data);
        if (data.enabled) {
          errors.push('enabled');
          return route.abort();
        }
        if (scenario === 'save') await gate.promise;
        if (scenario === 'lost') {
          const response = await route.fetch();
          assert.equal(response.status(), 200);
          return route.fulfill({ status: 503, json: { error: '已中断保存回执' } });
        }
        if (scenario === 'retry' && puts.length === 1)
          return route.fulfill({ status: 503, json: { error: '未收到保存回执' } });
      }
      if (url.pathname === endpoint + '/run' && req.method() === 'POST') {
        runs.push(req.postDataJSON().id);
        if (runs.length === 1) {
          if (scenario === 'missing') return route.fulfill({ json: initial });
          const response = await route.fetch();
          assert.equal(response.status(), 200);
          return route.fulfill({ response, json: initial });
        }
      }
      await route.continue();
    });
    await page.goto(app.server + '/?notification=' + notification);
    const panel = page.getByRole('dialog', { name: '简报', exact: true });
    const time = panel.locator('input[type="time"]');
    const zone = panel.locator('input[placeholder="Asia/Shanghai"]');
    const save = button(panel, '保存计划');
    const report = panel.locator('#sa-briefing-' + reportId);
    await time.waitFor();
    assert.equal(await time.inputValue(), '08:00');
    const refresh = async () => {
      const done = page.waitForResponse(
        (res) => new URL(res.url()).pathname === endpoint && res.request().method() === 'GET',
      );
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await done;
      await page.waitForTimeout(125);
    };
    const shot = async (tag) => page.screenshot({ path: join(output, width + '-' + tag + '.png') });
    if (scenario === 'report') {
      await report.locator('summary').click();
      assert.equal(await report.evaluate((el) => el.open), false);
      await time.focus();
      await refresh();
      assert.equal(
        await report.evaluate((el) => el.open),
        false,
        'passive refresh reopened a collapsed report',
      );
      assert.ok(await time.evaluate((el) => el === document.activeElement));
    } else if (scenario === 'adopt') {
      await time.fill('09:15');
      await call({ ...seed, time: '12:40', timezone: 'UTC', revision });
      await refresh();
      await button(panel, '采用服务器计划').click();
      assert.equal(await time.inputValue(), '12:40');
      assert.equal(await zone.inputValue(), 'UTC');
      assert.equal(puts.length, 0);
      assert.equal(await save.isEnabled(), true);
      await refresh();
      assert.equal(await button(panel, '保留本机修改').count(), 0);
    } else if (scenario === 'lost') {
      await time.fill('09:15');
      await save.click();
      await panel.getByText(/已中断保存回执/).waitFor();
      await button(panel, '重新读取').click();
      await panel.getByText(/服务器已保存这份计划/).waitFor();
      assert.equal(await time.inputValue(), '09:15');
      assert.equal(puts.length, 1);
      assert.equal((await call()).schedule.revision, revision + 1);
      assert.equal(await button(panel, '保留本机修改').count(), 0);
    } else if (scenario === 'manual' || scenario === 'missing') {
      await button(panel, '立即生成').click();
      await panel.getByText(/未核实本次简报/).waitFor();
      await page.reload();
      const lookup = page.waitForRequest(
        (req) =>
          req.method() === 'GET' &&
          new URL(req.url()).pathname === endpoint &&
          new URL(req.url()).searchParams.get('run') === runs[0],
      );
      await button(panel, '核对本次生成').click();
      await lookup;
      assert.equal(runs.length, 1, '核对本次生成只能读取已有记录');
      if (scenario === 'missing') {
        await button(panel, '原编号重试生成').click();
        assert.equal(runs.length, 2);
        assert.equal(runs[0], runs[1]);
      }
      await panel.getByText('已生成简报。', { exact: true }).waitFor();
      assert.equal(runs.length, scenario === 'manual' ? 1 : 2);
      assert.equal((await call()).runs.length, initial.runs.length + 1);
    } else {
      await time.fill('09:15');
      if (scenario === 'save') {
        const sent = page.waitForRequest(
          (req) => new URL(req.url()).pathname === endpoint && req.method() === 'PUT',
        );
        await save.click();
        await sent;
        assert.equal(
          await time.isDisabled(),
          true,
          'save still allowed edits to the submitted snapshot',
        );
        assert.equal(await zone.isDisabled(), true);
        gate.resolve();
      } else if (scenario === 'conflict') {
        await call({ ...seed, time: '10:00', timezone: 'UTC', revision });
        const rejected = page.waitForResponse(
          (res) => res.status() === 409 && new URL(res.url()).pathname === endpoint,
        );
        await save.click();
        await rejected;
        const keep = button(panel, '保留本机修改');
        await keep.waitFor();
        await refresh();
        assert.equal(await time.inputValue(), '09:15');
        assert.equal(await zone.inputValue(), 'Asia/Shanghai');
        assert.equal(await save.isDisabled(), true);
        await panel
          .getByText(/10:00.*UTC/)
          .first()
          .waitFor();
        await shot('conflict');
        await keep.click();
        assert.equal(await time.inputValue(), '09:15');
        assert.equal(await zone.inputValue(), 'UTC');
        assert.equal(puts.length, 1);
        await save.click();
      } else {
        await save.click();
        await panel.getByText(/未收到保存回执/).waitFor();
        const done = page.waitForResponse(
          (res) => res.request().method() === 'GET' && new URL(res.url()).pathname === endpoint,
        );
        await button(panel, '重新读取').click();
        await done;
        await page.waitForTimeout(120);
        assert.equal(await time.inputValue(), '09:15', 'reread replaced an unsaved edit');
        await save.click();
      }
      await panel.getByText('已保存周期计划。', { exact: true }).waitFor();
      const saved = (await call()).schedule;
      assert.equal(saved.time, '09:15');
      assert.equal(saved.enabled, false);
      assert.equal(saved.timezone, scenario === 'conflict' ? 'UTC' : 'Asia/Shanghai');
      assert.deepEqual(
        puts.map((p) => p.revision),
        scenario === 'conflict'
          ? [revision, revision + 1]
          : scenario === 'retry'
            ? [revision, revision]
            : [revision],
      );
    }
    assert.deepEqual(errors, []);
    assert.equal(await panel.evaluate((el) => el.scrollWidth > el.clientWidth + 1), false);
    await shot(scenario + '-done');
    results.push({ width, scenario, saves: puts.length, manualPosts: runs.length, errors });
    console.log('PASS', width, scenario);
  } finally {
    gate.resolve();
    await context.close();
  }
}

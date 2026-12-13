// Real PA, memory endpoints and timeline cursor. Only the requested pagination failures are synthetic.
import { openPaTool } from './pa-controls.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const output = resolve(process.argv[3] || '/tmp/astral-pa-recall');
await mkdir(output, { recursive: true });
const app = await startOfflineApp({
  repoRoot,
  distDir: resolve(process.argv[2] || 'dist'),
  tag: 'recall',
});
const results = [];
let browser;
const button = (el, name) => el.getByRole('button', { name, exact: true });
const marker = '试验检索标记9876';
const title = '星轨 ＰＩ [a.*]';
try {
  for (let index = 0; index < 25; index++) {
    const res = await fetch(app.server + '/api/memory', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + app.owner.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: randomUUID(),
        kind: 'fact',
        key: index === 0 ? title : '合成记忆 ' + index,
        content: '原记录内容 ' + index,
      }),
    });
    assert.equal(res.status, 201);
    if (!index) await new Promise((done) => setTimeout(done, 10));
  }
  browser = await (await loadChromium()).launch({ executablePath: chromePath });
  for (const width of [320, 390, 1280]) await verify(width);
} finally {
  await browser?.close();
  await app.close();
  await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2));
}

async function verify(width) {
  const mobile = width < 600;
  const context = await browser.newContext({
    viewport: { width, height: width === 320 ? 640 : 820 },
    isMobile: mobile,
    hasTouch: mobile,
    serviceWorkers: 'block',
    reducedMotion: 'reduce',
  });
  await signInContext(context, { ...app, theme: mobile ? 'dark' : 'light' });
  const page = await context.newPage();
  page.setDefaultTimeout(7500);
  const errors = [],
    cursors = [],
    writes = [];
  let fault = 503,
    reads = 0;
  page.on('pageerror', (e) => errors.push(e.message));
  await context.route('**/*', async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    if (
      url.origin !== app.server ||
      decodeURIComponent(url.href).includes(marker) ||
      req.postData()?.includes(marker)
    ) {
      errors.push('external request or query sent');
      return route.abort();
    }
    if (url.pathname === '/api/personal-agent/timeline') {
      if (url.searchParams.get('limit') === '20') reads++;
      if (url.searchParams.has('before')) {
        cursors.push(url.searchParams.get('before'));
        if (fault) {
          const status = fault;
          fault = 0;
          if (status === 'changed') {
            const response = await route.fetch();
            const snapshot = await response.json();
            return route.fulfill({
              response,
              json: { ...snapshot, asOf: '2001-01-01T00:00:00.000Z' },
            });
          }
          return route.fulfill({ status, json: { error: '合成翻页故障' } });
        }
      }
    }
    if (/^\/api\/(memory|personal-agent)/.test(url.pathname) && req.method() !== 'GET')
      writes.push(req.method());
    return route.continue();
  });
  const pa = page.locator('.pa-conversation');
  const dialog = page.getByRole('dialog', { name: '回忆', exact: true });
  const rows = dialog.locator('.pa-timeline li');
  const more = button(dialog, '加载更多');
  const input = dialog.getByRole('searchbox', { name: '查找已加载的回忆' });
  async function backgroundUpdate() {
    const priorReads = reads;
    await page.evaluate(() => {
      window.dispatchEvent(new CustomEvent('astral:task-report'));
      window.dispatchEvent(new Event('astral:agenda-changed'));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.waitForTimeout(180);
    assert.equal(reads, priorReads, 'background activity must not discard a timeline page');
    assert.equal(await dialog.getByText(/时间线可能有更新/).count(), 1);
  }
  async function shot(name) {
    const overflow = await dialog.evaluate(
      (d) => d.scrollWidth > d.clientWidth + 1 || document.documentElement.scrollWidth > innerWidth,
    );
    assert.equal(overflow, false);
    await page.screenshot({ path: join(output, width + '-' + name + '.png') });
  }
  try {
    await page.goto(app.server);
    await openPaTool(pa,'回忆');
    await button(dialog, '记忆').click();
    await dialog.locator('.pa-timeline li[data-kind="memory"]').nth(19).waitFor();
    assert.equal(await rows.count(), 20);
    await more.click();
    await dialog
      .getByText(/合成翻页故障/)
      .first()
      .waitFor();
    assert.equal(await rows.count(), 20);
    await backgroundUpdate();
    await button(dialog, '重试').click();
    await rows.nth(24).waitFor();
    assert.equal(await rows.count(), 25);
    assert.equal(cursors.length, 2);
    assert.equal(cursors[1], cursors[0]);
    assert.equal(await more.count(), 0);
    await backgroundUpdate();
    assert.equal(await rows.count(), 25);
    const trigger = button(dialog, '查找回忆');
    await trigger.press('Enter');
    await input.waitFor();
    assert.ok(await input.evaluate((el) => el === document.activeElement));
    const baseline = reads;
    await input.fill(marker);
    await dialog
      .getByText(/没有匹配/)
      .first()
      .waitFor();
    assert.equal(await rows.count(), 0);
    await input.fill('PI　星轨 [a.*]');
    await rows.getByText(title, { exact: true }).waitFor();
    await backgroundUpdate();
    assert.equal(await rows.count(), 1);
    assert.equal(reads, baseline);
    await shot('match');
    const record = button(dialog, '打开原记录：' + title);
    await record.click();
    const detail = page.getByRole('dialog', { name: title, exact: true });
    const field = detail.getByLabel('记忆内容');
    await field.waitFor();
    assert.equal(await field.inputValue(), '原记录内容 0');
    await page.keyboard.press('Escape');
    await detail.waitFor({ state: 'hidden' });
    assert.ok(await record.evaluate((el) => el === document.activeElement));
    assert.equal(await input.inputValue(), 'PI　星轨 [a.*]');
    await input.press('Escape');
    assert.equal(await input.inputValue(), '');
    await input.press('Escape');
    await input.waitFor({ state: 'hidden' });
    assert.ok(await trigger.evaluate((el) => el === document.activeElement));

    await button(dialog, '刷新').click();
    await more.waitFor();
    await trigger.click();
    await input.fill('星轨');
    await dialog
      .getByText(/没有匹配/)
      .first()
      .waitFor();
    await backgroundUpdate();
    assert.equal(await input.inputValue(), '星轨');
    await shot('partial');
    fault = 400;
    await more.click();
    await dialog
      .getByText(/游标已失效/)
      .first()
      .waitFor();
    assert.equal(await more.count(), 0);
    await button(dialog, '刷新时间线').click();
    fault = 'changed';
    await more.click();
    await dialog
      .getByText(/时间线已变化/)
      .first()
      .waitFor();
    assert.equal(await record.count(), 0);
    assert.equal(await more.count(), 0);
    await button(dialog, '刷新时间线').click();
    await more.click();
    await record.waitFor();
    assert.equal(await input.inputValue(), '星轨');
    await input.fill(marker);
    await button(dialog, '关闭详情').click();
    await openPaTool(pa,'回忆');
    await trigger.waitFor();
    assert.equal(await input.count(), 0);
    assert.equal(
      await page.evaluate(
        (m) =>
          [localStorage, sessionStorage].some((s) =>
            Object.values(s).some((v) => String(v).includes(m)),
          ),
        marker,
      ),
      false,
    );
    assert.deepEqual(errors, []);
    assert.deepEqual(writes, []);
    results.push({
      width,
      reads,
      pages: cursors.length,
      sameCursor: true,
      snapshotMismatchBlocked: true,
      errors,
      writes,
    });
    console.log(
      'PASS',
      width,
      '25, 503 retry, local search, exact source, Esc, 400 refresh, changed snapshot, no writes',
    );
  } catch (cause) {
    console.error({ width, reads, pages: cursors.length, errors, writes });
    await page.screenshot({ path: join(output, width + '-failure.png') });
    throw cause;
  } finally {
    await context.close();
  }
}

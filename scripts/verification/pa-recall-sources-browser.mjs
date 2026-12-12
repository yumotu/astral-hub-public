// The timeline is synthetic. Memory detail is served by an isolated real account.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const output = resolve(process.argv[3] || '/tmp/astral-pa-recall-sources');
await mkdir(output, { recursive: true });
const app = await startOfflineApp({
  repoRoot: fileURLToPath(new URL('../..', import.meta.url)),
  distDir: resolve(process.argv[2] || 'dist'),
  tag: 'sources',
});
const record = (type, title) => {
  const id = randomUUID();
  return {
    id: type + ':' + id,
    kind: type,
    title,
    reason: '合成记录',
    occurredAt: new Date().toISOString(),
    sourceRef: { type, id },
    action: { type: 'open-' + type },
  };
};
const radar = record('radar', '雷达甲'),
  memory = record('memory', '记忆乙'),
  task = record('task', '委派丙'),
  other = record('radar', '雷达丁');
const items = [radar, memory, task, other],
  results = [];
const dialog = (page, name) => page.getByRole('dialog', { name, exact: true });
let browser;
try {
  const saved = await fetch(app.server + '/api/memory', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + app.owner.token, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: memory.sourceRef.id,
      kind: 'fact',
      key: memory.title,
      content: '合成原文乙',
    }),
  });
  assert.equal(saved.status, 201);
  browser = await (await loadChromium()).launch({ executablePath: chromePath });
  for (const width of [390, 1280]) await verify(width);
} finally {
  await browser?.close();
  await app.close();
  await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2));
}
async function verify(width) {
  const mobile = width < 600;
  const context = await browser.newContext({
    viewport: { width, height: 844 },
    isMobile: mobile,
    hasTouch: mobile,
    serviceWorkers: 'block',
    reducedMotion: 'reduce',
  });
  await signInContext(context, { ...app, theme: mobile ? 'dark' : 'light' });
  const page = await context.newPage();
  page.setDefaultTimeout(5200);
  const errors = [],
    writes = [],
    requests = [];
  const recall = dialog(page, '回忆'),
    memoryDetail = dialog(page, memory.title);
  const open = (item) =>
    recall.getByRole('button', { name: '打开原记录：' + item.title, exact: true });
  const retry = recall.getByRole('button', { name: '重新打开原记录' });
  let gate,
    fail = false;
  page.on('pageerror', (e) => errors.push(e.message));
  await context.route('**/*', async (route) => {
    const req = route.request(),
      url = new URL(req.url()),
      path = url.pathname;
    if (url.origin !== app.server) {
      errors.push('external');
      return route.abort();
    }
    if (path === '/api/personal-agent/timeline' && url.searchParams.get('limit') === '20')
      return route.fulfill({
        json: { items, next: null, asOf: new Date().toISOString(), sources: {} },
      });
    const isTask = path === '/api/superagent/tasks/' + task.sourceRef.id;
    if (isTask || path === '/api/focus-radar') {
      requests.push(isTask ? 'task' : 'radar');
      if (req.method() !== 'GET') writes.push(path);
      const wait = gate;
      gate = undefined;
      if (wait) {
        wait.seen.resolve();
        await wait.release.promise;
      }
      try {
        if (fail) return await route.fulfill({ status: 503, json: { error: '原记录暂时不可用' } });
        if (isTask) return await route.fulfill({ json: { task: null } });
        return await route.fulfill({
          json: {
            items: [radar, other].map((n) => ({
              id: n.sourceRef.id,
              title: n.title,
              summary: n.title + '正文',
            })),
          },
        });
      } finally {
        wait?.done.resolve();
      }
    }
    return route.continue();
  });
  const pause = async (item) => {
    const hold = {
      seen: Promise.withResolvers(),
      release: Promise.withResolvers(),
      done: Promise.withResolvers(),
    };
    gate = hold;
    const started = page.waitForRequest(
      (req) =>
        new URL(req.url()).pathname ===
        (item === task ? '/api/superagent/tasks/' + item.sourceRef.id : '/api/focus-radar'),
    );
    await open(item).click();
    await started;
    return async () => {
      hold.release.resolve();
      await hold.done.promise;
      await page.waitForTimeout(125);
    };
  };
  const pressEsc = async () => page.keyboard.press('Escape');
  const show = async () => {
    await page
      .locator('.pa-conversation')
      .getByRole('button', { name: '回忆', exact: true })
      .click();
    await open(radar).waitFor();
  };
  const close = async () => {
    await pressEsc();
    await recall.waitFor({ state: 'hidden' });
  };
  try {
    await page.goto(app.server);
    await show();
    const finish = await pause(radar);
    await open(memory).click();
    const body = memoryDetail.getByLabel('记忆内容');
    await body.waitFor();
    await finish();
    assert.equal(await body.isVisible(), true, 'a delayed radar must not replace the newer memory');
    assert.equal(await body.inputValue(), '合成原文乙');
    await pressEsc();
    await memoryDetail.waitFor({ state: 'hidden' });
    assert.equal(await open(memory).evaluate((el) => document.activeElement === el), true);
    const late = await pause(radar);
    await recall.getByText(/正在读取关注雷达/).waitFor();
    await close();
    await late();
    assert.equal(await page.getByRole('dialog').count(), 0);
    await show();
    const first = await pause(radar);
    await open(other).click();
    const second = dialog(page, other.title);
    await second.getByText('雷达丁正文').waitFor();
    await first();
    assert.equal(await second.isVisible(), true);
    await pressEsc();
    await second.waitFor({ state: 'hidden' });
    for (const item of [radar, task]) {
      fail = true;
      await open(item).click();
      await retry.waitFor();
      await recall.getByText(/原记录暂时不可用/).waitFor();
      assert.equal(
        await page
          .locator('.pa-dock')
          .getByText(/原记录暂时不可用/)
          .count(),
        0,
      );
      await page.screenshot({ path: join(output, width + '-' + item.kind + '-error.png') });
      fail = false;
      await retry.click();
      if (item === radar) {
        await dialog(page, radar.title).getByText('雷达甲正文').waitFor();
        await pressEsc();
        await dialog(page, radar.title).waitFor({ state: 'hidden' });
        assert.equal(await open(radar).evaluate((el) => el === document.activeElement), true);
      } else await recall.getByText(/此任务已不可见/).waitFor();
    }
    const end = await pause(task);
    await recall.getByText(/正在读取任务/).waitFor();
    await open(memory).click();
    await body.waitFor();
    await end();
    await pressEsc();
    await memoryDetail.waitFor({ state: 'hidden' });
    assert.equal(await retry.count(), 0);
    await close();
    assert.deepEqual(errors, []);
    assert.deepEqual(writes, []);
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
      false,
    );
    results.push({ width, requests, errors, writes });
    console.log('PASS', width, 'radar supersession, close, 503 retry, task supersession, focus');
  } catch (error) {
    await page.screenshot({ path: join(output, width + '-failure.png') });
    throw error;
  } finally {
    gate?.release.resolve();
    await context.close();
  }
}

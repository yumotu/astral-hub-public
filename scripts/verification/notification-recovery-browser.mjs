// Run on the built shell with synthetic notification responses and no system notification permission.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const output = resolve(process.argv[3] || '/tmp/astral-notification-recovery');
await mkdir(output, { recursive: true });
const app = await startOfflineApp({ repoRoot, distDir: resolve(process.argv[2] || 'dist'), tag: 'notice' });
const results = [];
let browser;
try {
  browser = await (await loadChromium()).launch({ executablePath: chromePath });
  for (const width of [320, 1280]) {
    for (const mode of ['offline', 'auto', 'delayed', 'existing', 'empty']) await verify(width, mode);
  }
} finally {
  await browser?.close();
  await app.close();
  await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2));
}

async function verify(width, mode) {
  const context = await browser.newContext({
    viewport: { width, height: 800 }, isMobile: width === 320, hasTouch: width === 320,
    serviceWorkers: 'block', reducedMotion: 'reduce',
  });
  await signInContext(context, { ...app, theme: width === 320 ? 'dark' : 'light' });
  const key = 'astral.notifications::' + app.owner.user.id + ':cursor';
  if (mode === 'existing') await context.addInitScript(key => localStorage.setItem(key, '42'), key);
  const page = await context.newPage();
  page.setDefaultTimeout(7500);
  const errors = [], polls = [], writes = [];
  const release = Promise.withResolvers();
  const close = Promise.withResolvers();
  const notice = { seq: 46, id: randomUUID(), title: '待核对的联系人消息', kind: 'friend',
    createdAt: new Date().toISOString(), body: '通知同步验收', target: { type: 'contacts' } };
  let loaded = 0, offline = mode === 'offline' || mode === 'auto', acknowledged = false;
  page.on('pageerror', e => errors.push(e.message));
  await context.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== app.server) {
      errors.push('external request');
      return route.abort();
    }
    const path = url.pathname;
    const respond = (json, status = 200) => route.fulfill({ json, status });
    if (path === '/api/notifications/updates') {
      polls.push(url.searchParams.get('after'));
      await close.promise;
      return route.abort().catch(() => {});
    }
    if (path === '/api/notifications/read-all') {
      writes.push(req.postDataJSON());
      acknowledged = true;
      return respond({ read: 1 });
    }
    if (path !== '/api/notifications') return route.continue();
    const current = ++loaded;
    if (offline) return respond({ error: '合成离线' }, 503);
    const snapshot = mode === 'empty' ? { cursor: 0, unread: 0, notifications: [] } : {
      cursor: 46, unread: acknowledged ? 0 : 1,
      notifications: [{ ...notice, readAt: acknowledged ? new Date().toISOString() : null }],
    };
    if (mode === 'delayed' && current === 2) {
      await release.promise;
    }
    return respond(snapshot);
  });
  const panel = page.locator('.notification-center');
  const bell = panel.locator('summary');
  const item = panel.getByText(notice.title, { exact: true });
  const count = n => page.waitForFunction(n => document.querySelector('.notification-center summary')
    ?.getAttribute('aria-label') === '通知中心，' + n + ' 条未读', n);
  try {
    const first = page.waitForResponse(res => res.url() === app.server + '/api/notifications');
    await page.goto(app.server);
    await first;
    await bell.waitFor();
    if (offline) {
      await bell.click();
      await page.waitForTimeout(250);
      assert.deepEqual(polls, [], 'do not replay historical notices after a failed initial read');
      const retry = panel.getByRole('button', { name: '重新读取通知' });
      await retry.waitFor();
      assert.equal(await panel.getByText(/新邮件、联系人消息/).count(), 0);
      await page.screenshot({ path: join(output, width + '-' + mode + '.png') });
      offline = false;
      const resumed = page.waitForRequest('**/notifications/updates?after=46');
      if (mode === 'offline') await retry.click();
      await item.waitFor();
      await count(1);
      assert.equal(await retry.count(), 0);
      await page.waitForFunction(key => localStorage.getItem(key) === '46', key);
      await resumed;
      assert.deepEqual(polls, ['46']);
    } else {
      await count(mode === 'empty' ? 0 : 1);
      const started = mode === 'delayed' ? page.waitForRequest(app.server + '/api/notifications') : null;
      await bell.click();
      if (mode === 'empty') await panel.getByText(/新邮件、联系人消息/).waitFor();
      else await item.waitFor();
      if (mode === 'delayed') {
        await started;
        await panel.getByRole('button', { name: '全部通知标为已读' }).click();
        await count(0);
        const stale = page.waitForResponse(r => r.url() === app.server + '/api/notifications');
        release.resolve();
        await stale;
        await page.waitForTimeout(200);
        assert.equal(await bell.getAttribute('aria-label'), '通知中心，0 条未读');
        assert.equal(await panel.locator('button.is-unread').count(), 0);
        assert.deepEqual(writes, [{ through: 46 }]);
      } else if (mode === 'existing') assert.deepEqual(polls, ['42']);
    }
    assert.deepEqual(errors, []);
    if (mode !== 'delayed') assert.deepEqual(writes, []);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.screenshot({ path: join(output, width + '-' + mode + '-final.png') });
    results.push({ width, mode, polls, loaded, writes, errors });
    console.log('PASS', width, mode, polls, writes.length);
  } catch (e) {
    console.error({ width, mode, polls, loaded, errors, writes });
    await page.screenshot({ path: join(output, width + '-' + mode + '-failed.png') });
    throw e;
  } finally {
    release.resolve();
    close.resolve();
    await context.close();
  }
}

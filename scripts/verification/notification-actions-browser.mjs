// Isolated real shell with synthetic, independently delayed reads and receipts.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const output = resolve(process.argv[3] || '/tmp/astral-notification-actions');
await mkdir(output, { recursive: true });
const app = await startOfflineApp({
  repoRoot: fileURLToPath(new URL('../..', import.meta.url)),
  distDir: resolve(process.argv[2] || 'dist'),
  tag: 'notice-actions',
});
const results = [],
  failures = [];
let browser;
try {
  browser = await (await loadChromium()).launch({ executablePath: chromePath });
  for (const width of [320, 390, 1280]) {
    for (const mode of [
      'late-detail',
      'late-read',
      'manual',
      'late-error',
      'bulk',
      'newer',
      'bulk-retry',
      'single-retry',
      'older',
    ]) {
      if (width === 320 && mode !== 'older') continue;
      try {
        await verify(width, mode);
      } catch (e) {
        failures.push({ width, mode, error: e.message });
        console.error(width, mode, e.message.slice(0, 260));
      }
    }
  }
  assert.deepEqual(failures, []);
} finally {
  await browser?.close();
  await app.close();
  await writeFile(join(output, 'results.json'), JSON.stringify({ results, failures }, null, 2));
}

async function verify(width, mode) {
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
  const make = (seq, title, target) => ({
    seq,
    title,
    target,
    id: randomUUID(),
    readAt: null,
    createdAt: new Date().toISOString(),
    kind: 'friend',
    body: '合成通知 ' + seq,
  });
  const a = make(1, '早先的申请', { type: 'contacts' }),
    b = make(2, '稍后的消息'),
    c = make(3, '新到申请', { type: 'contacts' });
  const rows = [b, a],
    errors = [],
    requests = [],
    writes = [];
  if (mode === 'older') {
    for (let i = 3; i <= 102; i++) {
      const notification = make(i, '记录-' + i);
      if (i > 52) notification.readAt = notification.createdAt;
      rows.unshift(notification);
    }
  }
  const cursors = [];
  const release = Promise.withResolvers(),
    close = Promise.withResolvers();
  const snapshot = () => ({
    notifications: structuredClone(rows.slice(0, 50)),
    cursor: rows[0].seq,
    unread: rows.filter((n) => !n.readAt).length,
  });
  let failList = false;
  page.on('pageerror', (e) => errors.push(e.message));
  await context.route('**/*', async (route) => {
    const req = route.request(),
      u = new URL(req.url());
    if (u.origin !== app.server) {
      errors.push('external');
      return route.abort();
    }
    const p = u.pathname;
    if (!p.startsWith('/api/notifications')) return route.continue();
    const ok = (json) => route.fulfill({ json });
    const fail = (error) => route.fulfill({ status: 503, json: { error } });
    if (p === '/api/notifications/updates') {
      await close.promise;
      return route.abort().catch(() => {});
    }
    if (p === '/api/notifications') {
      if (u.searchParams.has('unreadBefore')) {
        const unreadBefore = Number(u.searchParams.get('unreadBefore'));
        cursors.push(unreadBefore);
        if (cursors.length === 1) return fail('暂时无法获取早前通知');
        const pending = rows.filter(n => n.seq < unreadBefore && !n.readAt);
        const notifications = pending.slice(0, 50);
        return ok({ ...snapshot(), notifications, unreadBefore,
          nextUnreadBefore: pending.length > 50 ? notifications.at(-1).seq : null });
      }
      return failList ? fail('列表延迟') : ok(snapshot());
    }
    if (p === '/api/notifications/read-all') {
      const { through } = req.postDataJSON();
      writes.push(through);
      if (mode === 'bulk-retry' && writes.length === 1) return fail('全部已读失败');
      if (mode === 'newer') rows.unshift(c);
      for (const n of rows) if (n.seq <= through) n.readAt = new Date().toISOString();
      if (['bulk', 'newer'].includes(mode)) failList = true;
      return ok({ read: 2, ...snapshot() });
    }
    for (const n of rows) {
      const url = '/api/notifications/' + n.id;
      if (p === url + '/read') {
        writes.push(n.seq);
        if (mode === 'single-retry' && writes.length === 1) return fail('单条已读失败');
        if (n === a && mode === 'late-read') await release.promise;
        n.readAt = new Date().toISOString();
        return ok({ ok: true });
      }
      if (p === url) {
        requests.push(n.seq);
        if (n === a && ['late-detail', 'manual', 'late-error'].includes(mode))
          await release.promise;
        if (n === a && mode === 'late-error') return fail('过时跳转失败');
        return ok({ notification: n });
      }
    }
    return route.continue();
  });
  const panel = page.locator('.notification-center'),
    bell = panel.locator('summary');
  const count = (n) =>
    page.waitForFunction(
      (n) =>
        document.querySelector('.notification-center summary')?.getAttribute('aria-label') ===
        '通知中心，' + n + ' 条未读',
      n,
    );
  const all = panel.getByRole('button', { name: '全部通知标为已读' });
  const tap = (n) => panel.getByText(n.title, { exact: true }).click();
  const active = (name) =>
    page
      .locator('.sidebar nav button[aria-current="page"][aria-label="' + name + '"]')
      .waitFor({ state: 'attached' });
  const shot = () => page.screenshot({ path: join(output, width + '-' + mode + '.png') });
  try {
    await page.goto(app.server);
    await count(mode === 'older' ? 52 : 2);
    await bell.click();
    if (mode === 'older') {
      const older = panel.getByRole('button', { name: '更早未读' });
      const latest = panel.getByRole('button', { name: '返回最近通知' });
      await panel.getByText('记录-102', { exact: true }).waitFor();
      assert.equal(await panel.locator('.is-unread').count(), 0);
      assert.equal(await older.count(), 1, '当前 50 条全已读时仍能查看早前未读');
      await older.focus();
      await older.press('Enter');
      await panel.getByText(/暂时无法获取早前通知/).waitFor();
      assert.equal(await panel.getByText('记录-102', { exact: true }).count(), 1);
      await older.click();
      await panel.getByText('记录-52', { exact: true }).waitFor();
      await page.waitForFunction(() => document.activeElement?.textContent === '较早未读');
      assert.ok(await panel.locator('.notification-list').evaluate(n => n.scrollWidth <= n.clientWidth));
      assert.equal(await panel.locator('button.is-unread').count(), 50);
      assert.equal(await all.count(), 0);
      await older.click();
      await panel.getByText(a.title, { exact: true }).waitFor();
      assert.deepEqual(cursors, [53, 53, 3]);
      assert.equal(await panel.locator('button.is-unread').count(), 2);
      assert.equal(await older.count(), 0);
      assert.deepEqual(writes, []);
      assert.deepEqual(requests, []);
      await page.screenshot({ path: join(output, width + '-earliest.png') });
      await tap(a);
      await count(51);
      await bell.click();
      await latest.click();
      await panel.getByText('记录-102', { exact: true }).waitFor();
      assert.deepEqual(writes, [1]);
      assert.deepEqual(requests, [1]);
    } else if (['bulk', 'newer', 'bulk-retry'].includes(mode)) {
      await all.click();
      if (mode === 'bulk-retry') {
        await panel
          .getByText(/全部已读失败/)
          .first()
          .waitFor();
        await all.click();
      } else
        await panel
          .getByText(/列表延迟/)
          .first()
          .waitFor();
      await count(mode === 'newer' ? 1 : 0);
      assert.equal(await panel.getByText(/全部已读失败/).count(), 0);
      const unread = panel.locator('button.is-unread');
      assert.equal(await unread.count(), mode === 'newer' ? 1 : 0);
      if (mode === 'newer') assert.ok((await unread.innerText()).includes(c.title));
      assert.deepEqual(writes, mode === 'bulk-retry' ? [2, 2] : [2]);
    } else if (mode === 'single-retry') {
      await tap(a);
      await active('联系人');
      await bell.click();
      await panel
        .getByText(/单条已读失败/)
        .first()
        .waitFor();
      await count(2);
      await panel.getByRole('button', { name: '重试标为已读' }).click();
      await count(1);
      assert.equal(await panel.getByText(/单条已读失败/).count(), 0);
      assert.deepEqual(requests, [1]);
      assert.deepEqual(writes, [1, 1]);
    } else {
      const pending = page.waitForRequest(
        app.server + '/api/notifications/' + a.id + (mode === 'late-read' ? '/read' : ''),
      );
      await tap(a);
      await pending;
      if (mode === 'manual') {
        await page
          .locator(mobile ? '.mobile-bottom-nav' : '.sidebar nav')
          .getByRole('button', { name: '探索', exact: true })
          .click();
        await active('探索');
      } else {
        if (mode === 'late-read') await active('联系人');
        await bell.click();
        await tap(b);
        await active('智能助手');
      }
      const response = page.waitForResponse(
        (r) =>
          r.url() ===
          app.server + '/api/notifications/' + a.id + (mode === 'late-read' ? '/read' : ''),
      );
      release.resolve();
      await response;
      await count(mode === 'manual' ? 1 : 0);
      await page.waitForTimeout(180);
      assert.equal(
        await page.locator('.sidebar nav button[aria-current="page"]').getAttribute('aria-label'),
        mode === 'manual' ? '探索' : '智能助手',
      );
      assert.equal(await panel.getByText(/过时跳转失败/).count(), 0);
      assert.deepEqual(writes, mode === 'manual' ? [1] : [1, 2]);
      assert.deepEqual(requests, mode === 'manual' ? [1] : [1, 2]);
    }
    assert.deepEqual(errors, []);
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
      false,
    );
    await shot();
    results.push({ width, mode, writes, requests, errors });
    console.log('PASS', width, mode);
  } catch (e) {
    await shot();
    throw e;
  } finally {
    release.resolve();
    close.resolve();
    await context.close();
  }
}

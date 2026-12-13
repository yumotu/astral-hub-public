// Built app, synthetic DSH responses only. No computer or remote service is contacted.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url)),
  distDir = resolve(process.argv[2] || 'dist'),
  out = resolve(process.argv[3] || '/tmp/astral-remote-history');
await mkdir(out, { recursive: true });
const results = [];
const app = await startOfflineApp({ repoRoot, distDir, tag: 'dshread' });
let browser;
try {
  browser = await (await loadChromium()).launch({ executablePath: chromePath });
  for (const [width, height] of [
    [1360, 900],
    [390, 844],
  ]) {
    const id = randomUUID(),
      connectionId = randomUUID(),
      projectId = randomUUID(),
      sessionId = randomUUID(),
      nativeId = id;
    const active = {
      origin: 'remote',
      nativeId,
      runtime: {
        backend: 'dsh',
        location: 'remote',
        deviceId: null,
        connectionId,
        projectId,
        sessionKey: sessionId,
      },
    };
    const session = {
      id,
      title: '合成长对话',
      updatedAt: new Date().toISOString(),
      connectionId,
      projectId,
      sessionId,
      state: 'ready',
      phase: '',
      error: '',
      status: 'idle',
      stopPending: false,
      connection: 'connected',
      tools: [],
      interactions: [],
      uiRequests: [],
      queue: [],
      hasMore: true,
      cursor: 139,
      runState: { label: '空闲', busy: false, state: 'idle' },
      actions: [],
      appTools: { available: false, enabled: false, tasks: [] },
    };
    const card = {
      id: randomUUID(),
      title: session.title,
      updatedAt: session.updatedAt,
      active,
      segments: [active],
    };
    const messages = (from, n) =>
      Array.from({ length: n }, (_, i) => ({
        id: 'msg-' + (from + i),
        role: i % 2 === 0 ? 'user' : 'assistant',
        text: '内容' + (from + i) + ' 材料'.repeat((i % 10) + 3),
        thinking: '',
        time: 1765200000000 + (from + i) * 1000,
      }));
    session.messages = messages(100, 40);
    const context = await browser.newContext({
      viewport: { width, height },
      isMobile: width < 500,
      hasTouch: width < 500,
      reducedMotion: 'reduce',
      serviceWorkers: 'block',
    });
    await signInContext(context, { ...app, theme: 'light' });
    await context.addInitScript(
      ({ user, id }) => {
        localStorage.setItem('astral.dsh.last::' + user, id);
        localStorage.setItem(
          'astral.assistant.unified:' + JSON.stringify([location.origin, user]),
          JSON.stringify({ origin: 'remote', nativeId: id }),
        );
      },
      { user: app.owner.user.id, id },
    );
    const errors = [],
      positions = [];
    let history = 0,
      delayed = null;
    const post = Promise.withResolvers(),
      signal = Promise.withResolvers();
    const waitFor = (promise, label) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error(label)), 5000);
        promise.then((value) => {
          clearTimeout(timer);
          resolve(value);
        });
      });
    await context.route('**/*', async (route) => {
      const url = new URL(route.request().url()),
        p = url.pathname;
      if (url.origin !== app.server) {
        errors.push('nonlocal');
        return route.abort();
      }

      const ret = (json) => route.fulfill({ json }).catch(() => {});
      if (p === '/api/assistant/conversations') return ret({ conversations: [card] });
      if (p === '/api/pi/status') return ret({ available: true, nativeSessions: true });
      if (p === '/api/pi/conversations') return ret({ conversations: [] });
      if (p === '/api/agent/remote/status') return ret({ chatAvailable: true });
      if (p === '/api/agent/remote/connections') return ret({ connections: [] });
      if (p === '/api/agent/remote/conversations') return ret({ conversations: [session] });
      if (p === '/api/agent/remote/conversations/' + id + '/history') {
        assert.equal(route.request().method(), 'POST');
        history++;
        if (history === 1)
          return route.fulfill({ status: 503, json: { error: '合成历史读取失败' } });
        if (history === 2) {
          session.messages = [...messages(50, 50), ...session.messages];
          return ret({ conversation: session });
        }
        if (history === 3) {
          signal.resolve();
          const prior = await post.promise;
          return ret({ conversation: prior });
        }
        errors.push('duplicate history');
        return route.abort();
      }
      if (p === '/api/agent/remote/conversations/' + id) {
        const snapshot = { ...session };
        if (delayed && !delayed.started) {
          delayed.started = true;
          delayed.read.resolve();
          await delayed.release.promise;
          await ret({ conversation: snapshot });
          delayed.sent.resolve();
          return;
        }
        return ret({ conversation: snapshot });
      }
      if (p.endsWith('/extensions/requests')) return ret({ pending: [], operations: [] });
      if (p.endsWith('/controls')) return ret({ controls: null });
      if (p.startsWith('/api/agent/remote/')) {
        errors.push(p);
        return route.abort();
      }
      return route.continue();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(4000);
    page.on('pageerror', (e) => errors.push(e.message));
    try {
      await page.goto(app.server);
      await page.locator('.workspace').waitFor();
      const panel = page.locator(`[data-assistance-source="remote:${id}"]`);
      if (!(await panel.isVisible())) {
        if (await page.locator('nav.mobile-bottom-nav').isVisible())
          await page
            .locator('nav.mobile-bottom-nav')
            .getByRole('button', { name: '助手', exact: true })
            .click();
        else
          await page
            .locator('aside.sidebar')
            .getByRole('button', { name: /^智能助手/ })
            .click();
      }
      const scroller = panel.locator('.pi-messages');
      const load = panel.getByRole('button', { name: /加载更早对话/ });
      const settle = () =>
        page.evaluate(
          () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
        );
      const anchor = (messageId) =>
        scroller.evaluate((el, id) => {
          const view = el.getBoundingClientRect();
          const row = Array.from(el.querySelectorAll('[data-message-id]')).find((r) =>
            id ? r.dataset.messageId === id : r.getBoundingClientRect().bottom > view.top,
          );
          if (
            !row ||
            row.getBoundingClientRect().bottom <= view.top ||
            row.getBoundingClientRect().top >= view.bottom
          )
            throw Error('Original message not visible: ' + id);
          return { id: row.dataset.messageId, offset: row.getBoundingClientRect().top - view.top };
        }, messageId);
      const check = async (stage, initial) => {
        await settle();
        // The tail of a prepended row can appear above the original message.
        const after = await anchor(initial.id);
        positions.push({ stage, initial, after });
        assert.equal(after.id, initial.id, stage);
        assert.ok(Math.abs(after.offset - initial.offset) < 1, JSON.stringify(positions));
      };
      const top = async () => {
        await scroller.evaluate((el) => (el.scrollTop = 0));
        await settle();
      };
      const screenshot = (name) =>
        page.screenshot({ path: resolve(out, width + '-' + name + '.png') });
      await load.waitFor();
      await top();
      const before = await anchor();
      await load.click();
      await panel.getByRole('alert').filter({ hasText: '合成历史读取失败' }).waitFor();
      await check('read error', before);
      await screenshot('before');
      // Hold a stale poll until the history POST has returned the expanded view.
      delayed = {
        read: Promise.withResolvers(),
        release: Promise.withResolvers(),
        sent: Promise.withResolvers(),
      };
      await waitFor(delayed.read.promise, 'poll never started');
      await load.click();
      const firstPage = panel.locator('[data-message-id="msg-50"]');
      await firstPage.waitFor({ state: 'attached' });
      await check('retry', before);
      delayed.release.resolve();
      await waitFor(delayed.sent.promise, 'poll not released');
      await settle();
      assert.equal(await firstPage.count(), 1);
      assert.equal(await panel.getByRole('alert').count(), 0);
      await check('stale poll', before);
      await screenshot('after');
      // The next GET, rather than the action response, supplies the last page.
      await top();
      await load.click();
      await waitFor(signal.promise, 'history did not start');
      await scroller.evaluate((el) => (el.scrollTop = 394));
      await settle();
      const waiting = await anchor();
      assert.notEqual(waiting.id, 'msg-50');
      const expanded = [...messages(30, 20), ...session.messages];
      const receipt = { ...session, hasMore: false, messages: expanded };
      session.messages = [...expanded, ...messages(140, 2)];
      session.cursor = 141;
      session.hasMore = false;
      await panel.getByText('已到最早消息', { exact: true }).waitFor();
      await check('poll while waiting', waiting);
      const done = page.waitForResponse((r) => r.url().endsWith('/history'));
      post.resolve(receipt);
      await done;
      await check('final receipt', waiting);
      await screenshot('last');
      assert.equal(await panel.locator('[data-message-id]').count(), 112);
      assert.equal(await panel.locator('[data-message-id="msg-141"]').count(), 1);
      assert.equal(history, 3);
      assert.deepEqual(errors, []);
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
        false,
      );
      results.push({ width, history, positions, errors });
      console.log(width, 'ok');
    } finally {
      post.resolve();
      delayed?.release.resolve();
      await context.close();
    }
  }
  await writeFile(resolve(out, 'results.json'), JSON.stringify(results, null, 2));
} finally {
  await browser?.close();
  await app.close();
}

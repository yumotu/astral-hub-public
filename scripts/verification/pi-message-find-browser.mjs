// Local synthetic app + built UI. Usage: node scripts/verification/pi-message-find-browser.mjs dist /tmp/pi-message-find
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const distDir = resolve(process.argv[2] || 'dist');
const output = resolve(process.argv[3] || '/tmp/pi-message-find');
const button = (page, name) => page.getByRole('button', { name, exact: true });
const conversations = ['材料校对与长篇讨论', '第二个会话', '读取失败的会话'].map((title, i) => ({
  id: randomUUID(),
  title,
  access: 'read',
  projectId: null,
  updatedAt: new Date(Date.UTC(2026, 11, 10 - i)).toISOString(),
}));
const unified = conversations.map((item) => {
  const active = {
    origin: 'server',
    nativeId: item.id,
    runtime: {
      backend: 'pi',
      location: 'server',
      deviceId: null,
      connectionId: null,
      projectId: null,
      sessionKey: item.id,
    },
  };
  return { ...item, id: randomUUID(), active, segments: [active] };
});
const turns = Array.from({ length: 50 }, (_, i) => ({
  id: 'row-' + i,
  seq: 101 + i,
  createdAt: new Date(Date.UTC(2026, 11, 10, 0, i)).toISOString(),
  input: '校对第' + i + '份记录',
  output: '第' + i + '份记录已读。',
}));
turns[0].input = '仅早期出现的提问';
turns[1].output = '只有旧消息出现的回复';
turns[41].input = turns[43].input = '相同文本';
turns[41].output = '相同文本';
turns[42].output = '长段落内容'.repeat(260) + '远处锚点' + '后续内容'.repeat(140);
Object.assign(turns[45], {
  input: '按顺序核对',
  output: '不可命中汇总',
  thinking: '不可命中思考',
  attachments: [{ id: randomUUID(), name: '不可命中附件.txt', size: 42 }],
  supplements: [{ id: randomUUID(), input: '不可命中补充' }],
  timeline: [
    { kind: 'text', text: '第一段内容'.repeat(55) },
    { kind: 'thinking', text: '不可命中推理' },
    {
      kind: 'tool',
      name: 'read',
      status: 'done',
      output: '不可命中输出',
      arguments: '不可命中参数',
    },
    { kind: 'text', text: '**第二段正文**' },
  ],
});
const results = [];
await mkdir(output, { recursive: true });
const app = await startOfflineApp({ repoRoot, distDir, tag: 'pifind' });
let browser;
try {
  browser = await (await loadChromium()).launch({ executablePath: chromePath });
  await run(1360, 900, false, true);
  await run(390, 844, false, true);
  for (const [width, height] of [
    [320, 568],
    [390, 844],
    [1360, 900],
    [1024, 480],
  ])
    await run(width, height);
  await run(1360, 900, true);
  await run(390, 844, true);
  await run(320, 568, true);
  await writeFile(resolve(output, 'results.json'), JSON.stringify(results, null, 2));
} finally {
  await browser?.close();
  await app.close();
}

async function run(width, height, paging = false, stale = false) {
  const phone = width < 600;
  const seq = (n) => (phone ? n * 3 + 7 : n);
  const fixture = (n) => ({
    id: n >= 101 && n <= 150 ? 'row-' + (n - 101) : 'gap-' + n,
    seq: seq(n),
    input: '会话原文' + n,
    output: n === (phone ? 80 : 151) ? '跨页定位词' : '已确认记录' + n,
    createdAt: new Date(Date.UTC(2026, 11, 10, 0, n - 101)).toISOString(),
  });
  let advanced = false;
  let failRefresh = phone;
  const cursors = [];
  const context = await browser.newContext({
    viewport: { width, height },
    isMobile: phone,
    hasTouch: phone,
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
  });
  await signInContext(context, { ...app, theme: width === 320 ? 'dark' : 'light' });
  await context.addInitScript(
    ({ user, target }) => {
      const now = Date.now;
      Date.now = () => now() + (window.historyClock || 0);
      localStorage.setItem('astral.pi.last::' + user, target);
      localStorage.setItem(
        'astral.assistant.unified:' + JSON.stringify([location.origin, user]),
        JSON.stringify({ origin: 'server', nativeId: target }),
      );
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async (value) => {
            window.copied = value;
          },
        },
      });
    },
    { user: app.owner.user.id, target: conversations[0].id },
  );
  const external = [],
    errors = [],
    requests = [],
    history = [],
    actions = [];
  let check = false,
    switched = false;
  let held;
  let historyReads = 0;
  const lateHistory = Promise.withResolvers();
  const release = Promise.withResolvers(),
    delta = Promise.withResolvers();
  const second = { ...app.owner.user, id: randomUUID(), username: 'second', role: 'user' };
  const task = {
    id: 'stream',
    conversationId: conversations[0].id,
    status: 'running',
    revision: 1,
    access: 'read',
    createdAt: '2026-12-10T01:00:00Z',
    startedAt: '2026-12-10T01:00:00Z',
    input: '本轮追问',
    output: '正在撰写',
    timeline: [{ kind: 'text', text: '正在撰写' }],
    parentId: null,
    mode: 'queue',
    attachments: [],
    phase: '正在回复',
  };
  await context.route('**/*', async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    if (url.origin !== app.server) {
      external.push(url.origin);
      return route.abort();
    }
    const path = url.pathname;
    if (check && path.startsWith('/api/')) requests.push(request.method() + ' ' + path);
    if (url.searchParams.has('before')) history.push(path);
    if (path === '/api/auth/logout') return route.fulfill({ json: { ok: true } });
    if (path === '/api/auth/login') {
      switched = request.postDataJSON().username === 'second';
      return route.fulfill({ json: { ...app.owner, user: second } });
    }
    if (path.startsWith('/api/pi/') && request.method() !== 'GET') {
      actions.push(request.method() + ' ' + path);
      return route.abort();
    }
    if (path === '/api/pi/tasks') return route.fulfill({ json: { tasks: [], cursor: 1 } });
    if (stale && path === '/api/pi/tasks/updates') {
      if (phone || url.searchParams.get('after') !== '1') {
        await delta.promise;
        return route.abort().catch(() => {});
      }
      await release.promise;
      const events = Array.from({ length: 100 }, (_, i) => {
        const done = { ...task, ...fixture(152 + i), status: 'done', timeline: [] };
        return { seq: i + 2, taskId: done.id, event: { type: 'task', task: done } };
      });
      return route.fulfill({ json: { cursor: 101, events } }).catch(() => {});
    }
    if (path === '/api/pi/tasks/updates' && url.searchParams.get('after') === '1' && !switched) {
      // Keep the request-free check separate from the normal approval polling
      // that begins when a task starts. Then deliver a live reply during find.
      await release.promise;
      return route.fulfill({
        json: { cursor: 2, events: [{ seq: 2, taskId: task.id, event: { type: 'task', task } }] },
      });
    }
    if (path === '/api/pi/tasks/updates' && url.searchParams.get('after') === '2' && !switched) {
      await delta.promise;
      return route.fulfill({
        json: {
          cursor: 3,
          events: [
            { seq: 3, taskId: task.id, event: { type: 'text_delta', delta: '流式新增内容' } },
          ],
        },
      });
    }
    if (path === '/api/assistant/conversations')
      return route.fulfill({ json: { conversations: unified } });
    if (path === '/api/pi/conversations') return route.fulfill({ json: { conversations } });
    if (path === '/api/pi/status')
      return route.fulfill({ json: { available: true, model: '离线助手', nativeSessions: true } });
    const item = conversations.find((x) => path === '/api/pi/conversations/' + x.id);
    if (stale && item === conversations[0]) {
      const before = Number(url.searchParams.get('before'));
      if (before) cursors.push(before);
      if (advanced && failRefresh) {
        failRefresh = false;
        return route.fulfill({ status: 503, json: { error: '历史页暂不可用' } });
      }
      const last = advanced ? (phone ? 175 : 251) : 150;
      const rows = Array.from({ length: last - 75 }, (_, i) => fixture(76 + i))
        .filter((row) => !before || row.seq < before)
        .slice(-50);
      return route.fulfill({ json: { turns: rows, conversation: item } });
    }
    if (paging && item === conversations[0] && url.searchParams.has('before')) {
      const request = held;
      assert.deepEqual([...url.searchParams.keys()], ['before'], 'search terms stay on device');
      const before = Number(url.searchParams.get('before'));
      request.started.resolve(before);
      const count = await request.reply.promise;
      if (count === null) return route.abort().catch(() => {});
      if (count === -1) return route.fulfill({ status: 503, json: { error: '合成翻页失败' } });
      const earlier = Array.from({ length: count }, (_, i) => {
        const seq = before - count + i;
        return {
          id: 'earlier-' + seq,
          seq,
          input: '早期问题' + seq,
          output: '历史回复'.repeat(1 + (seq % 13)),
          createdAt: new Date(1765200000000 + seq * 1000).toISOString(),
        };
      });
      return route.fulfill({ json: { turns: earlier } }).catch(() => {});
    }
    if (item === conversations[2]) {
      const read = ++historyReads;
      if (read === 1 || read === 3)
        return route.fulfill({ status: 503, json: { error: '合成历史读取失败' } });
      if (read === 4) await lateHistory.promise;
      const row = {
        ...turns[0],
        id: 'restored',
        output: read === 4 ? '迟到的历史' : '成功恢复的原有消息',
      };
      return route.fulfill({ json: { conversation: item, turns: [row] } }).catch(() => {});
    }
    if (item)
      return route.fulfill({
        json: {
          conversation: item,
          turns: switched
            ? [{ ...turns[0], input: '第二账号消息', output: '另一条回复' }]
            : item === conversations[0]
              ? turns
              : [],
        },
      });
    return route.continue();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5500);
  page.on('pageerror', (error) => errors.push(error.message));
  const trigger = button(page, '查找本对话消息');
  const input = page.getByRole('searchbox', { name: '查找消息正文' });
  const status = page.locator('.pi-find-info [role=status]');
  const panel = page.locator('.server-chat-panel');
  const metrics = {};
  const screenshot = async (name) => {
    await page.screenshot({ path: resolve(output, width + '-' + name + '.png') });
    if (name === 'failure') return;
    const layout = await panel.evaluate((el) => {
      const toolbar = el.querySelector('.assistant-toolbar');
      return {
        pageOverflow: document.documentElement.scrollWidth - innerWidth,
        barOverflow: toolbar.scrollWidth - toolbar.clientWidth,
        messageHeight: el.querySelector('.pi-messages').clientHeight,
        titleWidth: document.querySelector('.pi-heading-info h1').clientWidth,
        headingHidden:
          getComputedStyle(document.querySelector('.assistant-workspace-heading')).display ===
          'none',
        toolbarHeight: toolbar.clientHeight,
      };
    });
    metrics[name] = layout;
    // The existing phone shell hides the entire heading under a short IME.
    if (name === 'keyboard') assert.ok(layout.headingHidden);
    else assert.ok(layout.titleWidth > 0);
    if (name === 'normal') assert.equal(layout.titleWidth, metrics.closed.titleWidth);
    assert.ok(
      layout.pageOverflow <= 1 &&
        layout.barOverflow <= 1 &&
        layout.messageHeight > 0 &&
        layout.toolbarHeight > 0,
      JSON.stringify(layout),
    );
  };
  const focused = (field) => field.evaluate((node) => node === document.activeElement);
  const hit = async (id, role, selector) => {
    const target = panel.locator(
      '[data-message-id="row-' + id + '"][data-find-hit="' + role + '"]',
    );
    await target.waitFor();
    const anchor = target.locator(selector);
    await anchor.waitFor();
    assert.ok(
      await anchor.evaluate((node) => {
        const box = node.getBoundingClientRect(),
          view = node.closest('.pi-messages').getBoundingClientRect();
        return box.top < view.bottom && box.bottom > view.top;
      }),
      'offscreen ' + id + ' ' + role,
    );
  };
  const switchTo = async (item) => {
    const nav = button(page, '打开项目与对话');
    if (await nav.isVisible()) await nav.click();
    await page
      .locator('.unified-conversation-navigation')
      .getByText(item.title, { exact: true })
      .click();
    await page.getByRole('heading', { name: item.title, exact: true }).waitFor();
    await trigger.waitFor();
    assert.equal(await input.count(), 0);
    await trigger.click();
    assert.equal(await input.inputValue(), '');
  };
  const enter = async () => {
    await page.locator('.workspace').waitFor();
    if (!(await panel.isVisible())) {
      if (await page.locator('nav.mobile-bottom-nav').isVisible())
        await button(page.locator('nav.mobile-bottom-nav'), '助手').click();
      else
        await page
          .locator('aside.sidebar')
          .getByRole('button', { name: /^智能助手/ })
          .click();
    }
    await trigger.waitFor();
  };
  async function checkStaleHistory() {
    await switchTo(conversations[1]);
    advanced = true;
    await page.evaluate(() => {
      window.historyClock = 65000;
    });
    await switchTo(conversations[0]);
    if (phone) {
      await panel.getByText(/历史页暂不可用/).waitFor();
      await panel.getByText('已确认记录150', { exact: true }).waitFor();
      await button(panel, '重试读取历史').click();
    }
    await panel.getByText('已确认记录' + (phone ? 175 : 251), { exact: true }).waitFor();
    release.resolve();
    await input.fill('跨页定位词');
    await status.filter({ hasText: '无匹配' }).waitFor();
    const more = button(panel, '查找更早一页');
    const older = panel.locator('button.load-history');
    if (!phone) {
      await panel.getByText('已加载 150 轮', { exact: true }).waitFor();
      for (const cursor of [202, 152]) {
        const req = page.waitForRequest((r) => new URL(r.url()).searchParams.has('before'));
        await more.click();
        assert.equal(Number(new URL((await req).url()).searchParams.get('before')), cursor);
        await page.locator('.pi-find-older:enabled').waitFor();
      }
    } else {
      // Overlapping, interleaved global sequence numbers. Exhaust local render
      // batches first, then request a network page from the ordinary scroll UI.
      await panel.getByText('已加载 75 轮', { exact: true }).waitFor();
      for (let i = 0; i < 8 && !cursors.length; i++) {
        await older.click();
        await page.waitForFunction(() => !document.querySelector('button.load-history:disabled'));
      }
      assert.deepEqual(cursors, [seq(126)]);
    }
    await status.filter({ hasText: '1 条' }).waitFor();
    await input.press('Enter');
    await panel
      .locator('[data-find-hit="assistant"]')
      .getByText('跨页定位词', { exact: true })
      .waitFor();
    await screenshot('stale-hit');
    await more.click();
    await panel.getByText('已查至最早', { exact: true }).waitFor();
    await input.fill('会话原文');
    await status.filter({ hasText: (phone ? '100' : '176') + ' 条' }).waitFor();
    assert.deepEqual(cursors, phone ? [seq(126), seq(76)] : [202, 152, 102]);
    assert.deepEqual(actions, []);
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
    results.push({
      width,
      stale: true,
      cursors,
      unique: phone ? 100 : 176,
      errors,
      external,
      actions,
    });
    console.log(width, 'stale ok', cursors);
  }
  async function checkPagination() {
    const scroller = panel.locator('.pi-messages');
    const older = panel.locator('button.load-history');
    const positions = [];
    const settle = () =>
      page.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
    async function measure(id) {
      await settle();
      return scroller.evaluate((el, target) => {
        const view = el.getBoundingClientRect();
        const node = [...el.querySelectorAll('[data-message-id]')].find((row) =>
          target
            ? row.dataset.messageId === target
            : row.getBoundingClientRect().bottom > view.top + 1,
        );
        return {
          id: node.dataset.messageId,
          offset: node.getBoundingClientRect().top - view.top,
          bottom: el.scrollHeight - el.clientHeight - el.scrollTop,
          height: view.height,
          top: view.top,
        };
      }, id);
    }
    const top = async () => {
      await scroller.evaluate((el) => {
        el.scrollTop = 0;
      });
      await settle();
    };
    async function preserved(stage, anchor) {
      const after = await measure(anchor.id);
      positions.push({ stage, ...anchor, after: after.offset, end: after });
      assert.ok(Math.abs(after.offset - anchor.offset) <= 2, JSON.stringify(positions.at(-1)));
    }
    async function begin(cursor) {
      await top();
      held = { started: Promise.withResolvers(), reply: Promise.withResolvers() };
      const wait = page.waitForRequest(
        (r) => new URL(r.url()).searchParams.get('before') === String(cursor),
      );
      await Promise.all([wait, older.click()]);
      assert.equal(await held.started.promise, cursor);
      assert.ok(await older.isDisabled());
    }
    async function reveal() {
      if (phone) {
        await trigger.click();
        await input.fill('仅早期');
        await input.press('Enter');
        await hit(0, 'user', '.mine > p');
        await input.press('Escape');
      } else {
        for (const index of [26, 14, 2, 0]) {
          await top();
          const anchor = await measure();
          await older.click();
          await panel.locator('[data-message-id="row-' + index + '"]').waitFor();
          await preserved('local-' + index, anchor);
        }
      }
      await panel.locator('[data-message-id="row-0"]').waitFor();
    }
    await reveal();
    await begin(101);
    const first = await measure();
    await screenshot('before-prepend');
    held.reply.resolve(50);
    await panel.locator('[data-message-id="earlier-51"]').waitFor();
    await preserved('full', first);
    await screenshot('after-prepend');
    await begin(51);
    held.reply.resolve(-1);
    await page.getByText('合成翻页失败', { exact: true }).waitFor();
    assert.equal(await panel.locator('[data-message-id]').count(), 100);
    await begin(51);
    await scroller.evaluate((el) => {
      el.scrollTop = 897;
    });
    const moved = await measure();
    assert.notEqual(moved.id, 'earlier-51');
    held.reply.resolve(20);
    await panel.locator('[data-message-id="earlier-31"]').waitFor();
    await preserved('retry-after-scroll', moved);
    await older.waitFor({ state: 'detached' });
    await screenshot('history-end');
    await switchTo(conversations[1]);
    await switchTo(conversations[0]);
    await input.press('Escape');
    await reveal();
    const cancelled = page.waitForEvent(
      'requestfailed',
      (req) => new URL(req.url()).searchParams.get('before') === '101',
    );
    await begin(101);
    await switchTo(conversations[1]);
    assert.equal(await panel.locator('[data-message-id^="earlier-"]').count(), 0);
    await switchTo(conversations[0]);
    await input.press('Escape');
    held.reply.resolve(50);
    await cancelled;
    await panel.locator('[data-message-id="row-49"]').waitFor();
    await settle();
    assert.equal(await panel.locator('[data-message-id^="earlier-"]').count(), 0);
    await reveal();
    await begin(101);
    const end = await measure();
    held.reply.resolve(0);
    await older.waitFor({ state: 'detached' });
    await panel.getByText('已到最早消息', { exact: true }).waitFor();
    await preserved('empty-last-page', end);
    assert.equal(await panel.locator('[data-message-id]').count(), 50);
    // Search fetches only by explicit page request, without jumping to the top,
    // rendering the entire conversation, or including the query in the request.
    await switchTo(conversations[1]);
    await switchTo(conversations[0]);
    await panel.locator('[data-message-id="row-49"]').waitFor();
    await settle();
    const startingReads = history.length;
    const findOlder = button(panel, '查找更早一页');
    await input.fill('早期问题37');
    await status.filter({ hasText: '无匹配' }).waitFor();
    assert.equal(history.length, startingReads);
    assert.equal(await panel.locator('[data-message-id]').count(), 12);
    const findPage = async (cursor, count) => {
      held = { started: Promise.withResolvers(), reply: Promise.withResolvers() };
      const wait = page.waitForRequest(
        (request) => new URL(request.url()).searchParams.get('before') === String(cursor),
      );
      await Promise.all([wait, findOlder.click()]);
      assert.equal(await held.started.promise, cursor);
      assert.ok(await findOlder.isDisabled());
      if (count !== undefined) held.reply.resolve(count);
    };
    const reading = await measure();
    await findPage(101, 50);
    await page.getByText('已加载 100 轮', { exact: true }).waitFor();
    await preserved('search-expanded', reading);
    assert.equal(await panel.locator('[data-message-id]').count(), 12);
    assert.equal(await input.inputValue(), '早期问题37');
    await screenshot('search-earlier');
    await findPage(51, -1);
    await page.getByText('合成翻页失败', { exact: true }).waitFor();
    assert.equal(await input.inputValue(), '早期问题37');
    await findPage(51, 20);
    await status.filter({ hasText: '1 条' }).waitFor();
    await findOlder.waitFor({ state: 'detached' });
    assert.equal(history.length - startingReads, 3);
    assert.ok(await focused(input));
    await input.press('Enter');
    const matched = panel.locator('[data-message-id="earlier-37"][data-find-hit="user"] .mine > p');
    await matched.waitFor();
    await settle();
    assert.equal(await matched.innerText(), '早期问题37');
    assert.ok(
      await matched.evaluate((p) => {
        const box = p.getBoundingClientRect(),
          view = p.closest('.pi-messages').getBoundingClientRect();
        return box.top >= view.top && box.bottom <= view.bottom;
      }),
    );
    await screenshot('search-found');
    await input.press('Escape');
    assert.ok(await focused(trigger));
    const searchPageReads = history.length - startingReads;
    await switchTo(conversations[1]);
    await switchTo(conversations[0]);
    await input.fill('早期问题37');
    const cancelledSearch = page.waitForEvent(
      'requestfailed',
      (req) => new URL(req.url()).searchParams.get('before') === '101',
    );
    await findPage(101);
    await switchTo(conversations[1]);
    held.reply.resolve(50);
    await cancelledSearch;
    await status.filter({ hasText: '暂无消息' }).waitFor();
    assert.equal(await input.inputValue(), '');
    assert.equal(await panel.locator('[data-message-id]').count(), 0);
    assert.deepEqual(errors, []);
    assert.deepEqual(actions, []);
    assert.deepEqual(external, []);
    results.push({
      width,
      height,
      paging: true,
      cancelled: true,
      searchPageReads,
      cancelledSearch: true,
      positions,
      errors,
      actions,
      external,
    });
    console.log(width, 'paging ok');
  }
  try {
    await page.goto(app.server);
    await enter();
    await panel.locator('[data-message-id="row-49"] .assistant-reply').waitFor();
    await panel.locator('.background-task-bar').waitFor({ state: 'hidden' });
    assert.equal(await panel.locator('[data-message-id]').count(), 12);
    if (stale) return await checkStaleHistory();
    if (paging) return await checkPagination();
    await screenshot('closed');
    const composer = panel.locator('.assistant-composer textarea');
    await composer.fill('未发送草稿');
    check = true;
    await trigger.press('Enter');
    assert.ok(await focused(input));
    await input.fill('不可命中');
    assert.equal(await status.innerText(), '无匹配');
    assert.ok(await button(page, '下一条匹配').isDisabled());
    await screenshot('none');
    await input.fill('相同文本');
    assert.match(await status.innerText(), /^3 条/);
    await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
    assert.equal(await panel.locator('[data-find-hit]').count(), 0);
    await input.press('Enter');
    await hit(41, 'user', '.mine > p');
    await input.press('Enter');
    await hit(41, 'assistant', '.assistant-reply');
    await input.press('ArrowDown');
    await hit(43, 'user', '.mine > p');
    await input.press('ArrowUp');
    await hit(41, 'assistant', '.assistant-reply');
    assert.ok(await focused(input));
    await screenshot('normal');
    if (phone) {
      await page.setViewportSize({ width, height: 320 });
      await page.locator('html[data-keyboard="open"]').waitFor();
      await input.press('ArrowDown');
      await hit(43, 'user', '.mine > p');
      await screenshot('keyboard');
      await input.press('ArrowUp');
      await hit(41, 'assistant', '.assistant-reply');
      await input.press('Escape');
      await page.locator('html[data-keyboard="closed"]').waitFor();
      await page.locator('.pi-find-trigger:focus').waitFor();
      await page.setViewportSize({ width, height });
      await trigger.click();
      await input.fill('相同文本');
      await input.press('Enter');
      await input.press('Enter');
    }
    await input.press('Shift+Enter');
    await hit(41, 'user', '.mine > p');
    await input.fill('第二段正文');
    await input.press('Enter');
    await hit(45, 'assistant', '.pi-timeline .assistant-reply:last-child');
    await input.fill('远处锚点');
    await input.press('Enter');
    await hit(42, 'assistant', '.assistant-reply');
    assert.ok(
      await panel.locator('[data-find-hit] .pi-markdown p').evaluate((p) => {
        const range = document.createRange(),
          start = p.textContent.indexOf('远处锚点');
        range.setStart(p.firstChild, start);
        range.setEnd(p.firstChild, start + 4);
        const line = range.getBoundingClientRect(),
          view = p.closest('.pi-messages').getBoundingClientRect();
        return line.top >= view.top && line.bottom <= view.bottom;
      }),
    );
    await input.fill('长中文'.repeat(180));
    assert.equal(await status.innerText(), '无匹配');
    await screenshot('long');
    await input.fill('仅早期');
    assert.equal(await panel.locator('[data-message-id]').count(), 12);
    await button(page, '下一条匹配').click();
    await hit(0, 'user', '.mine > p');
    await input.fill('只有旧消息');
    await button(page, '上一条匹配').click();
    await hit(1, 'assistant', '.assistant-reply');
    await screenshot('earlier');
    await input.press('Escape');
    assert.ok(await focused(trigger));
    assert.equal(await panel.locator('[data-find-hit]').count(), 0);
    await button(panel.locator('[data-message-id="row-1"]'), '复制 Agent 回复').click();
    assert.equal(await page.evaluate(() => window.copied), turns[1].output);
    await button(panel, '回到最新').click();
    await page.locator('.pi-jump-latest').waitFor({ state: 'hidden' });
    assert.equal(await composer.inputValue(), '未发送草稿');
    await trigger.click();
    await input.fill('仅早期');
    await input.press('Enter');
    await hit(0, 'user', '.mine > p');
    check = false;
    release.resolve();
    await panel.locator('[data-message-id="stream"] .assistant-reply').waitFor();
    await hit(0, 'user', '.mine > p');
    await input.fill('流式新增内容');
    assert.equal(await status.innerText(), '无匹配');
    delta.resolve();
    await status.filter({ hasText: '1 条' }).waitFor();
    assert.ok(await focused(input));
    assert.equal(await panel.locator('[data-find-hit]').count(), 0);
    await input.press('Enter');
    await panel
      .locator('[data-message-id="stream"][data-find-hit="assistant"] .assistant-reply')
      .waitFor();
    await input.press('Escape');
    assert.ok(await focused(trigger));
    assert.equal(await composer.inputValue(), '未发送草稿');
    await trigger.click();
    await input.fill('未持久化的查找内容');
    assert.ok(
      await page.evaluate(
        () =>
          ![...Object.values(localStorage), ...Object.values(sessionStorage)].some((s) =>
            s.includes('未持久化的查找内容'),
          ),
      ),
    );
    assert.deepEqual(requests, []);
    await switchTo(conversations[1]);
    await status.filter({ hasText: '暂无消息' }).waitFor();
    await screenshot('empty');
    await switchTo(conversations[2]);
    await page.getByText('合成历史读取失败', { exact: false }).first().waitFor();
    await screenshot('error');
    assert.equal(await panel.locator('.pi-welcome').count(), 0, 'failed history is not empty');
    assert.equal(await status.innerText(), '历史未取得');
    await button(page, '关闭消息查找').click();
    assert.ok(await focused(trigger));
    await composer.fill('恢复期间也要保留这份草稿');
    const send = button(panel, '发送给 Pi');
    assert.ok(await send.isDisabled());
    await composer.press('Enter');
    const retry = button(panel, '重试读取历史');
    await retry.click();
    await panel.getByText('成功恢复的原有消息', { exact: true }).waitFor();
    assert.equal(await composer.inputValue(), '恢复期间也要保留这份草稿');
    assert.equal(await retry.count(), 0);
    assert.equal(historyReads, 2);
    assert.ok(await send.isEnabled());
    await screenshot('history-restored');
    await switchTo(conversations[2]);
    assert.equal(historyReads, 2, 'reselecting a healthy conversation must not re-read it');
    await switchTo(conversations[1]);
    await page.evaluate(() => {
      window.historyClock = 65000;
    });
    await switchTo(conversations[2]);
    await retry.waitFor();
    assert.equal(historyReads, 3);
    await panel.getByText('成功恢复的原有消息', { exact: true }).waitFor();
    assert.equal(await composer.inputValue(), '恢复期间也要保留这份草稿');
    await screenshot('history-cached');
    const historyURL = app.server + '/api/pi/conversations/' + conversations[2].id;
    await button(page, '关闭消息查找').click();
    const started = page.waitForRequest(historyURL);
    const returned = page.waitForResponse(historyURL);
    await switchTo(conversations[2]);
    await started;
    await switchTo(conversations[1]);
    lateHistory.resolve();
    await returned;
    await status.filter({ hasText: '暂无消息' }).waitFor();
    assert.equal(historyReads, 4);
    assert.equal(await panel.getByText('迟到的历史').count(), 0);
    assert.equal(await composer.inputValue(), '');
    await button(page, '关闭消息查找').click();
    if (width === 390 || width === 1360) {
      await switchTo(conversations[0]);
      assert.equal(await composer.inputValue(), '未发送草稿');
      await input.fill('仅早期');
      await input.press('Enter');
      await hit(0, 'user', '.mine > p');
      if (phone)
        await page.locator('nav.mobile-bottom-nav').getByRole('button', { name: /^更多/ }).click();
      await page.locator('aside.sidebar .profile').click();
      await button(page, '退出登录').click();
      await page.locator('#account-server').fill(app.server);
      await page.locator('#account-username').fill('second');
      await page.locator('#account-password').fill('Synthetic-Only-2026');
      await page.locator('#account-password').press('Enter');
      await enter();
      if (!(await panel.getByText('第二账号消息').count())) await switchTo(conversations[0]);
      else await trigger.click();
      await panel.getByText('第二账号消息').waitFor();
      assert.equal(await composer.inputValue(), '');
      assert.equal(await input.inputValue(), '');
      assert.equal(await panel.locator('[data-find-hit]').count(), 0);
      await input.fill('仅早期');
      assert.equal(await status.innerText(), '无匹配');
      assert.ok(switched);
      await screenshot('switched');
    }
    assert.deepEqual(actions, []);
    assert.deepEqual(history, []);
    assert.deepEqual(external, []);
    assert.deepEqual(errors, []);
    results.push({
      width,
      height,
      requests,
      actions,
      history,
      external,
      errors,
      initial: 12,
      saved: turns.length,
      stream: true,
      switched,
      historyReads,
      metrics,
    });
    console.log(width, 'ok');
  } catch (error) {
    await screenshot('failure');
    console.error({ errors, requests, actions, history, external });
    throw error;
  } finally {
    lateHistory.resolve();
    held?.reply.resolve(null);
    release.resolve();
    delta.resolve();
    await context.close();
  }
}

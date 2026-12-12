// Sharing and text selection in a real browser: a simulated Android bridge hands text to the built
// app, which fills a new conversation and waits for the account to tap send.
// Isolated HTTP/SQLite with synthetic accounts; headless Chrome, not a physical phone.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { createApp } from '../../server/index.mjs';

const playwright = await import(process.env.ASTRAL_PLAYWRIGHT_MODULE || 'playwright-core');
const chromium = playwright.chromium ?? playwright.default.chromium;
const output = resolve(process.argv[2] || '/tmp/astral-share-entry-ui');
await mkdir(output, { recursive: true });
const root = await mkdtemp(join(tmpdir(), 'astral-share-entry-ui-'));
const sharedText =
  '星屿的安卓客户端准备加入分享入口。\n\n这份调研整理了 vivo 对通讯录、日历、剪贴板等权限的限制，结论是不依赖应用商店和高敏权限的能力可以先做。\n\n帮我看看这份内容，总结成三点。';
const selectedText =
  'vivo 从 Android 16 起把通讯录、日历、剪贴板列为禁止开放的权限，只能改用系统选择器。';
const noticeText = {
  share: '已带入分享的文字。发送后会交给服务器上的管家处理。',
  selection: '已带入选中的文字，写下你的问题后发送。发送后会交给服务器上的管家处理。',
  link: '已带入链接里的文字。发送后会交给服务器上的管家处理。',
};
const PAGE = '.assistant-layout:not(.preparing-workspace)';
const AREA = `${PAGE} .assistant-composer textarea`;
const NOTICE = `${PAGE} .composer-notice`;

// The simulated phone. Listeners follow the Android bridge: the callback is stored under an id
// and results arrive through window.Capacitor.fromNative.
const install = function install() {
  const others = {
    AppAppearance: { setTheme: {}, openNotificationSettings: {} },
    AstralMailLinks: { open: { opened: true } },
    AstralSpeech: { available: { available: false } },
    AppUpdates: { status: { state: 'idle', received: 0, total: 0 }, download: { ready: false }, install: { opened: true } },
    LocalNotifications: {
      checkPermissions: { display: 'prompt', sound: 'prompt' }, requestPermissions: { display: 'granted', sound: 'granted' },
      listChannels: { channels: [] }, getDeliveredNotifications: { notifications: [] }, createChannel: {}, schedule: { notifications: [] },
    },
    Geolocation: { requestPermissions: { location: 'prompt', coarseLocation: 'prompt' } },
  };
  // Listener methods carry their callback; the others answer through a promise.
  const header = (name, methods) => ({
    name,
    jsName: name,
    methods: ['addListener', 'removeListener', ...methods].map((m) => ({
      name: m,
      rtype: m === 'addListener' || m === 'removeListener' ? 'callback' : 'promise',
    })),
  });
  const callbacks = new Map(),
    entryCallbacks = [],
    calls = [];
  let next = 0;
  const fromNative = (result) => {
    const callback = callbacks.get(result.callbackId);
    if (callback) callback(result.result);
  };
  const nativeCallback = (plugin, method, options, callback) => {
    const id = String(++next);
    callbacks.set(id, callback);
    calls.push([plugin, method, 'callback', typeof callback]);
    if (plugin === 'AstralEntry' && method === 'addListener') {
      entryCallbacks.push(id);
      // What the system handed over before the app was running arrives once the app listens.
      const kept = (window.__entryKept || []).splice(0);
      setTimeout(
        () => kept.forEach((event) => fromNative({ callbackId: id, success: true, result: event })),
        0,
      );
    }
    return Promise.resolve(id);
  };
  const nativePromise = (plugin, method, options, callback) => {
    calls.push([plugin, method, 'promise', typeof callback]);
    if (method === 'addListener' || method === 'removeListener') return Promise.resolve('callback-1');
    const answer = others[plugin]?.[method];
    return answer === undefined ? Promise.resolve({}) : Promise.resolve(structuredClone(answer));
  };
  window.androidBridge = {};
  window.Capacitor = {
    PluginHeaders: [
      header('AstralEntry', []),
      ...Object.entries(others).map(([name, methods]) => header(name, Object.keys(methods))),
    ],
    nativePromise,
    nativeCallback,
    fromNative,
  };
  window.shareBridge = {
    calls,
    emit: (event) => {
      if (!entryCallbacks.length) throw new Error('the app is not listening for entries');
      for (const id of [...entryCallbacks])
        fromNative({ callbackId: id, success: true, result: structuredClone(event) });
    },
  };
};
// Signs the page in as `account` and installs the simulated phone. A script injected into the page
// carries no variables from this file, so both functions travel as source text.
const enter = function enter({ account, theme, kept, install }) {
  if (account && location.origin === account.server)
    sessionStorage.setItem('astral.account', JSON.stringify(account));
  localStorage.setItem('astral.appearance', theme);
  localStorage.setItem('astral.appearanceMode', theme);
  window.__entryKept = kept || [];
  const style = document.createElement('style');
  style.textContent = '.pet-overlay{display:none!important}';
  document.addEventListener('DOMContentLoaded', () => document.head.appendChild(style));
  (0, eval)(`(${install})`)();
};

let app, browser;
const results = [];
try {
  const admin = 'share-ui-isolated-admin-' + randomUUID();
  app = await createApp({
    token: admin,
    dataDir: root,
    startBriefings: false,
    notifications: { start: false },
    piConfig: {
      url: 'http://fixture-pi',
      token: 'fixture',
      // A synthetic model: it answers with a fixed text and uses no tool.
      fetch: async (url) => {
        const path = new URL(url).pathname;
        if (path === '/health') return Response.json({ ready: true, streaming: true });
        if (path === '/sessions/context')
          return Response.json({ model: 'fixture-model', contextWindow: 200000 });
        if (path === '/schedules/pending') return Response.json({ runs: [] });
        if (path === '/projects') return Response.json({ projects: [] });
        if (path === '/run/stream')
          return new Response(
            JSON.stringify({ type: 'done', output: '合成验收回复：固定的回答内容。', tools: [] }) + '\n',
            { headers: { 'Content-Type': 'application/x-ndjson' } },
          );
        if (path === '/cancel') return Response.json({ ok: true });
        return Response.json({ ok: true });
      },
    },
  });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const server = 'http://127.0.0.1:' + app.server.address().port;
  async function req(path, token, input, method) {
    const res = await fetch(server + '/api' + path, {
      method: method || (input ? 'POST' : 'GET'),
      headers: {
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(input ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(input ? { body: JSON.stringify(input) } : {}),
    });
    const json = await res.json();
    assert.ok(res.ok, JSON.stringify({ path, code: res.status, json }));
    return json;
  }
  const password = randomUUID();
  const owner = await req('/auth/bootstrap', admin, {
    username: 'shareui',
    displayName: '隔离演示',
    password,
    adminToken: admin,
  });
  const draftConversation = randomUUID();
  await req('/pi/conversations', owner.token, { id: draftConversation, projectId: null, access: 'read' });
  await req('/pi/conversations/' + draftConversation, owner.token, { title: '草稿验收对话' }, 'PATCH');
  // A second account starts without any conversation.
  const invite = await req('/auth/invitations', owner.token, {});
  const fresh = await req('/auth/register', '', {
    username: 'sharefresh',
    displayName: '新账号',
    password,
    invite: invite.code,
  });
  const listed = async (token) =>
    (await req('/assistant/conversations?targets=deferred', token)).conversations;
  assert.equal((await listed(fresh.token)).length, 0, 'the fresh account has no conversation');

  browser = await chromium.launch({
    executablePath: process.env.ASTRAL_CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true,
  });
  const enterPage = (context_, { account, theme, kept }) =>
    context_.addInitScript(
      ({ account, theme, kept, install, source }) =>
        (0, eval)(`(${source})`)({ account, theme, kept, install }),
      { account, theme, kept, install: install.toString(), source: enter.toString() },
    );
  const read = (page) =>
    page.evaluate(
      ([page_, area_]) => {
        const area = document.querySelector(area_);
        const notice = document.querySelector(page_ + ' .composer-notice');
        return {
          heading: document.querySelector('.chat-heading h1')?.textContent || '',
          preparing: !!document.querySelector('.preparing-workspace'),
          value: area?.value ?? null,
          focused: document.activeElement === area,
          notice: notice?.querySelector('.composer-notice-copy > p')?.textContent || '',
          more: notice?.querySelector('.composer-notice-more')?.textContent || '',
          toast: [...document.querySelectorAll('.toast')].map((t) => t.textContent).join('|'),
          error: [...document.querySelectorAll('.error[role="alert"]')].map((e) => e.textContent).join('|'),
          empty: document.body.innerText.includes('今天想一起完成什么？'),
          overflow: document.documentElement.scrollWidth > innerWidth,
        };
      },
      [PAGE, AREA],
    );
  const waitNotice = (page, text) =>
    page.waitForFunction(
      ([selector, expected]) =>
        document.querySelector(selector)?.querySelector('.composer-notice-copy > p')?.textContent ===
        expected,
      [NOTICE, text],
    );
  const open = (page, id) =>
    page.evaluate(
      (conversationId) =>
        window.dispatchEvent(new CustomEvent('astral-open-pi', { detail: { conversationId } })),
      id,
    );
  const waitHeading = (page, title) =>
    page.waitForFunction(
      (expected) => document.querySelector('.chat-heading h1')?.textContent === expected,
      title,
    );
  const emit = (page, event) => page.evaluate((value) => window.shareBridge.emit(value), event);
  // Colours and positions as drawn, for the contrast and layout checks.
  const paint = (page, selector = NOTICE) =>
    page.evaluate((selector_) => {
      const notice = document.querySelector(selector_);
      if (!notice) return null;
      // Browsers report mixed colours as color(srgb …) with values from 0 to 1.
      const channels = (color) => {
        const mixed = color.match(/^color\(srgb ([\d.]+) ([\d.]+) ([\d.]+)(?: \/ ([\d.]+))?\)/);
        if (mixed) return [...mixed.slice(1, 4).map((v) => Number(v) * 255), Number(mixed[4] ?? 1)];
        const plain = color.match(/^rgba?\(([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[\s,/]+([\d.]+))?\)/);
        return [...plain.slice(1, 4).map(Number), Number(plain[4] ?? 1)];
      };
      const luminance = (color) => {
        const [r, g, b] = channels(color);
        const channel = (v) => {
          const s = v / 255;
          return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        };
        return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
      };
      const ratio = (a, b) => {
        const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
        return (high + 0.05) / (low + 0.05);
      };
      const card = notice.parentElement.querySelector('.assistant-composer');
      const box = (element) => {
        const r = element.getBoundingClientRect();
        return { left: r.left, right: r.right, height: r.height, top: r.top, bottom: r.bottom };
      };
      const background = getComputedStyle(notice).backgroundColor;
      const clear = notice.querySelector('.composer-notice-clear');
      const more = notice.querySelector('.composer-notice-more');
      return {
        opaque: channels(background)[3] === 1,
        text: ratio(getComputedStyle(notice.querySelector('.composer-notice-copy > p')).color, background),
        more: more ? ratio(getComputedStyle(more).color, background) : null,
        action: ratio(getComputedStyle(clear).color, background),
        icon: ratio(getComputedStyle(notice.querySelector('.composer-notice-icon')).color, background),
        clearHeight: box(clear).height,
        aligned: Math.abs(box(notice).left - box(card).left) <= 1 && Math.abs(box(notice).right - box(card).right) <= 1,
        gap: box(card).top - box(notice).bottom,
        onScreen: box(notice).top >= 0 && box(clear).bottom <= innerHeight,
      };
    }, selector);

  for (const width of [375, 320])
    for (const theme of ['light', 'dark']) {
      const context = await browser.newContext({
        viewport: { width, height: 780 },
        timezoneId: 'Asia/Shanghai',
        colorScheme: theme,
        deviceScaleFactor: 2,
      });
      const kept = [{ draft: { source: 'share', text: sharedText } }];
      await enterPage(context, { account: { ...owner, server }, theme, kept });
      const page = await context.newPage();
      page.setDefaultTimeout(20000);
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      const checks = [];
      const shot = (name) => page.screenshot({ path: join(output, `${name}-${width}-${theme}.png`) });

      // 1. A cold start: the system handed text over before the app was running.
      const before = await listed(owner.token);
      await page.goto(server + '/');
      await page.locator(AREA).waitFor();
      await waitNotice(page, noticeText.share);
      let state = await read(page);
      assert.equal(state.value, sharedText);
      assert.equal(await page.locator('.pi-suggestions button').count(), 0);
      assert.equal(state.notice, noticeText.share);
      assert.equal(state.more, '');
      assert.equal(state.heading, '新对话');
      assert.ok(state.empty, 'the new conversation is empty');
      assert.ok(!state.focused, 'the composer is not focused, so the keyboard stays hidden');
      assert.ok(!state.overflow, 'no horizontal overflow');
      const drawn = await paint(page);
      assert.ok(drawn, 'the notice is drawn');
      assert.ok(drawn.opaque, 'the notice has its own opaque background');
      assert.ok(drawn.text >= 4.5, `text contrast ${drawn.text}`);
      assert.ok(drawn.action >= 4.5, `clear contrast ${drawn.action}`);
      assert.ok(drawn.icon >= 3, `icon contrast ${drawn.icon}`);
      assert.ok(drawn.clearHeight >= 36, `clear height ${drawn.clearHeight}`);
      assert.ok(drawn.aligned, 'the notice lines up with the composer card');
      assert.ok(drawn.gap >= 8 && drawn.gap <= 12, `gap ${drawn.gap}`);
      assert.ok(drawn.onScreen, 'the notice is on screen');
      await shot('share');
      checks.push('cold-start-share');
      const created = (await listed(owner.token)).filter(
        (c) => !before.some((b) => b.id === c.id),
      );
      assert.equal(created.length, 1, 'the conversation was created on the server');

      // 2. The text can be edited before sending.
      await page.locator(AREA).fill(sharedText + '\n补充一句');
      state = await read(page);
      assert.equal(state.value, sharedText + '\n补充一句');
      assert.equal(state.notice, noticeText.share);
      checks.push('editable');

      // 3. 清空 removes the text and the notice.
      await page.locator(NOTICE + ' .composer-notice-clear').click();
      state = await read(page);
      assert.equal(state.value, '');
      assert.equal(state.notice, '');
      checks.push('clear');

      // 4. A text selection arrives while the app is open.
      await emit(page, { draft: { source: 'selection', text: selectedText } });
      await waitNotice(page, noticeText.selection);
      state = await read(page);
      assert.equal(state.value, '> ' + selectedText + '\n\n');
      assert.equal(state.notice, noticeText.selection);
      assert.ok(!state.focused);
      await shot('selection');
      checks.push('selection');

      // 5. A link brings its text in as a link.
      const beforeLink = await listed(owner.token);
      await emit(page, { url: 'astralhub://draft?text=' + encodeURIComponent('链接带来的文字') });
      await waitNotice(page, noticeText.link);
      const linked = (await listed(owner.token)).filter((c) => !beforeLink.some((b) => b.id === c.id));
      assert.equal(linked.length, 1);
      const linkId = linked[0].active.nativeId;
      state = await read(page);
      assert.equal(state.value, '链接带来的文字');
      assert.equal(state.notice, noticeText.link);
      checks.push('link');

      // 6. and 7. Blank and unsupported shares only say so; nothing else moves.
      await emit(page, { draft: { source: 'share', text: ' \n\t' } });
      await page.locator('.toast').waitFor();
      state = await read(page);
      assert.equal(state.toast, '分享的内容是空白的，没有带入。');
      assert.equal(state.value, '链接带来的文字');
      assert.equal(state.notice, noticeText.link);
      await page.locator('.toast button').click();
      await emit(page, { draft: { source: 'share', unsupported: true } });
      await page.locator('.toast').waitFor();
      state = await read(page);
      assert.equal(state.toast, '只能带入文字，这次分享的内容不支持。');
      assert.equal(state.value, '链接带来的文字');
      // The toast fades in; let it finish before the picture is taken.
      await page.waitForTimeout(600);
      await shot('unsupported');
      await page.locator('.toast button').click();
      checks.push('blank-and-unsupported');

      const editedLink = '还没有发送的链接草稿';
      await page.locator(AREA).fill(editedLink);
      const beforeNewShare = await listed(owner.token);
      await emit(page, { draft: { source: 'share', text: '再次分享的文字' } });
      await waitNotice(page, noticeText.share);
      assert.equal((await read(page)).value, '再次分享的文字');
      const newShare = (await listed(owner.token)).filter((c) => !beforeNewShare.some((b) => b.id === c.id));
      assert.equal(newShare.length, 1);
      for (let i = 0; i < 3; i++) {
        await open(page, linkId);
        await page.waitForFunction(([selector, text]) => document.querySelector(selector)?.value === text, [AREA, editedLink]);
        state = await read(page);
        assert.equal(state.value, editedLink);
        assert.equal(state.notice, noticeText.link);
        await open(page, newShare[0].active.nativeId);
        await waitNotice(page, noticeText.share);
      }
      checks.push('edited-link-notice-kept');

      // 8. Text longer than the composer is cut and says so.
      const unit = sharedText.replace(/\s+/g, ''),
        long = unit.repeat(Math.ceil(30000 / unit.length)).slice(0, 30000);
      await emit(page, { draft: { source: 'share', text: long } });
      await page.waitForFunction((selector) => document.querySelector(selector)?.value.length === 8000, AREA);
      state = await read(page);
      assert.equal(state.notice, noticeText.share);
      assert.equal(state.value.length, 8000);
      assert.equal(state.value, long.slice(0, 8000));
      assert.equal(state.more, '内容较长，只带入了前 8000 字。');
      assert.ok(!state.overflow);
      const scroll = await page.evaluate((selector) => {
        const area = document.querySelector(selector);
        return { inner: area.scrollHeight > area.clientHeight, height: area.getBoundingClientRect().height };
      }, AREA);
      assert.ok(scroll.inner, 'long text scrolls inside the text area');
      const longPaint = await paint(page);
      assert.ok(longPaint.more >= 4.5, `more contrast ${longPaint.more}`);
      assert.ok(longPaint.onScreen && longPaint.clearHeight >= 36);
      await shot('long');
      checks.push('long-text');

      // 9. The conversation left behind keeps its unsent text, and so does the shared one.
      await open(page, draftConversation);
      await waitHeading(page, '草稿验收对话');
      await page.locator(AREA).fill('还没有发送的草稿');
      const beforeSecond = await listed(owner.token);
      await emit(page, { draft: { source: 'share', text: '第二次分享的文字' } });
      await waitNotice(page, noticeText.share);
      state = await read(page);
      assert.equal(state.value, '第二次分享的文字');
      assert.equal(state.heading, '新对话');
      const second = (await listed(owner.token)).filter((c) => !beforeSecond.some((b) => b.id === c.id));
      assert.equal(second.length, 1, 'the shared conversation is listed on the server');
      await open(page, draftConversation);
      await waitHeading(page, '草稿验收对话');
      state = await read(page);
      assert.equal(state.value, '还没有发送的草稿');
      assert.equal(state.notice, '');
      await open(page, second[0].active.nativeId);
      await waitNotice(page, noticeText.share);
      state = await read(page);
      assert.equal(state.value, '第二次分享的文字');
      assert.equal(state.notice, noticeText.share);
      checks.push('draft-kept');

      const bottom = page.locator('nav.mobile-bottom-nav');
      const mobile = await bottom.isVisible();
      const mainNav = mobile ? bottom : page.locator('aside.sidebar nav[aria-label="主导航"]');
      await mainNav.getByRole('button', { name: /^工作台/ }).click();
      await page.getByRole('region', { name: '项目进度' }).waitFor();
      await mainNav.getByRole('button', { name: mobile ? /^助手$/ : /^智能助手/ }).click();
      await waitNotice(page, noticeText.share);
      state = await read(page);
      assert.equal(state.value, '第二次分享的文字');
      assert.equal(state.notice, noticeText.share);
      checks.push('share-draft-after-workbench');

      // 10. When the message cannot be saved for sending, the text and the notice stay.
      await page.evaluate(() => {
        const original = Storage.prototype.setItem;
        window.__restoreStorage = () => {
          Storage.prototype.setItem = original;
        };
        Storage.prototype.setItem = function (key, value) {
          if (this === sessionStorage) throw new DOMException('设备存储空间不足', 'QuotaExceededError');
          return original.call(this, key, value);
        };
      });
      await page.locator(`${PAGE} .assistant-composer button[aria-label^="发送"]`).click();
      await page.waitForFunction(() => document.querySelector('.error[role="alert"]'));
      state = await read(page);
      assert.equal(state.value, '第二次分享的文字');
      assert.equal(state.notice, noticeText.share);
      assert.ok(state.error, 'the reason is shown');
      await page.evaluate(() => window.__restoreStorage());
      await shot('send-failed');
      checks.push('send-failed');

      // 11. Sending hands exactly the prefilled text to the server, then the notice is gone.
      await page.locator(`${PAGE} .assistant-composer button[aria-label^="发送"]`).click();
      await page.waitForFunction((selector) => {
        const notice = document.querySelector(selector);
        return !notice && document.querySelector('.error[role="alert"]') === null;
      }, NOTICE);
      state = await read(page);
      assert.equal(state.value, '');
      assert.equal(state.notice, '');
      let task = null;
      for (let i = 0; i < 40 && !task; i++) {
        const { tasks } = await req('/pi/tasks', owner.token);
        task = (tasks || []).find((t) => t.conversationId === second[0].active.nativeId);
        if (!task) await new Promise((r) => setTimeout(r, 250));
      }
      assert.equal(task?.input, '第二次分享的文字');
      await open(page, draftConversation);
      await waitHeading(page, '草稿验收对话');
      await open(page, task.conversationId);
      // The first sent message can also become the conversation title.
      const sentMessage = page.locator(
        `${PAGE} [data-assistance-source="server:${task.conversationId}"] .message.mine > p`,
      ).filter({ hasText: task.input });
      await sentMessage.waitFor();
      assert.equal(await sentMessage.textContent(), task.input);
      state = await read(page);
      assert.equal(state.notice, '', 'a sent text no longer shows the notice');
      checks.push('sent');

      // 12. While the conversation is being created, the text and its notice are already visible.
      await page.route('**/api/assistant/conversations', async (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        await new Promise((r) => setTimeout(r, 1800));
        await route.continue();
      });
      await emit(page, { draft: { source: 'share', text: '连接较慢时的分享' } });
      await page.locator('.preparing-workspace .composer-notice').waitFor();
      const preparing = await page.evaluate(() => ({
        value: document.querySelector('.preparing-workspace textarea')?.value,
        notice: document.querySelector('.preparing-workspace .composer-notice-copy > p')?.textContent,
        overflow: document.documentElement.scrollWidth > innerWidth,
      }));
      assert.deepEqual(preparing, {
        value: '连接较慢时的分享',
        notice: noticeText.share,
        overflow: false,
      });
      const preparingPaint = await paint(page, '.preparing-workspace .composer-notice');
      assert.ok(preparingPaint.text >= 4.5 && preparingPaint.clearHeight >= 36 && preparingPaint.onScreen);
      await shot('preparing');
      await page.locator('.preparing-workspace').waitFor({ state: 'detached' });
      await waitNotice(page, noticeText.share);
      await page.unroute('**/api/assistant/conversations');
      state = await read(page);
      assert.equal(state.value, '连接较慢时的分享');
      assert.equal(state.heading, '新对话');
      checks.push('notice-while-preparing');

      // 13. When this device cannot record the new conversation, the text still fills one.
      await page.evaluate(() => {
        const original = Storage.prototype.setItem;
        window.__restoreJournal = () => {
          Storage.prototype.setItem = original;
        };
        Storage.prototype.setItem = function (key, value) {
          if (this === localStorage && String(key).endsWith(':preparations'))
            throw new DOMException('存储空间不足', 'QuotaExceededError');
          return original.call(this, key, value);
        };
      });
      const beforeLocal = await listed(owner.token);
      await emit(page, { draft: { source: 'selection', text: '无法记录时的划词' } });
      await waitNotice(page, noticeText.selection);
      state = await read(page);
      assert.equal(state.value, '> 无法记录时的划词\n\n');
      assert.equal(state.notice, noticeText.selection);
      assert.equal(
        (await listed(owner.token)).length,
        beforeLocal.length,
        'no conversation was created on the server',
      );
      await page.evaluate(() => window.__restoreJournal());
      checks.push('local-conversation-when-recording-fails');

      assert.deepEqual(errors, []);
      results.push({ width, theme, checks, contrast: drawn, errors, overflow: false });
      await context.close();
    }

  // 13. Signed out: the sign-in page says what is waiting, and logging in brings the text in.
  // The same new account signs in twice, once per width and theme.
  let signedIn = 0;
  for (const [width, theme] of [[375, 'light'], [320, 'dark']]) {
    const context = await browser.newContext({
      viewport: { width, height: 780 },
      timezoneId: 'Asia/Shanghai',
      colorScheme: theme,
      deviceScaleFactor: 2,
    });
    await enterPage(context, {
      account: null,
      theme,
      kept: [{ draft: { source: 'share', text: sharedText } }],
    });
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(server + '/');
    await page.locator('.account-login-hint').waitFor();
    const hint = await page.locator('.account-login-hint').textContent();
    assert.equal(hint, '登录后会把分享的文字带入新对话。');
    const laidOut = await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth > innerWidth,
      composer: !!document.querySelector('.assistant-composer'),
    }));
    assert.deepEqual(laidOut, { overflow: false, composer: false });
    // The page fades in; let it finish before the picture is taken.
    await page.waitForTimeout(900);
    await page.screenshot({ path: join(output, `signed-out-${width}-${theme}.png`) });
    await page.fill('#account-server', server);
    await page.fill('#account-username', 'sharefresh');
    await page.fill('#account-password', password);
    await page.locator('.account-form button.primary').click();
    await waitNotice(page, noticeText.share);
    const state = await read(page);
    assert.equal(state.value, sharedText);
    assert.equal(state.heading, '新对话');
    assert.ok(state.empty && !state.focused && !state.overflow);
    assert.equal(await page.locator('.account-login-hint').count(), 0);
    await page.waitForTimeout(900);
    await page.screenshot({ path: join(output, `signed-in-${width}-${theme}.png`) });
    // Each sign-in added exactly the one conversation that received the text.
    signedIn += 1;
    assert.equal((await listed(fresh.token)).length, signedIn);
    assert.deepEqual(errors, []);
    results.push({ width, theme, checks: ['signed-out-hint', 'signed-in-prefill'], errors, overflow: false });
    await context.close();
  }

  // The inbox shares the composer entry, but neither saving nor selection submits anything.
  const captureContext = await browser.newContext({ viewport: { width: 320, height: 760 } });
  await enterPage(captureContext, { account: { ...owner, server }, theme: 'dark' });
  const capturePage = await captureContext.newPage();
  capturePage.setDefaultTimeout(12000);
  const captureErrors = [];
  capturePage.on('pageerror', (error) => captureErrors.push(error.message));
  const projectId = randomUUID();
  const projectWrites = [];
  await capturePage.route('**/api/assistant/project-progress**', async (route) => {
    assert.equal(route.request().headers().authorization, 'Bearer ' + owner.token);
    if (route.request().method() === 'GET')
      return route.fulfill({ json: { projects: [{ id: projectId, name: '合成项目' }] } });
    projectWrites.push(route.request().postDataJSON());
    const item = { ...projectWrites[0], id: randomUUID() };
    if (projectWrites.length === 1) item.projectId = randomUUID();
    if (projectWrites.length === 2) item.captureId = randomUUID();
    return route.fulfill({ json: { item } });
  });
  const reminderWrites = [];
  await capturePage.route('**/api/superagent/agenda', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    reminderWrites.push(route.request().postDataJSON());
    if (reminderWrites.length === 3) {
      const res = await route.fetch();
      assert.ok(res.ok());
      const { item } = await res.json();
      await req('/superagent/agenda/' + item.id, owner.token, { revision: item.revision }, 'DELETE');
      return route.fulfill({ json: { item: { ...item, id: randomUUID() } } });
    }
    if (reminderWrites.length > 1) return route.continue();
    const committed = await route.fetch();
    assert.ok(committed.ok(), 'the first request reached the real isolated agenda server');
    await route.abort('failed');
  });
  await capturePage.route('**/api/pi/conversations/' + draftConversation + '*', async (route) => {
    if (route.request().method() !== 'GET' ||
        new URL(route.request().url()).pathname !== '/api/pi/conversations/' + draftConversation)
      return route.continue();
    const response = await route.fetch();
    const body = await response.json();
    const turn = { id: randomUUID(), seq: 1, createdAt: new Date().toISOString(),
      input: '合成问题', output: '分享抵达时正在摘录的 Pi 回复' };
    await route.fulfill({ response, json: { ...body, turns: [turn] } });
  });
  await capturePage.goto(server + '/');
  // Draft preparation and its underlying conversation briefly render separate
  // shell headers. Select the actionable header after that transition.
  const captureOpen = capturePage.locator('button.capture-inbox-trigger:visible');
  const captureDialog = capturePage.getByRole('dialog', { name: '待整理' });
  const captureClose = () => captureDialog.getByRole('button', { name: '关闭待整理' }).click();
  await captureOpen.click();
  await captureDialog.getByText('本机暂无待整理内容', { exact: false }).waitFor();
  await captureClose();
  const deliveryId = randomUUID();
  const raw = ' https://example.invalid/raw\r\n待整理正文 ';
  const event = { deliveryId, draft: { source: 'share', text: raw } };
  await capturePage.locator('nav.mobile-bottom-nav').getByRole('button', { name: '助手', exact: true }).click();
  await capturePage.locator(AREA).waitFor();
  await open(capturePage, draftConversation);
  await waitHeading(capturePage, '草稿验收对话');
  await capturePage.getByRole('button', { name: '将回复保存到待整理' }).click();
  const excerpt = captureDialog.getByRole('textbox', { name: 'Pi 回复摘录' });
  await excerpt.fill('独立摘录，取消后不能落盘');
  await emit(capturePage, event);
  await waitNotice(capturePage, noticeText.share);
  assert.equal(await excerpt.inputValue(), '独立摘录，取消后不能落盘');
  assert.equal(await captureDialog.getByRole('button', { name: /待保存/ }).count(), 0);
  await captureDialog.getByRole('button', { name: '取消' }).click();
  await captureDialog.waitFor({ state: 'hidden' });
  assert.equal((await read(capturePage)).value, raw.replace('\r\n', '\n'));
  await captureOpen.click();
  assert.equal(await captureDialog.locator('article').count(), 0);
  assert.equal(await captureDialog.locator('.capture-inbox-text').textContent(), raw);
  await captureDialog.getByRole('button', { name: '保存到待整理' }).click();
  await captureDialog.getByText('已保存到本机待整理。').waitFor();
  assert.deepEqual(projectWrites, []);
  assert.deepEqual(reminderWrites, []);
  await captureClose();
  await emit(capturePage, event);
  await captureOpen.click();
  assert.equal(await captureDialog.getByRole('button', { name: '保存到待整理' }).count(), 0);
  let captureRow = captureDialog.locator('article').first();
  await captureRow.getByRole('button', { name: '写入项目', exact: true }).click();
  await captureRow.getByLabel('目标项目').selectOption(projectId);
  assert.deepEqual(projectWrites, []);
  await captureRow.getByRole('button', { name: '确认写入项目' }).click();
  for (const count of [1, 2]) {
    await captureDialog.getByText(/服务器回执与原请求不匹配/).waitFor();
    await captureRow.getByRole('button', { name: '重试原请求' }).waitFor();
    assert.equal(projectWrites.length, count);
    assert.equal(await captureRow.getByText('已写入项目', { exact: true }).count(), 0);
    await captureRow.getByRole('button', { name: '重试原请求' }).click();
  }
  await captureRow.getByText('已写入项目', { exact: true }).waitFor();
  assert.equal(projectWrites.length, 3);
  assert.deepEqual(projectWrites[1], projectWrites[0]);
  assert.deepEqual(projectWrites[2], projectWrites[0]);
  assert.equal(projectWrites[0].captureId, deliveryId);
  assert.equal(projectWrites[0].text, raw);
  const reminderId = randomUUID();
  await emit(capturePage, { ...event, deliveryId: reminderId });
  // Another share may replace the assistant header while the inbox is open.
  // The account-scoped dialog stays open and receives that independent delivery.
  await captureDialog.getByRole('button', { name: '保存到待整理' }).click();
  await captureDialog.locator('article').nth(1).waitFor();
  captureRow = captureDialog.locator('article').first();
  await captureRow.getByRole('button', { name: '转成提醒' }).click();
  await captureRow.getByLabel('日期').fill('2099-12-09');
  await captureRow.getByLabel('时间').fill('16:30');
  await captureRow.getByRole('button', { name: '确认创建提醒' }).click();
  await captureDialog.getByText('无法连接服务器', { exact: false }).waitFor();
  await capturePage.reload();
  await captureOpen.click();
  await captureDialog.getByRole('button', { name: '重试原请求' }).click();
  await captureDialog.locator('article').first().getByText('已创建日程提醒').waitFor();
  assert.equal(reminderWrites.length, 2);
  assert.deepEqual(reminderWrites[1], reminderWrites[0]);
  assert.equal(reminderWrites[0].id, reminderId);
  const agendaRows = (await req('/superagent/agenda', owner.token)).items;
  const committedRows = agendaRows.filter((item) => item.id === reminderId);
  assert.equal(committedRows.length, 1);
  assert.equal(committedRows[0].date, '2099-12-09');
  assert.equal(committedRows[0].time, '16:30');
  assert.equal(committedRows[0].notes, raw.trim());
  assert.equal(
    (await req('/superagent/agenda', fresh.token)).items.some((item) => item.id === reminderId),
    false,
  );
  assert.equal(
    await capturePage.evaluate(() => document.documentElement.scrollWidth > innerWidth),
    false,
  );
  assert.deepEqual(captureErrors, []);
  await capturePage.screenshot({ path: join(output, 'capture-inbox-320-dark.png') });
  const archivedId = randomUUID();
  await emit(capturePage, { ...event, deliveryId: archivedId });
  await captureDialog.getByRole('button', { name: '保存到待整理' }).click();
  await captureDialog.locator('article').nth(2).waitFor();
  await captureRow.getByRole('button', { name: '转成提醒' }).click();
  await captureRow.getByLabel('日期').fill('2099-12-10');
  await captureRow.getByLabel('时间').fill('16:40');
  await captureRow.getByRole('button', { name: '确认创建提醒' }).click();
  await captureDialog.getByText(/服务器回执与原请求不匹配/).waitFor();
  assert.equal(await captureRow.getByText('已创建日程提醒').count(), 0);
  await captureRow.getByRole('button', { name: '重试原请求' }).click();
  await captureRow.getByText('原日程已归档', { exact: true }).waitFor();
  assert.equal(reminderWrites.length, 4);
  assert.deepEqual(reminderWrites[2], reminderWrites[3]);
  assert.equal(reminderWrites[2].id, archivedId);
  assert.equal((await req('/superagent/agenda', owner.token)).items.some((item) => item.id === archivedId), false);
  await capturePage.reload();
  await captureOpen.click();
  await captureRow.getByText('原日程已归档', { exact: true }).waitFor();
  await capturePage.screenshot({ path: join(output, 'archived-receipt-320.png') });
  await captureRow.getByRole('button', { name: '从本机移除' }).click();
  await captureRow.getByRole('button', { name: '确认移除' }).click();
  await captureDialog.getByText('已从本机移除。').waitFor();
  assert.equal(await captureDialog.locator('article').count(), 2);
  assert.deepEqual(captureErrors, []);
  const storageState = await captureContext.storageState();
  await captureContext.close();

  const otherCaptureContext = await browser.newContext({
    viewport: { width: 320, height: 760 },
    storageState,
  });
  await enterPage(otherCaptureContext, { account: { ...fresh, server }, theme: 'dark', kept: [event] });
  const otherCapturePage = await otherCaptureContext.newPage();
  await otherCapturePage.goto(server + '/');
  await otherCapturePage.getByRole('button', { name: '待整理', exact: true }).click();
  const otherCaptureDialog = otherCapturePage.getByRole('dialog', { name: '待整理' });
  await otherCaptureDialog.getByText('本机暂无待整理内容', { exact: false }).waitFor();
  assert.equal(await otherCaptureDialog.getByRole('button', { name: '保存到待整理' }).count(), 0);
  await otherCaptureContext.close();
  results.push({
    width: 320,
    theme: 'dark',
    checks: [
      'capture-entry',
      'pi-preview-during-android-share',
      'capture-local-save',
      'capture-deduplication',
      'capture-project-contract',
      'capture-real-agenda-lost-response',
      'capture-mismatched-project-and-reminder-receipts',
      'capture-archived-reminder-reconciliation',
      'capture-account-isolation',
    ],
    errors: captureErrors,
    overflow: false,
  });

  await writeFile(
    join(output, 'results.json'),
    JSON.stringify(
      {
        execution:
          'isolated HTTP/SQLite with synthetic accounts; headless Chrome with a simulated Android bridge, not a physical phone',
        results,
      },
      null,
      2,
    ) + '\n',
  );
  console.log(JSON.stringify(results.map((r) => ({ ...r, contrast: undefined }))));
} finally {
  await browser?.close();
  if (app) {
    app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
  }
  await rm(root, { recursive: true, force: true });
}

// npm run build && node scripts/verification/explore-question-drafts-browser.mjs <output-dir>
// Real App shell with the in-memory full demo. Playwright fulfills static files locally.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, sep } from 'node:path';
import { chromePath, loadChromium } from './offline-app.mjs';

const output = resolve(process.argv[2] || tmpdir() + '/astral-question-drafts');
const dist = resolve('dist');
const origin = 'http://127.0.0.1:4180';
const alternate = 'http://localhost:4180';
const marker = '仅供合成草稿验收';
await mkdir(output, { recursive: true });

// Observe the demo's in-memory fetch and storage, without recording prompts or credentials.
function observeDemo(marker) {
  const probe = (window.probe = { writes: 0, chats: 0, leaked: false, aborted: false });
  for (const storage of [localStorage, sessionStorage]) {
    const set = storage.setItem.bind(storage);
    storage.setItem = (key, value) => {
      if ((key + value).includes(marker)) probe.leaked = true;
      set(key, value);
    };
  }
  const demo = window.fetch;
  let lastKey;
  window.fetch = async (input, init) => {
    const { pathname, origin } = new URL(
      input instanceof Request ? input.url : input,
      location.href,
    );
    const method = init?.method || input.method || 'GET';
    if (pathname.startsWith('/api/explore') && method !== 'GET') probe.writes++;
    if (pathname === '/api/explore/chat') {
      probe.chats++;
      const key = new Headers(init.headers).get('Idempotency-Key');
      probe.sameKey = !!key && lastKey === key;
      lastKey = key;
      probe.custom = !!JSON.parse(init.body).byok;
      if (probe.send === 'revoked') return Response.json({}, { status: 401 });
      if (probe.send === 'failure')
        return Response.json({ error: '模拟响应未确认' }, { status: 503 });
      if (probe.send === 'pending') {
        await new Promise((resolve, reject) => {
          probe.release = resolve;
          init.signal.addEventListener(
            'abort',
            () => {
              probe.aborted = true;
              reject(init.signal.reason);
            },
            { once: true },
          );
        });
      }
    } else if (String(input).includes(marker) || String(init?.body).includes(marker)) {
      probe.leaked = true;
    }
    if (pathname === '/api/explore') {
      probe.server = origin;
      if (typeof probe.read === 'number')
        return Response.json({ error: '模拟读取暂不可用' }, { status: probe.read });
      if (probe.read === 'removed') {
        const data = await (await demo(input, init)).json();
        return Response.json({
          ...data,
          conversations: data.conversations.filter((card) => card.relation === 'root'),
          highlights: [],
        });
      }
    }
    if (pathname === '/api/auth/login' && probe.other) {
      const session = await (await demo(input, init)).json();
      session.user.id = crypto.randomUUID();
      session.token = crypto.randomUUID();
      return Response.json(session);
    }
    return demo(input, init);
  };
}

async function check(browser, width) {
  const mobile = width < 768;
  const context = await browser.newContext({
    viewport: { width, height: mobile ? 780 : 840 },
    isMobile: mobile,
    hasTouch: mobile,
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
  });
  const page = await context.newPage();
  page.setDefaultTimeout(6500);
  let errors = 0;
  let escaped = 0;
  page.on('pageerror', () => errors++);
  page.on('console', (message) => {
    if (message.text().includes(marker)) errors++;
  });
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const path = resolve(dist, '.' + (url.pathname === '/' ? '/index.html' : url.pathname));
    if (
      url.origin !== origin ||
      !path.startsWith(dist + sep) ||
      url.pathname.startsWith('/api/') ||
      route.request().method() !== 'GET' ||
      decodeURIComponent(url.href).includes(marker)
    ) {
      escaped++;
      return route.abort();
    }
    await route.fulfill({ path });
  });
  const button = (root, name) => root.getByRole('button', { name }).first();
  const bottom = page.getByRole('navigation', { name: '底部导航' });
  const sidebar = page.locator('aside.sidebar');
  const nav = mobile ? bottom : sidebar;
  const question = page.getByRole('textbox', { name: '探索问题' });
  const send = button(page, '发送探索问题');
  const learn = async () => {
    if (mobile) await button(bottom, /^更多/).click();
    await button(sidebar, /打开插件 学习|^学习(?:，|$)/).click();
    await page.locator('.learning-page').waitFor();
  };
  const home = async () => {
    await button(nav, /^星屿(?:，|$)/).click();
    await page.locator('.pa-page').waitFor();
  };
  const explore = () => button(nav, /^探索$/).click();
  const returnToCard = async (leave = home) => {
    await leave();
    await question.waitFor({ state: 'detached' });
    await explore();
  };
  const card = async (name) => {
    const active = page.locator('.explore-card[data-role="active"] h2');
    if ((await active.textContent()) === name) return;
    if (mobile) await button(page, /打开知识树/).click();
    await button(
      page.getByRole('list', { name: '知识树卡片' }),
      new RegExp('^' + name + ' ·'),
    ).click();
    await active.filter({ hasText: name }).waitFor();
    assert.equal(await active.textContent(), name);
  };
  const expectDraft = async (text = '') => {
    assert.ok((await question.inputValue()) === text, 'unexpected composer contents');
    assert.equal(await send.isDisabled(), !text);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  };
  const mode = (settings) =>
    page.evaluate((settings) => {
      Object.assign(window.probe, settings);
    }, settings);
  const checkWrites = async (count) => {
    const stats = await page.evaluate(() => {
      const { writes, chats, leaked } = window.probe;
      return { writes, chats, leaked: leaked || !!window.nativeStorageLeak };
    });
    assert.deepEqual(stats, { writes: count, chats: count, leaked: false });
  };
  const shoot = (name) =>
    page.screenshot({
      path: resolve(output, width + '-' + name + '.png'),
      mask: [question],
      maskColor: '#293649',
    });
  const child = '弯曲时空';
  const root = '黑洞与弯曲时空';
  const a = '  ' + marker + '甲\n问题 [1]？  ';
  const b = marker + '乙 <b> & 第二张卡';
  try {
    await page.addInitScript((marker) => {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if ((key + value).includes(marker)) window.nativeStorageLeak = true;
        return set.call(this, key, value);
      };
    }, marker);
    await page.goto(origin + '/?demo=full');
    await page.locator('.pa-page').waitFor();
    await page.evaluate(observeDemo, marker);
    await explore();
    await expectDraft();
    await context.setOffline(true);
    await page.locator('.explore-offline').waitFor();
    await question.fill(a);
    assert.ok(await question.evaluate((editor) => document.activeElement === editor));
    await question.press('Control+Enter');
    assert.ok(await send.isDisabled());
    await context.setOffline(false);
    await page.locator('.explore-send:enabled').waitFor();
    await expectDraft(a);
    await card(root);
    await expectDraft();
    await question.fill(b);
    await returnToCard(learn);
    await card(root);
    await expectDraft(b);
    await card(child);
    await expectDraft(a);
    await shoot('restored');
    await question.fill('');
    await returnToCard();
    await card(child);
    await expectDraft();
    await card(root);
    await expectDraft(b);
    await mode({ read: 503 });
    await returnToCard();
    await page.getByText('模拟读取暂不可用').waitFor();
    await shoot('unavailable');
    await mode({ read: null });
    await button(page, '重新加载').click();
    await card(root);
    await expectDraft(b);
    await card(child);
    await question.fill(a);
    await mode({ read: 'removed' });
    await returnToCard();
    await expectDraft(b);
    await mode({ read: null });
    await returnToCard();
    await card(child);
    await expectDraft();
    for (const status of [403, 401]) {
      await question.fill(a);
      await mode({ read: status });
      await returnToCard();
      await page
        .getByText(status === 403 ? /当前账号无权访问/ : /登录已失效/)
        .first()
        .waitFor();
      await mode({ read: null });
      await button(page, '重新加载').click();
      await card(child);
      await expectDraft();
      await card(root);
      await expectDraft();
      await card(child);
    }
    await checkWrites(0);

    await question.fill('合成发送成功');
    await question.press('Control+Enter');
    await page.getByText(/针对「合成发送成功」/).waitFor();
    await returnToCard();
    await card(child);
    await expectDraft();
    await checkWrites(1);

    await mode({ send: 'failure' });
    await question.fill(a);
    await send.click();
    await page.getByText('模拟响应未确认').waitFor();
    await expectDraft(a);
    await send.click();
    await page.waitForFunction(() => window.probe.chats === 3 && window.probe.sameKey);
    await page.getByText('模拟响应未确认').waitFor();
    await returnToCard();
    await card(child);
    await expectDraft();
    await checkWrites(3);

    await mode({ send: 'pending' });
    await question.fill(a);
    await send.click();
    await page.waitForFunction(() => window.probe.chats === 4);
    await returnToCard(learn);
    await card(child);
    await expectDraft();
    assert.ok(await page.evaluate(() => window.probe.aborted));
    await checkWrites(4);

    await question.fill('较早的问题');
    await send.click();
    await page.waitForFunction(() => window.probe.chats === 5);
    await question.fill(a);
    await page.evaluate(() => window.probe.release());
    await page.getByText(/针对「较早的问题」/).waitFor();
    await returnToCard();
    await card(child);
    await expectDraft(a);
    await checkWrites(5);

    await mode({ send: null });
    await button(page, '配置探索模型').click();
    const model = page.getByRole('dialog', { name: '探索模型' });
    await model.getByLabel('使用自定义 API').check();
    await model.getByLabel('API Base URL').fill('https://synthetic.invalid/v1');
    await model.getByLabel('API Key').fill(marker + '-synthetic');
    await model.getByLabel('模型名称').fill('synthetic');
    await button(model, '保存').click();
    await send.click();
    await page.getByText(/演示模式仅使用本地仿真模型/).waitFor();
    assert.ok(await page.evaluate(() => window.probe.custom));
    await card(root);
    await question.fill(b);
    await returnToCard();
    await card(root);
    await expectDraft();
    await card(child);
    await expectDraft();
    await checkWrites(6);

    await question.fill(a);
    await card(root);
    await question.fill(b);
    await mode({ send: 'revoked' });
    await send.click();
    await page
      .getByText(/登录已失效/)
      .first()
      .waitFor();
    await expectDraft();
    await button(page, '重新加载').click();
    await card(child);
    await expectDraft();
    await returnToCard();
    await card(root);
    await expectDraft();
    await card(child);
    await expectDraft();
    await checkWrites(7);

    if (!mobile) {
      // Same demo card IDs, same token after re-login, then another account and another origin.
      for (const [server, other] of [
        [origin, false],
        [origin, true],
        [alternate, false],
      ]) {
        await question.fill(a);
        await mode({ other });
        await sidebar.locator('.profile').click();
        await button(page, '退出登录').click();
        await page.locator('#account-server').fill(server);
        await page.locator('#account-username').fill('synthetic');
        await page.locator('#account-password').fill('Synthetic-Only-2026');
        await page.locator('#account-password').press('Enter');
        await page.locator('.pa-page').waitFor();
        await explore();
        await card(child);
        await expectDraft();
        assert.equal(await page.evaluate(() => window.probe.server), server);
        await checkWrites(7);
      }
    }
    await question.fill(a);
    await checkWrites(7);
    await page.reload();
    await page.locator('.pa-page').waitFor();
    await page.evaluate(observeDemo, marker);
    await explore();
    await expectDraft();
    await shoot('empty');
    await checkWrites(0);
    assert.equal(errors, 0);
    assert.equal(escaped, 0);
    return {
      width,
      explicitSends: 7,
      automaticWrites: 0,
      leaks: 0,
      accountChanges: mobile ? 0 : 3,
    };
  } finally {
    await context.close();
  }
}

const browser = await (
  await loadChromium()
).launch({
  executablePath: chromePath,
  args: ['--disable-background-networking'],
});
try {
  const results = [];
  for (const width of [1280, 390, 320]) {
    const result = await check(browser, width);
    console.log(result);
    results.push(result);
  }
  await writeFile(resolve(output, 'results.json'), JSON.stringify(results, null, 2));
} finally {
  await browser.close();
}

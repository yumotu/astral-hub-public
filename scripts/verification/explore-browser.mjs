// ASTRAL_PLAYWRIGHT_MODULE=... node scripts/verification/explore-browser.mjs <output-dir>
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { createApp } from '../../server/index.mjs';
import { chromePath, loadChromium, signInContext } from './offline-app.mjs';

const output = resolve(process.argv[2] ?? join(tmpdir(), 'astral-explore-browser'));
const token = 'explore-synthetic-admin-' + randomUUID();
const byokBase = 'https://explore-fixture.example.test/v1';
const byokKey = 'explore-synthetic-byok-' + randomUUID();
const modelCalls = [];
const assetsDir = new URL('../../dist/assets/', import.meta.url);
const assets = await readdir(assetsDir);
const hiddenModules = /MindUniverseCanvas|FeynmanModal|feynman-verify|mind-nodes/;
assert.ok(assets.some((asset) => /^ExplorePage-.*\.js$/.test(asset)));
assert.ok(assets.every((asset) => !hiddenModules.test(asset)));
for (const asset of assets.filter((name) => /^(index|ExplorePage)-.*\.js$/.test(name))) {
  assert.doesNotMatch(await readFile(new URL(asset, assetsDir), 'utf8'), hiddenModules);
}
await mkdir(output, { recursive: true });

const longQuote =
  '研究记录保留完整标点与换行。' +
  '选择需要理解的内容时，应保留实验的条件、推导过程及适用范围。'.repeat(12) +
  '\n最后一行仍然属于选区。';
const article = longQuote + '\n\n[[惯性参考系]]';
const question = '这段论证的适用条件是什么？';
const answer = '合成回答：需要核对边界条件，并区分 [[有效范围]] 和实验假设。';
const reply = (content) => ({
  choices: [{ finish_reason: 'stop', message: { content } }],
  usage: { prompt_tokens: 12, completion_tokens: 6 },
});

const dataDir = await mkdtemp(join(tmpdir(), 'astral-explore-browser-db-'));
let releaseChat;
let chatGate;
let app;
let browser;
try {
  app = await createApp({
    token,
    dataDir,
    startBriefings: false,
    startFocusRadar: false,
    startInvestmentScheduler: false,
    notifications: { start: false },
    aiConfig: {
      apiKey: 'synthetic-system-key',
      model: 'deepseek-flash',
      fetch: async (url, options) => {
        assert.equal(url, 'https://api.deepseek.com/chat/completions');
        modelCalls.push({ provider: 'system', messages: JSON.parse(options.body).messages });
        if (chatGate) await chatGate;
        return Response.json(reply(answer));
      },
    },
    exploreByok: {
      baseUrls: [byokBase],
      lookup: async () => [{ address: '1.1.1.1', family: 4 }],
      request(url, options, callback) {
        assert.equal(url.href, byokBase + '/chat/completions');
        assert.equal(options.headers.Authorization, 'Bearer ' + byokKey);
        const outgoing = new EventEmitter();
        outgoing.end = (body) => {
          modelCalls.push({
            provider: 'byok',
            model: JSON.parse(body).model,
            messages: JSON.parse(body).messages,
          });
          const response = Readable.from([Buffer.from(JSON.stringify(reply(answer)))]);
          response.statusCode = 200;
          response.headers = {};
          queueMicrotask(() => callback(response));
        };
        return outgoing;
      },
    },
  });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const server = 'http://127.0.0.1:' + app.server.address().port;
  const owner = await api(
    '/auth/bootstrap',
    {
      username: 'explorefixture',
      displayName: '探索验收',
      password: 'Synthetic-' + randomUUID(),
      adminToken: token,
    },
    token,
  );

  async function api(path, body, bearer = owner.token) {
    const response = await fetch(server + '/api' + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + bearer },
      body: body && JSON.stringify(body),
    });
    assert.ok(response.ok, path + ' ' + response.status);
    return response.json();
  }

  const chromium = await loadChromium();
  browser = await chromium.launch({ executablePath: chromePath });
  const writes = [];
  const requests = [];
  const runtimeErrors = [];

  async function open(viewport, mobile) {
    const context = await browser.newContext({
      viewport,
      isMobile: mobile,
      hasTouch: mobile,
      deviceScaleFactor: mobile ? 2 : 1,
      reducedMotion: 'reduce',
      serviceWorkers: 'block',
    });
    await signInContext(context, { server, owner });
    await context.route('**/*', (route) => {
      if (new URL(route.request().url()).origin === server) return route.continue();
      return route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(6500);
    page.on('pageerror', (error) => runtimeErrors.push(error.message));
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname;
      requests.push(path);
      if (path.startsWith('/api/explore') && request.method() !== 'GET')
        writes.push({ path, body: request.postDataJSON() });
    });
    await page.goto(server, { waitUntil: 'domcontentloaded' });
    const nav = page.getByRole('navigation').getByRole('button', { name: '探索', exact: true });
    await nav.filter({ visible: true }).first().click();
    await page.getByRole('heading', { name: '探索', exact: true }).waitFor();
    return { context, page };
  }

  const card = (page) => page.locator('.explore-card[data-role=active]');
  const title = (page, name) => card(page).getByRole('heading', { level: 2, name });
  const float = (page) => page.getByRole('form', { name: '划词提问' });
  const openQuote = (page) => float(page).getByRole('button', { name: '开卡提问' });
  async function selectText(locator, length) {
    await locator.evaluate((source, limit) => {
      const range = document.createRange();
      if (limit) {
        range.setStart(source.firstChild.firstChild, 0);
        range.setEnd(source.firstChild.firstChild, limit);
      } else range.selectNodeContents(source);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    }, length);
  }

  const desktop = await open({ width: 1440, height: 960 }, false);
  const page = desktop.page;
  await title(page, '开始一次探索').waitFor();
  await page.screenshot({ path: join(output, 'desktop-empty.png') });
  await page.getByRole('button', { name: '导入文献' }).first().click();
  const importer = page.getByRole('dialog', { name: '导入文献' });
  await importer.getByRole('button', { name: '导入', exact: true }).click();
  await importer.getByRole('alert').getByText('请粘贴文献正文。').waitFor();
  await importer.getByRole('textbox', { name: '文献标题' }).fill('实验记录');
  await importer.getByRole('textbox', { name: '文献原文' }).fill(article);
  await importer.getByRole('button', { name: '导入', exact: true }).click();
  await title(page, '实验记录').waitFor();

  const imported = card(page).locator('[data-explore-source]');
  await selectText(imported, longQuote.length);
  await float(page).getByRole('textbox', { name: '选区问题' }).fill(question);
  assert.equal(writes.length, 1);
  await page.screenshot({ path: join(output, 'desktop-selection.png') });
  await page.route(
    '**/api/explore/conversations',
    (route) => route.fulfill({ status: 503, json: { error: '合成短时故障，请重试。' } }),
    { times: 1 },
  );
  await openQuote(page).click();
  await page.getByRole('alert').getByText('合成短时故障，请重试。').waitFor();
  assert.equal(await float(page).getByRole('textbox').inputValue(), question);

  chatGate = new Promise((done) => {
    releaseChat = done;
  });
  await openQuote(page).click();
  await card(page).getByText('正在等待回复', { exact: false }).waitFor();
  assert.equal(writes.at(-2).body.anchor, longQuote);
  assert.equal(writes.at(-1).body.text, question);
  assert.equal(writes.at(-1).path, '/api/explore/chat');
  releaseChat();
  chatGate = undefined;
  await card(page).getByRole('button', { name: '深挖术语：有效范围' }).waitFor();
  assert.equal(await card(page).locator('.explore-anchor blockquote').textContent(), longQuote);
  const { conversations } = await api('/explore');
  const root = conversations.find(({ title }) => title === '实验记录');
  const child = conversations.find(({ relation }) => relation === 'child');
  assert.equal(child.parentId, root.id);
  assert.equal(child.anchor, longQuote);
  assert.equal(modelCalls[0].messages.at(-1).content, question);
  const contextMessage = modelCalls[0].messages.at(-2).content;
  const { sourceContext } = JSON.parse(contextMessage.slice(contextMessage.indexOf('\n') + 1));
  assert.equal(sourceContext.at(-1).anchor, longQuote);

  await page.getByRole('button', { name: '配置探索模型' }).click();
  const model = page.getByRole('dialog', { name: '探索模型' });
  await model.getByRole('radio', { name: '使用自定义 API' }).check();
  await model.getByLabel('API Base URL').fill(byokBase);
  await model.getByLabel('API Key').fill(byokKey);
  await model.getByLabel('模型名称').fill('synthetic-model');
  await model.getByRole('button', { name: '保存', exact: true }).click();
  await model.waitFor({ state: 'hidden' });

  const replyTerm = card(page).getByRole('button', { name: '深挖术语：有效范围' });
  const beforeTerm = writes.length;
  await replyTerm.click();
  await float(page).getByRole('textbox').fill('能否举例？');
  assert.equal(writes.length, beforeTerm);
  await openQuote(page).click();
  await title(page, '有效范围').waitFor();
  await page.waitForFunction(
    () => document.querySelectorAll('.explore-card-active [data-role="assistant"]').length === 2,
  );
  assert.equal(modelCalls.at(-1).provider, 'byok');
  assert.equal(modelCalls.at(-1).model, 'synthetic-model');
  const grandchild = (await api('/explore')).conversations.find(
    ({ title }) => title === '有效范围',
  );
  assert.equal(grandchild.anchor, '有效范围');
  assert.equal(grandchild.sourceConversationId, child.id);
  assert.equal(grandchild.sourceMessageId, child.messages.at(-1).id);
  assert.equal(await page.getByRole('button', { name: '返回上上层：实验记录' }).count(), 1);
  assert.equal(await page.locator('.explore-tree svg path').count(), 2);
  assert.equal(
    await page.locator('.explore-tree button[aria-current=true]').getAttribute('title'),
    '有效范围',
  );
  await page.screenshot({ path: join(output, 'desktop-hierarchy.png') });
  const cardColor = (target) =>
    card(target).evaluate((node) => getComputedStyle(node).backgroundColor);
  const divergentColor = (target) =>
    target.locator('.explore-page').evaluate((node) =>
      getComputedStyle(node).getPropertyValue('--explore-rel-divergent').trim(),
    );
  const light = await cardColor(page);
  assert.equal(await divergentColor(page), '#0e7490');
  await page.getByRole('button', { name: '切换为深色主题' }).click();
  await page.getByRole('button', { name: '切换为浅色主题' }).waitFor();
  await page.waitForFunction((previousColor) => {
    const active = document.querySelector('.explore-card-active');
    return active && getComputedStyle(active).backgroundColor !== previousColor;
  }, light);
  assert.notEqual(await cardColor(page), light);
  assert.equal(await divergentColor(page), '#22d3ee');
  await page.getByRole('button', { name: '切换为浅色主题' }).click();

  await page.getByRole('button', { name: '返回上上层：实验记录' }).click();
  await title(page, '实验记录').waitFor();
  await selectText(card(page).locator('[data-explore-source]'), 13);
  await float(page).getByRole('button', { name: '待消化' }).click();
  await page
    .getByRole('tabpanel', { name: /待消化/ })
    .getByText('研究记录保留完整标点与换行', { exact: false })
    .waitFor();
  assert.equal((await api('/explore')).highlights[0].conversationId, root.id);

  const mobile = await open({ width: 390, height: 844 }, true);
  const phone = mobile.page;
  await title(phone, '实验记录').waitFor();
  const phoneTerm = card(phone).getByRole('button', { name: '深挖术语：惯性参考系' });
  await phoneTerm.tap();
  await float(phone).getByRole('button', { name: '发散' }).tap();
  await float(phone).getByRole('textbox').fill('这个术语还能从什么角度理解？');
  await phone.screenshot({ path: join(output, 'phone-selection.png') });
  await openQuote(phone).tap();
  await title(phone, '惯性参考系').waitFor();
  assert.equal(await card(phone).getAttribute('data-relation'), 'divergent');
  await card(phone).getByRole('button', { name: '深挖术语：有效范围' }).waitFor();
  const diverged = (await api('/explore')).conversations.find(
    ({ relation }) => relation === 'divergent',
  );
  assert.equal(diverged.parentId, null);
  assert.equal(diverged.sourceConversationId, root.id);
  assert.equal(diverged.anchor, '惯性参考系');

  const cdp = await mobile.context.newCDPSession(phone);
  async function swipe(from, to, y) {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: from, y }],
    });
    for (let i = 1; i <= 4; i++) {
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: from + ((to - from) * i) / 4, y }],
      });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  }
  let head = await card(phone).locator('.explore-card-head').boundingBox();
  await swipe(48, 173, Math.round(head.y + head.height / 2));
  await title(phone, '实验记录').waitFor();
  head = await card(phone).locator('.explore-card-head').boundingBox();
  await swipe(173, 48, Math.round(head.y + head.height / 2));
  await title(phone, '惯性参考系').waitFor();
  await phone.getByRole('button', { name: '打开知识树与待消化' }).tap();
  const drawer = phone.getByRole('dialog', { name: /知识树/ });
  await drawer.getByRole('button', { name: /有效范围/ }).tap();
  await title(phone, '有效范围').waitFor();
  await phone.screenshot({ path: join(output, 'phone-hierarchy.png') });

  const beforeOffline = writes.length;
  await mobile.context.setOffline(true);
  await phone.getByText('探索当前离线。', { exact: false }).waitFor();
  await card(phone).getByRole('textbox', { name: '探索问题' }).fill('离线草稿');
  await card(phone).getByRole('textbox', { name: '探索问题' }).press('Control+Enter');
  assert.ok(await card(phone).getByRole('button', { name: '发送探索问题' }).isDisabled());
  assert.ok(await phone.getByRole('button', { name: '导入文献' }).isDisabled());
  assert.equal(writes.length, beforeOffline);
  await phone.evaluate(() => document.activeElement.blur());
  await phone.setViewportSize({ width: 320, height: 640 });
  assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await phone.waitForFunction(() => {
    const send = document.querySelector('.explore-card-active .explore-send');
    const nav = document.querySelector('.mobile-bottom-nav');
    if (!send || !nav) return false;
    const navBounds = nav.getBoundingClientRect();
    return navBounds.height > 0 && send.getBoundingClientRect().bottom <= navBounds.top;
  });
  await phone.screenshot({ path: join(output, 'phone-offline-320.png') });

  await mobile.context.setOffline(false);
  await phone.getByText('探索当前离线。', { exact: false }).waitFor({ state: 'hidden' });
  assert.equal(
    await card(phone).getByRole('textbox', { name: '探索问题' }).inputValue(),
    '离线草稿',
  );
  assert.equal(writes.length, beforeOffline);
  for (const target of [page, phone]) {
    assert.equal(await target.getByRole('button', { name: /思维宇宙|费曼|星图/ }).count(), 0);
  }
  assert.ok(requests.every((path) => !hiddenModules.test(path)));
  assert.deepEqual(runtimeErrors, []);
  console.log('Explore browser verified on Chrome desktop 1440×960 and touch 390×844 / 320×640.');
  console.log('Screenshots:', output);
} finally {
  releaseChat?.();
  await browser?.close();
  if (app?.server.listening) {
    app.server.closeAllConnections();
    await new Promise((done) => app.server.close(done));
  }
  await rm(dataDir, { recursive: true, force: true });
}

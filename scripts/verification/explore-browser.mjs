// ASTRAL_PLAYWRIGHT_MODULE=... node scripts/verification/explore-browser.mjs <output-dir>
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { learningFixture } from '../../tests/fixtures/learning.mjs';
import { createApp } from '../../server/index.mjs';
import { chromePath, loadChromium, signInContext } from './offline-app.mjs';

const output = resolve(process.argv[2] ?? join(tmpdir(), 'astral-explore-browser'));
const token = 'explore-synthetic-admin-' + randomUUID();
const byokBase = 'https://explore-fixture.example.test/v1';
const byokKey = 'explore-synthetic-byok-' + randomUUID();
const modelCalls = [];
const aiLimits = {};
const lessonCalls = [];
const transfers = [];
const fixture = learningFixture();
let failNextLesson = false;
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
    aiLimits,
    aiConfig: {
      apiKey: 'synthetic-system-key',
      model: 'deepseek-flash',
      fetch: async (url, options) => {
        assert.equal(url, 'https://api.deepseek.com/chat/completions');
        const request = JSON.parse(options.body);
        if (
          request.max_tokens === 16384 ||
          (request.max_tokens === 8192 && request.messages[1]?.content?.startsWith('{'))
        ) {
          const input = JSON.parse(request.messages[1].content);
          lessonCalls.push(input);
          if (failNextLesson) {
            failNextLesson = false;
            return Response.json(reply('{}'));
          }
          return Response.json(
            reply(
              JSON.stringify(
                input.explanation
                  ? { questions: fixture.questions }
                  : { title: fixture.title, explanation: fixture.explanation },
              ),
            ),
          );
        }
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
      if (['/api/memory', '/api/learning/lessons'].includes(path) && request.method() === 'POST')
        transfers.push({ path, body: request.postDataJSON() });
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
  const collect = (target) => target.getByRole('button', { name: '整理与沉淀', exact: true });
  const collection = (target) => target.getByRole('dialog', { name: '整理与沉淀' });
  assert.ok(await collect(page).isDisabled());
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
  async function loseFirstWrite(endpoint, text) {
    const path = '/api/explore/' + endpoint;
    const keys = [];
    const statuses = [];
    await page.route('**' + path, async route => {
      keys.push(route.request().headers()['idempotency-key']);
      const response = await route.fetch();
      statuses.push(response.status());
      if (statuses.length === 1) await route.fulfill({ status: 503, json: { error: text } });
      else await route.fulfill({ response });
    }, { times: 2 });
    return () => {
      assert.deepEqual(statuses, [201, 200], endpoint + ' replay');
      assert.ok(keys[0] && keys[0] === keys[1]);
    };
  }
  await page.route(
    '**/api/explore/conversations',
    (route) => route.fulfill({ status: 503, json: { error: '合成短时故障，请重试。' } }),
    { times: 1 },
  );
  await openQuote(page).click();
  await page.getByRole('alert').getByText('合成短时故障，请重试。').waitFor();
  assert.equal(await float(page).getByRole('textbox').inputValue(), question);
  const checkChild = await loseFirstWrite('conversations', '开卡响应中断。');
  await openQuote(page).click();
  await page.getByRole('alert').getByText('开卡响应中断。').waitFor();
  assert.equal(await float(page).getByRole('textbox').inputValue(), question);

  chatGate = new Promise((done) => {
    releaseChat = done;
  });
  await openQuote(page).click();
  await card(page).getByText('正在等待回复', { exact: false }).waitFor();
  checkChild();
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
  assert.equal(conversations.filter(c => c.relation === 'child').length, 1);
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
  const checkExcerpt = await loseFirstWrite('highlights', '摘录响应中断。');
  await float(page).getByRole('button', { name: '待消化' }).click();
  await page.getByRole('alert').getByText('摘录响应中断。').waitFor();
  await float(page).getByRole('button', { name: '待消化' }).click();
  await page
    .getByRole('tabpanel', { name: /待消化/ })
    .getByText('研究记录保留完整标点与换行', { exact: false })
    .waitFor();
  assert.equal((await api('/explore')).highlights[0].conversationId, root.id);
  checkExcerpt();
  assert.equal((await api('/explore')).highlights.length, 1);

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

  await collect(phone).tap();
  const offline = collection(phone);
  await offline.getByText(/当前离线，仍可复制/).waitFor();
  await offline.getByLabel('同步到账号记忆').check();
  assert.ok(await offline.getByRole('button', { name: '确认同步' }).isDisabled());
  assert.ok(await offline.getByRole('button', { name: '下载 Markdown' }).isEnabled());
  assert.ok(await offline.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await phone.screenshot({ path: join(output, 'phone-collection-offline.png') });
  await offline.getByRole('button', { name: '关闭整理与沉淀' }).tap();
  assert.equal(transfers.length, 0);
  await mobile.context.setOffline(false);
  await phone.getByText('探索当前离线。', { exact: false }).waitFor({ state: 'hidden' });
  assert.equal(
    await card(phone).getByRole('textbox', { name: '探索问题' }).inputValue(),
    '离线草稿',
  );
  assert.equal(writes.length, beforeOffline);
  await card(phone)
    .getByRole('button', { name: /回到原文/ })
    .tap();
  await card(phone).locator('mark[data-jump]').waitFor();
  assert.equal(await card(phone).locator('mark[data-jump]').textContent(), '有效范围');
  await phone.screenshot({ path: join(output, 'phone-message-jump.png') });

  // Read a locally generated PDF through the production PDF worker; no document is uploaded.
  const pdfPage = await desktop.context.newPage();
  await pdfPage.setContent(
    '<p>PDF fixture start</p><p style="break-before:page">PDF fixture end</p>',
  );
  const pdf = await pdfPage.pdf();
  await pdfPage.close();
  await page.getByRole('button', { name: '导入文献' }).first().click();
  const file = importer.locator('input[type=file]');
  await file.setInputFiles({
    name: 'bad.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('not PDF'),
  });
  await importer.getByText(/无法读取 PDF/).waitFor();
  await file.setInputFiles({ name: '合成文献.pdf', mimeType: 'application/pdf', buffer: pdf });
  await page.waitForFunction(() =>
    document.querySelector('.explore-overlay textarea')?.value.includes('PDF fixture end'),
  );
  const extracted = await importer.getByLabel('文献原文').inputValue();
  assert.match(extracted, /PDF fixture start[\s\S]*PDF fixture end/);
  await importer.getByRole('button', { name: '导入', exact: true }).click();
  await title(page, '合成文献').waitFor();
  assert.equal(await card(page).locator('[data-explore-source]').textContent(), extracted);
  assert.equal(writes.at(-1).body.importText, extracted);

  const repeated = '重复段落的结论';
  const longText =
    (repeated + '\n' + '哈希冲突的处理需要比较键值。\n'.repeat(1900)).slice(0, 23970) +
    '\n' +
    repeated +
    '\n文末证据';
  await page.getByRole('button', { name: '导入文献' }).first().click();
  await importer.getByLabel('文献标题').fill('长文阅读');
  const original = importer.getByLabel('文献原文');
  await original.fill('长'.repeat(24001));
  await importer.getByRole('button', { name: '导入', exact: true }).click();
  await importer
    .getByRole('alert')
    .getByText(/正文或锚点最多/)
    .waitFor();
  assert.equal((await original.inputValue()).length, 24001);
  await original.fill(longText);
  await importer.getByRole('button', { name: '导入', exact: true }).click();
  await title(page, '长文阅读').waitFor();
  const source = card(page).locator('[data-explore-source]');
  assert.equal(await source.textContent(), longText);
  const secondOffset = longText.lastIndexOf(repeated);
  for (const offset of [0, secondOffset]) {
    await source.evaluate(
      (node, [start, length]) => {
        const body = node.closest('.explore-card-body');
        body.scrollTop = start ? body.scrollHeight : 0;
        const range = document.createRange();
        range.setStart(node.firstChild.firstChild, start);
        range.setEnd(node.firstChild.firstChild, start + length);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
      },
      [offset, repeated.length],
    );
    const free = offset ? '最后一段与开头有哪些不同？' : '先解释开头';
    await float(page).getByRole('textbox').fill(free);
    await openQuote(page).click();
    await title(page, repeated).waitFor();
    await card(page).getByRole('button', { name: '深挖术语：有效范围' }).waitFor();
    assert.equal(writes.at(-2).body.sourceOffset, offset);
    assert.equal(writes.at(-1).body.text, free);
    if (!offset) await page.getByRole('button', { name: '返回上层：长文阅读' }).click();
  }
  const saved = (await api('/explore')).conversations.filter((c) => c.anchor === repeated);
  assert.deepEqual(
    saved.map((c) => c.sourceOffset),
    [0, secondOffset],
  );
  await page.reload();
  await page
    .getByRole('navigation')
    .getByRole('button', { name: '探索', exact: true })
    .filter({ visible: true })
    .first()
    .click();
  await card(page).getByText('最后一段与开头有哪些不同？').waitFor();
  const duplicateRows = page.locator('.explore-tree button[title="重复段落的结论"]');
  assert.notEqual(await duplicateRows.first().innerText(), await duplicateRows.last().innerText());
  await duplicateRows.last().click();
  await card(page)
    .getByRole('button', { name: /回到原文 · 长文阅读/ })
    .click();
  const mark = card(page).locator('mark[data-jump]');
  await mark.waitFor();
  assert.equal(await mark.textContent(), repeated);
  assert.equal(
    await mark.evaluate((el) => {
      const prefix = document.createRange();
      prefix.selectNodeContents(el.closest('[data-explore-source]'));
      prefix.setEndBefore(el);
      return prefix.toString().length;
    }),
    secondOffset,
  );
  assert.ok(
    await mark.evaluate((el) => {
      const body = el.closest('.explore-card-body').getBoundingClientRect();
      const bounds = el.getBoundingClientRect();
      return bounds.top >= body.top && bounds.bottom <= body.bottom;
    }),
  );
  await page.screenshot({ path: join(output, 'desktop-reading-return.png') });
  await mark.waitFor({ state: 'hidden' });
  await collect(page).click();
  const notes = collection(page);
  const download = notes.getByRole('button', { name: '下载 Markdown' });
  const copy = notes.getByRole('button', { name: '复制 Markdown' });
  const insight = notes.getByLabel('核心洞见');
  const checkbox = notes.getByRole('checkbox', { name: /长文阅读/ });
  assert.equal(await insight.inputValue(), longText);
  await checkbox.uncheck();
  assert.ok((await download.isDisabled()) && (await copy.isDisabled()));
  await checkbox.check();
  await notes
    .getByRole('checkbox', { name: /重复段落的结论/ })
    .last()
    .check();
  await notes.getByText(/超出同步上限/).waitFor();
  // Use a page-local clipboard so verification cannot change the user's clipboard.
  await page.evaluate(() =>
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text) => {
          window.copiedNote = text;
        },
      },
    }),
  );
  await copy.click();
  const copied = await page.evaluate(() => window.copiedNote);
  assert.ok(copied.includes(longText) && copied.includes('最后一段与开头有哪些不同？'));
  assert.doesNotMatch(copied, /先解释开头|PDF fixture|实验记录/);
  const [artifact] = await Promise.all([page.waitForEvent('download'), download.click()]);
  assert.equal(artifact.suggestedFilename(), '探索笔记.md');
  await artifact.saveAs(join(output, 'notes.md'));
  assert.equal(await readFile(join(output, 'notes.md'), 'utf8'), copied);
  await notes.getByLabel('同步到账号记忆').check();
  await notes.getByLabel('加入学习复习队列').check();
  const sync = notes.getByRole('button', { name: '确认同步' });
  assert.ok(await sync.isDisabled());
  const insightText = '合成洞见：哈希冲突时仍应比较完整的键。';
  await insight.fill(insightText);
  await page.route(
    '**/api/learning/lessons',
    (route) => route.fulfill({ status: 503, json: { error: 'fixture' } }),
    { times: 1 },
  );
  await sync.click();
  await notes.getByText('记忆已保存').waitFor();
  await notes.getByRole('alert').getByText(/503/).waitFor();
  await page.screenshot({ path: join(output, 'desktop-collection-retry.png') });
  await notes.getByRole('button', { name: '重试未确认项' }).click();
  await notes.getByText(/学习已入队/).waitFor();
  assert.equal(transfers.length, 3);
  assert.deepEqual(transfers[1], transfers[2]);
  assert.equal(transfers[2].body.source, 'explore');
  assert.equal(transfers[2].body.topic, insightText);
  assert.equal(transfers[0].body.content, insightText);
  assert.ok(transfers.every((t) => !('byok' in t.body)));
  assert.equal((await api('/memory')).items.length, 1);
  const lessonPath = '/learning/lessons/' + transfers[2].body.id;
  let lesson;
  for (let i = 0; i < 80; i++) {
    lesson = (await api(lessonPath)).lesson;
    if (lesson.status !== 'generating') break;
    await new Promise((done) => setTimeout(done, 50));
  }
  assert.equal(lesson.status, 'ready');
  assert.equal(lesson.source, 'explore');
  assert.equal(lesson.questions.length, 2);
  assert.equal(lessonCalls.length, 2);
  const check = notes.getByRole('button', { name: '刷新生成状态' });
  await check.click();
  await notes.getByText('讲义和练习已生成').waitFor();
  assert.equal(transfers.length, 3);
  await notes.getByRole('button', { name: '关闭整理与沉淀' }).click();
  await collect(page).click();
  await notes
    .getByRole('checkbox', { name: /重复段落的结论/ })
    .last()
    .check();
  await insight.fill(insightText);
  await notes.getByLabel('同步到账号记忆').check();
  await notes.getByLabel('加入学习复习队列').check();
  await sync.click();
  await notes.getByText('讲义和练习已生成').waitFor();
  await notes.getByText('记忆已保存').waitFor();
  assert.equal((await api('/memory')).items.length, 1);
  assert.equal((await api('/learning/lessons')).lessons.length, 1);
  assert.equal(lessonCalls.length, 2);
  await page.screenshot({ path: join(output, 'desktop-collection-ready.png') });
  await notes.getByLabel('同步到账号记忆').uncheck();
  await insight.fill('合成的生成失败与新建重试');
  failNextLesson = true;
  await sync.click();
  await notes.getByText(/学习已入队/).waitFor();
  await check.click();
  await notes.getByText(/学习生成失败/).waitFor();
  const failedId = transfers.at(-1).body.id;
  await notes.getByRole('button', { name: '新建重试生成' }).click();
  await notes.getByText(/学习已入队/).waitFor();
  await check.click();
  await notes.getByText('讲义和练习已生成').waitFor();
  assert.notEqual(transfers.at(-1).body.id, failedId);
  assert.equal((await api('/learning/lessons/' + failedId)).lesson.status, 'error');
  assert.equal((await api('/memory')).items.length, 1);
  await notes.getByRole('button', { name: '关闭整理与沉淀' }).click();

  // Opening a card without a question never seeds a prompt or starts a model call.
  const beforeStarters = writes.length;
  const callsBeforeStarters = modelCalls.length;
  const starters = card(page).getByRole('group', { name: '快捷提问' });
  const composer = card(page).getByRole('textbox', { name: '探索问题' });
  for (const [relation, action, first] of [
    ['child', '深挖', '这段内容的核心概念是什么？'],
    ['divergent', '发散', '有哪些容易与这里的说法混淆的概念？'],
  ]) {
    await page.locator('.explore-tree button[title="合成文献"]').click();
    await title(page, '合成文献').waitFor();
    assert.equal(await starters.count(), 0);
    await selectText(card(page).locator('[data-explore-source]'));
    await float(page).getByRole('button', { name: action }).click();
    assert.equal(await float(page).getByRole('textbox').inputValue(), '');
    await openQuote(page).click();
    await starters.waitFor();
    assert.equal(await card(page).getAttribute('data-relation'), relation);
    assert.equal(await card(page).locator('.explore-anchor blockquote').textContent(), extracted);
    assert.equal(await composer.inputValue(), '');
    const choices = starters.getByRole('button');
    assert.equal(await choices.count(), 3);
    assert.equal(await choices.first().textContent(), first);
    await page.screenshot({ path: join(output, 'desktop-starters-' + relation + '.png') });
    await choices.first().click();
    assert.equal(await composer.inputValue(), first);
    assert.ok(await composer.evaluate((node) => node === document.activeElement));
    await composer.fill('保留自写草稿');
    await choices.last().click();
    assert.equal(await composer.inputValue(), '保留自写草稿\n' + (await choices.last().textContent()));
    assert.ok(await composer.evaluate((node) => node === document.activeElement));
    await composer.fill('文'.repeat(8000));
    assert.ok(await choices.first().isDisabled());
    assert.equal((await composer.inputValue()).length, 8000);
  }
  assert.deepEqual(writes.slice(beforeStarters).map(({ path }) => path), [
    '/api/explore/conversations',
    '/api/explore/conversations',
  ]);
  assert.equal(modelCalls.length, callsBeforeStarters);
  // First persist each action in the real isolated SQLite database, then lose its HTTP reply.
  for (const mobile of [true, false]) {
    const label = mobile ? 'mobile' : 'desktop';
    const { page: reader, context } = await open(
      mobile ? { width: 390, height: 844 } : { width: 1280, height: 800 }, mobile,
    );
    const keys = { conversations: [], chat: [] };
    reader.on('request', request => {
      const kind = new URL(request.url()).pathname.split('/').at(-1);
      if (request.method() === 'POST' && Object.hasOwn(keys, kind))
        keys[kind].push(request.headers()['idempotency-key']);
    });
    const name = '重试验收-' + label;
    const form = reader.getByRole('dialog', { name: '导入文献' });
    const openImport = () => reader.getByRole('button', { name: '导入文献' }).first().click();
    const submit = () => form.getByRole('button', { name: '导入', exact: true }).click();
    await openImport();
    const fields = [form.getByLabel('文献标题'), form.getByLabel('文献原文'), form.getByRole('checkbox')];
    await fields[0].fill(name);
    await fields[1].fill(article);
    await fields[2].check();
    const gate = Promise.withResolvers();
    const committed = Promise.withResolvers();
    await reader.route('**/api/explore/conversations', async route => {
      const response = await route.fetch();
      committed.resolve(response.status());
      await gate.promise;
      await route.fulfill({ status: 503, json: { error: '合成导入回执中断' } });
    }, { times: 1 });
    try {
      await submit();
      assert.equal(await committed.promise, 201);
      for (const field of fields) assert.ok(await field.isDisabled(), '提交期间不可改动原稿');
      await reader.keyboard.press('Escape');
      assert.ok(await form.isVisible());
      await reader.screenshot({ path: join(output, label + '-import-pending.png') });
    } finally {
      gate.resolve();
    }
    await form.getByText('合成导入回执中断').waitFor();
    await form.getByRole('button', { name: '取消' }).click();
    await openImport();
    assert.equal(await fields[0].inputValue(), name);
    assert.equal(await fields[1].inputValue(), article);
    assert.ok(await fields[2].isChecked());
    const recovered = reader.waitForResponse('**/api/explore/conversations');
    await submit();
    assert.equal((await recovered).status(), 200);
    await title(reader, name).waitFor();
    assert.ok(keys.conversations[0]);
    assert.deepEqual(keys.conversations, [keys.conversations[0], keys.conversations[0]]);
    const stored = async () => (await api('/explore')).conversations.filter(c => c.title === name);
    const rows = await stored();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].importText, article);
    assert.equal(rows[0].relation, 'divergent');

    const input = card(reader).getByRole('textbox', { name: '探索问题' });
    const send = () => card(reader).getByRole('button', { name: '发送探索问题' }).click();
    const startCalls = modelCalls.length;
    const prompt = '请核对重试边界-' + label;
    await input.fill(prompt);
    aiLimits.perMinute = 0;
    await send();
    await reader.getByText('模型请求较多，请稍后重新提交。').waitFor();
    assert.equal(await input.inputValue(), prompt);
    assert.equal(modelCalls.length, startCalls);
    aiLimits.perMinute = 20;
    let delivered;
    await reader.route('**/api/explore/chat', async route => {
      delivered = (await route.fetch()).status();
      await route.fulfill({ status: 503, json: { error: '合成对话回执中断' } });
    }, { times: 1 });
    await send();
    await reader.getByText('合成对话回执中断').waitFor();
    assert.equal(delivered, 200);
    assert.equal(await input.inputValue(), prompt);
    assert.equal(modelCalls.length, startCalls + 1);
    await send();
    await reader.waitForFunction(() => document.querySelector('.explore-composer textarea')?.value === '');
    assert.equal(keys.chat.length, 3);
    assert.ok(keys.chat.every(Boolean));
    assert.notEqual(keys.chat[0], keys.chat[1]);
    assert.equal(keys.chat[1], keys.chat[2]);
    assert.equal(modelCalls.length, startCalls + 1);
    const [saved] = await stored();
    assert.equal(saved.messages.length, rows[0].messages.length + 2);
    assert.equal(saved.messages.at(-2).text, prompt);
    await reader.screenshot({ path: join(output, label + '-recovered.png') });
    // Reconnecting can reveal a committed blank card without replaying the POST.
    const blank = reader.getByRole('button', { name: '新建探索卡片', exact: true });
    const lost = Promise.withResolvers();
    await reader.route('**/api/explore/conversations', async route => {
      const response = await route.fetch();
      lost.resolve((await response.json()).conversation.id);
      await route.fulfill({ status: 503, json: { error: '新建回执中断' } });
    }, { times: 1 });
    await blank.click();
    await reader.getByText('新建回执中断', { exact: false }).waitFor();
    const createdId = await lost.promise;
    if (mobile) {
      const deleted = await fetch(server + '/api/explore/conversations/' + createdId, {
        method: 'DELETE', headers: { Authorization: 'Bearer ' + owner.token },
      });
      assert.equal(deleted.status, 200);
    }
    await context.setOffline(true);
    await reader.getByText(/探索当前离线/).waitFor();
    const reloaded = reader.waitForResponse('**/api/explore');
    await context.setOffline(false);
    const snapshot = await (await reloaded).json();
    assert.equal(snapshot.createdCardId, createdId);
    assert.equal(snapshot.conversations.some(c => c.id === createdId), !mobile);
    await reader.getByText(mobile ? /上次新建的卡片已被删除/ : /上次新建的卡片已在知识树里/).waitFor();
    assert.equal(keys.conversations.length, 3, 'reconnect only reads the receipt');
    if (!mobile) {
      await reader.locator('.explore-tree button[title="新探索"]').last().click();
      await title(reader, '新探索').waitFor();
      await input.fill('第一张空卡的问题');
      await send();
      await reader.waitForFunction(() => document.querySelector('.explore-composer textarea')?.value === '');
    }
    const nextCard = reader.waitForResponse('**/api/explore/conversations');
    await blank.click();
    const fresh = await nextCard;
    assert.equal(fresh.status(), 201, 'explicit creation after a refresh');
    assert.notEqual((await fresh.json()).conversation.id, createdId);
    assert.notEqual(keys.conversations.at(-2), keys.conversations.at(-1));
    await title(reader, '新探索').waitFor();
    assert.equal(keys.conversations.length, 4);
    assert.equal(await card(reader).getByText('第一张空卡的问题').count(), 0);
    console.log(label, 'confirmed a lost creation via GET, explicit new card received a new ID');
    await openImport();
    const reading = '两条摘录-' + label;
    const originalText = '只移除这段原文的摘录。正文不动。';
    await fields[0].fill(reading);
    await fields[1].fill(originalText);
    await submit();
    await title(reader, reading).waitFor();
    await input.fill('用两个角度演示摘录。');
    await send();
    const mark = card(reader).getByRole('button', { name: '摘录首句' });
    await mark.nth(1).waitFor();
    for (const index of [0, 1]) {
      const response = reader.waitForResponse('**/api/explore/highlights');
      await mark.nth(index).click();
      assert.equal((await response).status(), 201);
    }
    const selectedCard = (await api('/explore')).conversations.find(c => c.title === reading);
    const excerpts = async () => (await api('/explore')).highlights.filter(h => h.conversationId === selectedCard.id);
    const [original, replyExcerpt] = await excerpts();
    assert.ok(original && replyExcerpt && original.id !== replyExcerpt.id);
    const removeCard = card(reader).getByRole('button', { name: '删除卡片' });
    const warning = reader.getByRole('dialog', { name: '删除卡片' });
    await removeCard.click();
    await warning.getByText(/还有 2 条摘录/).waitFor();
    await warning.getByRole('button', { name: '查看待消化' }).click();
    const rail = reader.getByRole('tabpanel', { name: /待消化/ });
    const buttons = rail.locator('.explore-digest-item').filter({ hasText: reading })
      .getByRole('button', { name: '移除摘录' });
    const dialog = reader.getByRole('dialog', { name: '移除摘录' });
    const confirm = dialog.getByRole('button', { name: '确认移除' });
    await buttons.last().click();
    assert.equal(await dialog.locator('blockquote').textContent(), original.quote);
    await reader.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await reader.waitForFunction(() => document.activeElement?.classList.contains('explore-remove-excerpt'));
    assert.equal((await excerpts()).length, 2);
    await buttons.last().click();
    await reader.route('**/api/explore/highlights/' + original.id + '?revision=0', route =>
      route.fulfill({ status: 503, json: { error: '模拟保留摘录' } }), { times: 1 });
    await confirm.click();
    await dialog.getByText('模拟保留摘录').waitFor();
    assert.equal((await excerpts()).length, 2);
    await reader.screenshot({ path: join(output, label + '-remove-retry.png') });
    if (mobile) {
      await reader.setViewportSize({ width: 320, height: 568 });
      const edit = await fetch(server + '/api/explore/highlights/' + original.id, {
        method: 'PATCH',
        headers: { Authorization: 'Bearer ' + owner.token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ quote: '另一端重新摘录的原文' }),
      });
      assert.equal(edit.status, 200);
      await confirm.click();
      await dialog.getByText(/摘录已在其他设备更新/).waitFor();
      assert.equal((await excerpts()).length, 2);
      assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
      await reader.screenshot({ path: join(output, '320-excerpt-conflict.png') });
      await dialog.getByRole('button', { name: '重新读取' }).click();
      await rail.getByText('另一端重新摘录的原文').waitFor();
      await buttons.last().click();
      assert.equal(await dialog.locator('blockquote').textContent(), '另一端重新摘录的原文');
    }
    await confirm.click();
    await dialog.waitFor({ state: 'hidden' });
    assert.deepEqual((await excerpts()).map(h => h.id), [replyExcerpt.id]);
    assert.equal(await buttons.count(), 1);
    await buttons.first().click();
    await reader.route('**/api/explore/highlights/' + replyExcerpt.id + '?revision=0', async route => {
      assert.equal((await route.fetch()).status(), 200);
      await route.fulfill({ status: 503, json: { error: '模拟移除回执中断' } });
    }, { times: 1 });
    await confirm.click();
    await dialog.getByText('模拟移除回执中断').waitFor();
    await confirm.click();
    await dialog.waitFor({ state: 'hidden' });
    assert.deepEqual(await excerpts(), []);
    if (mobile) await reader.keyboard.press('Escape');
    assert.equal((await api('/explore')).conversations.find(c => c.id === selectedCard.id).importText, originalText);
    await removeCard.click();
    await warning.getByRole('button', { name: '删除卡片', exact: true }).click();
    await warning.waitFor({ state: 'hidden' });
    assert.ok(!(await api('/explore')).conversations.some(c => c.id === selectedCard.id));
    console.log(label, 'excerpt dependency, escape focus, retry and lost delete receipt passed');
    // The second client writes through the same HTTP API while a real form stays open.
    const createFresh = reader.waitForResponse('**/api/explore/conversations');
    await blank.click();
    const initial = (await (await createFresh).json()).conversation;
    await title(reader, initial.title).waitFor();
    const targetUrl = server + '/api/explore/conversations/' + initial.id;
    const storedCard = async () => (await api('/explore')).conversations.find(c => c.id === initial.id);
    const confirmCard = warning.getByRole('button', { name: '删除卡片', exact: true });
    await removeCard.click();
    const text = '另一端刚写入的问题-' + label;
    const savedTurn = await api('/explore/chat', { conversationId: initial.id, text });
    const stale = reader.waitForResponse(r => r.url().startsWith(targetUrl));
    await confirmCard.click();
    const refused = await stale;
    assert.equal(refused.status(), 409);
    assert.equal(new URL(refused.url()).searchParams.get('revision'), initial.updatedAt);
    await warning.getByText(/有新内容/).waitFor();
    assert.deepEqual(await storedCard(), savedTurn.conversation);
    await reader.screenshot({ path: join(output, label + '-card-new-turn.png') });
    await warning.getByRole('button', { name: '查看最新对话' }).click();
    await card(reader).getByText(text, { exact: true }).waitFor();

    const rename = reader.getByRole('dialog', { name: '重命名卡片' });
    await card(reader).getByRole('button', { name: '重命名卡片' }).click();
    await rename.getByLabel('卡片名称').fill('我的改名-' + label);
    const other = await fetch(targetUrl, {
      method: 'PATCH',
      headers: { Authorization: 'Bearer ' + owner.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '远端已改名-' + label }),
    });
    assert.equal(other.status, 200);
    await rename.getByRole('button', { name: '保存', exact: true }).click();
    await rename.getByText(/远端已改名/).waitFor();
    assert.equal(await rename.getByLabel('卡片名称').inputValue(), '我的改名-' + label);
    assert.equal((await storedCard()).title, '远端已改名-' + label);
    assert.ok(await rename.evaluate(el => el.scrollWidth <= el.clientWidth));
    await reader.screenshot({ path: join(output, label + '-rename-conflict.png') });
    await rename.getByRole('button', { name: '用我的名称保存' }).click();
    await title(reader, '我的改名-' + label).waitFor();
    assert.equal((await storedCard()).title, '我的改名-' + label);

    await removeCard.click();
    const note = await api('/explore/highlights', { conversationId: initial.id, quote: text,
      messageId: savedTurn.conversation.messages[0].id });
    await confirmCard.click();
    await warning.getByText(/还有 1 条摘录/).waitFor();
    await warning.getByRole('button', { name: '查看待消化' }).click();
    const pending = rail.locator('.explore-digest-item').filter({ hasText: text });
    await pending.getByRole('button', { name: '移除摘录' }).click();
    await confirm.click();
    await dialog.waitFor({ state: 'hidden' });
    assert.ok(!(await api('/explore')).highlights.some(h => h.id === note.highlight.id));
    if (mobile) await reader.keyboard.press('Escape');

    await removeCard.click();
    await reader.route(targetUrl + '?*', async route => {
      assert.equal((await route.fetch()).status(), 200);
      await route.fulfill({ status: 503, json: { error: '模拟删卡回执中断' } });
    }, { times: 1 });
    await confirmCard.click();
    await warning.getByText('模拟删卡回执中断').waitFor();
    await reader.route('**/api/explore', route =>
      route.fulfill({ status: 503, json: { error: '模拟重读失败' } }), { times: 1 });
    await confirmCard.click();
    await warning.getByText(/暂时无法核对卡片/).waitFor();
    assert.equal(await confirmCard.isDisabled(), true);
    await title(reader, '我的改名-' + label).waitFor();
    await warning.getByRole('button', { name: '重新读取' }).click();
    await warning.waitFor({ state: 'hidden' });
    await reader.getByText(/已重新核对，卡片已不存在/).waitFor();
    assert.equal(await storedCard(), undefined);
    assert.equal(await title(reader, '我的改名-' + label).count(), 0);
    console.log(label, 'card revision, rename recovery, new dependency, lost delete, 404 and reread retry passed');
    await context.close();
    console.log(label, 'import 201→200, model 429→new request→lost reply→same request, one stored turn');
  }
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

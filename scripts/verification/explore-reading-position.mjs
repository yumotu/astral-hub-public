// ASTRAL_PLAYWRIGHT_MODULE=... node scripts/verification/explore-reading-position.mjs <output-dir>
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createApp } from '../../server/index.mjs';
import { READING_KEY } from '../../web/src/explore/reading-position.ts';
import { chromePath, loadChromium } from './offline-app.mjs';

const output = resolve(process.argv[2] ?? join(tmpdir(), 'explore-reading-position'));
await mkdir(output, { recursive: true });
const dataDir = await mkdtemp(join(tmpdir(), 'explore-reading-db-'));
const articleName = '潮汐观测笔记';
const same = '同一地点，水面高度随时间变化。';
const paragraphs = Array.from(
  { length: 90 },
  (_, i) =>
    `观测记录 ${i + 1}\n${same}在[[潮位]]达到峰值前，记录员每隔十分钟测量一次水深，并复核岸边刻度、风向和当地气压。\n\n`,
);
const article = paragraphs.join('');
const startOf = (index) =>
  paragraphs.slice(0, index).join('').replaceAll('[[', '').replaceAll(']]', '').length +
  paragraphs[index].indexOf(same);
const evidence = [];
const errors = [];
let app, browser;
try {
  const adminToken = 'synthetic-reading-' + randomUUID();
  app = await createApp({
    token: adminToken,
    dataDir,
    startBriefings: false,
    startFocusRadar: false,
    startInvestmentScheduler: false,
    notifications: { start: false },
    aiConfig: {
      apiKey: 'synthetic',
      model: 'deepseek-flash',
      fetch: async () =>
        Response.json({
          choices: [
            {
              finish_reason: 'stop',
              message: { content: '合成回复：潮位变化需结合观测时刻分析。' },
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 8 },
        }),
    },
  });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const server = 'http://127.0.0.1:' + app.server.address().port;
  async function api(path, body, token) {
    const response = await fetch(server + '/api/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify(body),
    });
    assert.ok(response.ok, path + ' ' + response.status);
    return response.json();
  }
  const owner = await api(
    'auth/bootstrap',
    { username: 'readinga', password: randomUUID(), displayName: '合成读者甲', adminToken },
    adminToken,
  );
  const { code } = await api('auth/invitations', {}, owner.token);
  const other = await api(
    'auth/register',
    { username: 'readingb', password: randomUUID(), displayName: '合成读者乙', invite: code },
    adminToken,
  );
  const chromium = await loadChromium();
  browser = await chromium.launch({ executablePath: chromePath });
  async function open(mobile) {
    const context = await browser.newContext({
      viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 900 },
      isMobile: mobile,
      hasTouch: mobile,
      reducedMotion: mobile ? 'reduce' : 'no-preference',
      serviceWorkers: 'block',
    });
    await context.route('**/*', (route) =>
      new URL(route.request().url()).origin === server ? route.continue() : route.abort(),
    );
    await context.addInitScript(
      ({ server, owner, other, key }) => {
        if (location.origin !== server) return;
        const params = new URLSearchParams(location.search);
        const account = params.has('second') ? other : owner;
        sessionStorage.setItem('astral.account', JSON.stringify({ ...account, server }));
        if (params.has('corrupt')) sessionStorage.setItem(key, '{bad');
        if (params.has('denied')) {
          for (const method of ['getItem', 'setItem']) {
            const real = Storage.prototype[method];
            Storage.prototype[method] = function (name, ...args) {
              if (name === key) throw new DOMException('Denied', 'SecurityError');
              return real.call(this, name, ...args);
            };
          }
        }
      },
      { server, owner, other, key: READING_KEY },
    );
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    page.setDefaultTimeout(7500);
    return page;
  }
  const nav = (page, name) =>
    page.getByRole('navigation').getByRole('button', { name }).filter({ visible: true }).first();
  const body = (page) => page.getByRole('region', { name: '原文与对话' });
  async function show(page, name = articleName) {
    if (!(await page.locator('.explore-page').isVisible())) await nav(page, /^探索$/).click();
    const card = page.locator('.explore-card-active');
    await card.getByRole('heading', { name, exact: true }).waitFor();
    await card.evaluate(async (el) => {
      await Promise.all(el.getAnimations().map((animation) => animation.finished));
    });
  }
  async function switchCard(page, title) {
    const toggle = page.getByRole('button', { name: '打开知识树与待消化' });
    if (await toggle.isVisible()) await toggle.click();
    await page
      .locator('.explore-tree')
      .getByRole('button', { name: new RegExp('^' + title) })
      .click();
    await show(page, title);
  }
  async function crossPage(page) {
    await nav(page, /^工作台/).click();
    await page.locator('.explore-page').waitFor({ state: 'hidden' });
    await show(page);
  }
  const screenshot = (page, name) => page.screenshot({ path: join(output, name + '.png') });
  // Observe an independently known occurrence in the rendered DOM, never the app's stored value.
  async function line(page, index, move = false) {
    return body(page).evaluate(
      async (el, { offset, move }) => {
        const walker = document.createTreeWalker(
          el.querySelector('.explore-reading [data-explore-source]'),
          NodeFilter.SHOW_TEXT,
        );
        while (walker.nextNode()) {
          const node = walker.currentNode;
          if (offset >= node.length) {
            offset -= node.length;
            continue;
          }
          const range = document.createRange();
          range.setStart(node, offset);
          range.setEnd(node, offset + 1);
          const delta = () => range.getBoundingClientRect().top - el.getBoundingClientRect().top;
          if (move) el.scrollTop += delta() - 13;
          await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
          return {
            delta: Math.round(delta()),
            scroll: el.scrollTop,
            width: innerWidth,
            overflow:
              document.documentElement.scrollWidth > innerWidth || el.scrollWidth > el.clientWidth,
          };
        }
        throw new Error('Missing fixture offset');
      },
      { offset: startOf(index), move },
    );
  }
  async function verify(page, index, stage, move = false) {
    const value = await line(page, index, move);
    evidence.push({ stage, index, ...value });
    assert.ok(
      !value.overflow && Math.abs(value.delta - 13) <= 3 && value.scroll > 0,
      stage + ' ' + JSON.stringify(value),
    );
  }
  const top = async (page) => assert.equal(await body(page).evaluate((el) => el.scrollTop), 0);
  const desktop = await open(false);
  await desktop.goto(server);
  await nav(desktop, /^探索$/).click();
  await desktop.getByRole('heading', { name: '开始一次探索' }).waitFor();
  await screenshot(desktop, 'empty');
  const create = async (input, who = owner) =>
    (await api('explore/conversations', input, who.token)).conversation;
  const root = await create({ relation: 'root', title: articleName, importText: article });
  const alternate = await create({ relation: 'root', title: '第二篇资料', importText: article });
  await create({
    relation: 'child',
    sourceConversationId: root.id,
    anchor: same,
    sourceOffset: startOf(8),
    title: '第九段引用',
  });
  const secondRoot = await create(
    { relation: 'root', title: articleName, importText: article },
    other,
  );
  // Force the same synthetic article ID for both owners to exercise scope, not just UUID separation.
  const changed = app.store.db
    .prepare('UPDATE explore_conversations SET id=? WHERE owner=? AND id=?')
    .run(root.id, other.user.id, secondRoot.id);
  assert.equal(changed.changes, 1);
  await desktop.evaluate(
    ({ server, id }) =>
      sessionStorage.setItem('astral.explore.active:' + encodeURIComponent(server) + ':legacy', id),
    { server, id: alternate.id },
  );
  await desktop.reload();
  await show(desktop, '第二篇资料');
  await top(desktop);
  await desktop.evaluate(
    (server) =>
      sessionStorage.removeItem('astral.explore.active:' + encodeURIComponent(server) + ':legacy'),
    server,
  );
  await switchCard(desktop, articleName);
  await top(desktop);
  await body(desktop).hover();
  await desktop.mouse.wheel(0, 670);
  await desktop.waitForFunction(
    () => document.querySelector('.explore-card-body')?.scrollTop >= 665,
  );
  const wheel = await body(desktop).evaluate((el) => el.scrollTop);
  await crossPage(desktop);
  const resumed = await body(desktop).evaluate((el) => el.scrollTop);
  assert.ok(Math.abs(wheel - resumed) <= 2);
  evidence.push({ stage: 'wheel', wheel, resumed });
  await verify(desktop, 53, 'desktop-scroll', true);
  await switchCard(desktop, '第二篇资料');
  await top(desktop);
  await verify(desktop, 24, 'other-card', true);
  await switchCard(desktop, articleName);
  await verify(desktop, 53, 'card-return');
  await crossPage(desktop);
  await verify(desktop, 53, 'page-return');
  await desktop.reload();
  await show(desktop);
  await verify(desktop, 53, 'reload');
  await screenshot(desktop, 'desktop-resumed');
  await desktop.setViewportSize({ width: 390, height: 844 });
  await verify(desktop, 53, 'narrow-reflow');
  await desktop.reload();
  await show(desktop);
  await verify(desktop, 53, 'narrow-reload');
  await desktop.setViewportSize({ width: 1280, height: 900 });
  await verify(desktop, 53, 'wide-reflow');
  await switchCard(desktop, '第二篇资料');
  await verify(desktop, 24, 'second-return');
  await switchCard(desktop, '第九段引用');
  await desktop.getByRole('button', { name: /回到原文/ }).click();
  await show(desktop);
  const mark = desktop.locator('.explore-reading mark[data-jump]');
  await mark.waitFor();
  assert.equal(await mark.textContent(), same);
  const jump = await line(desktop, 8);
  assert.ok(jump.delta > 20 && jump.delta < 400, JSON.stringify(jump));
  evidence.push({ stage: 'explicit-jump', ...jump });
  await screenshot(desktop, 'explicit-jump');
  await mark.waitFor({ state: 'hidden' });
  await verify(desktop, 42, 'before-send', true);
  const composer = desktop.getByRole('textbox', { name: '探索问题' });
  await composer.fill('为什么会有周期变化？');
  await composer.press('Control+Enter');
  await desktop.getByText(/合成回复：潮位变化/).waitFor();
  await desktop.waitForFunction(() => {
    const el = document.querySelector('.explore-card-body');
    return el && el.scrollHeight - el.scrollTop - el.clientHeight < 2;
  });
  assert.ok(await composer.evaluate((el) => document.activeElement === el));
  await screenshot(desktop, 'explicit-send');
  await desktop.goto(server + '/?second');
  await show(desktop);
  await top(desktop);
  await verify(desktop, 16, 'other-account', true);
  await desktop.goto(server);
  await show(desktop);
  await verify(desktop, 42, 'account-return');
  const raw = await desktop.evaluate((key) => sessionStorage.getItem(key), READING_KEY);
  assert.ok(
    raw &&
      raw.length <= 8192 &&
      ![owner.user.id, owner.token, other.user.id, server, same, articleName, '为什么'].some(
        (value) => raw.includes(value),
      ),
  );
  await desktop.goto(server + '/?corrupt');
  await show(desktop);
  await top(desktop);
  await screenshot(desktop, 'corrupt-reset');
  await desktop.goto(server + '/?denied');
  await show(desktop);
  await verify(desktop, 39, 'storage-denied', true);
  await crossPage(desktop);
  await verify(desktop, 39, 'memory-fallback');
  const phone = await open(true);
  await phone.goto(server);
  await show(phone);
  await top(phone);
  await verify(phone, 66, 'touch-scroll', true);
  await switchCard(phone, '第二篇资料');
  await switchCard(phone, articleName);
  await verify(phone, 66, 'touch-card-return');
  await crossPage(phone);
  await verify(phone, 66, 'touch-page-return');
  await phone.reload();
  await show(phone);
  await verify(phone, 66, 'touch-reload');
  await screenshot(phone, 'phone-resumed');
  await body(phone).focus();
  await phone.keyboard.press('Home');
  await phone.waitForFunction(() => document.querySelector('.explore-card-body')?.scrollTop === 0);
  await crossPage(phone);
  await top(phone);
  assert.deepEqual(errors, []);
  await writeFile(join(output, 'positions.json'), JSON.stringify(evidence, null, 2) + '\n');
  console.log('Explore resume verified on Chrome 1280×900 and 390×844.', output);
} finally {
  await browser?.close();
  if (app?.server.listening) {
    app.server.closeAllConnections();
    await new Promise((done) => app.server.close(done));
  }
  await rm(dataDir, { recursive: true, force: true });
}

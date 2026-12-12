// ASTRAL_PLAYWRIGHT_MODULE=... node scripts/verification/explore-reading-outline-browser.mjs <output-dir> [--demo]
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'vite';
import { createApp } from '../../server/index.mjs';
import { chromePath, loadChromium } from './offline-app.mjs';

const output = resolve(process.argv[2] ?? join(tmpdir(), 'astral-outline'));
const demo = process.argv.includes('--demo');
await mkdir(output, { recursive: true });
const dataDir = await mkdtemp(join(tmpdir(), 'explore-outline-db-'));
const errors = [],
  evidence = [];
let app, vite, browser;
try {
  const adminToken = randomUUID();
  app = await createApp({
    token: adminToken,
    dataDir,
    startBriefings: false,
    startFocusRadar: false,
    startInvestmentScheduler: false,
    notifications: { start: false },
  });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const local = 'http://127.0.0.1:' + app.server.address().port;
  if (demo) {
    vite = await createServer({
      root: 'web',
      configFile: false,
      envFile: false,
      cacheDir: join(dataDir, 'vite-cache'),
      server: {
        host: '127.0.0.1',
        port: 0,
        hmr: false,
        fs: { allow: [resolve(), dataDir] },
        proxy: { '/api': local },
      },
    });
    await vite.listen();
  }
  const server = demo ? new URL(vite.resolvedUrls.local[0]).origin : local;
  async function api(path, body, token = owner.token) {
    const res = await fetch(local + '/api/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify(body),
    });
    assert.ok(res.ok, path + ' ' + res.status);
    return res.json();
  }
  const owner = await api(
    'auth/bootstrap',
    { username: 'outlinetest', password: randomUUID(), displayName: '合成读者甲', adminToken },
    adminToken,
  );
  const { code } = await api('auth/invitations', {});
  const other = await api(
    'auth/register',
    { username: 'outlinetestb', password: randomUUID(), displayName: '合成读者乙', invite: code },
    adminToken,
  );
  const create = async (data) => (await api('explore/conversations', data)).conversation;
  const repeated = '相同的观测';
  const paragraph = '清晨记录潮位、水温和风向。天空逐渐放晴，岸线慢慢露出。';
  const chapter = '第二章　潮水与岸线';
  const imported = [
    '# 海岸手记',
    '\u{1F30A}[[海面]]与𠀀字',
    '~~~text',
    '# 代码示例',
    '第一章 误判',
    '~~~',
    '## ' + repeated,
    ...Array(40).fill(paragraph),
    chapter,
    ...Array(35).fill(paragraph),
    '## ' + repeated,
    ...Array(30).fill(paragraph),
  ].join('\r\n');
  const visible = imported.replace('[[海面]]', '海面');
  const plain = Array(123).fill(paragraph).join('\n\n');
  const dense = await create({
    relation: 'root',
    title: '多章资料',
    importText: Array.from({ length: 102 }, (_, i) => '# 章节 ' + (i + 1) + '\n' + paragraph).join(
      '\n',
    ),
  });
  const short = await create({
    relation: 'root',
    title: '短文',
    importText: '# 概要\n一页内读完。',
  });
  const fallback = await create({ relation: 'root', title: '重复的段落', importText: plain });
  const root = await create({ relation: 'root', title: '潮汐变化', importText: imported });
  const chromium = await loadChromium();
  browser = await chromium.launch({ executablePath: chromePath });
  for (const width of [1280, 390, 320]) {
    const mobile = width < 600;
    const context = await browser.newContext({
      viewport: { width, height: width === 320 ? 640 : 844 },
      isMobile: mobile,
      hasTouch: mobile,
      reducedMotion: mobile ? 'reduce' : 'no-preference',
      serviceWorkers: 'block',
    });
    await context.route('**/*', (route) =>
      new URL(route.request().url()).origin === server ? route.continue() : route.abort(),
    );
    await context.addInitScript(
      ({ owner, other, server }) => {
        if (location.origin === server)
          sessionStorage.setItem(
            'astral.account',
            JSON.stringify({ ...(location.search === '?other' ? other : owner), server }),
          );
      },
      { owner, other, server },
    );
    const page = await context.newPage();
    page.setDefaultTimeout(9000);
    const requests = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('request', (req) => {
      const url = new URL(req.url());
      if (
        !['GET', 'HEAD', 'OPTIONS'].includes(req.method()) ||
        url.pathname.startsWith('/api/explore') ||
        url.pathname.startsWith('/api/learning') ||
        url.pathname.startsWith('/api/memory')
      )
        requests.push([req.method(), url.pathname]);
    });
    const nav = page
      .getByRole('navigation')
      .getByRole('button', { name: '探索', exact: true })
      .filter({ visible: true })
      .first();
    const card = page.locator('.explore-card-active');
    const source = card.locator('.explore-reading [data-explore-source]');
    const body = card.getByRole('region', { name: '原文与对话' });
    const trigger = card.getByRole('button', { name: '原文目录', exact: true });
    const menu = card.getByRole('navigation', { name: '原文目录' });
    const links = menu.getByRole('button');
    const composer = card.getByRole('textbox', { name: '探索问题' });
    const shot = async (name) => {
      assert.ok(
        await page.evaluate(() =>
          [
            document.documentElement,
            ...document.querySelectorAll(
              '.explore-card-active,.explore-card-body,.explore-outline-panel,.explore-composer-box',
            ),
          ].every((el) => el.scrollWidth <= el.clientWidth),
        ),
        width + ' ' + name,
      );
      await page.screenshot({ path: join(output, width + '-' + name + '.png') });
    };
    const show = async (title) => {
      await card.getByRole('heading', { name: title, exact: true }).waitFor();
      await card.evaluate(async (el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    };
    const switchTo = async (title) => {
      if (mobile) await page.getByRole('button', { name: '打开知识树与待消化' }).click();
      await page
        .locator('.explore-rail .explore-tree')
        .getByRole('button', { name: new RegExp(title) })
        .click();
      await show(title);
    };
    await page.goto(server + '/?other');
    await nav.click();
    await page.getByRole('heading', { name: '开始一次探索' }).waitFor();
    assert.equal(await trigger.count(), 0);
    await shot('empty');
    await page.goto(server);
    if (!(await page.locator('.explore-page').isVisible())) await nav.click();
    await card.waitFor();
    await switchTo(root.title);
    assert.equal(await source.textContent(), visible);
    await shot('article');
    const before = requests.length;
    const focused = (el) => el.evaluate((n) => document.activeElement === n);
    const mark = source.locator('mark[data-jump]');
    async function checkJump(text, offset, original = visible) {
      await mark.first().waitFor();
      const at = await mark.first().evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el.closest('[data-explore-source]'));
        range.setEndBefore(el);
        const rect = el.getBoundingClientRect();
        const body = el.closest('.explore-card-body').getBoundingClientRect();
        return {
          offset: range.toString().length,
          inView: rect.top >= body.top && rect.top < body.bottom,
        };
      });
      assert.deepEqual(at, { offset, inView: true });
      assert.equal((await mark.allTextContents()).join(''), text);
      assert.equal(await source.textContent(), original);
      assert.ok(await focused(body));
      assert.equal(await menu.count(), 0);
    }
    await composer.fill('这是一条未发送的问题');
    await trigger.focus();
    await page.keyboard.press('Enter');
    await menu.waitFor();
    assert.equal(await links.count(), 4);
    assert.ok(await focused(links.first()));
    assert.equal(await links.filter({ hasText: repeated }).count(), 2);
    assert.equal(await links.filter({ hasText: '代码示例' }).count(), 0);
    await shot('outline');
    await page.keyboard.press('Escape');
    assert.ok(await focused(trigger));
    await page.keyboard.press('Space');
    for (let i = 0; i < 3; i++) await page.keyboard.press('Tab');
    assert.ok(await focused(links.last()));
    await page.keyboard.press('Enter');
    await checkJump(repeated, visible.lastIndexOf(repeated));
    await shot('second');
    const scroll = await body.evaluate((el) => el.scrollTop);
    assert.ok(scroll > 0);
    await mark.waitFor({ state: 'hidden' });
    assert.equal(await source.textContent(), visible);
    await switchTo(short.title);
    assert.equal(await trigger.count(), 0);
    await switchTo(root.title);
    assert.ok(Math.abs((await body.evaluate((el) => el.scrollTop)) - scroll) < 3);
    assert.equal(await composer.inputValue(), '这是一条未发送的问题');
    const press = async (locator) => (mobile ? locator.tap() : locator.click());
    await press(trigger);
    await press(links.filter({ hasText: repeated }).first());
    await checkJump(repeated, visible.indexOf(repeated));
    await press(trigger);
    await press(links.filter({ hasText: chapter }));
    await checkJump(chapter, visible.indexOf(chapter));
    // A new selection must survive the expiration of the old jump marker.
    await mark.first().evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const selected = window.getSelection();
      selected.removeAllRanges();
      selected.addRange(range);
    });
    const toolbar = page.getByRole('form', { name: '划词提问' });
    await toolbar.waitFor();
    await page.waitForTimeout(2350);
    assert.equal(await page.evaluate(() => window.getSelection().toString()), chapter);
    assert.ok(await toolbar.isVisible());
    await toolbar.getByRole('button', { name: '关闭划词提问' }).click();
    await mark.waitFor({ state: 'hidden' });
    await press(trigger);
    await switchTo(dense.title);
    assert.equal(await menu.count(), 0);
    await press(trigger);
    await press(menu.getByRole('button', { name: '下一页目录' }));
    const item = menu.locator('li button').first();
    assert.ok(await focused(item));
    await press(item);
    await checkJump('章节 49', dense.importText.indexOf('章节 49'), dense.importText);
    await switchTo(fallback.title);
    await context.setOffline(true);
    await page.getByText(/探索当前离线/).waitFor();
    await press(trigger);
    await shot('offline');
    const target = links.filter({ hasText: '第61段' });
    await press(target);
    const start = (paragraph.length + 2) * 60;
    await checkJump(paragraph.slice(0, 24), start, plain);
    await shot('paragraph');
    assert.deepEqual(requests.slice(before), []);
    evidence.push({
      width,
      visibleSourceIntact: true,
      duplicateOffsets: [visible.indexOf(repeated), visible.lastIndexOf(repeated)],
      offlineParagraphOffset: start,
      resumedScroll: scroll,
      keyboard: true,
      selectionSurvivedExpiry: true,
      outlineRequests: requests.length - before,
    });
    await context.close();
  }
  assert.deepEqual(errors, []);
  await writeFile(join(output, 'results.json'), JSON.stringify(evidence, null, 2) + '\n');
  console.log('Explore reading outline verified on Chrome 1280 / 390 / 320.', output);
} finally {
  await browser?.close();
  await vite?.close();
  if (app?.server.listening) {
    app.server.closeAllConnections();
    await new Promise((done) => app.server.close(done));
  }
  await rm(dataDir, { recursive: true, force: true });
}

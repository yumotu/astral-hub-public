// ASTRAL_PLAYWRIGHT_MODULE=... node scripts/verification/explore-local-find-browser.mjs <output-dir> [--demo]
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'vite';
import { createApp } from '../../server/index.mjs';
import { chromePath, loadChromium } from './offline-app.mjs';

const output = resolve(process.argv[2] ?? join(tmpdir(), 'astral-local-find'));
const demo = process.argv.includes('--demo');
await mkdir(output, { recursive: true });
const dataDir = await mkdtemp(join(tmpdir(), 'explore-find-db-'));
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
    { username: 'findtest', password: randomUUID(), displayName: '合成读者甲', adminToken },
    adminToken,
  );
  const { code } = await api('auth/invitations', {});
  const other = await api(
    'auth/register',
    { username: 'findtestb', password: randomUUID(), displayName: '合成读者乙', invite: code },
    adminToken,
  );
  const create = async (data) => (await api('explore/conversations', data)).conversation;
  const sameTitle = '观测记录';
  const quote = '岸边高度相同';
  const literal = '<b>潮汐</b> [a+b]?';
  const imported =
    '甲地测量，' +
    quote +
    '。\n' +
    '𠀀[[潮位]]和水温\n'.repeat(95) +
    '乙地测量，' +
    quote +
    '。\n末段 ' +
    literal +
    ' 测量完毕。';
  const visible = imported.replaceAll('[[', '').replaceAll(']]', '');
  const root = await create({ relation: 'root', title: '海岸研究', importText: imported });
  for (const part of ['甲地测量', '乙地测量'])
    await create({
      relation: 'child',
      title: sameTitle,
      sourceConversationId: root.id,
      anchor: part,
      sourceOffset: visible.indexOf(part),
    });
  await api('explore/highlights', {
    conversationId: root.id,
    quote,
    sourceOffset: visible.indexOf(quote),
  });
  await api('explore/highlights', {
    conversationId: root.id,
    quote,
    sourceOffset: visible.lastIndexOf(quote),
  });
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
    const rail = page.locator('.explore-rail');
    const toggle = rail.getByRole('button', { name: '查找探索记录' });
    const field = rail.getByRole('searchbox');
    const result = rail.getByRole('list', { name: '查找结果' }).getByRole('button');
    const clear = rail.getByRole('button', { name: '清空查找' });
    const tree = rail.getByRole('tab', { name: '知识树' });
    const digest = rail.getByRole('tab', { name: /待消化/ });
    const card = page.locator('.explore-card[data-role=active]');
    const question = card.getByRole('textbox', { name: '探索问题' });
    const heading = (name) => card.getByRole('heading', { name, exact: true });
    const show = async () => {
      if (mobile) await page.getByRole('button', { name: '打开知识树与待消化' }).click();
      await rail.waitFor();
      if (!(await field.isVisible())) await toggle.click();
      await field.waitFor();
    };
    const shot = async (name) => {
      const fit = await rail.evaluate((el) =>
        [
          el,
          el.querySelector('.explore-rail-top'),
          el.querySelector('[role=tabpanel]:not([hidden])'),
          document.documentElement,
        ].every((n) => n.scrollWidth <= n.clientWidth),
      );
      assert.ok(fit, name + ' overflow at ' + width);
      await page.screenshot({ path: join(output, width + '-' + name + '.png') });
    };
    await page.goto(server);
    await nav.click();
    await heading(root.title).waitFor();
    if (mobile) {
      const navBox = await page.locator('.mobile-bottom-nav').boundingBox();
      const sendBox = await card.getByRole('button', { name: '发送探索问题' }).boundingBox();
      assert.ok(navBox && sendBox && sendBox.y + sendBox.height <= navBox.y);
    }
    await question.fill('保留我的问题');
    const before = requests.length;
    await show();
    assert.ok(await field.evaluate((el) => document.activeElement === el));
    const treeList = rail.getByRole('list', { name: '知识树卡片' });
    assert.equal(await treeList.getByRole('button').count(), 3);
    assert.equal(await rail.locator('.explore-tree svg path').count(), 2);
    await field.fill('   ');
    assert.ok(await treeList.isVisible());
    await field.fill('没有匹配的记录-x97');
    await rail.getByText(/没有匹配的记录，/).waitFor();
    await shot('no-match');
    assert.ok(
      await page.evaluate(
        () =>
          ![localStorage, sessionStorage].some((s) =>
            JSON.stringify(s).includes('没有匹配的记录-x97'),
          ),
      ),
    );
    await clear.click();
    assert.ok(await field.evaluate((el) => document.activeElement === el));
    await field.fill('长'.repeat(129));
    await rail.getByText(/查找词过长/).waitFor();
    await field.press('Escape');
    await treeList.waitFor();
    await field.evaluate((el) => {
      el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '观测');
      el.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true, data: '观测' }));
      el.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true }),
      );
    });
    assert.ok(await treeList.isVisible());
    await field.evaluate((el) =>
      el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '观测' })),
    );
    await result.nth(1).waitFor();
    await field.fill(sameTitle);
    assert.equal(await result.count(), 2);
    assert.match(await result.nth(1).innerText(), /乙地测量/);
    await shot('same-title');
    await field.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    assert.ok(await result.nth(1).evaluate((el) => document.activeElement === el));
    await page.keyboard.press('Enter');
    await heading(sameTitle).waitFor();
    await card.locator('.explore-anchor blockquote').filter({ hasText: '乙地测量' }).waitFor();
    await show();
    await field.fill('甲地测量');
    await result.filter({ hasText: '引用' }).click();
    await card.locator('.explore-anchor blockquote').filter({ hasText: '甲地测量' }).waitFor();
    await show();
    await field.fill(literal);
    assert.equal(await result.count(), 1);
    assert.equal(await result.locator('b').count(), 0);
    assert.equal(await result.locator('mark').textContent(), literal);
    await shot('literal');
    await result.click();
    await heading(root.title).waitFor();
    await card.locator('mark[data-jump]').filter({ hasText: literal }).waitFor();
    assert.equal(await question.inputValue(), '保留我的问题');
    await show();
    await digest.click();
    await field.fill(root.title);
    assert.equal(await result.count(), 2);
    await field.fill('岸边');
    assert.equal(await result.filter({ hasText: '甲地测量' }).count(), 1);
    await shot('excerpt');
    await result.filter({ hasText: '乙地测量' }).click();
    const mark = card.locator('mark[data-jump]').filter({ hasText: quote });
    await mark.waitFor();
    const offset = await mark.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el.closest('[data-explore-source]'));
      range.setEndBefore(el);
      return range.toString().length;
    });
    assert.equal(offset, visible.lastIndexOf(quote));
    await show();
    await tree.click();
    await field.fill(sameTitle);
    await clear.click();
    await treeList.waitFor();
    assert.equal(await treeList.getByRole('button').count(), 3);
    await field.press('Escape');
    assert.ok(await toggle.evaluate((el) => document.activeElement === el));
    const searchRequests = requests.length - before;
    assert.equal(searchRequests, 0);
    await toggle.click();
    await field.fill('不会跨账号的词');
    await page.goto(server + '/?other');
    if (!(await page.locator('.explore-page').isVisible())) await nav.click();
    await heading('开始一次探索').waitFor();
    if (mobile) await page.getByRole('button', { name: '打开知识树与待消化' }).click();
    assert.equal(await field.count(), 0);
    await toggle.click();
    assert.equal(await field.inputValue(), '');
    await field.fill(root.title);
    await rail.getByText('暂无探索卡片。').waitFor();
    await shot('empty');
    await digest.click();
    await rail.getByText('暂无摘录。').waitFor();
    evidence.push({
      width,
      offset,
      searchRequests,
      duplicateCards: 2,
      repeatedExcerpts: 2,
      accountReset: true,
    });
    await context.close();
  }
  assert.deepEqual(errors, []);
  await writeFile(join(output, 'results.json'), JSON.stringify(evidence, null, 2) + '\n');
  console.log('Explore local find verified on Chrome 1280 / 390 / 320.', output);
} finally {
  await browser?.close();
  await vite?.close();
  if (app?.server.listening) {
    app.server.closeAllConnections();
    await new Promise((done) => app.server.close(done));
  }
  await rm(dataDir, { recursive: true, force: true });
}

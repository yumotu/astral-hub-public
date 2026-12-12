// ASTRAL_PLAYWRIGHT_MODULE=... node scripts/verification/explore-excerpt-export-browser.mjs <output-dir> [--demo]
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'vite';
import { createApp } from '../../server/index.mjs';
import { chromePath, loadChromium } from './offline-app.mjs';

const output = resolve(
  process.argv.slice(2).find((arg) => arg !== '--demo') ?? join(tmpdir(), 'astral-excerpts'),
);
const demo = process.argv.includes('--demo');
await mkdir(output, { recursive: true });
const dataDir = await mkdtemp(join(tmpdir(), 'explore-excerpts-db-'));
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
    aiConfig: {
      apiKey: 'synthetic',
      model: 'deepseek-flash',
      fetch: async () =>
        Response.json({
          choices: [{ finish_reason: 'stop', message: { content: '私有继承回答' } }],
          usage: { prompt_tokens: 8, completion_tokens: 5 },
        }),
    },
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
    { username: 'excerpttest', password: randomUUID(), displayName: '合成读者甲', adminToken },
    adminToken,
  );
  const create = async (data) => (await api('explore/conversations', data)).conversation;
  const same = '相同的观测';
  const ticks = '`'.repeat(5);
  const long =
    '  制表\t与换行\r\n' + ticks + '\n<em>原样保留</em>\n' + '长'.repeat(23500) + '𠀀结束  ';
  const root = await create({
    relation: 'root',
    title: '私有标题来自正文',
    importText: '私有标题来自正文\n私有锚点\n' + same + '\n' + same,
  });
  await api('explore/chat', { conversationId: root.id, text: '私有继承提问' });
  const child = await create({
    relation: 'child',
    title: '私有子卡名',
    sourceConversationId: root.id,
    anchor: '私有锚点',
    importText: '私有子卡原文\n' + long + '\n' + same,
  });
  assert.equal(child.messages.length, 2);
  const other = await create({
    relation: 'root',
    title: '未选中的卡片',
    importText: '未选中的摘录',
  });
  const empty = await create({ relation: 'root', title: '无摘录资料', importText: '私有空卡原文' });
  for (const [card, quote, sourceOffset] of [
    [child, long, child.importText.indexOf(long)],
    [root, same, root.importText.indexOf(same)],
    [other, other.importText, 0],
    [child, same, child.importText.lastIndexOf(same)],
    [root, same, root.importText.lastIndexOf(same)],
  ])
    await api('explore/highlights', { conversationId: card.id, quote, sourceOffset });
  const chromium = await loadChromium();
  browser = await chromium.launch({ executablePath: chromePath });
  for (const width of [320, 390, 1280]) {
    const mobile = width < 600;
    const context = await browser.newContext({
      viewport: { width, height: width === 320 ? 640 : 844 },
      isMobile: mobile,
      hasTouch: mobile,
      serviceWorkers: 'block',
      reducedMotion: 'reduce',
    });
    await context.route('**/*', (route) =>
      new URL(route.request().url()).origin === server ? route.continue() : route.abort(),
    );
    await context.addInitScript(
      ({ server, owner }) => {
        if (location.origin !== server) return;
        sessionStorage.setItem('astral.account', JSON.stringify({ ...owner, server }));
        window.copies = [];
        Object.defineProperty(navigator, 'clipboard', {
          value: {
            async writeText(text) {
              if (window.rejectCopy) throw new DOMException('denied', 'NotAllowedError');
              if (window.deferCopy) await new Promise((resolve) => (window.completeCopy = resolve));
              window.copies.push(text);
            },
          },
        });
      },
      { server, owner },
    );
    const page = await context.newPage();
    page.setDefaultTimeout(9000);
    const requests = [];
    const copies = () => page.evaluate(() => window.copies);
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('request', (r) => {
      const path = new URL(r.url()).pathname;
      if (path.startsWith('/api/explore') || !['GET', 'OPTIONS', 'HEAD'].includes(r.method()))
        requests.push([r.method(), path]);
    });
    await page.goto(server);
    await page
      .getByRole('navigation')
      .getByRole('button', { name: '探索', exact: true })
      .filter({ visible: true })
      .first()
      .click();
    await page.locator('.explore-card-active').getByRole('heading', { name: root.title }).waitFor();
    const theme = width === 390 ? 'light' : 'dark';
    if ((await page.evaluate(() => document.documentElement.dataset.theme)) !== theme)
      await page
        .locator('.explore-header')
        .getByRole('button', { name: /切换为.*主题/ })
        .click();
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), theme);
    const open = page.getByRole('button', { name: '整理与沉淀', exact: true });
    const notes = page.getByRole('dialog', { name: '整理与沉淀' });
    const button = (name) => notes.getByRole('button', { name, exact: true });
    const check = (card) => notes.getByRole('checkbox', { name: new RegExp(card.title) });
    const copy = button('复制 Markdown');
    const download = button('下载 Markdown');
    const field = notes.getByLabel('核心洞见');
    const shot = async (name) => {
      assert.ok(
        await notes.evaluate(
          (el) =>
            el.scrollWidth <= el.clientWidth && document.documentElement.scrollWidth <= innerWidth,
        ),
        width + ' overflow ' + name,
      );
      await page.screenshot({ path: join(output, width + '-' + name + '.png') });
    };
    await open.click();
    await check(child).check();
    await field.fill('私有手写洞见');
    await notes.getByLabel('同步到账号记忆').check();
    const before = requests.length;
    assert.deepEqual(await copies(), []);
    await copy.click();
    const [full] = await copies();
    for (const item of [
      root.title,
      child.title,
      child.anchor,
      '私有继承提问',
      '私有继承回答',
      long,
    ])
      assert.ok(full.includes(item));
    assert.doesNotMatch(full, /未选中|私有手写洞见/);
    await shot('full');
    const all = notes.getByRole('radio', { name: '完整笔记' });
    const excerpts = notes.getByRole('radio', { name: '仅摘录' });
    const toggle = button('预览 Markdown');
    const preview = notes.getByRole('region', { name: 'Markdown 预览' });
    const focused = (el) => el.evaluate((node) => document.activeElement === node);
    const save = async (filename, text) => {
      const [file] = await Promise.all([page.waitForEvent('download'), download.click()]);
      assert.equal(file.suggestedFilename(), filename);
      const path = join(output, width + '-' + filename);
      await file.saveAs(path);
      assert.equal(await readFile(path, 'utf8'), text);
    };
    const checkPreview = async (expected) => {
      await preview.waitFor();
      assert.equal(await preview.textContent(), expected);
      assert.equal(await preview.locator('*').count(), 0);
      assert.ok(await preview.evaluate((el) => el.scrollWidth <= el.clientWidth));
    };
    assert.ok(await all.isChecked());
    await save('探索笔记.md', full);
    await toggle.focus();
    await page.keyboard.press('Enter');
    await checkPreview(full);
    await all.focus();
    await page.keyboard.press('ArrowRight');
    assert.ok(await excerpts.isChecked());
    const quote = '```text\n' + same + '\n```';
    const fence = ticks + '`';
    const expected =
      [
        '# 探索摘录',
        '## 卡片 1',
        quote,
        quote,
        '## 卡片 2',
        fence + 'text\n' + long + '\n' + fence,
        quote,
      ].join('\n\n') + '\n';
    await checkPreview(expected);
    assert.equal((await copies()).length, 1);
    assert.equal(await field.inputValue(), '私有手写洞见');
    assert.ok(await notes.getByLabel('同步到账号记忆').isChecked());
    await preview.focus();
    await shot('excerpts');
    await page.keyboard.press('Escape');
    assert.ok(await focused(toggle));
    assert.equal(await preview.count(), 0);
    await toggle.click();
    await page.evaluate(() => (window.rejectCopy = true));
    await copy.click();
    await notes.getByText(/无法复制/).waitFor();
    assert.equal((await copies()).length, 1);
    await shot('denied');
    await page.evaluate(() => {
      window.rejectCopy = false;
      window.deferCopy = true;
    });
    await copy.click();
    await page.waitForFunction(() => !!window.completeCopy);
    await all.check();
    assert.ok(await copy.isDisabled());
    assert.ok(await download.isEnabled());
    await notes.getByText(/正在复制《探索摘录.md》/).waitFor();
    await page.evaluate(() => {
      window.completeCopy();
      window.deferCopy = false;
    });
    await checkPreview(full);
    await notes.getByText(/正在复制/).waitFor({ state: 'hidden' });
    assert.ok(await copy.isEnabled());
    assert.equal(await notes.getByText('Markdown 已复制').count(), 0);
    await excerpts.check();
    await button('全选').click();
    assert.ok((await preview.textContent()).includes(other.importText));
    await button('清空选择').click();
    assert.ok(
      (await copy.isDisabled()) && (await download.isDisabled()) && (await toggle.isDisabled()),
    );
    assert.equal(await preview.count(), 0);
    await notes.getByText('请至少选择一张卡片。').waitFor();
    await check(empty).check();
    await notes.getByText(/所选卡片暂无摘录/).waitFor();
    assert.ok(
      (await copy.isDisabled()) && (await download.isDisabled()) && (await toggle.isDisabled()),
    );
    await shot('empty');
    await check(child).check();
    const childOnly =
      ['# 探索摘录', '## 卡片 1', fence + 'text\n' + long + '\n' + fence, quote].join('\n\n') +
      '\n';
    await checkPreview(childOnly);
    await check(root).check();
    await checkPreview(expected);
    await context.setOffline(true);
    await notes.getByText(/当前离线，仍可复制/).waitFor();
    await copy.click();
    await notes.getByText('Markdown 已复制').waitFor();
    await save('探索摘录.md', expected);
    assert.deepEqual(await copies(), [full, expected, expected]);
    assert.equal(await field.inputValue(), '私有手写洞见');
    await shot('offline');
    assert.deepEqual(requests.slice(before), []);
    evidence.push({
      width,
      theme,
      fullBytes: Buffer.byteLength(full),
      excerptBytes: Buffer.byteLength(expected),
      excerptCount: 4,
      matchingPreviewCopyDownload: true,
      emptyDisabled: true,
      deniedRecovered: true,
      delayedCopyIsolated: true,
      offline: true,
      exportRequests: requests.length - before,
    });
    await context.close();
  }
  assert.deepEqual(errors, []);
  await writeFile(join(output, 'results.json'), JSON.stringify(evidence, null, 2) + '\n');
  console.log('Explore Markdown verification passed on Chrome 320 / 390 / 1280.', output);
} finally {
  await browser?.close();
  await vite?.close();
  if (app?.server.listening) {
    app.server.closeAllConnections();
    await new Promise((done) => app.server.close(done));
  }
  await rm(dataDir, { recursive: true, force: true });
}

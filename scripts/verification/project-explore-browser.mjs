// Real workbench and Explore with a disposable account, HTTP service and SQLite.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const distDir = resolve(process.argv[2] || 'dist');
const output = resolve(process.argv[3] || join(tmpdir(), 'astral-project-explore'));
const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
await mkdir(output, { recursive: true });
const chromium = await loadChromium();
const browser = await chromium.launch({ executablePath: chromePath, headless: true });
const results = [];
try {
  for (const width of [320, 390, 1360]) await check(width);
  await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2));
} finally {
  await browser.close();
}

async function check(width) {
  const app = await startOfflineApp({ repoRoot, distDir, tag: 'projectexplore' });
  const mobile = width < 768;
  const theme = width === 390 ? 'dark' : 'light';
  const ctx = await browser.newContext({
    viewport: { width, height: width === 320 ? 650 : 844 },
    isMobile: mobile,
    hasTouch: mobile,
    colorScheme: theme,
    serviceWorkers: 'block',
  });
  const errors = [],
    outgoing = [],
    writes = [],
    receipts = [];
  const base = '/api/assistant/project-progress';
  const api = async (path, body) => {
    const response = await fetch(app.server + path, {
      headers: { Authorization: 'Bearer ' + app.owner.token, 'Content-Type': 'application/json' },
      method: body ? 'POST' : 'GET',
      body: JSON.stringify(body),
    });
    assert.ok(response.ok, path + ' ' + response.status);
    return response.json();
  };
  const projectName = '观测记录';
  const projectNote = '留在工作台的下一步草稿';
  const title = '独立观测 ' + width;
  const text = '  [[天文]] https://example.invalid/no-fetch\n\n' + '轨道'.repeat(1050) + '\n尾段  ';
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  const nav = page.locator(
    mobile ? 'nav.mobile-bottom-nav' : 'aside.sidebar nav[aria-label="主导航"]',
  );
  const go = (name) => nav.getByRole('button', { name: new RegExp('^' + name) }).click();
  const click = (root, name) => root.getByRole('button', { name, exact: true }).click();
  const panel = page.getByRole('region', { name: '项目进度' });
  const dialog = panel.locator('dialog[open]');
  const importer = page.getByRole('dialog', { name: '导入文献' });
  const heading = importer.getByLabel('文献标题');
  const field = importer.getByLabel('文献原文');
  const next = dialog.getByRole('textbox', { name: '项目下一步', exact: true });
  const shot = async (root, tag) => {
    assert.ok(await root.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.screenshot({
      path: join(output, tag + '-' + width + '.png'),
      animations: 'disabled',
    });
  };
  async function workbench() {
    await go('工作台');
    if (mobile) {
      await panel.getByLabel('选择项目').selectOption({ label: projectName });
      await click(panel, '项目详情');
      return dialog;
    }
    await panel.getByRole('button', { name: new RegExp(projectName) }).click();
    return panel.locator('.project-progress-desktop .project-progress-details');
  }
  async function offer(detail) {
    await click(detail, '捕获内容（2）');
    const item = dialog.locator('ol > li').filter({ hasText: title });
    await item.locator('summary').click();
    assert.equal(await item.locator('p').textContent(), text);
    const open = item.getByRole('button', { name: '带到探索' });
    await open.focus();
    await open.press('Enter');
    await importer.waitFor();
  }
  try {
    await api(base + '/projects', { requestId: randomUUID(), name: projectName });
    const projectId = (await api(base)).projects.find((p) => p.name === projectName).id;
    for (const source of [
      { title, text },
      { title: '不选的标题', text: '不能进入导入请求的正文' },
    ]) {
      await api(base + '/captures', { projectId, captureId: randomUUID(), ...source });
    }
    await signInContext(ctx, { ...app, theme });
    page.on('pageerror', (e) => errors.push(e.message));
    await ctx.route('**/*', async (route) => {
      const req = route.request(),
        url = new URL(req.url());
      if (url.origin !== app.server && !['blob:', 'data:'].includes(url.protocol)) {
        outgoing.push(url.origin);
        return route.abort();
      }
      if (
        req.method() !== 'GET' &&
        (url.pathname.startsWith(base) || url.pathname.startsWith('/api/explore'))
      ) {
        writes.push([req.method(), url.pathname, req.postDataJSON()]);
        const response = await route.fetch();
        receipts.push(response.status());
        return route.fulfill({ response });
      }
      return route.continue();
    });
    await page.goto(app.server);
    if (width === 390) {
      await go('探索');
      await page.locator('button[aria-label="导入文献"]').click();
      await heading.fill('未导入标题');
      await field.fill('原草稿');
      await page.keyboard.press('Escape');
      await importer.waitFor({ state: 'hidden' });
    }
    const first = await workbench();
    await first.getByRole('button', { name: /^(编辑|维护)进度$/ }).click();
    await next.fill(projectNote);
    await click(dialog, '返回');
    await offer(first);
    if (width === 390) {
      await shot(importer, 'conflict');
      await click(importer, '保留当前草稿');
      assert.equal(await field.inputValue(), '原草稿');
      await page.keyboard.press('Escape');
      await importer.waitFor({ state: 'hidden' });
      await offer(await workbench());
      await click(importer, '改用项目捕获原文');
    }
    await importer.getByText(/来自项目捕获/).waitFor();
    assert.equal(await heading.inputValue(), title);
    assert.equal(await field.inputValue(), text);
    assert.equal(new URL(page.url()).searchParams.has('text'), false);
    assert.deepEqual(writes, []);
    await heading.fill('调整后的标题');
    await shot(importer, 'preview');
    await page.keyboard.press('Escape');
    await importer.waitFor({ state: 'hidden' });
    const second = await workbench();
    await second.getByRole('button', { name: /^(编辑|维护)进度$/ }).click();
    assert.equal(await next.inputValue(), projectNote);
    await click(dialog, '返回');
    await offer(second);
    assert.equal(await heading.inputValue(), '调整后的标题');
    assert.deepEqual(writes, []);
    await click(importer, '导入');
    await importer.waitFor({ state: 'hidden' });
    assert.deepEqual(writes, [
      [
        'POST',
        '/api/explore/conversations',
        { relation: 'root', title: '调整后的标题', importText: text },
      ],
    ]);
    assert.deepEqual(receipts, [201]);
    assert.equal(
      (await api('/api/explore')).conversations.filter((c) => c.importText === text).length,
      1,
    );
    const saved = (await api(base + '/projects/' + encodeURIComponent(projectId) + '/captures'))
      .items;
    assert.equal(saved.length, 2);
    assert.equal(saved.find((item) => item.title === title).text, text);
    assert.deepEqual(errors, []);
    assert.deepEqual(outgoing, []);
    results.push({
      width,
      theme,
      receipts,
      originalLength: text.length,
      projectRecords: saved.length,
      errors,
      outgoing,
    });
    console.log('PASS', width);
  } catch (error) {
    await page.screenshot({ path: join(output, 'failure-' + width + '.png') });
    throw error;
  } finally {
    await ctx.close();
    await app.close();
  }
}

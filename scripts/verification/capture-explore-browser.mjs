// Synthetic native delivery, actual React shell, loopback Explore API and temporary SQLite.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';
import { installShareBridge } from './capture-share-bridge.mjs';

const distDir = resolve(process.argv[2] || 'dist');
const output = resolve(process.argv[3] || join(tmpdir(), 'astral-capture-explore'));
await mkdir(output, { recursive: true });
const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const chromium = await loadChromium();
const app = await startOfflineApp({ repoRoot, distDir, tag: 'captureexplore' });
const report = [];
let browser;
try {
  browser = await chromium.launch({ executablePath: chromePath, headless: true });
  for (const width of [320, 390, 1360]) await check(width);
  await writeFile(join(output, 'results.json'), JSON.stringify(report, null, 2));
} finally {
  await browser?.close();
  await app.close();
}

async function check(width) {
  const theme = width === 390 ? 'dark' : 'light';
  const ctx = await browser.newContext({
    viewport: { width, height: width === 320 ? 620 : 820 },
    colorScheme: theme,
    hasTouch: width < 768,
    isMobile: width < 768,
    serviceWorkers: 'block',
  });
  const title = '星云笔记 ' + width;
  const body =
    title +
    '\nhttps://example.invalid/no-fetch\n\n第二段 <星屿> [[潮汐]] ' +
    (width === 390 ? '原文'.repeat(2100) : '保留空行与标记');
  const errors = [],
    outside = [],
    mutations = [],
    receipts = [];
  await signInContext(ctx, { ...app, theme });
  await ctx.addInitScript(installShareBridge);
  const page = await ctx.newPage();
  page.setDefaultTimeout(7000);
  page.on('pageerror', (error) => errors.push(error.message));
  await ctx.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== app.server && !['blob:', 'data:'].includes(url.protocol)) {
      outside.push(url.origin);
      return route.abort();
    }
    if (url.pathname.startsWith('/api/explore') && request.method() !== 'GET') {
      mutations.push({
        path: url.pathname,
        body: request.postDataJSON(),
        key: request.headers()['idempotency-key'],
      });
      const response = await route.fetch();
      receipts.push(response.status());
      if (mutations.length === 1)
        return route.fulfill({ status: 503, json: { error: '合成回执中断' } });
      return route.fulfill({ response });
    }
    return route.continue();
  });
  const click = (root, name) => root.getByRole('button', { name, exact: true }).click();
  const nav = page.locator(
    width < 768 ? 'nav.mobile-bottom-nav' : 'aside.sidebar nav[aria-label="主导航"]',
  );
  const go = (name) => nav.getByRole('button', { name: new RegExp('^' + name) }).click();
  const inbox = page.getByRole('dialog', { name: '待整理' });
  const open = () => page.locator('button.capture-inbox-trigger:visible').first().click();
  const importer = page.getByRole('dialog', { name: '导入文献' });
  const field = importer.getByLabel('文献原文');
  const heading = importer.getByLabel('文献标题');
  const start = async () => {
    await open();
    await click(inbox, '带到探索');
    await importer.waitFor();
  };
  const shot = async (dialog, tag) => {
    assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.screenshot({
      path: join(output, tag + '-' + width + '.png'),
      animations: 'disabled',
    });
  };
  try {
    await page.goto(app.server);
    await page.waitForFunction(() => window.captureDeliveryBridge?.ready());
    await page.evaluate(
      ([id, value]) => window.captureDeliveryBridge.share(id, value),
      [randomUUID(), body],
    );
    // The preparation shell and the interactive composer both have inbox
    // buttons. Wait for the full original to reach the visible composer.
    await page.waitForFunction(
      (text) => Array.from(document.querySelectorAll('.assistant-composer textarea'))
        .some((field) => field.offsetWidth > 0 && field.value === text),
      body,
    );
    await open();
    await click(inbox, '保存到待整理');
    await inbox.getByText('已保存到本机待整理。', { exact: true }).waitFor();
    const rows = await inbox
      .locator('.capture-inbox-destinations button')
      .evaluateAll((buttons) =>
        buttons.map((button) => Math.round(button.getBoundingClientRect().top)),
      );
    assert.equal(rows.length, 3);
    assert.equal(new Set(rows).size, 1);
    await shot(inbox, 'inbox');
    if (width === 320) {
      await ctx.setOffline(true);
      await inbox.getByText(/联网后可带到探索/).waitFor();
      assert.ok(await inbox.getByRole('button', { name: '带到探索' }).isDisabled());
      await ctx.setOffline(false);
      await inbox.getByText(/联网后可带到探索/).waitFor({ state: 'hidden' });
    }
    if (width === 390)
      assert.ok(await inbox.getByRole('button', { name: '写入项目' }).isDisabled());
    if (width !== 390) {
      await click(inbox, '关闭待整理');
      await go('探索');
      await page.locator('button[aria-label="导入文献"]').click();
      await heading.fill('现有草稿');
      await field.fill('原稿仍在');
      await page.keyboard.press('Escape');
      await importer.waitFor({ state: 'hidden' });
      await go('工作台');
      await start();
      await shot(importer, 'conflict');
      await click(importer, '保留当前草稿');
      assert.equal(await field.inputValue(), '原稿仍在');
      await click(importer, '取消');
      await start();
      await click(importer, '改用待整理原文');
    } else await click(inbox, '带到探索');
    await field.waitFor();
    assert.equal(await heading.inputValue(), title);
    assert.equal(await field.inputValue(), body);
    assert.equal(mutations.length, 0);
    await heading.fill('我的标题 ' + width);
    const submit = importer.getByRole('button', { name: '导入', exact: true });
    assert.ok(
      await submit.evaluate((el) => {
        const action = el.getBoundingClientRect(),
          dialog = el.closest('dialog').getBoundingClientRect();
        return action.top >= dialog.top && action.bottom <= dialog.bottom;
      }),
    );
    await shot(importer, 'preview');
    await page.keyboard.press('Escape');
    await importer.waitFor({ state: 'hidden' });
    await page.waitForFunction(
      () => document.activeElement?.getAttribute('aria-label') === '导入文献',
    );
    assert.equal(mutations.length, 0);
    await start();
    assert.equal(await heading.inputValue(), '我的标题 ' + width);
    await click(importer, '导入');
    await importer.getByText('合成回执中断').waitFor();
    await click(importer, '取消');
    await go('工作台');
    await start();
    assert.equal(await field.inputValue(), body);
    assert.equal(mutations.length, 1);
    await click(importer, '导入');
    await importer.waitFor({ state: 'hidden' });
    assert.equal(mutations.length, 2);
    assert.ok(mutations[0].key);
    assert.deepEqual(mutations[0], mutations[1]);
    assert.equal(mutations[0].path, '/api/explore/conversations');
    assert.deepEqual(mutations[0].body, {
      relation: 'root',
      title: '我的标题 ' + width,
      importText: body,
    });
    assert.deepEqual(receipts, [201, 200]);
    const response = await fetch(app.server + '/api/explore', {
      headers: { Authorization: 'Bearer ' + app.owner.token },
    });
    assert.equal(response.status, 200);
    assert.equal(
      (await response.json()).conversations.filter((c) => c.importText === body).length,
      1,
    );
    await open();
    await inbox.getByText(/本机已保存/).waitFor();
    assert.equal(await inbox.getByRole('button', { name: '带到探索' }).count(), 1);
    assert.deepEqual(errors, []);
    assert.deepEqual(outside, []);
    report.push({
      width,
      theme,
      originalLength: body.length,
      conflict: width !== 390,
      receipts,
      rows: 1,
      errors,
      outside,
    });
    console.log('PASS', width, receipts);
  } catch (error) {
    await page.screenshot({ path: join(output, 'failure-' + width + '.png') });
    throw error;
  } finally {
    await ctx.close();
  }
}

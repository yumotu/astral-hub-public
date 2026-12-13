// Android share + the actual Work picker, backed by a synthetic in-memory host.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';
import { install } from './android-share-fixture.mjs';
import { createDemoWork } from '../../web/src/full-demo-work.ts';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const output = resolve(process.argv[3] || 'out/work-share');
await mkdir(output, { recursive: true });
const app = await startOfflineApp({
  repoRoot,
  distDir: resolve(process.argv[2] || 'dist'),
  tag: 'work-share',
});
const results = [];
let browser;
async function verify(width, height, theme) {
  const phone = width < 700,
    ctx = await browser.newContext({
      viewport: { width, height },
      hasTouch: phone,
      isMobile: phone,
      reducedMotion: phone ? 'reduce' : 'no-preference',
    });
  await signInContext(ctx, { ...app, theme });
  await ctx.addInitScript(install);
  const page = await ctx.newPage();
  page.setDefaultTimeout(5500);
  const host = createDemoWork(() => []),
    creates = [],
    writes = [],
    errors = [];
  const held = Promise.withResolvers();
  const first = '第一份 · 河岸观测记录\n带上望远镜和水。';
  const second = '第二份 · 集合时间改为八点。';
  const fresh = (text, source = 'share') => ({ draft: { source, text }, deliveryId: randomUUID() });
  const emit = (event) => page.evaluate((e) => window.shareBridge.emit(e), event);
  const dialog = page.getByRole('dialog', { name: '选择接收草稿的 DPH 工作区' });
  const picker = dialog.getByRole('radio').first();
  const button = (name) => dialog.getByRole('button', { name, exact: true });
  const preview = dialog.locator('.work-assistant-draft-preview');
  const shot = async (name) => {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await page.screenshot({
      path: join(output, width + '-' + name + '.png'),
      animations: 'disabled',
    });
  };
  page.on('pageerror', (e) => errors.push(e.message));
  await ctx.route('**/*', async (r) => {
    const request = r.request(),
      url = new URL(request.url()),
      path = url.pathname,
      method = request.method();
    if (url.origin !== app.server) {
      errors.push(url.origin);
      return r.abort();
    }
    if (path === '/api/assistant/project-management')
      return r.fulfill({ json: { projects: [], computers: [] } });
    if (!/^\/api\/(assistant\/|agent\/remote\/|pi\/)/.test(path)) return r.continue();
    const body = request.postData() ? request.postDataJSON() : {};
    if (method !== 'GET' && method !== 'HEAD') {
      if (path === '/api/assistant/conversations' && method === 'POST') {
        creates.push(body);
        await held.promise;
      } else {
        writes.push(path);
        return r.fulfill({ status: 409, json: { error: 'No execution in this test' } });
      }
    }
    const reply = await host(new Request(url, { method }), url, body);
    if (!reply) return r.continue();
    const value = await reply.json();
    if (path === '/api/assistant/targets') {
      value.targets.push({
        ...value.targets[0],
        connectionId: randomUUID(),
        projectId: randomUUID(),
      });
    }
    return r.fulfill({ status: reply.status, json: value });
  });
  try {
    await page.goto(app.server);
    await page.waitForFunction(() => window.shareBridge?.calls.some((c) => c[0] === 'AstralEntry'));
    const a = fresh(first),
      b = fresh(second, 'selection');
    await emit(a);
    await picker.check();
    await picker.focus();
    assert.equal(await preview.textContent(), first);
    await emit(b);
    await emit(b);
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await shot('waiting');
    assert.equal(await preview.textContent(), first, '新分享不可替换正在选择工作区的原文');
    assert.ok(await picker.isChecked());
    assert.ok(await picker.evaluate((el) => el === document.activeElement));
    await dialog.getByText('另有 1 条待选', { exact: true }).waitFor();
    const labels = await dialog
      .getByRole('radio')
      .evaluateAll((nodes) => nodes.map((n) => n.labels[0].innerText));
    assert.equal(new Set(labels).size, 2);
    const confirm = button('建立对话并填入草稿');
    await button('下一条').click();
    assert.equal(await preview.textContent(), '> ' + second + '\n\n');
    assert.ok(await confirm.isDisabled());
    await picker.check();
    await button('下一条').click();
    assert.equal(await preview.textContent(), first);
    assert.ok(await confirm.isDisabled());
    assert.equal(creates.length, 0);
    await picker.check();
    await confirm.click();
    await dialog.getByText(/第二份 · 集合时间/).waitFor();
    assert.ok(!(await picker.isChecked()));
    assert.ok(await confirm.isDisabled());
    await picker.check();
    await confirm.click();
    await dialog.waitFor({ state: 'detached' });
    await page.waitForFunction(() =>
      Object.entries(localStorage).some(
        ([k, v]) => k.endsWith(':preparations') && JSON.parse(v).length === 2,
      ),
    );
    const drafts = await page.evaluate(() =>
      Object.entries(localStorage)
        .filter(([k]) => k.endsWith(':preparations'))
        .flatMap(([, v]) => JSON.parse(v)),
    );
    assert.deepEqual(
      drafts.map((d) => d.draft),
      [first, '> ' + second + '\n\n'],
    );
    assert.equal(new Set(drafts.map((d) => d.id)).size, 2);
    held.resolve();
    const editor = page.getByRole('textbox', { name: '发送给DSH的消息', exact: true });
    await page.waitForFunction(
      (text) => document.querySelector('textarea[aria-label="发送给DSH的消息"]')?.value === text,
      '> ' + second + '\n\n',
    );
    assert.equal(await editor.inputValue(), '> ' + second + '\n\n');
    assert.equal(creates.length, 2);
    assert.deepEqual(
      creates.map((v) => v.id),
      drafts.map((d) => d.id),
    );
    for (const row of creates) assert.deepEqual(Object.keys(row).sort(), ['id', 'target']);
    await shot('draft');
    const long = fresh('集合点旁的河滩'.repeat(1800));
    await emit(long);
    await dialog.getByText('仅收到部分内容，请先核对原文。').waitFor();
    await button('展开原文').click();
    assert.ok(await preview.evaluate((p) => p.scrollHeight > p.clientHeight));
    assert.ok(
      await confirm.evaluate((el) => {
        const { left, right, top, bottom } = el.getBoundingClientRect();
        const box = el.closest('[role="dialog"]').getBoundingClientRect();
        return left >= box.left && right <= box.right && top >= box.top && bottom <= box.bottom;
      }),
      '展开超长原文后仍应完整显示主操作',
    );
    await shot('long');
    await button('收起原文').click();
    await picker.check();
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    assert.equal(await editor.inputValue(), '> ' + second + '\n\n');
    if (phone) await page.getByRole('button', { name: /^对话信息与更多操作/ }).click();
    await page.locator('summary[aria-label="助手选项"]:visible').click();
    await page.getByRole('button', { name: '待选工作区 · 1' }).click();
    await dialog.getByText('仅收到部分内容，请先核对原文。').waitFor();
    assert.ok(await confirm.isDisabled());
    await button('取消').click();
    await dialog.waitFor({ state: 'detached' });
    assert.equal(creates.length, 2);
    if (phone) await page.getByRole('button', { name: '项目与对话', exact: true }).click();
    const prepared = page
      .locator('.conversation-preparation-row:visible')
      .filter({ hasText: '第一份' });
    await prepared.click();
    await page.waitForFunction(
      (text) => document.querySelector('textarea[aria-label="发送给DSH的消息"]')?.value === text,
      first,
    );
    assert.equal(await editor.inputValue(), first);
    await shot('restored');
    assert.deepEqual(errors, []);
    assert.deepEqual(writes, []);
    results.push({ width, height, creates: creates.length, writes, errors });
    console.log('PASS', width);
  } catch (e) {
    await page.screenshot({ path: join(output, width + '-failure.png') });
    throw e;
  } finally {
    held.resolve();
    await ctx.close();
  }
}
try {
  browser = await (await loadChromium()).launch({ executablePath: chromePath });
  for (const size of [
    [320, 640, 'dark'],
    [390, 844, 'light'],
    [1024, 640, 'light'],
  ])
    await verify(...size);
} finally {
  await browser?.close();
  await app.close();
  await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2));
}

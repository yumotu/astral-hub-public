import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const distDir = resolve(process.argv[2] || 'dist');
const out = resolve(process.argv[3] || '/tmp/astral-pi-directory');
await mkdir(out, { recursive: true });
const chromium = await loadChromium();
const browser = await chromium.launch({ executablePath: chromePath, headless: true });
const results = [],
  errors = [];
const button = (root, name) => root.getByRole('button', { name, exact: true });
async function run(width) {
  const app = await startOfflineApp({ repoRoot, distDir, tag: 'directorypicker' });
  const phone = width < 768;
  const ctx = await browser.newContext({
    viewport: { width, height: phone ? 756 : 800 },
    isMobile: phone,
    hasTouch: phone,
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(5200);
  const first = '11111111-1111-4111-8444-1111abcdef00',
    second = '11111111-1111-4111-8444-2222abcdef00';
  const lost = randomUUID();
  const projects = [first, second].map((id, i) => ({
    id,
    name: '观测笔记',
    serverPath: i ? '/示例/山谷/观测' : '/示例/海岸/观测',
    readOnly: false,
    source: true,
    description: '',
  }));
  const writes = [],
    issues = [],
    requests = [];
  let current = lost,
    down = true;
  const slow = Promise.withResolvers();
  let delay = false;
  await signInContext(ctx, { ...app, theme: phone ? 'dark' : 'light' });
  page.on('pageerror', (e) => issues.push(e.message));
  await ctx.route(/^https?:/, async (route) => {
    const req = route.request(),
      url = new URL(req.url()),
      p = url.pathname;
    if (url.origin !== app.server) {
      issues.push('external');
      return route.abort();
    }
    if (p === '/api/pi/preferences') {
      if (req.method() === 'PATCH') {
        current = req.postDataJSON().defaultProjectId;
        writes.push({ action: 'preferences', id: current });
      }
      return route.fulfill({ json: { preferences: { defaultProjectId: current } } });
    }
    if (p.startsWith('/api/pi/') && req.method() !== 'GET') {
      issues.push('unexpected ' + req.method() + ' ' + p);
      return route.abort();
    }
    if (p === '/api/pi/projects') return route.fulfill({ json: { projects } });
    if (p.endsWith('/list') && p.startsWith('/api/pi/projects/')) {
      const id = p.split('/')[4];
      requests.push(id);
      if (id === first && delay) {
        await slow.promise;
      }
      if (id === second && down)
        return route.fulfill({ status: 503, json: { error: '示例目录读取失败' } });
      const name = id === first ? '只在甲目录出现' : '只在乙目录出现';
      return route.fulfill({ json: { entries: [{ type: 'directory', name, path: name }] } });
    }
    return route.continue();
  });
  const shot = async (label) => {
    await page.screenshot({
      path: join(out, width + '-' + label + '.png'),
      animations: 'disabled',
    });
  };
  try {
    await page.goto(app.server);
    await page.locator('.workspace').waitFor();
    const bottom = page.locator('nav.mobile-bottom-nav');
    if (await bottom.isVisible()) await button(bottom, '助手').click();
    else
      await page
        .locator('aside.sidebar')
        .getByRole('button', { name: /^智能助手/ })
        .click();
    const drawer = button(page, '打开项目与对话');
    if (phone) await drawer.click();
    await page.locator('.unified-navigation-more:visible > summary').first().click();
    const launch = page.locator('.pi-default-directory:visible').first();
    await launch.click();
    const dialog = page.getByRole('dialog', { name: '默认工作目录', exact: true });
    await dialog.waitFor();
    const directory = dialog.getByRole('combobox', { name: '默认工作目录', exact: true });
    await directory.locator('option[value="' + first + '"]').waitFor({ state: 'attached' });
    await shot('lost');
    const before = {
      value: await directory.inputValue(),
      save: await button(dialog, '保存设置').isEnabled(),
      same: new Set(await directory.locator('option').allTextContents()).size,
    };
    await dialog.getByRole('button', { name: /选择其他文件夹/ }).click();
    const form = page.getByRole('dialog', { name: '新建项目', exact: true });
    const source = form.getByRole('combobox', { name: '服务器目录', exact: true });
    const create = button(form, '选择此文件夹并创建项目');
    await button(form, '只在甲目录出现').waitFor();
    const name = form.getByLabel('项目名称');
    await name.fill('海风日志');
    await source.selectOption(second);
    await form.getByRole('alert').waitFor();
    await shot('unavailable');
    const after = {
      oldVisible: await button(form, '只在甲目录出现').isVisible(),
      create: await create.isEnabled(),
    };
    console.log(JSON.stringify({ width, before, after, writes, requests, issues }));
    assert.equal(before.value, lost);
    assert.equal(before.save, false);
    assert.equal(after.oldVisible, false);
    assert.equal(after.create, false);
    assert.deepEqual(writes, []);
    assert.ok(await button(form, '新建文件夹').isDisabled());
    down = false;
    await button(form, '重新读取目录').click();
    await button(form, '只在乙目录出现').waitFor();
    assert.equal(await name.inputValue(), '海风日志');
    assert.ok(await create.isEnabled());
    delay = true;
    const listingRequest = page.waitForRequest((req) => req.url().includes(first + '/list'));
    await source.selectOption(first);
    await form.getByText('正在读取文件夹…').waitFor();
    assert.ok(await create.isDisabled());
    await listingRequest;
    await source.selectOption(second);
    await button(form, '只在乙目录出现').waitFor();
    slow.resolve();
    await shot('recovered');
    assert.ok(!(await button(form, '只在甲目录出现').isVisible()));
    assert.equal(await name.inputValue(), '海风日志');
    assert.ok(await form.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
    await source.press('Escape');
    await form.waitFor({ state: 'hidden' });
    const menu = page.locator('.unified-navigation-more:visible > summary').first();
    if (!(await launch.isVisible())) await menu.click();
    await launch.click();
    await button(dialog, '查找工作目录').click();
    const find = dialog.getByRole('searchbox');
    await find.fill('观测笔记');
    await find.press('Enter');
    assert.equal(await directory.inputValue(), lost);
    await shot('same-name');
    await page.keyboard.press('Escape');
    await find.fill('山谷');
    await find.press('Enter');
    assert.equal(await directory.inputValue(), second);
    assert.deepEqual(writes, []);
    await shot('selected');
    await button(dialog, '保存设置').click();
    await dialog.waitFor({ state: 'hidden' });
    assert.deepEqual(writes, [{ action: 'preferences', id: second }]);
    assert.ok(
      await menu.evaluate((el) => el === document.activeElement),
      'return to visible navigation controls',
    );
    assert.deepEqual(issues, []);
    results.push({ width, before, after, writes, requests, issues });
  } catch (error) {
    await shot('failure').catch(() => {});
    errors.push(error);
    console.error('FAIL', width, error.message.slice(0, 460));
  } finally {
    slow.resolve();
    await ctx.close();
    await app.close();
  }
}
try {
  for (const width of [320, 390, 1360]) await run(width);
  await writeFile(
    join(out, 'results.json'),
    JSON.stringify({ results, failures: errors.length }, null, 2),
  );
  if (errors.length) throw new AggregateError(errors);
} finally {
  await browser.close();
}

// Mount the real workbench without the shell. All browser requests are fulfilled in memory.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { chromePath, loadChromium } from './offline-app.mjs';

const output = process.argv[2];
if (!output) throw new Error('用法：node project-progress-destination-browser.mjs <证据目录>');
await mkdir(output, { recursive: true });
const entry = 'virtual:workbench-receipt';
const bundle = await build({
  root: fileURLToPath(new URL('../../web', import.meta.url)),
  configFile: false, envFile: false, logLevel: 'error',
  build: {
    write: false, cssCodeSplit: false, minify: false,
    rollupOptions: { input: entry, output: { inlineDynamicImports: true } },
  },
  plugins: [{
    name: 'workbench-receipt',
    resolveId(id) { if (id === entry) return '\0' + entry; },
    load(id) {
      if (id !== '\0' + entry) return;
      return `
        import { createElement as h } from 'react';
        import { createRoot } from 'react-dom/client';
        import { flushSync } from 'react-dom';
        import '/src/motion.css';
        import '/src/style.css';
        import '/src/theme.css';
        import '/src/mail-schedule.css';
        import { MailSchedulePage } from '/src/MailSchedulePage';
        import { MobilePanelsProvider } from '/src/MobilePanels';
        let settings = { url: location.origin, sessionToken: 'synthetic', model: 'synthetic' };
        const root = createRoot(document.querySelector('main'));
        let initialCapture, key = 0;
        window.showReceipt = (next, remount) => {
          if (next) initialCapture = next;
          if (remount) key++;
          flushSync(() => root.render(h(MobilePanelsProvider, null,
            h(MailSchedulePage, { key, settings, initialCapture, openMail() {} }))));
        };
        window.switchAccount = sessionToken => {
          settings = { ...settings, sessionToken };
          window.showReceipt();
        };
        window.showReceipt(window.firstReceipt);
      `;
    },
  }],
});
const js = bundle.output.find(item => item.type === 'chunk').code;
const css = bundle.output.find(item => item.fileName.endsWith('.css')).source;
const origin = 'http://127.0.0.1:31892';
const base = '/api/assistant/project-progress';
const sample = name => ({
  id: randomUUID(), name, source: 'manual', revision: 1, configured: true,
  stages: [], version: '', commit: '', nextStep: '', captureCount: 22,
});
const other = sample('不可代替的首项');
const project = sample('待核对的目标项目');
const records = Array.from({ length: 22 }, (_, i) => ({
  projectId: project.id, id: randomUUID(), captureId: randomUUID(),
  title: '指定捕获 ' + (i + 1), createdAt: '2026-12-12T02:00:00Z',
  text: i ? '同项目另一条记录 ' + i : '第一行\n<img src="https://example.invalid/">\n' +
    'https://example.invalid/' + 'A'.repeat(1550) + '第二行内容'.repeat(160) + '\n末尾',
}));
const destination = ({ projectId, captureId, id }) => ({ projectId, captureId, id });
const [old, recent] = [records[0], records.at(-1)];
const results = [];
const chromium = await loadChromium();
const browser = await chromium.launch({ executablePath: chromePath });
try {
  for (const [width, height] of [[320, 480], [390, 844], [1360, 900]]) await verify(width, height);
  await writeFile(resolve(output, 'results.json'), JSON.stringify(results, null, 2));
} finally {
  await browser.close();
}

async function verify(width, height) {
  const context = await browser.newContext({
    viewport: { width, height }, reducedMotion: 'reduce', serviceWorkers: 'block',
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  const checks = [];
  const details = [];
  let gate = Promise.withResolvers();
  let scenario = 'normal';
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(first => { window.firstReceipt = first; }, destination(old));
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    const json = (data, status = 200) => route.fulfill({ json: data, status });
    if (url.origin !== origin || req.method() !== 'GET') {
      errors.push(req.method() + ' ' + path);
      return route.abort();
    }
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: `
      <!doctype html><html lang="zh-CN" data-theme="${width < 400 ? 'dark' : 'light'}">
      <meta charset="utf-8"><link rel="stylesheet" href="/test.css">
      <main class="workspace"></main><script type="module" src="/test.js"></script></html>` });
    if (path === '/test.js') return route.fulfill({ contentType: 'text/javascript', body: js });
    if (path === '/test.css') return route.fulfill({ contentType: 'text/css', body: css });
    if (path === base) {
      if (scenario === 'offline') return route.abort();
      return json({ projects: scenario === 'empty' ? [] : scenario === 'revoked' ? [other] : [other, project] });
    }
    if (path.startsWith(base + '/')) {
      const record = records.find(item => path === base + '/projects/' + item.projectId + '/captures/' + item.id);
      if (!record) {
        errors.push('意外的分页或项目请求 ' + path);
        return route.abort();
      }
      details.push(record.id);
      if (scenario === 'late') await gate.promise;
      if (scenario === 'empty-body') return json({ item: { ...record, text: null } });
      if (scenario === 'absent') return json({ error: '找不到记录' }, 404);
      if (scenario === 'forbidden') return json({ error: '已撤权' }, 403);
      if (scenario === 'failed') return json({ error: '读取失败' }, 503);
      if (['id', 'captureId', 'projectId'].includes(scenario)) {
        return json({ item: { ...record, [scenario]: randomUUID(), text: '不可显示的错配正文' } });
      }
      return json({ item: record });
    }
    if (path === '/api/superagent/agenda') return json({ items: [] });
    if (path === '/api/superagent/briefing') return json({ schedule: null });
    if (path === '/api/superagent/cycles') return json({ plans: [] });
    if (path.startsWith('/api/')) return json({});
    return route.fulfill({ status: 204 });
  });
  const dialog = page.getByRole('dialog', { name: '捕获记录' });
  const article = dialog.getByRole('article');
  const button = name => dialog.getByRole('button', { name });
  const show = record => page.evaluate(target => window.showReceipt(target), destination(record));
  const shot = label => page.screenshot({ animations: 'disabled', path: resolve(output, width + '-' + label + '.png') });
  const read = async record => {
    await dialog.getByRole('heading', { name: record.title, exact: true }).waitFor();
    assert.equal(await article.locator('p').textContent(), record.text);
    assert.match(await article.innerText(), /待核对的目标项目 · 只读/);
    assert.equal(await dialog.locator('img, input, textarea, a, select, form').count(), 0);
    assert.equal(await dialog.getByRole('button').count(), 1);
    assert.equal(await dialog.evaluate(node => [node, node.querySelector('.project-progress-dialog-body'),
      node.querySelector('article'), document.documentElement].every(el => el.scrollWidth <= el.clientWidth + 1)), true);
    assert.equal(await dialog.evaluate(async node => {
      // The bottom sheet enters from below the viewport. Measure the settled surface.
      await Promise.all(node.getAnimations().map(animation => animation.finished));
      const rect = node.getBoundingClientRect();
      return rect.top >= -1 && rect.bottom <= innerHeight + 1;
    }), true);
  };
  const close = async () => {
    await button('返回').click();
    await dialog.waitFor({ state: 'hidden' });
  };
  try {
    await page.goto(origin);
    await read(old);
    assert.deepEqual(details, [old.id]);
    await shot('oldest');
    assert(await dialog.getByRole('heading', { name: '捕获记录' }).evaluate(node => node === document.activeElement));
    await button('返回').focus();
    await page.keyboard.press('Shift+Tab');
    assert(await article.evaluate(node => node === document.activeElement));
    await page.keyboard.press('Tab');
    assert(await button('返回').evaluate(node => node === document.activeElement));
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('End');
    await page.waitForFunction(() => document.querySelector('.project-progress-dialog-body').scrollTop > 0);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    assert(await page.locator('#project-progress-title').evaluate(node => node === document.activeElement));
    assert.equal(await page.locator('.project-progress-mobile-controls select').inputValue(), project.id);
    checks.push('22 条中的最早记录、正文纯文本、短窗滚动、键盘返回与焦点');
    await page.evaluate(() => window.showReceipt());
    await page.evaluate(() => window.showReceipt(null, true));
    await page.locator('.project-progress-mobile-controls select').waitFor({ state: 'attached' });
    assert.equal(await dialog.count(), 0);
    assert.deepEqual(details, [old.id]);
    await page.locator('.mail-schedule-tabs button').nth(1).evaluate(el => el.click());
    await page.locator('.project-progress-panel').waitFor({ state: 'detached' });
    await show(old);
    await read(old);
    await show(recent);
    await read(recent);
    assert.deepEqual(details, [old.id, old.id, recent.id]);
    await close();
    checks.push('同请求重渲染与重新挂载不重开、其他栏目打开、相同项目多条');
    for (const mode of ['empty', 'revoked', 'absent', 'forbidden', 'failed', 'offline', 'id', 'captureId', 'projectId', 'empty-body']) {
      scenario = mode;
      const before = details.length;
      await show(old);
      await dialog.getByRole('alert').waitFor();
      assert.equal(await article.count(), 0);
      assert.doesNotMatch(await dialog.innerText(), /不可代替的首项|指定捕获|错配正文/);
      if (['empty', 'revoked', 'offline'].includes(mode)) assert.equal(details.length, before);
      if (['empty', 'failed', 'captureId'].includes(mode)) await shot(mode);
      scenario = 'normal';
      await button('重试读取捕获').click();
      await read(old);
      await close();
      checks.push(mode + ' 拒绝展示并按原回执重试');
    }
    const before = details.length;
    await show({ ...old, id: '' });
    await dialog.getByText(/项目回执不完整/).waitFor();
    assert.equal(details.length, before);
    await close();
    checks.push('不完整的回执不会请求捕获列表或其他正文');
    async function delayOld() {
      scenario = 'late';
      const started = page.waitForRequest(origin + base + '/projects/' + project.id + '/captures/' + old.id);
      await show(old);
      await started;
      await dialog.getByRole('status').waitFor();
    }
    await delayOld();
    scenario = 'normal';
    await show(recent);
    await read(recent);
    gate.resolve();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await read(recent);
    await close();
    checks.push('晚到响应不覆盖新记录');
    gate = Promise.withResolvers();
    await delayOld();
    await close();
    gate.resolve();
    scenario = 'normal';
    await page.evaluate(() => window.showReceipt());
    assert.equal(await dialog.count(), 0);
    checks.push('读取中关闭后不回弹');
    await show(old);
    await read(old);
    const reads = details.length;
    await page.evaluate(() => window.switchAccount('other-synthetic'));
    await dialog.waitFor({ state: 'hidden' });
    await page.locator('.project-progress-mobile-controls select').waitFor({ state: 'attached' });
    await page.evaluate(() => window.switchAccount('synthetic'));
    await page.locator('.project-progress-mobile-controls select').waitFor({ state: 'attached' });
    assert.equal(await dialog.count(), 0);
    assert.equal(details.length, reads);
    checks.push('换账号及切回时不复用旧回执');
    assert.deepEqual(errors, []);
    results.push({ width, height, checks, errors, reads: details.length });
    console.log('PASS', width, height, checks.length);
  } catch (error) {
    console.error(width, scenario, checks.length, errors);
    await shot('failure').catch(() => {});
    throw error;
  } finally {
    gate.resolve();
    await context.unrouteAll({ behavior: 'wait' });
    await context.close();
  }
}

// Test the complete Explore -> PA handoff against disposable accounts and SQLite.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const distDir = resolve(process.argv[2] || join(repoRoot, 'dist'));
const output = resolve(process.argv[3] || '/tmp/astral-memory-link');
await mkdir(output, { recursive: true });
const chromium = await loadChromium();
const browser = await chromium.launch({ executablePath: chromePath });
const results = [],
  failures = [];
async function scenario(width, mode) {
  const app = await startOfflineApp({ repoRoot, distDir, tag: 'memorylink' });
  const mobile = width < 600;
  const context = await browser.newContext({
    viewport: { width, height: mobile ? 700 : 820 },
    isMobile: mobile,
    hasTouch: mobile,
    reducedMotion: 'reduce',
  });
  const problems = [],
    reads = [],
    changes = [];
  async function api(path, body, method = 'POST') {
    const response = await fetch(app.server + '/api' + path, {
      method,
      headers: { Authorization: 'Bearer ' + app.owner.token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.ok(response.ok, path + ' ' + response.status);
    return response.json();
  }
  const name = width + '-' + mode;
  try {
    const insight = '来自第二份潮汐笔记的洞见。';
    await api('/explore/conversations', {
      title: '潮汐笔记',
      importText: '本地合成材料，研究海岸潮汐。',
      relation: 'root',
    });
    await api('/memory', {
      id: randomUUID(),
      key: '探索 · 潮汐笔记',
      content: '同主题的另一份记录',
      kind: 'inference',
    });
    await signInContext(context, { ...app, theme: mobile ? 'dark' : 'light' });
    const page = await context.newPage();
    page.setDefaultTimeout(7000);
    page.on('pageerror', (e) => problems.push(e.message));
    let id;
    await context.route(/^https?:/, (route) => {
      const req = route.request(),
        url = new URL(req.url());
      if (url.origin !== app.server) {
        problems.push('external request');
        return route.abort();
      }
      const path = url.pathname;
      if (/^\/api\/(memory|learning|explore)(\/|$)/.test(path)) {
        if (req.method() !== 'GET') changes.push([req.method(), path]);
        if (path === '/api/memory' && req.method() === 'POST') id = req.postDataJSON().id;
        if (id && path === '/api/memory/' + id && req.method() === 'GET') {
          reads.push(path);
          if (mode === 'retry' && reads.length === 1)
            return route.fulfill({ status: 503, json: { error: '暂时读取失败' } });
        }
      }
      return route.continue();
    });
    const nav = page.locator(mobile ? '.mobile-bottom-nav' : 'aside.sidebar');
    const go = (name) => nav.getByRole('button', { name }).click();
    const button = (el, name) => el.getByRole('button', { name, exact: true });
    await page.goto(app.server);
    await page.locator('.pa-conversation').waitFor();
    await go(/^探索$/);
    await button(page, '整理与沉淀').click();
    const drawer = page.getByRole('dialog', { name: '整理与沉淀' });
    await drawer.getByLabel('核心洞见').fill(insight);
    await drawer.getByLabel('同步到账号记忆').check();
    await button(drawer, '确认同步').click();
    await drawer.getByText('记忆已保存').waitFor();
    assert.ok(id);
    const original = '/memory/' + id;
    const edited = '另一端更新的潮汐记录';
    if (mode === 'edited')
      await api(
        original,
        { key: '最新标题', content: edited, kind: 'inference', revision: 1 },
        'PATCH',
      );
    if (mode === 'deleted') await api(original, { revision: 1 }, 'DELETE');
    await button(drawer, '查看账号回忆').click();
    const detail = page.getByRole('dialog', { name: '探索回忆' });
    await detail.waitFor();
    const field = detail.getByLabel('记忆内容');
    if (mode === 'retry') {
      await detail.getByText('暂时读取失败').waitFor();
      assert.equal(await field.count(), 0);
      await button(detail, '重新读取').click();
    }
    if (mode === 'deleted') {
      await detail.getByText(/不存在|已不可见/).waitFor();
      assert.equal(await field.count(), 0);
      assert.equal(await button(detail, '保存修改').count(), 0);
    } else {
      await field.waitFor();
      assert.equal(await field.inputValue(), mode === 'edited' ? edited : insight);
      assert.ok(await button(detail, '保存修改').isDisabled());
    }
    assert.ok(
      await detail.evaluate(
        (el) =>
          el.scrollWidth <= el.clientWidth && document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await page.screenshot({ path: join(output, name + '.png'), animations: 'disabled' });
    await page.keyboard.press('Escape');
    await detail.waitFor({ state: 'hidden' });
    assert.ok(
      await button(page.locator('.pa-conversation'), '回忆').evaluate(
        (el) => document.activeElement === el,
      ),
    );
    await go(/^探索$/);
    await button(page, '整理与沉淀').waitFor();
    await go(/^星屿(?:，|$)/);
    await page.locator('.pa-conversation').waitFor();
    assert.equal(await detail.count(), 0);
    assert.deepEqual(reads, Array(mode === 'retry' ? 2 : 1).fill('/api' + original));
    assert.deepEqual(changes, [['POST', '/api/memory']]);
    assert.deepEqual(problems, []);
    results.push({
      width,
      mode,
      reads: reads.length,
      writes: changes.length,
      focus: true,
      reopened: false,
    });
  } finally {
    await context.close();
    await app.close();
  }
}
try {
  for (const [width, mode] of [
    [320, 'edited'],
    [390, 'retry'],
    [1280, 'deleted'],
    [1280, 'normal'],
  ]) {
    try {
      await scenario(width, mode);
    } catch (e) {
      console.error(width, mode, e);
      failures.push({ width, mode, error: String(e) });
    }
  }
  await writeFile(
    join(output, 'results.json'),
    JSON.stringify({ results, failures }, null, 2) + '\n',
  );
  assert.deepEqual(failures, []);
  console.log(JSON.stringify(results));
} finally {
  await browser.close();
}

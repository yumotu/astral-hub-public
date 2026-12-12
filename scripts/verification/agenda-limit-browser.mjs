// Chromium and an isolated loopback server. All entries belong to a disposable synthetic account.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const distDir = resolve(process.argv[2] || join(repoRoot, 'dist'));
const output = resolve(process.argv[3] || '/tmp/astral-agenda-limits');
await mkdir(output, { recursive: true });
const chromium = await loadChromium();
const browser = await chromium.launch({ executablePath: chromePath });
const results = [], failures = [];
const path = '/api/superagent/agenda';
const button = (root, name) => root.getByRole('button', { name, exact: true });

async function run(width, height, scenario) {
  const app = await startOfflineApp({ repoRoot, distDir, tag: 'agendalimit' });
  const mobile = width < 600;
  const ctx = await browser.newContext({ viewport: { width, height }, isMobile: mobile, hasTouch: mobile });
  try {
    const writes = [], lookups = [], issues = [];
    const endpoint = app.server + path;
    async function api(method = 'GET', body, id) {
      const res = await fetch(endpoint + (id ? '/' + id : ''), {
        method, headers: { Authorization: 'Bearer ' + app.owner.token, 'Content-Type': 'application/json' },
        body: body && JSON.stringify(body),
      });
      assert.ok(res.ok, method + ' returned ' + res.status);
      return res.json();
    }
    const rows = async () => (await api()).items;
    const remove = '仅归档这条合成事项';
    const title = '本次新增 ' + width;
    if (scenario === 'capacity') {
      await api('POST', { id: randomUUID(), kind: 'todo', title: remove });
      for (let n = (await rows()).length; n < 500; n++) {
        await api('POST', { id: randomUUID(), kind: 'event', title: '容量校验 ' + n, date: '2099-11-01' });
      }
      assert.equal((await rows()).length, 500);
    }
    await signInContext(ctx, { ...app, theme: mobile ? 'dark' : 'light' });
    const page = await ctx.newPage();
    page.setDefaultTimeout(6000);
    page.on('pageerror', error => issues.push(error.message));
    await ctx.route(/^https?:/, route => {
      if (new URL(route.request().url()).origin === app.server) return route.continue();
      issues.push('external request');
      return route.abort();
    });
    page.on('request', req => {
      if (req.method() !== 'POST') return;
      if (req.url() === endpoint) writes.push(req.postDataJSON());
      if (req.url() === endpoint + '/creation-receipt') lookups.push(req.postDataJSON());
    });
    const dialog = page.getByRole('dialog', { name: '日程与待办' });
    const form = dialog.getByRole('form');
    const entry = button(page.locator('.pa-conversation'), '日程');
    async function checkStatus(label) {
      assert.match(await entry.innerText(), label);
      assert.ok(await entry.evaluate(el => {
        const bar = el.closest('.pa-header');
        return bar.scrollWidth <= bar.clientWidth && document.documentElement.scrollWidth <= innerWidth &&
          [...bar.querySelectorAll('button')].every(b => {
            const bounds = b.getBoundingClientRect();
            return bounds.left >= 0 && bounds.right <= innerWidth && b.scrollWidth <= b.clientWidth;
          });
      }), '日程状态应完整可见且不得挤出其他入口');
      await page.screenshot({ path: join(output, width + '-summary.png'), animations: 'disabled' });
    }
    const notes = '暂存后不应丢失的备注';
    async function shot(name) {
      assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth && document.documentElement.scrollWidth <= innerWidth));
      await page.screenshot({ path: join(output, width + '-' + name + '.png'), animations: 'disabled' });
    }
    await page.goto(app.server);
    await entry.click();
    await button(dialog, '待办').click();
    await button(dialog, '新增待办').click();
    await form.getByLabel('名称').fill(title);
    await form.getByLabel('备注').fill(notes);
    if (scenario === 'capacity') {
      await button(form, '保存').click();
      await form.getByText(/500 条未归档/).waitFor();
      assert.ok(await form.getByLabel('名称').isEditable());
      await shot('full');
      await button(form, '暂存并整理').click();
      await form.waitFor({ state: 'hidden' });
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      await checkStatus(/草稿/);
      await entry.click();
      await button(dialog, '待办').click();
      await button(dialog, '编辑 ' + remove).click();
      await button(form, '归档').click();
      await button(form, '确认归档').click();
      await form.waitFor({ state: 'hidden' });
      assert.equal((await rows()).length, 499);
      await button(dialog, '继续填写').click();
      assert.equal(await form.getByLabel('名称').inputValue(), title);
      assert.equal(await form.getByLabel('备注').inputValue(), notes);
      await button(form, '保存').click();
      await form.waitFor({ state: 'hidden' });
      assert.equal((await rows()).length, 500);
      assert.equal((await rows()).filter(row => row.id === writes[0].id).length, 1);
      assert.equal(lookups.length, 0);
    } else {
      await page.route(endpoint, async route => {
        const res = await route.fetch();
        assert.equal(res.status(), 201);
        await route.fulfill({ status: 503, json: { error: '模拟回执中断' } });
      }, { times: 1 });
      await button(form, '保存').click();
      await button(form, '重试原请求').waitFor();
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      await checkStatus(/待核对/);
      await entry.click();
      const id = writes[0].id;
      const { revision } = (await rows()).find(row => row.id === id);
      if (scenario === 'archived') {
        await api('DELETE', { revision }, id);
        await button(form, '重试原请求').click();
        await dialog.getByText(/原事项已归档/).waitFor();
        assert.equal(await form.count(), 0);
        assert.equal((await rows()).some(row => row.id === id), false);
        assert.deepEqual(lookups, [writes[0]]);
      } else {
        const changed = '另一端已改名';
        await api('PATCH', { revision, title: changed }, id);
        await button(form, '重试原请求').click();
        await form.getByText(/另一端已改名/).waitFor();
        assert.equal(await form.getByLabel('名称').inputValue(), title);
        assert.equal(await dialog.getByText('已添加待办。', { exact: true }).count(), 0);
        await shot('edited');
        await button(form, '采用服务器版本').click();
        assert.equal(await form.getByLabel('名称').inputValue(), changed);
        await button(form, '取消').click();
        assert.equal(lookups.length, 0);
      }
    }
    assert.equal(writes.length, 2);
    assert.deepEqual(writes[1], writes[0]);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    assert.equal((await entry.innerText()).trim(), '日程');
    assert.deepEqual(issues, []);
    results.push({ width, height, scenario, posts: writes.length, lookups: lookups.length, active: (await rows()).length });
  } finally {
    await ctx.close();
    await app.close();
  }
}
try {
  for (const args of [[320, 680, 'capacity'], [390, 844, 'archived'], [1360, 900, 'edited']]) {
    try { await run(...args); }
    catch (error) { failures.push({ width: args[0], error: String(error) }); console.error(args[0], error); }
  }
  await writeFile(join(output, 'results.json'), JSON.stringify({ results, failures }, null, 2) + '\n');
  assert.deepEqual(failures, []);
  console.log(JSON.stringify(results));
} finally {
  await browser.close();
}

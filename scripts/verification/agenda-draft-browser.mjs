// Run after npm run build. Synthetic account, real loopback API and SQLite, no external services.
import assert from 'node:assert/strict';
import { agendaTrigger } from './pa-agenda-entry.mjs';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const distDir = resolve(process.argv[2] || join(repoRoot, 'dist'));
const output = resolve(process.argv[3] || '/tmp/astral-agenda-drafts');
await mkdir(output, { recursive: true });
const chromium = await loadChromium();
const browser = await chromium.launch({ executablePath: chromePath });
const results = [];
const failures = [];
const path = '/api/superagent/agenda';

async function run(width, height) {
  const app = await startOfflineApp({ repoRoot, distDir, tag: 'agenda-draft' });
  const mobile = width < 600;
  const ctx = await browser.newContext({ viewport: { width, height }, isMobile: mobile, hasTouch: mobile });
  const writes = [], errors = [];
  try {
    await signInContext(ctx, { ...app, theme: mobile ? 'dark' : 'light' });
    const page = await ctx.newPage();
    page.setDefaultTimeout(6500);
    page.on('pageerror', error => errors.push(error.message));
    await ctx.route(/^https?:/, route => {
      const url = new URL(route.request().url());
      if (url.origin === app.server) return route.continue();
      errors.push('unexpected origin: ' + url.origin);
      return route.abort();
    });
    page.on('request', req => {
      const url = new URL(req.url());
      if ((url.pathname === path || url.pathname.startsWith(path + '/')) && req.method() !== 'GET')
        writes.push({ method: req.method(), body: req.postDataJSON() });
    });
    async function api(method, body, id = '') {
      const res = await fetch(app.server + path + (id ? '/' + id : ''), {
        method, headers: { Authorization: 'Bearer ' + app.owner.token, 'Content-Type': 'application/json' },
        body: body && JSON.stringify(body),
      });
      assert.ok(res.ok, 'synthetic API ' + method + ' returned ' + res.status);
      return res.json();
    }
    const date = await page.evaluate(() => {
      const now = new Date();
      return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    });
    const { item } = await api('POST', { id: randomUUID(), title: '原定的阅读讨论', date, time: '14:00', kind: 'event' });
    await page.goto(app.server);
    const button = (root, name) => root.getByRole('button', { name, exact: true });
    const open = await agendaTrigger(page);
    await open.click();
    const dialog = page.getByRole('dialog', { name: '日程与待办' });
    const form = dialog.getByRole('form');
    const reopen = async () => {
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      await open.click();
      await dialog.waitFor();
    };
    const name = form.getByLabel('名称'), notes = form.getByLabel('备注');
    async function shot(stage) {
      assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth && document.documentElement.scrollWidth <= innerWidth));
      await page.screenshot({ path: join(output, width + '-' + stage + '.png'), animations: 'disabled' });
    }
    const verifyTabs = async (current, other) => {
      const draft = await notes.inputValue();
      await button(dialog, current).click();
      assert.ok(await form.isVisible(), '点击当前标签不能丢失表单');
      assert.equal(await notes.inputValue(), draft);
      assert.ok(await button(dialog, other).isDisabled());
    };
    await button(dialog, '编辑 ' + item.title).click();
    await notes.fill('我的备注不能被覆盖');
    await verifyTabs('日历', '待办');
    if (width === 320) {
      await reopen();
      assert.equal(await notes.inputValue(), '我的备注不能被覆盖');
    }
    const moved = (await api('PATCH', { revision: item.revision, date: '2100-02-03', time: '16:45',
      title: '另一端已改期' }, item.id)).item;
    const conflict = page.waitForResponse(res => res.request().method() === 'PATCH' && res.url().endsWith(path + '/' + item.id));
    await button(form, '保存').click();
    assert.equal((await conflict).status(), 409);
    const read = page.waitForResponse(res => res.request().method() === 'GET' && new URL(res.url()).pathname === path);
    await button(dialog, '重新读取').click();
    assert.equal((await read).url(), app.server + path, '冲突后必须跨月定位原编号');
    await button(dialog, '采用服务器版本').waitFor();
    assert.equal(await notes.inputValue(), '我的备注不能被覆盖');
    assert.equal(await name.inputValue(), item.title);
    assert.equal(writes.length, 1);
    await shot('conflict');
    await button(dialog, '保留我的修改').click();
    assert.equal(await name.inputValue(), moved.title);
    assert.equal(await form.getByLabel('日期').inputValue(), moved.date);
    assert.equal(await form.getByLabel('时间').inputValue(), moved.time);
    assert.equal(await notes.inputValue(), '我的备注不能被覆盖');
    await button(form, '保存').click();
    await form.waitFor({ state: 'hidden' });
    assert.equal(writes[1].body.revision, moved.revision);
    const saved = (await api('GET')).items.find(row => row.id === item.id);
    assert.equal(saved.notes, '我的备注不能被覆盖');
    assert.equal(saved.date, moved.date);
    assert.equal(saved.revision, moved.revision + 1);
    await button(dialog, '编辑 ' + moved.title).click();
    await notes.fill('第二次本地编辑');
    const latest = (await api('PATCH', { revision: saved.revision, notes: '服务器新备注' }, item.id)).item;
    await button(form, '保存').click();
    await button(dialog, '重新读取').click();
    await button(dialog, '采用服务器版本').click();
    assert.equal(await notes.inputValue(), latest.notes);
    await button(form, '取消').click();
    assert.equal(writes.length, 3);
    await button(dialog, '待办').click();
    await button(dialog, '新增待办').click();
    await name.fill('保留首次提交编号');
    await notes.fill('第一次提交已落账，回执丢失');
    await verifyTabs('待办', '日历');
    await ctx.setOffline(true);
    await page.waitForFunction(() => !navigator.onLine);
    await button(form, '保存').click();
    await dialog.getByText(/当前离线，尚未发送本次请求/).waitFor();
    assert.ok(await name.isEditable());
    assert.equal(writes.length, 3);
    await ctx.setOffline(false);
    await page.waitForFunction(() => navigator.onLine);
    await page.route('**' + path, async route => {
      if (route.request().method() !== 'POST') return route.fallback();
      const saved = await route.fetch();
      assert.equal(saved.status(), 201);
      await route.fulfill({ status: 503, json: { error: '模拟回执丢失' } });
    }, { times: 1 });
    await button(form, '保存').click();
    await button(dialog, '重新读取').waitFor();
    assert.equal(writes.length, 4);
    const sent = writes.at(-1).body;
    await reopen();
    assert.ok(await form.isVisible(), '关窗再开须保留尚未核对的原请求');
    assert.equal(await notes.inputValue(), sent.notes);
    assert.ok(!(await name.isEditable()));
    assert.ok(await page.evaluate(text => ![localStorage, sessionStorage].some(
      storage => JSON.stringify(storage).includes(text)), sent.notes));
    assert.equal(writes.length, 4);
    await page.route('**' + path, async route => {
      assert.equal(route.request().method(), 'GET');
      await route.fulfill({ json: { items: [] } });
    }, { times: 1 });
    await button(dialog, '重新读取').click();
    await dialog.getByText(/暂未查到原提交/).waitFor();
    assert.equal(await name.inputValue(), sent.title);
    assert.equal(await notes.inputValue(), sent.notes);
    assert.ok(!(await name.isEditable()));
    await shot('uncertain');
    await button(dialog, '重试原请求').click();
    await form.waitFor({ state: 'hidden' });
    assert.equal(writes.length, 5);
    assert.deepEqual(writes.at(-1), writes.at(-2));
    const rows = (await api('GET')).items.filter(row => row.title === sent.title);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, sent.id);
    await reopen();
    assert.equal(await form.count(), 0);
    await button(dialog, '待办').click();
    await button(dialog, '新增待办').click();
    await name.fill('只读找回已创建的事项');
    await page.route('**' + path, async route => {
      const committed = await route.fetch();
      assert.equal(committed.status(), 201);
      await route.fulfill({ status: 503, json: { error: '回执超时' } });
    }, { times: 1 });
    await button(form, '保存').click();
    await button(dialog, '重新读取').click();
    await button(dialog, '采用服务器版本').click();
    await dialog.getByRole('form', { name: '编辑事项' }).waitFor();
    assert.equal(await name.inputValue(), '只读找回已创建的事项');
    assert.equal(writes.length, 6);
    assert.deepEqual(errors, []);
    results.push({ width, height, merged: true, adopted: true, offlineNoWrite: true, sameRequest: true,
      savedOnce: true, readOnlyRecovery: true, reopened: true, writes: writes.length });
  } finally {
    await ctx.close();
    await app.close();
  }
}
try {
  for (const [width, height] of [[320, 680], [390, 844], [1360, 900]]) {
    try { await run(width, height); }
    catch (error) { failures.push({ width, error: String(error) }); console.error(width, error); }
  }
  await writeFile(join(output, 'results.json'), JSON.stringify({ results, failures }, null, 2) + '\n');
  assert.deepEqual(failures, []);
  console.log(JSON.stringify(results));
} finally {
  await browser.close();
}

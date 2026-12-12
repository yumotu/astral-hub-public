// Temporary accounts and a real loopback SQLite store. Only the fixture client may write.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const distDir = resolve(process.argv[2] || join(repoRoot, 'dist'));
const output = resolve(process.argv[3] || '/tmp/astral-agenda-find');
await mkdir(output, { recursive: true });
const chromium = await loadChromium();
const browser = await chromium.launch({ executablePath: chromePath });
const results = [];
const button = (root, name) => root.getByRole('button', { name, exact: true });

async function run(width, height, theme) {
  const app = await startOfflineApp({ repoRoot, distDir, tag: 'agendafind' });
  const ctx = await browser.newContext({ viewport: { width, height }, isMobile: width < 600, hasTouch: width < 600 });
  const page = await ctx.newPage();
  page.setDefaultTimeout(5000);
  const issues = [];
  const url = app.server + '/api/superagent/agenda';
  let reads = 0, fail = false;
  try {
    async function fixture(method, body, id) {
      const response = await fetch(url + (id ? '/' + id : ''), {
        method, headers: { Authorization: 'Bearer ' + app.owner.token, 'Content-Type': 'application/json' },
        body: body && JSON.stringify(body),
      });
      assert.ok(response.ok, method + ' ' + response.status);
      return response.json();
    }
    // startOfflineApp seeds a workbench calendar. Establish a genuine empty snapshot first.
    for (const { id, revision } of (await fixture('GET')).items) await fixture('DELETE', { revision }, id);
    assert.equal((await fixture('GET')).items.length, 0);
    await signInContext(ctx, { ...app, theme });
    page.on('pageerror', error => issues.push(error.message));
    await ctx.route(/^https?:/, route => {
      const req = route.request();
      if (new URL(req.url()).origin !== app.server) {
        issues.push('external request');
        return route.abort();
      }
      if (req.url().startsWith(url) && req.method() !== 'GET') {
        issues.push('unexpected agenda mutation');
        return route.abort();
      }
      if (req.url() === url) {
        reads++;
        if (fail) return route.fulfill({ status: 503, json: { error: '合成短暂故障' } });
      }
      return route.continue();
    });
    const parent = page.getByRole('dialog', { name: '日程与待办' });
    const open = button(parent, '跨月查找');
    const find = page.getByRole('dialog', { name: '跨月查找' });
    const search = find.getByRole('textbox');
    const list = find.locator('.sa-agenda-find-list');
    const form = parent.getByRole('form', { name: '编辑事项' });
    async function shot(label) {
      assert.ok(await find.evaluate(el => el.scrollWidth <= el.clientWidth && document.documentElement.scrollWidth <= innerWidth &&
        el.getBoundingClientRect().left >= 0 && el.getBoundingClientRect().right <= innerWidth &&
        [...el.querySelectorAll('button')].every(b => b.scrollWidth <= b.clientWidth)), 'horizontal overflow');
      await page.screenshot({ path: join(output, width + '-' + label + '.png'), animations: 'disabled' });
    }
    await page.goto(app.server);
    await button(page.locator('.pa-conversation'), '日程').click();
    await open.click();
    await find.getByText('还没有日程或待办').waitFor();
    assert.ok(await search.evaluate(e => e === document.activeElement));
    await shot('empty');
    await page.keyboard.press('Escape');
    await find.waitFor({ state: 'hidden' });
    assert.ok(await open.evaluate(e => e === document.activeElement));
    const title = '周末读书会';
    const a = randomUUID(), b = randomUUID(), completed = randomUUID();
    await fixture('POST', { id: a, title, kind: 'event', notes: 'ＡＢＣ 一号', date: '2099-02-03' });
    await fixture('POST', { id: b, title, kind: 'event', notes: 'ＡＢＣ 二号', date: '2099-05-03' });
    await fixture('POST', { id: completed, title: '校对年表', kind: 'todo' });
    await fixture('PATCH', { revision: 1, done: true }, completed);
    await fixture('POST', { id: randomUUID(), title: '未排期的研究', kind: 'todo', notes: '长备注'.repeat(350) });
    for (let i = 0; i < 21; i++) await fixture('POST', { id: randomUUID(), title: '普通待办 ' + i, kind: 'todo' });
    fail = true;
    await open.click();
    await find.getByText(/未能读取最新日程/).waitFor();
    await search.fill('abc');
    await shot('retry');
    fail = false;
    await button(find, '重新读取').click();
    await find.getByText('2 条').waitFor();
    const beforeFilter = reads;
    await search.fill('无此条目');
    await find.getByText('没有匹配的事项').waitFor();
    await search.fill('');
    await button(list, '显示更多').click();
    assert.equal(await list.getByRole('button').count(), 25);
    await find.getByLabel('只看未完成').check();
    await find.getByText('24 条').waitFor();
    await search.fill('年表');
    await find.getByText('没有匹配的事项').waitFor();
    await search.fill('读书会 abc');
    await find.getByText('2 条').waitFor();
    await shot('months');
    assert.equal(reads, beforeFilter);
    await fixture('DELETE', { revision: 1 }, a);
    await list.getByText(/一号/).click();
    await find.getByText(/已归档或不可用/).waitFor();
    assert.equal(await list.getByRole('button').count(), 1);
    await fixture('PATCH', { revision: 1, date: '2100-08-03', notes: '新备注' }, b);
    await list.getByText(/二号/).click();
    await form.waitFor();
    assert.equal(await form.getByLabel('日期').inputValue(), '2100-08-03');
    assert.equal(await form.getByLabel('备注').inputValue(), '新备注');
    assert.ok(await form.getByLabel('名称').evaluate(e => e === document.activeElement));
    await form.getByLabel('备注').fill('本机未保存');
    assert.ok(await open.isDisabled());
    await button(form, '取消').click();
    await open.click();
    await search.fill('未排期的研究');
    await list.getByText('未排期的研究').click();
    assert.equal(await form.getByLabel('日期').inputValue(), '');
    assert.equal(await button(parent, '待办').getAttribute('aria-pressed'), 'true');
    await button(form, '取消').click();
    await open.click();
    await search.fill('未排期的研究');
    await list.getByText('未排期的研究').waitFor();
    const entered = Promise.withResolvers(), release = Promise.withResolvers(), settled = Promise.withResolvers();
    await page.route(url, async route => {
      const response = await route.fetch();
      entered.resolve();
      await release.promise;
      try { await route.fulfill({ response }); } finally { settled.resolve(); }
    }, { times: 1 });
    try {
      await list.getByText('未排期的研究').click();
      await entered.promise;
      const handled = await page.evaluate(() => !window.dispatchEvent(new Event('astral-native-back', { cancelable: true })));
      assert.equal(handled, true);
      await find.waitFor({ state: 'hidden' });
    } finally {
      release.resolve();
    }
    await settled.promise;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.ok(await open.evaluate(e => e === document.activeElement));
    assert.equal(await form.count(), 0);
    assert.deepEqual(issues, []);
    results.push({ width, height, theme, fullReads: reads, filterRequests: 0, writesFromPage: 0,
      empty: true, recovered503: true, archived: true, moved: true, undated: true, keyboardFocus: true, lateResultDismissed: true });
  } catch (error) {
    await page.screenshot({ path: join(output, width + '-failure.png') });
    throw error;
  } finally {
    await ctx.close();
    await app.close();
  }
}

try {
  for (const args of [[320, 640, 'light'], [390, 844, 'dark'], [1280, 800, 'light']]) await run(...args);
  await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2) + '\n');
  console.log(JSON.stringify(results));
} finally {
  await browser.close();
}

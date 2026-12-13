// Cross-tab capture recovery with a real project directory, HTTP and disposable SQLite.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';
import { installShareBridge } from './capture-share-bridge.mjs';

const distDir = resolve(process.argv[2] || 'dist');
const output = resolve(process.argv[3] || join(tmpdir(), 'astral-project-recovery'));
await mkdir(output, { recursive: true });
const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const chromium = await loadChromium();
const browser = await chromium.launch({ executablePath: chromePath, headless: true });
const results = [];
try {
  for (const width of [390, 1360]) await check(width);
  await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2));
} finally {
  await browser.close();
}

async function check(width) {
  const app = await startOfflineApp({ repoRoot, distDir, tag: 'projectrecovery' });
  const ctx = await browser.newContext({
    viewport: { width, height: 844 },
    serviceWorkers: 'block',
  });
  const base = '/api/assistant/project-progress';
  const management = '/api/assistant/project-management';
  const post = base + '/captures';
  const errors = [],
    outgoing = [],
    writes = [];
  const held = Promise.withResolvers();
  const release = Promise.withResolvers();
  const name = '同名项目';
  const first = '11223344-5656-4789-8910-1111abcdef00';
  const second = '11223344-5656-4789-8910-2222abcdef00';
  const api = async (path, body) => {
    const response = await fetch(app.server + path, {
      headers: { Authorization: 'Bearer ' + app.owner.token, 'Content-Type': 'application/json' },
      method: body ? 'POST' : 'GET',
      body: JSON.stringify(body),
    });
    assert.ok(response.ok, path + ' ' + response.status);
    return response.json();
  };
  let reverse = false;
  await signInContext(ctx, { ...app, theme: width === 390 ? 'dark' : 'light' });
  await ctx.addInitScript(installShareBridge);
  await ctx.route('**/*', async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    if (url.origin !== app.server && !['blob:', 'data:'].includes(url.protocol)) {
      outgoing.push(url.origin);
      return route.abort();
    }
    if (url.pathname === base && reverse) {
      const response = await route.fetch();
      return route.fulfill({ json: { projects: (await response.json()).projects.reverse() } });
    }
    if (url.pathname === post && req.method() === 'POST') {
      const response = await route.fetch();
      const body = req.postDataJSON();
      writes.push({ project: body.projectId, capture: body.captureId, status: response.status() });
      if (writes.length === 1) {
        held.resolve();
        await release.promise;
      }
      if (writes.length === 3) return route.fulfill({ status: 503, json: { error: '模拟丢回执' } });
      return route.fulfill({ response });
    }
    return route.continue();
  });
  const button = (root, name) => root.getByRole('button', { name, exact: true });
  const open = (page) => page.locator('button.capture-inbox-trigger:visible').first().click();
  const inbox = (page) => page.getByRole('dialog', { name: '待整理' });
  const page = await ctx.newPage();
  const other = await ctx.newPage();
  const box = inbox(page);
  const choose = box.getByLabel('目标项目');
  const share = async (text) => {
    await page.evaluate(
      ([id, text]) => window.captureDeliveryBridge.share(id, text),
      [randomUUID(), text],
    );
    await page.waitForFunction(
      (text) =>
        Array.from(document.querySelectorAll('.assistant-composer textarea')).some(
          (el) => el.offsetWidth > 0 && el.value === text,
        ),
      text,
    );
    await open(page);
    await button(box, '保存到待整理').click();
    await button(box, '写入项目').click();
  };
  try {
    for (const requestId of [first, second]) await api(base + '/projects', { name, requestId });
    const linkedName = '工作台验收项目';
    const linked = (await api(base)).projects.find((p) => p.name === linkedName);
    const managed = (await api(management)).projects.find((p) => p.name === linkedName);
    const target = { origin: managed.target.origin, projectId: managed.target.projectId };
    for (const tab of [page, other]) {
      tab.setDefaultTimeout(7000);
      tab.on('pageerror', (e) => errors.push(e.message));
      await tab.goto(app.server);
      await tab.waitForFunction(() => window.captureDeliveryBridge?.ready());
    }
    const text = '原项目移除后，仍保留原文';
    await share(text);
    await choose.selectOption(linked.id);
    await box.getByLabel('标题').fill('本人编辑的标题');
    const removed = (await api(management + '/remove', { target, revision: managed.revision }))
      .project;
    await button(box, '确认写入项目').click();
    await open(other);
    await button(inbox(other), '重试原请求').click();
    await other.waitForFunction(async () =>
      (await navigator.locks.query()).pending.some((lock) => lock.name.includes(':delivery:')),
    );
    await held.promise;
    assert.deepEqual(
      writes.map((r) => r.status),
      [404],
    );
    release.resolve();
    for (const root of [box, inbox(other)]) {
      await root.getByText(/已确认未写入/).waitFor();
      await root.getByText(text, { exact: true }).waitFor();
      assert.ok(await button(root, '带到探索').isEnabled());
      assert.ok(await button(root, '从本机移除').isEnabled());
    }
    await page.screenshot({ path: join(output, 'retained-' + width + '.png') });
    await button(box, '关闭待整理').click();
    await open(page);
    await button(box, '写入项目').click();
    await choose.waitFor();
    assert.equal(await choose.inputValue(), '');
    assert.ok(await button(box, '确认写入项目').isDisabled());
    assert.equal(await box.getByLabel('标题').inputValue(), '本人编辑的标题');
    const a = name + ' · 编号 1111abcdef00';
    const b = name + ' · 编号 2222abcdef00';
    const searchButton = button(box, '查找项目');
    const finder = box.getByRole('dialog', { name: '查找项目' });
    const query = finder.getByRole('searchbox');
    await searchButton.click();
    await query.fill(name);
    assert.equal(await finder.locator('.choice-list button').count(), 2);
    await query.press('Enter');
    assert.equal(await choose.inputValue(), '');
    assert.equal(writes.length, 1, 'a lookup is not a delivery');
    await page.screenshot({
      path: join(output, 'lookup-' + width + '.png'),
      animations: 'disabled',
    });
    await page.keyboard.press('Escape');
    assert.equal(await query.inputValue(), '');
    // A native cancel event on an inner dialog must never close the inbox.
    await finder.evaluate((el) => el.dispatchEvent(new Event('cancel', { cancelable: true })));
    await finder.waitFor({ state: 'hidden' });
    assert.ok(await box.isVisible());
    assert.ok(await searchButton.evaluate((el) => document.activeElement === el));
    assert.equal(await box.getByLabel('标题').inputValue(), '本人编辑的标题');
    await searchButton.click();
    await query.fill('2222abcdef00');
    await query.press('Enter');
    assert.equal(await choose.inputValue(), second);
    await box.getByText('将写入「' + b + '」').waitFor();
    assert.equal(writes.length, 1);
    await choose.selectOption({ label: a });
    await searchButton.click();
    await query.fill('1111abcdef00');
    await query.press('Enter');
    assert.equal(await choose.evaluate((el) => new FormData(el.form).get('projectId')), first);
    assert.equal(writes.length, 1);
    await button(box, '关闭待整理').click();
    reverse = true;
    await open(page);
    await choose.waitFor();
    assert.equal(await choose.inputValue(), first);
    await box.getByText('将写入「' + a + '」').waitFor();
    assert.equal(await choose.locator('option[value="' + second + '"]').textContent(), b);
    assert.ok(await box.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    await page.screenshot({ path: join(output, 'selection-' + width + '.png') });
    await button(box, '确认写入项目').click();
    await box.getByText('已写入项目', { exact: true }).waitFor();
    assert.deepEqual(
      writes.map((r) => r.status),
      [404, 201],
    );
    assert.equal(writes[1].capture, writes[0].capture);
    const counts = new Map((await api(base)).projects.map((p) => [p.id, p.captureCount]));
    assert.equal(counts.get(first), 1);
    assert.equal(counts.get(second), 0);
    await button(box, '关闭待整理').click();

    const restored = (await api(management + '/restore', { target, revision: removed.revision }))
      .project;
    await share('已保存但回执中断');
    await choose.selectOption(linked.id);
    await button(box, '确认写入项目').click();
    await box.getByText(/模拟丢回执/).waitFor();
    await api(management + '/remove', { target, revision: restored.revision });
    await button(box, '重试原请求').click();
    await box.getByText('已写入项目', { exact: true }).nth(1).waitFor();
    assert.deepEqual(
      writes.map((r) => r.status),
      [404, 201, 201, 200],
    );
    assert.equal(writes[2].capture, writes[3].capture);
    await button(box, '关闭待整理').click();
    const nav = page.locator(
      width < 768 ? 'nav.mobile-bottom-nav' : 'aside.sidebar nav[aria-label="主导航"]',
    );
    await nav.getByRole('button', { name: /^工作台/ }).click();
    const panel = page.getByRole('region', { name: '项目进度' });
    for (const label of [a, b]) {
      if (width < 768) await panel.getByLabel('选择项目').selectOption({ label });
      else await panel.getByRole('button', { name: new RegExp(label) }).click();
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(outgoing, []);
    results.push({ width, statuses: writes.map((r) => r.status), errors, outgoing });
    console.log('PASS', width);
  } catch (error) {
    await page.screenshot({ path: join(output, 'failure-' + width + '.png') });
    throw error;
  } finally {
    release.resolve();
    await ctx.close();
    await app.close();
  }
}

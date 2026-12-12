// Offline browser acceptance across the mobile capture inbox and project workbench.
// Run with ASTRAL_PLAYWRIGHT_MODULE set to playwright-core/index.mjs.
// node scripts/verification/capture-delivery-browser.mjs [dist] [output]
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const distDir = resolve(process.argv[2] || join(repoRoot, 'dist'));
const output = resolve(process.argv[3] || join(tmpdir(), 'astral-capture-delivery'));
await mkdir(output, { recursive: true });
const chromium = await loadChromium();
const app = await startOfflineApp({ repoRoot, distDir, tag: 'capturedelivery' });
const progress = '/api/assistant/project-progress';
const projectName = '合成项目：从捕获到交付';
const title = '核对验收摘要';
const text = title + '\nhttps://example.invalid/release-notes';
const entryId = randomUUID();
const journal = [];
const externalOrigins = new Set();
let browser;

async function api(path, body) {
  const response = await fetch(app.server + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: 'Bearer ' + app.owner.token, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const result = await response.json();
  return { status: response.status, result };
}

async function context(viewport, theme) {
  const ctx = await browser.newContext({ viewport, colorScheme: theme });
  await signInContext(ctx, { ...app, theme });
  await ctx.route('**/*', (route) => {
    const { origin, protocol } = new URL(route.request().url());
    if (origin === app.server || protocol === 'data:' || protocol === 'blob:') return route.continue();
    externalOrigins.add(origin);
    return route.abort('blockedbyclient');
  });
  return ctx;
}

function installShareBridge() {
  let callback;
  window.androidBridge = {};
  window.Capacitor = {
    PluginHeaders: [{ name: 'AstralEntry', methods: [
      { name: 'addListener', rtype: 'callback' },
      { name: 'removeListener', rtype: 'callback' },
    ] }],
    nativeCallback(plugin, method, _options, receive) {
      if (plugin === 'AstralEntry' && method === 'addListener') callback = receive;
      return Promise.resolve('share-entry-listener');
    },
    nativePromise() { return Promise.resolve({}); },
  };
  window.captureDeliveryBridge = {
    ready: () => typeof callback === 'function',
    share: (id, value) => callback({ deliveryId: id, draft: { source: 'share', text: value } }),
  };
}

async function action(label, run) {
  await run();
  journal.push(label);
}

try {
  browser = await chromium.launch({ executablePath: chromePath, headless: true });
  // The project creation path and capture receipt are checked against the real API.
  const created = await api(progress + '/projects', { name: projectName });
  assert.ok(created.status >= 200 && created.status < 300, JSON.stringify(created));
  const project = (await api(progress)).result.projects.find(({ name }) => name === projectName);
  assert.ok(project?.id);

  const phone = await context({ width: 375, height: 812 }, 'dark');
  await phone.addInitScript(installShareBridge);
  const page = await phone.newPage();
  const mutations = [];
  const errors = [];
  const offlineScripts = [];
  let disconnected = false;
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (request) => {
    if (disconnected && /\/PiPage-[^/]+\.js$/.test(request.url())) offlineScripts.push(request.url());
    if (request.method() === 'POST' && request.url().endsWith(progress + '/captures')) {
      mutations.push(request.postDataJSON());
    }
  });
  await page.goto(app.server);
  await page.waitForFunction(() => window.captureDeliveryBridge?.ready());
  await action('离线保存分享，确认前不提交项目', async () => {
    await phone.setOffline(true);
    disconnected = true;
    await page.evaluate(({ entryId, text }) => window.captureDeliveryBridge.share(entryId, text), { entryId, text });
    // Offline delivery hands the draft to the preparation shell. Its header
    // replaces the ordinary conversation's initially visible actions.
    const draft = page.getByRole('region', { name: '准备中的对话消息' });
    await draft.waitFor();
    assert.equal(await draft.locator('.capture-inbox-text').textContent(), text);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.screenshot({ path: join(output, 'offline-share.png'), animations: 'disabled' });
    await page.locator('button.capture-inbox-trigger:visible').first().click();
    const inbox = page.getByRole('dialog', { name: '待整理' });
    await inbox.getByRole('button', { name: '保存到待整理', exact: true }).click();
    await inbox.getByText('已保存到本机待整理。', { exact: true }).waitFor();
    assert.equal(mutations.length, 0);
    assert.deepEqual(offlineScripts, []);
    await inbox.getByRole('button', { name: '关闭待整理' }).click();
  });
  await action('首次离线分享恢复联网后自动带回原文，仍未写入项目', async () => {
    disconnected = false;
    await phone.setOffline(false);
    await page.waitForFunction((draft) => Array.from(document.querySelectorAll('.assistant-composer textarea'))
      .some((el) => el.offsetWidth > 0 && el.value === draft), text);
    assert.equal(mutations.length, 0);
    assert.deepEqual(errors, []);
  });
  await action('刷新后原文仍在，由用户确认写入', async () => {
    await page.reload();
    await page.locator('button.capture-inbox-trigger:visible').first().click();
    const inbox = page.getByRole('dialog', { name: '待整理' });
    await inbox.getByRole('button', { name: '写入项目', exact: true }).click();
    const dropdown = inbox.getByLabel('目标项目');
    await dropdown.locator('option').filter({ hasText: projectName }).waitFor({ state: 'attached' });
    await dropdown.selectOption({ label: projectName });
    const result = page.waitForResponse((response) =>
      response.request().method() === 'POST' && response.url().endsWith(progress + '/captures')
    );
    await inbox.getByRole('button', { name: '确认写入项目', exact: true }).click();
    const response = await result;
    assert.ok(response.ok(), '真实项目接口应成功写入');
    await inbox.getByText('已写入项目。', { exact: true }).waitFor();
    assert.equal(mutations.length, 1);
    assert.equal(mutations[0].projectId, project.id);
    assert.equal(mutations[0].text, text);
    const receipt = (await response.json()).item;
    const replay = await api(progress + '/captures', mutations[0]);
    assert.equal(replay.result.item.id, receipt.id);
  });
  const desktop = await context({ width: 1360, height: 900 }, 'light');
  const workbench = await desktop.newPage();
  await workbench.goto(app.server);
  await workbench.locator('aside.sidebar nav[aria-label="主导航"]').getByRole('button', { name: /^工作台/ }).click();
  await action('新浏览器上下文从工作台读取同一条项目任务', async () => {
    const main = workbench.getByRole('region', { name: '项目进度' });
    await main.getByRole('button', { name: /^合成项目：从捕获到交付/ }).click();
    await main.getByRole('button', { name: /^捕获内容（1）$/ }).click();
    const saved = workbench.getByRole('dialog', { name: '捕获内容' });
    const item = saved.getByRole('heading', { name: title, exact: true });
    await item.waitFor();
    assert.equal(await item.count(), 1);
    await saved.getByText('查看正文', { exact: true }).click();
    await saved.getByText('https://example.invalid/release-notes', { exact: false }).waitFor();
    await saved.screenshot({ path: join(output, 'workbench-capture.png'), animations: 'disabled' });
  });
  await action('从工作台推进阶段并保存下一步，缺证据仍显示未核验', async () => {
    await workbench.getByRole('dialog', { name: '捕获内容' }).getByRole('button', { name: '返回' }).click();
    const main = workbench.getByRole('region', { name: '项目进度' });
    await main.getByRole('button', { name: '编辑进度' }).click();
    const editor = workbench.getByRole('dialog', { name: '编辑项目进度' });
    const nextStep = '核对这份摘要对应的测试结果';
    await editor.getByLabel('项目下一步').fill(nextStep);
    await editor.getByRole('button', { name: '添加阶段' }).click();
    await editor.getByLabel('阶段标题').fill('核对摘要证据');
    await editor.getByLabel('运行状态').selectOption({ label: '待验收' });
    await editor.getByRole('button', { name: '保存进度' }).click();
    await editor.waitFor({ state: 'hidden' });
    await main.getByText(nextStep, { exact: true }).filter({ visible: true }).waitFor();
    await main.getByText('证据 · 未核验', { exact: true }).waitFor();
  });
  assert.equal(externalOrigins.has('https://example.invalid'), false, '原文链接不可自动请求');
  assert.deepEqual(errors, []);
  await writeFile(join(output, 'result.json'), JSON.stringify({ passed: journal, externalOrigins: [...externalOrigins] }, null, 2) + '\n');
  console.log(journal.join('\n'));
} finally {
  await browser?.close();
  await app.close();
}

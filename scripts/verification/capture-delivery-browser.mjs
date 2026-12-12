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

async function api(path, body, method = body === undefined ? 'GET' : 'POST') {
  const response = await fetch(app.server + path, {
    method,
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
  const notificationCalls = [];
  const notifications = {
    checkPermissions: { display: 'prompt', sound: 'prompt' },
    checkExactNotificationSetting: { exact_alarm: 'denied' },
    getPending: { notifications: [] },
    getDeliveredNotifications: { notifications: [] },
    listChannels: { channels: [] },
    requestPermissions: { display: 'denied', sound: 'denied' },
    schedule: { notifications: [] },
  };
  window.androidBridge = {};
  window.Capacitor = {
    PluginHeaders: [{ name: 'AstralEntry', methods: [
      { name: 'addListener', rtype: 'callback' },
      { name: 'removeListener', rtype: 'callback' },
    ] }, {
      name: 'LocalNotifications',
      methods: [
        { name: 'addListener', rtype: 'callback' },
        { name: 'removeListener', rtype: 'callback' },
        ...Object.keys(notifications).map(name => ({ name, rtype: 'promise' })),
      ],
    }],
    nativeCallback(plugin, method, _options, receive) {
      if (plugin === 'AstralEntry' && method === 'addListener') callback = receive;
      return Promise.resolve('share-entry-listener');
    },
    nativePromise(plugin, method) {
      if (plugin === 'LocalNotifications') {
        notificationCalls.push(method);
        return Promise.resolve(notifications[method]);
      }
      return Promise.resolve({});
    },
  };
  window.captureDeliveryBridge = {
    notificationCalls,
    ready: () => typeof callback === 'function',
    share: (id, value) => callback({ deliveryId: id, draft: { source: 'share', text: value } }),
  };
}

async function action(label, run) {
  await run();
  journal.push(label);
}

async function checkAgendaCapacity(errors) {
  const path = '/api/superagent/agenda';
  const read = async () => (await api(path)).result.items;
  const removed = '仅归档此合成待办';
  const create = async item => assert.equal((await api(path, { id: randomUUID(), ...item })).status, 201);
  await create({ kind: 'todo', title: removed });
  for (let n = (await read()).length; n < 500; n++)
    await create({ kind: 'event', title: '容量 ' + n, date: '2099-11-01' });
  assert.equal((await read()).length, 500);
  const ctx = await context({ width: 320, height: 680 }, 'dark');
  try {
    await ctx.addInitScript(installShareBridge);
    const page = await ctx.newPage();
    page.setDefaultTimeout(7000);
    page.on('pageerror', error => errors.push(error.message));
    const posts = [];
    page.on('request', req => {
      if (req.method() === 'POST' && new URL(req.url()).pathname.startsWith(path))
        posts.push([new URL(req.url()).pathname, req.postDataJSON()]);
    });
    await page.goto(app.server);
    await page.waitForFunction(() => window.captureDeliveryBridge?.ready());
    const id = randomUUID();
    await page.evaluate(id => window.captureDeliveryBridge.share(id, '满额时收到的阅读笔记'), id);
    await page.waitForFunction(() => Array.from(document.querySelectorAll('.assistant-composer textarea'))
      .some(el => el.offsetWidth > 0 && el.value === '满额时收到的阅读笔记'));
    const button = (root, name) => root.getByRole('button', { name, exact: true });
    const open = page.locator('button.capture-inbox-trigger:visible').first();
    await open.click();
    const inbox = page.getByRole('dialog', { name: '待整理' });
    await button(inbox, '保存到待整理').click();
    await button(inbox, '转成提醒').click();
    await inbox.getByLabel('日期').fill('2099-11-18');
    await inbox.getByLabel('时间').fill('13:35');
    await button(inbox, '确认创建提醒').click();
    const manage = button(inbox, '整理日程');
    await manage.waitFor();
    assert.equal(posts.length, 1);
    assert.equal(posts[0][0], path);
    assert.equal(posts[0][1].id, id);
    assert.match(await inbox.innerText(), /2099-11-18 13:35/);
    assert.ok(await inbox.evaluate(el => el.scrollWidth <= el.clientWidth));
    await page.screenshot({ path: join(output, 'agenda-full-320.png'), animations: 'disabled' });
    await ctx.setOffline(true);
    await inbox.getByText(/当前离线/).waitFor();
    assert.ok(await manage.isDisabled());
    await ctx.setOffline(false);
    await manage.click();
    await inbox.waitFor({ state: 'hidden' });
    const agenda = page.getByRole('dialog', { name: '日程与待办' });
    await button(agenda, '待办').click();
    await button(agenda, '编辑 ' + removed).click();
    await button(agenda, '归档').click();
    await button(agenda, '确认归档').click();
    await agenda.getByRole('form').waitFor({ state: 'hidden' });
    assert.equal((await read()).length, 499);
    await page.keyboard.press('Escape');
    await agenda.waitFor({ state: 'hidden' });
    await open.click();
    assert.equal(posts.length, 1);
    await button(inbox, '重试原请求').click();
    await button(inbox, '查看日程').waitFor();
    assert.equal(await manage.count(), 0);
    assert.deepEqual(posts, [posts[0], posts[0]]);
    const final = await read();
    assert.equal(final.length, 500);
    assert.equal(final.filter(row => row.id === id).length, 1);
  } finally {
    await ctx.close();
  }
}

async function checkAgendaLink(width, height, errors) {
  const ctx = await context({ width, height }, width < 500 ? 'dark' : 'light');
  await ctx.addInitScript(installShareBridge);
  const page = await ctx.newPage();
  page.setDefaultTimeout(10_000);
  page.on('pageerror', error => errors.push(error.message));
  const path = '/api/superagent/agenda';
  const writes = [];
  page.on('request', req => {
    if (req.method() !== 'GET' && new URL(req.url()).pathname.startsWith(path)) writes.push(req.method());
  });
  await page.goto(app.server);
  await page.waitForFunction(() => window.captureDeliveryBridge?.ready());
  const id = randomUUID();
  const original = '跟进分享的阅读材料';
  await page.evaluate(([id, value]) => window.captureDeliveryBridge.share(id, value), [id, original]);
  await page.waitForFunction(value => Array.from(document.querySelectorAll('.assistant-composer textarea'))
    .some(el => el.offsetWidth > 0 && el.value === value), original);
  const trigger = page.locator('button.capture-inbox-trigger:visible').first();
  await trigger.click();
  const inbox = page.getByRole('dialog', { name: '待整理' });
  await inbox.getByRole('button', { name: '保存到待整理' }).click();
  await inbox.getByRole('button', { name: '转成提醒' }).click();
  await inbox.getByLabel('日期').fill('2099-11-18');
  await inbox.getByLabel('时间').fill('13:35');
  const view = inbox.getByRole('button', { name: '查看日程' });
  assert.equal(await view.count(), 0);
  await inbox.getByRole('button', { name: '确认创建提醒' }).click();
  await view.waitFor();
  assert.deepEqual(writes, ['POST']);
  const saved = (await api(path)).result.items.find(item => item.id === id);
  assert.ok(saved);
  const latest = (await api(path + '/' + id, {
    revision: saved.revision, title: '另一端已修改 ' + width, date: '2100-04-01',
  }, 'PATCH')).result.item;
  assert.equal(latest.id, id);
  await ctx.setOffline(true);
  await inbox.getByText(/当前离线/).waitFor();
  assert.ok(await view.isDisabled());
  await ctx.setOffline(false);
  await view.click();
  await inbox.waitFor({ state: 'hidden' });
  const agenda = page.getByRole('dialog', { name: '日程与待办' });
  const editor = agenda.getByRole('form', { name: '编辑事项' });
  await editor.waitFor();
  assert.equal(await editor.getByLabel('名称').inputValue(), latest.title);
  assert.equal(await editor.getByLabel('日期').inputValue(), latest.date);
  assert.equal(await editor.getByLabel('备注').inputValue(), original);
  assert.ok(await agenda.evaluate(node => node.scrollWidth <= node.clientWidth));
  await page.screenshot({ path: join(output, 'receipt-agenda-' + width + '.png'), animations: 'disabled' });
  await editor.getByLabel('备注').fill('从回执重开的本机草稿');
  await page.keyboard.press('Escape');
  await agenda.waitFor({ state: 'hidden' });
  const updated = (await api(path + '/' + id, {
    revision: latest.revision, title: '关闭抽屉后又改期', date: '2101-02-01',
  }, 'PATCH')).result.item;
  await trigger.click();
  await view.click();
  const review = editor.getByRole('group', { name: '核对日程' });
  await review.getByText(/关闭抽屉后又改期/).waitFor();
  assert.equal(await editor.getByLabel('备注').inputValue(), '从回执重开的本机草稿');
  await review.getByRole('button', { name: '保留我的修改' }).click();
  assert.equal(await editor.getByLabel('日期').inputValue(), updated.date);
  assert.equal(await editor.getByLabel('备注').inputValue(), '从回执重开的本机草稿');
  await editor.getByRole('button', { name: '取消' }).click();
  await page.keyboard.press('Escape');
  await agenda.waitFor({ state: 'hidden' });
  assert.equal((await api(path + '/' + id, { revision: updated.revision }, 'DELETE')).status, 200);
  await trigger.click();
  await view.click();
  const missing = agenda.getByRole('alert').filter({ hasText: '此事项已归档或暂时无法访问。' });
  await missing.waitFor();
  await missing.getByText('此事项已归档或暂时无法访问。', { exact: true }).waitFor();
  assert.equal(await editor.count(), 0);
  assert.equal(await agenda.getByRole('alert').count(), 1);
  const reread = page.waitForResponse(res => res.request().method() === 'GET' && new URL(res.url()).pathname === path);
  await missing.getByRole('button', { name: '重新读取' }).click();
  assert.equal((await reread).url(), app.server + path, '重新读取须保留跨月目标');
  await missing.waitFor();
  const notifications = await page.evaluate(() => window.captureDeliveryBridge.notificationCalls);
  assert.ok(notifications.includes('checkPermissions'));
  assert.deepEqual(notifications.filter(method => ['requestPermissions', 'schedule'].includes(method)), []);
  assert.deepEqual(writes, ['POST']);
  await ctx.close();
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
  let projectReceipt;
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
    try {
      await draft.waitFor();
    } catch (error) {
      await page.screenshot({ path: join(output, 'offline-failed.png'), animations: 'disabled' });
      console.error('Offline entry', {
        online: await page.evaluate(() => navigator.onLine),
        offlineScriptCount: offlineScripts.length, errors,
      });
      throw error;
    }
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
    projectReceipt = receipt;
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
  await action('原记录已在第二页，同名项目捕获不串内容，关闭后可以再次打开', async () => {
    for (let i = 0; i < 20; i++) {
      const later = await api(progress + '/captures', {
        projectId: project.id, captureId: randomUUID(), title, text: '后来收到的另一条记录 ' + i,
      });
      assert.equal(later.status, 201);
    }
    const path = progress + '/projects/' + project.id + '/captures';
    const first = (await api(path)).result;
    assert.ok(first.nextCursor && !first.items.some(item => item.id === projectReceipt.id));
    const inbox = page.getByRole('dialog', { name: '待整理' });
    const record = page.getByRole('dialog', { name: '捕获记录' });
    const reads = [];
    page.on('request', req => {
      const url = new URL(req.url());
      if (url.pathname.startsWith(path)) reads.push([req.method(), url.pathname + url.search]);
    });
    for (let attempt = 1; attempt <= 2; ++attempt) {
      if (attempt > 1) await page.locator('button.capture-inbox-trigger:visible').first().click();
      await inbox.getByRole('button', { name: '查看项目记录' }).click();
      await inbox.waitFor({ state: 'hidden' });
      const body = record.getByRole('article', { name: '捕获正文' });
      await body.getByRole('heading', { name: title, exact: true }).waitFor();
      assert.equal(await body.locator('p').textContent(), text);
      assert.ok((await body.innerText()).includes(projectName));
      assert.equal(await record.getByText(/后来收到的另一条记录/).count(), 0);
      assert.ok(await record.evaluate(node => node.scrollWidth <= node.clientWidth));
      if (attempt === 1) await page.screenshot({ path: join(output, 'project-receipt-375.png'), animations: 'disabled' });
      await page.keyboard.press('Escape');
      await record.waitFor({ state: 'hidden' });
      assert.deepEqual(reads, Array(attempt).fill(['GET', path + '/' + projectReceipt.id]));
      assert.equal(mutations.length, 1);
    }
  });
  for (const [width, height] of [[320, 680], [1360, 900]]) {
    await action(width + 'px 离线禁用查看，联网精确打开已改期日程，归档后不重建',
      () => checkAgendaLink(width, height, errors));
  }
  await action('320px 满额后手动归档腾位，返回待整理原号重试，最终仅创建一条提醒',
    () => checkAgendaCapacity(errors));
  assert.equal(externalOrigins.has('https://example.invalid'), false, '原文链接不可自动请求');
  assert.deepEqual(errors, []);
  await writeFile(join(output, 'result.json'), JSON.stringify({ passed: journal, externalOrigins: [...externalOrigins] }, null, 2) + '\n');
  console.log(journal.join('\n'));
} finally {
  await browser?.close();
  await app.close();
}

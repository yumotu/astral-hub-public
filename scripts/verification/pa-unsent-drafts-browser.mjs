// node scripts/verification/pa-unsent-drafts-browser.mjs dist /tmp/pa-unsent
import { openPaTool, openPaSettings } from './pa-controls.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const distDir = resolve(process.argv[2] || join(repoRoot, 'dist'));
const output = resolve(process.argv[3] || join(tmpdir(), 'astral-pa-unsent'));
await mkdir(output, { recursive: true });
const app = await startOfflineApp({
  repoRoot, distDir, tag: 'padrafts',
  syntheticCompletion: () => Response.json({
    choices: [{ finish_reason: 'stop', message: { content: '已收到合成内容' } }],
  }),
});
const results = [];

function recognitionFixture() {
  window.SpeechRecognition = class {
    start() {
      window.finishSpeech = () => {
        this.onresult?.({ results: [{ 0: { transcript: '语音补充' }, isFinal: true }] });
        this.onend?.();
      };
    }
    stop() { this.onend?.(); }
    abort() {}
  };
}

async function run(browser, width, height) {
  const phone = width < 768;
  const context = await browser.newContext({
    viewport: { width, height }, isMobile: phone, hasTouch: phone, reducedMotion: 'reduce',
  });
  await signInContext(context, { ...app, theme: phone ? 'dark' : 'light' });
  await context.addInitScript(recognitionFixture);
  const page = await context.newPage();
  page.setDefaultTimeout(7500);
  const errors = [];
  const posts = [];
  const createIds = [], createdIds = [], uploaded = [], attachments = [];
  let replayCreate = false;
  const checks = [];
  const conversations = ['甲会话', '乙会话'].map((title) => ({
    id: randomUUID(), title,
    backend: 'pa', count: 0, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  }));
  const delivered = [];
  const computers = ['甲电脑', '乙电脑'].map((deviceName) => ({
    deviceName, projectName: '合成项目', deviceId: randomUUID(), projectId: randomUUID(), online: true,
  }));
  const firstExecutors = Promise.withResolvers();
  let runtimes = ['Pi', 'DPH', 'Remote'];
  let projects = computers;
  const alternate = app.server.replace('127.0.0.1', 'localhost');
  // Deliberately reuse the same ID and baseline in both accounts and both server identities.
  const memory = { id: randomUUID(), key: '合成印象', content: '原始记录', revision: 1, kind: 'inference' };
  let unavailable = false;
  let wrongReceipt = false;
  let listGate, sendGate, delegate, reject = false, archived = false;
  const other = { ...app.owner.user, role: 'user', id: randomUUID(), username: 'second' };
  page.on('pageerror', (error) => errors.push(error.message));
  await context.route('**/*', async (route) => {
    const req = route.request();
    const { origin, pathname } = new URL(req.url());
    if (origin !== app.server && origin !== alternate) {
      errors.push('external origin ' + origin);
      return route.abort();
    }
    const headers = {
      'Access-Control-Allow-Origin': app.server,
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    };
    const json = (json, status = 200) => route.fulfill({ json, status, headers });
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (pathname === '/api/auth/logout') {
      delivered.length = 0;
      return json({ ok: true });
    }
    if (pathname === '/api/personal-agent/timeline') {
      const now = new Date().toISOString();
      const item = {
        id: memory.id, title: memory.key, kind: 'memory', reason: '工作区切换', occurredAt: now,
        sourceRef: { type: 'memory', id: memory.id }, action: { type: 'open-memory' },
      };
      return json({ asOf: now, items: [item], next: null, sources: { memory: 'ok' } });
    }
    if (pathname === '/api/memory/' + memory.id) {
      if (req.method() !== 'GET') errors.push('unexpected memory write');
      return unavailable ? json({error:'记忆暂不可用'}, 503) : json({memory});
    }
    if (pathname === '/api/auth/login') {
      const username = req.postDataJSON().username;
      return json({ ...app.owner, user: username === 'second' ? other : app.owner.user });
    }
    if (req.method() !== 'GET' &&
        (pathname.startsWith('/api/pi/') || pathname === '/api/assistant/conversations')) {
      errors.push('unexpected legacy write ' + pathname);
      return route.abort();
    }
    const collection = '/api/personal-agent/conversations';
    if (pathname === collection) {
      if (req.method() === 'POST') {
        posts.push('create');
        if (replayCreate) {
          createIds.push(req.postDataJSON().id);
          const response = await route.fetch();
          if (!response.ok()) return route.fulfill({ response });
          const { conversation } = await response.json();
          createdIds.push(conversation.id);
          if (createdIds.length === 1) return json({error: '创建回执中断'}, 503);
          return route.fulfill({ response });
        }
        return json({ error: '合成建会话故障' }, 503);
      }
      if (replayCreate) return route.continue();
      if (listGate) await listGate.promise;
      return json({ configured:true, conversations: archived ? conversations.slice(1) : conversations });
    }
    if (pathname.startsWith(collection + '/') && req.method()==='GET' && !replayCreate) {
      const room = conversations.find(item => pathname === collection + '/' + item.id);
      if (!room) return json({error:'未找到该会话'},404);
      const tasks = delivered.filter(item => item.conversationId === room.id);
      return json({conversation:{...room,count:tasks.length},tasks});
    }
    if (replayCreate && pathname.startsWith(collection + '/') && pathname.endsWith('/files')) {
      if (uploaded.length === 1) {
        uploaded.push(null);
        return json({ error: '第二个附件未传完' }, 503);
      }
      const response = await route.fetch();
      assert.equal(response.status(),201);
      uploaded.push((await response.json()).file.id);
      return route.fulfill({response});
    }
    if (pathname === '/api/personal-agent/messages' && req.method()==='POST') {
      const payload = req.postDataJSON();
      if (replayCreate) {
        attachments.push(payload.attachments);
        return route.continue();
      }
      posts.push(payload.id);
      if (sendGate) await sendGate.promise;
      if (reject) return json({ error: '合成发送失败' }, 422);
      const task = {
        ...payload,backend:'pa', seq:delivered.length+1, status: 'done', revision: 1, output: '已收到合成内容',
        attachmentFiles: [], thinking: '', timeline: [], tools: [], createdAt: new Date().toISOString(),
      };
      delivered.push(task);
      return json({task},202);
    }
    if (pathname === '/api/superagent/tasks' && req.method() === 'GET') {
      await firstExecutors.promise;
      return json({ tasks: [], runtimes, attachmentRuntimes: ['Pi'], computers: projects });
    }
    if (pathname === '/api/superagent/tasks' && req.method() === 'POST') {
      delegate = req.postDataJSON();
      assert.equal(delegate.runtime, 'DPH');
      posts.push(delegate.id);
      if (wrongReceipt)
        return json({ task: { ...delegate, id: randomUUID(), status: 'queued', revision: 1 } }, 201);
      return json({ error: '模拟回执中断' }, 503);
    }
    if (delegate && pathname === '/api/superagent/tasks/' + delegate.id) {
      if (wrongReceipt)
        return json({ task: { ...delegate, id: randomUUID(), status: 'done', report: '另一项任务' } });
      return json({ task: { ...delegate, status: 'done', report: '原委派已完成', revision: 1,
        createdAt: new Date().toISOString() } });
    }
    if (req.method() === 'POST' && /\/(files|authorize|computer\/tasks)$/.test(pathname)) {
      errors.push('unexpected write ' + pathname);
      return route.abort();
    }
    if (origin === alternate) {
      // A distinct loopback server identity with the same synthetic user. Never leave this fixture.
      if (pathname.endsWith('/updates')) {
        await delay(200);
        return json({ notifications: [], events: [], cursor: 0 });
      }
      const response = await route.fetch({ url: req.url().replace(alternate, app.server) })
        .catch(() => null);
      if (!response) return route.abort();
      return route.fulfill({ response, headers: { ...response.headers(), ...headers } });
    }
    return route.continue();
  });
  const root = page.locator('.pa-conversation');
  const nav = page.locator(phone ? '.mobile-bottom-nav' : 'aside.sidebar');
  const button = (parent, name) => parent.getByRole('button', { name, exact: typeof name === 'string' });
  const input = root.getByRole('textbox', { name: '给 Personal Agent 写消息' });
  const send = button(root, '发送消息');
  const select = (name) => root.getByRole('combobox', { name });
  async function preferences(name, value) {
    await openPaSettings(root);
    await select(name).selectOption(value);
    await page.keyboard.press('Escape');
  }
  async function expectText(text) {
    await input.waitFor();
    assert.equal(await input.inputValue(), text);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  async function leave() {
    await button(nav, /^工作台/).click();
    await input.waitFor({ state: 'detached' });
  }
  async function back() {
    await button(nav, /^星屿(?:，|$)/).click();
    await input.waitFor();
  }
  async function roundTrip(text) {
    const before = posts.length;
    await leave();
    await back();
    await expectText(text);
    assert.equal(posts.length, before);
  }
  const noStorage = async (value) => {
    assert.equal(await page.evaluate((marker) =>
      [localStorage, sessionStorage].some((s) => JSON.stringify(s).includes(marker)), value), false);
  };
  const shot = (stage) => page.screenshot({ path: join(output, stage + '-' + width + '.png') });
  async function inspectMemory(expected, edit) {
    await openPaTool(root, '回忆');
    const timeline = page.getByRole('dialog', { name: '回忆', exact: true });
    await button(timeline, '打开原记录：合成印象').click();
    const detail = page.getByRole('dialog', { name: '合成印象' });
    const field = detail.getByRole('textbox', { name: '记忆内容' });
    if (unavailable) {
      await detail.getByText(/记忆暂不可用/).waitFor();
      assert.equal(await field.count(), 0);
      assert.ok(!(await detail.innerText()).includes(expected));
      unavailable = false;
      await button(detail, '重新读取').click();
    }
    await field.waitFor();
    assert.equal(await field.inputValue(), expected);
    if (edit) {
      await field.fill(edit);
      await noStorage(edit);
    }
    await page.keyboard.press('Escape');
    await detail.waitFor({ state: 'hidden' });
    await page.keyboard.press('Escape');
    await timeline.waitFor({ state: 'hidden' });
  }
  const conversation = (index) => preferences('目标话题', index === null ? '' : 'pa:' + conversations[index].id);
  const mode = (value) => preferences('发送方式', value);
  const runtime = (value) => preferences('执行器', value);
  const computer = (index) => preferences('电脑项目', computers[index].deviceId + ':' + computers[index].projectId);
  async function relogin(username, server = app.server) {
    if (phone) await button(nav, /^更多/).click();
    await page.locator('aside.sidebar .profile').click();
    await button(page, '退出登录').click();
    await page.locator('#account-server').fill(server);
    await page.locator('#account-username').fill(username);
    await page.locator('#account-password').fill('Synthetic-Only-2026');
    await page.locator('#account-password').press('Enter');
    await input.waitFor();
    await expectText('');
  }

  try {
    await page.goto(app.server);
    await expectText('');
    await mode('delegate');
    await input.fill('执行器读取中输入');
    assert(await send.isDisabled());
    firstExecutors.resolve();
    await root.locator('.pa-send:enabled').waitFor();
    await expectText('执行器读取中输入');
    const refreshTargets = async () => {
      const read = page.waitForResponse((response) =>
        response.url().endsWith('/api/superagent/tasks') && response.request().method() === 'GET');
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await (await read).finished();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    };
    await openPaSettings(root);
    assert.equal(await select('执行器').inputValue(),'DPH');
    assert.equal(await select('执行器').locator('option[value="Pi"]').count(),0);
    await page.keyboard.press('Escape');
    await input.fill('只委派给 DPH 的草稿');
    runtimes = ['Pi', 'Remote'];
    await refreshTargets();
    await openPaSettings(root);
    await shot('missing-runtime');
    assert.equal(await select('执行器').inputValue(), 'DPH', 'never fall through to the first runtime');
    assert.match(await select('执行器').locator('option:checked').innerText(), /不可用/);
    assert(await send.isDisabled());
    await expectText('只委派给 DPH 的草稿');
    await page.keyboard.press('Escape');
    await input.press('Enter');
    assert.equal(posts.length, 0);
    await runtime('Remote');
    await expectText('');
    await input.fill('尚未选择电脑的草稿');
    runtimes = ['Remote', 'DPH', 'Pi'];
    await refreshTargets();
    await expectText('尚未选择电脑的草稿');
    await runtime('DPH');
    await expectText('只委派给 DPH 的草稿');
    await input.fill('');
    await runtime('Remote');
    await expectText('尚未选择电脑的草稿');
    await input.fill('');
    await runtime('DPH');
    runtimes = ['Pi', 'DPH', 'Remote'];
    checks.push('unavailable executor stays visible and blocked until reselected');
    await input.fill('');
    await mode('conversation');
    const sample = '  只存在内存的草稿\n下一行 https://example.invalid/path  ';
    await input.fill(sample);
    await root.locator('input[type=file]').setInputFiles({
      name: 'temporary-fixture.txt', mimeType: 'text/plain', buffer: Buffer.from('合成文件'),
    });
    await button(root, '移除 temporary-fixture.txt').waitFor();
    await roundTrip(sample);
    assert.equal(await root.locator('.pa-attachments').count(), 0);
    assert(await send.isDisabled(), 'restored text must not silently send without its attachment');
    await button(root, '仅保留正文').click();
    assert(await send.isEnabled());
    await noStorage('只存在内存的草稿');
    await noStorage('temporary-fixture.txt');
    await shot('restored');
    await input.fill('   \n ');
    await roundTrip('');
    assert.equal(await root.locator('[aria-label="快捷句"]').count(), 0);
    await input.fill('梳理今天的安排');
    await roundTrip('梳理今天的安排');
    await input.fill('');
    await button(root, '语音输入').click();
    await page.waitForFunction(() => !!window.finishSpeech);
    await input.fill('键盘继续补充');
    await page.evaluate(() => window.finishSpeech());
    await roundTrip('键盘继续补充 语音补充');
    checks.push('page return, whitespace, manual phrase, voice, no files or storage');

    await input.fill('新对话草稿');
    await conversation(0);
    await expectText('');
    await input.fill('甲私有草稿');
    await conversation(1);
    await expectText('');
    await input.fill('乙私有草稿');
    await conversation(0);
    await expectText('甲私有草稿');
    await leave();
    listGate = Promise.withResolvers();
    await back();
    await expectText('甲私有草稿');
    await input.fill('列表等待期间补充');
    assert(await send.isDisabled());
    listGate.resolve();
    listGate = null;
    await root.locator('.pa-send:enabled').waitFor();
    await expectText('列表等待期间补充');
    archived = true;
    await roundTrip('列表等待期间补充');
    await root.getByText(/原对话不可用/).waitFor();
    assert(await send.isDisabled());
    await openPaSettings(root);
    assert.equal(await select('目标话题').inputValue(), 'pa:' + conversations[0].id);
    assert.match(await select('目标话题').locator('option:checked').innerText(), /不可用/);
    await page.keyboard.press('Escape');
    archived = false;
    await roundTrip('列表等待期间补充');
    await root.locator('.pa-send:enabled').waitFor();
    await mode('delegate');
    await expectText('');
    await input.fill('独立委派草稿');
    await runtime('Remote');
    await expectText('');
    await computer(0);
    await input.fill('甲电脑未发');
    await computer(1);
    await expectText('');
    await computer(0);
    await roundTrip('甲电脑未发');
    // The remounted workspace first requests the old catalogue. Wait for
    // this specific target to become valid before withdrawing it.
    await root.locator('.pa-send:enabled').waitFor();
    projects = computers.slice(1);
    await refreshTargets();
    await root.getByText(/原电脑项目不可用，/).waitFor();
    await openPaSettings(root);
    assert.equal(await select('电脑项目').inputValue(), computers[0].deviceId + ':' + computers[0].projectId);
    assert.match(await select('电脑项目').locator('option:checked').innerText(), /不可用/);
    assert(await send.isDisabled());
    await expectText('甲电脑未发');
    await page.keyboard.press('Escape');
    projects = [...computers].reverse();
    await refreshTargets();
    await root.locator('.pa-send:enabled').waitFor();
    await expectText('甲电脑未发');
    await runtime('DPH');
    await expectText('独立委派草稿');
    await mode('conversation');
    await expectText('列表等待期间补充');
    await conversation(1);
    await expectText('乙私有草稿');
    await conversation(null);
    await expectText('新对话草稿');
    checks.push('delayed list, conversation, delegation, executor and project isolation');

    await input.fill('授权 ３０ 分钟！');
    await roundTrip('');
    await input.fill('撤销授权');
    await conversation(0);
    await conversation(null);
    await expectText('');
    await noStorage('授权 ３０ 分钟');
    await noStorage('撤销授权');
    await root.locator('input[type=file]').setInputFiles({
      name: 'fixture.txt', mimeType: 'text/plain', buffer: Buffer.from('合成'),
    });
    await input.fill('授权本次');
    await root.getByText('授权指令不能附带文件。').waitFor();
    assert(await send.isDisabled());
    await roundTrip('');
    await button(root, '放弃附件').click();
    assert.deepEqual(posts, []);
    await input.fill('建立失败应保留');
    await send.click();
    await root.getByText('合成建会话故障').waitFor();
    await roundTrip('建立失败应保留');
    assert.deepEqual(posts, ['create']);
    checks.push('authorization excluded and failed create retained');

    await conversation(0);
    await input.fill('明确拒绝后保留');
    reject = true;
    await send.click();
    await button(root, '重试发送').waitFor();
    await roundTrip('明确拒绝后保留');
    assert(await send.isDisabled());
    await shot('rejected');
    reject = false;
    await button(root, '重试发送').click();
    await root.getByText('已收到合成内容').first().waitFor();
    await expectText('');
    assert.equal(posts.length, 3);
    assert.equal(posts[1], posts[2], 'retry must use the original submission');
    await input.fill('相同文本');
    sendGate = Promise.withResolvers();
    await send.click();
    await root.getByText('等待回执').waitFor();
    await input.fill('相同文本');
    await root.locator('input[type=file]').setInputFiles({
      name: 'fresh.txt', mimeType: 'text/plain', buffer: Buffer.from('合成文件'),
    });
    await button(root, '移除 fresh.txt').waitFor();
    await leave();
    sendGate.resolve();
    sendGate = null;
    await back();
    await root.getByText('已收到合成内容').nth(1).waitFor();
    await expectText('相同文本');
    await root.getByText(/请重新选择.*1/).waitFor();
    assert.ok(await send.isDisabled());
    await button(root, '仅保留正文').click();
    assert.equal(posts.length, 4);
    await input.fill('');
    await roundTrip('');
    checks.push('rejection, explicit same-id retry, late receipt and identical new edit');

    await mode('delegate');
    await input.fill('回执稍后到达');
    await send.click();
    await root.getByText(/提交结果待核对/).waitFor();
    await roundTrip('回执稍后到达');
    assert(await send.isDisabled());
    await input.fill('修改中的内容');
    await input.fill('回执稍后到达');
    await button(root, '核对原回执').first().click();
    await button(root, '核对原回执').first().waitFor({ state: 'detached' });
    await expectText('回执稍后到达');
    assert.equal(posts.length, 5);
    await input.fill('等待 DPH 任务回执');
    await send.click();
    await root.getByText(/提交结果待核对/).waitFor();
    assert.ok(await button(root, '添加附件').isDisabled());
    await input.fill('新正文 · DPH 不借用旧附件通道');
    await button(root, '核对原回执').first().click();
    await button(root, '核对原回执').first().waitFor({ state: 'detached' });
    await expectText('新正文 · DPH 不借用旧附件通道');
    assert.equal(posts.length, 6);
    checks.push('DPH receipt preserves new input and cannot reuse the legacy file channel');
    wrongReceipt = true;
    await input.fill('本次委派仍需核对');
    await send.click();
    await root.getByText(/提交结果待核对/).waitFor();
    await expectText('本次委派仍需核对');
    assert.ok(await send.isDisabled());
    const reconcile = button(root, '核对原回执').first();
    await reconcile.click();
    await root.getByText(/委派回执与原任务不符/).waitFor();
    await expectText('本次委派仍需核对');
    assert.equal(await root.getByText('另一项任务').count(), 0);
    assert.ok(await send.isDisabled());
    wrongReceipt = false;
    await reconcile.click();
    await reconcile.waitFor({state: 'detached'});
    await expectText('');
    assert.equal(posts.length, 7);
    checks.push('mismatched submission and lookup never discard or retry a pending draft');
    await input.fill('刷新前草稿');
    await page.reload();
    await expectText('');
    await mode('delegate');
    await expectText('');
    await mode('conversation');
    checks.push('unknown delegation never replayed, exact snapshot, reload clears drafts');

    await inspectMemory(memory.content, '未提交的记忆甲');
    await roundTrip('');
    unavailable = true;
    await inspectMemory('未提交的记忆甲');
    await input.fill('退出前的合成草稿');
    await root.locator('input[type=file]').setInputFiles({
      name: 'first-account.txt', mimeType: 'text/plain', buffer: Buffer.from('合成'),
    });
    await noStorage('退出前的合成草稿');
    await relogin('second');
    assert.equal(await root.getByText(/请重新选择/).count(), 0);
    await inspectMemory(memory.content, '另一个工作区的记忆乙');
    await input.fill('另一个账号的合成草稿');
    await relogin(app.owner.user.username);
    await inspectMemory(memory.content);
    checks.push('memory drafts restore after a successful read only and clear on account change');
    await expectText('');
    await conversation(0);
    await expectText('');
    assert.equal(posts.length, 7);
    checks.push('sign out, switch account, original account signs in again');
    await input.fill('服务器甲的草稿');
    await inspectMemory(memory.content, '仅在服务器甲');
    await relogin(app.owner.user.username, alternate);
    await inspectMemory(memory.content, '仅在服务器乙');
    await input.fill('服务器乙的草稿');
    await relogin(app.owner.user.username);
    await inspectMemory(memory.content);
    await conversation(0);
    await expectText('');
    assert.equal(posts.length, 7);
    assert.deepEqual(errors, []);
    checks.push('same synthetic account on two loopback server identities');
    await conversation(null);
    replayCreate = true;
    async function serverConversations() {
      const result = await fetch(app.server + '/api/personal-agent/conversations', {
        headers: { Authorization: 'Bearer ' + app.owner.token },
      });
      assert(result.ok);
      return (await result.json()).conversations.map(item => item.id);
    }
    const before = new Set(await serverConversations());
    const picker = root.locator('input[type=file]');
    const files = ['first.txt', 'second.txt'].map(name => ({
      name, mimeType: 'text/plain', buffer: Buffer.from('合成附件'),
    }));
    await picker.setInputFiles(files);
    await roundTrip('');
    assert(await send.isDisabled());
    await button(root, '放弃附件').click();
    await input.fill('跨页恢复');
    await picker.setInputFiles(files);
    await send.click();
    await root.getByText('创建回执中断').waitFor();
    await roundTrip('跨页恢复');
    assert(await send.isDisabled());
    await picker.setInputFiles(files);
    await send.click();
    await root.getByText('第二个附件未传完').waitFor();
    assert.equal(createIds.length, 2);
    assert.equal(new Set(createIds).size, 1);
    assert.deepEqual(createdIds, createIds);
    const added = (await serverConversations()).filter(id => !before.has(id));
    assert.deepEqual(added, [createIds[0]]);
    await roundTrip('跨页恢复');
    await root.getByText(/请重新选择.*2/).waitFor();
    assert(await send.isDisabled());
    await shot('attachment-recover');
    await picker.setInputFiles(files[0]);
    assert(await send.isDisabled());
    await input.fill('跨页恢复后修改');
    assert(await send.isDisabled());
    assert.deepEqual(attachments, []);
    await picker.setInputFiles(files[1]);
    await send.click();
    await root.getByText('已收到合成内容').first().waitFor();
    assert.equal(uploaded.length, 4);
    assert.deepEqual(attachments, [uploaded.slice(2)]);
    await roundTrip('');
    assert.equal(await root.getByText(/请重新选择/).count(), 0);
    assert.deepEqual(errors, []);
    checks.push('real creation receipt replayed once, reselect all missing attachments before sending');
    results.push({
      width, height, checks, errors, explicitWrites: posts.length,
      recovery: {
        createAttempts: createIds.length, newServerConversations: added.length,
        submissions: attachments.length, filesAttached: attachments[0].length,
      },
    });
    console.log('PASS', width, checks.length);
  } catch (error) {
    console.error(width, checks, errors, 'writes', posts.length);
    await shot('failure').catch(() => {});
    throw error;
  } finally {
    firstExecutors.resolve();
    listGate?.resolve();
    sendGate?.resolve();
    await context.unrouteAll({ behavior: 'wait' });
    await context.close();
  }
}

let browser;
try {
  browser = await (await loadChromium()).launch({ executablePath: chromePath, headless: true });
  for (const [width, height] of [[320, 568], [390, 844], [1360, 900]])
    await run(browser, width, height);
  await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2));
} finally {
  await browser?.close();
  await app.close();
}

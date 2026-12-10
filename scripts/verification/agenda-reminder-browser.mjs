// Isolated HTTP/SQLite, the real built app, headless Chrome and a simulated Android LocalNotifications bridge.
// Run `npm run build` first: the local server serves `dist`. This script never uses ADB, a phone or the public internet.
// Usage: ASTRAL_PLAYWRIGHT_MODULE=<playwright-core index.js> node scripts/verification/agenda-reminder-browser.mjs [output-dir]
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createApp } from '../../server/index.mjs';

const playwright = await import(process.env.ASTRAL_PLAYWRIGHT_MODULE || 'playwright-core');
const chromium = playwright.chromium ?? playwright.default.chromium;
const output = resolve(process.argv[2] || '/tmp/astral-agenda-reminder-ui');
await mkdir(output, { recursive: true });

const two = (value) => String(value).padStart(2, '0');
const day = (offset) => {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
};
const clean = (value) => (value ?? '').replace(/\s+/g, ' ').trim();
const knownWarnings = new Set();

// The simulated Android plugin keeps scheduled notifications in localStorage, including across reloads.
// The function is serialized into the browser context and must not capture this script's scope.
const bridge = function bridge() {
  const KEY = 'fake.local-notifications.v1';
  const mode = sessionStorage.getItem('fake.reminders:mode') || 'grant';
  const saved = JSON.parse(localStorage.getItem(KEY) || '{}');
  const state = window.__reminders = {
    pending: new Map((saved.pending || []).map((item) => [String(item.id), item])),
    channels: new Map((saved.channels || []).map((item) => [item.id, item])),
    calls: saved.calls || [],
    display: saved.display || 'prompt',
    exact: saved.exact || 'denied',
    mode,
    settingsOpened: saved.settingsOpened || 0,
  };
  const persist = () => localStorage.setItem(KEY, JSON.stringify({
    pending: [...state.pending.values()], channels: [...state.channels.values()], calls: state.calls,
    display: state.display, exact: state.exact, settingsOpened: state.settingsOpened,
  }));
  state.setSystemPermissions = ({ display = state.display, exact = state.exact, removedIds = [] } = {}) => {
    state.display = display;
    state.exact = exact;
    for (const id of removedIds) state.pending.delete(String(id));
    persist();
  };
  const copy = (value) => structuredClone(value);
  const methods = {
    checkPermissions() {
      state.calls.push('checkPermissions');
      persist();
      return Promise.resolve({ display: state.display, sound: state.display });
    },
    requestPermissions() {
      state.calls.push('requestPermissions');
      state.display = state.mode === 'deny' ? 'denied' : 'granted';
      persist();
      return Promise.resolve({ display: state.display, sound: state.display });
    },
    checkExactNotificationSetting() {
      state.calls.push('checkExactNotificationSetting');
      persist();
      return Promise.resolve({ exact_alarm: state.exact });
    },
    changeExactNotificationSetting() {
      state.calls.push('changeExactNotificationSetting');
      state.exact = 'granted';
      persist();
      return Promise.resolve({ exact_alarm: state.exact });
    },
    createChannel(options = {}) {
      state.calls.push('createChannel');
      if (options.id) state.channels.set(options.id, { ...options });
      persist();
      return Promise.resolve({});
    },
    listChannels() {
      state.calls.push('listChannels');
      persist();
      return Promise.resolve({ channels: [...state.channels.values()].map(copy) });
    },
    schedule(options = {}) {
      state.calls.push('schedule');
      const scheduled = [];
      for (const notification of options.notifications || []) {
        const item = {
          ...notification,
          schedule: notification.schedule ? {
            ...notification.schedule,
            at: notification.schedule.at instanceof Date
              ? notification.schedule.at.toISOString()
              : notification.schedule.at,
          } : undefined,
        };
        state.pending.set(String(item.id), item);
        scheduled.push({ id: item.id });
      }
      persist();
      return Promise.resolve({ notifications: scheduled });
    },
    cancel(options = {}) {
      state.calls.push('cancel');
      for (const item of options.notifications || []) state.pending.delete(String(item.id));
      persist();
      return Promise.resolve({});
    },
    getPending() {
      state.calls.push('getPending');
      persist();
      return Promise.resolve({ notifications: [...state.pending.values()].map(copy) });
    },
    addListener() { return Promise.resolve('reminder-listener'); },
    removeListener() { return Promise.resolve('reminder-listener'); },
  };
  const header = (name, names) => ({
    name, jsName: name,
    methods: [...new Set(['addListener', 'removeListener', ...names])].map((method) => ({ name: method, rtype: 'promise' })),
  });
  const others = {
    AppAppearance: { setTheme: {}, openNotificationSettings: {} },
    AppUpdates: { status: { state: 'idle', received: 0, total: 0 }, download: { ready: false }, install: { opened: true } },
    AstralEntry: {}, AstralMailLinks: { open: { opened: true } },
    AstralSpeech: { available: { available: false } },
    Geolocation: { requestPermissions: { location: 'prompt', coarseLocation: 'prompt' } },
  };
  window.androidBridge = {};
  window.Capacitor = {
    PluginHeaders: [
      header('LocalNotifications', Object.keys(methods)),
      ...Object.entries(others).map(([name, values]) => header(name, Object.keys(values))),
    ],
    nativePromise(plugin, method, options) {
      if (plugin === 'LocalNotifications' && methods[method]) return methods[method](options);
      if (plugin === 'AppAppearance' && method === 'openNotificationSettings') { state.calls.push(method); persist(); return Promise.resolve({}); }
      if (method === 'addListener' || method === 'removeListener') return Promise.resolve('reminder-listener');
      const answer = others[plugin]?.[method];
      return answer === undefined ? Promise.resolve({}) : Promise.resolve(copy(answer));
    },
    nativeCallback: () => 'reminder-listener',
  };
};

// Sign in only with accounts created by this isolated server; never read or reuse a real account.
const enter = function enter({ account, theme, install }) {
  if (account && location.origin === account.server && !sessionStorage.getItem('fake.reminders:keep')) {
    sessionStorage.setItem('astral.account', JSON.stringify(account));
    localStorage.setItem('astral.appearance', theme);
    localStorage.setItem('astral.appearanceMode', theme);
    const style = document.createElement('style');
    style.textContent = '.pet-overlay{display:none!important}';
    document.addEventListener('DOMContentLoaded', () => document.head.appendChild(style));
  }
  if (!window.androidBridge) (0, eval)(`(${install})`)();
};

let app;
let browser;
const root = await mkdtemp(join(tmpdir(), 'astral-agenda-reminder-'));
const results = [];
try {
  const admin = 'reminder-browser-isolated-admin-' + randomUUID();
  app = await createApp({
    token: admin,
    dataDir: root,
    startBriefings: false,
    notifications: { start: false },
    piConfig: {
      url: 'http://fixture-pi', token: 'fixture',
      fetch: async (url) => {
        const path = new URL(url).pathname;
        if (path === '/schedules/pending') return Response.json({ runs: [] });
        if (path === '/projects') return Response.json({ projects: [{ id: 'workspace', name: '验收项目', readOnly: false }] });
        if (path === '/run/stream') return new Response(JSON.stringify({ type: 'done', output: '离线提醒浏览器验收。', tools: [] }) + '\n',
          { headers: { 'Content-Type': 'application/x-ndjson' } });
        if (path === '/cancel') return Response.json({ ok: true });
        return Response.json({ ok: true });
      },
    },
  });
  await new Promise((resolveListen) => app.server.listen(0, '127.0.0.1', resolveListen));
  const server = 'http://127.0.0.1:' + app.server.address().port;
  async function req(path, token, input, method) {
    const response = await fetch(server + '/api' + path, {
      method: method || (input ? 'POST' : 'GET'),
      headers: {
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(input ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(input ? { body: JSON.stringify(input) } : {}),
    });
    const body = await response.json();
    assert.ok(response.ok, JSON.stringify({ path, status: response.status, body }));
    return body;
  }

  const password = randomUUID() + randomUUID();
  let accountSerial = 0;
  let firstAccount = null;
  const account = async () => {
    accountSerial += 1;
    const made = accountSerial === 1
      ? await req('/auth/bootstrap', admin, {
        username: 'reminderui', displayName: '提醒验收', password, adminToken: admin,
      })
      : await req('/auth/register', '', {
        username: 'reminderui' + accountSerial,
        displayName: '提醒验收 ' + accountSerial,
        password,
        invite: (await req('/auth/invitations', firstAccount.token, {})).code,
      });
    firstAccount ??= made;
    assert.ok(made.token && made.user?.id, 'isolated account creation returns a session');
    return made;
  };
  const add = (token, fields) => req('/superagent/agenda', token, {
    id: randomUUID(), kind: 'event', time: null, notes: '', ...fields,
  });
  const seedTimed = async (token) => {
    const date = day(1);
    // Tomorrow at 23:50 stays in the future while still exercising the exact-time path.
    const event = await add(token, { title: '隔离验收周会', date, time: '23:50', notes: '合成备注' });
    const todo = await add(token, { kind: 'todo', title: '隔离验收取药', date, time: '23:50' });
    await add(token, { title: '没有具体时间的事项', date });
    await add(token, { kind: 'todo', title: '未排期待办', date: null });
    return { event: event.item, todo: todo.item };
  };

  browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
  const region = (page) => page.getByRole('region', { name: '手机本地提醒状态' });
  const pending = (page) => page.evaluate(async () => (await window.__reminders
    ? await new Promise((resolvePending) => {
      const plugin = window.Capacitor;
      plugin.nativePromise('LocalNotifications', 'getPending', {}).then(resolvePending);
    }) : { notifications: [] }).notifications);
  const phoneCalls = (page) => page.evaluate(() => window.__reminders.calls.slice());
  const setGlobalPreview = (page, owner, preview) => page.evaluate(({ account, value }) => {
    const storageKey = `astral.notifications::${account}`;
    const existing = JSON.parse(localStorage.getItem(storageKey) || '{}');
    localStorage.setItem(storageKey, JSON.stringify({ ...existing, preview: value }));
    window.dispatchEvent(new CustomEvent('astral:notification-preview', { detail: { storageKey, preview: value } }));
  }, { account: owner.user.id, value: preview });
  const waitState = async (page, state) => {
    await page.waitForFunction((expected) => document.querySelector('[aria-label="手机本地提醒状态"]')?.dataset.status === expected,
      state, { timeout: 15000 });
  };
  const openAgenda = async (page) => {
    await page.locator('.page-section-trigger').click();
    await page.getByRole('complementary', { name: '个人助理面板' }).getByRole('tab', { name: '日程', exact: true }).click();
    await region(page).waitFor();
  };
  const fits = async (page, name) => {
    const dimensions = await page.evaluate(() => ({ viewport: innerWidth, document: document.documentElement.scrollWidth }));
    assert.ok(dimensions.document <= dimensions.viewport + 1, `${name}: document has no horizontal overflow (${JSON.stringify(dimensions)})`);
    const agenda = await page.getByRole('region', { name: '个人日程和待办' }).evaluate((node) => ({ client: node.clientWidth, scroll: node.scrollWidth }));
    assert.ok(agenda.scroll <= agenda.client + 1, `${name}: agenda has no horizontal overflow (${JSON.stringify(agenda)})`);
  };
  const check = (checks, name, condition, detail = '') => {
    assert.ok(condition, name + (detail ? ': ' + detail : ''));
    checks.push(name);
  };
  const createPhone = async (owner, { width = 375, theme = 'light', mode = 'grant', storageState } = {}) => {
    const context = await browser.newContext({ viewport: { width, height: 860 }, timezoneId: 'Asia/Shanghai', colorScheme: theme, storageState });
    await context.addInitScript(
      ({ account: signedIn, theme: appearance, mode: permissionMode, install, enterSource }) => {
        sessionStorage.setItem('fake.reminders:mode', permissionMode);
        (0, eval)(`(${enterSource})`)({ account: signedIn, theme: appearance, install });
      },
      {
        account: owner ? { ...owner, server } : null,
        theme, mode, install: bridge.toString(), enterSource: enter.toString(),
      },
    );
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    const runtimeErrors = [];
    page.on('pageerror', (error) => runtimeErrors.push(error.message));
    page.on('console', (message) => {
      if (message.type() !== 'error') return;
      const text = message.text();
      if (text.includes("font-src 'self'") && text.includes('data:font/woff2')) knownWarnings.add('CSP blocked an embedded data:font/woff2 font.');
      else if (!/ERR_INTERNET_DISCONNECTED|net::ERR_FAILED/i.test(text)) runtimeErrors.push(text);
    });
    await page.goto(server + '/?demo=superagent&view=legacy');
    return { context, page, runtimeErrors };
  };
  const runCase = async (name, body) => {
    const checks = [];
    try {
      await body(checks);
      results.push({ case: name, assertions: checks, result: 'passed' });
      console.log(`通过 ${name}（${checks.length} 项）`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      results.push({ case: name, assertions: checks, result: 'failed', error: message });
      console.error(`失败 ${name}\n${message}`);
    }
  };

  // Normal scheduling, privacy preview, native permission settings, completed-item cancellation and disabling.
  await runCase('正常登记-隐私预览-完成取消-关闭 (375px 浅色)', async (checks) => {
    const owner = await account();
    const seeded = await seedTimed(owner.token);
    const { context, page, runtimeErrors } = await createPhone(owner, { width: 375, theme: 'light' });
    try {
      await openAgenda(page);
      await fits(page, 'normal initial view');
      check(checks, '375px 浅色日程无横向溢出', true);
      const card = region(page);
      check(checks, '初始为关闭状态', (await card.getAttribute('data-status')) === 'off');
      await card.getByRole('button', { name: '开启', exact: true }).click();
      await waitState(page, 'synced');
      let scheduled = await pending(page);
      check(checks, '仅登记未来带具体时间事项', scheduled.length === 2, `实际 ${scheduled.length} 条`);
      check(checks, '默认通知不暴露事项标题', scheduled.every((item) => item.title === '星屿' && item.body === '你有一条日程提醒'));
      check(checks, '不登记无时间或未排期事项', scheduled.every((item) => !['没有具体时间的事项', '未排期待办'].includes(item.title)));
      check(checks, '登记时间在未来且使用星屿通知类别', scheduled.every((item) => Date.parse(item.schedule?.at) > Date.now() && item.channelId === 'astral-tasks'));
      const observedCalls = await phoneCalls(page);
      check(checks, '检查权限、请求权限并创建/读取通知类别', ['checkPermissions', 'requestPermissions', 'checkExactNotificationSetting', 'createChannel', 'listChannels']
        .every((method) => observedCalls.includes(method)));

      await card.getByRole('button', { name: '设置', exact: true }).click();
      const settings = page.getByRole('dialog', { name: '手机本地提醒设置' });
      await settings.waitFor();
      await page.screenshot({ path: join(output, 'normal-settings-375-light.png'), animations: 'disabled' });
      await fits(page, 'normal settings');
      const box = await settings.boundingBox();
      check(checks, '设置面板完整位于 375px 视口内', !!box && box.x >= -1 && box.x + box.width <= 376);
      const privacy = settings.getByRole('checkbox', { name: /通知栏显示事项标题/ });
      check(checks, '设置默认关闭标题预览', !(await privacy.isChecked()));
      check(checks, '设置预览默认展示私密文案', (await settings.getByLabel('通知文案示意').innerText()).includes('私密隐藏'));
      await privacy.check();
      await waitState(page, 'synced');
      check(checks, '全局预览关闭、提醒预览开启时仍隐藏标题', (await pending(page)).every((item) => item.title === '星屿'));
      await setGlobalPreview(page, owner, true);
      await page.waitForFunction((title) => [...window.__reminders.pending.values()].some((item) => item.title === title), seeded.event.title);
      scheduled = await pending(page);
      check(checks, '两个预览均开启后通知登记标题', scheduled.some((item) => item.title === seeded.event.title));
      check(checks, '开启预览后通知登记正文仍为概括提醒', scheduled.every((item) => item.body === '日程提醒'));
      await setGlobalPreview(page, owner, false);
      await page.waitForFunction(() => window.__reminders.pending.size === 2 && [...window.__reminders.pending.values()].every((item) => item.title === '星屿'));
      check(checks, '关闭全局预览后未来提醒不再包含标题', (await pending(page)).every((item) => item.title === '星屿'));
      await setGlobalPreview(page, owner, true);
      await page.waitForFunction((title) => [...window.__reminders.pending.values()].some((item) => item.title === title), seeded.event.title);
      await privacy.uncheck();
      await page.waitForFunction(() => window.__reminders.pending.size === 2 && [...window.__reminders.pending.values()].every((item) => item.title === '星屿' && item.body === '你有一条日程提醒'));
      check(checks, '全局预览开启、提醒预览关闭时隐藏标题', (await pending(page)).every((item) => item.title === '星屿' && item.body === '你有一条日程提醒'));
      await privacy.check();
      await page.waitForFunction((title) => [...window.__reminders.pending.values()].some((item) => item.title === title), seeded.event.title);
      await settings.getByRole('button', { name: '去授权', exact: true }).click();
      await page.waitForFunction(() => window.__reminders.exact === 'granted');
      check(checks, '精确闹钟设置调用原生模拟桥', (await phoneCalls(page)).includes('changeExactNotificationSetting'));
      await settings.getByRole('button', { name: '关闭', exact: true }).click();
      await settings.waitFor({ state: 'detached' });
      await fits(page, 'normal settings closed');

      await page.getByRole('group', { name: '日程视图' }).getByRole('button', { name: '待办', exact: true }).click();
      await page.getByRole('button', { name: '完成待办 隔离验收取药' }).click();
      await page.waitForFunction(() => window.__reminders.pending.size === 1);
      const afterComplete = await pending(page);
      check(checks, '完成带时间待办后取消对应的本机登记', afterComplete.length === 1);
      check(checks, '取消完成事项调用 LocalNotifications.cancel', (await phoneCalls(page)).includes('cancel'));
      check(checks, '取消后保留另一条未完成事项', afterComplete.every((item) => item.title === seeded.event.title));

      await card.getByRole('button', { name: '设置', exact: true }).click();
      const closeSettings = page.getByRole('dialog', { name: '手机本地提醒设置' });
      await closeSettings.waitFor();
      const enabled = closeSettings.getByRole('checkbox', { name: /启用手机本地定时提醒/ });
      check(checks, '关闭前设置开关已启用', await enabled.isChecked());
      await enabled.uncheck();
      await waitState(page, 'off');
      await page.waitForFunction(() => window.__reminders.pending.size === 0);
      check(checks, '关闭提醒会清除本机全部登记', (await pending(page)).length === 0);
      check(checks, '关闭后关闭设置面板可正常返回', await closeSettings.getByRole('button', { name: '完成', exact: true }).isVisible());
      await closeSettings.getByRole('button', { name: '完成', exact: true }).click();
      await closeSettings.waitFor({ state: 'detached' });
      await fits(page, 'normal off view');
      check(checks, '本场景无运行时错误', runtimeErrors.length === 0, runtimeErrors.join(' | '));
    } finally { await context.close(); }
  });

  // Empty state also covers a narrow dark viewport.
  await runCase('空状态 (320px 深色)', async (checks) => {
    const owner = await account();
    const { context, page, runtimeErrors } = await createPhone(owner, { width: 320, theme: 'dark' });
    try {
      await openAgenda(page);
      await fits(page, 'empty initial view');
      check(checks, '320px 深色日程无横向溢出', true);
      check(checks, '空账号提醒默认关闭', (await region(page).getAttribute('data-status')) === 'off');
      await region(page).getByRole('button', { name: '开启', exact: true }).click();
      await waitState(page, 'empty');
      await page.screenshot({ path: join(output, 'empty-320-dark.png') });
      check(checks, '没有带具体时间事项时展示空状态', (await region(page).innerText()).includes('暂无带具体时间的未完成事项'));
      check(checks, '空状态没有创建本机通知', (await pending(page)).length === 0);
      await region(page).getByRole('button', { name: '设置', exact: true }).click();
      const settings = page.getByRole('dialog', { name: '手机本地提醒设置' });
      const box = await settings.boundingBox();
      check(checks, '320px 设置面板不超出视口', !!box && box.x >= -1 && box.x + box.width <= 321);
      await fits(page, 'empty settings');
      await settings.getByRole('button', { name: '完成', exact: true }).click();
      check(checks, '空场景无运行时错误', runtimeErrors.length === 0, runtimeErrors.join(' | '));
    } finally { await context.close(); }
  });

  // The native permission prompt can be refused without registering anything or enabling preferences.
  await runCase('通知权限拒绝 (320px 浅色)', async (checks) => {
    const owner = await account();
    await seedTimed(owner.token);
    const { context, page, runtimeErrors } = await createPhone(owner, { width: 320, theme: 'light', mode: 'deny' });
    try {
      await openAgenda(page);
      await fits(page, 'permission denied view');
      check(checks, '320px 浅色日程无横向溢出', true);
      await region(page).getByRole('button', { name: '开启', exact: true }).click();
      await waitState(page, 'denied');
      await page.screenshot({ path: join(output, 'denied-320-light.png') });
      check(checks, '拒绝权限显示明确状态', (await region(page).innerText()).includes('通知权限已拒绝'));
      check(checks, '拒绝权限不登记通知', (await pending(page)).length === 0);
      check(checks, '拒绝权限时模拟 requestPermissions 返回 denied', (await page.evaluate(() => window.__reminders.display)) === 'denied');
      await region(page).getByRole('button', { name: '去系统设置', exact: true }).click();
      check(checks, '拒绝状态提供系统设置入口', (await phoneCalls(page)).includes('openNotificationSettings'));
      check(checks, '权限拒绝场景无运行时错误', runtimeErrors.length === 0, runtimeErrors.join(' | '));
    } finally { await context.close(); }
  });

  // An actual failed loopback agenda fetch, followed by recovery and a successful retry.
  await runCase('网络失败与重试 (375px 深色)', async (checks) => {
    const owner = await account();
    await seedTimed(owner.token);
    const { context, page, runtimeErrors } = await createPhone(owner, { width: 375, theme: 'dark' });
    try {
      await openAgenda(page);
      await fits(page, 'network initial view');
      check(checks, '375px 深色日程无横向溢出', true);
      await region(page).getByRole('button', { name: '开启', exact: true }).click();
      await waitState(page, 'synced');
      await region(page).getByRole('button', { name: '设置', exact: true }).click();
      const settings = page.getByRole('dialog', { name: '手机本地提醒设置' });
      await context.setOffline(true);
      await settings.getByRole('button', { name: '立即同步', exact: true }).click();
      await waitState(page, 'failed');
      await page.screenshot({ path: join(output, 'offline-375-dark.png') });
      check(checks, '网络不可用时进入失败状态', (await region(page).innerText()).includes('同步失败'));
      check(checks, '网络失败不伪报本机状态已确认', (await settings.innerText()).includes('本机提醒状态尚未确认'));
      await fits(page, 'network failure');
      await context.setOffline(false);
      await settings.getByRole('button', { name: '立即同步', exact: true }).click();
      await waitState(page, 'synced');
      check(checks, '网络恢复后重试成功且登记幂等', (await pending(page)).length === 2);
      check(checks, '网络故障场景无未预期运行时错误', runtimeErrors.length === 0, runtimeErrors.join(' | '));
      await settings.getByRole('button', { name: '完成', exact: true }).click();
    } finally { await context.close(); }
  });

  // New contexts model an app restart with the pending registry intact and a reboot with agenda alarms missing.
  // Both restore the same types of persisted data; this fixture does not execute Android's boot receiver or deliver alarms.
  await runCase('权限撤销与应用重开 (375px 深色)', async (checks) => {
    const owner = await account();
    await seedTimed(owner.token);
    const first = await createPhone(owner, { theme: 'dark' });
    let stateWithAlarms;
    let stateWithoutAlarms;
    let reminderIds;
    let permissionRequests;
    const ordinaryId = 42;
    const byId = (a, b) => a - b;
    const getReminderIds = (items) => items.filter((item) => item.id !== ordinaryId).map((item) => item.id).sort(byId);
    const privateReminder = (item) => item.title === '星屿' && item.body === '你有一条日程提醒';
    const requests = async (page) => (await phoneCalls(page)).filter((method) => method === 'requestPermissions').length;
    try {
      const { page } = first;
      await openAgenda(page);
      const card = region(page);
      await card.getByRole('button', { name: '开启', exact: true }).click();
      await waitState(page, 'synced');
      await page.evaluate((id) => window.Capacitor.nativePromise('LocalNotifications', 'schedule', {
        notifications: [{ id, title: '普通通知验收对照', body: '与日程登记无关' }],
      }), ordinaryId);
      const initial = await pending(page);
      reminderIds = getReminderIds(initial);
      check(checks, '提醒通过桥接登记为两个不同的负 32 位整数 ID',
        reminderIds.length === 2 && new Set(reminderIds).size === 2
        && reminderIds.every((id) => Number.isInteger(id) && id >= -2147483648 && id < 0));
      check(checks, '负数日程登记默认隐藏标题', initial.filter((item) => item.id < 0).every(privateReminder));
      await card.getByRole('button', { name: '设置', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: '手机本地提醒设置' });
      await dialog.getByRole('button', { name: '去授权', exact: true }).click();
      await dialog.getByRole('button', { name: '精确权限设置', exact: true }).waitFor();
      await dialog.getByRole('button', { name: '完成', exact: true }).click();
      await waitState(page, 'synced');
      permissionRequests = await requests(page);

      await page.evaluate((ids) => {
        window.__reminders.setSystemPermissions({ exact: 'denied', removedIds: ids });
        document.dispatchEvent(new Event('visibilitychange'));
      }, reminderIds);
      await card.getByText('已登记 2 条 · 非精确', { exact: true }).waitFor();
      assert.deepEqual(getReminderIds(await pending(page)), reminderIds);
      check(checks, '撤销精确权限后回到前台，复用原编号并按非精确方式登记', true);
      check(checks, '恢复登记未再弹普通通知授权', await requests(page) === permissionRequests);
      check(checks, '精确权限恢复流程未清掉正数普通通知', (await pending(page)).some((item) => item.id === ordinaryId));
      stateWithAlarms = await first.context.storageState();

      await page.evaluate((ids) => {
        window.__reminders.setSystemPermissions({ display: 'denied', removedIds: ids });
        document.dispatchEvent(new Event('visibilitychange'));
      }, reminderIds);
      await waitState(page, 'denied');
      check(checks, '撤销普通通知权限后显示拒绝，模拟系统移除的登记不会被补回',
        (await card.innerText()).includes('通知权限已拒绝') && getReminderIds(await pending(page)).length === 0);
      check(checks, '普通通知权限撤销后回前台也未主动申请授权', await requests(page) === permissionRequests);
      await page.screenshot({ path: join(output, 'revoked-375-dark.png'), animations: 'disabled' });
      await fits(page, 'revoked permission view');

      await page.evaluate(() => window.__reminders.setSystemPermissions({ display: 'granted' }));
      check(checks, '恢复权限后关闭应用时，模拟系统仍无日程登记', getReminderIds(await pending(page)).length === 0);
      stateWithoutAlarms = await first.context.storageState();
      check(checks, '重开前无运行时错误', first.runtimeErrors.length === 0, first.runtimeErrors.join(' | '));
    } finally { await first.context.close(); }

    for (const { scenario, storageState } of [
      { scenario: '模拟关进程后重开，系统登记仍在', storageState: stateWithAlarms },
      { scenario: '模拟重启后打开应用，日程登记丢失', storageState: stateWithoutAlarms },
    ]) {
      const { context, page, runtimeErrors } = await createPhone(owner, { theme: 'dark', storageState });
      try {
        await openAgenda(page);
        await waitState(page, 'synced');
        await region(page).getByText('已登记 2 条 · 非精确', { exact: true }).waitFor();
        const restored = await pending(page);
        assert.deepEqual(getReminderIds(restored), reminderIds);
        check(checks, `${scenario}，只保留原有编号的两条提醒`, true);
        check(checks, `${scenario}，标题仍隐藏且正数普通通知保留`,
          restored.filter((item) => item.id < 0).every(privateReminder) && restored.some((item) => item.id === ordinaryId));
        check(checks, `${scenario}，无需再次请求普通通知权限`, await requests(page) === permissionRequests);
        check(checks, `${scenario}，页面正常运行`, runtimeErrors.length === 0, runtimeErrors.join(' | '));
      } finally { await context.close(); }
    }
  });

  // Switching to another synthetic account on the same browser profile must cancel the old account's reminders.
  await runCase('账号切换隔离 (375px 深色)', async (checks) => {
    const first = await account();
    const second = await account();
    await seedTimed(first.token);
    await add(second.token, { title: '第二账号的私密事项', date: day(1), time: '23:50' });
    const { context, page, runtimeErrors } = await createPhone(first, { width: 375, theme: 'dark' });
    try {
      await openAgenda(page);
      await fits(page, 'account switch initial view');
      await region(page).getByRole('button', { name: '开启', exact: true }).click();
      await waitState(page, 'synced');
      const previous = await pending(page);
      check(checks, '首账号登记两条提醒', previous.length === 2);
      await page.evaluate((accountInfo) => {
        sessionStorage.setItem('fake.reminders:keep', '1');
        sessionStorage.setItem('astral.account', JSON.stringify(accountInfo));
      }, { ...second, server });
      await page.reload();
      await openAgenda(page);
      await waitState(page, 'off');
      await page.waitForFunction(() => window.__reminders.pending.size === 0);
      check(checks, '切换账号时取消原账号全部本机提醒', (await pending(page)).length === 0);
      check(checks, '账号切换实际调用原生取消', (await phoneCalls(page)).includes('cancel'));
      check(checks, '新账号默认关闭提醒', (await region(page).getAttribute('data-status')) === 'off');
      await region(page).getByRole('button', { name: '开启', exact: true }).click();
      await waitState(page, 'synced');
      const newAccountPending = await pending(page);
      check(checks, '新账号仅登记自己的带时间事项', newAccountPending.length === 1 && newAccountPending.every((item) => item.title === '星屿'));
      check(checks, '新账号不复用已清理的旧账号通知编号',
        newAccountPending.every((item) => item.id < 0 && previous.every((old) => old.id !== item.id)));
      check(checks, '本地持久通知在 reload 后可由 getPending 查询', (await phoneCalls(page)).includes('getPending'));
      await fits(page, 'account switch result');
      check(checks, '账号隔离场景无运行时错误', runtimeErrors.length === 0, runtimeErrors.join(' | '));
    } finally { await context.close(); }
  });

  await runCase('全局预览设置联动 (375px 浅色)', async (checks) => {
    const owner = await account();
    const seeded = await seedTimed(owner.token);
    const { context, page, runtimeErrors } = await createPhone(owner, { width: 375, theme: 'light' });
    try {
      await openAgenda(page);
      await region(page).getByRole('button', { name: '开启', exact: true }).click();
      await waitState(page, 'synced');
      await region(page).getByRole('button', { name: '设置', exact: true }).click();
      const settings = page.getByRole('dialog', { name: '手机本地提醒设置' });
      await settings.getByRole('checkbox', { name: /通知栏显示事项标题/ }).check();
      await waitState(page, 'synced');
      check(checks, '全局开关关闭时提醒独立开关不能暴露标题', (await pending(page)).every((item) => item.title === '星屿'));
      await settings.getByRole('button', { name: '完成', exact: true }).click();
      await page.getByRole('button', { name: '收起栏目面板', exact: true }).click();
      await page.locator('nav.mobile-bottom-nav').getByRole('button', { name: /^更多/ }).click();
      await page.locator('.sidebar-bottom').getByRole('button', { name: '连接与设置', exact: true }).click();
      await page.locator('.page-section-trigger').click();
      await page.getByRole('complementary', { name: '设置分组' }).getByText('通知', { exact: true }).click();
      const notificationSettings = page.getByRole('region', { name: '通知设置' });
      const global = notificationSettings.getByRole('checkbox', { name: /在系统通知中显示内容预览/ });
      check(checks, '全局预览默认关闭', !(await global.isChecked()));
      await global.check();
      await page.waitForFunction((title) => [...window.__reminders.pending.values()].some((item) => item.title === title), seeded.event.title);
      check(checks, '真实全局开关开启后允许提醒显示标题', (await pending(page)).some((item) => item.title === seeded.event.title));
      await global.uncheck();
      await page.waitForFunction(() => window.__reminders.pending.size === 2 && [...window.__reminders.pending.values()].every((item) => item.title === '星屿'));
      check(checks, '真实全局开关关闭后已排定提醒隐藏标题', (await pending(page)).every((item) => item.title === '星屿'));
      check(checks, '全局开关联动无未预期运行时错误', runtimeErrors.length === 0, runtimeErrors.join(' | '));
    } finally { await context.close(); }
  });

  const failed = results.filter((result) => result.result !== 'passed');
  await writeFile(join(output, 'results.json'), JSON.stringify({
    execution: 'isolated loopback HTTP/SQLite with synthetic accounts and agenda data; built dist; headless Chrome; simulated persistent LocalNotifications bridge; no ADB, physical phone or public network',
    knownWarnings: [...knownWarnings],
    results,
  }, null, 2) + '\n');
  console.log(JSON.stringify(results, null, 2));
  if (failed.length) process.exitCode = 1;
} finally {
  await browser?.close();
  if (app) {
    app.server.closeAllConnections();
    await new Promise((resolveClose) => app.server.close(resolveClose));
  }
  await rm(root, { recursive: true, force: true });
}

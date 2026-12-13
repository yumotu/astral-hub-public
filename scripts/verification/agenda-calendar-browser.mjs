// Authenticated HTTP/SQLite with a synthetic model, headless Chrome and a simulated Android
// calendar bridge. This checks the calendar sync inside the built app, not a physical phone.
// Run `npm run build` first: the server serves `dist`.
// Usage: ASTRAL_PLAYWRIGHT_MODULE=<playwright-core index.js> node scripts/verification/agenda-calendar-browser.mjs [output-dir]
import assert from 'node:assert/strict';
import { agendaTrigger } from './pa-agenda-entry.mjs';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { createApp } from '../../server/index.mjs';
const playwright = await import(process.env.ASTRAL_PLAYWRIGHT_MODULE || 'playwright-core');
const chromium = playwright.chromium ?? playwright.default.chromium;
const output = resolve(process.argv[2] || '/tmp/astral-agenda-calendar-ui');
await mkdir(output, { recursive: true });

const day = (offset) => {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};
const clean = (value) => (value ?? '').replace(/\s+/g, ' ').trim();

// The simulated phone: a calendar kept in the page session, reached through the Capacitor bridge hooks.
// The bridge function is pasted into the page, so it must not rely on anything from this file.
const bridge = function bridge() {
  const MARKER = '由星屿同步';
  const KEY = 'fake.phone';
  const saved = JSON.parse(sessionStorage.getItem(KEY) || '{}');
  const mode = sessionStorage.getItem(KEY + ':mode') || 'one';
  const phone = (window.__phone = {
    events: new Map(Object.entries(saved.events || {})),
    next: saved.next || 1,
    calls: [],
    granted: false,
    answer: mode !== 'deny',
    calendars: mode === 'two' ? [{ id: '1', name: '手机本地日历', local: true }, { id: '2', name: '工作日程', local: false }]
      : mode === 'ten' ? Array.from({ length: 10 }, (_, index) => ({ id: String(index + 1), name: (index < 8 ? '手机日历 ' : '账号日历 ') + (index + 1), local: index < 8 }))
      : [{ id: '1', name: '手机本地日历', local: true }],
    unsupported: mode === 'unsupported',
    fail: null,
    settingsOpened: 0,
    editor: 0,
  });
  const persist = () => sessionStorage.setItem(KEY, JSON.stringify({ events: Object.fromEntries(phone.events), next: phone.next }));
  const description = (event) => [event.notes, MARKER].filter(Boolean).join('\n\n');
  const ours = (event) => String(event?.description ?? '').includes(MARKER);
  const calendar = (method, options = {}) => {
    if (phone.unsupported && ['insert', 'update', 'remove'].includes(method))
      return Promise.reject(Object.assign(new Error('这台手机不允许星屿写入日历'), { code: 'unsupported' }));
    if (phone.fail === method) return Promise.reject(Object.assign(new Error('模拟的日历故障'), { code: 'failed' }));
    switch (method) {
      case 'status':
        return Promise.resolve({ granted: phone.granted, calendars: phone.granted ? phone.calendars : [] });
      case 'requestPermission':
        phone.granted = phone.answer;
        return Promise.resolve({ granted: phone.answer });
      case 'existing':
        return Promise.resolve({ ids: (options.ids || []).filter((id) => phone.events.has(id)) });
      case 'insert': {
        const id = String(phone.next++);
        phone.events.set(id, { ...options.event, description: description(options.event), calendarId: options.calendarId });
        persist();
        return Promise.resolve({ id });
      }
      case 'update': {
        const current = phone.events.get(options.eventId);
        if (!ours(current)) return Promise.resolve({ updated: false });
        phone.events.set(options.eventId, { ...options.event, description: description(options.event), calendarId: current.calendarId });
        persist();
        return Promise.resolve({ updated: true });
      }
      case 'remove': {
        let removed = 0;
        for (const id of options.ids || []) {
          if (!ours(phone.events.get(id))) continue;
          phone.events.delete(id);
          removed += 1;
        }
        persist();
        return Promise.resolve({ removed });
      }
      case 'openAppSettings':
        phone.settingsOpened += 1;
        return Promise.resolve({});
      case 'openEditor':
        phone.editor += 1;
        return Promise.resolve({ saved: true });
      default:
        return Promise.reject(new Error('unknown AgendaCalendar method ' + method));
    }
  };
  const others = {
    AppAppearance: { setTheme: {}, openNotificationSettings: {} },
    AstralEntry: {}, AstralMailLinks: { open: { opened: true } }, AstralSpeech: { available: { available: false } },
    AppUpdates: { status: { state: 'idle', received: 0, total: 0 }, download: { ready: false }, install: { opened: true } },
    LocalNotifications: {
      checkPermissions: { display: 'prompt', sound: 'prompt' }, requestPermissions: { display: 'granted', sound: 'granted' },
      listChannels: { channels: [] }, getDeliveredNotifications: { notifications: [] }, createChannel: {}, schedule: { notifications: [] },
    },
    Geolocation: { requestPermissions: { location: 'prompt', coarseLocation: 'prompt' } },
  };
  const header = (name, methods) => ({ name, jsName: name, methods: [...new Set(['addListener', 'removeListener', ...methods])].map((m) => ({ name: m, rtype: 'promise' })) });
  const nativePromise = (plugin, method, options) => {
    if (plugin === 'AgendaCalendar') { phone.calls.push(method); return calendar(method, options); }
    if (method === 'addListener' || method === 'removeListener') return Promise.resolve('callback-1');
    const answer = others[plugin]?.[method];
    return answer === undefined ? Promise.resolve({}) : Promise.resolve(structuredClone(answer));
  };
  window.androidBridge = {};
  window.Capacitor = {
    PluginHeaders: [
      header('AgendaCalendar', ['status', 'requestPermission', 'existing', 'insert', 'update', 'remove', 'openAppSettings', 'openEditor']),
      ...Object.entries(others).map(([name, methods]) => header(name, Object.keys(methods))),
    ],
    nativePromise,
    nativeCallback: () => 'callback-1',
  };
};

// Signs the page in as `account` and installs the simulated phone. A session that asks to be kept
// (sessionStorage "fake.keep") is left alone, which is how the account is switched on one phone.
const enter = function enter({ account, theme, install }) {
  if (account && location.origin === account.server && !sessionStorage.getItem('fake.keep')) {
    sessionStorage.setItem('astral.account', JSON.stringify(account));
    localStorage.setItem('astral.appearance', theme);
    localStorage.setItem('astral.appearanceMode', theme);
    const style = document.createElement('style');
    style.textContent = '.pet-overlay{display:none!important}';
    document.addEventListener('DOMContentLoaded', () => document.head.appendChild(style));
  }
  if (!window.androidBridge) (0, eval)(`(${install})`)();
};

let app, browser;
const root = await mkdtemp(join(tmpdir(), 'astral-calendar-integrated-'));
const results = [];
try {
  const admin = 'calendar-ui-isolated-admin-' + randomUUID();
  app = await createApp({
    token: admin,
    dataDir: root,
    startBriefings: false,
    notifications: { start: false },
    piConfig: {
      url: 'http://fixture-pi', token: 'fixture',
      // A synthetic model: it answers with a fixed report and uses no tool.
      fetch: async (url) => {
        const path = new URL(url).pathname;
        if (path === '/schedules/pending') return Response.json({ runs: [] });
        if (path === '/projects') return Response.json({ projects: [{ id: 'workspace', name: '验收项目', readOnly: false }] });
        if (path === '/run/stream') return new Response(JSON.stringify({ type: 'done', output: '合成验收报告：这里是一段固定的回复。', tools: [] }) + '\n',
          { headers: { 'Content-Type': 'application/x-ndjson' } });
        if (path === '/cancel') return Response.json({ ok: true });
        return Response.json({ ok: true });
      },
    },
  });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const server = 'http://127.0.0.1:' + app.server.address().port;
  async function req(path, token, input, method) {
    const res = await fetch(server + '/api' + path, {
      method: method || (input ? 'POST' : 'GET'),
      headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(input ? { 'Content-Type': 'application/json' } : {}) },
      ...(input ? { body: JSON.stringify(input) } : {}),
    });
    const json = await res.json();
    assert.ok(res.ok, JSON.stringify({ path, code: res.status, json }));
    return json;
  }
  const password = 'isolated-calendar-password';
  let serial = 0;
  let first = null;
  const account = async () => {
    serial += 1;
    // Later accounts join through an invitation the first account issues.
    const made = serial === 1
      ? await req('/auth/bootstrap', admin, { username: 'calendarui', displayName: '日程验收', password, adminToken: admin })
      : await req('/auth/register', '', {
        username: 'calendar' + serial, displayName: '日程验收 ' + serial, password,
        invite: (await req('/auth/invitations', first.token, {})).code,
      });
    first ??= made;
    assert.ok(made.token && made.user?.id, 'signing in returns a session');
    return made;
  };
  const add = (token, fields) => req('/superagent/agenda', token, { id: randomUUID(), kind: 'event', time: null, notes: '', ...fields });
  const seed = (token) => Promise.all([
    add(token, { title: '产品周会', date: day(0), time: '09:30', notes: '三号会议室' }),
    add(token, { title: '取体检报告', date: day(1) }),
    add(token, { kind: 'todo', title: '续订域名', date: day(5) }),
    add(token, { kind: 'todo', title: '整理书架', date: null }),
  ]);
  const sync = (token) => req('/superagent/agenda/calendar-sync', token);

  browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
  const region = (page) => page.getByRole('region', { name: '个人日程和待办' });
  const rowStatus = async (page) => clean(await region(page).locator('.sa-calendar-sync-copy small').textContent());
  const rowButton = (page) => region(page).locator('.sa-calendar-sync-row button');
  const phoneState = (page) => page.evaluate(() => ({
    events: [...window.__phone.events.entries()],
    calls: window.__phone.calls.slice(),
    settingsOpened: window.__phone.settingsOpened,
    editor: window.__phone.editor,
  }));
  const waitStatus = async (page, text) => {
    await region(page).locator('.sa-calendar-sync-copy small').filter({ hasText: text }).waitFor({ timeout: 15000 });
    return rowStatus(page);
  };
  const openAgenda = async (page) => {
    await page.locator('.page-section-trigger').click();
    await page.getByRole('complementary', { name: '个人助理面板' }).getByRole('tab', { name: '日程', exact: true }).click();
    await region(page).locator('.sa-calendar-sync-row').waitFor();
  };
  const phone = async (owner, { width = 375, theme = 'light', mode = 'one', signedIn = true, personal = false } = {}) => {
    const context = await browser.newContext({ viewport: { width, height: 860 }, timezoneId: 'Asia/Shanghai', colorScheme: theme });
    await context.addInitScript(
      ({ account, theme, mode, install, enterSource }) => {
        sessionStorage.setItem('fake.phone:mode', mode);
        (0, eval)(`(${enterSource})`)({ account, theme, install });
      },
      { account: signedIn ? { ...owner, server } : null, theme, mode, install: bridge.toString(), enterSource: enter.toString() },
    );
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(server + (personal ? '/' : '/?demo=superagent&view=legacy'));
    return { context, page, errors };
  };
  const fits = async (page, name) => {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name + ': the page does not scroll sideways');
    assert.ok(await region(page).evaluate((node) => node.scrollWidth <= node.clientWidth + 1), name + ': the agenda does not overflow');
  };
  const inside = async (page, dialog, width, name) => {
    // The sheet slides in, and so does the panel behind it: measure once both have come to rest.
    let box = null, earlier = null;
    for (let attempt = 0; attempt < 30; attempt++) {
      await page.waitForTimeout(200);
      box = await dialog.boundingBox();
      if (earlier && Math.abs(earlier.y - box.y) < 0.5 && Math.abs(earlier.height - box.height) < 0.5) break;
      earlier = box;
    }
    const ok = box.x >= -1 && box.x + box.width <= width + 1 && box.y >= -1 && box.y + box.height <= 861;
    if (!ok) {
      await page.screenshot({ path: join(output, `FAIL-sheet-${name}-${width}.png`) });
      console.log('SHEET BOX', name, width, JSON.stringify(box));
    }
    assert.ok(ok, name + ': the sheet stays inside the screen');
  };

  // Exercise today's PA entry and the existing compatibility route independently.
  {
    const owner = await account();
    await seed(owner.token);
    const focusDate = day(1);
    await add(owner.token, {
      title: '跨日专注', date: focusDate, time: '23:55',
      notes: '星屿专注时段 · 15 分钟\n到 08:15 结束。原事项仍需自行处理。\n手写备注',
    });
    const { context, page, errors } = await phone(owner, { width: 320, theme: 'dark', personal: true });
    const trigger = await agendaTrigger(page);
    await trigger.click();
    const agenda = page.getByRole('dialog', { name: '日程与待办' });
    await agenda.waitFor();
    await rowButton(page).waitFor();
    await fits(page, 'PA agenda');
    assert.equal((await phoneState(page)).events.length, 0);
    await rowButton(page).click();
    await waitStatus(page, '已同步到手机日历 · 4 项');
    const { events } = await phoneState(page);
    assert.equal(events.length, 4);
    const focus = events.find(([, item]) => item.title === '跨日专注')[1];
    assert.equal(focus.begin, Date.parse(focusDate + 'T23:55:00+08:00'));
    assert.equal(focus.end - focus.begin, 15 * 60_000);
    assert.equal(focus.notes, '');
    assert.doesNotMatch(focus.description, /手写备注|08:15/);
    await page.screenshot({ path: join(output, 'pa-calendar-320-dark.png') });
    await page.keyboard.press('Escape');
    await agenda.waitFor({ state: 'hidden' });
    assert.ok(await trigger.evaluate((node) => document.activeElement === node));
    await trigger.click();
    await waitStatus(page, '已同步到手机日历 · 4 项');
    assert.equal((await phoneState(page)).calls.filter((call) => call === 'insert').length, 4);
    assert.deepEqual(errors, []);
    await context.close();
    results.push({ width: 320, theme: 'dark', checks: ['pa-entry', 'pa-sync', 'pa-focus', 'pa-cross-midnight-15m', 'pa-notes-private', 'pa-reopen-no-duplicate'], errors });
  }

  for (const width of [375, 320])
    for (const theme of ['light', 'dark']) {
      const owner = await account();
      await seed(owner.token);
      const two = width === 375 && theme === 'light';
      // Ten calendars, as on the phone the sync was first tried on.
      const ten = width === 320 && theme === 'dark';
      const { context, page, errors } = await phone(owner, { width, theme, mode: two ? 'two' : ten ? 'ten' : 'one' });
      const shot = (name) => page.screenshot({ path: join(output, `${name}-${width}-${theme}.png`) });
      await openAgenda(page);
      assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), theme);
      assert.equal(await rowStatus(page), '还没有开启同步到手机日历');
      assert.equal(clean(await rowButton(page).textContent()), '开启');
      await fits(page, 'not started');
      await shot('row-not-started');
      assert.equal((await phoneState(page)).events.length, 0, 'nothing is written before the person starts it');

      await rowButton(page).click();
      if (two || ten) {
        const picker = page.getByRole('dialog', { name: '写入哪个日历' });
        await picker.waitFor();
        await fits(page, 'calendar choice');
        await inside(page, picker, width, 'calendar choice');
        assert.equal(await picker.locator('.sa-sheet-section').count(), 0, 'the sheet does not repeat its own title');
        if (ten) {
          // The list scrolls on its own, so the button stays in view without scrolling the sheet.
          const room = await picker.evaluate((node) => ({
            buttonBottom: [...node.querySelectorAll('button')].at(-1).getBoundingClientRect().bottom,
            screenBottom: innerHeight,
            sheetScroll: node.scrollHeight - node.clientHeight,
            listScroll: node.querySelector('.sa-calendar-list').scrollHeight - node.querySelector('.sa-calendar-list').clientHeight,
            titles: node.querySelectorAll('.sa-calendar-option').length,
          }));
          assert.deepEqual([room.buttonBottom <= room.screenBottom + 1, room.sheetScroll <= 1, room.listScroll > 0, room.titles], [true, true, true, 10],
            'with ten calendars the button stays in view and the list scrolls: ' + JSON.stringify(room));
        }
        await shot('sheet-calendar-choice');
        await picker.locator('.sa-calendar-option').nth(two ? 1 : 0).click();
        await picker.getByRole('button', { name: '使用这个日历' }).click();
        await picker.waitFor({ state: 'detached' });
      }
      assert.equal(await waitStatus(page, '已同步到手机日历'), '已同步到手机日历 · 3 项 · 刚刚');
      let state = await phoneState(page);
      assert.equal(state.events.length, 3);
      assert.ok(state.events.every(([, event]) => event.description.includes('由星屿同步')), 'each event carries the marker');
      assert.equal(state.events.filter(([, event]) => event.allDay).length, 2, 'items without a time are all-day events');
      assert.ok(state.events.every(([, event]) => event.notes === ''), 'notes are left out while that choice is off');
      if (two) assert.ok(state.events.every(([, event]) => event.calendarId === '2'), 'the chosen calendar is used');
      let remote = await sync(owner.token);
      assert.equal(remote.settings.enabled, true);
      assert.equal(remote.settings.revision, 1);
      assert.deepEqual([remote.lastSync.status, remote.lastSync.count], ['synced', 3], 'the account learns the result');
      assert.equal(clean(await page.locator('.toast').innerText()).includes('已写入手机日历 3 项'), true, 'the result is announced once');
      await page.locator('.toast').getByRole('button', { name: '关闭通知' }).click();
      await page.locator('.toast').waitFor({ state: 'detached' });
      await fits(page, 'synced');
      await shot('row-synced');

      await rowButton(page).click();
      const sheet = page.getByRole('dialog', { name: '手机日历设置' });
      await sheet.waitFor();
      await fits(page, 'settings');
      await inside(page, sheet, width, 'settings');
      await shot('sheet-settings');
      await sheet.getByRole('checkbox', { name: /附带备注/ }).click();
      await sheet.getByRole('checkbox', { name: /在日历里设置提醒/ }).click();
      await page.waitForFunction(() => [...window.__phone.events.values()].filter((event) => event.notes === '三号会议室' && event.reminderMinutes === 10).length === 1);
      remote = await sync(owner.token);
      assert.deepEqual([remote.settings.includeNotes, remote.settings.reminderMinutes, remote.settings.revision], [true, 10, 3]);
      await waitStatus(page, '已同步到手机日历');
      await shot('sheet-settings-on');
      if (two) {
        await sheet.locator('.sa-calendar-option').nth(0).click();
        await page.waitForFunction(() => [...window.__phone.events.values()].every((event) => event.calendarId === '1'));
        assert.equal((await phoneState(page)).events.length, 3, 'changing the calendar moves the events instead of copying them');
      }
      await sheet.getByRole('button', { name: '关闭', exact: true }).click();
      await sheet.waitFor({ state: 'detached' });

      // Adding an item in the app reaches the phone calendar by itself: nothing to confirm.
      await region(page).getByRole('button', { name: '新增日程' }).click();
      const form = region(page).getByRole('form', { name: '新增事项' });
      await form.getByRole('textbox', { name: '名称' }).fill('牙医复诊');
      await form.getByRole('button', { name: '保存', exact: true }).click();
      assert.equal(await waitStatus(page, '已同步到手机日历 · 4 项'), '已同步到手机日历 · 4 项 · 刚刚');
      state = await phoneState(page);
      assert.ok(state.events.some(([, event]) => event.title === '牙医复诊'));
      assert.equal(state.calls.filter((call) => call === 'insert').length, two ? 7 : 4, 'the new item is the only write since the start or the move');
      assert.equal(clean(await page.locator('.toast').innerText()).includes('已写入手机日历 1 项'), true, 'the addition is announced without asking');
      await shot('after-add');
      await region(page).getByRole('button', { name: /^待办$/ }).click();
      await region(page).getByRole('button', { name: '完成待办 续订域名' }).click();
      await page.getByRole('button', { name: '恢复待办 续订域名' }).waitFor();
      assert.equal(await waitStatus(page, '已同步到手机日历 · 3 项'), '已同步到手机日历 · 3 项 · 刚刚');
      assert.equal((await phoneState(page)).events.length, 3, 'a finished item leaves the phone calendar');
      assert.deepEqual([(await sync(owner.token)).lastSync.status, (await sync(owner.token)).lastSync.count], ['synced', 3]);

      // An item added while the app is open, as the butler adds it through the account, reaches the phone
      // as soon as the butler reports back in the chat.
      if (two) {
        await page.getByRole('complementary', { name: '个人助理', exact: true })
          .getByRole('button', { name: '收起栏目面板' }).click();
        await region(page).waitFor({ state: 'hidden' });
        await add(owner.token, { title: '管家添加的日程', date: day(3), time: '11:00' });
        const text = page.getByRole('textbox', { name: '和 SuperAgent 对话' });
        await text.fill('帮我安排下周的日程');
        await page.getByRole('button', { name: '发送给 SuperAgent' }).click();
        await page.getByText('合成验收报告', { exact: false }).first().waitFor({ timeout: 30000 });
        await openAgenda(page);
        assert.equal(await waitStatus(page, '已同步到手机日历 · 4 项'), '已同步到手机日历 · 4 项 · 刚刚');
        assert.ok((await phoneState(page)).events.some(([, event]) => event.title === '管家添加的日程'), 'the item added in the chat is written without any further action');
        assert.equal(clean(await page.locator('.toast').innerText()).includes('已写入手机日历 1 项'), true);
      }
      const expected = two ? 4 : 3;
      await rowButton(page).click();
      await sheet.waitFor();
      await sheet.getByRole('button', { name: '清除手机日历里的星屿日程' }).click();
      assert.match(await sheet.innerText(), new RegExp(`会从手机日历里删除 ${expected} 项日程`));
      await page.waitForTimeout(400);
      await shot('sheet-clear-confirm');
      await sheet.getByRole('button', { name: '确认清除' }).click();
      await page.waitForFunction(() => window.__phone.events.size === 0);
      remote = await sync(owner.token);
      assert.equal(remote.settings.enabled, false, 'clearing also stops the sync');
      assert.equal(remote.settings.includeNotes, true, 'the other choices are kept');
      assert.equal((await req('/superagent/agenda', owner.token)).items.length, two ? 6 : 5, 'the agenda itself is untouched');
      await sheet.getByRole('button', { name: '关闭', exact: true }).click();
      await sheet.waitFor({ state: 'detached' });
      assert.equal(await rowStatus(page), '已关闭同步到手机日历');
      await fits(page, 'off');
      await shot('row-off');
      assert.deepEqual(errors, [], 'no page error');
      results.push({ width, theme, mode: two ? 'two calendars' : 'one calendar', checks: ['not-started', 'start', 'settings', 'move', 'add-without-asking', 'finish', 'clear', 'report', 'overflow', 'no-page-error', ...(two ? ['added-in-chat-reaches-phone'] : [])], errors });
      await context.close();
    }

  // A refused permission.
  {
    const owner = await account();
    await seed(owner.token);
    const { context, page, errors } = await phone(owner, { mode: 'deny' });
    await openAgenda(page);
    await rowButton(page).click();
    assert.equal(await waitStatus(page, '没有日历权限'), '没有日历权限，无法写入手机日历');
    assert.equal(clean(await rowButton(page).textContent()), '去设置');
    assert.equal((await phoneState(page)).events.length, 0);
    assert.equal((await sync(owner.token)).settings.enabled, false, 'a refusal does not turn the sync on');
    await page.screenshot({ path: join(output, 'row-denied-375-light.png') });
    await rowButton(page).click();
    await page.waitForFunction(() => window.__phone.settingsOpened === 1);
    assert.deepEqual(errors, []);
    results.push({ width: 375, theme: 'light', checks: ['permission-refused', 'open-settings'], errors });
    await context.close();
  }
  // A phone that does not allow direct writes: each item is handed to the calendar app instead.
  {
    const owner = await account();
    await seed(owner.token);
    const { context, page, errors } = await phone(owner, { mode: 'unsupported' });
    await openAgenda(page);
    await rowButton(page).click();
    assert.equal(await waitStatus(page, '这台手机不允许'), '这台手机不允许星屿直接写入日历，同步已暂停');
    assert.equal(clean(await rowButton(page).textContent()), '改用跳转日历');
    assert.equal((await phoneState(page)).events.length, 0);
    assert.equal((await sync(owner.token)).lastSync.status, 'unsupported');
    await rowButton(page).click();
    const fallback = page.getByRole('dialog', { name: '改用跳转日历' });
    await fallback.waitFor();
    await page.waitForTimeout(400); // let the sheet finish sliding in
    await page.screenshot({ path: join(output, 'sheet-fallback-375-light.png') });
    await fallback.getByRole('button', { name: '改为跳转' }).click();
    await fallback.waitFor({ state: 'detached' });
    assert.equal(await waitStatus(page, '已改用跳转日历'), '已改用跳转日历，需在系统日历中手动保存');
    const addButtons = region(page).getByRole('button', { name: '加到日历' });
    await addButtons.first().waitFor();
    assert.equal(await addButtons.count(), 1, 'the dated item of the shown day gets a button');
    await page.screenshot({ path: join(output, 'fallback-items-375-light.png') });
    await addButtons.first().click();
    await page.waitForFunction(() => window.__phone.editor === 1);
    assert.equal(await region(page).getByRole('button', { name: '已在手机日历' }).count(), 1);
    assert.equal(clean(await page.locator('.toast').innerText()).includes('已加入手机日历'), true);
    assert.equal((await phoneState(page)).events.length, 0, 'the app itself still writes nothing');
    // Automatic writing can be turned back on from the settings.
    await rowButton(page).click();
    const settings = page.getByRole('dialog', { name: '手机日历设置' });
    await settings.getByRole('button', { name: '恢复自动写入' }).waitFor();
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(output, 'sheet-settings-fallback-375-light.png') });
    await page.evaluate(() => { window.__phone.unsupported = false; });
    await settings.getByRole('button', { name: '恢复自动写入' }).click();
    assert.equal(await waitStatus(page, '已同步到手机日历 · 3 项'), '已同步到手机日历 · 3 项 · 刚刚');
    assert.equal((await phoneState(page)).events.length, 3);
    assert.equal(await settings.getByRole('button', { name: '恢复自动写入' }).count(), 0);
    await settings.getByRole('button', { name: '关闭', exact: true }).click();
    assert.equal(await region(page).getByRole('button', { name: '加到日历' }).count(), 0);
    assert.deepEqual(errors, []);
    results.push({ width: 375, theme: 'light', checks: ['not-allowed', 'fallback', 'hand-one-item-to-calendar-app', 'restore-automatic'], errors });
    await context.close();
  }
  // A write that fails is reported and the retry completes it; an agenda without dates stays empty.
  {
    const owner = await account();
    await seed(owner.token);
    const { context, page, errors } = await phone(owner);
    await openAgenda(page);
    await page.evaluate(() => { window.__phone.fail = 'insert'; });
    await rowButton(page).click();
    assert.equal(await waitStatus(page, '同步失败'), '同步失败，稍后会自动重试');
    assert.equal(clean(await rowButton(page).textContent()), '重试');
    assert.equal((await sync(owner.token)).lastSync.status, 'failed');
    await page.screenshot({ path: join(output, 'row-failed-375-light.png') });
    await page.evaluate(() => { window.__phone.fail = null; });
    await rowButton(page).click();
    assert.equal(await waitStatus(page, '已同步到手机日历'), '已同步到手机日历 · 3 项 · 刚刚');
    assert.equal((await phoneState(page)).events.length, 3, 'the retry writes each item once');
    assert.deepEqual(errors, []);
    await context.close();
    const quiet = await account();
    const second = await phone(quiet);
    await openAgenda(second.page);
    await rowButton(second.page).click();
    assert.equal(await waitStatus(second.page, '没有带日期的日程'), '没有带日期的日程，手机日历里没有需要写入的内容');
    assert.deepEqual([(await sync(quiet.token)).lastSync.status, (await sync(quiet.token)).lastSync.count], ['synced', 0]);
    assert.deepEqual(second.errors, []);
    await second.context.close();
    results.push({ width: 375, theme: 'light', checks: ['failed-write', 'retry', 'empty-agenda'], errors });
  }
  // A second account signing in on the same phone does not keep or see the first account's events.
  {
    const one = await account();
    const two = await account();
    await seed(one.token);
    await add(two.token, { title: '第二个人的私事', date: day(2) });
    const { context, page, errors } = await phone(one);
    await openAgenda(page);
    await rowButton(page).click();
    await waitStatus(page, '已同步到手机日历 · 3 项');
    assert.equal((await phoneState(page)).events.length, 3);
    const stored = await page.evaluate(() => ({ events: Object.fromEntries(window.__phone.events), next: window.__phone.next }));
    assert.equal(Object.values(stored.events).some((event) => event.title === '产品周会'), true);
    await page.evaluate((account) => {
      sessionStorage.setItem('fake.keep', '1');
      sessionStorage.setItem('astral.account', JSON.stringify(account));
    }, { ...two, server });
    await page.reload();
    await openAgenda(page);
    assert.equal(await rowStatus(page), '还没有开启同步到手机日历', 'the other account starts with sync off');
    // Signing in with another account is enough: its first sync removes what the previous one wrote.
    await page.waitForFunction(([previous, current]) => window.__phone.events.size === 0
      && localStorage.getItem('astral.agenda.calendar.v1:' + previous) === null
      && localStorage.getItem('astral.agenda.calendar.v1:accounts') === JSON.stringify([current]), [one.user.id, two.user.id]);
    assert.equal((await phoneState(page)).calls.includes('remove'), true, 'the removal went through the calendar');
    await rowButton(page).click();
    await waitStatus(page, '已同步到手机日历 · 1 项');
    const titles = (await phoneState(page)).events.map(([, event]) => event.title);
    assert.deepEqual(titles, ['第二个人的私事'], "only this account's item is written");
    assert.equal(await page.evaluate(() => localStorage.getItem('astral.agenda.calendar.v1:accounts')), JSON.stringify([two.user.id]));
    assert.deepEqual(errors, []);
    await context.close();
    results.push({ width: 375, theme: 'light', checks: ['account-switch-removes-previous-events', 'account-list-updated'], errors });
  }
  await writeFile(join(output, 'results.json'), JSON.stringify({
    execution: 'isolated HTTP/SQLite with a synthetic model; headless Chrome with a simulated Android calendar bridge; not a physical phone',
    results,
  }, null, 2) + '\n');
  console.log(JSON.stringify(results.map(({ width, theme, checks, errors }) => ({ width, theme, checks, errors }))));
} finally {
  await browser?.close();
  if (app) {
    app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
  }
  await rm(root, { recursive: true, force: true });
}

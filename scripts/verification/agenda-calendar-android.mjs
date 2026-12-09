// The calendar sync on a real Android phone, in a test build of this branch.
// `scripts/verification/phone-android-test-package.sh` makes that build: it is installed under a
// package name of its own, next to the installed application, and is removed again at the end
// unless ASTRAL_ANDROID_KEEP is set.
//
//   ASTRAL_ANDROID_ADB=<adb> ASTRAL_ANDROID_APK=<测试安装包> \
//   node scripts/verification/agenda-calendar-android.mjs [输出目录]
//
// The phone must be connected by cable, with USB debugging allowed for this computer, and its
// screen unlocked. The test server runs on this computer and is reached from the phone through
// the cable; the account on it is made up for this run. The page is read and operated through the
// debugging port of the phone's WebView, which the test build switches on.
//
// The run writes a few events with titles starting「星屿验证·」into one of the phone's own
// calendars and removes them again at the end.
import assert from 'node:assert/strict';
import { execFile as execFileAsync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { createApp } from '../../server/index.mjs';

const output = resolve(process.argv[2] || '/tmp/astral-agenda-calendar-android');
const adbPath = process.env.ASTRAL_ANDROID_ADB || 'adb';
const apk = resolve(process.env.ASTRAL_ANDROID_APK || 'astral-hub-verify.apk');
const serial = process.env.ASTRAL_ANDROID_SERIAL || '';
const keep = process.env.ASTRAL_ANDROID_KEEP === '1';
const root = await mkdtemp(join(tmpdir(), 'astral-agenda-calendar-android-'));
const results = [];
const check = (name, condition, detail) => {
  results.push({ name, ok: !!condition, ...(detail === undefined ? {} : { detail }) });
  console.log((condition ? '通过  ' : '失败  ') + name + (detail === undefined ? '' : '  ' + JSON.stringify(detail)));
};
const watchdog = setTimeout(() => {
  check('验收脚本在限定时间内结束', false, '超过 420 秒');
  finish(1);
}, 420000);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const execFile = promisify(execFileAsync);
const adb = async (...args) =>
  (await execFile(adbPath, [...(serial ? ['-s', serial] : []), ...args], { timeout: 180000, maxBuffer: 64 * 1024 * 1024 })).stdout;
const shot = async (name) => {
  const { stdout } = await execFile(adbPath, [...(serial ? ['-s', serial] : []), 'exec-out', 'screencap', '-p'], {
    timeout: 60000, encoding: 'buffer', maxBuffer: 64 * 1024 * 1024,
  });
  await writeFile(join(output, name + '.png'), stdout);
};

const MARKER = '由星屿同步';
const TITLE = '星屿验证·';
const packageName = 'app.astral.hub.verify';
const official = 'app.astral.hub';
const component = packageName + '/app.astral.hub.MainActivity';
const day = (offset) => {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};
const clean = (value) => (value ?? '').replace(/\s+/g, ' ').trim();

let app, socket, forwarded, debugForward, installed, server, owner;
let syncTurnedOff = false;

// What the phone's calendar holds for this run: only the events written here.
const testEvents = async () => {
  const text = await adb('shell', 'content', 'query', '--uri', 'content://com.android.calendar/events',
    '--projection', '_id:title:dtstart:dtend:allDay:description:calendar_id:hasAlarm');
  return text.split('\n').filter((line) => line.startsWith('Row:')).map((line) => {
    const row = {};
    // A line reads「Row: 12 _id=345, title=…」; the row number is not a field.
    for (const part of line.replace(/^Row: \d+ /, '').split(/, (?=[a-zA-Z_]+=)/)) {
      const index = part.indexOf('=');
      if (index > 0) row[part.slice(0, index)] = part.slice(index + 1).replace(/^"|"$/g, '').trim();
    }
    return row;
  }).filter((row) => row.title?.startsWith(TITLE) && row.description?.includes(MARKER));
};
const calendars = async () => {
  const text = await adb('shell', 'content', 'query', '--uri', 'content://com.android.calendar/calendars',
    '--projection', '_id:account_name:account_type:name:calendar_access_level');
  const map = new Map();
  for (const line of text.split('\n').filter((value) => value.startsWith('Row:'))) {
    const fields = Object.fromEntries(line.replace(/^Row: \d+ /, '').split(/, (?=[a-zA-Z_]+=)/).map((part) => {
      const index = part.indexOf('=');
      return [part.slice(0, index), part.slice(index + 1)];
    }));
    if (fields._id) map.set(fields._id, fields);
  }
  return map;
};
// Text and position of what is on the phone's screen outside the page, such as a permission request.
const screen = async () => {
  await adb('shell', 'uiautomator', 'dump', '/sdcard/astral-window.xml').catch(() => {});
  const xml = await adb('shell', 'cat', '/sdcard/astral-window.xml').catch(() => '');
  const nodes = [];
  for (const match of xml.matchAll(/<node [^>]*>/g)) {
    const tag = match[0];
    const attribute = (name) => new RegExp(` ${name}="([^"]*)"`).exec(tag)?.[1] ?? '';
    const bounds = /\[(\d+),(\d+)\]\[(\d+),(\d+)\]/.exec(attribute('bounds'));
    const text = attribute('text').replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code))).replace(/&amp;/g, '&');
    if (text && bounds) nodes.push({ text, x: (Number(bounds[1]) + Number(bounds[3])) / 2, y: (Number(bounds[2]) + Number(bounds[4])) / 2 });
  }
  return nodes;
};
const tap = (x, y) => adb('shell', 'input', 'tap', String(Math.round(x)), String(Math.round(y)));
// The calendar permission request comes from the system, not from the page. Allow it the way a
// person would, preferring the lasting choice over "only this time".
const allowCalendarPermission = async () => {
  for (let attempt = 0; attempt < 12; attempt++) {
    const nodes = await screen();
    const texts = nodes.map((node) => node.text);
    // The request takes a moment to appear; without one the permission was decided elsewhere.
    if (!texts.some((text) => /日历/.test(text)) && !texts.some((text) => /允许/.test(text))) {
      if (attempt < 11) { await sleep(700); continue; }
      return { prompt: null };
    }
    const lasting = nodes.find((node) => /始终允许|使用该应用时允许|使用此应用时允许|允许访问/.test(node.text) && !/不/.test(node.text));
    const plain = nodes.find((node) => /允许/.test(node.text) && !/不允许|仅|一次|本次/.test(node.text));
    const once = nodes.find((node) => /仅.*(一次|本次)|本次仅/.test(node.text) && /允许/.test(node.text));
    const chosen = lasting ?? plain ?? once;
    if (!chosen) return { prompt: texts };
    // The request may have been answered in the meantime, for example by the person holding the
    // phone. Its place is later a row of the calendar list, so a tap there must not be made blindly.
    await sleep(500);
    const stillThere = (await screen()).find((node) => node.text === chosen.text);
    if (!stillThere) return { prompt: texts, pressed: null, answeredElsewhere: true };
    await tap(stillThere.x, stillThere.y);
    return { prompt: texts, pressed: stillThere.text, lasting: chosen === lasting };
  }
};

async function finish(code) {
  clearTimeout(watchdog);
  socket?.close();
  // Nothing written here stays in the person's calendar when the run stops early.
  try {
    const left = await testEvents().catch(() => null);
    if (left?.length) {
      await adb('shell', `content delete --uri content://com.android.calendar/events --where "title LIKE '${TITLE}%'"`).catch(() => {});
      check('提前结束时，手机日历里剩下的测试日程已被删除', (await testEvents()).length === 0, { left: left.length });
    }
  } catch { /* reported through the checks below */ }
  if (forwarded) await adb('reverse', '--remove', `tcp:${forwarded}`).catch(() => {});
  if (debugForward) await adb('forward', '--remove', `tcp:${debugForward}`).catch(() => {});
  if (installed && !keep) await adb('uninstall', packageName).catch(() => {});
  if (app) await Promise.race([new Promise((resolve) => app.server.close(resolve)), sleep(5000)]);
  await rm(root, { recursive: true, force: true });
  await writeFile(join(output, 'results.json'), JSON.stringify({
    execution: 'a real Android phone with a test build; isolated server and a made-up account on this computer',
    results,
  }, null, 2) + '\n').catch(() => {});
  const failed = results.filter((item) => !item.ok).length;
  console.log(JSON.stringify({ checks: results.length, failed, output }));
  process.exit(code);
}

try {
  assert.ok(await readFile(apk).then(() => true, () => false),
    '没有找到测试安装包，请先运行 scripts/verification/phone-android-test-package.sh，或设置 ASTRAL_ANDROID_APK。');
  await mkdir(output, { recursive: true });
  const devices = (await adb('devices')).split('\n').slice(1);
  const ready = devices.filter((line) => /\sdevice$/.test(line));
  assert.ok(ready.length === 1, '需要且只能有一台已允许 USB 调试的手机。');
  const info = {
    android: (await adb('shell', 'getprop', 'ro.build.version.release')).trim(),
    model: (await adb('shell', 'getprop', 'ro.product.model')).trim(),
  };

  const admin = 'agenda-android-admin-' + randomUUID();
  app = await createApp({
    token: admin,
    dataDir: root,
    startBriefings: false,
    startInvestmentScheduler: false,
    notifications: { start: false },
    piConfig: { url: 'http://fixture-pi', token: 'fixture', fetch: async () => Response.json({ ok: true }) },
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const port = app.server.address().port;
  server = 'http://127.0.0.1:' + port;
  const request = async (path, authorization, data, method = data ? 'POST' : 'GET') => {
    const response = await fetch(server + '/api' + path, {
      method,
      headers: { ...(authorization ? { Authorization: 'Bearer ' + authorization } : {}), ...(data ? { 'Content-Type': 'application/json' } : {}) },
      ...(data ? { body: JSON.stringify(data) } : {}),
    });
    const body = await response.json();
    assert.ok(response.ok, path + ': ' + JSON.stringify(body));
    return body;
  };
  const password = 'AgendaAndroidPassword2026';
  owner = await request('/auth/bootstrap', admin, { username: 'owner', displayName: '日程验证', password, adminToken: admin });
  const add = (fields) => request('/superagent/agenda', owner.token, { id: randomUUID(), kind: 'event', time: null, notes: '', ...fields });
  const items = await Promise.all([
    add({ title: TITLE + '产品周会', date: day(0), time: '09:30', notes: '三号会议室' }),
    add({ title: TITLE + '取体检报告', date: day(1) }),
    add({ kind: 'todo', title: TITLE + '续订域名', date: day(5) }),
    add({ kind: 'todo', title: TITLE + '整理书架', date: null }),
  ]);
  const calendarSync = () => request('/superagent/agenda/calendar-sync', owner.token);

  // The phone reaches the server on this computer through the cable.
  await adb('reverse', `tcp:${port}`, `tcp:${port}`);
  forwarded = port;
  const lastUpdate = async () => /lastUpdateTime=([^\r\n]+)/.exec(await adb('shell', 'dumpsys', 'package', official))?.[1] ?? null;
  const officialBefore = await lastUpdate();
  const installedBefore = await testEvents().catch(() => []);
  assert.equal(installedBefore.length, 0, '手机日历里已经有上次留下的测试日程，请先清理。');
  let message = (await adb('install', '-r', '-t', apk).catch((error) => error.stdout + error.stderr)).trim();
  if (/INSTALL_FAILED_UPDATE_INCOMPATIBLE/.test(message)) {
    // An earlier test build signed with another key; only the test build goes.
    await adb('uninstall', packageName);
    message = (await adb('install', '-r', '-t', apk).catch((error) => error.stdout + error.stderr)).trim();
  }
  assert.ok(/Success/.test(message), '测试安装包没有装上：' + message.slice(0, 300));
  installed = true;
  check('测试安装包装到了手机上，正式版星屿没有被改动',
    (await adb('shell', 'pm', 'path', packageName)).includes('package:') && (await lastUpdate()) === officialBefore, info);
  await adb('shell', 'am', 'start', '-W', '-n', component);

  // The page of the application, over the debugging port of the phone's WebView.
  const socketName = await (async () => {
    for (let i = 0; i < 100; i++) {
      const found = /@(webview_devtools_remote_\d+)/.exec(await adb('shell', 'cat', '/proc/net/unix'));
      if (found) return found[1];
      await sleep(200);
    }
    throw new Error('没有找到手机上网页组件的调试接口。');
  })();
  const debuggingPort = Number((await adb('forward', 'tcp:0', 'localabstract:' + socketName)).trim());
  debugForward = debuggingPort;
  const target = await (async () => {
    for (let i = 0; i < 150; i++) {
      const found = (await fetch(`http://127.0.0.1:${debuggingPort}/json/list`).then((response) => response.json()).catch(() => []))
        .find((item) => item.type === 'page' && item.url.startsWith('https://localhost'));
      if (found) return found;
      await sleep(200);
    }
    throw new Error('手机的窗口没有在 30 秒内打开界面。');
  })();
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(new Error('无法连接到手机上的界面。')); });
  let next = 0;
  const waiting = new Map();
  const connection = {
    send: (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++next;
      waiting.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    }),
  };
  socket.onclose = () => {
    for (const { reject } of waiting.values()) reject(new Error('手机上的界面已经关闭。'));
    waiting.clear();
  };
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.id && waiting.has(message.id)) {
      const { resolve, reject } = waiting.get(message.id);
      waiting.delete(message.id);
      if (message.error) reject(new Error(message.error.message));
      else resolve(message.result);
    }
  };
  const evaluate = async (expression) => {
    const result = await connection.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? '页面里的脚本出错了。');
    return result.result.value;
  };
  await connection.send('Runtime.enable');
  const waitFor = async (read, timeout = 20000) => {
    const end = Date.now() + timeout;
    for (;;) {
      const value = await read().catch(() => null);
      if (value) return value;
      if (Date.now() > end) throw new Error('等待超时。');
      await sleep(150);
    }
  };
  const find = `const find = (selector, text) =>
    [...document.querySelectorAll(selector)].find((el) => !text || el.textContent.replace(/\\s+/g, ' ').includes(text));`;
  const click = (selector, text) => evaluate(`(() => { ${find}
    const el = find(${JSON.stringify(selector)}, ${JSON.stringify(text ?? '')} || undefined);
    if (!el) throw new Error('找不到：' + ${JSON.stringify(selector + ' ' + (text ?? ''))});
    el.click(); return true; })()`);
  const fill = (selector, value) => evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) throw new Error('找不到：' + ${JSON.stringify(selector)});
    el.focus();
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  const textOf = (selector) => evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)});
    return el ? el.textContent.replace(/\\s+/g, ' ').trim() : null; })()`);
  const count = (selector) => evaluate(`document.querySelectorAll(${JSON.stringify(selector)}).length`);
  await waitFor(() => count('nav.mobile-bottom-nav button, aside.sidebar nav button'));
  check('测试安装包在手机上打开，界面运行在安卓应用里',
    (await evaluate('location.origin')) === 'https://localhost' && (await evaluate('window.Capacitor.isNativePlatform()')));

  // Sign in the way the installed application is signed in to a server: on its account page.
  if ((await count('nav.mobile-bottom-nav')) && !(await count('aside.sidebar.open'))) await click('nav.mobile-bottom-nav button', '更多');
  await click('aside.sidebar button', '我的个人空间');
  await waitFor(() => count('#account-server'));
  await fill('#account-server', server);
  await fill('#account-username', 'owner');
  await fill('#account-password', password);
  await click('form:has(#account-password) button.primary');
  await waitFor(async () => (await textOf('aside.sidebar'))?.includes('@owner'));
  check('在手机上用测试服务器的地址和测试账号登录', true);

  const openAgenda = async () => {
    // Signing in rebuilds the page, which closes a panel opened too soon: try until it stays open.
    await sleep(2500);
    for (let attempt = 0; ; attempt++) {
      // A fresh sign-in lands on the assistant; its SuperAgent page opens from the card in the sidebar.
      if (!(await count('.superagent-follow-button'))) await click('.superagent-caretaker-trigger').catch(() => {});
      await waitFor(() => count('.superagent-follow-button'), 4000).catch(() => {});
      if (!(await count('.sa-personal-tabs [role=tab]'))) await click('.superagent-follow-button').catch(() => {});
      try { await waitFor(() => count('.sa-personal-tabs [role=tab]'), 6000); break; }
      catch (error) { if (attempt >= 4) throw error; await sleep(1500); }
    }
    await click('.sa-personal-tabs [role=tab]', '日程');
    await waitFor(() => count('.sa-calendar-sync-row'));
    return clean(await textOf('.sa-calendar-sync-copy small'));
  };
  const rowStatus = () => textOf('.sa-calendar-sync-copy small');
  // How the sheet sits on the screen: its last control must not be hidden under the system bar.
  const pageFits = async (label) => {
    await sleep(900); // the sheet slides in, and so does the panel behind it
    const geometry = await evaluate(`(() => {
      const sheet = document.querySelector('[role=dialog]');
      const button = [...sheet.querySelectorAll('button')].at(-1);
      const box = (node) => { const r = node.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom) }; };
      const probe = document.createElement('div');
      probe.style.cssText = 'position:fixed;bottom:0;height:0;padding-bottom:env(safe-area-inset-bottom);visibility:hidden';
      document.body.appendChild(probe);
      const safe = Math.round(probe.getBoundingClientRect().height);
      probe.remove();
      return { innerHeight, visualHeight: visualViewport?.height, safe, sheet: box(sheet), lastButton: box(button), scrollable: sheet.scrollHeight > sheet.clientHeight };
    })()`);
    console.log('面板在屏幕上的位置：' + JSON.stringify(geometry));
    check('面板里的最后一个按钮完整地显示在屏幕内：' + label,
      geometry.lastButton.bottom <= geometry.visualHeight - geometry.safe + 1 && geometry.lastButton.top >= 0, geometry);
  };
  assert.equal(await openAgenda(), '还没有开启同步到手机日历');
  check('日程页出现「手机日历」一行，一开始是未开启', true);
  await shot('01-not-started');

  await click('.sa-calendar-sync-row button');
  const permission = await allowCalendarPermission();
  if (permission.prompt) await shot('02-permission');
  check('点「开启」后，系统询问日历权限', !!permission.prompt, permission.prompt ? { texts: permission.prompt, pressed: permission.pressed } : '没有看到系统的权限弹窗');
  if (permission.prompt) {
    await sleep(800);
    await shot('03-after-permission');
  }

  // With several calendars on the phone the person chooses one; the local calendar is suggested.
  let chosen = null;
  for (let i = 0; i < 60 && !(await count('[role=dialog]')); i++) await sleep(250);
  if (await count('[role=dialog]')) {
    const options = `[...document.querySelectorAll('[role=dialog] .sa-calendar-option')]`;
    chosen = await evaluate(`${options}.map((el) => el.textContent.replace(/\\s+/g, ' ').trim())`);
    // What the sheet shows as chosen when it appears. The place where「允许」was tapped is a row of
    // this list, so a tap that arrives late would pick that calendar instead of the first one.
    const selectedIndex = () => evaluate(`${options}.findIndex((el) => el.classList.contains('is-selected'))`);
    let selectedAtStart = await selectedIndex();
    console.log('日历选择面板第一次出现时选中的是第 ' + (selectedAtStart + 1) + ' 项：' + chosen[selectedAtStart]);
    // The row where「允许」was tapped is part of this list, so a second tap there (the person's own,
    // or a late one) picks that calendar. The default is read from a sheet no tap can reach.
    if (selectedAtStart !== 0) {
      await click('[role=dialog] button[aria-label="关闭"]');
      await waitFor(async () => !(await count('[role=dialog]')));
      await click('.sa-calendar-sync-row button');
      await waitFor(() => count('[role=dialog] .sa-calendar-option'));
      selectedAtStart = await selectedIndex();
    }
    check('选择日历的面板重新打开后，预先选中的是第一个本地日历', selectedAtStart === 0, { selectedAtStart, calendarsOffered: chosen });
    // Choose the first calendar on purpose and read the choice back. Nothing is written before the
    // button below, so a wrong choice stops the run here instead of putting events elsewhere.
    await evaluate(`${options}[0].querySelector('input').click()`);
    const picked = await evaluate(`(() => {
      const rows = ${options};
      const index = rows.findIndex((el) => el.classList.contains('is-selected'));
      return { index, checked: rows[index]?.querySelector('input')?.checked === true, name: rows[index]?.textContent.replace(/\\s+/g, ' ').trim() };
    })()`);
    console.log('按「使用这个日历」之前选中的是：' + JSON.stringify(picked));
    if (picked.index !== 0 || !picked.checked)
      throw new Error('选择日历的面板里选中的不是第一个日历，已停止，没有写入任何日程：' + JSON.stringify({ picked, calendarsOffered: chosen }));
    await pageFits(picked.name);
    await shot('04-calendar-choice');
    await click('[role=dialog] button', '使用这个日历');
  }
  const status = await waitFor(async () => (await rowStatus()).match(/已同步到手机日历|没有日历权限|不允许|同步失败/)?.[0], 40000);
  check('开启后同步完成，日程页显示已同步到手机日历', status === '已同步到手机日历', { status: await rowStatus(), calendarsOffered: chosen });
  await shot('05-synced');

  let events = await testEvents();
  const calendarList = await calendars();
  const writtenTo = [...new Set(events.map((event) => event.calendar_id))];
  const firstLocal = [...calendarList.values()].filter((calendar) => calendar.account_type === 'LOCAL' && Number(calendar.calendar_access_level) >= 500)
    .sort((a, b) => Number(a._id) - Number(b._id))[0];
  check('手机日历里出现了 3 条带标记的日程', events.length === 3 && status === '已同步到手机日历',
    { count: events.length, titles: events.map((event) => event.title) });
  const byTitle = Object.fromEntries(events.map((event) => [event.title, event]));
  check('有时间的日程写入为 1 小时，没有时间的写成全天日程',
    byTitle[TITLE + '产品周会']?.allDay === '0' && Number(byTitle[TITLE + '产品周会']?.dtend) - Number(byTitle[TITLE + '产品周会']?.dtstart) === 3600000
    && byTitle[TITLE + '取体检报告']?.allDay === '1' && byTitle[TITLE + '续订域名']?.allDay === '1',
    Object.fromEntries(events.map((event) => [event.title, { allDay: event.allDay, dtstart: event.dtstart, hasAlarm: event.hasAlarm }])));
  check('写入的是排在第一个的本地日历，不是会同步到云端的日历', writtenTo.length === 1 && writtenTo[0] === firstLocal?._id,
    { writtenTo, calendars: writtenTo.map((id) => calendarList.get(id) ?? { id }), firstLocal });
  check('默认不在日历里设置提醒', events.every((event) => event.hasAlarm === '0'), events.map((event) => event.hasAlarm));
  const remote = await calendarSync();
  check('账号里记下了这次同步的结果', remote.settings.enabled === true && remote.lastSync?.status === 'synced' && remote.lastSync?.count === 3, remote.lastSync);

  // What the butler adds reaches the phone as soon as it reports back in the chat.
  await add({ title: TITLE + '管家添加', date: day(3), time: '15:00' });
  await evaluate(`window.dispatchEvent(new Event('astral:task-report'))`);
  await waitFor(async () => (await testEvents()).length === 4, 30000);
  await waitFor(async () => (await rowStatus())?.includes('4 项'), 15000);
  check('新加的日程在管家回报后自动写进手机日历，不需要确认', (await testEvents()).some((event) => event.title === TITLE + '管家添加'), { status: await rowStatus() });

  // The system calendar application shows what was written.
  const shown = (await testEvents()).find((event) => event.title === TITLE + '产品周会');
  await adb('shell', 'am', 'start', '-W', '-a', 'android.intent.action.VIEW', '-d', 'content://com.android.calendar/events/' + shown._id).catch(() => '');
  await sleep(2500);
  await shot('06-system-calendar');
  const calendarScreen = (await screen()).map((node) => node.text);
  if (calendarScreen.length) check('手机自带的日历应用里打开的日程详情显示标题和「由星屿同步」',
    calendarScreen.some((text) => text.includes(TITLE + '产品周会')) && calendarScreen.some((text) => text.includes('由星屿同步')), calendarScreen.filter((text) => /星屿/.test(text)));
  else console.log('未能读取日历应用界面上的文字，见 06-system-calendar.png');

  // Finishing an item elsewhere: the phone notices when the application comes back to the front.
  await request('/superagent/agenda/' + items[2].item.id, owner.token, { revision: items[2].item.revision, done: true }, 'PATCH');
  await adb('shell', 'input', 'keyevent', 'KEYCODE_HOME');
  await sleep(2000);
  await adb('shell', 'am', 'start', '-W', '-n', component);
  await waitFor(async () => (await testEvents()).length === 3, 30000);
  check('完成一项待办后，应用回到前台时自动删除手机日历里的对应日程', !(await testEvents()).some((event) => event.title === TITLE + '续订域名'));

  // Turning the sync off in the settings removes everything written here.
  await click('.sa-calendar-sync-row button');
  await waitFor(() => count('[role=dialog] input[type=checkbox]'));
  await pageFits('手机日历设置');
  await shot('07-settings');
  await evaluate(`document.querySelector('[role=dialog] input[type=checkbox]').click()`);
  await waitFor(async () => (await testEvents()).length === 0, 30000);
  syncTurnedOff = true;
  check('在设置里关闭同步后，手机日历里的测试日程全部删除', (await testEvents()).length === 0 && (await calendarSync()).settings.enabled === false);
  await shot('08-turned-off');
  await adb('shell', 'am', 'force-stop', packageName);
} catch (error) {
  check('验收脚本完整运行', false, String(error.message).slice(0, 800));
  await execFile(adbPath, [...(serial ? ['-s', serial] : []), 'exec-out', 'screencap', '-p'], { timeout: 60000, encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 })
    .then(({ stdout }) => writeFile(join(output, 'failure.png'), stdout)).catch(() => {});
}
const remaining = await testEvents().catch(() => null);
if (syncTurnedOff) check('手机日历里没有留下测试日程', remaining?.length === 0, { left: remaining?.length });
await finish(results.some((item) => !item.ok) ? 1 : 0);

// Sharing and text selection on a real Android phone, in a test build of this branch.
// `scripts/verification/phone-android-test-package.sh` makes that build: it is installed under a
// package name of its own, next to the installed application, and is removed again at the end
// unless ASTRAL_ANDROID_KEEP is set.
//
//   ASTRAL_ANDROID_ADB=<adb> ASTRAL_ANDROID_AAPT=<aapt> ASTRAL_ANDROID_APK=<测试安装包> \
//   node scripts/verification/share-entry-android.mjs [输出目录]
//
// The phone must be connected by cable, with USB debugging allowed for this computer, and its
// screen unlocked. The test server runs on this computer and is reached from the phone through
// the cable; the account on it is made up for this run. The page is read through the debugging
// port of the phone's WebView, which the test build switches on.
//
// The run starts the test build with the same intents the system uses for the share sheet and the
// text-selection menu. It writes nothing outside the test build: no calendar, file or message of
// the person holding the phone is touched, and nothing is sent to the server from the composer.
import assert from 'node:assert/strict';
import { execFile as execFileAsync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { createApp } from '../../server/index.mjs';

const output = resolve(process.argv[2] || '/tmp/astral-share-entry-android');
const adbPath = process.env.ASTRAL_ANDROID_ADB || 'adb';
const aaptPath = process.env.ASTRAL_ANDROID_AAPT || 'aapt';
const apk = resolve(process.env.ASTRAL_ANDROID_APK || 'astral-hub-verify.apk');
const serial = process.env.ASTRAL_ANDROID_SERIAL || '';
const keep = process.env.ASTRAL_ANDROID_KEEP === '1';
const root = await mkdtemp(join(tmpdir(), 'astral-share-entry-android-'));
const results = [];
const check = (name, condition, detail) => {
  results.push({ name, ok: !!condition, ...(detail === undefined ? {} : { detail }) });
  console.log((condition ? '通过  ' : '失败  ') + name + (detail === undefined ? '' : '  ' + JSON.stringify(detail)));
};
const watchdog = setTimeout(() => {
  check('验收脚本在限定时间内结束', false, '超过 480 秒');
  finish(1);
}, 480000);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const execFile = promisify(execFileAsync);
const adb = async (...args) =>
  (await execFile(adbPath, [...(serial ? ['-s', serial] : []), ...args], { timeout: 180000, maxBuffer: 64 * 1024 * 1024 })).stdout;
const shot = async (name) => {
  assert.ok(await appInFront(), '测试应用不在前台，不能截图。');
  const image = await page.screenshot();
  await writeFile(join(output, name + '.png'), image);
};

const packageName = 'app.astral.hub.verify';
const official = 'app.astral.hub';
const noticeText = {
  share: '已带入分享的文字。发送后会交给服务器上的管家处理。',
  selection: '已带入选中的文字，写下你的问题后发送。发送后会交给服务器上的管家处理。',
  link: '已带入链接里的文字。发送后会交给服务器上的管家处理。',
};
// Read-only pictures of the page and the phone around one step, written to the output directory.
// A screenshot is taken only while the test build is the app in front.
const appInFront = async () =>
  /mCurrentFocus=.*app\.astral\.hub\.verify\//.test(await adb('shell', 'dumpsys', 'window').catch(() => ''));
// The person holding the phone returns to the screen; a step that says "while the application is
// in use" starts by doing the same, so the page is not left paused behind another application.
const focusApp = async () => {
  if (await appInFront()) return;
  await adb('shell', 'am', 'start', '-n', packageName + '/app.astral.hub.MainActivity').catch(() => {});
  for (let i = 0; i < 40; i++) {
    if (await appInFront()) return;
    await sleep(250);
  }
  throw new Error('测试应用无法回到前台，请保持手机解锁。');
};
const dumpState = async (label) => {
  const state = {};
  try { state.composer = await composer(); } catch (error) { state.composerError = String(error?.message ?? error); }
  try {
    state.page = await page.evaluate(() => ({
      notices: document.querySelectorAll('.composer-notice').length,
      preparing: document.querySelectorAll('.preparing-workspace').length,
      layouts: document.querySelectorAll('.assistant-layout').length,
    }));
  } catch (error) { state.pageError = String(error?.message ?? error); }
  state.testAppInFront = await appInFront();
  console.log('诊断 ' + label + ' ' + JSON.stringify(state));
  await writeFile(join(output, 'diagnostics-' + label + '.json'), JSON.stringify(state, null, 2) + '\n').catch(() => {});
  if (state.testAppInFront) await shot('diagnostics-' + label).catch(() => {});
};
const sharedText = '星屿的安卓客户端准备加入分享入口。\n\n帮我看看这段文字，总结成三点。';
const selectedText = 'vivo 从 Android 16 起把通讯录、日历、剪贴板列为禁止开放的权限，只能改用系统选择器。';
const PAGE = '.assistant-layout:not(.preparing-workspace)';

let app, socket, forwarded, debugForward, installed, server, owner;
let page = null;

async function finish(code) {
  clearTimeout(watchdog);
  socket?.close();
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

// Which components the phone would offer a share or a text selection to.
const handlers = async (...intent) => {
  const text = await adb('shell', 'cmd', 'package', 'query-activities', '--brief', ...intent);
  return text.split('\n').map((line) => line.trim()).filter((line) => line.includes('/'));
};
// The page of the application, over the debugging port of the phone's WebView. A new process
// means a new port, so this is repeated after every cold start.
async function attach() {
  socket?.close();
  if (debugForward) await adb('forward', '--remove', `tcp:${debugForward}`).catch(() => {});
  const socketName = await (async () => {
    for (let i = 0; i < 100; i++) {
      const pid = (await adb('shell', 'pidof', packageName).catch(() => '')).trim();
      if (/^\d+$/.test(pid)) {
        const name = 'webview_devtools_remote_' + pid;
        const sockets = await adb('shell', 'cat', '/proc/net/unix');
        if (sockets.split('\n').some((line) => line.trimEnd().endsWith('@' + name))) return name;
      }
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
  // A string is evaluated as it is; a function is called with the arguments that follow it, the
  // way the rest of this file reads the page through it.
  const evaluate = async (expression, ...args) => {
    const source = typeof expression === 'function'
      ? `(${expression.toString()})(${args.map((argument) => JSON.stringify(argument)).join(',')})`
      : expression;
    const result = await connection.send('Runtime.evaluate', { expression: source, awaitPromise: true, returnByValue: true });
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
  const count = (selector) => evaluate(`document.querySelectorAll(${JSON.stringify(selector)}).length`);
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
  const screenshot = async () => Buffer.from((await connection.send('Page.captureScreenshot', { format: 'png' })).data, 'base64');
  page = { evaluate, waitFor, count, click, fill, textOf, screenshot };
  return page;
}

// What the assistant page shows: the text in its composer and the notice above it.
const composer = () =>
  page.evaluate((selector) => {
    const area = document.querySelector(selector + ' .assistant-composer textarea');
    const notice = document.querySelector(selector + ' .composer-notice');
    return {
      at: document.querySelector('.topbar .crumb b')?.textContent || 'assistant',
      heading: document.querySelector('.chat-heading h1')?.textContent || '',
      value: area?.value ?? null,
      focused: document.activeElement === area,
      notice: notice?.querySelector('.composer-notice-copy > p')?.textContent || '',
      toast: [...document.querySelectorAll('.toast')].map((el) => el.textContent.replace(/\\s+/g, ' ').trim()).join('|'),
      loginHint: document.querySelector('.account-login-hint')?.textContent.trim() || '',
      overflow: document.documentElement.scrollWidth > innerWidth,
    };
  }, PAGE);
const waitNotice = (text) =>
  page.waitFor(
    () =>
      page.evaluate(
        ([selector, expected]) =>
          document.querySelector(selector)?.querySelector('.composer-notice-copy > p')?.textContent === expected,
        [PAGE + ' .composer-notice', text],
      ),
    30000,
  );
// adb hands its arguments to a shell on the phone, which would split a text at its spaces and
// line breaks. Quoting keeps one argument together.
const quoted = (value) => "'" + value.replace(/'/g, `'\\''`) + "'";
// The system hands an intent to the application the same way the share sheet and the selection
// menu do. `cold` stops the application first, `home` sends it to the background first.
// `component` addresses the screen itself: the phone offers the application only for text/plain,
// so a share of another type can only reach it when another application names the screen.
const hand = async ({ action, type, text, url }, { cold = false, home = false, component = false } = {}) => {
  if (cold) await adb('shell', 'am', 'force-stop', packageName);
  if (home) await adb('shell', 'input', 'keyevent', 'KEYCODE_HOME');
  await sleep(cold || home ? 1200 : 300);
  await adb(
    'shell', 'am', 'start', '-a', action,
    ...(type ? ['-t', type] : []),
    ...(url ? ['-d', quoted(url)] : []),
    ...(text === undefined ? [] : ['--es', quoted(text.name), quoted(text.value)]),
    ...(component ? ['-n', packageName + '/app.astral.hub.MainActivity'] : ['-p', packageName]),
  );
};

try {
  await mkdir(output, { recursive: true });
  const manifest = await execFile(aaptPath, ['dump', 'badging', apk], { timeout: 15000 })
    .then(({ stdout }) => stdout)
    .catch(() => { throw new Error('无法检查安装包，请确认 ASTRAL_ANDROID_AAPT 和 ASTRAL_ANDROID_APK。'); });
  assert.equal(/^package: name='([^']+)'/m.exec(manifest)?.[1], packageName, '只允许安装独立的星屿验证包。');
  const devices = (await adb('devices')).split('\n').slice(1);
  const ready = devices.filter((line) => /\sdevice$/.test(line));
  assert.ok(ready.length === 1, '需要且只能有一台已允许 USB 调试的手机。');
  const packages = (await adb('shell', 'pm', 'list', 'packages', packageName)).split(/\r?\n/);
  assert.ok(!packages.includes('package:' + packageName), '手机已有星屿验证包；为保留其中的数据，本次不会覆盖或卸载。');
  const info = {
    android: (await adb('shell', 'getprop', 'ro.build.version.release')).trim(),
    model: (await adb('shell', 'getprop', 'ro.product.model')).trim(),
  };

  const admin = 'share-android-admin-' + randomUUID();
  app = await createApp({
    token: admin,
    dataDir: root,
    startBriefings: false,
    startInvestmentScheduler: false,
    notifications: { start: false },
    piConfig: {
      url: 'http://fixture-pi',
      token: 'fixture',
      // A synthetic model: it answers with a fixed text and uses no tool.
      fetch: async (url) => {
        const path = new URL(url).pathname;
        if (path === '/health') return Response.json({ ready: true, streaming: true });
        if (path === '/sessions/context') return Response.json({ model: 'fixture-model', contextWindow: 200000 });
        if (path === '/projects') return Response.json({ projects: [] });
        return Response.json({ ok: true });
      },
    },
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
  const password = randomUUID();
  owner = await request('/auth/bootstrap', admin, { username: 'owner', displayName: '分享验证', password, adminToken: admin });
  const sent = async () => (await request('/pi/tasks', owner.token)).tasks || [];
  // Read-only: how many tasks the server has at this point in the run.
  const noteTasks = async (label) => {
    const tasks = await sent();
    console.log('诊断 任务 ' + label + ' ' + tasks.length + ' ' + JSON.stringify(tasks.map((task) => ({ id: task.id, status: task.status, conversationId: task.conversationId }))).slice(0, 400));
  };

  // The phone reaches the server on this computer through the cable.
  await adb('reverse', '--no-rebind', `tcp:${port}`, `tcp:${port}`);
  forwarded = port;
  const lastUpdate = async () => /lastUpdateTime=([^\r\n]+)/.exec(await adb('shell', 'dumpsys', 'package', official))?.[1] ?? null;
  const officialBefore = await lastUpdate();
  const message = (await adb('install', '-t', apk).catch((error) => error.stdout + error.stderr)).trim();
  if (/INSTALL_FAILED_ABORTED|INSTALL_FAILED_USER_RESTRICTED/.test(message)) {
    check('测试安装包装到了手机上', false, { message: message.slice(0, 200), note: '手机可能锁屏了，需要先解锁。' });
    throw new Error('测试安装包没有装上：' + message.slice(0, 200));
  }
  assert.ok(/Success/.test(message), '测试安装包没有装上：' + message.slice(0, 300));
  installed = true;
  check('测试安装包装到了手机上，正式版星屿没有被改动',
    (await adb('shell', 'pm', 'path', packageName)).includes('package:') && (await lastUpdate()) === officialBefore, info);

  // 1. The phone offers the test build for plain-text shares and text selections, and for nothing else.
  const share = { action: 'android.intent.action.SEND', type: 'text/plain' };
  const selection = { action: 'android.intent.action.PROCESS_TEXT', type: 'text/plain' };
  const intentOptions = (intent) => ['-a', intent.action, ...(intent.type ? ['-t', intent.type] : [])];
  const offered = {
    share: await handlers(...intentOptions(share)),
    selection: await handlers(...intentOptions(selection)),
    image: await handlers('-a', share.action, '-t', 'image/png'),
  };
  check('系统把纯文字的分享交给测试版', offered.share.some((line) => line.startsWith(packageName + '/')), offered.share.filter((line) => line.includes('astral')));
  check('系统把划词交给测试版里名为「问管家」的入口', offered.selection.some((line) => line === packageName + '/app.astral.hub.SelectionEntry'), offered.selection.filter((line) => line.includes('astral')));
  check('分享图片时不列出测试版', !offered.image.some((line) => line.startsWith(packageName + '/')));
  // The name of the selection entry is a resource of the package; the phone's own list of
  // applications for a text selection shows it as text.
  const detail = await adb('shell', 'cmd', 'package', 'query-activities', ...intentOptions(selection));
  const entry = /name=([^\s]*SelectionEntry)\s+packageName=([^\s]+)\s+labelRes=(0x[0-9a-f]+)/.exec(detail);
  check('系统登记了划词入口，并给它一个名称', entry?.[2] === packageName, entry ? { name: entry[1], labelRes: entry[3] } : null);
  // 2. Open the test build and sign in to the test server.
  await adb('shell', 'am', 'start', '-W', '-n', packageName + '/app.astral.hub.MainActivity');
  await attach();
  await page.waitFor(() => page.count('nav.mobile-bottom-nav button, aside.sidebar nav button'));
  check('测试版在手机上打开，界面运行在安卓应用里',
    (await page.evaluate('location.origin')) === 'https://localhost' && (await page.evaluate('window.Capacitor.isNativePlatform')));
  if ((await page.count('nav.mobile-bottom-nav')) && !(await page.count('aside.sidebar.open'))) await page.click('nav.mobile-bottom-nav button', '更多');
  await page.click('aside.sidebar button', '我的个人空间');
  await page.waitFor(() => page.count('#account-server'));
  await page.fill('#account-server', server);
  await page.fill('#account-username', 'owner');
  await page.fill('#account-password', password);
  await page.click('form:has(#account-password) button.primary');
  await page.waitFor(async () => (await page.textOf('aside.sidebar'))?.includes('@owner'));
  check('在手机上用测试服务器的地址和测试账号登录', true);
  await sleep(2500);
  await noteTasks('登录后');

  const resolved = (await adb('shell', 'cmd', 'package', 'resolve-activity', '--brief', ...intentOptions(selection))).trim();
  console.log('说明  ADB 默认解析划词的结果：' + resolved.split('\n').at(-1).trim().slice(0, 120)
    + '；其他应用的划词菜单是否显示「问管家」需手工确认。');

  // 3. A share arrives while the application is in use.
  await focusApp();
  await hand({ ...share, text: { name: 'android.intent.extra.TEXT', value: sharedText } });
  await sleep(1200);
  await dumpState('share-in-use-early');
  try {
    await waitNotice(noticeText.share);
  } catch (error) {
    await dumpState('share-in-use-timeout');
    throw error;
  }
  let state = await composer();
  check('应用正在使用时，分享的文字进入新对话并带有提示条',
    state.at === 'assistant' && state.value === sharedText && state.notice === noticeText.share && state.overflow === false, { value: state.value?.slice(0, 40), notice: state.notice });
  check('带入文字后输入框没有自动获得焦点', state.focused === false);
  await sleep(600);
  await shot('share-in-use');

  // 4. A text selection arrives.
  await hand({ ...selection, text: { name: 'android.intent.extra.PROCESS_TEXT', value: selectedText } });
  await waitNotice(noticeText.selection);
  state = await composer();
  check('划词的文字按引用格式进入新对话',
    state.value === '> ' + selectedText + '\n\n' && state.notice === noticeText.selection, { value: state.value, notice: state.notice });
  await sleep(600);
  await shot('selection');

  // 5. A link brings its text in.
  await hand({ action: 'android.intent.action.VIEW', url: 'astralhub://draft?text=' + encodeURIComponent('链接带来的文字') });
  await waitNotice(noticeText.link);
  state = await composer();
  check('地址里的文字进入新对话，来源记为链接', state.value === '链接带来的文字' && state.notice === noticeText.link, state);
  await shot('link');
  await noteTasks('链接分享后');

  // 6. and 7. Blank and unsupported shares only say so; the composer does not change.
  const before = await composer();
  await hand({ action: 'android.intent.action.SEND', type: 'image/png' }, { component: true });
  await page.waitFor(() => page.evaluate(() => [...document.querySelectorAll('.toast')].some((el) => el.textContent.includes('只能带入文字'))), 15000);
  state = await composer();
  check('分享图片时只出现提示，输入框不变',
    state.toast.includes('只能带入文字，这次分享的内容不支持。') && state.value === before.value && state.notice === before.notice, { toast: state.toast });
  await shot('unsupported');
  await page.waitFor(() => page.evaluate(() => !document.querySelector('.toast')), 12000).catch(() => {});
  await hand({ ...share, text: { name: 'android.intent.extra.TEXT', value: '   ' } });
  await page.waitFor(() => page.evaluate(() => [...document.querySelectorAll('.toast')].some((el) => el.textContent.includes('分享的内容是空白'))), 15000);
  state = await composer();
  check('分享空白内容时只出现提示，输入框不变',
    state.toast.includes('分享的内容是空白的，没有带入。') && state.value === before.value && state.notice === before.notice, { toast: state.toast });
  await page.waitFor(() => page.evaluate(() => !document.querySelector('.toast')), 12000).catch(() => {});

  // 8. The text of the conversation left behind is kept.
  // The signed-in account's choice, not whichever account key happens to be first: a guest key
  // can be written before the sign-in and would otherwise stay null for the whole run.
  const current = () =>
    page.evaluate(() => {
      const prefix = 'astral.assistant.unified:';
      let owner = '';
      try {
        owner = JSON.parse(sessionStorage.getItem('astral.account') || localStorage.getItem('astral.account') || 'null')?.user?.id || '';
      } catch {}
      const keys = Object.keys(localStorage).filter((name) => name.startsWith(prefix));
      const key = keys.find((name) => {
        try {
          const scope = JSON.parse(name.slice(prefix.length));
          return Array.isArray(scope) && (!owner || scope[1] === owner);
        } catch {
          return false;
        }
      }) || keys[0];
      return key ? JSON.parse(localStorage.getItem(key) || 'null')?.nativeId ?? null : null;
    });
  const leftBehind = await current();
  await page.fill(PAGE + ' .assistant-composer textarea', '还没有发送的草稿');
  await sleep(300);
  await noteTasks('填草稿后');
  await hand({ ...share, text: { name: 'android.intent.extra.TEXT', value: '第二次分享的文字' } });
  await waitNotice(noticeText.share);
  state = await composer();
  // The model stores the selected conversation a moment after the page switches to it.
  let moved = false;
  for (let i = 0; i < 40 && !moved; i++) {
    moved = (await current()) !== leftBehind;
    if (!moved) await sleep(250);
  }
  if (!moved) await dumpState('second-share-not-moved');
  check('再次分享时进入另一个新对话，原来的草稿留在原处',
    state.value === '第二次分享的文字' && state.notice === noticeText.share && moved,
    { value: state.value, notice: state.notice, moved, id: await current(), was: leftBehind });
  await noteTasks('第二次分享后');
  await focusApp();
  await page.evaluate(
    (conversationId) =>
      window.dispatchEvent(new CustomEvent('astral-open-pi', { detail: { conversationId } })),
    leftBehind,
  );
  await page.waitFor(async () => (await composer()).value === '还没有发送的草稿', 15000);
  state = await composer();
  await noteTasks('切回后');
  check('切回链接对话后正文和来源提示都恢复', state.value === '还没有发送的草稿' && state.notice === noticeText.link, { value: state.value, notice: state.notice });
  await shot('draft-kept');

  // 9. A share arrives while the application is in the background.
  await hand({ ...share, text: { name: 'android.intent.extra.TEXT', value: '在后台时分享的文字' } }, { home: true });
  await waitNotice(noticeText.share);
  state = await composer();
  check('应用在后台时，分享把它带回前台并带入文字',
    state.value === '在后台时分享的文字' && state.notice === noticeText.share, { value: state.value });
  await shot('share-from-background');

  // 10. A share arrives while the application is not running.
  await hand({ ...share, text: { name: 'android.intent.extra.TEXT', value: '应用未运行时分享的文字' } }, { cold: true });
  await attach();
  await focusApp();
  // Read-only record of what the page shows during the cold start, every two seconds.
  let probing = true;
  const probes = (async () => {
    for (let i = 0; probing && i <= 10; i++) {
      const seen = await composer().catch((error) => ({ error: String(error?.message ?? error) }));
      console.log('诊断 cold-start-' + i * 2 + 's ' + JSON.stringify(seen));
      if (!probing) return;
      await sleep(2000);
    }
  })();
  // The application remembers the account on this phone, or asks for it first. Each count is
  // awaited before the other is tried; two pending counts would otherwise never be compared.
  try {
    await page.waitFor(
      async () => (await page.count(PAGE + ' .composer-notice')) || (await page.count('.account-login-hint')),
      40000,
    );
  } catch (error) {
    await dumpState('cold-start-timeout');
    throw error;
  } finally {
    probing = false;
    await probes.catch(() => {});
  }
  if (await page.count('.account-login-hint')) {
    check('应用未运行且需要重新登录时，登录页写明有分享的文字在等待', (await page.textOf('.account-login-hint')) === '登录后会把分享的文字带入新对话。');
    await shot('cold-start-signed-out');
    await page.fill('#account-server', server);
    await page.fill('#account-username', 'owner');
    await page.fill('#account-password', password);
    await page.click('form:has(#account-password) button.primary');
    await waitNotice(noticeText.share);
  }
  state = await composer();
  check('应用未运行时，分享让它启动并带入文字',
    state.value === '应用未运行时分享的文字' && state.notice === noticeText.share, { value: state.value });
  await sleep(600);
  await shot('cold-start');

  // Nothing was sent while the texts waited in the composer.
  check('带入的文字在点发送之前没有发给服务器', (await sent()).length === 0, { tasks: (await sent()).length });
  check('正式版星屿自始至终没有被改动', (await lastUpdate()) === officialBefore);
  await finish(results.some((item) => !item.ok) ? 1 : 0);
} catch (error) {
  check('验收脚本没有中途出错', false, String(error?.message ?? error).slice(0, 400));
  await finish(1);
}

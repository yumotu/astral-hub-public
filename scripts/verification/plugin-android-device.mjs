// The plugin page and its prompts on a real Android phone, in a test build of
// this branch. `scripts/verification/plugin-android-test-package.sh` makes that
// build: it is installed under a package name of its own, next to the installed
// application, and is removed again at the end unless ASTRAL_ANDROID_KEEP is set.
//
//   ASTRAL_ANDROID_ADB=<adb> ASTRAL_ANDROID_APK=<测试安装包> \
//   node scripts/verification/plugin-android-device.mjs [输出目录]
//
// The phone must be connected by cable, with USB debugging allowed for this
// computer, and its screen unlocked. The test server runs on this computer and
// is reached from the phone through the cable. The page is read through the
// debugging port of the phone's WebView, which the test build switches on.
import assert from 'node:assert/strict';
import { execFile as execFileAsync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { createApp } from '../../server/index.mjs';

const output = resolve(process.argv[2] || '/tmp/astral-plugin-android');
const adbPath = process.env.ASTRAL_ANDROID_ADB || 'adb';
const apk = resolve(process.env.ASTRAL_ANDROID_APK || 'astral-hub-verify.apk');
const serial = process.env.ASTRAL_ANDROID_SERIAL || '';
const keep = process.env.ASTRAL_ANDROID_KEEP === '1';
const root = await mkdtemp(join(tmpdir(), 'astral-plugin-android-'));
const results = [];
const check = (name, condition, detail) => {
  results.push({ name, ok: !!condition, ...(condition ? {} : { detail }) });
  console.log(
    (condition ? '通过  ' : '失败  ') + name + (condition ? '' : '  ' + JSON.stringify(detail)),
  );
};
const watchdog = setTimeout(() => {
  check('验收脚本在限定时间内结束', false, '超过 300 秒');
  console.log(
    JSON.stringify({
      checks: results.length,
      failed: results.filter((item) => !item.ok).length,
      output,
    }),
  );
  process.exit(1);
}, 300000);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const execFile = promisify(execFileAsync);
const adb = async (...args) =>
  (
    await execFile(adbPath, [...(serial ? ['-s', serial] : []), ...args], {
      timeout: 180000,
      maxBuffer: 64 * 1024 * 1024,
    })
  ).stdout;
// A raw picture of what the phone shows.
const shot = async (name) => {
  const { stdout } = await execFile(
    adbPath,
    [...(serial ? ['-s', serial] : []), 'exec-out', 'screencap', '-p'],
    { timeout: 60000, encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 },
  );
  await writeFile(join(output, name + '.png'), stdout);
};
const note = '周三评审新界面；周五前交季度小结；记得回复设计师。';
const points = '周三评审新界面|周五前交季度小结|回复设计师';
const packageName = 'app.astral.hub.verify';
const component = packageName + '/app.astral.hub.MainActivity';
let app;
let socket;
let connection;
let forwarded;
let debugForward;
let installed = false;
try {
  assert.ok(
    await readFile(apk).then(
      () => true,
      () => false,
    ),
    '没有找到测试安装包，请先运行 scripts/verification/plugin-android-test-package.sh，或设置 ASTRAL_ANDROID_APK。',
  );
  await mkdir(output, { recursive: true });
  await rm(join(output, 'failure.png'), { force: true });
  const devices = (await adb('devices')).split('\n').slice(1);
  const ready = devices.filter((line) => /\sdevice$/.test(line));
  const other = devices.filter((line) => /\s(unauthorized|offline)$/.test(line));
  assert.ok(
    ready.length === 1,
    '需要且只能有一台已允许 USB 调试的手机。' +
      (other.length ? ' 有一台手机尚未允许这台电脑调试，请在手机上点「允许」。' : ''),
  );

  // The app under test, and the example plugin imported through its real routes.
  const admin = 'plugin-android-admin-' + Date.now();
  let modelCalls = 0;
  app = await createApp({
    token: admin,
    dataDir: root,
    startBriefings: false,
    startInvestmentScheduler: false,
    notifications: { start: false },
    piConfig: {
      url: 'http://plugin-android-pi',
      token: 'synthetic-fixture',
      fetch: async (url) => {
        const path = new URL(url).pathname;
        if (path === '/schedules/pending') return Response.json({ runs: [] });
        if (path === '/projects') return Response.json({ projects: [] });
        if (path === '/sessions/context')
          return Response.json({ model: 'synthetic-fixture-model', contextWindow: 128000 });
        return Response.json({ ok: true });
      },
    },
    aiConfig: {
      apiKey: 'synthetic-plugin-android-key',
      model: 'synthetic-model',
      fetch: async () => {
        modelCalls += 1;
        return Response.json({
          choices: [
            {
              finish_reason: 'stop',
              message: { content: '周三评审新界面\n周五前交季度小结\n回复设计师' },
            },
          ],
        });
      },
    },
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const port = app.server.address().port;
  const server = 'http://127.0.0.1:' + port;
  const request = async (path, authorization, data, method = data ? 'POST' : 'GET') => {
    const response = await fetch(server + '/api' + path, {
      method,
      headers: {
        ...(authorization ? { Authorization: 'Bearer ' + authorization } : {}),
        ...(data ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(data ? { body: JSON.stringify(data) } : {}),
    });
    return { status: response.status, body: await response.json() };
  };
  const password = 'PluginAndroidPassword2026';
  const owner = (
    await request('/auth/bootstrap', admin, {
      username: 'owner',
      displayName: '管理员',
      password,
      adminToken: admin,
    })
  ).body;
  const pack = async (version) => {
    const directory = join(root, 'plugin-' + version);
    const source = resolve(new URL('../../examples/plugins/daily-brief', import.meta.url).pathname);
    await execFile('cp', ['-R', source, directory]);
    const manifest = JSON.parse(await readFile(join(directory, 'manifest.json')));
    await writeFile(
      join(directory, 'manifest.json'),
      JSON.stringify({ ...manifest, version }, null, 2) + '\n',
    );
    if (version !== manifest.version) {
      // The page of the newer version says so, to tell it from the first one.
      const page = await readFile(join(directory, 'ui/index.html'), 'utf8');
      await writeFile(
        join(directory, 'ui/index.html'),
        page.replace('<h1>整理笔记</h1>', `<h1>整理笔记（${version}）</h1>`),
      );
    }
    const file = join(root, `daily-brief-${version}.astral-plugin`);
    await execFile(process.execPath, [
      resolve(new URL('../pack-plugin.mjs', import.meta.url).pathname),
      directory,
      file,
    ]);
    return {
      name: `daily-brief-${version}.astral-plugin`,
      data: (await readFile(file)).toString('base64'),
    };
  };
  const importPackage = async (files) => {
    const staged = await request('/plugin-packages/imports', owner.token, files);
    assert.equal(staged.status, 200, staged.body.error);
    const done = await request(
      `/plugin-packages/imports/${staged.body.importId}/confirm`,
      owner.token,
      {},
    );
    assert.equal(done.status, 200, done.body.error);
  };
  const registered = async () =>
    (await request('/plugin-packages', owner.token)).body.packages.find(
      (item) => item.id === 'daily-brief',
    );
  const change = (data, method) =>
    request('/plugin-packages/daily-brief', owner.token, data, method);
  await importPackage(await pack('1.0.0'));

  // The phone reaches the server on this computer through the cable.
  await adb('reverse', `tcp:${port}`, `tcp:${port}`);
  forwarded = port;
  const install = async () => (await adb('install', '-r', '-t', apk)).trim();
  const lastUpdate = async () =>
    /lastUpdateTime=([^\r\n]+)/.exec(
      await adb('shell', 'dumpsys', 'package', 'app.astral.hub'),
    )?.[1];
  const installedBefore = await lastUpdate();
  let message = await install().catch((error) => error.stdout + error.stderr);
  if (/INSTALL_FAILED_UPDATE_INCOMPATIBLE/.test(message)) {
    // An earlier test build signed with another key; only the test build goes.
    await adb('uninstall', packageName);
    message = await install().catch((error) => error.stdout + error.stderr);
  }
  assert.ok(/Success/.test(message), '测试安装包没有装上：' + message.trim().slice(0, 300));
  installed = true;
  const untouched = { before: installedBefore, after: await lastUpdate() };
  check(
    '测试安装包装到了手机上，原来的星屿没有被改动',
    (await adb('shell', 'pm', 'path', packageName)).includes('package:') &&
      untouched.after &&
      untouched.after === untouched.before,
    untouched,
  );
  await adb('shell', 'am', 'start', '-W', '-n', component);

  // The page of the application, over the debugging port of the phone's WebView.
  const socketName = await (async () => {
    for (let i = 0; i < 100; i++) {
      const found = /@(webview_devtools_remote_\d+)/.exec(
        await adb('shell', 'cat', '/proc/net/unix'),
      );
      if (found) return found[1];
      await sleep(200);
    }
    throw new Error('没有找到手机上网页组件的调试接口。');
  })();
  const debuggingPort = Number(
    (await adb('forward', 'tcp:0', 'localabstract:' + socketName)).trim(),
  );
  debugForward = debuggingPort;
  const target = await (async () => {
    for (let i = 0; i < 150; i++) {
      const found = (
        await fetch(`http://127.0.0.1:${debuggingPort}/json/list`)
          .then((response) => response.json())
          .catch(() => [])
      ).find((item) => item.type === 'page' && item.url.startsWith('https://localhost'));
      if (found) return found;
      await sleep(200);
    }
    throw new Error('手机的窗口没有在 30 秒内打开界面。');
  })();
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = () => reject(new Error('无法连接到手机上的界面。'));
  });
  let next = 0;
  const waiting = new Map();
  // The plugin page is another origin inside the page, so it has an execution
  // context of its own.
  const contexts = new Map();
  connection = {
    send: (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = ++next;
        waiting.set(id, { resolve, reject });
        socket.send(JSON.stringify({ id, method, params }));
      }),
  };
  // A page that goes away while a request is out never answers that request.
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
      return;
    }
    const { method, params } = message;
    if (method === 'Runtime.executionContextCreated')
      contexts.set(params.context.id, params.context);
    if (method === 'Runtime.executionContextDestroyed') contexts.delete(params.executionContextId);
  };
  const evaluate = async (expression, contextId) => {
    const result = await connection.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      ...(contextId ? { contextId } : {}),
    });
    if (result.exceptionDetails)
      throw new Error(result.exceptionDetails.exception?.description ?? '页面里的脚本出错了。');
    return result.result.value;
  };
  await connection.send('Runtime.enable');
  await connection.send('Page.enable');
  const waitFor = async (read, timeout = 20000) => {
    const end = Date.now() + timeout;
    for (;;) {
      const value = await read().catch(() => null);
      if (value) return value;
      if (Date.now() > end) throw new Error('等待超时。');
      await sleep(150);
    }
  };
  // On this WebView the plugin page is a frame of the same target as the
  // application, and the execution context of that cross-origin frame reports
  // no origin of its own. It is found through the frame tree instead: the
  // child frame whose address is served by this computer, then the newest
  // default context of that frame.
  const pluginFrame = async () => {
    const tree = await connection.send('Page.getFrameTree');
    const child = (tree.frameTree.childFrames ?? []).find((item) =>
      item.frame.url.startsWith(server + '/'),
    );
    return child?.frame.id ?? null;
  };
  const frame = (notIn = new Set()) =>
    waitFor(async () => {
      const frameId = await pluginFrame();
      if (!frameId) return null;
      for (const [id, context] of [...contexts].reverse())
        if (
          !notIn.has(id) &&
          context.auxData?.frameId === frameId &&
          (context.auxData?.type ?? 'default') === 'default'
        )
          return id;
      return null;
    });
  const find = `const find = (selector, text) =>
    [...document.querySelectorAll(selector)].find(
      (el) => !text || el.textContent.replace(/\\s+/g, ' ').includes(text),
    );`;
  const click = (selector, text, contextId) =>
    evaluate(
      `(() => { ${find}
        const el = find(${JSON.stringify(selector)}, ${JSON.stringify(text ?? '')} || undefined);
        if (!el) throw new Error('找不到：' + ${JSON.stringify(selector + ' ' + (text ?? ''))});
        el.click(); return true; })()`,
      contextId,
    );
  const fill = (selector, value, contextId) =>
    evaluate(
      `(() => { const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) throw new Error('找不到：' + ${JSON.stringify(selector)});
        el.focus();
        const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)});
        el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`,
      contextId,
    );
  const textOf = (selector, contextId) =>
    evaluate(
      `(() => { const el = document.querySelector(${JSON.stringify(selector)});
        return el ? el.textContent.replace(/\\s+/g, ' ').trim() : null; })()`,
      contextId,
    );
  const count = (selector, contextId) =>
    evaluate(`document.querySelectorAll(${JSON.stringify(selector)}).length`, contextId);
  await waitFor(() => count('nav.mobile-bottom-nav button, aside.sidebar nav button'));
  const info = {
    android: (await adb('shell', 'getprop', 'ro.build.version.release')).trim(),
    model: (await adb('shell', 'getprop', 'ro.product.model')).trim(),
    origin: await evaluate('location.origin'),
    native: await evaluate(
      'typeof window.Capacitor?.isNativePlatform === "function" && window.Capacitor.isNativePlatform()',
    ),
    viewport: await evaluate('innerWidth + "x" + innerHeight'),
  };
  check(
    '测试安装包在手机上打开，界面运行在安卓应用里',
    info.origin === 'https://localhost' && info.native,
    info,
  );
  console.log('手机：' + JSON.stringify(info));
  await shot('start');

  // On a phone the sidebar is a drawer that the「更多」tab of the bottom
  // navigation opens.
  const fromSidebar = async (selector, text) => {
    if ((await count('nav.mobile-bottom-nav')) && !(await count('aside.sidebar.open')))
      await click('nav.mobile-bottom-nav button', '更多');
    await click('aside.sidebar ' + selector, text);
  };
  // Sign in the way the installed application is signed in to a server: on its
  // account page, with the address of the server and the account's password.
  await fromSidebar('button', '我的个人空间');
  await waitFor(() => count('#account-server'));
  await fill('#account-server', server);
  await fill('#account-username', 'owner');
  await fill('#account-password', password);
  await click('form:has(#account-password) button.primary');
  await waitFor(async () => (await textOf('aside.sidebar'))?.includes('@owner'));
  check('在手机上用服务器地址和账号登录', true);
  await shot('signed-in');

  await fromSidebar('nav button', '载入或管理插件');
  await waitFor(() => count('.page-heading.compact h1'));
  await waitFor(() => count('section.plugin-packages [data-package="daily-brief"]'));
  const card = 'section.plugin-packages [data-package="daily-brief"]';
  const listed = await textOf(card);
  check(
    '管理员登录后，手机上的插件页里出现示例插件',
    listed?.includes('1.0.0 · Astral Hub'),
    listed,
  );
  await shot('list');
  await click(card + ' button', '打开页面');
  let current = await frame();
  await waitFor(() => count('.brief-run', current));
  await waitFor(async () => (await count('.plugin-page-skeleton')) === 0, 8000);
  const loaded = {
    source: await evaluate(
      'document.querySelector(".plugin-page-embed iframe").getAttribute("src")',
    ),
    origin: await evaluate('location.origin', current),
    bridge: await evaluate('typeof window.astral?.call', current),
    heading: await textOf('h1', current),
    version: await textOf('.plugin-page-title p'),
  };
  check(
    '在手机上打开插件页面：页面由服务器提供，显示在隔离区域里',
    loaded.source?.startsWith(server + '/') &&
      loaded.origin === server &&
      loaded.bridge === 'function' &&
      loaded.heading === '整理笔记' &&
      loaded.version === '版本 1.0.0 · Astral Hub',
    loaded,
  );
  await shot('page');
  const runInPage = async (contextId) => {
    await fill('#notes', note, contextId);
    await click('#run', undefined, contextId);
  };
  await runInPage(current);
  await waitFor(async () => (await count('.brief-points li', current)) >= 3);
  const shown = await evaluate(
    '[...document.querySelectorAll(".brief-points li")].map((item) => item.textContent.trim()).join("|")',
    current,
  );
  check('在手机上，插件页面可以调用功能并显示结果', shown === points && modelCalls === 1, {
    shown,
    modelCalls,
  });
  await shot('page-result');

  // The plugin changes elsewhere while its page stays open. Leaving the
  // application for the home screen and coming back is the way of a phone.
  const fault = '.plugin-page-fault';
  const faultView = async () => {
    if (!(await count(fault))) return null;
    return {
      kind: await evaluate(`document.querySelector("${fault}").getAttribute("data-fault")`),
      info: await evaluate(`document.querySelector("${fault}").classList.contains("is-info")`),
      title: await textOf(fault + ' h2'),
      text: await textOf(fault + ' > p'),
      buttons: await evaluate(
        `[...document.querySelectorAll("${fault} .plugin-page-fault-actions button")].map((item) => item.textContent.trim()).join("|")`,
      ),
      fits: await evaluate(
        `(() => { const el = document.querySelector("${fault}"); if (!el) return false;
          const r = el.getBoundingClientRect();
          return [...el.querySelectorAll("button")].every((b) => { const q = b.getBoundingClientRect(); return q.left >= 0 && q.right <= innerWidth + 1 && q.top >= 0 && q.bottom <= innerHeight + 1; }); })()`,
      ),
    };
  };
  const waitFault = (kind, timeout = 15000) =>
    waitFor(async () => ((await faultView())?.kind === kind ? faultView() : null), timeout);
  const leaveAndReturn = async () => {
    await adb('shell', 'input', 'keyevent', 'KEYCODE_HOME');
    const hidden = await waitFor(
      () => evaluate('document.visibilityState === "hidden"'),
      10000,
    ).catch(() => false);
    await adb('shell', 'am', 'start', '-W', '-n', component);
    const shown = await waitFor(
      () => evaluate('document.visibilityState === "visible"'),
      10000,
    ).catch(() => false);
    // The system animates the return to the application; a picture of the
    // screen taken earlier comes out blurred.
    await sleep(900);
    return { hidden, shown };
  };
  const reopen = async () => {
    const before = new Set(contexts.keys());
    await click(fault + ' button', '重新打开');
    const next = await frame(before);
    await waitFor(() => count('.brief-run', next));
    await waitFor(async () => (await count('.plugin-page-skeleton')) === 0, 8000);
    return {
      version: await textOf('.plugin-page-title p'),
      heading: await textOf('h1', next),
      faults: await count(fault),
      contextId: next,
    };
  };

  await importPackage(await pack('1.0.1'));
  const upgradedPhone = await leaveAndReturn();
  const upgraded = await waitFault('upgraded', 10000);
  check(
    '插件升级后，回到手机上的应用时提示插件已更新',
    upgraded?.info &&
      upgraded.title === '插件已更新' &&
      upgraded.text ===
        '「今日速览」已更新到 1.0.1。这个页面还是 1.0.0 的版本，重新打开后才能使用新版本。页面里还没处理的内容不会保留。' &&
      upgraded.buttons === '返回插件列表|重新打开' &&
      upgraded.fits,
    { ...upgradedPhone, ...upgraded },
  );
  check(
    '回到桌面再回到应用时，页面先被系统视为不可见，再被视为可见',
    upgradedPhone.hidden && upgradedPhone.shown,
    upgradedPhone,
  );
  await shot('stale-upgraded');
  const reopened = await reopen();
  current = reopened.contextId;
  check(
    '按提示重新打开后：手机上显示新版本的页面',
    reopened.version === '版本 1.0.1 · Astral Hub' &&
      reopened.heading === '整理笔记（1.0.1）' &&
      reopened.faults === 0,
    { version: reopened.version, heading: reopened.heading, faults: reopened.faults },
  );

  assert.equal(
    (await change({ enabled: false, revision: (await registered()).revision }, 'PATCH')).status,
    200,
  );
  await sleep(500);
  const quiet = await count(fault);
  await runInPage(current);
  const disabled = await waitFault('disabled');
  check(
    '插件被停用时：页面里的一次调用让手机上的页面提示插件已停用',
    quiet === 0 &&
      disabled?.title === '插件已停用' &&
      !disabled?.info &&
      disabled?.text === '「今日速览」已被管理员停用，重新启用后才能继续使用。' &&
      disabled?.buttons === '返回插件列表' &&
      disabled?.fits,
    { quiet, ...disabled },
  );
  await shot('stale-disabled');

  assert.equal(
    (await change({ enabled: true, revision: (await registered()).revision }, 'PATCH')).status,
    200,
  );
  const enabledPhone = await leaveAndReturn();
  const reenabled = await waitFault('reenabled', 10000);
  check(
    '插件重新启用后，回到手机上的应用时提示插件已重新启用',
    enabledPhone.hidden &&
      reenabled?.info &&
      reenabled?.title === '插件已重新启用' &&
      reenabled?.text === '「今日速览」被停用后又重新启用。重新打开后可以继续使用。' &&
      reenabled?.buttons === '返回插件列表|重新打开' &&
      reenabled?.fits,
    { ...enabledPhone, ...reenabled },
  );
  await shot('stale-reenabled');
  const afterEnable = await reopen();
  current = afterEnable.contextId;
  const before = modelCalls;
  await runInPage(current);
  await waitFor(async () => (await count('.brief-points li', current)) >= 3);
  check(
    '重新启用并重新打开后：页面恢复使用，功能可以调用',
    afterEnable.version === '版本 1.0.1 · Astral Hub' &&
      afterEnable.faults === 0 &&
      modelCalls === before + 1,
    { version: afterEnable.version, faults: afterEnable.faults, modelCalls, before },
  );

  assert.equal((await change({ revision: (await registered()).revision }, 'DELETE')).status, 200);
  const removedPhone = await leaveAndReturn();
  const removed = await waitFault('uninstalled', 10000);
  check(
    '插件被卸载后，回到手机上的应用时提示插件已卸载',
    removedPhone.hidden &&
      removed?.title === '插件已卸载' &&
      !removed?.info &&
      removed?.text === '「今日速览」已被管理员卸载，不能再使用。' &&
      removed?.buttons === '返回插件列表' &&
      removed?.fits,
    { ...removedPhone, ...removed },
  );
  await shot('stale-uninstalled');
  await click(fault + ' button', '返回插件列表');
  await waitFor(async () => (await count('.plugin-page')) === 0, 10000);
  await waitFor(() => count('section.plugin-packages .plugin-packages-empty'));
  check('提示里的「返回插件列表」回到插件列表', true);
} catch (error) {
  check('验收脚本完整运行', false, String(error.message).slice(0, 800));
  // What the phone showed when the script stopped, for looking into a failure.
  await execFile(adbPath, [...(serial ? ['-s', serial] : []), 'exec-out', 'screencap', '-p'], {
    timeout: 60000,
    encoding: 'buffer',
    maxBuffer: 64 * 1024 * 1024,
  })
    .then(({ stdout }) => writeFile(join(output, 'failure.png'), stdout))
    .catch(() => {});
} finally {
  clearTimeout(watchdog);
  socket?.close();
  if (forwarded) await adb('reverse', '--remove', `tcp:${forwarded}`).catch(() => {});
  if (debugForward) await adb('forward', '--remove', `tcp:${debugForward}`).catch(() => {});
  if (installed && !keep) await adb('uninstall', packageName).catch(() => {});
  if (app) await Promise.race([new Promise((resolve) => app.server.close(resolve)), sleep(5000)]);
  await rm(root, { recursive: true, force: true });
}
const failed = results.filter((item) => !item.ok).length;
console.log(JSON.stringify({ checks: results.length, failed, output }));
process.exit(failed ? 1 : 0);

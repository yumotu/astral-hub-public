// The plugin page and its prompts inside the real desktop shell (Electron), with
// an isolated app and the example plugin.
//
//   ASTRAL_ELECTRON_EXECUTABLE=<Electron 可执行文件> \
//   node scripts/verification/plugin-desktop-electron.mjs [输出目录]
//
// Without the variable, the Electron installed by `npm --prefix desktop ci` is used.
//
// The shell is started the way the packaged application runs, without an
// automation library. Libraries that drive a browser keep a page "visible" for
// stability, which would hide whether a minimized window is noticed when it
// comes back. The page is reached through the debugging port of the window
// instead, and a small launcher that starts the unmodified shell minimizes and
// restores the window on request. The launcher also moves the user data
// directory to a temporary place, so the data of an installed copy of 星屿 is
// not touched. Run `npm run build` first.
import assert from 'node:assert/strict';
import { execFile as execFileAsync, spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { createApp } from '../../server/index.mjs';

const output = resolve(process.argv[2] || '/tmp/astral-plugin-desktop');
const repo = resolve(new URL('../..', import.meta.url).pathname);
const executablePath =
  process.env.ASTRAL_ELECTRON_EXECUTABLE ||
  resolve(
    repo,
    'desktop/node_modules/electron/dist',
    process.platform === 'win32'
      ? 'electron.exe'
      : process.platform === 'darwin'
        ? 'Electron.app/Contents/MacOS/Electron'
        : 'electron',
  );
const root = await mkdtemp(join(tmpdir(), 'astral-plugin-desktop-'));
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

const note = '周三评审新界面；周五前交季度小结；记得回复设计师。';
const points = '周三评审新界面|周五前交季度小结|回复设计师';
let app;
let shellProcess;
let socket;
let connection;
const problems = { security: [], errors: [] };
try {
  assert.ok(
    await readFile(join(repo, 'dist/index.html')).then(
      () => true,
      () => false,
    ),
    '没有找到 dist/index.html，请先执行 npm run build。',
  );
  assert.ok(
    await readFile(executablePath).then(
      () => true,
      () => false,
    ),
    '没有找到 Electron，请先执行 npm --prefix desktop ci，或设置 ASTRAL_ELECTRON_EXECUTABLE。',
  );
  await mkdir(output, { recursive: true });

  // The app under test, and the example plugin imported through its real routes.
  const admin = 'plugin-desktop-admin-' + Date.now();
  let modelCalls = 0;
  app = await createApp({
    token: admin,
    dataDir: root,
    startBriefings: false,
    startInvestmentScheduler: false,
    notifications: { start: false },
    piConfig: {
      url: 'http://plugin-desktop-pi',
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
      apiKey: 'synthetic-plugin-desktop-key',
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
  const server = 'http://127.0.0.1:' + app.server.address().port;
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
  const password = 'Plugin-Desktop-Password-2026!';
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
    await cp(join(repo, 'examples/plugins/daily-brief'), directory, { recursive: true });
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
    await promisify(execFileAsync)(process.execPath, ['scripts/pack-plugin.mjs', directory, file], {
      cwd: repo,
    });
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

  // The shell, laid out as the packaged application lays it out.
  const shell = join(root, 'shell');
  const desktop = JSON.parse(await readFile(join(repo, 'desktop/package.json')));
  for (const file of desktop.build.files) {
    // The pages are listed as "web/**/*"; they are what the build put in dist/.
    if (file.includes('*')) {
      await cp(join(repo, 'dist'), join(shell, file.split('/')[0]), { recursive: true });
      continue;
    }
    await mkdir(resolve(join(shell, file), '..'), { recursive: true });
    await cp(join(repo, 'desktop', file), join(shell, file), { recursive: true });
  }
  const userData = join(root, 'user-data');
  await mkdir(userData, { recursive: true });
  await writeFile(
    join(shell, 'verify-launcher.cjs'),
    // The launcher moves the user data directory before the shell starts, and
    // acts on what the page prints to its console for it.
    `const { app } = require('electron');
app.setPath('userData', process.env.ASTRAL_VERIFY_USER_DATA);
app.on('browser-window-created', (_event, window) => {
  window.webContents.on('console-message', (event) => {
    if (event.message === '__astral-verify:minimize') window.minimize();
    if (event.message === '__astral-verify:restore') window.restore();
    if (event.message === '__astral-verify:exit') app.exit(0);
  });
});
require('./main.cjs');
`,
  );
  const probe = createServer();
  const debuggingPort = await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
  shellProcess = spawn(
    executablePath,
    ['--remote-debugging-port=' + debuggingPort, join(shell, 'verify-launcher.cjs')],
    {
      stdio: ['ignore', 'ignore', 'pipe'],
      env: { ...process.env, ASTRAL_VERIFY_USER_DATA: userData },
    },
  );
  shellProcess.stderr.on('data', () => {});
  // The window of the shell, over the debugging port of its own Chromium.
  const target = await (async () => {
    for (let i = 0; i < 150; i++) {
      const found = (
        await fetch(`http://127.0.0.1:${debuggingPort}/json/list`)
          .then((response) => response.json())
          .catch(() => [])
      ).find((item) => item.type === 'page' && item.url.startsWith('astral://app/'));
      if (found) return found;
      await sleep(200);
    }
    throw new Error('桌面窗口没有在 30 秒内打开。');
  })();
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = () => reject(new Error('无法连接到桌面窗口。'));
  });
  let next = 0;
  const waiting = new Map();
  // The plugin page is another origin, so it is a target of its own.
  const frames = new Map();
  const relevant = (message) =>
    /plugin-package|PluginPackage|astral-plugin|Content Security|frame-src|connect-src/i.test(
      message,
    );
  connection = {
    send: (method, params = {}, sessionId) =>
      new Promise((resolve, reject) => {
        const id = ++next;
        waiting.set(id, { resolve, reject });
        socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      }),
  };
  // A window that closes while a request is out never answers that request.
  socket.onclose = () => {
    for (const { reject } of waiting.values()) reject(new Error('桌面窗口已经关闭。'));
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
    if (method === 'Target.attachedToTarget')
      frames.set(params.targetInfo.targetId, {
        sessionId: params.sessionId,
        info: params.targetInfo,
      });
    if (method === 'Target.targetInfoChanged') {
      const entry = frames.get(params.targetInfo.targetId);
      if (entry) entry.info = params.targetInfo;
    }
    if (method === 'Runtime.consoleAPICalled' && params.type === 'error')
      problems.errors.push(
        params.args.map((item) => item.value ?? item.description ?? '').join(' '),
      );
    if (method === 'Log.entryAdded' && params.entry.source === 'security')
      problems.security.push(params.entry.text);
  };
  const evaluate = async (expression, sessionId) => {
    const result = await connection.send(
      'Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true },
      sessionId,
    );
    if (result.exceptionDetails)
      throw new Error(result.exceptionDetails.exception?.description ?? '页面里的脚本出错了。');
    return result.result.value;
  };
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
    [...document.querySelectorAll(selector)].find(
      (el) => !text || el.textContent.replace(/\\s+/g, ' ').includes(text),
    );`;
  const click = (selector, text, sessionId) =>
    evaluate(
      `(() => { ${find}
        const el = find(${JSON.stringify(selector)}, ${JSON.stringify(text ?? '')} || undefined);
        if (!el) throw new Error('找不到：' + ${JSON.stringify(selector + ' ' + (text ?? ''))});
        el.click(); return true; })()`,
      sessionId,
    );
  const fill = async (selector, value, sessionId) =>
    evaluate(
      `(() => { const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) throw new Error('找不到：' + ${JSON.stringify(selector)});
        el.focus();
        const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)});
        el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`,
      sessionId,
    );
  const textOf = (selector, sessionId) =>
    evaluate(
      `(() => { const el = document.querySelector(${JSON.stringify(selector)});
        return el ? el.textContent.replace(/\\s+/g, ' ').trim() : null; })()`,
      sessionId,
    );
  const count = (selector, sessionId) =>
    evaluate(`document.querySelectorAll(${JSON.stringify(selector)}).length`, sessionId);
  const shot = async (name) => {
    const { data } = await connection.send('Page.captureScreenshot', { format: 'png' });
    await writeFile(join(output, name + '.png'), Buffer.from(data, 'base64'));
  };
  // A plugin page shown at the moment: the frame that was attached last and
  // still answers.
  const frame = (notIn = new Set()) =>
    waitFor(async () => {
      for (const [id, entry] of [...frames].reverse()) {
        const { sessionId, info } = entry;
        if (notIn.has(sessionId) || info.type !== 'iframe' || !info.url.startsWith(server + '/'))
          continue;
        if (await evaluate('1', sessionId).catch(() => null)) return sessionId;
        frames.delete(id);
      }
      return null;
    });
  await connection.send('Runtime.enable');
  await connection.send('Log.enable');
  await connection.send('Page.enable');
  await connection.send('Target.setAutoAttach', {
    autoAttach: true,
    waitForDebuggerOnStart: false,
    flatten: true,
  });
  await waitFor(() => count('aside.sidebar'));

  check(
    '桌面壳正常启动，界面来自应用自己的来源',
    target.url.startsWith('astral://app/'),
    target.url,
  );
  check(
    '桌面壳提供给界面的接口可用',
    await evaluate(
      'location.origin === "astral://app" && typeof window.astralDesktop?.notifications?.supported === "function" && typeof window.astralDesktop?.computer?.status === "function"',
    ),
  );

  // Sign in the way the installed application is signed in to a server: on its
  // account page, with the address of the server and the account's password.
  // The application keeps a session only for the server named in its settings.
  await click('aside.sidebar button', '我的个人空间');
  await waitFor(() => count('#account-server'));
  await fill('#account-server', server);
  await fill('#account-username', 'owner');
  await fill('#account-password', password);
  await click('form:has(#account-password) button.primary');
  await waitFor(() => evaluate('document.body.innerText.includes("个人服务器已连接")'));
  const signedIn = await textOf('aside.sidebar');
  check('在桌面程序里用服务器地址和账号登录', signedIn?.includes('@owner'), signedIn);
  await evaluate(
    'window.__violations = []; document.addEventListener("securitypolicyviolation", (event) => window.__violations.push(event.violatedDirective + " " + event.blockedURI))',
  );
  await click('aside.sidebar nav button', '载入或管理插件');
  await waitFor(() => count('.page-heading.compact h1'));
  await waitFor(() => count('section.plugin-packages [data-package="daily-brief"]'));
  const card = 'section.plugin-packages [data-package="daily-brief"]';
  const listed = await textOf(card);
  check('管理员登录后，插件页里出现示例插件', listed?.includes('1.0.0 · Astral Hub'), listed);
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
    '在桌面程序里打开插件页面：页面由服务器提供，显示在隔离区域里',
    loaded.source?.startsWith(server + '/') &&
      loaded.origin === server &&
      loaded.bridge === 'function' &&
      loaded.heading === '整理笔记' &&
      loaded.version === '版本 1.0.0 · Astral Hub',
    loaded,
  );
  const runInPage = async (sessionId) => {
    await fill('#notes', note, sessionId);
    await click('#run', undefined, sessionId);
  };
  await runInPage(current);
  await waitFor(async () => (await count('.brief-points li', current)) >= 3);
  const shown = await evaluate(
    '[...document.querySelectorAll(".brief-points li")].map((item) => item.textContent.trim()).join("|")',
    current,
  );
  check('在桌面程序里，插件页面可以调用功能并显示结果', shown === points && modelCalls === 1, {
    shown,
    modelCalls,
  });
  // The window follows the appearance of the system; one switch shows that a
  // change reaches the plugin page, and leaves both looks in pictures.
  const first = await evaluate('document.documentElement.dataset.theme');
  await shot('page-' + first);
  const other = first === 'dark' ? 'light' : 'dark';
  await click('button[aria-label="切换为' + (other === 'dark' ? '深色' : '浅色') + '主题"]');
  await waitFor(() => evaluate(`document.documentElement.dataset.theme === "${other}"`), 8000);
  await waitFor(
    () => evaluate(`document.documentElement.dataset.theme === "${other}"`, current),
    8000,
  );
  check('切换主题会传到桌面程序里的插件页面', true);
  await shot('page-' + other);

  // The plugin changes elsewhere while its page stays open. Minimizing the
  // window and bringing it back is the desktop way of leaving a page and
  // returning to it.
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
    };
  };
  const waitFault = (kind, timeout = 15000) =>
    waitFor(async () => ((await faultView())?.kind === kind ? faultView() : null), timeout);
  const seenAgain = async () => {
    await evaluate('console.log("__astral-verify:minimize")');
    const hidden = await waitFor(
      () => evaluate('document.visibilityState === "hidden"'),
      10000,
    ).catch(() => false);
    await evaluate('console.log("__astral-verify:restore")');
    const shown = await waitFor(
      () => evaluate('document.visibilityState === "visible"'),
      10000,
    ).catch(() => false);
    return { hidden, shown };
  };
  const reopen = async () => {
    const before = new Set([...frames.values()].map((entry) => entry.sessionId));
    await click(fault + ' button', '重新打开');
    const next = await frame(before);
    await waitFor(() => count('.brief-run', next));
    await waitFor(async () => (await count('.plugin-page-skeleton')) === 0, 8000);
    return {
      version: await textOf('.plugin-page-title p'),
      heading: await textOf('h1', next),
      faults: await count(fault),
      sessionId: next,
    };
  };

  await importPackage(await pack('1.0.1'));
  const upgradedWindow = await seenAgain();
  const upgraded = await waitFault('upgraded', 10000);
  check(
    '插件升级后，桌面窗口最小化再恢复时提示插件已更新',
    upgraded?.info &&
      upgraded.title === '插件已更新' &&
      upgraded.text ===
        '「今日速览」已更新到 1.0.1。这个页面还是 1.0.0 的版本，重新打开后才能使用新版本。页面里还没处理的内容不会保留。' &&
      upgraded.buttons === '返回插件列表|重新打开',
    { ...upgradedWindow, ...upgraded },
  );
  check(
    '最小化再恢复时，页面先被系统视为不可见，再被视为可见',
    upgradedWindow.hidden && upgradedWindow.shown,
    upgradedWindow,
  );
  await shot('stale-upgraded');
  const reopened = await reopen();
  current = reopened.sessionId;
  check(
    '按提示重新打开后：桌面程序里显示新版本的页面',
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
    '插件被停用时：页面里的一次调用让桌面程序里的页面提示插件已停用',
    quiet === 0 &&
      disabled?.title === '插件已停用' &&
      !disabled?.info &&
      disabled?.text === '「今日速览」已被管理员停用，重新启用后才能继续使用。' &&
      disabled?.buttons === '返回插件列表',
    { quiet, ...disabled },
  );
  await shot('stale-disabled');

  assert.equal(
    (await change({ enabled: true, revision: (await registered()).revision }, 'PATCH')).status,
    200,
  );
  const enabledWindow = await seenAgain();
  const reenabled = await waitFault('reenabled', 10000);
  check(
    '插件重新启用后，桌面窗口最小化再恢复时提示插件已重新启用',
    enabledWindow.hidden &&
      reenabled?.info &&
      reenabled?.title === '插件已重新启用' &&
      reenabled?.buttons === '返回插件列表|重新打开',
    { ...enabledWindow, ...reenabled },
  );
  const afterEnable = await reopen();
  current = afterEnable.sessionId;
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
  const removedWindow = await seenAgain();
  const removed = await waitFault('uninstalled', 10000);
  check(
    '插件被卸载后，桌面窗口最小化再恢复时提示插件已卸载',
    removedWindow.hidden &&
      removed?.title === '插件已卸载' &&
      !removed?.info &&
      removed?.buttons === '返回插件列表',
    { ...removedWindow, ...removed },
  );
  await shot('stale-uninstalled');
  await click(fault + ' button', '返回插件列表');
  await waitFor(async () => (await count('.plugin-page')) === 0, 10000);
  await waitFor(() => count('section.plugin-packages .plugin-packages-empty'));
  check('提示里的「返回插件列表」回到插件列表', true);

  const violations = await evaluate('window.__violations');
  // The build embeds one font of the formula typesetter as data. The policy of
  // the shell has always refused it; it has nothing to do with plugin pages.
  const embeddedFont = (entry) =>
    /^(font-src|default-src) data$/.test(entry) || /Loading the font 'data:font\//.test(entry);
  const blocked = [
    ...violations.filter((entry) => !embeddedFont(entry)),
    ...problems.security.filter((entry) => !embeddedFont(entry)),
  ];
  check('桌面程序的内容安全策略没有拦截插件页面用到的任何内容', blocked.length === 0, blocked);
  if (blocked.length + violations.length !== [...violations, ...problems.security].length)
    console.log('内容安全策略拦下了一个内嵌的公式字体，与插件无关，未计入。');
  check(
    '桌面程序的页面没有与插件相关的脚本错误',
    problems.errors.filter(relevant).length === 0,
    problems.errors.filter(relevant),
  );
} catch (error) {
  check('验收脚本完整运行', false, String(error.message).slice(0, 800));
  // What the window showed when the script stopped, for looking into a failure.
  if (connection) {
    const { data } = await connection
      .send('Page.captureScreenshot', { format: 'png' })
      .catch(() => ({ data: null }));
    if (data) await writeFile(join(output, 'failure.png'), Buffer.from(data, 'base64'));
    console.log(
      '失败时的页面：' +
        JSON.stringify(
          await connection
            .send('Runtime.evaluate', {
              expression: 'document.body.innerText.replace(/\\s+/g, " ").slice(0, 500)',
              returnByValue: true,
            })
            .then((result) => result.result.value)
            .catch(() => null),
        ),
    );
  }
  console.log('控制台信息：' + JSON.stringify(problems.errors.slice(0, 12)));
} finally {
  clearTimeout(watchdog);
  if (shellProcess && shellProcess.exitCode === null) {
    // With its debugging port open, the shell does not finish quitting on its
    // own, so the launcher is asked to exit outright: the copy has nothing to
    // save. Signals are the way out if even that does not work.
    const exited = new Promise((resolve) => shellProcess.once('exit', resolve));
    // The window closes as it exits, possibly before it answers the request.
    await Promise.race([
      connection
        ?.send('Runtime.evaluate', { expression: 'console.log("__astral-verify:exit")' })
        .catch(() => {}),
      sleep(1500),
    ]);
    await Promise.race([exited, sleep(3000)]);
    for (const signal of ['SIGTERM', 'SIGKILL']) {
      if (shellProcess.exitCode !== null) break;
      shellProcess.kill(signal);
      await Promise.race([exited, sleep(3000)]);
    }
  }
  socket?.close();
  if (app) await Promise.race([new Promise((resolve) => app.server.close(resolve)), sleep(5000)]);
  await rm(root, { recursive: true, force: true });
}
const failed = results.filter((item) => !item.ok).length;
console.log(JSON.stringify({ checks: results.length, failed, output }));
process.exit(failed ? 1 : 0);

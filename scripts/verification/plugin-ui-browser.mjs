// Plugin pages in a real browser, with an isolated app, the example plugin and
// a synthetic model. The host page is served from another origin than the API,
// as it is in the desktop app. This checks browser behaviour, not a phone or a
// real model.
//
//   ASTRAL_PLAYWRIGHT_MODULE=<playwright-core/index.mjs> node scripts/verification/plugin-ui-browser.mjs [输出目录]
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { createApp } from '../../server/index.mjs';

const { chromium } = await import(process.env.ASTRAL_PLAYWRIGHT_MODULE || 'playwright-core');
const output = resolve(process.argv[2] || '/tmp/astral-plugin-ui');
const root = await mkdtemp(join(tmpdir(), 'astral-plugin-ui-'));
// The host page carries the content security policy of the desktop shell, read
// from desktop/main.cjs, so the run also shows that this policy lets a page
// hosted by the server appear inside the app.
const desktopShell = await readFile(new URL('../../desktop/main.cjs', import.meta.url), 'utf8');
const hostPolicy = /'Content-Security-Policy',\s*"([^"]+)"/.exec(desktopShell)?.[1];
assert.ok(hostPolicy, '没有在 desktop/main.cjs 里找到内容安全策略');
const hostPage = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>插件页验收</title>
<meta http-equiv="Content-Security-Policy" content="${hostPolicy}">
<style>
  body { margin: 0; padding: 24px; font: 15px/1.5 system-ui, sans-serif; background: #f3f4f6; color: #111827; }
  body[data-theme='dark'] { background: #111827; color: #f3f4f6; }
  #status { margin-bottom: 12px; color: #6b7280; font-size: 13px; }
  iframe { display: block; width: 100%; height: 520px; border: 0; border-radius: 12px; background: #ffffff; }
</style></head>
<body><p id="status">还没有打开插件页面。</p><div id="host"></div>
<script type="module" src="/host.js"></script></body></html>`;
const hostScript = `import { createPluginUIHost } from '/protocol.js';

window.results = { runs: [], loads: 0, left: false, opened: null, failure: null };
window.openPlugin = async ({ api, authorization, id }) => {
  const results = window.results;
  const request = async (path, data) => {
    const response = await fetch(api + path, {
      method: data ? 'POST' : 'GET',
      headers: { Authorization: authorization, ...(data ? { 'Content-Type': 'application/json' } : {}) },
      ...(data ? { body: JSON.stringify(data) } : {}),
    });
    const body = await response.json();
    if (!response.ok) throw Object.assign(new Error(body.error), { status: response.status });
    return body;
  };
  try {
    const listed = (await request('/api/plugin-packages')).packages.find((item) => item.id === id);
    const session = await request('/api/plugin-packages/' + id + '/ui/session', {});
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.setAttribute('title', session.title);
    const host = createPluginUIHost({
      frame: () => frame,
      nonce: session.nonce,
      describe: () => ({
        plugin: { id, name: listed.name, version: listed.version },
        title: session.title,
        theme: document.documentElement.dataset.theme ?? 'light',
        functions: listed.functions
          .filter((fn) => fn.expose.includes('page') && fn.confirmation === 'none')
          .map((fn) => ({ id: fn.id, description: fn.description, input: fn.input })),
      }),
      run: async (fn, input) => {
        results.runs.push([fn, input]);
        return (await request('/api/plugin-packages/' + id + '/functions/' + fn + '/run', { input })).result;
      },
    });
    frame.addEventListener('load', () => {
      results.loads++;
      // A second document in the frame is not the plugin page: stop answering it.
      if (results.loads > 1) {
        results.left = true;
        host.detach();
        document.getElementById('status').textContent = '插件页面离开了托管地址。';
      }
    });
    window.currentHost = host;
    frame.src = api + session.path + session.entry;
    document.getElementById('host').replaceChildren(frame);
    document.getElementById('status').textContent = '已打开：' + session.title;
    results.opened = session;
    return session;
  } catch (error) {
    results.failure = { message: error.message, status: error.status };
    document.getElementById('status').textContent = error.message;
    throw error;
  }
};
window.setTheme = (theme) => {
  document.documentElement.dataset.theme = theme;
  window.currentHost?.theme(theme);
};
`;
const leftPage = `<!doctype html>
<html><head><meta charset="utf-8"><title>别的页面</title></head><body><p>这里不是插件页面。</p>
<script>
  parent.postMessage({ astral: 1, kind: 'ready' }, '*');
  parent.postMessage({ astral: 1, kind: 'call', id: 'after-leave', fn: 'tidy', input: { text: '伪造的请求' } }, '*');
</script></body></html>`;

await mkdir(output, { recursive: true });
let app;
let browser;
let harness;
const results = [];
const check = (name, condition, detail) => {
  results.push({ name, ok: !!condition, ...(condition ? {} : { detail }) });
  console.log((condition ? '通过  ' : '失败  ') + name + (condition ? '' : '  ' + JSON.stringify(detail)));
};
const watchdog = setTimeout(() => {
  check('验收脚本在限定时间内结束', false, '超过 120 秒');
  console.log(JSON.stringify({ checks: results.length, failed: results.filter((item) => !item.ok).length, output }));
  process.exit(1);
}, 120000);
try {
  const protocol = await readFile(new URL('../../shared/plugin-ui-protocol.mjs', import.meta.url), 'utf8');
  harness = createServer((req, res) => {
    const [path] = req.url.split('?');
    const file = { '/harness.html': ['text/html; charset=utf-8', hostPage], '/host.js': ['text/javascript; charset=utf-8', hostScript], '/protocol.js': ['text/javascript; charset=utf-8', protocol], '/left.html': ['text/html; charset=utf-8', leftPage] }[path];
    if (!file) {
      res.writeHead(404);
      return res.end();
    }
    res.writeHead(200, { 'Content-Type': file[0], 'Cache-Control': 'no-store' });
    res.end(file[1]);
  });
  await new Promise((resolve) => harness.listen(0, '127.0.0.1', resolve));
  const host = 'http://127.0.0.1:' + harness.address().port;

  const model = [];
  const admin = 'plugin-ui-browser-admin-' + Date.now();
  app = await createApp({
    token: admin,
    dataDir: root,
    origins: host,
    aiConfig: {
      apiKey: 'synthetic-plugin-ui-key',
      model: 'synthetic-model',
      fetch: async (url, options) => {
        const text = JSON.parse(options.body).messages.at(-1).content;
        model.push(text);
        if (text.includes('失败')) return new Response('unavailable', { status: 500 });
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
  const api = 'http://127.0.0.1:' + app.server.address().port;
  const request = async (path, authorization, data, method = data ? 'POST' : 'GET') => {
    const response = await fetch(api + '/api' + path, {
      method,
      headers: {
        ...(authorization ? { Authorization: 'Bearer ' + authorization } : {}),
        ...(data ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(data ? { body: JSON.stringify(data) } : {}),
    });
    return { status: response.status, body: await response.json() };
  };
  const password = 'Plugin-UI-Browser-Password-2026!';
  const owner = (
    await request('/auth/bootstrap', admin, { username: 'owner', displayName: '管理员', password, adminToken: admin })
  ).body;
  const invite = (await request('/auth/invitations', owner.token, {})).body;
  const member = (
    await request('/auth/register', null, { username: 'member', displayName: '成员', password, invite: invite.code })
  ).body;
  const plugin = join(root, 'daily-brief.astral-plugin');
  await promisify(execFile)(process.execPath, ['scripts/pack-plugin.mjs', 'examples/plugins/daily-brief', plugin], {
    cwd: new URL('../..', import.meta.url).pathname,
  });
  const staged = await request(
    '/plugin-packages/imports',
    owner.token,
    { name: 'daily-brief.astral-plugin', data: (await readFile(plugin)).toString('base64') },
  );
  assert.equal(staged.status, 200, JSON.stringify(staged.body));
  assert.equal((await request('/plugin-packages/imports/' + staged.body.importId + '/confirm', owner.token, {})).status, 200);

  browser = await chromium.launch({
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true,
  });
  const context = await browser.newContext({ viewport: { width: 1100, height: 800 } });
  const page = await context.newPage();
  const requests = [];
  const consoleLines = [];
  const pageErrors = [];
  const state = new Map();
  page.on('request', (req) => {
    const entry = { url: req.url(), state: 'pending' };
    requests.push(entry);
    state.set(req, entry);
  });
  page.on('requestfinished', (req) => (state.get(req).state = 'finished'));
  page.on('requestfailed', (req) => (state.get(req).state = req.failure()?.errorText ?? 'failed'));
  page.on('console', (message) => consoleLines.push(message.text()));
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.goto(host + '/harness.html');
  const step = (name) => console.log('步骤  ' + name);
  step('宿主页面已打开');
  const open = () =>
    page.evaluate(
      ({ api, authorization }) => window.openPlugin({ api, authorization, id: 'daily-brief' }).catch(() => null),
      { api, authorization: member.token },
    );
  await open();
  step('已请求打开插件页面：' + JSON.stringify(await page.evaluate(() => [window.results.failure, window.results.opened?.entry])));
  await page.waitForFunction(() => window.results.loads >= 1, null, { timeout: 10000 });
  const frame = page.frames().find((item) => item.url().includes('/ui/s/'));
  check('插件页面从接口所在来源加载', !!frame, page.frames().map((item) => item.url()));
  await frame.waitForFunction(() => typeof window.astral?.call === 'function', null, { timeout: 5000 });
  const pageState = await frame.evaluate(() => ({
    mode: document.compatMode,
    title: document.title,
    sheets: [...document.styleSheets].map((sheet) => sheet.href?.split('/').pop()),
    radius: getComputedStyle(document.querySelector('.brief-input')).borderRadius,
    scripts: [...document.scripts].map((script) => script.src.split('/').pop()).filter(Boolean),
  }));
  check('页面保持标准模式，标题来自插件', pageState.mode === 'CSS1Compat' && pageState.title === '今日速览', pageState);
  check(
    '页面自己的样式和脚本都加载了',
    // The browser's own radius is 0: a larger one can only come from style.css.
    pageState.sheets.includes('style.css') &&
      pageState.scripts.includes('app.js') &&
      parseFloat(pageState.radius) > 0,
    pageState,
  );
  check(
    '桥接脚本由星屿自动注入',
    pageState.scripts.includes('$bridge.js') && pageState.scripts.indexOf('$bridge.js') < pageState.scripts.indexOf('app.js'),
    pageState,
  );
  step('页面脚本和样式已检查');
  const ready = await frame.evaluate(() => window.astral.ready);
  step('握手完成');
  check(
    '页面从宿主拿到插件信息和主题',
    ready.plugin?.id === 'daily-brief' && ready.theme === 'light' && ready.functions.map((fn) => fn.id).join() === 'tidy',
    ready,
  );

  const isolation = await frame.evaluate(async (api) => {
    const attempt = async (run) => {
      try {
        await run();
        return 'allowed';
      } catch (error) {
        return error.name;
      }
    };
    const out = {
      storage: await attempt(() => localStorage.length),
      cookie: await attempt(() => document.cookie),
      parent: await attempt(() => parent.document.title),
      fetch: await attempt(() => fetch(api + '/api/health')),
      external: await attempt(() => fetch('https://plugin-ui-check.invalid/pixel')),
      image: await attempt(
        () =>
          new Promise((resolve, reject) => {
            const image = new Image();
            image.onload = resolve;
            image.onerror = reject;
            image.src = 'https://plugin-ui-check.invalid/pixel.png';
            document.body.append(image);
          }),
      ),
    };
    document.querySelector('img')?.remove();
    return out;
  }, api);
  check(
    '页面读不到宿主的登录状态和内容，也不能发出请求',
    Object.values(isolation).every((value) => value !== 'allowed') && isolation.storage === 'SecurityError' && isolation.cookie === 'SecurityError' && isolation.parent === 'SecurityError',
    isolation,
  );
  await page.waitForTimeout(500);
  await page.waitForTimeout(300);
  const blocked = consoleLines.filter((line) => /Content Security Policy/.test(line));
  check(
    '联网请求被内容安全策略拦截并留下记录',
    blocked.some((line) => /connect-src/.test(line)) && blocked.some((line) => /img-src/.test(line)),
    blocked,
  );
  const outside = requests.filter((entry) => !/^http:\/\/127\.0\.0\.1:\d+\//.test(entry.url));
  check(
    '没有任何请求离开浏览器发往本机之外',
    outside.length > 0 &&
      outside.every((entry) => ['csp', 'net::ERR_BLOCKED_BY_CSP'].includes(entry.state)),
    outside,
  );

  await frame.fill('#notes', '周三评审新界面；周五前交季度小结；记得回复设计师。');
  await frame.click('#run');
  await frame.waitForFunction(() => document.querySelectorAll('#points li').length === 3, null, { timeout: 15000 });
  const points = await frame.evaluate(() => [...document.querySelectorAll('#points li')].map((li) => li.textContent));
  check(
    '页面调用功能后显示结果',
    points.join('|') === '周三评审新界面|周五前交季度小结|回复设计师',
    points,
  );
  const runs = await page.evaluate(() => window.results.runs);
  check('宿主以当前登录身份运行了这个功能', JSON.stringify(runs) === JSON.stringify([['tidy', { text: '周三评审新界面；周五前交季度小结；记得回复设计师。' }]]), runs);
  check('功能到达了合成模型', model.length === 1 && /周三评审/.test(model[0]), model);
  await page.screenshot({ path: join(output, 'plugin-page-desktop.png') });

  await frame.fill('#notes', '这次让模型失败');
  await frame.click('#run');
  await frame.waitForFunction(() => document.querySelector('#status').textContent.includes('不可用'), null, { timeout: 15000 });
  check('功能失败时页面显示错误信息', true);

  step('功能成功和失败两种结果已检查');
  const forged = await frame.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('宿主没有回复')), 5000);
        addEventListener('message', (event) => {
          if (event.data?.id !== 'forged') return;
          clearTimeout(timer);
          resolve(event.data);
        });
        // A page that holds the nonce of this page can ask, but only for its functions.
        const nonce = document.querySelector('script[data-astral]').dataset.astral;
        parent.postMessage({ astral: 1, nonce, kind: 'call', id: 'forged', fn: 'morning', input: {} }, '*');
        parent.postMessage({ astral: 1, nonce: 'not-the-nonce', kind: 'call', id: 'forged', fn: 'tidy', input: { text: '冒用' } }, '*');
      }),
  );
  check('页面不能运行没有对页面开放的功能', forged.ok === false && forged.error.status === 404, forged);
  await page.evaluate(() =>
    window.postMessage({ astral: 1, kind: 'call', id: 'self', fn: 'tidy', input: { text: '别处发来的' } }, '*'),
  );
  await page.waitForTimeout(300);
  check(
    '不是从插件页面发来的消息被忽略',
    (await page.evaluate(() => window.results.runs.length)) === 2,
  );

  await page.evaluate(() => window.setTheme('dark'));
  await frame.waitForFunction(() => document.documentElement.dataset.theme === 'dark', null, { timeout: 5000 });
  const dark = await frame.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await page.setViewportSize({ width: 375, height: 760 });
  await page.screenshot({ path: join(output, 'plugin-page-mobile-dark.png') });
  await page.evaluate(() => window.setTheme('light'));
  await frame.waitForFunction(() => document.documentElement.dataset.theme === 'light', null, { timeout: 5000 });
  const light = await frame.evaluate(() => ({ color: getComputedStyle(document.body).backgroundColor, width: document.documentElement.scrollWidth }));
  await page.screenshot({ path: join(output, 'plugin-page-mobile.png') });
  check(
    '页面跟随宿主切换深浅主题',
    dark !== light.color && light.color === 'rgb(255, 255, 255)',
    { dark, light },
  );
  check('375px 宽度下页面没有横向滚动', light.width <= 375 - 48, light);

  await frame.evaluate((url) => {
    location.href = url;
  }, host + '/left.html');
  await page.waitForFunction(() => window.results.left === true, null, { timeout: 10000 });
  const forgedPage = page.frames().find((item) => item.url().endsWith('/left.html'));
  await forgedPage.waitForFunction(() => typeof window.astral === 'undefined');
  await page.waitForTimeout(500);
  check(
    '页面跳到别的地址后，宿主不再替它运行功能',
    (await page.evaluate(() => window.results.runs.length)) === 2 &&
      (await page.textContent('#status')) === '插件页面离开了托管地址。',
  );

  step('主题、宽度和导航离开已检查');
  await page.evaluate((theme) => window.setTheme(theme), 'light');
  const disabled = (
    await request('/plugin-packages/daily-brief', owner.token, { enabled: false, revision: 1 }, 'PATCH')
  ).status;
  const refused = await open();
  const failure = await page.evaluate(() => window.results.failure);
  check('插件停用后不能再打开它的页面', disabled === 200 && refused === null && failure?.status === 404, failure);
  check('宿主页面没有脚本错误', pageErrors.length === 0, pageErrors);
} catch (error) {
  check('验收脚本完整运行', false, String(error.message).slice(0, 500));
} finally {
  await browser?.close();
  for (const server of [app?.server, harness])
    if (server) await new Promise((resolve) => server.close(resolve));
  await rm(root, { recursive: true, force: true });
}
clearTimeout(watchdog);
const failed = results.filter((item) => !item.ok).length;
console.log(JSON.stringify({ checks: results.length, failed, output }));
process.exit(failed || !results.length ? 1 : 0);

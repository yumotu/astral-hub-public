import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createPluginUIHost } from '../shared/plugin-ui-protocol.mjs';
import { pluginPagePolicy } from '../server/plugin-ui.mjs';
import { pluginApp as fixture, token } from './fixtures/plugin-app.mjs';
import { pluginFiles, pluginManifest } from './fixtures/plugin-zip.mjs';

const prefix = '/plugin-packages';
const pageManifest = {
  ...pluginManifest,
  id: 'page-plugin',
  permissions: {},
  ui: { entry: 'ui/index.html', title: '页面标题' },
  functions: [
    {
      ...pluginManifest.functions[0],
      expose: ['assistant', 'page'],
      input: {
        type: 'object',
        properties: { text: { type: 'string', minLength: 1, maxLength: 20 } },
        required: ['text'],
        additionalProperties: false,
      },
    },
  ],
};
const pageCode = `export const functions = { echo: { async execute(input, ctx) { return { text: input.text, account: ctx.account.id, origin: ctx.call.origin }; } } };`;
const pageHtml =
  '<!doctype html>\n<html lang="zh-CN">\n<head>\n<meta charset="utf-8">\n' +
  '<link rel="stylesheet" href="./style.css">\n</head>\n<body>\n<p>界面</p>\n' +
  '<script src="./app.js"></script>\n</body>\n</html>';
const pageFiles = [
  { name: 'ui/index.html', data: pageHtml },
  { name: 'ui/style.css', data: 'body { color: #123456; }' },
  { name: 'ui/app.js', data: 'document.body.dataset.loaded = "yes";' },
  { name: 'ui/logo.png', data: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]) },
];

async function pageFixture(t, extra = pageFiles) {
  const f = await fixture(t);
  const { importId } = (await f.upload(pluginFiles({ manifest: pageManifest, code: pageCode, extra }))).body;
  assert.equal((await f.confirm(importId)).status, 200);
  return {
    ...f,
    open: (id = 'page-plugin', authorization = f.member.token) =>
      f.request(`${prefix}/${id}/ui/session`, {}, authorization),
  };
}

test('a plugin page opens for signed-in accounts when the enabled plugin has one', async (t) => {
  const f = await fixture(t);
  const { importId } = (await f.upload(pluginFiles())).body;
  await f.confirm(importId);
  const open = (id, data = {}, authorization = f.member.token) =>
    f.request(`${prefix}/${id}/ui/session`, data, authorization);
  const refused = await open('test-plugin');
  assert.equal(refused.status, 404);
  assert.match(refused.body.error, /没有自带界面/);
  assert.equal((await open('missing-plugin')).status, 404);
  assert.equal((await open('test-plugin', {}, '')).status, 401);
  assert.equal((await open('test-plugin', {}, `Bearer ${token}`)).status, 403);
  const page = await pageFixture(t);
  assert.equal(
    (await page.request(`${prefix}/page-plugin/ui/session`, { extra: true }, page.member.token)).status,
    400,
  );
  assert.equal(
    (await page.request(`${prefix}/page-plugin/ui/session`, undefined, page.member.token)).status,
    405,
  );
  const opened = await page.open();
  assert.equal(opened.status, 200);
  assert.match(opened.body.path, /^\/api\/plugin-packages\/page-plugin\/ui\/s\/[A-Za-z0-9_-]{32}\/$/);
  assert.equal(opened.body.entry, 'ui/index.html');
  assert.equal(opened.body.title, '页面标题');
  assert.equal(opened.body.expiresAt - 1_700_000_000_000, 5 * 60000);
  assert.match(opened.body.nonce, /^[A-Za-z0-9_-]{16}$/);
  const again = await page.open();
  assert.notEqual(again.body.path, opened.body.path);
});

test('page files are served through a live session of the same plugin and cannot reach the network', async (t) => {
  const f = await pageFixture(t);
  const { importId } = (
    await f.upload(
      pluginFiles({
        manifest: { ...pageManifest, id: 'other-plugin', permissions: pluginManifest.permissions },
        code: pageCode,
        extra: pageFiles,
      }),
    )
  ).body;
  await f.confirm(importId);
  const { path, entry, nonce } = (await f.open()).body;
  const get = async (name, method = 'GET') => {
    const response = await f.raw(path + name, { method });
    return { ...response, type: response.headers.get('content-type') };
  };
  const page = await get(entry);
  assert.equal(page.status, 200);
  assert.equal(page.type, 'text/html; charset=utf-8');
  assert.equal(page.headers.get('content-security-policy'), pluginPagePolicy);
  assert.equal(page.headers.get('cache-control'), 'no-store');
  assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
  const tag = `<script src="${path}$bridge.js" data-astral="${nonce}"></script>`;
  assert.equal(page.text, pageHtml.replace('<head>', '<head>' + tag));
  const bridge = await get('$bridge.js');
  assert.equal(bridge.status, 200);
  assert.equal(bridge.type, 'text/javascript; charset=utf-8');
  assert.match(bridge.text, /window\.astral = \{/);
  assert.equal(bridge.headers.get('content-security-policy'), pluginPagePolicy);
  const shape = ({ status, type, text }) => ({ status, type, text });
  assert.deepEqual(
    [await get('ui/style.css'), await get('ui/app.js')].map(shape),
    [
      { status: 200, type: 'text/css; charset=utf-8', text: 'body { color: #123456; }' },
      { status: 200, type: 'text/javascript; charset=utf-8', text: 'document.body.dataset.loaded = "yes";' },
    ],
  );
  assert.equal((await get('ui/logo.png')).type, 'image/png');
  for (const name of ['index.mjs', 'manifest.json', 'ui/missing.css'])
    assert.equal((await get(name)).status, 404, name);
  assert.equal((await get('ui/%2e%2e/index.mjs')).status, 404);
  assert.equal((await get('ui/a%20b.css')).status, 400);
  assert.equal((await get(entry, 'POST')).status, 405);
  assert.equal((await f.raw(path.replace('page-plugin', 'other-plugin') + entry)).status, 410);
  assert.equal((await f.raw(path.replace(/(\/ui\/s\/)[^/]+/, `$1${'A'.repeat(32)}`) + entry)).status, 410);
  assert.equal((await get('ui/style.css')).status, 200);
});

test('a page session ends when the plugin is disabled, upgraded or replaced, or when it runs out', async (t) => {
  const f = await pageFixture(t);
  const expired = (await f.open()).body;
  f.advance(5 * 60000 + 1);
  const late = await f.raw(expired.path + expired.entry);
  assert.equal(late.status, 410);
  assert.match(JSON.parse(late.text).error, /失效/);
  f.advance(-5000);
  const capped = (await f.open()).body;
  for (let i = 0; i < 400; i++) assert.equal((await f.raw(capped.path + 'ui/style.css')).status, 200);
  assert.equal((await f.raw(capped.path + 'ui/style.css')).status, 410);
  const listed = (await f.list()).body.packages.find((item) => item.id === 'page-plugin');
  await f.change('page-plugin', { enabled: false, revision: listed.revision });
  assert.equal((await f.raw(capped.path + 'ui/style.css')).status, 410);
  assert.equal((await f.open()).status, 404);
  await f.change('page-plugin', { enabled: true, revision: listed.revision + 1 });
  const before = (await f.open()).body;
  f.advance(60000);
  const upgrade = (await f.upload(pluginFiles({
        manifest: { ...pageManifest, version: '1.1.0' },
        code: pageCode,
        extra: pageFiles,
      }))).body;
  await f.confirm(upgrade.importId);
  assert.equal((await f.raw(before.path + before.entry)).status, 410);
  const after = (await f.open()).body;
  assert.notEqual(after.path, before.path);
  assert.equal((await f.raw(after.path + after.entry)).status, 200);
});

test('page files changed after import are not served', async (t) => {
  const f = await pageFixture(t);
  const { path, entry } = (await f.open()).body;
  const pluginDir = join(f.dir, 'private/plugin-packages/page-plugin');
  await writeFile(join(pluginDir, (await readdir(pluginDir))[0], 'ui/style.css'), 'body { color: red; }');
  const refused = await f.raw(path + entry);
  assert.equal(refused.status, 410);
  assert.match(JSON.parse(refused.text).error, /不一致/);
  await f.reopen();
  assert.equal((await f.open()).status, 404);
});

test('the bridge script is injected into every plugin page without changing its document type', async (t) => {
  const shapes = [
    ['plain.html', '<p>没有 head</p>'],
    ['doctype.html', '<!doctype html>\n<p>只有文档类型</p>'],
    ['deep/page.html', '<html><head><title>标题</title></head><body></body></html>'],
    ['upper.HTML', '<HTML><HEAD></HEAD></HTML>'],
  ];
  const f = await pageFixture(t, [
    ...pageFiles,
    ...shapes.map(([name, data]) => ({ name: `ui/${name}`, data })),
  ]);
  const { path, nonce } = (await f.open()).body;
  const tag = `<script src="${path}$bridge.js" data-astral="${nonce}"></script>`;
  const expected = [
    tag + shapes[0][1],
    shapes[1][1].replace('<!doctype html>', '<!doctype html>' + tag),
    shapes[2][1].replace('<head>', '<head>' + tag),
    shapes[3][1].replace('<HEAD>', '<HEAD>' + tag),
  ];
  for (const [i, [name]] of shapes.entries()) {
    const page = await f.raw(path + 'ui/' + name);
    assert.equal(page.status, 200, name);
    assert.equal(page.text, expected[i], name);
  }
});

test('opening plugin pages is rate limited per account', async (t) => {
  const f = await pageFixture(t);
  for (let i = 0; i < 30; i++) assert.equal((await f.open()).status, 200);
  assert.equal((await f.open()).status, 429);
  f.advance(60000);
  assert.equal((await f.open()).status, 200);
});

function target() {
  const listeners = new Set();
  return {
    addEventListener(type, listener) {
      if (type === 'message') listeners.add(listener);
    },
    removeEventListener(type, listener) {
      if (type === 'message') listeners.delete(listener);
    },
    emit(source, data) {
      for (const listener of [...listeners]) listener({ source, data });
    },
  };
}

test('the host answers only its own plugin frame and runs only functions exposed to the page', async () => {
  const events = target();
  const sent = [];
  const window = { postMessage: (message, origin) => sent.push({ message, origin }) };
  const frame = { contentWindow: window };
  const other = { postMessage: () => assert.fail('nothing is sent to other windows') };
  const info = {
    plugin: { id: 'page-plugin', name: '页面插件', version: '1.0.0' },
    title: '页面标题',
    theme: 'dark',
    functions: [{ id: 'echo', description: '回显', input: pageManifest.functions[0].input }],
  };
  const runs = [];
  let clock = 0;
  const waiting = [];
  let slow = false;
  const host = createPluginUIHost({
    frame: () => frame,
    describe: () => info,
    nonce: 'nonce-of-this-page',
    target: events,
    now: () => clock,
    run: async (fn, input) => {
      runs.push([fn, input]);
      if (slow) await new Promise((resolve) => waiting.push(resolve));
      if (input.fail) throw Object.assign(new Error('插件运行超过 1 秒，已停止它的进程，结果未知。'), { status: 504 });
      return { text: input.text };
    },
  });
  const nonce = 'nonce-of-this-page';
  const call = (id, fn, input) => events.emit(window, { astral: 1, nonce, kind: 'call', id, fn, input });
  const last = () => sent.at(-1).message;

  events.emit(other, { astral: 1, nonce, kind: 'ready' });
  events.emit(window, { astral: 1, kind: 'ready' });
  events.emit(window, { astral: 1, nonce: 'another-page', kind: 'call', id: 1, fn: 'echo', input: {} });
  events.emit(window, { astral: 1, nonce, kind: 'unknown' });
  assert.deepEqual(sent, []);
  events.emit(window, { astral: 1, nonce, kind: 'ready' });
  assert.deepEqual(sent, [{ message: { astral: 1, kind: 'init', ...info }, origin: '*' }]);
  events.emit(other, { astral: 1, nonce, kind: 'call', id: 1, fn: 'echo', input: { text: 'x' } });
  events.emit(window, { astral: 1, nonce, kind: 'call', id: 1, fn: 'morning', input: {} });
  assert.deepEqual(last(), {
    astral: 1,
    kind: 'result',
    id: 1,
    ok: false,
    error: { message: '这个功能不存在，或者不能在插件页运行。', status: 404 },
  });
  call(2, 'echo', ['not', 'an', 'object']);
  assert.equal(last().error.status, 400);
  call(3, 'echo', { text: '你好' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(runs, [['echo', { text: '你好' }]]);
  assert.deepEqual(last(), { astral: 1, kind: 'result', id: 3, ok: true, result: { text: '你好' } });
  call(4, 'echo', { fail: true });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(last(), {
    astral: 1,
    kind: 'result',
    id: 4,
    ok: false,
    error: { message: '插件运行超过 1 秒，已停止它的进程，结果未知。', status: 504 },
  });
  for (const id of [null, { id: 1 }, 'x'.repeat(65)]) call(id, 'echo', { text: 'x' });
  assert.equal(runs.length, 2);

  slow = true;
  for (let id = 10; id < 14; id++) call(id, 'echo', { text: '慢' });
  call(10, 'echo', { text: '重复的编号' });
  call(14, 'echo', { text: '超出并发' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(runs.length, 6);
  assert.equal(last().id, 14);
  assert.equal(last().error.status, 429);
  for (const resolve of waiting.splice(0)) resolve();
  await new Promise((resolve) => setImmediate(resolve));
  slow = false;
  for (let i = 0; i < 56; i++) {
    call(20 + i, 'echo', { text: '计数' });
    await new Promise((resolve) => setImmediate(resolve));
  }
  call(99, 'echo', { text: '超出每分钟次数' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(last().id, 99);
  assert.equal(last().error.status, 429);
  clock = 60001;
  call(100, 'echo', { text: '新的一分钟' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(last().id, 100);
  assert.equal(last().ok, true);

  host.theme('light');
  assert.deepEqual(sent.at(-1), { message: { astral: 1, kind: 'theme', theme: 'light' }, origin: '*' });
  host.detach();
  sent.length = 0;
  events.emit(window, { astral: 1, kind: 'ready' });
  assert.deepEqual(sent, []);
});

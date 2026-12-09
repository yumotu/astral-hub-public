import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile as execFileAsync } from 'node:child_process';
import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { password, pluginApp as fixture, token } from './fixtures/plugin-app.mjs';
import { makeZip, pluginCode, pluginFiles, pluginManifest } from './fixtures/plugin-zip.mjs';

const prefix = '/plugin-packages';
const execFile = promisify(execFileAsync);
const root = new URL('..', import.meta.url).pathname;

test('only administrators manage plugin packages; other accounts and device tokens are refused', async (t) => {
  const f = await fixture(t);
  assert.equal((await f.request(prefix, undefined, '')).status, 401);
  assert.equal((await f.request(prefix)).status, 403);
  const denied = await f.upload(pluginFiles(), f.member.token);
  assert.equal(denied.status, 403);
  assert.match(denied.body.error, /管理员/);
  assert.equal((await f.change('test-plugin', { enabled: false, revision: 1 }, f.member.token)).status, 403);
  assert.equal((await f.change('test-plugin', { revision: 1 }, f.member.token, 'DELETE')).status, 403);
  assert.equal((await f.list(f.member.token)).body.packages.length, 0);
});

test('an upload is only staged until the same login confirms it, then lands privately on disk', async (t) => {
  const f = await fixture(t);
  const staged = await f.upload(pluginFiles({ extra: [{ name: 'ui/index.html', data: '<p>界面</p>' }] }));
  assert.equal(staged.status, 200);
  const preview = staged.body;
  assert.equal(preview.package.id, 'test-plugin');
  assert.equal(preview.upgrade, null);
  assert.deepEqual(preview.files.map((file) => file.path), ['index.mjs', 'manifest.json', 'ui/index.html']);
  assert.equal(preview.permissions[0].key, 'functions');
  assert.deepEqual(
    preview.permissions[0].functions.map((item) => [item.name, item.known, item.confirmation]),
    [['agenda.list', true, false]],
  );
  assert.match(preview.permissions[0].functions[0].description, /日程/);
  assert.deepEqual(
    preview.functions.map((item) => [item.name, item.expose, item.confirmation]),
    [['plugin.test-plugin.echo', ['assistant'], 'none']],
  );
  assert.equal((await f.list()).body.packages.length, 0);
  assert.equal((await f.request(`${prefix}/imports/${preview.importId}`, undefined, f.owner.token)).status, 200);
  const otherLogin = (await f.request('/auth/login', { username: 'owner', password })).body;
  assert.equal((await f.request(`${prefix}/imports/${preview.importId}`, undefined, otherLogin.token)).status, 404);
  assert.equal((await f.confirm(preview.importId, otherLogin.token)).status, 404);
  assert.equal((await f.confirm(preview.importId, f.member.token)).status, 403);
  assert.equal((await f.list()).body.packages.length, 0);
  const duplicate = (await f.upload(pluginFiles())).body;
  const done = await f.confirm(preview.importId);
  assert.equal(done.status, 200);
  assert.equal(done.body.package.enabled, true);
  assert.equal(done.body.package.state, 'ok');
  assert.equal(done.body.package.revision, 1);
  assert.equal((await f.confirm(preview.importId)).status, 404);
  const stale = await f.confirm(duplicate.importId);
  assert.equal(stale.status, 409);
  assert.match(stale.body.error, /更高的版本号/);
  assert.equal((await readdir(join(f.dir, 'private/plugin-packages/test-plugin'))).length, 1);
  const member = (await f.list(f.member.token)).body.packages;
  assert.equal(member.length, 1);
  assert.equal(member[0].sha256, undefined);
  assert.equal(member[0].importedBy, undefined);
  assert.equal((await f.list()).body.packages[0].sha256.length, 64);
  const pluginDir = join(f.dir, 'private/plugin-packages/test-plugin');
  const [version] = await readdir(pluginDir);
  assert.match(version, /^v1\.0\.0-[0-9a-f]{12}$/);
  assert.deepEqual((await readdir(join(pluginDir, version))).sort(), ['index.mjs', 'manifest.json', 'ui']);
  assert.equal((await stat(join(pluginDir, version, 'index.mjs'))).mode & 0o777, 0o600);
});

test('functions exposed to the page run for any signed-in account until the package is disabled', async (t) => {
  const f = await fixture(t);
  const code = `export const functions = { shout: { async execute(input, ctx) { return { text: input.text.toUpperCase(), account: ctx.account.id, origin: ctx.call.origin }; } } };`;
  const manifest = {
    ...pluginManifest,
    permissions: {},
    functions: [
      {
        id: 'shout',
        description: '转为大写。',
        expose: ['assistant', 'page'],
        input: {
          type: 'object',
          properties: { text: { type: 'string', minLength: 1, maxLength: 20 } },
          required: ['text'],
          additionalProperties: false,
        },
      },
      pluginManifest.functions[0],
    ],
  };
  const { importId } = (await f.upload(pluginFiles({ manifest, code }))).body;
  const imported = (await f.confirm(importId)).body.package;
  assert.equal(imported.runtime.state, 'stopped');
  const run = (data, authorization = f.member.token) =>
    f.request(`${prefix}/test-plugin/functions/shout/run`, data, authorization);
  const ok = await run({ input: { text: 'hello' } });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body.result, { text: 'HELLO', account: f.member.user.id, origin: 'page' });
  assert.equal((await run({ input: { text: '' } })).status, 400);
  assert.equal((await run({ input: { text: 'x' }, extra: true })).status, 400);
  assert.equal((await f.request(`${prefix}/test-plugin/functions/shout/run`, {}, f.member.token)).status, 400);
  assert.equal((await run({ input: { text: 'x' } }, `Bearer ${token}`)).status, 403);
  assert.equal((await run({ input: { text: 'x' } }, '')).status, 401);
  const assistantOnly = await f.request(`${prefix}/test-plugin/functions/echo/run`, { input: { text: 'x' } }, f.member.token);
  assert.equal(assistantOnly.status, 404);
  assert.equal((await f.list()).body.packages[0].runtime.state, 'ready');
  assert.equal((await f.list(f.member.token)).body.packages[0].runtime, undefined);
  await f.change('test-plugin', { enabled: false, revision: imported.revision });
  assert.equal((await run({ input: { text: 'x' } })).status, 404);
  for (let i = 0; i < 100 && (await f.list()).body.packages[0].runtime.state !== 'stopped'; i++)
    await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal((await f.list()).body.packages[0].runtime.state, 'stopped');
});

test('the example plugin runs from the page through the real model path', async (t) => {
  const model = [];
  const f = await fixture(t, {
    aiConfig: {
      apiKey: 'mock-plugin-key',
      model: 'test-model',
      fetch: async (url, options) => {
        model.push(JSON.parse(options.body));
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
  const output = join(f.dir, 'daily-brief.astral-plugin');
  await execFile(process.execPath, ['scripts/pack-plugin.mjs', 'examples/plugins/daily-brief', output], {
    cwd: root,
  });
  const staged = await f.request(`${prefix}/imports`, {
    name: 'daily-brief.astral-plugin',
    data: (await readFile(output)).toString('base64'),
  }, f.owner.token);
  assert.equal(staged.status, 200);
  assert.equal((await f.confirm(staged.body.importId)).status, 200);
  const run = (fn, input) =>
    f.request(`${prefix}/daily-brief/functions/${fn}/run`, { input }, f.member.token);
  const tidy = await run('tidy', { text: '周三评审新界面；周五前交季度小结；记得回复设计师。' });
  assert.equal(tidy.status, 200);
  assert.deepEqual(tidy.body.result, { text: '周三评审新界面\n周五前交季度小结\n回复设计师' });
  assert.equal(model.length, 1);
  assert.equal(model[0].model, 'test-model');
  assert.deepEqual(
    model[0].messages.map((message) => message.role),
    ['system', 'user'],
  );
  assert.match(model[0].messages[1].content, /周三评审/);
  assert.equal((await run('morning', {})).status, 404);
  const page = await f.request(`${prefix}/daily-brief/ui/session`, {}, f.member.token);
  assert.equal(page.status, 200);
  assert.equal(page.body.entry, 'ui/index.html');
  assert.equal(page.body.title, '今日速览');
});

test('invalid packages are refused with a reason and leave nothing registered', async (t) => {
  const f = await fixture(t);
  const refused = async (response, pattern, status = 400) => {
    assert.equal(response.status, status);
    assert.match(response.body.error, pattern);
  };
  const send = (data) => f.request(`${prefix}/imports`, { name: 'x.astral-plugin', data }, f.owner.token);
  const malformed = await send('not base64!');
  assert.equal(malformed.status, 400);
  assert.match(malformed.body.details.join(), /Base64/);
  await refused(await send(Buffer.from('hello').toString('base64')), /不是有效/);
  await refused(
    await f.request(`${prefix}/imports`, { name: 'x.astral-plugin', data: 'AAAA', extra: true }, f.owner.token),
    /输入格式不正确/,
  );
  await refused(await f.upload([{ name: 'manifest.json', data: JSON.stringify(pluginManifest) }]), /入口文件不存在/);
  await refused(
    await f.upload(pluginFiles({ extra: [{ name: '../escape.json', data: '{}' }] })),
    /不允许的文件路径/,
  );
  await refused(await f.upload(pluginFiles({ code: pluginCode + 'ctx.ai.complete({})' })), /没有在 permissions 中声明/);
  await refused(
    await f.upload(pluginFiles({ manifest: { ...pluginManifest, permissions: { functions: ['nope.fn'] } } })),
    /不存在的功能/,
  );
  await refused(
    await f.upload(pluginFiles({ manifest: { ...pluginManifest, engines: { astral: '>=99.0.0' } } })),
    /要求星屿版本/,
  );
  assert.equal((await f.list()).body.packages.length, 0);
  assert.deepEqual(await readdir(join(f.dir, 'private/plugin-packages')), []);
});

test('previews expire after five minutes without registering anything', async (t) => {
  const f = await fixture(t);
  const { importId } = (await f.upload(pluginFiles())).body;
  f.advance(5 * 60000 + 1);
  const expired = await f.confirm(importId);
  assert.equal(expired.status, 409);
  assert.match(expired.body.error, /过期/);
  assert.equal((await f.list()).body.packages.length, 0);
  const discarded = (await f.upload(pluginFiles())).body;
  assert.equal((await f.change(`imports/${discarded.importId}`, {}, f.owner.token, 'DELETE')).status, 200);
  assert.equal((await f.confirm(discarded.importId)).status, 404);
});

test('a package is upgraded only by a higher version, keeps its state and lists new permissions', async (t) => {
  const f = await fixture(t);
  const pageEcho = pluginFiles({
    manifest: { ...pluginManifest, functions: [{ ...pluginManifest.functions[0], expose: ['assistant', 'page'] }] },
    code: 'export const functions = { echo: { async execute(input) { return input; } } };',
  });
  const first = (await f.upload(pageEcho)).body;
  const registered = (await f.confirm(first.importId)).body.package;
  assert.equal(
    (await f.request('/plugin-packages/test-plugin/functions/echo/run', { input: { text: 'hi' } }, f.member.token)).status,
    200,
  );
  assert.equal((await f.list()).body.packages[0].runtime.state, 'ready');
  assert.equal((await f.change('test-plugin', { enabled: false, revision: registered.revision })).body.package.enabled, false);
  f.advance(60000);
  const same = await f.upload(pluginFiles());
  assert.equal(same.status, 409);
  assert.match(same.body.error, /更高的版本号/);
  assert.equal((await f.upload(pluginFiles({ manifest: { ...pluginManifest, version: '0.9.0' } }))).status, 409);
  const next = pluginFiles({
    manifest: { ...pluginManifest, version: '1.1.0', permissions: { ...pluginManifest.permissions, storage: true } },
    code: pluginCode.replace('return input;', 'await ctx.storage.set("last", input);\n      return input;'),
  });
  const preview = (await f.upload(next)).body;
  assert.deepEqual(preview.upgrade, { from: '1.0.0', enabled: false });
  assert.match(preview.warnings[0], /新增了这些权限.*保存数据/);
  const upgraded = (await f.confirm(preview.importId)).body.package;
  assert.equal(upgraded.version, '1.1.0');
  assert.equal(upgraded.enabled, false);
  assert.equal(upgraded.revision, registered.revision + 2);
  // Replacing the package stops its process; that is not an error of the plugin.
  assert.equal(upgraded.runtime.state, 'stopped');
  assert.equal(upgraded.runtime.error, null);
  const versions = await readdir(join(f.dir, 'private/plugin-packages/test-plugin'));
  assert.equal(versions.length, 1);
  assert.match(versions[0], /^v1\.1\.0-/);
});

test('enabling, disabling and uninstalling need the current revision and remove the package files', async (t) => {
  const f = await fixture(t);
  const { importId } = (await f.upload(pluginFiles())).body;
  const registered = (await f.confirm(importId)).body.package;
  assert.equal((await f.change('test-plugin', { enabled: false, revision: 99 })).status, 409);
  assert.equal((await f.change('test-plugin', { enabled: false, revision: registered.revision })).body.package.enabled, false);
  assert.equal((await f.list(f.member.token)).body.packages[0].enabled, false);
  const enabled = (await f.change('test-plugin', { enabled: true, revision: registered.revision + 1 })).body.package;
  assert.equal(enabled.enabled, true);
  assert.equal((await f.change('test-plugin', { revision: 99 }, f.owner.token, 'DELETE')).status, 409);
  assert.equal((await f.change('missing-plugin', { revision: 1 }, f.owner.token, 'DELETE')).status, 404);
  assert.equal((await f.change('test-plugin', { revision: enabled.revision }, f.owner.token, 'DELETE')).body.ok, true);
  await assert.rejects(stat(join(f.dir, 'private/plugin-packages/test-plugin')), { code: 'ENOENT' });
  assert.equal((await f.list()).body.packages.length, 0);
  assert.equal((await f.change('test-plugin', { enabled: true, revision: 1 })).status, 404);
  const again = (await f.upload(pluginFiles())).body;
  assert.equal((await f.confirm(again.importId)).body.package.version, '1.0.0');
});

test('package files changed after import stop the plugin until it is imported again', async (t) => {
  const f = await fixture(t);
  const { importId } = (await f.upload(pluginFiles())).body;
  const registered = (await f.confirm(importId)).body.package;
  await f.change('test-plugin', { enabled: false, revision: registered.revision });
  const pluginDir = join(f.dir, 'private/plugin-packages/test-plugin');
  await writeFile(join(pluginDir, (await readdir(pluginDir))[0], 'index.mjs'), 'export const functions = {};');
  await f.reopen();
  const listed = (await f.list()).body.packages[0];
  assert.equal(listed.state, 'integrity');
  assert.match(listed.error, /不一致/);
  const blocked = await f.change('test-plugin', { enabled: true, revision: listed.revision });
  assert.equal(blocked.status, 409);
  assert.match(blocked.body.error, /校验没有通过/);
  const fixed = (await f.upload(pluginFiles({ manifest: { ...pluginManifest, version: '1.0.1' } }))).body;
  const repaired = (await f.confirm(fixed.importId)).body.package;
  assert.equal(repaired.state, 'ok');
  assert.equal(repaired.error, undefined);
});

test('uploads are rate limited per account and oversized content is refused', async (t) => {
  const f = await fixture(t);
  const junk = { name: 'x.astral-plugin', data: Buffer.from('junk').toString('base64') };
  const send = (data) => f.request(`${prefix}/imports`, { ...junk, data }, f.owner.token);
  for (let i = 0; i < 10; i++) assert.equal((await send(junk.data)).status, 400);
  assert.equal((await send(junk.data)).status, 429);
  f.advance(60000);
  assert.equal((await send(junk.data)).status, 400);
  assert.equal((await send('AAAA'.repeat(600000))).status, 413);
  const oversized = makeZip([{ name: 'manifest.json', data: new Uint8Array(1100000) }]);
  const decoded = await send(Buffer.from(oversized).toString('base64'));
  assert.equal(decoded.status, 413);
  assert.match(decoded.body.error, /1 MiB/);
});

test('no more than thirty packages can be registered', async (t) => {
  const f = await fixture(t);
  for (let i = 0; i < 30; i++) {
    if (i % 4 === 0) f.advance(60000);
    const manifest = { ...pluginManifest, id: `plugin-${String(i).padStart(3, '0')}` };
    const { importId } = (await f.upload(pluginFiles({ manifest }))).body;
    assert.equal((await f.confirm(importId)).status, 200);
  }
  const extra = await f.upload(pluginFiles({ manifest: { ...pluginManifest, id: 'plugin-030' } }));
  assert.equal(extra.status, 409);
  assert.match(extra.body.error, /不能超过 30 个/);
  assert.equal((await f.list()).body.packages.length, 30);
});

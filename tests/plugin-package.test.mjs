import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import {
  compareVersions,
  hostVersionSatisfies,
  jsonSchemaToZod,
  parsePluginManifest,
  permissionSummary,
  pluginFunctionName,
  scanPluginPermissions,
  pluginPackageLimits,
  validatePluginEntries,
} from '../shared/plugin-package.mjs';
import { preparePluginPackage, readPluginTree, treeHash, writePluginTree } from '../server/plugin-package-files.mjs';
import { readPluginZip } from '../server/plugin-zip.mjs';
import example from '../examples/plugins/daily-brief/manifest.json' with { type: 'json' };
import { makeZip, pluginCode, pluginFiles, pluginManifest } from './fixtures/plugin-zip.mjs';

const fn = pluginManifest.functions[0];
const describeFunction = (name) =>
  name === 'agenda.list' ? { description: '读取日程', confirmation: false } : null;
const prepare = (files, options = { hostVersion: '0.10.0', describeFunction }) =>
  preparePluginPackage(makeZip(files), options);

test('plugin manifests are strict and refuse reserved ids, unsafe declarations and invalid inputs', () => {
  assert.deepEqual(parsePluginManifest(pluginManifest), {
    ...pluginManifest,
    functions: [{ ...fn, confirmation: 'none', timeoutSeconds: 60 }],
  });
  assert.equal(parsePluginManifest(example).id, 'daily-brief');
  const invalid = (patch, pattern) =>
    assert.throws(() => parsePluginManifest({ ...pluginManifest, ...patch }), pattern);
  invalid({ extra: true }, /清单不正确/);
  invalid({ id: 'tarot' }, /保留/);
  invalid({ id: 'astral-tools' }, /保留/);
  invalid({ id: 'Bad_Id' }, /清单不正确/);
  invalid({ version: '1.0' }, /清单不正确/);
  invalid({ manifestVersion: 2 }, /清单不正确/);
  invalid({ entry: 'ui/index.mjs' }, /清单不正确/);
  invalid({ entry: '../index.mjs' }, /清单不正确/);
  invalid({ ui: { entry: 'index.html', title: '界面' } }, /清单不正确/);
  invalid({ ui: { entry: 'ui/../index.html', title: '界面' } }, /清单不正确/);
  invalid({ permissions: { shell: true } }, /清单不正确/);
  invalid({ permissions: { ai: { calls: 11 } } }, /清单不正确/);
  invalid({ permissions: { network: ['127.0.0.1'] } }, /清单不正确/);
  invalid({ permissions: { network: ['localhost'] } }, /清单不正确/);
  invalid({ permissions: { network: ['*.example.com'] } }, /清单不正确/);
  invalid({ permissions: { functions: ['plugin.other.fn'] } }, /其他插件/);
  invalid({ permissions: { functions: ['agenda.list', 'agenda.list'] } }, /不能重复/);
  invalid({ functions: [] }, /清单不正确/);
  invalid({ functions: [{ ...fn, id: 'echo' }, { ...fn, id: 'echo' }] }, /不能重复/);
  invalid({ functions: [{ ...fn, expose: ['page'], confirmation: 'required' }] }, /不能同时/);
  invalid({ functions: [{ ...fn, expose: ['page', 'page'] }] }, /不能重复/);
  invalid(
    { id: 'p'.repeat(40), functions: [{ ...fn, id: 'f'.repeat(40) }] },
    /完整名称/,
  );
});

test('function inputs accept only the documented JSON Schema subset and become strict Zod schemas', () => {
  const object = (properties, required) => ({ type: 'object', properties, required, additionalProperties: false });
  const input = object(
    {
      a: { type: 'string', enum: ['x', 'y'] },
      b: { type: 'integer', minimum: 1, maximum: 5 },
      c: { type: 'boolean' },
      d: { type: 'array', items: { type: 'number', maximum: 10 }, maxItems: 3 },
      e: object({ f: { type: 'string', minLength: 2 } }, ['f']),
    },
    ['a'],
  );
  const schema = jsonSchemaToZod(parsePluginManifest({ ...pluginManifest, functions: [{ ...fn, input }] }).functions[0].input);
  const valid = { a: 'x', b: 3, c: true, d: [1.5], e: { f: 'ok' } };
  assert.deepEqual(schema.parse(valid), valid);
  for (const bad of [
    {},
    { a: 'x', z: 1 },
    { a: 'z' },
    { a: 'x', b: 2.5 },
    { a: 'x', b: 9 },
    { a: 'x', d: [11] },
    { a: 'x', d: [1, 2, 3, 4] },
    { a: 'x', e: { f: 'o' } },
    { a: 'x', e: {} },
  ])
    assert.equal(schema.safeParse(bad).success, false, JSON.stringify(bad));
  const inputOf = (value) => parsePluginManifest({ ...pluginManifest, functions: [{ ...fn, input: value }] });
  const refused = (value, pattern) => assert.throws(() => inputOf(value), pattern);
  refused({ type: 'string' }, /清单不正确/);
  refused(object({ a: { type: 'string', pattern: '^a' } }), /清单不正确/);
  refused(object({ a: { type: 'string', format: 'email' } }), /清单不正确/);
  refused(object({ a: { type: 'array', items: object({}) } }), /清单不正确/);
  refused(object({ a: { type: 'array', items: { type: 'string' } } }), /清单不正确/);
  refused({ type: 'object', properties: { a: { type: 'string' } }, additionalProperties: true }, /清单不正确/);
  refused(object({ 'bad-name': { type: 'string' } }), /字段名/);
  refused(object(Object.fromEntries([['constructor', { type: 'string' }]])), /保留的字段名/);
  refused(object(JSON.parse('{"__proto__":{"type":"string"}}')), /保留的字段名/);
  refused(object({ a: object({ b: object({ c: object({ d: object({}) }) }) }) }), /嵌套/);
  refused(object({}, ['missing']), /不存在/);
  refused(object({ a: { type: 'string', minLength: 5, maxLength: 2 } }), /minLength/);
  refused(object({ a: { type: 'number', minimum: 5, maximum: 2 } }), /minimum/);
  refused(object({ a: { type: 'array', items: { type: 'string', enum: ['x', 'x'] } } }), /候选项/);
  assert.deepEqual(jsonSchemaToZod(object({}, undefined)).parse({}), {});
});

test('package versions are compared numerically and host requirements accept newer hosts', () => {
  assert.equal(compareVersions('1.2.3', '1.10.0'), -1);
  assert.equal(compareVersions('2.0.0', '1.99.99'), 1);
  assert.equal(compareVersions('1.0.0', '1.0.0'), 0);
  assert.equal(hostVersionSatisfies('>=0.10.0', '0.10.0'), true);
  assert.equal(hostVersionSatisfies('>=0.11.0', '0.10.9'), false);
  assert.equal(hostVersionSatisfies('>=0.10.0', '1.0.0'), true);
  assert.equal(pluginFunctionName('daily-brief', 'morning'), 'plugin.daily-brief.morning');
});

test('the permission scan reports host usage the manifest does not declare and skips bundled dependencies', () => {
  const uses = 'await ctx.ai.complete({}); await ctx.functions.invoke("agenda.list", {}); await ctx.storage.set("k", 1);';
  assert.deepEqual(scanPluginPermissions([uses]).map((item) => item.key), ['ai', 'functions', 'storage']);
  assert.deepEqual(scanPluginPermissions([uses], { ai: { calls: 1 }, functions: ['agenda.list'], storage: true }), []);
  assert.deepEqual(scanPluginPermissions(['const run = ctx.ai.complete; run({})']), []);
  const bundled = pluginFiles({
    extra: [{ name: 'node_modules/dep/index.js', data: 'ctx.ai.complete({})' }],
  });
  assert.equal(prepare(bundled).manifest.id, 'test-plugin');
  assert.throws(
    () => prepare(pluginFiles({ extra: [{ name: 'helper.js', data: 'ctx.ai.complete({})' }] })),
    /没有在 permissions 中声明.*调用模型/,
  );
  const summary = permissionSummary(example, describeFunction);
  assert.deepEqual(
    summary.map((item) => [item.key, item.risk]),
    [['ai', 'medium'], ['functions', 'medium']],
  );
  assert.deepEqual(summary[1].functions, [
    { name: 'agenda.list', known: true, description: '读取日程', confirmation: false },
    { name: 'briefing.read', known: false, description: '星屿里没有这个功能', confirmation: false },
  ]);
  assert.equal(
    permissionSummary({ permissions: { storage: true, network: ['api.example.com'] } }).map((item) => item.key).join(),
    'storage,network',
  );
});

test('a refused manifest says in Chinese which field is wrong', () => {
  const message = (patch) => {
    try {
      parsePluginManifest({ ...pluginManifest, ...patch });
    } catch (error) {
      return error.message;
    }
    throw new Error('这份清单被接受了：' + JSON.stringify(patch));
  };
  const cases = [
    [{ version: undefined }, /「version」应该是字符串/],
    [{ version: '1.0' }, /版本号应为/],
    [{ extra: true }, /清单里有不允许的字段：extra/],
    [{ functions: [] }, /「functions」至少要有 1 项/],
    [{ functions: [{ ...fn, expose: ['everywhere'] }] }, /「functions\.0\.expose\.0」只能是「assistant」「page」之一/],
    [{ permissions: { ai: { calls: 11 } } }, /「permissions\.ai\.calls」不能大于 10/],
    [
      {
        functions: [
          { ...fn, input: { type: 'object', properties: { text: 5 }, required: [], additionalProperties: false } },
        ],
      },
      /「functions\.0\.input\.properties\.text」应该是对象/,
    ],
  ];
  for (const [patch, expected] of cases) {
    assert.match(message(patch), expected);
    // The schema library words its own findings in English; none may reach an administrator.
    assert.doesNotMatch(message(patch), /Invalid|Unrecognized|Too (small|big)|expected/);
  }
});

test('zip entries are checked against untrusted declarations before anything is decompressed', () => {
  const entry = (name, patch = {}) => ({
    name,
    flags: 0,
    method: 8,
    compressedSize: 10,
    size: 10,
    attrs: (0o100644 << 16) >>> 0,
    ...patch,
  });
  const valid = () => [entry('manifest.json'), entry('index.mjs')];
  assert.deepEqual(validatePluginEntries([...valid(), entry('ui/')]).map((item) => item.name), [
    'manifest.json',
    'index.mjs',
  ]);
  const refused = (entries, pattern) => assert.throws(() => validatePluginEntries(entries), pattern);
  for (const name of ['../escape.json', '/etc/passwd.json', 'a\\b.json', 'a//b.json', 'a/.hidden.json', 'a./b.json'])
    refused([...valid(), entry(name)], /不允许的文件路径/);
  for (const name of ['run.node', 'mod.wasm', 'page.html', 'logo.svg', 'app.sh', 'index.ts'])
    refused([...valid(), entry(name)], /不允许的文件类型/);
  refused([...valid(), entry('index.mjs')], /重复/);
  refused([...valid(), entry('extra.mjs', { flags: 1 })], /加密/);
  refused([...valid(), entry('extra.mjs', { method: 14 })], /压缩方式/);
  refused([...valid(), entry('extra.mjs', { attrs: (0o120000 << 16) >>> 0 })], /链接或特殊文件/);
  refused([...valid(), entry('extra.mjs', { attrs: (0o100755 << 16) >>> 0 })], /可执行文件/);
  refused([...valid(), entry('extra.mjs', { size: pluginPackageLimits.fileBytes + 1 })], /过大/);
  refused([...valid(), entry('extra.mjs', { size: 200000, compressedSize: 1 })], /压缩比/);
  refused(
    [...valid(), ...Array.from({ length: 5 }, (_, i) => entry(`big${i}.json`, { size: 1024 * 1024, compressedSize: 1024 * 1024 }))],
    /不能超过 4 MiB/,
  );
  refused(
    [entry('manifest.json'), ...Array.from({ length: pluginPackageLimits.uiEntries + 1 }, (_, i) => entry(`ui/${i}.css`))],
    /界面文件不能超过/,
  );
  refused(
    [...valid(), ...Array.from({ length: 3 }, (_, i) => entry(`ui/${i}.png`, { size: 900000, compressedSize: 900000 }))],
    /2 MiB/,
  );
  refused(Array.from({ length: pluginPackageLimits.entries + 1 }, (_, i) => entry(`f${i}.json`)), /不能超过 200 个/);
  refused([entry('index.mjs')], /缺少 manifest.json/);
  assert.equal(validatePluginEntries([...valid(), entry('ui/index.html'), entry('ui/app.js'), entry('ui/data.json')]).length, 5);
});

test('archives are read only after their entries pass, and damaged archives are refused', () => {
  const files = readPluginZip(
    Buffer.from(
      makeZip(
        pluginFiles({
          extra: [
            { name: 'ui/index.html', data: '<p>界面</p>' },
            { name: 'ui/app.js', data: 'console.log(1)' },
            { name: 'node_modules/dep/index.js', data: 'module.exports = 1' },
          ],
        }),
      ),
    ),
  );
  assert.deepEqual(
    files.map((file) => file.path),
    ['manifest.json', 'index.mjs', 'ui/index.html', 'ui/app.js', 'node_modules/dep/index.js'],
  );
  assert.equal(files[1].data.toString(), pluginCode);
  const refused = (bytes, pattern) => assert.throws(() => readPluginZip(bytes), pattern);
  refused(new Uint8Array([1, 2, 3, 4]), /不是有效/);
  refused(makeZip([{ name: 'only.txt', data: 'x' }]), /缺少 manifest.json/);
  refused(makeZip([{ name: 'manifest.json', data: '{}' }, { name: '../index.mjs', data: 'x' }]), /不允许的文件路径/);
  refused(makeZip([{ name: 'manifest.json', data: '{}', size: 40 }]), /解压失败|目录记录不一致/);
  const truncated = makeZip(pluginFiles());
  refused(truncated.slice(0, truncated.length - 8), /不是有效/);
});

test('packages are prepared from a validated archive with a stable integrity hash', () => {
  const bytes = makeZip(pluginFiles());
  const prepared = preparePluginPackage(bytes, { hostVersion: '0.10.0', describeFunction });
  assert.equal(prepared.manifest.id, 'test-plugin');
  assert.deepEqual(prepared.permissions.map((item) => [item.key, item.risk]), [['functions', 'medium']]);
  assert.equal(prepared.integrity, treeHash(prepared.files));
  assert.equal(prepared.integrity.length, 64);
  assert.equal(prepared.sha256.length, 64);
  const reordered = preparePluginPackage(makeZip([...pluginFiles()].reverse()), {});
  assert.equal(reordered.integrity, prepared.integrity);
  assert.notEqual(reordered.sha256, prepared.sha256);
  const packed = zipSync(
    { 'manifest.json': strToU8(JSON.stringify(pluginManifest)), 'index.mjs': strToU8(pluginCode) },
    { level: 9, mtime: new Date(2020, 0, 1), os: 3, attrs: 0o100644 << 16 },
  );
  assert.equal(preparePluginPackage(packed).integrity, prepared.integrity);
});

test('preparation refuses packages whose manifest, entry, host version or permissions do not hold', () => {
  const refused = (files, pattern, options = { hostVersion: '0.10.0', describeFunction }) =>
    assert.throws(() => preparePluginPackage(makeZip(files), options), pattern);
  refused([{ name: 'manifest.json', data: JSON.stringify(pluginManifest) }], /入口文件不存在/);
  refused(
    pluginFiles({ extra: [{ name: 'ui/index.html', data: '<p></p>' }], manifest: { ...pluginManifest, ui: { entry: 'ui/missing.html', title: '界面' } } }),
    /界面入口不存在/,
  );
  refused(pluginFiles({ manifest: { ...pluginManifest, engines: { astral: '>=99.0.0' } } }), /要求星屿版本/);
  assert.equal(prepare(pluginFiles({ manifest: { ...pluginManifest, engines: { astral: '>=0.10.0' } } })).manifest.version, '1.0.0');
  refused(
    pluginFiles({ manifest: { ...pluginManifest, permissions: { functions: ['nope.fn'] } }, code: 'ctx.functions.invoke("nope.fn", {})' }),
    /不存在的功能/,
  );
  refused([{ name: 'manifest.json', data: '{not json' }], /不是有效的 JSON/);
  refused([{ name: 'manifest.json', data: '[]' }], /清单不正确/);
  refused(
    [{ name: 'manifest.json', data: JSON.stringify(pluginManifest).padEnd(70000, ' ') }],
    /64 KiB/,
  );
  const bom = '﻿' + JSON.stringify(pluginManifest);
  assert.equal(
    prepare([{ name: 'manifest.json', data: bom }, { name: 'index.mjs', data: pluginCode }]).manifest.id,
    'test-plugin',
  );
  const large = new Uint8Array(pluginPackageLimits.compressedBytes + 1);
  assert.throws(() => preparePluginPackage(large), /1 MiB/);
});

test('plugin trees round-trip on disk with private modes and their hash follows every file change', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'astral-plugin-tree-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const files = [
    { path: 'index.mjs', data: Buffer.from('x') },
    { path: 'ui/app.js', data: Buffer.from('y') },
  ];
  const root = join(dir, 'pkg');
  await writePluginTree(root, files);
  const read = await readPluginTree(root);
  assert.deepEqual(
    read.map((file) => [file.path, file.data.toString()]),
    [['index.mjs', 'x'], ['ui/app.js', 'y']],
  );
  assert.equal(treeHash(read), treeHash(files));
  const modes = await Promise.all([root, join(root, 'index.mjs'), join(root, 'ui')].map((path) => stat(path)));
  assert.deepEqual(modes.map((info) => info.mode & 0o777), [0o700, 0o600, 0o700]);
  await writeFile(join(root, 'index.mjs'), 'changed');
  assert.notEqual(treeHash(await readPluginTree(root)), treeHash(files));
  await symlink('/etc/hosts', join(root, 'ui/link.js'));
  await assert.rejects(readPluginTree(root), /链接或特殊文件/);
  await assert.rejects(
    writePluginTree(join(dir, 'other'), [{ path: '../escape', data: Buffer.from('x') }]),
    /不允许的文件路径/,
  );
});

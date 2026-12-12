// No Git history is required here. The explicit CLI runs the real pinned legacy module.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createExplore } from '../server/explore.mjs';
import {
  argumentsForExport,
  BASE,
  checkExport,
  checkPatch,
} from '../scripts/verification/explore-rollback.mjs';
import { writeFixture } from '../scripts/verification/explore-rollback-roundtrip.mjs';

const script = fileURLToPath(
  new URL('../scripts/verification/explore-rollback.mjs', import.meta.url),
);
const patch = fileURLToPath(new URL('../deploy/compat/explore-9549898.patch', import.meta.url));
function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'explore-rollback-unit-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('only the exact explicit rollback commit and a fresh external directory are accepted', (t) => {
  const dir = scratch(t);
  const out = join(dir, 'new');
  assert.equal(BASE, '9549898eff0c3cb6b408bf6416c92423dc479819');
  const argv = ['--base', BASE, '--output', out];
  assert.ok(argumentsForExport(argv).endsWith('/new'));
  for (const value of ['HEAD', BASE.slice(0, 7), BASE + '^', BASE.toUpperCase(), '']) {
    assert.throws(() => argumentsForExport(['--base', value, '--output', out]), /用法/);
  }
  for (const extra of [
    [],
    argv.slice(2),
    [...argv, '--force'],
    [...argv, '--database', 'secret'],
  ]) {
    assert.throws(() => argumentsForExport(extra), /用法/);
  }
  const check = (path) => argumentsForExport(['--base', BASE, '--output', path]);
  assert.throws(() => check('relative'), /绝对路径/);
  assert.throws(() => check(dir), /拒绝覆盖/);
  const file = join(dir, 'file');
  writeFileSync(file, 'keep');
  assert.throws(() => check(file), /拒绝覆盖/);
  const link = join(dir, 'link');
  symlinkSync(out, link);
  assert.throws(() => check(link), /拒绝覆盖/);
  const workspace = join(dir, 'work');
  mkdirSync(workspace);
  writeFileSync(join(workspace, '.git'), 'gitdir: synthetic');
  const alias = join(dir, 'alias');
  symlinkSync(workspace, alias, 'dir');
  assert.throws(() => check(join(alias, 'inside')), /工作区之外/);
  assert.equal(readFileSync(file, 'utf8'), 'keep');
  assert.equal(existsSync(out), false);
});

test('patch digest, target and output tree guard against wrong files', (t) => {
  const bytes = readFileSync(patch);
  checkPatch(bytes);
  assert.throws(() => checkPatch(Buffer.concat([bytes, Buffer.from('\n')])), /SHA-256/);
  assert.throws(
    () => checkPatch(Buffer.from(bytes.toString().replace('server/explore', 'server/other'))),
    /SHA-256/,
  );
  const dir = scratch(t);
  writeFileSync(join(dir, 'extra'), 'data');
  assert.throws(() => checkExport(dir), /摘要不符/);
  symlinkSync(patch, join(dir, 'unexpected.patch'));
  assert.throws(() => checkExport(dir), /普通独立文件/);
});

test('CLI fails closed with missing history and refuses an existing output before loading any modules', (t) => {
  const dir = scratch(t);
  const isolated = join(dir, 'scripts/verification/explore-rollback.mjs');
  const out = join(scratch(t), 'candidate');
  mkdirSync(join(dir, 'scripts/verification'), { recursive: true });
  mkdirSync(join(dir, 'deploy/compat'), { recursive: true });
  copyFileSync(script, isolated);
  copyFileSync(patch, join(dir, 'deploy/compat/explore-9549898.patch'));
  const run = () =>
    spawnSync(process.execPath, [isolated, '--base', BASE, '--output', out], {
      cwd: dir,
      encoding: 'utf8',
    });
  let result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /本地缺少固定基线/);
  assert.equal(existsSync(out), false);
  mkdirSync(out);
  writeFileSync(join(out, 'keep'), 'untouched');
  result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /拒绝覆盖/);
  assert.equal(readFileSync(join(out, 'keep'), 'utf8'), 'untouched');
});

test('current SQLite fixture mixes old null/string inputs and positioned article and message references', async (t) => {
  const file = join(scratch(t), 'synthetic.sqlite');
  const { cases, owner, other, snapshot, foreignSnapshot } = await writeFixture(
    file,
    createExplore,
  );
  assert.deepEqual(
    cases.map((item) => item.sourceOffset),
    [0, 10, 13, 11],
  );
  assert.deepEqual(
    snapshot.highlights.slice(1).map((item) => item.quote),
    Array(4).fill('重复选文'),
  );
  assert.equal(foreignSnapshot.highlights[0].quote, '另一账号');
  const db = new DatabaseSync(file, { readOnly: true });
  t.after(() => db.close());
  const anchors = db
    .prepare('SELECT anchor FROM explore_conversations WHERE owner=? ORDER BY rowid')
    .all(owner)
    .map((row) => JSON.parse(row.anchor));
  assert.deepEqual(anchors.slice(0, 2), [null, '旧字符串']);
  for (const [i, item] of cases.entries()) {
    const stored = { text: '重复选文', sourceOffset: item.sourceOffset };
    assert.deepEqual(anchors[i + 2], stored);
    const row = db.prepare('SELECT quote FROM explore_highlights WHERE owner=? AND id=?');
    assert.deepEqual(JSON.parse(row.get(owner, item.highlight).quote), stored);
    assert.equal(row.get(other, item.highlight), undefined);
  }
  await assert.rejects(writeFixture(file, createExplore), { code: 'EEXIST' });
});

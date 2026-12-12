// Build a source-only rollback candidate without checkout, fetch, package installation or services.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = realpathSync(fileURLToPath(new URL('../../', import.meta.url)));
export const BASE = '9549898eff0c3cb6b408bf6416c92423dc479819';
const TREE = 'a8da06b02e5da6944a96d0ca7c54fc3fbe9892eb';
const TARGET = 'server/explore.mjs';
const PATCH = '5e0a34db53af46b3e7555f9ee470a9a2578385bc092432952407c49045ce5e68';
const original = {
  module: '089b68c781ec3f58f84cb4bf6bfac1d6a4d805535d84b80d787d0dbe42c32b91',
  tree: '3c28f5ad64df1e7cedaa764112aee4f0559d45468a7c573f25eb0a4b977ce3d8',
};
const compatible = {
  module: '8d49666465735c518e1eddfec27a956a5c63b0340769e7cc110ec8118cb792c4',
  tree: 'd609ed6d17a59cba1c67f79de2c05549ea2889f8ad306cc9d2cf66c69cdc91e9',
};
const sha256 = (data) => createHash('sha256').update(data).digest('hex');

function git(cwd, args, input) {
  return execFileSync('git', ['--no-replace-objects', '--no-lazy-fetch', ...args], {
    cwd,
    input,
    maxBuffer: 80 * 1024 * 1024,
    env: {
      PATH: process.env.PATH,
      LC_ALL: 'C',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_ALLOW_PROTOCOL: '',
      GIT_OPTIONAL_LOCKS: '0',
    },
  });
}

function outputPath(path) {
  if (!path || !isAbsolute(path) || ['.', '..', ''].includes(basename(path)))
    throw new Error('输出必须是全新目录的绝对路径。');
  const parent = realpathSync(dirname(path));
  const dest = join(parent, basename(path));
  if (lstatSync(dest, { throwIfNoEntry: false })) throw new Error('输出路径已存在，拒绝覆盖。');
  for (let dir = parent; ; dir = dirname(dir)) {
    if (
      dir === repo ||
      basename(dir) === '.git' ||
      lstatSync(join(dir, '.git'), { throwIfNoEntry: false })
    )
      throw new Error('输出必须位于 Git 工作区之外。');
    if (dir === dirname(dir)) break;
  }
  return dest;
}

export function argumentsForExport(args) {
  const [baseFlag, commit, outputFlag, path] = args;
  if (args.length !== 4 || baseFlag !== '--base' || commit !== BASE || outputFlag !== '--output')
    throw new Error(
      `用法：node scripts/verification/explore-rollback.mjs --base ${BASE} --output <全新目录的绝对路径>`,
    );
  return outputPath(path);
}

export function checkPatch(patch) {
  assert.equal(sha256(patch), PATCH, '回退补丁 SHA-256 不符');
  assert.deepEqual(patch.toString().match(/^(---|\+\+\+) .*$/gm), [
    `--- a/${TARGET}`,
    `+++ b/${TARGET}`,
  ]);
}

// Read committed blobs verbatim. Checkout filters, replacements and local export attributes
// must not change the bytes, file list or executable bits in the candidate.
function loadSource() {
  let commit;
  try {
    commit = git(repo, ['cat-file', 'commit', BASE]);
  } catch {
    throw new Error(`本地缺少固定基线 ${BASE}，无法离线验证。不会拉取历史或改用 HEAD。`);
  }
  assert.equal(
    createHash('sha1').update(`commit ${commit.length}\0`).update(commit).digest('hex'),
    BASE,
    'Git commit 摘要不符',
  );
  assert.equal(commit.toString().split('\n')[0], 'tree ' + TREE, '固定提交的 Git tree 不符');
  const rows = git(repo, ['ls-tree', '-rz', TREE])
    .toString()
    .split('\0')
    .filter(Boolean)
    .map((line) => {
      const match = /^(100644|100755) blob ([a-f0-9]{40})\t([a-zA-Z0-9_./-]+)$/.exec(line);
      assert.ok(
        match && !match[3].split('/').some((name) => ['', '.', '..', '.git'].includes(name)),
        '源树含非预期条目',
      );
      const [, mode, oid, path] = match;
      return { mode, oid, path };
    });
  assert.equal(rows.length, 1188);
  const batch = git(repo, ['cat-file', '--batch'], rows.map((row) => row.oid + '\n').join(''));
  let pos = 0;
  for (const row of rows) {
    const end = batch.indexOf(10, pos);
    assert.ok(end > pos, 'Git 对象头缺失');
    const [oid, kind, size] = batch.toString('ascii', pos, end).split(' ');
    assert.equal(oid, row.oid);
    assert.equal(kind, 'blob');
    assert.match(size, /^[0-9]+$/);
    pos = end + 1 + Number(size);
    row.bytes = batch.subarray(end + 1, pos);
    assert.equal(batch[pos++], 10);
    assert.equal(createHash('sha1').update(`blob ${size}\0`).update(row.bytes).digest('hex'), oid);
  }
  assert.equal(pos, batch.length);
  return rows;
}

function fingerprint(rows) {
  const list = rows.map(({ path, mode, bytes }) => [path, mode, sha256(bytes)]);
  list.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return {
    module: list.find(([path]) => path === TARGET)?.[2],
    tree: sha256(JSON.stringify(list)),
  };
}

export function checkExport(root) {
  const rows = [];
  function walk(dir) {
    const entries = readdirSync(join(root, dir));
    assert.ok(entries.length, '副本含空目录');
    for (const name of entries) {
      const path = join(dir, name);
      const file = join(root, path);
      const stat = lstatSync(file);
      if (stat.isDirectory()) walk(path);
      else {
        assert.ok(stat.isFile() && stat.nlink === 1, '副本只允许普通独立文件');
        rows.push({
          path,
          mode: stat.mode & 0o111 ? '100755' : '100644',
          bytes: readFileSync(file),
        });
      }
    }
  }
  assert.ok(lstatSync(root).isDirectory());
  walk('');
  assert.deepEqual(fingerprint(rows), compatible, '回退副本摘要不符');
}

async function main() {
  const dest = argumentsForExport(process.argv.slice(2));
  const patch = readFileSync(join(repo, 'deploy/compat/explore-9549898.patch'));
  checkPatch(patch);
  const rows = loadSource();
  const before = fingerprint(rows);
  assert.deepEqual(before, original, '原始源码摘要不符');
  const target = rows.find((row) => row.path === TARGET);
  const scratch = mkdtempSync(outputPath(join(realpathSync(tmpdir()), 'astral-explore-check-')));
  try {
    const legacy = join(scratch, 'legacy.mjs');
    const patched = join(scratch, TARGET);
    mkdirSync(dirname(patched));
    writeFileSync(legacy, target.bytes, { flag: 'wx' });
    writeFileSync(patched, target.bytes, { flag: 'wx' });
    git(scratch, ['apply', '--check', '--whitespace=error-all', '-'], patch);
    git(scratch, ['apply', '--whitespace=error-all', '-'], patch);
    target.bytes = readFileSync(patched);
    const after = fingerprint(rows);
    assert.deepEqual(after, compatible, '补丁结果摘要不符');
    const current = sha256(readFileSync(join(repo, TARGET)));
    const { verifyRoundtrip } = await import('./explore-rollback-roundtrip.mjs');
    const verification = await verifyRoundtrip(scratch, legacy, patched);
    assert.equal(sha256(readFileSync(join(repo, TARGET))), current, '验证期间当前模块发生变化');
    // Reserve only after all checks pass. Never remove or reuse a caller-owned path.
    mkdirSync(dest, { mode: 0o700 });
    const source = join(dest, 'source');
    mkdirSync(source);
    for (const { path, mode, bytes } of rows) {
      const file = join(source, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, bytes, { flag: 'wx', mode: mode === '100755' ? 0o755 : 0o644 });
    }
    checkExport(source);
    const evidence = {
      base: BASE,
      gitTree: TREE,
      files: rows.length,
      target: TARGET,
      patch: PATCH,
      before,
      after,
      current,
      node: process.version,
      verification,
    };
    const report = JSON.stringify(evidence, null, 2) + '\n';
    writeFileSync(join(dest, 'evidence.json'), report, { flag: 'wx' });
    process.stdout.write(report);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

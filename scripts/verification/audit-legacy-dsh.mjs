// Read-only audit of the 13 explicitly requested legacy source files. Copies
// originals outside both worktrees and verifies their status and bytes survive.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir, chmod } from 'node:fs/promises';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const source = '/Users/yumotu/huawei/astral-hub';
const current = fileURLToPath(new URL('../../', import.meta.url));
const backup = resolve(process.argv[2] || '/tmp/astral-legacy-dsh-audit');
const report = resolve(process.argv[3] || '/tmp/astral-legacy-dsh-audit.json');
assert.ok(
  !backup.startsWith(source + '/') && !backup.startsWith(current),
  'Backup must be outside both worktrees',
);
const files = [
  'deploy/Dockerfile.runtime',
  'integrations/dsh-app-tools/README.md',
  'integrations/dsh-app-tools/core.mjs',
  'integrations/dsh-app-tools/index.mjs',
  'server/dsh-app-tools.mjs',
  'server/dsh-conversations.mjs',
  'server/dsh-files.mjs',
  'server/dsh-session-channel.mjs',
  'server/files.mjs',
  'web/src/DshRemote.tsx',
  'web/src/chat-file-transport.ts',
  'integrations/dsh-app-tools/files.mjs',
  'tests/dsh-files.test.mjs',
];
const git = (root, args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' });
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const before = git(source, ['status', '--porcelain=v1']);
assert.equal(git(source, ['branch', '--show-current']).trim(), 'develop');
const data = {
  at: new Date().toISOString(),
  source,
  branch: 'develop',
  sourceHead: git(source, ['rev-parse', 'HEAD']).trim(),
  currentHead: git(current, ['rev-parse', 'HEAD']).trim(),
  backup,
  files: [],
};
await mkdir(dirname(backup), { recursive: true, mode: 0o700 });
await mkdir(backup, { mode: 0o700 });
for (const path of files) {
  const original = await readFile(join(source, path));
  const present = await readFile(join(current, path));
  const target = join(backup, path);
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  await writeFile(target, original, { mode: 0o600, flag: 'wx' });
  data.files.push({
    path,
    legacySha256: hash(original),
    currentSha256: hash(present),
    classification: original.equals(present) ? 'identical' : 'covered-by-evolved-implementation',
    bytes: original.length,
  });
}
await writeFile(
  join(backup, 'tracked-changes.patch'),
  git(source, ['diff', '--binary', '--', ...files]),
  { mode: 0o600, flag: 'wx' },
);
assert.equal(git(source, ['status', '--porcelain=v1']), before);
for (const file of data.files)
  assert.equal(hash(await readFile(join(source, file.path))), file.legacySha256);
data.originalWorktreeUnchanged = true;
data.identical = data.files.filter((f) => f.classification === 'identical').length;
data.evolved = data.files.length - data.identical;
await mkdir(dirname(report), { recursive: true });
await writeFile(report, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
await chmod(report, 0o600);
await writeFile(join(backup, 'manifest.json'), JSON.stringify(data, null, 2) + '\n', {
  mode: 0o600,
  flag: 'wx',
});
console.log(
  JSON.stringify({
    files: data.files.length,
    identical: data.identical,
    evolved: data.evolved,
    originalWorktreeUnchanged: true,
    report,
    backup,
  }),
);

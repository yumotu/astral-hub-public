import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile as execFileAsync } from 'node:child_process';
import { promisify } from 'node:util';

const execFile = promisify(execFileAsync);

test('the real-model check passes against fixed model answers', async () => {
  const root = new URL('..', import.meta.url).pathname;
  const { stdout } = await execFile(
    process.execPath,
    ['scripts/verification/plugin-real-model.mjs', '--self-check'],
    { cwd: root },
  );
  const report = JSON.parse(stdout);
  assert.equal(report.mode, 'self-check');
  assert.equal(report.failed, 0, JSON.stringify(report.checks.filter((item) => !item.ok)));
  assert.ok(report.checks.length >= 13);
  assert.ok(report.modelRequests > 0);
});

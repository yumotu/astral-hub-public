import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { plan, run } from '../scripts/verification/offline-regression.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'astral regression test '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'dist'));
  writeFileSync(join(root, 'dist', 'index.html'), '<html></html>');
  const dir = join(root, 'scripts/verification');
  mkdirSync(dir, { recursive: true });
  const install = (file, source) => writeFileSync(join(dir, file), source);
  for (const job of plan([]))
    install(job.script, 'console.log(JSON.stringify(process.argv.slice(2)))');
  return { root, install, out: join(root, 'results') };
}

test('only known groups run, duplicates collapse, and all declared scripts exist', () => {
  for (const name of ['constructor', '__proto__', '../../other', 'shell && other']) {
    assert.throws(() => plan([name]), /未知验收组/);
  }
  const jobs = plan([
    'core',
    'core',
    'inbox',
    'conversations',
    'pa',
    'explore',
    'learning',
    'workbench',
    'plans',
    'electron',
  ]);
  assert.equal(jobs.length, new Set(jobs.map((j) => j.name)).size);
  for (const job of jobs)
    assert.ok(
      readFileSync(new URL('../scripts/verification/' + job.script, import.meta.url)).length,
    );
  assert.equal(jobs.find((j) => j.name === 'app-entry').outputOnly, true);
  assert.equal(jobs.find((j) => j.name === 'share-entry').outputOnly, true);
  assert.equal(jobs.find((j) => j.name === 'explore-memory-link').outputOnly, false);
  assert.equal(plan(['plans']).find((j) => j.name === 'agenda-calendar-export').outputOnly, false);
  const workbench = plan(['workbench']);
  for (const item of ['project-finder', 'project-brief', 'capture-inbox-filter'])
    assert.equal(workbench.find((job) => job.name === item)?.outputOnly, true);
  assert.deepEqual(workbench.find((job) => job.name === 'project-finder').flags, ['--live']);
});

test('offline jobs ignore local matrix filters and alternate checkouts without mutating the parent', (t) => {
  const { root, out, install } = fixture(t);
  const keys = [
    'ASTRAL_CONV_APP_ROOT',
    'ASTRAL_CONV_MATRIX',
    'ASTRAL_PROGRESS_SCENARIO',
    'ASTRAL_PROGRESS_THEME',
    'ASTRAL_PROGRESS_WIDTH',
    'ASTRAL_WORKBENCH_SCENARIO',
  ];
  const driver = 'ASTRAL_PLAYWRIGHT_MODULE';
  for (const key of [...keys, driver]) {
    const saved = process.env[key];
    t.after(() => {
      if (saved === undefined) delete process.env[key];
      else process.env[key] = saved;
    });
    process.env[key] = key === driver ? 'local-driver' : 'single-case-override';
  }
  install(
    'explore-browser.mjs',
    `
    console.log(JSON.stringify({
      filters: ${JSON.stringify(keys)}.filter(key => key in process.env),
      driver: process.env.ASTRAL_PLAYWRIGHT_MODULE,
    }));
  `,
  );
  const report = run(root, [], out);
  assert.equal(report.status, 'passed');
  assert.deepEqual(JSON.parse(readFileSync(join(out, 'explore.log'), 'utf8')), {
    filters: [],
    driver: 'local-driver',
  });
  assert.deepEqual(report.ignoredOverrides, keys);
  assert.ok(!JSON.stringify(report).includes('single-case-override'));
  for (const key of keys) assert.equal(process.env[key], 'single-case-override');
});

test('the runner preserves argument order, protects dist and refuses to mix earlier results', (t) => {
  const { root, out } = fixture(t);
  assert.throws(() => run(root, [], 'dist/reports'), /dist/);
  const report = run(root, [], 'results');
  assert.equal(report.status, 'passed');
  const argv = (name) => JSON.parse(readFileSync(join(out, name + '.log'), 'utf8'));
  // On macOS /var is a symlink. The runner passes canonical paths to child scripts.
  const [target] = argv('explore');
  assert.ok(target.endsWith(join('results', 'explore')));
  assert.equal(argv('explore').length, 1);
  assert.deepEqual(argv('project-progress-live'), [
    join(target, '../../dist'),
    join(target, '../project-progress-live'),
    '--live',
  ]);
  assert.throws(() => run(root, [], 'results'), { code: 'EEXIST' });
  assert.deepEqual(JSON.parse(readFileSync(join(out, 'report.json'), 'utf8')), report);
});

test('nonzero exit and a changed bundle never count as passing the rest of the suite', (t) => {
  for (const drift of [false, true]) {
    const { root, out, install } = fixture(t);
    install(
      'explore-browser.mjs',
      drift
        ? "import {writeFileSync} from 'node:fs';writeFileSync('dist/new.js','changed')"
        : "console.error('fixture failure');process.exitCode = 23",
    );
    const report = run(root, [], out);
    assert.equal(report.status, 'failed');
    assert.deepEqual(
      report.jobs.map((j) => j.status),
      ['passed', 'failed', 'pending', 'pending'],
    );
    const row = report.jobs[1];
    assert.equal(row.exitCode, drift ? 0 : 23);
    if (drift) assert.match(row.error, /dist/);
    else assert.match(readFileSync(join(out, row.log), 'utf8'), /fixture failure/);
  }
});

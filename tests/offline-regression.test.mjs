import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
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
    'conversations',
    'pa',
    'explore',
    'learning',
    'workbench',
    'inbox',
    'plans',
    'settings',
    'shell',
    'pages',
    'delivery',
    'mobile',
    'electron',
  ]);
  assert.equal(jobs.length, new Set(jobs.map((j) => j.name)).size);
  for (const job of jobs)
    assert.ok(
      readFileSync(new URL('../scripts/verification/' + job.script, import.meta.url)).length,
    );
  assert.equal(jobs.find((j) => j.name === 'app-entry').outputOnly, true);
  assert.equal(jobs.find((j) => j.name === 'share-entry').outputOnly, true);
  assert.equal(plan(['conversations']).find((j) => j.name === 'remote-history').outputOnly, false);
  assert.deepEqual(plan(['work']).map((j) => j.name), ['work-agentcore', 'work-share', 'remote-history']);
  for (const job of plan(['work'])) {
    assert.equal(job.outputOnly, false);
    assert.ok(plan(['conversations']).some((c) => c.name === job.name));
  }
  assert.equal(plan(['pa']).find((j) => j.name === 'pa-conversation-history').outputOnly, false);
  assert.equal(plan(['pa']).find((j) => j.name === 'pa-material-agenda').outputOnly, false);
  assert.equal(plan(['pa']).find((j) => j.name === 'pa-outbox').outputOnly, false);
  assert.equal(plan(['pa']).find((j) => j.name === 'pa-agentcore').outputOnly, false);
  assert.equal(plan(['pa']).find((j) => j.name === 'pa-chat').outputOnly, false);
  assert.equal(plan(['pa']).find((j) => j.name === 'pa-archive').outputOnly, false);
  assert.equal(plan(['pa']).find((j) => j.name === 'choice-search').outputOnly, false);
  assert.equal(jobs.find((j) => j.name === 'explore-memory-link').outputOnly, false);
  assert.equal(plan(['plans']).find((j) => j.name === 'agenda-calendar-export').outputOnly, false);
  const workbench = plan(['workbench']);
  for (const item of ['project-finder', 'project-brief', 'capture-inbox-filter'])
    assert.equal(workbench.find((job) => job.name === item)?.outputOnly, true);
  assert.deepEqual(workbench.find((job) => job.name === 'project-finder').flags, ['--live']);
  assert.deepEqual(plan(['all', 'core']), jobs);
});

test('shared suite jobs keep their scenario and original positional arguments', (t) => {
  const { root, install, out } = fixture(t);
  const groups = ['explore', 'learning', 'plans', 'inbox', 'settings'];
  const jobs = plan(groups);
  for (const script of new Set(jobs.map((job) => job.script)))
    install(script, 'console.log(JSON.stringify(process.argv.slice(2)))');

  assert.equal(run(root, groups, out).status, 'passed');
  for (const [name, suite, withDist] of [
    ['explore-excerpt-export', 'explore-suite.mjs', false],
    ['explore-memory-link', 'explore-suite.mjs', true],
    ['learning-review', 'learning-social-suite.mjs', true],
    ['agenda-calendar-export', 'mail-schedule-suite.mjs', true],
    ['mail-compose-draft', 'mail-schedule-suite.mjs', false],
    ['settings-groups', 'platform-shell-suite.mjs', true],
  ]) {
    const job = jobs.find((entry) => entry.name === name);
    assert.equal(job.script, suite);
    const args = JSON.parse(readFileSync(join(out, name + '.log'), 'utf8'));
    const dist = join(realpathSync(root), 'dist');
    assert.deepEqual(args, [name, ...(withDist ? [dist] : []), join(realpathSync(out), name)]);
  }
});

test('settings and shell use the real output arguments without narrowing the viewport matrix', () => {
  assert.deepEqual(
    plan(['settings', 'shell']).map(({ name, outputOnly, flags }) => [name, outputOnly, ...flags]),
    [
      ['settings-groups', false],
      ['app-updates', true],
      ['plugin-packages-ui', true],
      ['shell-ui', false],
      ['platform-icons', false],
    ],
  );
});

test('the page matrix runs all three fixture sets and rejects incomplete reports even on exit zero', (t) => {
  const { root, install, out } = fixture(t);
  const program = `
    import { mkdirSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    const round = process.env.ASTRAL_PAGES_ROUNDS;
    const count = { normal: 10, dense: 3, empty: 2 }[round];
    const results = Array.from({ length: count }, (_, i) => ({
      combo: round + '-' + i, shell: { pages: ['pa'] },
    }));
    mkdirSync(process.argv[3]);
    writeFileSync(join(process.argv[3], 'results.json'), JSON.stringify({ results, issues: [] }));
  `;
  install('pages-browser.mjs', program);
  const good = run(root, ['pages'], out);
  assert.equal(good.status, 'passed');
  assert.deepEqual(
    good.jobs.map((job) => job.combinations),
    [10, 3, 2],
  );
  install('pages-browser.mjs', program.replace('dense: 3', 'dense: 2'));
  const missing = run(root, ['pages'], out + '-partial');
  assert.deepEqual(
    missing.jobs.map((job) => job.status),
    ['passed', 'failed', 'pending'],
  );
  assert.match(missing.jobs[1].error, /组合不完整/);
});

test('mobile runs both seeded and empty views and detects missing coverage even on exit zero', (t) => {
  const { root, out, install } = fixture(t);
  const program = `
    import { mkdirSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    const layers = process.argv[1].includes('phone-layers');
    const a11y = process.argv[1].includes('accessibility');
    if (process.env.ASTRAL_LAYERS_MATRIX) process.exit(5);
    const tags = layers ? ['320x568-light','375x812-light','375x812-dark','600x900-light'] :
      a11y ? ['320x568','375x812'].flatMap(s=>[s+'-light-no-preference',s+'-dark-reduce']) :
      ['320x568','375x812','1360x900'].flatMap(s=>[s+'-light',s+'-dark']);
    const checks = tags.map(tag => ({tag, ok:true}));
    const unseededPages = process.env.ASTRAL_SECTIONS_EMPTY === '1' ? ['social','learning','tarot'] : [];
    mkdirSync(process.argv[3]);
    writeFileSync(join(process.argv[3],'results.json'), JSON.stringify(a11y ? checks : {checks, unseededPages}));
  `;
  for (const job of plan(['mobile'])) install(job.script, program);
  const report = run(root, ['mobile'], out);
  assert.equal(report.status, 'passed');
  assert.deepEqual(
    report.jobs.map((j) => j.combinations),
    [4, 4, 6, 6],
  );
  install('phone-sections-browser.mjs', program.replace("'1360x900'", "'900x900'"));
  const partial = run(root, ['mobile'], out + '-partial');
  assert.deepEqual(
    partial.jobs.map((j) => j.status),
    ['passed', 'passed', 'failed', 'pending'],
  );
  assert.match(partial.jobs[2].error, /组合不完整/);
});

test('delivery coverage deduplicates the PA runner and refuses a one-viewport result', (t) => {
  const { root, out, install } = fixture(t);
  assert.equal(plan(['pa', 'delivery']).filter((j) => j.name === 'pa-outbox').length, 1);
  const program = `
    import { mkdirSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    mkdirSync(process.argv[3]);
    writeFileSync(join(process.argv[3],'results.json'), JSON.stringify([{width:320,scenario:'take',errors:[]}]));
  `;
  for (const job of plan(['delivery'])) install(job.script, program);
  const report = run(root, ['delivery'], out);
  assert.deepEqual(
    report.jobs.map((j) => j.status),
    ['failed', 'pending'],
  );
  assert.match(report.jobs[0].error, /组合不完整/);
});

test('an explicit build replaces stale output and records a normal build before browser checks', (t) => {
  const { root, out, install } = fixture(t);
  const base = process.env.VITE_FORCE_FULL_DEMO;
  t.after(() => {
    if (base === undefined) delete process.env.VITE_FORCE_FULL_DEMO;
    else process.env.VITE_FORCE_FULL_DEMO = base;
  });
  process.env.VITE_FORCE_FULL_DEMO = '1';
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({ scripts: { build: 'node build.mjs' } }),
  );
  writeFileSync(
    join(root, 'build.mjs'),
    `
    import { writeFileSync } from 'node:fs';
    if (process.env.VITE_FORCE_FULL_DEMO === '1') process.exit(7);
    writeFileSync('dist/index.html', 'new bundle');
  `,
  );
  install(
    'pa-conversation-browser.mjs',
    `
    import { readFileSync } from 'node:fs';
    if (readFileSync('dist/index.html', 'utf8') !== 'new bundle') process.exit(8);
  `,
  );
  const result = run(root, [], out, { build: true });
  assert.equal(result.status, 'passed');
  assert.equal(result.jobs[0].name, 'build');
  assert.equal(result.jobs[0].exitCode, 0);
  assert.equal(result.jobs[0].log, 'build.log');
  assert.match(result.distSha256, /^[0-9a-f]{64}$/);
  assert.match(result.sourceSha256, /^[0-9a-f]{64}$/);
  assert.equal(process.env.VITE_FORCE_FULL_DEMO, '1');
});

test('a failed build never runs a browser on the old dist', (t) => {
  const { root, out } = fixture(t);
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({ scripts: { build: 'node failed.mjs' } }),
  );
  writeFileSync(join(root, 'failed.mjs'), 'process.exitCode = 7');
  const report = run(root, [], out, { build: true });
  assert.equal(report.status, 'failed');
  assert.equal(report.distSha256, null);
  assert.deepEqual(
    report.jobs.map((job) => job.status),
    ['failed', 'pending', 'pending', 'pending', 'pending'],
  );
});

test('an exit-zero build must still regenerate the entry before using a previously built directory', (t) => {
  const { root, out } = fixture(t);
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({ scripts: { build: 'node --version' } }),
  );
  const report = run(root, [], out, { build: true });
  assert.equal(report.status, 'failed');
  assert.equal(report.jobs[0].exitCode, 0);
  assert.match(report.jobs[0].error, /index.html/);
  assert.equal(report.distSha256, null);
  assert.equal(report.jobs[1].status, 'pending');
});

test('a source edit during verification invalidates the current run even with the same dist and HEAD', (t) => {
  const { root, out, install } = fixture(t);
  mkdirSync(join(root, 'web/src'), { recursive: true });
  writeFileSync(join(root, 'web/src/Page.tsx'), 'initial');
  install(
    'explore-browser.mjs',
    `
    import { writeFileSync } from 'node:fs';
    writeFileSync('web/src/Page.tsx', 'changed');
  `,
  );
  const report = run(root, [], out);
  assert.equal(report.status, 'failed');
  assert.match(report.jobs[1].error, /源码/);
  assert.equal(report.jobs[2].status, 'pending');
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
    'ASTRAL_SETTINGS_REDUCED',
    'ASTRAL_SHELL_MATRIX',
    'ASTRAL_SHELL_SEED',
    'ASTRAL_PAGES_ROUNDS',
    'ASTRAL_PAGES_RUNS',
    'ASTRAL_SECTIONS_EMPTY',
    'ASTRAL_LAYERS_MATRIX',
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
  assert.throws(() => run(root, [], 'scripts/verification/reports'), /源码/);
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

test('delivery requires both orders of concurrent confirmation and exact per-attempt ID reuse', (t) => {
  const { root, out, install } = fixture(t);
  const rows = [320, 1024].flatMap((width) =>
    [
      ['identity-text', 'AB'],
      ['identity-thinking', 'AB'],
      ['identity-files', 'AB'],
      ['pa-hold-reload', 'A', 1],
      ['overlap-missing-first', 'AB', 2],
      ['overlap-success-first', 'AB', 2],
      ['mismatch', 'AB', 2],
      ['pa-hold-now', 'A', 1],
      ['pa-hold-delay', 'A', 1],
      ['pa-hold-retry', 'A', 1],
      ['pa-hold-existing', 'A', 1],
      ['take', 'AA'],
      ['pa-take', 'A'],
      ['pa-history', 'AB'],
      ['pa-errors', 'ABBC'],
      ['pa-late', 'A'],
      ['retry', 'AAB', 2],
      ['history', 'AB'],
      ['alone', 'A'],
    ].map(([scenario, ids, queries = 0]) => ({
      width,
      scenario,
      sequence: [...ids],
      queries,
      errors: [],
    })),
  );
  const computer = [390, 1360].map((width) => ({
    width,
    recoveryPosts: 1,
    restored: 3,
    lookups: 2,
    afterCorrectReceipt: 3,
    errors: [],
  }));
  const write = (name, data) =>
    install(
      name + '-browser.mjs',
      `
    import { mkdirSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    mkdirSync(process.argv[3]);
    writeFileSync(join(process.argv[3], 'results.json'), ${JSON.stringify(JSON.stringify(data))});
  `,
    );
  write('pa-outbox', rows);
  write('computer-outbox', computer);
  const report = run(root, ['delivery'], out);
  assert.equal(report.status, 'passed');
  assert.deepEqual(
    report.jobs.map((job) => job.combinations),
    [38, 2],
  );
  for (const [label, invalid] of [
    ['extra-send', [{ ...rows[0], sequence: [...rows[0].sequence, 'C'] }, ...rows.slice(1)]],
    [
      'missing-order',
      rows.filter((r) => r.width !== 320 || r.scenario !== 'overlap-success-first'),
    ],
    ['duplicate', [...rows, rows[0]]],
    [
      'one-query',
      rows.map((r) => (r.scenario === 'overlap-missing-first' ? { ...r, queries: 1 } : r)),
    ],
    [
      'wrong-id',
      rows.map((r) => (r.scenario === 'pa-errors' ? { ...r, sequence: [...'ABBB'] } : r)),
    ],
  ]) {
    write('pa-outbox', invalid);
    const check = run(root, ['delivery'], out + '-' + label);
    assert.match(check.jobs[0].error, /组合不完整/, label);
  }
  write('pa-outbox', rows);
  write('computer-outbox', [computer[0], { ...computer[1], recoveryPosts: 2 }]);
  assert.match(run(root, ['delivery'], out + '-pc').jobs[1].error, /组合不完整/);
});

test('native PA coverage requires four distinct screens, exact send counts and only PA writes', t => {
  const { root, install, out } = fixture(t);
  for (const job of plan(['pa'])) install(job.script, '');
  const rows = [[320, 640, 'light'], [390, 844, 'dark'], [1024, 640, 'light'], [1360, 850, 'dark']]
    .map(([width,height,theme]) => ({
      width,height,theme,models:7,lookup:true,errors:[],
      posts:['/api/personal-agent/conversations', ...Array(8).fill('/api/personal-agent/messages')],
    }));
  const valid = { 'pa-chat': rows };
  function reportFor(name, label, report) {
    const job = plan(['pa']).find((entry) => entry.name === name);
    install(job.script, `
      import { mkdirSync, writeFileSync } from 'node:fs';
      import { join } from 'node:path';
      const [scenario, , output] = process.argv.slice(2);
      const results = ${JSON.stringify({ ...valid, [name]: report })}[scenario];
      if (results) {
        mkdirSync(output);
        writeFileSync(join(output, 'results.json'), JSON.stringify(results));
      }
    `);
    return run(root, ['pa'], out+'-'+label).jobs.find(job=>job.name===name);
  }
  const runChat = (label, report) => reportFor('pa-chat', label, report);
  assert.equal(runChat('valid', rows).combinations, 4);
  for (const [label, data] of [
    ['missing',rows.slice(1)], ['duplicate',[...rows,rows[0]]],
    ['missing-lookup',[{ ...rows[0], lookup:false },...rows.slice(1)]],
    ['extra-model',[{ ...rows[0], models:8 },...rows.slice(1)]],
    ['short-history',[{ ...rows[0], posts:rows[0].posts.slice(0,-1) },...rows.slice(1)]],
    ['legacy',[{ ...rows[0], posts:[...rows[0].posts,'/api/pi/submissions'] },...rows.slice(1)]],
    ['extra-send',[{ ...rows[0], posts:[...rows[0].posts,'/api/personal-agent/messages'] },...rows.slice(1)]],
  ]) assert.match(runChat(label, data).error,/组合不完整/);
  runChat('chat-reset', rows);
  const archive = [320, 1024].map(width => ({
    width, height: 640, lookups: 4, mutations: 0, storageIntact: true, errors: [],
  }));
  assert.equal(reportFor('pa-archive', 'archive', archive).combinations, 2);
  for (const [label, delta] of [
    ['extra-query', { lookups: 5 }], ['write', { mutations: 1 }],
    ['lost-draft', { storageIntact: false }], ['wrong-screen', { width: 1024 }],
  ]) {
    const result = reportFor('pa-archive', label, [{ ...archive[0], ...delta }, archive[1]]);
    assert.match(result.error, /组合不完整/, label);
  }
});

// Run reviewed, isolated verification scripts and optionally build the local app first.
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  lstatSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const suites = {
  core: ['pa-conversation', 'explore', 'project-progress-live', 'full-demo'],
  conversations: [
    'work-agentcore',
    'work-share',
    'pi-directory',
    'pi-message-find',
    'remote-history',
    'pi-draft',
    'share-entry',
    'conversation-ui',
  ],
  work: ['work-agentcore', 'work-share', 'remote-history'],
  pa: [
    'pa-chat',
    'pa-archive',
    'pa-conversation',
    'pa-conversation-history',
    'pa-agentcore',
    'pa-resources',
    'pa-material-focus',
    'pa-material-agenda',
    'pa-material-recovery',
    'pa-plan',
    'pa-plan-dates',
    'choice-search',
    'pa-outbox',
    'pa-links',
    'pa-recall',
    'pa-recall-sources',
    'pa-unsent-drafts',
    'briefing-editor',
  ],
  explore: [
    'explore',
    'explore-question-drafts',
    'explore-insight-draft',
    'explore-reading-outline',
    'explore-memory-link',
    'explore-open-memory',
    'explore-open-lesson',
    'explore-excerpt-export',
    'explore-local-find',
  ],
  learning: [
    'learning-attempt',
    'learning-grade-order',
    'learning-library-find',
    'learning-next-question',
    'learning-practice-sheet',
    'learning-review',
    'learning-wrong-find',
    'learning-wrong-receipts',
    'learning-wrong-source',
  ],
  workbench: [
    'project-progress',
    'project-progress-live',
    'project-progress-destination',
    'project-finder',
    'project-brief',
    'project-explore',
    'capture-inbox-filter',
    'capture-delivery',
    'capture-explore',
    'capture-project-recovery',
    'workbench-acceptance',
  ],
  inbox: ['notification-actions', 'notification-recovery', 'app-entry', 'mail-compose-draft'],
  plans: [
    'agenda-draft',
    'agenda-resume',
    'agenda-find',
    'agenda-limit',
    'agenda-calendar-export',
    'cycle-editor',
    'cycle-confirm',
    'cycle-history',
    'cycle-receipts',
  ],
  settings: ['settings-groups', 'app-updates', 'plugin-packages-ui'],
  shell: ['shell-ui', 'platform-icons'],
  pages: ['pages-normal', 'pages-dense', 'pages-empty'],
  delivery: ['pa-outbox', 'computer-outbox'],
  mobile: ['phone-layers', 'phone-section-accessibility', 'phone-sections', 'phone-sections-empty'],
  electron: ['workbench-first-screen-electron'],
};
const outputOnly = new Set([
  'app-entry',
  'app-updates',
  'plugin-packages-ui',
  'share-entry',
  'mail-compose-draft',
  'project-progress-destination',
  'project-finder',
  'project-brief',
  'capture-inbox-filter',
  ...suites.explore.filter((name) => name !== 'explore-memory-link'),
]);

const browserSuites = new Map([
  ...suites.pa
    .filter((name) => !['pa-conversation', 'pa-outbox'].includes(name))
    .map((name) => [name, 'pa-suite.mjs']),
  ...suites.explore
    .filter((name) => name !== 'explore')
    .map((name) => [name, 'explore-suite.mjs']),
  ...suites.learning.map((name) => [name, 'learning-social-suite.mjs']),
  ...[...suites.plans, 'mail-compose-draft'].map((name) => [name, 'mail-schedule-suite.mjs']),
  ['settings-groups', 'platform-shell-suite.mjs'],
]);

export function plan(groups) {
  const wanted = groups.length ? groups : ['core'];
  const names = wanted.flatMap((group) => {
    if (group === 'all') return Object.values(suites).flat();
    if (!Object.hasOwn(suites, group))
      throw new Error('未知验收组 ' + group + '，请先运行 --list。');
    return suites[group];
  });
  return Array.from(new Set(names), (name) => {
    if (suites.pages.includes(name)) {
      return {
        name,
        script: 'pages-browser.mjs',
        round: name.slice('pages-'.length),
        outputOnly: false,
        flags: [],
      };
    }
    const live = name === 'project-progress-live';
    const sections = name === 'phone-sections' || name === 'phone-sections-empty';
    const scenarioSuite = browserSuites.get(name);
    const script = scenarioSuite ?? (
      name === 'workbench-first-screen-electron'
        ? name + '.mjs'
        : (live ? 'project-progress' : sections ? 'phone-sections' : name) + '-browser.mjs'
    );
    return {
      name,
      script,
      ...(scenarioSuite && { scenario: name }),
      ...(sections ? { empty: name === 'phone-sections-empty' } : {}),
      outputOnly: outputOnly.has(name),
      flags: live || name === 'project-finder' ? ['--live'] : [],
    };
  });
}

// Label each distinct submission in order of first use. ABBC means the
// second submission was retried once, then explicitly re-sent as a new one.
// Each entry describes [submission sequence, number of receipt lookups].
const deliveryChecks = new Map(
  Object.entries({
    'identity-text': ['AB', 0],
    'identity-thinking': ['AB', 0],
    'identity-files': ['AB', 0],
    'pa-hold-reload': ['A', 1],
    'overlap-missing-first': ['AB', 2],
    'overlap-success-first': ['AB', 2],
    mismatch: ['AB', 2],
    'pa-hold-now': ['A', 1],
    'pa-hold-delay': ['A', 1],
    'pa-hold-retry': ['A', 1],
    'pa-hold-existing': ['A', 1],
    take: ['AA', 0],
    'pa-take': ['A', 0],
    'pa-history': ['AB', 0],
    'pa-errors': ['ABBC', 0],
    'pa-late': ['A', 0],
    retry: ['AAB', 2],
    history: ['AB', 0],
    alone: ['A', 0],
  }),
);

// A successful child exit is insufficient if a short debugging matrix ran.
function checkCoverage(job, output) {
  const data = JSON.parse(readFileSync(join(output, job.name, 'results.json'), 'utf8'));
  const bad = () => {
    throw new Error('验收组合不完整，请查看 ' + job.name + '/results.json');
  };
  if (job.name === 'pa-archive') {
    const screens = new Set(['320x640', '1024x640']);
    if (!Array.isArray(data)) bad();
    for (const row of data) {
      if (!screens.delete(row.width + 'x' + row.height) || row.lookups !== 4 ||
          row.mutations !== 0 || row.storageIntact !== true || !Array.isArray(row.errors) || row.errors.length) bad();
    }
    if (screens.size) bad();
    return { combinations: data.length };
  }
  if (job.name === 'pa-chat') {
    // Four model turns and one local summary, then three more model turns
    // to reach the eight-turn material search. Searching adds no requests.
    const expected = new Set(['320x640/light','390x844/dark','1024x640/light','1360x850/dark']);
    if (!Array.isArray(data)) bad();
    for (const row of data) {
      if (!expected.delete(row.width + 'x' + row.height + '/' + row.theme) ||
        !Array.isArray(row.errors) || row.errors.length || row.models !== 7 || row.lookup !== true ||
        !Array.isArray(row.posts) ||
        row.posts.filter(path => path === '/api/personal-agent/conversations').length !== 1 ||
        row.posts.filter(path => path === '/api/personal-agent/messages').length !== 8 ||
        row.posts.some(path => typeof path !== 'string' || !path.startsWith('/api/personal-agent/'))) bad();
    }
    if (expected.size) bad();
    return { combinations: data.length };
  }
  if (suites.delivery.includes(job.name)) {
    if (!Array.isArray(data) || data.some((row) => row?.errors?.length !== 0)) bad();
    const keys = new Set();
    for (const row of data) {
      const computer = job.name === 'computer-outbox';
      const key = computer ? String(row.width) : row.width + '/' + row.scenario;
      if (keys.has(key)) bad();
      keys.add(key);
      if (computer) {
        if (
          ![390, 1360].includes(row.width) ||
          row.recoveryPosts !== 1 ||
          row.lookups !== 2 ||
          row.afterCorrectReceipt !== 3 ||
          row.restored !== 3
        )
          bad();
      } else {
        const expected = deliveryChecks.get(row.scenario);
        if (
          !expected ||
          ![320, 1024].includes(row.width) ||
          !Array.isArray(row.sequence) ||
          row.sequence.length !== expected[0].length ||
          row.sequence.some((id, index) => id !== expected[0][index]) ||
          row.queries !== expected[1]
        )
          bad();
      }
    }
    if (keys.size !== (job.name === 'computer-outbox' ? 2 : deliveryChecks.size * 2)) bad();
    return { combinations: keys.size };
  }
  const checks = Array.isArray(data) ? data : data.checks;
  if (!Array.isArray(checks) || checks.some((row) => row.ok !== true)) bad();
  const tags = new Set(checks.map((row) => row.tag));
  const expected =
    job.name === 'phone-layers'
      ? ['320x568-light', '375x812-light', '375x812-dark', '600x900-light']
      : job.name === 'phone-section-accessibility'
        ? ['320x568', '375x812'].flatMap((size) => [
            size + '-light-no-preference',
            size + '-dark-reduce',
          ])
        : ['320x568', '375x812', '1360x900'].flatMap((size) => [size + '-light', size + '-dark']);
  if (expected.some((tag) => !tags.has(tag))) bad();
  if (
    job.empty !== undefined &&
    (!Array.isArray(data.unseededPages) ||
      (job.empty
        ? !['social', 'learning', 'tarot'].every((page) => data.unseededPages.includes(page))
        : data.unseededPages.length))
  )
    bad();
  return { combinations: tags.size, checks: checks.length };
}

function hashPaths(root, paths) {
  const hash = createHash('sha256');
  const visit = (path) => {
    const absolute = join(root, path);
    const stat = lstatSync(absolute, { throwIfNoEntry: false });
    if (!stat) return;
    if (stat.isDirectory()) {
      for (const file of readdirSync(absolute).sort()) visit(join(path, file));
    } else if (stat.isFile()) {
      hash.update(JSON.stringify([path.split(sep).join('/'), stat.size]));
      hash.update(readFileSync(absolute));
    } else throw new Error('验收输入中只允许普通文件和目录。');
  };
  for (const path of paths) visit(path);
  return hash.digest('hex');
}

function digest(dist) {
  if (
    !lstatSync(dist, { throwIfNoEntry: false })?.isDirectory() ||
    !lstatSync(join(dist, 'index.html'), { throwIfNoEntry: false })?.isFile()
  )
    throw new Error('未找到 dist/index.html，请先 npm run build。');
  return hashPaths(dist, ['']);
}

const sourceFiles = [
  'package.json',
  'package-lock.json',
  'tsconfig.json',
  'vite.config.ts',
  'web/index.html',
  'web/src',
  'shared',
  'server',
  'scripts/verification',
  'scripts/pack-plugin.mjs',
  'examples/plugins/daily-brief',
  'demo/superagent/dataset.json',
];

function entryStamp(dist) {
  const stat = lstatSync(join(dist, 'index.html'), { bigint: true, throwIfNoEntry: false });
  return stat && [stat.dev, stat.ino, stat.ctimeNs, stat.mtimeNs].join(':');
}

function git(cwd, ...args) {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

export function run(root, groups, output, { build = false } = {}) {
  const jobs = plan(groups);
  const checkout = realpathSync(root);
  const dist = join(checkout, 'dist');
  const existing = lstatSync(dist, { throwIfNoEntry: false });
  if (existing && !existing.isDirectory()) throw new Error('dist 须为本地目录。');
  if (build) jobs.unshift({ name: 'build', script: 'npm run build' });
  const previous = build ? entryStamp(dist) : null;
  const sourceSha256 = hashPaths(root, sourceFiles);
  const head = git(root, 'rev-parse', '--verify', 'HEAD');
  const status = git(root, 'status', '--porcelain');
  // These switches are for individual demos and debugging, never for a full suite.
  const env = { ...process.env };
  const ignoredOverrides = [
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
  ].filter((key) => Object.hasOwn(env, key));
  for (const key of ignoredOverrides) delete env[key];
  if (ignoredOverrides.length) console.log('已忽略单项调试参数', ignoredOverrides.join(', '));
  const report = {
    checkout: head,
    ignoredOverrides,
    dirty: status === null ? null : Boolean(status),
    node: process.version,
    sourceSha256,
    distSha256: build ? null : digest(dist),
    status: 'running',
    startedAt: new Date().toISOString(),
    jobs: jobs.map(({ name, script }) => ({ name, script, status: 'pending' })),
  };
  let folder;
  if (output) {
    const target = resolve(root, output);
    folder = join(realpathSync(dirname(target)), basename(target));
    if (folder === dist || folder.startsWith(dist + sep))
      throw new Error('请勿将验收结果写入 dist。');
    if (
      sourceFiles.some(
        (path) => folder === join(checkout, path) || folder.startsWith(join(checkout, path) + sep),
      )
    )
      throw new Error('请勿将验收结果写入源码目录。');
    mkdirSync(folder, { mode: 0o700 });
  } else folder = mkdtempSync(join(tmpdir(), 'astral-offline-'));
  console.log('验收目录', folder);
  function save() {
    const tmp = join(folder, 'report.tmp');
    writeFileSync(tmp, JSON.stringify(report, null, 2) + '\n');
    renameSync(tmp, join(folder, 'report.json'));
  }
  for (const [i, job] of jobs.entries()) {
    const row = report.jobs[i];
    row.status = 'running';
    row.startedAt = new Date().toISOString();
    row.log = job.name + '.log';
    save();
    console.log('[' + (i + 1) + '/' + jobs.length + ']', job.name);
    const fd = openSync(join(folder, row.log), 'wx');
    try {
      const building = job.name === 'build';
      const npm = env.npm_execpath;
      const args = building
        ? [...(npm ? [npm] : []), 'run', 'build']
        : [
            join(root, 'scripts/verification', job.script),
            ...(job.scenario ? [job.scenario] : []),
            ...(job.outputOnly ? [] : [dist]),
            join(folder, job.name),
            ...job.flags,
          ];
      const jobEnv = job.round
        ? { ...env, ASTRAL_PAGES_ROUNDS: job.round }
        : job.empty !== undefined
          ? { ...env, ASTRAL_SECTIONS_EMPTY: job.empty ? '1' : '0' }
          : env;
      const result = spawnSync(building && !npm ? 'npm' : process.execPath, args, {
        cwd: root,
        env: building ? { ...env, VITE_FORCE_FULL_DEMO: '0' } : jobEnv,
        stdio: ['ignore', fd, fd],
        timeout: 600_000,
      });
      row.exitCode = result.status;
      row.signal = result.signal;
      if (result.error) throw result.error;
      if (result.status !== 0) throw new Error('子进程失败，请查看 ' + row.log);
      if (job.round) {
        // A typo in a filter can exit successfully without exercising a single page.
        const file = join(folder, job.name, 'results.json');
        const { results, issues } = JSON.parse(readFileSync(file, 'utf8'));
        const combos = new Set(results.filter((r) => r.shell?.pages?.length).map((r) => r.combo));
        const expected = { normal: 10, dense: 3, empty: 2 };
        if (
          issues.length ||
          combos.size !== expected[job.round] ||
          [...combos].some((combo) => !combo.startsWith(job.round + '-'))
        )
          throw new Error('页面验收组合不完整，请查看 ' + job.name + '/results.json');
        row.combinations = combos.size;
      }
      if (job.name === 'pa-chat' || job.name === 'pa-archive' || suites.mobile.includes(job.name) || suites.delivery.includes(job.name))
        Object.assign(row, checkCoverage(job, folder));
      if (hashPaths(root, sourceFiles) !== sourceSha256)
        throw new Error('验收期间源码发生变化，请重新构建并验收。');
      if (building && previous === entryStamp(dist))
        throw new Error('构建未生成新的 dist/index.html，停止验收。');
      const current = digest(dist);
      if (building) report.distSha256 = current;
      if (current !== report.distSha256 || git(root, 'rev-parse', '--verify', 'HEAD') !== head)
        throw new Error('验收期间 dist 或检出提交发生变化，请重新构建并验收。');
      row.status = 'passed';
    } catch (error) {
      row.status = report.status = 'failed';
      row.error = error.message;
    } finally {
      closeSync(fd);
      row.finishedAt = new Date().toISOString();
      save();
    }
    if (row.status !== 'passed') break;
  }
  if (report.jobs.every((job) => job.status === 'passed')) report.status = 'passed';
  report.finishedAt = new Date().toISOString();
  save();
  return report;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--list') {
    console.log('可选 --build 先构建。all 运行下列所有组，含 Electron。');
    for (const [key, names] of Object.entries(suites)) console.log(key, names.join(', '));
  } else {
    const position = args.indexOf('--out');
    if (position !== -1 && !args[position + 1]) throw new Error('--out 需要提供全新的输出目录。');
    const output = position === -1 ? undefined : args.splice(position, 2)[1];
    const buildAt = args.indexOf('--build');
    if (buildAt !== -1) args.splice(buildAt, 1);
    const report = run(fileURLToPath(new URL('../../', import.meta.url)), args, output, {
      build: buildAt !== -1,
    });
    if (report.status !== 'passed') {
      console.error(report.jobs.find((job) => job.status === 'failed')?.error);
      process.exitCode = 1;
    } else console.log('通过', report.jobs.length, '项离线检查。');
  }
}

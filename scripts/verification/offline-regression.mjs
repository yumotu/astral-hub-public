// Run only reviewed, isolated verification scripts. No builds, production endpoints or device jobs.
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
  conversations: ['pi-message-find', 'pi-draft', 'share-entry', 'conversation-ui'],
  pa: [
    'pa-conversation',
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
  electron: ['workbench-first-screen-electron'],
};
const outputOnly = new Set([
  'app-entry',
  'share-entry',
  'mail-compose-draft',
  'project-progress-destination',
  'project-finder',
  'project-brief',
  'capture-inbox-filter',
  ...suites.explore.filter((name) => name !== 'explore-memory-link'),
]);

export function plan(groups) {
  const wanted = groups.length ? groups : ['core'];
  const names = wanted.flatMap((group) => {
    if (!Object.hasOwn(suites, group))
      throw new Error('未知验收组 ' + group + '，请先运行 --list。');
    return suites[group];
  });
  return Array.from(new Set(names), (name) => {
    const live = name === 'project-progress-live';
    const script =
      name === 'workbench-first-screen-electron'
        ? name + '.mjs'
        : (live ? 'project-progress' : name) + '-browser.mjs';
    return {
      name,
      script,
      outputOnly: outputOnly.has(name),
      flags: live || name === 'project-finder' ? ['--live'] : [],
    };
  });
}

function digest(dist) {
  if (!lstatSync(join(dist, 'index.html'), { throwIfNoEntry: false })?.isFile())
    throw new Error('未找到 dist/index.html，请先 npm run build。');
  const hash = createHash('sha256');
  const visit = (dir) => {
    for (const file of readdirSync(join(dist, dir)).sort()) {
      const path = join(dir, file);
      const absolute = join(dist, path);
      const stat = lstatSync(absolute);
      if (stat.isDirectory()) visit(path);
      else if (stat.isFile()) {
        hash.update(JSON.stringify([path.split(sep).join('/'), stat.size]));
        hash.update(readFileSync(absolute));
      } else throw new Error('dist 中只允许普通文件和目录。');
    }
  };
  visit('');
  return hash.digest('hex');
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

export function run(root, groups, output) {
  const jobs = plan(groups);
  const dist = join(realpathSync(root), 'dist');
  if (!lstatSync(dist, { throwIfNoEntry: false })?.isDirectory())
    throw new Error('需要本地 dist 构建目录，请先 npm run build。');
  const baseline = digest(dist);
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
  ].filter((key) => Object.hasOwn(env, key));
  for (const key of ignoredOverrides) delete env[key];
  if (ignoredOverrides.length) console.log('已忽略单项调试参数', ignoredOverrides.join(', '));
  const report = {
    checkout: head,
    ignoredOverrides,
    dirty: status === null ? null : Boolean(status),
    node: process.version,
    distSha256: baseline,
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
      const args = [
        join(root, 'scripts/verification', job.script),
        ...(job.outputOnly ? [] : [dist]),
        join(folder, job.name),
        ...job.flags,
      ];
      const result = spawnSync(process.execPath, args, {
        cwd: root,
        env,
        stdio: ['ignore', fd, fd],
        timeout: 600_000,
      });
      row.exitCode = result.status;
      row.signal = result.signal;
      if (result.error) throw result.error;
      if (result.status !== 0) throw new Error('子进程失败，请查看 ' + row.log);
      if (digest(dist) !== baseline || git(root, 'rev-parse', '--verify', 'HEAD') !== head)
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
    for (const [key, names] of Object.entries(suites)) console.log(key, names.join(', '));
  } else {
    const position = args.indexOf('--out');
    if (position !== -1 && !args[position + 1]) throw new Error('--out 需要提供全新的输出目录。');
    const output = position === -1 ? undefined : args.splice(position, 2)[1];
    const report = run(fileURLToPath(new URL('../../', import.meta.url)), args, output);
    if (report.status !== 'passed') {
      console.error(report.jobs.find((job) => job.status === 'failed')?.error);
      process.exitCode = 1;
    } else console.log('通过', report.jobs.length, '项离线验收。');
  }
}

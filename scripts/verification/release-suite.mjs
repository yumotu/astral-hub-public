// Run isolated release checks together without changing any individual CLI.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { runSuite } from './lib/suite-cli.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const step = (name, args, env = {}) => ({ name, args, env });
const scenarios = ['drill', 'updates', 'receipts', 'all'];

export function releasePlan(scenario, output, versions = []) {
  if (!scenarios.includes(scenario)) throw new Error('未知发布验收场景');
  if (versions.length && !['drill', 'all'].includes(scenario)) throw new Error('仅升级演练接受 --baseline');
  const jobs = [];
  if (scenario === 'drill' || scenario === 'all') {
    for (const version of new Set(versions.length ? versions : ['0.10.0'])) {
      if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('无效的演练版本号');
      jobs.push(step('drill-' + version, ['scripts/verification/candidate-deploy-drill.mjs', '--baseline', version]));
    }
  }
  if (scenario === 'updates' || scenario === 'all')
    jobs.push(step('updates', ['scripts/verification/app-updates-browser.mjs', join(output, 'updates')]));
  if (scenario === 'receipts' || scenario === 'all')
    jobs.push(step('receipts', ['--test', 'scripts/verification/release-acceptance-browser.mjs'], {
      ASTRAL_RELEASE_ACCEPTANCE_SCREENSHOTS: join(output, 'receipts'),
    }));
  return jobs;
}

function run(name, args) {
  const { values } = parseArgs({ args, options: { out: { type: 'string' }, baseline: { type: 'string', multiple: true } } });
  if (!values.out) throw new Error('请用 --out 指定新的验收目录。');
  const dir = resolve(values.out);
  const jobs = releasePlan(name, dir, values.baseline);
  mkdirSync(dir);
  const report = jobs.map(({ name }) => ({ name, status: 'pending' }));
  const save = () => writeFileSync(join(dir, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  for (const [i, job] of jobs.entries()) {
    const row = report[i];
    row.status = 'running';
    save();
    console.log(job.name);
    const result = spawnSync(process.execPath, job.args, {
      cwd: root, stdio: 'inherit', env: { ...process.env, ...job.env },
    });
    row.exitCode = result.status;
    row.status = result.status === 0 ? 'passed' : 'failed';
    save();
    if (result.error) throw result.error;
    if (result.status !== 0) {
      process.exitCode = result.status ?? 1;
      break;
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await runSuite(import.meta.url, Object.fromEntries(scenarios.map((name) => [name, (args) => run(name, args)])));

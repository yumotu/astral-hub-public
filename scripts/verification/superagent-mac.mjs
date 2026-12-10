// Isolated macOS acceptance using this checkout's real task runner, Pi RPC and
// computer_exec. Model decisions are deterministic; all commands/processes are real.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../../server/index.mjs';
import { createComputerTasks } from '../../agent/task-runner.mjs';
import { localGrant } from '../../agent/config.mjs';
if (process.platform !== 'darwin') throw Error('This acceptance requires the local Mac.');
const checkout = fileURLToPath(new URL('../../', import.meta.url));
const output = resolve(process.argv[2] || '/tmp/astral-mac-acceptance.json');
const root = await mkdtemp(join(tmpdir(), 'astral-mac-acceptance-'));
const project = join(root, 'project');
await mkdir(project);
const evidence = { startedAt: new Date().toISOString(), checkout, model: 'deterministic local fixture, no external model or credentials', execution: 'real Mac, latest agent/task-runner + task-worker + Pi RPC + computer_exec', events: [], runs: [] };
const event = value => { evidence.events.push(value); console.log(JSON.stringify(value)); };
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function wait(read, predicate, timeout = 25000) {
  const start = Date.now(); let result;
  while (Date.now() - start < timeout) { result = await read(); if (predicate(result)) return result; await sleep(250); }
  throw Error('Timed out: ' + JSON.stringify(result));
}
const longSource = `import {spawn} from 'node:child_process';import {writeFileSync} from 'node:fs';const child=spawn(process.execPath,['-e','setInterval(()=>console.log("child-tick"),1000)'],{stdio:['ignore','pipe','inherit']});child.stdout.pipe(process.stdout);writeFileSync(process.argv[2],JSON.stringify([process.pid,child.pid]));console.log('REAL_MAC_STARTED',process.pid,child.pid);setInterval(()=>console.log('parent-tick',Date.now()),1000);setTimeout(()=>process.exit(0),115000);`;
await writeFile(join(project, 'long.mjs'), longSource);
const commandFor = label => label.startsWith('short') ?
  `${quote(process.execPath)} -e ${quote(`require('node:fs').writeFileSync('${label}.txt','real Mac output');console.log('REAL_MAC_SUCCESS ${label}',process.platform,process.pid)` )}` :
  `${quote(process.execPath)} long.mjs ${quote(label + '.pids.json')}`;
function model(_url, options) {
  const input = JSON.parse(options.body);
  const label = JSON.stringify(input.messages).match(/MAC_ACCEPTANCE ([a-z0-9-]+)/)?.[1];
  assert.ok(label, 'Only acceptance tasks may reach this fixture');
  const done = input.messages.at(-1).role === 'tool';
  const delta = done ? { role: 'assistant', content: '已执行本机命令。实际工具输出：\n' + input.messages.at(-1).content } :
    { role: 'assistant', tool_calls: [{ index: 0, id: 'call_' + label, type: 'function', function: { name: 'computer_exec', arguments: JSON.stringify({ command: commandFor(label), timeout: 120000 }) } }] };
  const chunks = [{ choices: [{ index: 0, delta, finish_reason: null }] }, { choices: [{ index: 0, delta: {}, finish_reason: done ? 'stop' : 'tool_calls' }], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } }];
  return Promise.resolve(new Response(chunks.map(c => 'data: ' + JSON.stringify(c) + '\n\n').join('') + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } }));
}
let app, runner, interval;
const workers = [];
try {
  const admin = 'isolated-mac-admin-' + randomUUID();
  app = await createApp({ token: admin, dataDir: join(root, 'app-data'), notifications: { start: false }, startBriefings: false,
    piConfig: { url: '', token: '' }, aiConfig: { apiKey: 'fixture-only-no-network', model: 'deepseek-flash', fetch: model } });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const server = 'http://127.0.0.1:' + app.server.address().port;
  const api = async (path, token, input, method = input ? 'POST' : 'GET') => {
    const response = await fetch(server + '/api' + path, { method, headers: { Authorization: 'Bearer ' + token, ...(input ? { 'Content-Type': 'application/json' } : {}) }, ...(input ? { body: JSON.stringify(input) } : {}) });
    const result = await response.json(); assert.ok(response.ok, JSON.stringify({ path, code: response.status, result })); return result;
  };
  const owner = await api('/auth/bootstrap', admin, { username: 'macacceptance', displayName: '隔离真机验收', password: 'isolated-fixture-only', adminToken: admin });
  const { code } = await api('/relay/pairing', owner.token, {});
  const device = await api('/relay/device/enroll', '', { code, name: 'Local Mac isolated acceptance', platform: 'darwin', rootLabel: 'temporary-project', allowWrite: true });
  const grant = await localGrant(project, { name: 'Temporary project', allowWrite: true, allowExecute: true });
  const config = { ...device, server, projects: [grant], model: 'deepseek-flash' };
  const configPath = join(root, 'executor', 'device.json'); await mkdir(join(root, 'executor')); await writeFile(configPath, JSON.stringify(config), { mode: 0o600 });
  await api('/relay/device/workspace/announce', device.token, { version: 2, projects: [{ id: grant.id, name: grant.name, allowWrite: true, allowExecute: true }], capabilities: ['streaming', 'cancellation', 'conversation_handoff_v1'] });
  const get = async id => (await api('/superagent/tasks/' + id, owner.token)).task;
  const create = async label => (await api('/superagent/computer/tasks', owner.token, { id: randomUUID(), deviceId: device.deviceId, projectId: grant.id, title: label, input: 'MAC_ACCEPTANCE ' + label, access: 'edit', execute: true })).task;
  const authorize = async (task, text) => (await api('/superagent/computer/authorize', owner.token, { id: randomUUID(), taskId: task.id, revision: task.revision, text })).task;
  let blockExpiryHeartbeat = false; let expiresAt = Infinity;
  runner = await createComputerTasks({ config: () => config, configPath, backupDir: join(root, 'backups'), ledgerFile: join(root, 'executor', 'tasks.sqlite'),
    piEntry: join(checkout, 'agent/node_modules/@earendil-works/pi-coding-agent/dist/cli.js'), onLifecycle: event,
    spawnWorker: (...args) => { const child = fork(...args); const entry = { pid: child.pid }; workers.push(entry); child.once('close', (exitCode, signal) => { Object.assign(entry, { exitCode, signal, closedAt: new Date().toISOString() }); event({ type: 'worker-close', ...entry }); }); return child; },
    request: async (c, path, input) => {
      // Expiry case intentionally drops all periodic heartbeat responses. The
      // local authorizationTimer must independently stop the real process tree.
      if (blockExpiryHeartbeat && path === '/device/heartbeat' && expiresAt - Date.now() < 10000) return new Promise(r => { const timer = setTimeout(() => r({ cancelled: false }), 65000); timer.unref(); });
      const result = await api('/relay' + path, c.token, input);
      if (path === '/device/heartbeat' && result.cancelled) event({ type: 'heartbeat-cancelled', jobId: input.jobId, at: new Date().toISOString() });
      return result;
    } });
  let polling = false;
  interval = setInterval(async () => { if (polling) return; polling = true; try { await runner.poll(); } catch (e) { event({ type: 'poll-error', error: e.message }); } finally { polling = false; } }, 750);
  const first = await create('short-a'); assert.equal(first.status, 'waiting_user');
  assert.equal(app.store.db.prepare('SELECT count(*) AS n FROM relay_jobs').get().n, 0);
  event({ type: 'waiting-without-job', taskId: first.id, at: new Date().toISOString() });
  const approved = await authorize(first, '授权1分钟');
  const complete = await wait(() => get(first.id), t => ['succeeded', 'failed'].includes(t.status));
  assert.equal(complete.status, 'succeeded', JSON.stringify(complete)); assert.match(complete.report, /REAL_MAC_SUCCESS short-a/);
  assert.equal(await readFile(join(project, 'short-a.txt'), 'utf8'), 'real Mac output');
  evidence.runs.push({ taskId: first.id, status: complete.status, conversationId: complete.conversationId, report: complete.report });
  const reused = await create('short-b'); assert.equal(reused.authorization.grantId, approved.authorization.grantId); assert.notEqual(reused.status, 'waiting_user');
  assert.equal((await wait(() => get(reused.id), t => ['succeeded', 'failed'].includes(t.status))).status, 'succeeded');
  const expired = await create('long-expiry');
  const pids = await wait(async () => { try { return JSON.parse(await readFile(join(project, 'long-expiry.pids.json'), 'utf8')); } catch { return []; } }, x => x.length === 2);
  expiresAt = Date.parse(expired.authorization.expiresAt); blockExpiryHeartbeat = true;
  event({ type: 'long-command-started', taskId: expired.id, grantId: expired.authorization.grantId, expiresAt: expired.authorization.expiresAt, pids, at: new Date().toISOString() });
  await wait(() => get(expired.id), t => t.status === 'cancelled', 75000);
  await wait(() => runner.size, size => size === 0, 10000);
  blockExpiryHeartbeat = false;
  const job = app.store.db.prepare('SELECT * FROM relay_jobs WHERE conversation_id=?').get(expired.id);
  assert.equal((await api('/relay/device/heartbeat', device.token, { jobId: job.id })).cancelled, true);
  for (const pid of pids) assert.throws(() => process.kill(pid, 0), /ESRCH/);
  assert.ok(evidence.events.some(e => e.jobId === job.id && e.reason === 'authorizationTimer'));
  evidence.runs.push({ taskId: expired.id, jobId: job.id, status: 'cancelled', expiresAt: expired.authorization.expiresAt, checkedAt: new Date().toISOString(), pids, remainingProcesses: 0, localTimerIndependentOfNetwork: true, serverHeartbeatCancelled: true });
  const revokeA = await create('long-revoke-a');
  const renewed = await authorize(revokeA, '授权1分钟');
  const revokeB = await create('long-revoke-b'); assert.equal(revokeB.authorization.grantId, renewed.authorization.grantId);
  const pairPids = await Promise.all(['long-revoke-a', 'long-revoke-b'].map(label => wait(async () => { try { return JSON.parse(await readFile(join(project, label + '.pids.json'), 'utf8')); } catch { return []; } }, a => a.length === 2)));
  const revocation = await authorize(await get(revokeA.id), '撤销授权'); assert.equal(revocation.authorization.active, false);
  await wait(() => runner.size, n => n === 0, 10000);
  for (const id of [revokeA.id, revokeB.id]) { const t = await get(id); assert.equal(t.status, 'cancelled'); assert.equal(t.authorization.active, false); const j = app.store.db.prepare('SELECT * FROM relay_jobs WHERE conversation_id=?').get(id); evidence.runs.push({ taskId: id, jobId: j.id, grantId: t.authorization.grantId, status: t.status, checkedAt: new Date().toISOString(), remainingProcesses: 0 }); }
  for (const pid of pairPids.flat()) assert.throws(() => process.kill(pid, 0), /ESRCH/);
  assert.ok(evidence.events.filter(e => e.reason === 'server-heartbeat').length >= 2);
  const count = app.store.db.prepare('SELECT count(*) AS n FROM relay_jobs').get().n;
  for (let i = 0; i < 3; i++) await runner.poll();
  assert.equal(app.store.db.prepare('SELECT count(*) AS n FROM relay_jobs').get().n, count);
  if (process.env.ASTRAL_PLAYWRIGHT_MODULE) {
    const { chromium } = await import(process.env.ASTRAL_PLAYWRIGHT_MODULE);
    const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
    evidence.ui = [];
    try {
      for (const width of [1360, 375, 320]) {
        const session = { ...owner, server };
        const context = await browser.newContext({ viewport: { width, height: 850 }, timezoneId: 'Asia/Shanghai' });
        await context.addInitScript(account => { if (location.origin === account.server) sessionStorage.setItem('astral.account', JSON.stringify(account)); }, session);
        const page = await context.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
        await page.goto(server + '/?demo=superagent&view=legacy');
        await page.getByRole('combobox', { name: '目标电脑项目', exact: true }).waitFor();
        const bubble = page.locator('.superagent-chat-bubble').filter({ hasText: 'REAL_MAC_SUCCESS short-a' });
        await bubble.getByRole('button', { name: '查看执行对话', exact: true }).click();
        const selection = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), 'astral.assistant.unified:' + JSON.stringify([server, owner.user.id]));
        assert.deepEqual(selection, { origin: 'computer', nativeId: first.id });
        assert.deepEqual(errors, []);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        evidence.ui.push({ width, openedRealNativeConversation: first.id, errors, overflow: false });
        await context.close();
      }
    } finally { await browser.close(); }
  }
  evidence.nativeJobs = app.store.db.prepare('SELECT id,conversation_id,status,created_at,updated_at FROM relay_jobs ORDER BY created_at').all();
  evidence.workers = workers;
  evidence.runnerSha256 = createHash('sha256').update(await readFile(join(checkout, 'agent/task-runner.mjs'))).digest('hex');
  evidence.finishedAt = new Date().toISOString(); evidence.passed = true;
} finally {
  clearInterval(interval); await runner?.close();
  if (app) { app.server.closeAllConnections(); await new Promise(r => app.server.close(r)); }
  await writeFile(output, JSON.stringify(evidence, null, 2) + '\n');
  await rm(root, { recursive: true, force: true });
}
console.log(output);

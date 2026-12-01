// Deliberately opt-in. Uses only a fresh workspace/account and operator-owned IPC.
// Existing native conversations/configuration are never opened or modified.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash, randomUUID, randomBytes } from 'node:crypto';
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  copyFile,
  chmod,
  realpath,
  readdir,
  lstat,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createApp } from '../../server/index.mjs';
import { readLocalDphConfig } from '../../server/local-dph-client.mjs';
import { createPersonalDphTransport } from '../../server/personal-dph-transport.mjs';
import { personalDphTools } from '../../server/personal-dph-workspace.mjs';
import {
  writeSuperagentDemoData,
  generateSuperagentDemoData,
} from '../demo/generate-superagent-demo-data.mjs';
const execute = promisify(execFile),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const action = process.argv[2];
const contextPath = resolve(
  process.argv[3] || '/tmp/astral-personal-dph-verification-context.json',
);
const artifact = resolve(process.argv[4] || '/tmp/astral-personal-dph-evidence');
const home = '/Users/yumotu/.dsh';
async function metadata(root) {
  const result = {};
  async function walk(path, rel = '') {
    for (const d of await readdir(path, { withFileTypes: true }).catch(() => [])) {
      const child = join(path, d.name),
        key = rel + '/' + d.name;
      const s = await lstat(child);
      if (d.isDirectory()) await walk(child, key);
      else if (d.isFile()) result[key] = { size: s.size, mtime: s.mtimeMs, mode: s.mode };
    }
  }
  await walk(root);
  return result;
}
function compare(before, after) {
  return {
    beforeFiles: Object.keys(before).length,
    afterFiles: Object.keys(after).length,
    changedOriginalFiles: Object.keys(before)
      .filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]))
      .map((k) => createHash('sha256').update(k).digest('hex')),
    addedFiles: Object.keys(after).filter((k) => !before[k]).length,
  };
}
async function request(server, token, path, input, method = input ? 'POST' : 'GET') {
  const r = await fetch(server + '/api' + path, {
    method,
    headers: {
      Authorization: 'Bearer ' + token,
      ...(input ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(input ? { body: JSON.stringify(input) } : {}),
  });
  const data = await r.json();
  assert.ok(r.ok, JSON.stringify({ path, code: r.status, data }));
  return data;
}
async function close(app) {
  app.server.closeAllConnections();
  await new Promise((r) => app.server.close(r));
}
if (action === 'prepare') {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'astral-personal-dph-real-')));
  await chmod(root, 0o700);
  await writeSuperagentDemoData(join(root, 'generated'));
  const context = {
    root,
    preparedAt: new Date().toISOString(),
    nativeCalls: [],
    promptAttempts: [],
    sessionsBefore: await metadata(join(home, 'sessions')),
    relayBefore: await metadata('/Users/yumotu/.astral-agent'),
    operatorHome: home,
  };
  const admin = randomBytes(32).toString('hex');
  const password = randomBytes(24).toString('hex');
  const app = await createApp({
    token: admin,
    dataDir: join(root, 'data'),
    startBriefings: false,
    startPersonalSchedules: false,
    startSuperagentDph: false,
    notifications: { start: false },
  });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  context.port = app.server.address().port;
  const server = 'http://127.0.0.1:' + context.port;
  try {
    context.account = await request(server, admin, '/auth/bootstrap', {
      username: 'democaretaker',
      displayName: '演示数据 · DPH验收',
      password,
      adminToken: admin,
    });
    context.admin = admin;
    context.password = password;
    const data = generateSuperagentDemoData();
    for (const g of data.goals)
      await request(server, context.account.token, '/goals', {
        id: g.id,
        title: g.title,
        description: g.description,
        steps: g.steps,
      });
    for (const a of data.agenda)
      await request(server, context.account.token, '/superagent/agenda', {
        id: a.id,
        title: a.title,
        kind: a.kind,
        date: a.date,
        time: a.time,
        notes: a.notes,
      });
  } finally {
    await close(app);
  }
  const cli = join(root, 'dsh-ui.mjs');
  await copyFile('/Users/yumotu/huawei/dsh-plugins/dsh-ui-cli/bin/dsh-ui.mjs', cli);
  await chmod(cli, 0o600);
  const meta = await lstat(join(home, 'run/ui-cli.json'));
  assert.equal(meta.uid, process.getuid());
  assert.equal(meta.mode & 0o777, 0o600);
  const result = await execute(
    process.execPath,
    [
      cli,
      'workspaces',
      'create',
      join(root, 'generated/workspace'),
      '--title',
      // Native workspace titles are unique per operator home; each isolated run gets its own.
      '演示数据 · 星屿DPH隔离验收 ' + new Date().toISOString().replace(/[:.]/g, '-'),
      '--home',
      home,
      '--timeout',
      '22000',
      '--json',
    ],
    { timeout: 25000, maxBuffer: 1024 * 1024, env: { LANG: 'en_US.UTF-8' } },
  );
  const created = JSON.parse(result.stdout);
  assert.equal(created.created, true);
  const workspaceId = created.workspace.workspaceId;
  assert.ok(workspaceId);
  context.workspaceId = workspaceId;
  context.nativeCalls.push({
    method: 'workspaces.create',
    workspaceId,
    at: new Date().toISOString(),
  });
  context.configPath = join(root, 'superagent-local-dph.json');
  await writeFile(
    context.configPath,
    JSON.stringify({
      ownerId: context.account.user.id,
      connectionId: randomUUID(),
      workspaceId,
      workspacePath: join(root, 'generated/workspace'),
      cliPath: cli,
      dshHome: home,
      projectName: '演示数据 · DPH专用工作区',
      location: 'computer',
    }),
    { mode: 0o600 },
  );
  const transport = createPersonalDphTransport(await readLocalDphConfig(context.configPath));
  await transport.available();
  context.probeId = randomUUID();
  try {
    await transport.create({
      sessionId: context.probeId,
      title: '演示数据 · 只读预检（无模型）',
      endpoint: server + '/api/agent/dsh/app-access',
    });
    context.probe = { created: true, sessionId: context.probeId, modelCalls: 0 };
  } catch (e) {
    context.probe = { created: false, error: e.message, modelCalls: 0 };
  }
  await writeFile(contextPath, JSON.stringify(context, null, 2), { mode: 0o600 });
  await chmod(contextPath, 0o600);
  console.log(
    JSON.stringify(
      { contextPath, root, workspaceId, probe: context.probe, modelCalls: 0 },
      null,
      2,
    ),
  );
} else if (action === 'verify-rejected-preflight') {
  const c = JSON.parse(await readFile(contextPath, 'utf8'));
  const transport = createPersonalDphTransport(await readLocalDphConfig(c.configPath));
  assert.equal(c.promptAttempts.length, 1);
  for (const p of c.promptAttempts) {
    const r = await transport.read(p.sessionId);
    assert.ok(
      !r.records.some((x) => ['turn/start', 'user/message', 'step/start'].includes(x.event?.type)),
    );
    assert.equal(r.passive.running, false);
  }
  c.rejectedPreflight = {
    attempts: [...(c.rejectedPreflight?.attempts ?? []), ...c.promptAttempts],
    confirmedNoTurnOrUserMessage: true,
    confirmedModelCalls: 0,
    reason:
      'Control preflights rejected before any native turn/user message: JSON RPC lacks AbortSignal; stale native ESM cache lacked dispatch command. Unknown records retained, never resent to their sessions.',
  };
  c.promptAttempts = [];
  await writeFile(contextPath, JSON.stringify(c, null, 2), { mode: 0o600 });
  console.log(JSON.stringify(c.rejectedPreflight, null, 2));
} else if (action === 'run') {
  const ctx = JSON.parse(await readFile(contextPath, 'utf8'));
  assert.equal((await lstat(contextPath)).mode & 0o777, 0o600);
  assert.ok(ctx.probe.created, 'Finish the model-free preflight before run.');
  assert.equal(
    ctx.promptAttempts.length,
    0,
    'This acceptance is never automatically replayed. Inspect the original evidence instead.',
  );
  await mkdir(artifact, { recursive: true });
  process.env.SUPERAGENT_LOCAL_DPH_CONFIG = ctx.configPath;
  const server = 'http://127.0.0.1:' + ctx.port;
  const evidence = {
    startedAt: new Date().toISOString(),
    demoData: true,
    seed: generateSuperagentDemoData().seed,
    operatorConfigMode: '0600',
    workspaceId: ctx.workspaceId,
    workspacePath: join(ctx.root, 'generated/workspace'),
    accountId: ctx.account.user.id,
    roundLimit: 3,
    rejectedPreflight: ctx.rejectedPreflight ?? null,
    realNativePrompts: 0,
    executions: [],
    stopped: null,
    audit: [],
  };
  const transport = createPersonalDphTransport(await readLocalDphConfig(ctx.configPath));
  const audited = { ...transport };
  for (const method of ['create', 'bindAppTools', 'prompt', 'read', 'cancel', 'open'])
    audited[method] = async (...args) => {
      const value = args[0];
      const sessionId = typeof value === 'string' ? value : value.sessionId;
      const event = { at: new Date().toISOString(), method, sessionId };
      ctx.nativeCalls.push(event);
      evidence.audit.push(event);
      if (method === 'prompt') {
        assert.ok(ctx.promptAttempts.length < 3, 'Real prompt budget exhausted.');
        ctx.promptAttempts.push({ sessionId, promptId: value.promptId, at: event.at });
        evidence.realNativePrompts = ctx.promptAttempts.length;
        await writeFile(contextPath, JSON.stringify(ctx, null, 2), { mode: 0o600 });
      }
      return transport[method](...args);
    };
  const app = await createApp({
    token: ctx.admin,
    dataDir: join(ctx.root, 'data'),
    startBriefings: false,
    startPersonalSchedules: false,
    startSuperagentDph: false,
    notifications: { start: false },
    superagentDphTransport: audited,
    superagentDphEndpoint: server + '/api/agent/dsh/app-access',
  });
  await new Promise((r) => app.server.listen(ctx.port, '127.0.0.1', r));
  let token = ctx.account.token;
  const req = (path, input, method) => request(server, token, path, input, method);
  async function wait(id, terminal = true) {
    for (let i = 0; i < 150; i++) {
      const d = await req('/superagent/dph/tasks/' + id);
      if (
        terminal
          ? ['succeeded', 'failed', 'unknown', 'cancelled', 'waiting_user'].includes(d.task.status)
          : d.task.status === 'running' && d.execution.messages?.some((m) => m.role === 'user')
      )
        return d;
      await sleep(1000);
    }
    throw Error('Native DPH acceptance deadline exceeded.');
  }
  const save = async () => {
    evidence.finishedAt = new Date().toISOString();
    evidence.realNativePrompts = ctx.promptAttempts.length;
    evidence.originalSessionMetadata = compare(
      ctx.sessionsBefore,
      await metadata(join(home, 'sessions')),
    );
    evidence.formalRelayConfigMetadata = compare(
      ctx.relayBefore,
      await metadata('/Users/yumotu/.astral-agent'),
    );
    await writeFile(
      join(artifact, 'superagent-local-dph-2026-11-30.json'),
      JSON.stringify(evidence, null, 2) + '\n',
    );
    await writeFile(contextPath, JSON.stringify(ctx, null, 2), { mode: 0o600 });
  };
  try {
    const task = await req('/superagent/tasks', {
      id: randomUUID(),
      title: '演示数据 · DPH只读材料检查',
      input:
        '只调用一次 personal_workspace，mode="read"，path="README.md"。读取后用两句话报告公开演示标记和材料任务；不要列目录，不调用其他工具，不访问工作区以外的资料。',
    });
    const first = await wait(task.task.id);
    evidence.executions.push({
      kind: 'delegation',
      taskId: task.task.id,
      sessionId: first.execution.sessionId,
      status: first.task.status,
      report: first.task.report,
      usage: first.execution.usage,
      toolNames: first.execution.tools?.map((t) => t.name),
    });
    await save();
    assert.equal(first.task.status, 'succeeded', first.task.report);
    assert.match(first.task.report, /CORAL-42/);
    const plan = await req('/superagent/cycles', {
      id: randomUUID(),
      name: '演示数据 · 每日工作区变更清单',
      template: 'workspace',
      prompt:
        '只调用一次 personal_workspace，mode="read"，path="changes.csv"。据此用两句话报告变更与下一步，不执行任何命令，不使用其他工具。',
      cadence: 'daily',
      time: '23:59',
      timezone: 'Asia/Shanghai',
      target: { kind: 'server', runtime: 'DPH', projectId: ctx.workspaceId },
      enabled: true,
    });
    evidence.planId = plan.plan.id;
    app.store.db.prepare('DELETE FROM sessions WHERE user_id=?').run(ctx.account.user.id);
    const run = await app.personalSchedules.runNow(ctx.account.user.id, plan.plan.id, {
      id: randomUUID(),
    });
    for (let i = 0; i < 150; i++) {
      await app.superagentDph.refresh();
      const row = app.store.db
        .prepare('SELECT status FROM superagent_tasks WHERE owner=? AND id=?')
        .get(ctx.account.user.id, run.taskId);
      if (
        row &&
        ['succeeded', 'failed', 'unknown', 'cancelled', 'waiting_user'].includes(row.status)
      )
        break;
      await sleep(1000);
    }
    token = (
      await request(server, '', '/auth/login', {
        username: ctx.account.user.username,
        password: ctx.password,
      })
    ).token;
    const second = await wait(run.taskId);
    await app.personalSchedules.tick();
    const report = app.personalSchedules
      .snapshot(ctx.account.user.id)
      .runs.find((r) => r.id === run.id);
    const grant = app.store.db
      .prepare(
        'SELECT background,run_id,session_hash,authority_expires,created,allowlist FROM dsh_app_tasks WHERE owner=? AND conversation_id=?',
      )
      .get(ctx.account.user.id, run.taskId);
    evidence.executions.push({
      kind: 'periodic-background',
      runId: run.id,
      taskId: run.taskId,
      sessionId: second.execution.sessionId,
      status: report.status,
      summary: report.summary,
      usage: second.execution.usage,
      grant: {
        background: grant.background,
        runId: grant.run_id,
        noBrowserSession: grant.session_hash === '',
        durationMs: grant.authority_expires - grant.created,
        allowlist: JSON.parse(grant.allowlist),
      },
      notification: !!app.store.db
        .prepare(
          "SELECT 1 FROM app_notifications WHERE owner=? AND json_extract(payload,'$.target.runId')=?",
        )
        .get(ctx.account.user.id, run.id),
    });
    await save();
    assert.equal(report.status, 'succeeded', report.summary);
    const stopTask = await req('/superagent/tasks', {
      id: randomUUID(),
      title: '演示数据 · 验证停止',
      input: '只用纯文字详细说明这份演示工作区的整理原则，写2000字以上，不调用任何工具。',
    });
    const active = await wait(stopTask.task.id, false);
    const stoppedAt = new Date().toISOString();
    const stopped = await req(
      '/superagent/tasks/' + stopTask.task.id,
      { revision: active.task.revision },
      'DELETE',
    );
    await sleep(500);
    let native = await transport.read(active.execution.sessionId);
    for (let i = 0; i < 20 && native.passive?.running; i++) {
      await sleep(250);
      native = await transport.read(active.execution.sessionId);
    }
    evidence.stopped = {
      taskId: stopTask.task.id,
      sessionId: active.execution.sessionId,
      before: active.task.status,
      requestedAt: stoppedAt,
      after: stopped.task.status,
      nativeRunning: native.passive?.running,
      nativeActive: native.passive?.active,
      turnEnd: native.records
        .filter((r) => r.event?.type === 'turn/end')
        .map((r) => r.event.data.reason),
      usage: (await req('/superagent/dph/tasks/' + stopTask.task.id)).execution.usage,
    };
    assert.equal(stopped.task.status, 'cancelled');
    assert.ok(!native.passive?.running && !native.passive?.queue?.length);
    const sessionIds = new Set([ctx.probeId, ...ctx.promptAttempts.map((p) => p.sessionId)]);
    assert.ok(evidence.audit.every((a) => sessionIds.has(a.sessionId)));
    evidence.whitelist = {
      expectedNative: personalDphTools,
      observedNative: [...new Set(evidence.executions.flatMap((e) => e.toolNames ?? []))],
      allowedApp: ['agenda.list', 'briefing.read', 'cycles.list'],
      forbiddenAppVerifiedBy: 'tests/superagent-dph.test.mjs',
      noNewCredentialsConfigured: true,
    };
    const { chromium } = await import(process.env.ASTRAL_PLAYWRIGHT_MODULE || 'playwright-core');
    const browser = await chromium.launch({
      executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      headless: true,
    });
    try {
      for (const width of [1360, 375]) {
        const context = await browser.newContext({
          viewport: { width, height: 900 },
          timezoneId: 'Asia/Shanghai',
        });
        await context.addInitScript(
          ({ account, server, token }) => {
            if (location.origin === server) {
              sessionStorage.setItem(
                'astral.account',
                JSON.stringify({ ...account, server, token }),
              );
              localStorage.setItem('astral.appearance', 'dark');
              localStorage.setItem('astral.appearanceMode', 'dark');
            }
          },
          { account: ctx.account, server, token },
        );
        const page = await context.newPage();
        await page.goto(server + '/?demo=superagent');
        await page.getByRole('button', { name: /^跟进/ }).waitFor();
        await page.screenshot({ path: join(artifact, `local-dph-chat-${width}.png`) });
        await page.getByRole('button', { name: /^跟进/ }).click();
        await page.getByRole('tab', { name: '周期', exact: true }).click();
        // The same title appears in the recent-run summary and the plan heading;
        // target the visible plan card heading instead of the first DOM match.
        await page.locator('.sa-cycle-heading strong').filter({ hasText: '演示数据 · 每日工作区变更清单' }).first().waitFor();
        await page.screenshot({ path: join(artifact, `local-dph-cycles-${width}.png`) });
        await context.close();
      }
    } finally {
      await browser.close();
    }
    await save();
    console.log(JSON.stringify(evidence, null, 2));
  } catch (error) {
    evidence.error = error.message;
    await save();
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    await close(app);
  }
} else
  throw Error(
    'Usage: node scripts/verification/superagent-local-dph.mjs prepare|run <private-context-path> [artifact-dir]',
  );

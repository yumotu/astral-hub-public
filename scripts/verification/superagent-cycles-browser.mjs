// Authenticated HTTP/SQLite + deterministic Pi/device fixtures. This checks UI
// routing and state, not a physical phone or real external model.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { createApp } from '../../server/index.mjs';
const { chromium } = await import(process.env.ASTRAL_PLAYWRIGHT_MODULE || 'playwright-core');
const output = resolve(process.argv[2] || '/tmp/astral-cycles-ui');
await mkdir(output, { recursive: true });
const root = await mkdtemp(join(tmpdir(), 'astral-cycle-ui-'));
let app, browser;
const results = [];
let sourceCalls = 0;
try {
  const admin = 'cycle-ui-isolated-admin-' + randomUUID();
  app = await createApp({
    token: admin,
    dataDir: root,
    startBriefings: false,
    notifications: { start: false },
    piConfig: {
      url: 'http://fixture-pi',
      token: 'fixture',
      fetch: async (url, options) => {
        const path = new URL(url).pathname;
        if (path === '/schedules/pending') return Response.json({ runs: [] });
        if (path === '/projects')
          return Response.json({
            projects: [{ id: 'workspace', name: '验收项目', readOnly: false }],
          });
        if (path === '/run/stream') {
          sourceCalls++;
          return new Response(
            JSON.stringify({
              type: 'done',
              output: '合成验收报告：已整理三项待办与一项截止风险。没有读取或改动真实账号数据。',
              tools: [],
            }) + '\n',
            { headers: { 'Content-Type': 'application/x-ndjson' } },
          );
        }
        if (path === '/cancel') return Response.json({ ok: true });
        return Response.json({ ok: true });
      },
    },
  });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const server = 'http://127.0.0.1:' + app.server.address().port;
  async function req(path, token, input) {
    const res = await fetch(server + '/api' + path, {
      method: input ? 'POST' : 'GET',
      headers: {
        Authorization: 'Bearer ' + token,
        ...(input ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(input ? { body: JSON.stringify(input) } : {}),
    });
    const json = await res.json();
    assert.ok(res.ok, JSON.stringify({ path, code: res.status, json }));
    return json;
  }
  const owner = await req('/auth/bootstrap', admin, {
    username: 'cycleui',
    displayName: '隔离演示',
    password: 'isolated-ui-password',
    adminToken: admin,
  });
  const pairing = await req('/relay/pairing', owner.token, {});
  const device = await req('/relay/device/enroll', '', {
    code: pairing.code,
    name: '合成验收 Mac',
    platform: 'darwin',
    rootLabel: 'fixture',
    allowWrite: true,
  });
  const projectId = randomUUID();
  await req('/relay/device/workspace/announce', device.token, {
    version: 2,
    projects: [
      {
        id: projectId,
        name: '测试项目',
        allowWrite: true,
        allowExecute: true,
        permissions: ['file.read', 'file.write', 'terminal.execute', 'computer.background'],
      },
    ],
    capabilities: ['cancellation', 'conversation_handoff_v1'],
  });
  browser = await chromium.launch({
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true,
  });
  for (const width of [1360, 375, 320])
    for (const theme of ['light', 'dark']) {
      const context = await browser.newContext({
        viewport: { width, height: 900 },
        timezoneId: 'Asia/Shanghai',
        colorScheme: theme,
      });
      await context.addInitScript(
        ({ account, theme }) => {
          if (location.origin === account.server) {
            sessionStorage.setItem('astral.account', JSON.stringify(account));
            localStorage.setItem('astral.appearance', theme);
            localStorage.setItem('astral.appearanceMode', theme);
            // The floating pet is draggable and its scope key is only known after
            // login; hide its hit area for deterministic UI checks (product UI unchanged).
            const style = document.createElement('style');
            style.textContent = '.pet-overlay{display:none!important}';
            document.addEventListener('DOMContentLoaded', () => document.head.appendChild(style));
          }
        },
        { account: { ...owner, server }, theme },
      );
      const page = await context.newPage();
      page.setDefaultTimeout(18000);
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(server + '/?demo=superagent&view=legacy');
      // 手机宽度下管家页的页头由顶栏上的「个人助理」按钮代替，从那里打开跟进面板。
      if (width <= 768) await page.locator('.page-section-trigger').click();
      else await page.getByRole('button', { name: /^跟进/ }).click();
      await page.getByRole('tab', { name: '周期', exact: true }).click();
      assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), theme);
      const panel = page.getByRole('region', { name: '周期计划管理' });
      await panel.getByRole('button', { name: '日程与待办', exact: true }).click();
      // This fixture intentionally tests the explicit compatibility runtime.
      await panel.getByRole('combobox', { name: '固定执行目标', exact: true }).selectOption('server:');
      const name = `验收计划 ${width} ${theme}`;
      await panel.getByRole('textbox', { name: '名称', exact: true }).fill(name);
      await panel.getByRole('button', { name: '保存计划', exact: true }).click();
      const card = panel.locator('.sa-cycle').filter({ hasText: name });
      await card.getByRole('button', { name: '立即运行', exact: true }).click();
      const report = panel.locator('.sa-cycle-report').filter({ hasText: name });
      await report.getByText(/已完成/).waitFor();
      await report.locator('summary').click();
      await report.getByText(/合成验收报告/).waitFor();
      await card.getByRole('button', { name: '编辑', exact: true }).click();
      await panel.getByRole('textbox', { name: '名称', exact: true }).fill(name + ' 已编辑');
      await panel.getByRole('button', { name: '保存计划', exact: true }).click();
      await card.getByRole('button', { name: '暂停', exact: true }).click();
      await card.getByText('已暂停', { exact: true }).waitFor();
      await card.getByRole('button', { name: '恢复', exact: true }).click();
      await card.getByText('已启用', { exact: true }).waitFor();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      assert.ok(await panel.evaluate((node) => node.scrollWidth <= node.clientWidth + 1));
      await page.screenshot({ path: join(output, `cycles-${width}-${theme}.png`), fullPage: true });
      const records = await req('/superagent/cycles', owner.token);
      const run = records.runs.find((r) => r.title === name);
      assert.ok(run);
      await card.getByRole('button', { name: '删除', exact: true }).click();
      const deleteConfirm = card.getByRole('alert').filter({ hasText: '确认删除计划' });
      await deleteConfirm.waitFor();
      await deleteConfirm.getByRole('button', { name: '确认删除', exact: true }).click();
      await card.waitFor({ state: 'detached' });
      assert.ok(await report.isVisible());
      await report.getByRole('button', { name: '执行对话', exact: true }).click();
      const source = await page.evaluate(
        (key) => JSON.parse(localStorage.getItem(key)),
        'astral.assistant.unified:' + JSON.stringify([server, owner.user.id]),
      );
      assert.deepEqual(source, { origin: 'server', nativeId: run.conversationId });
      assert.deepEqual(errors, []);
      results.push({
        width,
        theme,
        checks: [
          'templates',
          'create',
          'run',
          'report',
          'edit',
          'pause',
          'resume',
          'delete-retains-report',
          'source-conversation',
        ],
        errors,
        overflow: false,
      });
      await context.close();
    }
  // A scheduled computer request must surface in the same chat even when the
  // selected runtime is Pi. An ordinary authorization question stays a Pi task.
  const context = await browser.newContext({ viewport: { width: 375, height: 900 } });
  await context.addInitScript(
    (account) => {
      if (location.origin === account.server)
        sessionStorage.setItem('astral.account', JSON.stringify(account));
    },
    { ...owner, server },
  );
  const page = await context.newPage();
  page.setDefaultTimeout(18000);
  await page.goto(server + '/?demo=superagent&view=legacy');
  await page.getByRole('combobox', { name: '执行器', exact: true }).selectOption('Pi');
  const text = page.getByRole('textbox', { name: '和 SuperAgent 对话' });
  await text.fill('授权机制怎么配置');
  await page.getByRole('button', { name: '发送给 SuperAgent' }).click();
  await page
    .getByText('已交给助手处理，进展会在这里持续更新。', { exact: true })
    .waitFor();
  const plan = await req('/superagent/cycles', owner.token, {
    id: randomUUID(),
    name: '后台权限验收',
    template: 'custom',
    prompt: '合成权限验收，不调用外部服务。',
    cadence: 'daily',
    time: '23:59',
    timezone: 'Asia/Shanghai',
    enabled: true,
    target: {
      kind: 'computer',
      deviceId: device.deviceId,
      projectId,
      access: 'edit',
      execute: true,
    },
  });
  await req('/superagent/cycles/' + plan.plan.id + '/run', owner.token, { id: randomUUID() });
  const approval = page.getByRole('region', { name: '待授权的电脑操作' });
  await approval.waitFor();
  await approval.locator('.superagent-approval-context p').filter({ hasText: /独立的后台授权/ }).first().waitFor({ state: 'attached' });
  assert.match(await approval.locator('.superagent-computer-approval small').filter({ hasText: '仅用于这条周期计划' }).first().innerText(), /仅用于这条周期计划/);
  await text.fill('授权1分钟');
  await page.getByRole('button', { name: '发送给 SuperAgent' }).click();
  await approval.waitFor({ state: 'detached' });
  const job = (await req('/relay/device/workspace/jobs/poll?capacity=2', device.token)).job;
  assert.equal(job.authorization.backgroundPlanId, plan.plan.id);
  // Deterministically advance queued -> running after the browser captures the
  // version and before the revoke reaches SQLite. The grant must not change.
  const revocations = [];
  await page.route('**/api/superagent/computer/authorize', async route => {
    const input = route.request().postDataJSON();
    assert.equal(input.text, '撤销授权');
    const current = (await req('/superagent/tasks', owner.token)).tasks.find(t => t.id === input.taskId);
    assert.equal(current.authorization.backgroundPlanId, plan.plan.id);
    const response = await route.fetch();
    revocations.push({ requested: input.revision, current: current.revision, status: response.status() });
    await writeFile(join(output, 'revocations.json'), JSON.stringify(revocations));
    await route.fulfill({ response });
  });
  await text.fill('撤销授权');
  await page.getByRole('button', { name: '发送给 SuperAgent' }).click();
  await page.getByText('已撤销对应电脑授权。', { exact: true }).waitFor();
  assert.ok(revocations.length >= 1 && revocations.length <= 2);
  assert.equal(revocations.at(-1).status, 200);
  assert.equal(
    (await req('/relay/device/heartbeat', device.token, { jobId: job.id })).cancelled,
    true,
  );
  results.push({
    width: 375,
    checks: [
      'ordinary-question-not-intercepted',
      'scheduled-approval-in-Pi-chat',
      'natural-language-background-minute',
      'natural-language-revoke',
    ],
    overflow: false,
  });
  await context.close();
  await writeFile(
    join(output, 'results.json'),
    JSON.stringify(
      {
        execution:
          'isolated HTTP/SQLite with synthetic model/device; headless Chrome, not physical phones',
        sourceCalls,
        results,
      },
      null,
      2,
    ) + '\n',
  );
  console.log(JSON.stringify(results));
} finally {
  await browser?.close();
  if (app) {
    app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
  }
  await rm(root, { recursive: true, force: true });
}

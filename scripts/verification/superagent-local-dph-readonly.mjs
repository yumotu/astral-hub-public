// Re-open only the already-generated isolated acceptance account; never prompt.
import assert from 'node:assert/strict';
import { readFile, writeFile, lstat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createApp } from '../../server/index.mjs';
import { readLocalDphConfig, createLocalDphClient } from '../../server/local-dph-client.mjs';
import { createPersonalDphTransport } from '../../server/personal-dph-transport.mjs';
const contextPath = resolve(process.argv[2]),
  artifact = resolve(process.argv[3]);
assert.equal((await lstat(contextPath)).mode & 0o777, 0o600);
const ctx = JSON.parse(await readFile(contextPath, 'utf8'));
const evidencePath = join(artifact, 'superagent-local-dph-2026-11-30.json');
const evidence = JSON.parse(await readFile(evidencePath, 'utf8'));
const config = await readLocalDphConfig(ctx.configPath);
const client = createLocalDphClient(config);
const transport = createPersonalDphTransport(config);
process.env.SUPERAGENT_LOCAL_DPH_CONFIG = ctx.configPath;
// Count native turns and model steps from these three new sessions only.
evidence.nativeUsage = [];
for (const p of ctx.promptAttempts) {
  const h = await client.history(p.sessionId, 100);
  const events = h.records.map((r) => r.event).filter(Boolean);
  const samples = events
    .filter((e) => e.type === 'assistant/message' && e.data.usage)
    .map((e) => e.data.usage);
  evidence.nativeUsage.push({
    sessionId: p.sessionId,
    nativeTurns: events.filter((e) => e.type === 'turn/start').length,
    modelSteps: events.filter((e) => e.type === 'step/start').length,
    completedUsageSamples: samples,
    turnEnd: events
      .filter((e) => e.type === 'turn/end')
      .map((e) => ({ at: new Date(e.time).toISOString(), reason: e.data.reason })),
    hasPromptCommandText: events.some(
      (e) =>
        e.type === 'command/run' &&
        e.data.name === 'astral-dispatch' &&
        Object.hasOwn(e.data, 'args'),
    ),
  });
}
evidence.usageSummary = {
  nativeTurns: evidence.nativeUsage.reduce((n, x) => n + x.nativeTurns, 0),
  modelSteps: evidence.nativeUsage.reduce((n, x) => n + x.modelSteps, 0),
  reportedTokens: Object.fromEntries(
    ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'totalTokens'].map(
      (k) => [
        k,
        evidence.nativeUsage
          .flatMap((x) => x.completedUsageSamples)
          .reduce((n, u) => n + (u[k] ?? 0), 0),
      ],
    ),
  ),
  cancelledTurnUsage:
    'Provider did not return a usage sample for the aborted third turn; it is unknown, not zero.',
  cost: 'Not supplied by native usage samples; no inferred fee.',
};
const source = {
  ...transport,
  async prompt() {
    throw Error('Read-only evidence pass forbids prompts.');
  },
  async create() {
    throw Error('Read-only evidence pass forbids new sessions.');
  },
};
const app = await createApp({
  token: ctx.admin,
  dataDir: join(ctx.root, 'data'),
  startBriefings: false,
  startPersonalSchedules: false,
  startSuperagentDph: false,
  notifications: { start: false },
  superagentDphTransport: source,
  superagentDphEndpoint: 'http://127.0.0.1:' + ctx.port + '/api/agent/dsh/app-access',
});
await new Promise((r) => app.server.listen(ctx.port, '127.0.0.1', r));
const server = 'http://127.0.0.1:' + ctx.port;
let browser;
try {
  const login = await fetch(server + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: ctx.account.user.username, password: ctx.password }),
  });
  assert.ok(login.ok);
  const account = await login.json();
  const { chromium } = await import(process.env.ASTRAL_PLAYWRIGHT_MODULE || 'playwright-core');
  browser = await chromium.launch({
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true,
  });
  evidence.sourceScreenshots = [];
  for (const width of [1360, 375]) {
    const context = await browser.newContext({
      viewport: { width, height: 900 },
      timezoneId: 'Asia/Shanghai',
    });
    await context.addInitScript(
      ({ account, server }) => {
        if (location.origin === server) {
          sessionStorage.setItem('astral.account', JSON.stringify({ ...account, server }));
          localStorage.setItem('astral.appearance', 'dark');
          localStorage.setItem('astral.appearanceMode', 'dark');
        }
      },
      { account, server },
    );
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(server + '/?demo=superagent&view=legacy');
    const bubble = page
      .locator('.superagent-chat-bubble')
      .filter({ hasText: /CORAL-42/ })
      .first();
    await bubble.getByRole('button', { name: '查看执行对话', exact: true }).click();
    const modal = page.getByRole('dialog', { name: 'DPH 执行对话', exact: true });
    await modal
      .getByText(/CORAL-42/)
      .first()
      .waitFor();
    // Localized tool labels; raw identifiers live in the collapsed technical trace.
    await modal.getByRole('list', { name: '处理过程' }).getByText('查阅工作区资料', { exact: true }).waitFor();
    assert.ok(await modal.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
    assert.deepEqual(errors, []);
    const file = `local-dph-execution-${width}.png`;
    await page.screenshot({ path: join(artifact, file) });
    evidence.sourceScreenshots.push({
      width,
      height: 900,
      path: file,
      pageErrors: errors,
      sourceSession: evidence.executions[0].sessionId,
    });
    await context.close();
  }
  await writeFile(evidencePath, JSON.stringify(evidence, null, 2) + '\n');
  console.log(
    JSON.stringify(
      { usage: evidence.usageSummary, screenshots: evidence.sourceScreenshots },
      null,
      2,
    ),
  );
} finally {
  await browser?.close();
  app.server.closeAllConnections();
  await new Promise((r) => app.server.close(r));
}

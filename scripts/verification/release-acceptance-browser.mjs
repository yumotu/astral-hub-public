import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { chromePath, loadChromium } from './offline-app.mjs';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const plugin = 'examples/plugins/release-acceptance';
const demo = new URL('../../' + plugin + '/ui/index.html', import.meta.url);
const states = (view) => view.locator('#stages .status').allTextContents();
const empty = Array(5).fill('未核验');
const complete = Array(5).fill('已完成');
const mixed = ['已完成', '已完成', '运行中', '待人工确认', '未核验'];
const mismatch = ['已完成', '未核验', '运行中', '未核验', '未核验'];
const snapshot = (view) => view.locator('main').innerText();

const identity = { version: '0.0.2-demo', commit: 'a'.repeat(40) };
const sha256 = 'b'.repeat(64);
const signerSha256 = 'c'.repeat(64);
const record = { ...identity, artifactSha256: sha256, state: 'completed', ref: 'LOCAL-001' };
const allStages = {
  schemaVersion: 1,
  target: { ...identity, artifact: { name: 'demo.apk', sha256, signerSha256 } },
  stages: {
    build: { ...record, ref: '<img src="https://example.invalid/">' },
    signature: { ...record, signerSha256: signerSha256.toUpperCase() },
    emulator: { ...record },
    device: { ...record },
    publish: { ...record },
  },
};
const receiptScope = { repo: 'demo/release-receipt', runId: '9007199254740993' };
const releaseStages = { ...record, ...receiptScope, attempt: 2, artifactId: '701' };
const receiptJob = { id: '601', name: 'Android 构建', state: 'success' };
const receiptArtifact = { id: '701', name: 'demo-android.apk', sha256 };
const firstAttempt = {
  attempt: 1,
  jobs: [{ ...receiptJob, name: '首次构建' }],
  artifacts: [{ ...receiptArtifact, sha256: '1'.repeat(64) }],
  stages: { build: { ...identity, jobId: '601', state: 'completed', ref: 'CI-ATTEMPT-1' } },
};
const secondAttempt = {
  attempt: 2,
  jobs: [receiptJob],
  artifacts: [receiptArtifact],
  stages: {
    build: { ...identity, jobId: '601', state: 'completed', ref: 'CI-ATTEMPT-2' },
    publish: { ...releaseStages, ref: 'RELEASE-ATTEMPT-2' },
    deploy: { ...releaseStages, attempt: 1, ref: 'DEPLOY-WRONG-ATTEMPT' },
  },
};
const runOnly = {
  jobs: [{ ...receiptJob, id: '699', name: '仅有 run 的构建' }],
  artifacts: [{ ...receiptArtifact, id: '799', sha256: '9'.repeat(64) }],
  stages: {
    build: { ...identity, jobId: '699', state: 'completed', ref: 'CI-RUN-ONLY' },
    deploy: { ...releaseStages, ref: 'DEPLOY-RUN-ONLY' },
  },
};
const orphanAttempt = {
  attempt: 3,
  stages: {
    build: { ...runOnly.stages.build, ref: 'CI-LINKS-UNKNOWN-JOB' },
    publish: { ...releaseStages, attempt: 3, ref: 'RELEASE-LINKS-OTHER-ATTEMPT' },
  },
};
const conflict = {
  attempt: '2',
  jobs: [{ ...receiptJob, id: 601, state: 'failure' }],
  artifacts: [{ ...receiptArtifact, sha256: '2'.repeat(64) }],
  stages: { build: { ...secondAttempt.stages.build, ref: 'CI-ATTEMPT-2-CONFLICT' } },
};
const receipt = (...receipts) => ({
  schemaVersion: 2,
  ...receiptScope,
  target: allStages.target,
  receipts,
});
const receiptEmpty = [...empty, '未核验'];

async function screenshot(page, name) {
  const dir = process.env.ASTRAL_RELEASE_ACCEPTANCE_SCREENSHOTS;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await page.screenshot({ path: join(dir, `${name}.png`), fullPage: true });
}

async function checkReceipts(view, page, prefix) {
  const attempt = view.locator('#attempt');
  const options = () => attempt.locator('option').allTextContents();
  const evidence = view.locator('#receipt-evidence');
  const expectArtifact = async (id, digests) => {
    const observations = await evidence
      .locator(`[data-evidence="artifact:${id}"] [data-observation]`)
      .allTextContents();
    assert.equal(observations.length, digests.length);
    for (const [index, digest] of digests.entries())
      assert.ok(observations[index].includes(digest));
  };
  await view.getByRole('button', { name: '载入合成回执', exact: true }).click();
  assert.equal(await attempt.inputValue(), '');
  assert.deepEqual(await options(), [
    '选择 attempt',
    'Attempt 1',
    'Attempt 2',
    '未知 attempt · 未核验',
  ]);
  assert.deepEqual(await states(view), receiptEmpty);
  await attempt.selectOption('2');
  assert.deepEqual(await states(view), ['已完成', ...receiptEmpty.slice(1)]);
  assert.equal(await evidence.getByText('作业 ID 312', { exact: true }).count(), 1);

  await choose(
    view,
    receipt(runOnly, secondAttempt, firstAttempt, orphanAttempt),
    '已导入本地回执',
  );
  assert.equal(await attempt.inputValue(), '');
  assert.equal(
    await view.locator('#run-scope').textContent(),
    'demo/release-receipt · run 9007199254740993',
  );
  assert.deepEqual(await options(), [
    '选择 attempt',
    'Attempt 1',
    'Attempt 2',
    'Attempt 3',
    '未知 attempt · 未核验',
  ]);
  await attempt.selectOption('1');
  await expectArtifact('701', ['1'.repeat(64)]);
  assert.match(await evidence.locator('[data-evidence="job:601"]').textContent(), /首次构建/);
  assert.equal(await evidence.locator('[data-evidence="job:699"]').count(), 0);
  assert.deepEqual(await states(view), ['已完成', ...receiptEmpty.slice(1)]);
  await screenshot(page, `${prefix}-attempt-1`);

  await attempt.selectOption('2');
  await expectArtifact('701', [sha256]);
  assert.match(await evidence.locator('[data-evidence="job:601"]').textContent(), /Android 构建/);
  assert.doesNotMatch(await evidence.textContent(), /首次构建|仅有 run/);
  assert.deepEqual(await states(view), [
    '已完成',
    '未核验',
    '未核验',
    '未核验',
    '已完成',
    '未核验',
  ]);
  assert.match(await view.locator('[data-stage="deploy"] p').textContent(), /仓库、run 和 attempt/);
  if (prefix === 'host-receipt') {
    await view.locator('#stages').evaluate((list) => list.scrollIntoView({ block: 'end' }));
    await screenshot(page, `${prefix}-attempt-2-stages`);
  }
  const selectionSnapshot = await snapshot(view);
  await choose(
    view,
    receipt(runOnly, secondAttempt, firstAttempt, orphanAttempt),
    '已导入本地回执',
  );
  assert.equal(await snapshot(view), selectionSnapshot);
  await choose(
    view,
    receipt({
      ...secondAttempt,
      artifacts: [{ ...receiptArtifact, sha256: sha256.toUpperCase() }],
    }),
    '已导入本地回执',
  );
  assert.equal(await snapshot(view), selectionSnapshot);

  await attempt.selectOption('3');
  assert.deepEqual(await states(view), receiptEmpty);
  assert.match(await view.locator('[data-stage="build"] p').textContent(), /匹配的构建作业 ID/);
  assert.match(
    await view.locator('[data-stage="publish"] p').textContent(),
    /匹配的产物 ID 和 SHA-256/,
  );

  await attempt.selectOption('unknown');
  assert.deepEqual(await states(view), receiptEmpty);
  assert.match(await view.locator('#attempt-notice').textContent(), /未核验.*缺少 attempt/);
  assert.equal(await evidence.getByText('作业 ID 699', { exact: true }).count(), 1);
  assert.match(await evidence.textContent(), /DEPLOY-RUN-ONLY/);
  await expectArtifact('799', ['9'.repeat(64)]);
  await screenshot(page, `${prefix}-unknown-attempt`);

  await attempt.selectOption('2');
  await choose(view, receipt(conflict, conflict), '已导入本地回执');
  assert.equal(await attempt.inputValue(), '2');
  assert.deepEqual(await states(view), receiptEmpty);
  assert.match(await view.locator('#attempt-notice').textContent(), /证据存在冲突/);
  await expectArtifact('701', [sha256, '2'.repeat(64)]);
  const jobs = await evidence
    .locator('[data-evidence="job:601"] [data-observation]')
    .allTextContents();
  assert.deepEqual(jobs, ['Android 构建 · success', 'Android 构建 · failure']);
  assert.equal(
    await evidence.locator('[data-evidence="stage:build"] [data-observation]').count(),
    2,
  );
  assert.match(await evidence.textContent(), /CI-ATTEMPT-2-CONFLICT/);
  const conflictSnapshot = await snapshot(view);
  const conflictEvidence = await evidence.innerText();
  await choose(view, receipt(conflict), '已导入本地回执');
  assert.equal(await snapshot(view), conflictSnapshot);
  await choose(view, receipt({ attempt: 0 }), 'attempt 须为正整数');
  assert.deepEqual(await states(view), receiptEmpty);
  await expectArtifact('701', [sha256, '2'.repeat(64)]);
  await choose(view, receipt(conflict), '已导入本地回执');
  assert.equal(await snapshot(view), conflictSnapshot);
  await screenshot(page, `${prefix}-attempt-conflict`);

  await attempt.selectOption('1');
  assert.deepEqual(await states(view), ['已完成', ...receiptEmpty.slice(1)]);
  await expectArtifact('701', ['1'.repeat(64)]);

  await choose(
    view,
    receipt({
      ...secondAttempt,
      attempt: 4,
      stages: {
        deploy: { ...releaseStages, attempt: 4, ref: 'DEPLOY-ATTEMPT-4' },
      },
    }),
    '已导入本地回执',
  );
  await attempt.selectOption('4');
  assert.deepEqual(await states(view), [...empty, '已完成']);
  assert.match(await view.locator('[data-stage="deploy"] p').textContent(), /DEPLOY-ATTEMPT-4/);

  await choose(view, { ...receipt(secondAttempt), repo: 'demo/another-repo' }, '已导入本地回执');
  assert.equal(await attempt.inputValue(), '');
  await attempt.selectOption('2');
  assert.deepEqual(await states(view), ['已完成', ...receiptEmpty.slice(1)]);
  assert.match(
    await view.locator('[data-stage="publish"] p').textContent(),
    /仓库、run 和 attempt/,
  );

  const evidenceAttempt = (attempt, publishRef, deployRef) => {
    const proof = { ...releaseStages, attempt };
    return {
      ...secondAttempt,
      attempt,
      stages: {
        build: secondAttempt.stages.build,
        publish: { ...proof, ref: publishRef },
        deploy: { ...proof, ref: deployRef },
      },
    };
  };
  const buildRef = secondAttempt.stages.build.ref;
  await choose(
    view,
    receipt(
      evidenceAttempt(5, ` ${buildRef} `, buildRef),
      evidenceAttempt(6, 'release-receipt.md', 'release-receipt.md'),
      evidenceAttempt(7, 'release-receipt.md#published', 'release-receipt.md#deployed'),
    ),
    '已导入本地回执',
  );
  for (const [number, reason, ref] of [
    ['5', /证据编号与构建阶段相同/, buildRef],
    ['6', /发布与部署需要可区分的证据编号/, 'release-receipt.md'],
  ]) {
    await attempt.selectOption(number);
    assert.deepEqual(await states(view), ['已完成', ...receiptEmpty.slice(1)]);
    for (const stage of ['publish', 'deploy']) {
      const detail = await view.locator(`[data-stage="${stage}"] p`).textContent();
      assert.match(detail, reason);
      assert.ok(detail.includes(ref));
    }
  }
  if (prefix === 'host-receipt') {
    await view.locator('#stages').evaluate((list) => list.scrollIntoView({ block: 'end' }));
    await screenshot(page, `${prefix}-shared-ref-unverified`);
  }
  await attempt.selectOption('7');
  assert.deepEqual(await states(view), [
    '已完成',
    '未核验',
    '未核验',
    '未核验',
    '已完成',
    '已完成',
  ]);
  assert.match(await view.locator('[data-stage="publish"] p').textContent(), /#published/);
  assert.match(await view.locator('[data-stage="deploy"] p').textContent(), /#deployed/);
  if (prefix === 'host-receipt') {
    await view.locator('#stages').evaluate((list) => list.scrollIntoView({ block: 'end' }));
    await screenshot(page, `${prefix}-distinct-ref-verified`);
  }
  await attempt.selectOption('4');

  await choose(view, allStages, '已导入本地摘要');
  assert.ok(await view.locator('#receipt').isHidden());
  assert.deepEqual(await states(view), complete);
  await choose(view, receipt(conflict), '已导入本地回执');
  assert.equal(await attempt.inputValue(), '4');
  await attempt.selectOption('2');
  assert.equal(await evidence.innerText(), conflictEvidence);
  assert.deepEqual(await states(view), receiptEmpty);
}

async function openBrowser(t, options = {}) {
  const chromium = await loadChromium();
  const browser = await chromium.launch({ executablePath: chromePath, headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ serviceWorkers: 'block', ...options });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  return { context, page };
}

async function choose(view, contents, expectedNotice) {
  await view.locator('#file').setInputFiles({
    name: 'summary.json',
    mimeType: 'application/json',
    buffer: Buffer.isBuffer(contents) ? contents : Buffer.from(JSON.stringify(contents)),
  });
  await view.getByRole('status').filter({ hasText: expectedNotice }).waitFor();
}

test('Mock Demo opens from disk and handles local evidence, errors and repeated selection', async (t) => {
  const { page, context } = await openBrowser(t, { viewport: { width: 320, height: 700 } });
  const outbound = [];
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await context.route(/^https?:/, (route) => {
    outbound.push(route.request().url());
    return route.abort();
  });
  await page.goto(demo.href);
  assert.match(await page.getByRole('status').textContent(), /尚未导入/);
  assert.deepEqual(await states(page), empty);

  await page.getByRole('button', { name: '载入合成样例', exact: true }).click();
  assert.deepEqual(await states(page), mixed);
  assert.match(await page.getByRole('status').textContent(), /合成样例/);
  assert.equal(await page.locator('#total').textContent(), '2 / 5 已完成');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);

  const screenshotDir = process.env.ASTRAL_RELEASE_ACCEPTANCE_SCREENSHOTS;
  if (screenshotDir) {
    await mkdir(screenshotDir, { recursive: true });
    await page.screenshot({ path: join(screenshotDir, 'mock-320-light.png'), fullPage: true });
    await page.setViewportSize({ width: 1200, height: 850 });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.screenshot({ path: join(screenshotDir, 'mock-1200-dark.png'), fullPage: true });
  }

  await page.getByRole('button', { name: '查看不匹配样例' }).click();
  assert.deepEqual(await states(page), mismatch);
  for (const [stage, reason] of [
    ['signature', /证书 SHA-256 与预期不一致/],
    ['device', /安装包 SHA-256 与目标不一致/],
    ['publish', /版本或 commit 与目标不一致/],
  ]) {
    assert.match(await page.locator(`[data-stage="${stage}"] p`).textContent(), reason);
  }

  await choose(page, allStages, '已导入本地摘要');
  assert.deepEqual(await states(page), complete);
  assert.equal(await page.locator('#stages img').count(), 0);
  assert.match(await page.locator('[data-stage="build"] p').textContent(), /<img src=/);
  const first = await snapshot(page);
  await choose(page, allStages, '已导入本地摘要');
  assert.equal(await snapshot(page), first);

  const wrong = structuredClone(allStages);
  wrong.stages.build.version = '0.0.1-demo';
  wrong.stages.signature.signerSha256 = '';
  wrong.stages.emulator.artifactSha256 = 'b'.repeat(63);
  wrong.stages.device.state = 'manual';
  wrong.stages.device.artifactSha256 = 'f'.repeat(64);
  delete wrong.stages.publish.ref;
  await choose(page, wrong, '已导入本地摘要');
  assert.deepEqual(await states(page), empty);
  assert.equal(await page.locator('#total').textContent(), '0 / 5 已完成');

  const noPackage = structuredClone(allStages);
  delete noPackage.target.artifact;
  await choose(page, noPackage, '已导入本地摘要');
  assert.deepEqual(await states(page), ['已完成', ...empty.slice(1)]);
  assert.match(await page.locator('[data-stage="signature"] p').textContent(), /目标缺少/);

  const invalidTarget = structuredClone(allStages);
  invalidTarget.target.commit = 'abcdef0';
  for (const [input, notice] of [
    [invalidTarget, '完整的 40 位 Git commit'],
    [{ ...allStages, schemaVersion: 3 }, '摘要格式有误'],
    [Buffer.from('{'), '无法解析文件'],
    [Buffer.from([0xff]), '有效的 UTF-8 JSON'],
    [Buffer.alloc(64 * 1024 + 1), '文件超过 64 KiB'],
  ]) {
    await choose(page, allStages, '已导入本地摘要');
    await choose(page, input, notice);
    assert.deepEqual(await states(page), empty);
    assert.ok(await page.locator('#total').isHidden());
    assert.ok(await page.locator('#target').isHidden());
  }

  // A late file read may not replace a newer sample selection.
  await page.evaluate(() => {
    const read = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = function () {
      return new Promise((resolve, reject) => {
        window.finishFileRead = () => read.call(this).then(resolve, reject);
      });
    };
  });
  await choose(page, allStages, '正在读取本地摘要');
  await page.getByRole('button', { name: '载入合成样例', exact: true }).click();
  await page.evaluate(async () => {
    await window.finishFileRead();
  });
  assert.deepEqual(await states(page), mixed);

  await page.getByRole('button', { name: '清空', exact: true }).click();
  assert.deepEqual(await states(page), empty);
  await page.reload();
  assert.deepEqual(await states(page), empty);
  assert.deepEqual(errors, []);
  assert.deepEqual(outbound, []);
});

test('Mock Demo selects precise CI attempts and keeps conflicts and unknown evidence visible', async (t) => {
  const { page, context } = await openBrowser(t, { viewport: { width: 375, height: 900 } });
  const outbound = [];
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await context.route(/^https?:/, (route) => {
    outbound.push(route.request().url());
    return route.abort();
  });
  await page.goto(demo.href);
  assert.ok(await page.locator('#receipt').isHidden());
  assert.deepEqual(await states(page), empty);
  await checkReceipts(page, page, 'mock-receipt');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 375);
  await page.getByRole('button', { name: '清空', exact: true }).click();
  assert.ok(await page.locator('#receipt').isHidden());
  assert.deepEqual(await states(page), empty);
  await choose(page, receipt(secondAttempt), '已导入本地回执');
  assert.deepEqual(await page.locator('#attempt option').allTextContents(), [
    '选择 attempt',
    'Attempt 2',
  ]);
  await page.reload();
  assert.ok(await page.locator('#receipt').isHidden());
  assert.deepEqual(errors, []);
  assert.deepEqual(outbound, []);
});

test('local host imports the real package and loads its permissionless sandboxed iframe', async (t) => {
  // Close browser connections before the fixture waits for its HTTP server to stop.
  const { context, page } = await openBrowser(t);
  const { pluginApp } = await import('../../tests/fixtures/plugin-app.mjs');
  let externalServiceCalls = 0;
  const denyExternal = async () => {
    externalServiceCalls++;
    assert.fail('unexpected external service call');
  };
  const host = await pluginApp(t, {
    now: Date.now,
    startBriefings: false,
    startInvestmentScheduler: false,
    startFocusRadar: false,
    notifications: { start: false },
    piConfig: { url: '', token: '', fetch: denyExternal },
    terminalConfig: { url: '', token: '', fetch: denyExternal },
    aiConfig: { apiKey: 'synthetic-only', model: 'synthetic-only', fetch: denyExternal },
    dshRemote: { enabled: false, chatEnabled: false, fetch: denyExternal },
  });
  const temp = await mkdtemp(join(tmpdir(), 'astral-release-acceptance-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const path = join(temp, 'release-acceptance.astral-plugin');
  await promisify(execFile)(process.execPath, ['scripts/pack-plugin.mjs', plugin, path], {
    cwd: repo,
  });
  const digest = createHash('sha256')
    .update(await readFile(path))
    .digest('hex');

  const origin = host.base();
  await context.route(/^https?:/, (route) => {
    return new URL(route.request().url()).origin === origin ? route.continue() : route.abort();
  });
  await context.addInitScript(
    ({ origin, account }) => {
      if (self === top && location.origin === origin) {
        sessionStorage.setItem('astral.account', JSON.stringify({ ...account, server: origin }));
        localStorage.setItem('release-acceptance-test', 'top-only');
      }
    },
    { origin, account: host.owner },
  );
  const open = (pathname) => page.goto(origin + pathname, { waitUntil: 'domcontentloaded' });
  await open('/');
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('button', { name: '载入或管理插件' })
    .click();
  await page.getByRole('button', { name: '导入插件包', exact: true }).click();

  const preview = page.waitForResponse((r) => r.url() === origin + '/api/plugin-packages/imports');
  await page.locator('.plugin-packages-dropzone-input').setInputFiles(path);
  const staged = await preview;
  assert.equal(staged.status(), 200);
  const details = await staged.json();
  assert.equal(details.sha256, digest);
  assert.deepEqual(details.permissions, []);
  assert.deepEqual(
    details.functions.map((fn) => fn.expose),
    [['page']],
  );
  assert.equal((await host.list()).body.packages.length, 0);

  const confirmed = page.waitForResponse(
    (r) => r.url().endsWith('/confirm') && r.request().method() === 'POST',
  );
  await page.getByRole('button', { name: '确认导入', exact: true }).click();
  assert.equal((await confirmed).status(), 200);
  const registered = (await host.list()).body.packages;
  assert.equal(registered.length, 1);
  assert.equal(registered[0].id, 'release-acceptance');
  assert.equal(registered[0].version, '1.1.0');
  assert.equal(registered[0].sha256, digest);
  assert.deepEqual(registered[0].permissions, {});

  const requests = [];
  page.on('request', (request) => requests.push(request));
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page
    .locator('[data-package="release-acceptance"]')
    .getByRole('button', { name: '打开页面' })
    .click();
  const iframe = page.locator('.plugin-page-embed iframe');
  assert.equal(await iframe.getAttribute('sandbox'), 'allow-scripts');
  assert.equal(await iframe.getAttribute('referrerpolicy'), 'no-referrer');
  const child = await (await iframe.elementHandle()).contentFrame();
  await child.getByRole('heading', { name: '发布验收' }).waitFor();
  await page.locator('.plugin-page-skeleton').waitFor({ state: 'detached' });
  assert.deepEqual(await states(child), empty);
  const isolation = await child.evaluate(() => {
    function denied(read) {
      try {
        read();
        return false;
      } catch (error) {
        return error.name === 'SecurityError';
      }
    }
    return {
      parent: denied(() => parent.document),
      storage: denied(() => localStorage.getItem('release-acceptance-test')),
      cookies: denied(() => document.cookie),
    };
  });
  assert.deepEqual(isolation, { parent: true, storage: true, cookies: true });
  const response = await page.request.get(child.url());
  assert.match(response.headers()['content-security-policy'], /connect-src 'none'/);
  assert.equal(response.headers()['cache-control'], 'no-store');

  await child.getByRole('button', { name: '载入合成样例', exact: true }).click();
  assert.deepEqual(await states(child), mixed);
  await choose(child, allStages, '已导入本地摘要');
  assert.deepEqual(await states(child), complete);
  const first = await snapshot(child);
  await choose(child, allStages, '已导入本地摘要');
  assert.equal(await snapshot(child), first);
  await choose(child, Buffer.from('{'), '无法解析文件');
  assert.deepEqual(await states(child), empty);
  await page.setViewportSize({ width: 1360, height: 1140 });
  await checkReceipts(child, page, 'host-receipt');

  const frameRequests = requests.filter((request) => request.frame() === child);
  assert.deepEqual(
    [
      ...new Set(frameRequests.map((request) => new URL(request.url()).pathname.split('/').at(-1))),
    ].sort(),
    ['$bridge.js', 'app.js', 'evidence.js', 'index.html', 'receipts.js', 'style.css'],
  );
  assert.ok(
    frameRequests.every(
      (request) =>
        request.method() === 'GET' &&
        request.url().startsWith(origin + '/api/plugin-packages/release-acceptance/ui/s/'),
    ),
  );
  assert.equal(
    requests.filter((request) => new URL(request.url()).pathname.includes('/functions/')).length,
    0,
  );
  assert.equal(externalServiceCalls, 0);
  assert.deepEqual(errors, []);
});

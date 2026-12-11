// ASTRAL_PLAYWRIGHT_MODULE=... ASTRAL_ELECTRON_PATH=... node scripts/verification/personal-agent-browser.mjs <dist> <out>
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const distDir = resolve(process.argv[2] || join(repoRoot, 'dist'));
const output = resolve(process.argv[3] || join(tmpdir(), 'astral-pa-phase1'));
const assets = join(distDir, 'assets');
const electronOnly = process.argv.includes('--electron-only');
if (electronOnly) assert.ok(process.env.ASTRAL_ELECTRON_PATH, '需要 ASTRAL_ELECTRON_PATH');
const measureSeconds = Number(process.env.ASTRAL_PA_MEASURE_SECONDS || 30);
assert.ok(Number.isFinite(measureSeconds) && measureSeconds >= 1, '采样时长至少为 1 秒');
const paAssets = (await readdir(assets)).filter((name) =>
  /^PersonalAgentPage-.*\.(js|css)$/.test(name),
);
const budget = {};
for (const [ext, limit] of [
  ['js', 10 * 1024],
  ['css', 2 * 1024],
]) {
  const names = paAssets.filter((name) => name.endsWith('.' + ext));
  assert.equal(names.length, 1);
  const bytes = gzipSync(await readFile(join(assets, names[0]))).length;
  assert.ok(bytes <= limit, `${names[0]}: ${bytes} bytes (limit ${limit})`);
  budget[ext] = { name: names[0], bytes, limit };
}

function installCounters() {
  const proto = CanvasRenderingContext2D.prototype;
  const clearRect = proto.clearRect;
  const fill = proto.fill;
  const raf = requestAnimationFrame;
  const cancel = cancelAnimationFrame;
  const owners = new WeakSet();
  const pending = new Map();
  let executing;
  const counters = {
    samples: [],
    requests: 0,
    pending: () => [...pending.values()].filter((callback) => owners.has(callback)).length,
  };
  window.paCounters = counters;
  window.requestAnimationFrame = (callback) => {
    if (owners.has(callback)) counters.requests++;
    const id = raf((time) => {
      pending.delete(id);
      executing = callback;
      try {
        callback.call(window, time);
      } finally {
        executing = undefined;
      }
    });
    pending.set(id, callback);
    return id;
  };
  window.cancelAnimationFrame = (id) => {
    pending.delete(id);
    cancel(id);
  };
  const current = new WeakMap();
  proto.clearRect = function (...args) {
    if (this.canvas.closest('.pa-field')) {
      // Learn the stable scheduler callback from its first PA draw.
      if (executing && !owners.has(executing)) {
        owners.add(executing);
        counters.requests++;
      }
      const sample = { start: performance.now(), fills: 0, cpu: null };
      current.set(this, sample);
      counters.samples.push(sample);
    }
    return clearRect.apply(this, args);
  };
  proto.fill = function (...args) {
    const result = fill.apply(this, args);
    const sample = current.get(this);
    if (sample && ++sample.fills === 3) {
      sample.cpu = performance.now() - sample.start;
    }
    return result;
  };
}

const visualStates = [
  ['空闲', 'idle'],
  ['倾听', 'listening'],
  ['思考', 'thinking'],
  ['回复', 'speaking'],
  ['关怀', 'proactive'],
];
const results = { budget, browser: [], lifecycle: {}, performance: [], electron: [], startup: [] };
const chromium = await loadChromium();
await mkdir(output, { recursive: true });
const app = await startOfflineApp({ repoRoot, distDir, tag: 'personal-agent-phase1' });
let browser;
const frames = (page) =>
  page.evaluate(() => ({
    frames: window.paCounters.samples.length,
    requests: window.paCounters.requests,
    pending: window.paCounters.pending(),
  }));
async function zeroFrames(page, name) {
  await page.locator('.pa-field canvas').waitFor({ state: 'hidden' });
  const before = await frames(page);
  assert.equal(before.pending, 0, name);
  await page.waitForTimeout(350);
  const after = await frames(page);
  const delta = {
    draws: after.frames - before.frames,
    requests: after.requests - before.requests,
    pending: after.pending,
  };
  results.lifecycle[name] = delta;
  assert.deepEqual(delta, { draws: 0, requests: 0, pending: 0 }, name);
}
async function selectState(page, label, state) {
  await page
    .getByRole('group', { name: '粒子状态' })
    .getByRole('button', { name: label, exact: true })
    .press('Enter');
  const field = page.locator(`.pa-field[data-state="${state}"]`);
  await field.waitFor();
  return field;
}
async function assertNoOverflow(page, plannedWidth) {
  const { viewport, content } = await page.evaluate(() => ({
    viewport: window.innerWidth,
    content: document.documentElement.scrollWidth,
  }));
  if (plannedWidth !== undefined) {
    assert.equal(
      viewport,
      plannedWidth,
      `计划视口 ${plannedWidth}px，实际 ${viewport}px，页面宽 ${content}px`,
    );
  }
  assert.ok(content <= viewport, `页面发生横向溢出：页面宽 ${content}px，视口宽 ${viewport}px`);
}
async function attachDemoGuards(page, allowedOrigin) {
  const traffic = [];
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route(/^https?:/, (route) => {
    const url = new URL(route.request().url());
    if (url.origin === allowedOrigin && !url.pathname.startsWith('/api/')) return route.continue();
    traffic.push(url.pathname);
    return route.abort();
  });
  return { traffic, errors };
}

try {
  if (!electronOnly) {
    browser = await chromium.launch({ executablePath: chromePath, headless: true });
    for (const [width, height] of [
      [1360, 900],
      [375, 812],
      [320, 568],
      [812, 375],
    ]) {
      for (const theme of ['light', 'dark']) {
        const mobile = width <= 768 || height < 400;
        const name = `${width}x${height}-${theme}`;
        const context = await browser.newContext({
          viewport: { width, height },
          isMobile: mobile,
          hasTouch: mobile,
          deviceScaleFactor: mobile ? 2 : 1,
          colorScheme: theme,
          permissions: [],
        });
        try {
          await signInContext(context, { ...app, theme });
          await context.addInitScript(installCounters);
          const page = await context.newPage();
          page.setDefaultTimeout(8000);
          const { traffic, errors } = await attachDemoGuards(page, app.server);
          await page.goto(
            app.server + (theme === 'dark' ? '/?demo=superagent' : '/?demo=personal-agent'),
          );
          await page.getByRole('region', { name: '对话', exact: true }).waitFor();
          assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
          const root = page.locator('.pa-page');
          await assertNoOverflow(page, width);
          const composer = await root.locator('.pa-composer').boundingBox();
          assert.ok(composer && composer.y >= 0 && composer.y + composer.height <= height);
          await page.screenshot({ path: join(output, `home-${name}.png`), animations: 'disabled' });
          const trigger = root.getByRole('button', { name: '查看待确认事项' });
          await trigger.click();
          await page.getByRole('dialog', { name: '确认阅读计划' }).waitFor();
          await page.keyboard.press('Escape');
          await page.waitForFunction(
            () => document.activeElement?.getAttribute('aria-label') === '查看待确认事项',
          );
          const recall = root.getByRole('button', { name: '回忆', exact: true });
          await recall.click();
          const recallPanel = root.getByRole('dialog', { name: '回忆' });
          await recallPanel.getByRole('button', { name: '记忆', exact: true }).click();
          assert.equal(await root.locator('.pa-timeline li').count(), 1);
          await page.evaluate(() => window.scrollTo(0, 0));
          await page.screenshot({
            path: join(output, `chronicle-${name}.png`),
            animations: 'disabled',
          });
          await page.keyboard.press('Escape');
          await recallPanel.waitFor({ state: 'hidden' });
          await recall.evaluate((trigger) => {
            if (document.activeElement !== trigger) throw new Error('回忆关闭后焦点未恢复');
          });
          assert.equal(await root.locator('.pa-care, .pa-hero').count(), 0);
          assert.equal(
            await root.getByRole('region', { name: '对话' }).locator('.pa-inline').count(),
            3,
          );

          await root.locator('summary[aria-label="演示控制"]').click();
          const scenario = root.getByRole('combobox', { name: '场景', exact: true });
          const prompt = root.getByRole('textbox', { name: '给 Personal Agent 写消息' });
          const send = root.getByRole('button', { name: '发送消息' });
          await scenario.selectOption('empty');
          await root.getByText('目前没有需要你处理的关怀事项。').waitFor();
          await scenario.selectOption('error');
          await root.getByText(/暂时无法读取演示记录/).waitFor();
          await root.getByRole('button', { name: '重试', exact: true }).click();
          await trigger.waitFor();
          await scenario.selectOption('offline');
          await prompt.fill('离线时保留这段合成草稿');
          assert.equal(await send.isDisabled(), true);
          await root.getByRole('button', { name: '模拟重新连接' }).click();
          assert.equal(await prompt.inputValue(), '离线时保留这段合成草稿');
          await send.click();
          await root.getByText('正在思考', { exact: true }).waitFor();
          await root.getByText('正在回复', { exact: true }).waitFor();
          await root
            .locator('.pa-status')
            .filter({ hasText: /^空闲$/ })
            .waitFor();
          if (name === '1360x900-dark') {
            await prompt.fill('第二句合成消息');
            await prompt.press('Enter');
            const stream = root.getByRole('region', { name: '对话' });
            await stream.getByText('第二句合成消息').waitFor();
            assert.equal(await stream.getByText('离线时保留这段合成草稿').count(), 1);
            await stream.getByText('先确认最重要的一件事，再回到日程和最近记录。').nth(1).waitFor();
          }
          await scenario.selectOption('long');
          await root
            .getByRole('region', { name: '对话' })
            .getByText(/整理这周横跨多个项目/)
            .waitFor();
          await assertNoOverflow(page, width);
          await page.evaluate(() => window.scrollTo(0, 0));
          if (name === '320x568-dark')
            await page.screenshot({
              path: join(output, 'long-chinese-mobile.png'),
              fullPage: true,
            });
          await scenario.selectOption('normal');

          if (width === 1360 && theme === 'dark') {
            for (const [label, state] of visualStates) {
              const field = await selectState(page, label, state);
              if (state === 'idle') await zeroFrames(page, 'idle');
              if (state !== 'idle') {
                await field.locator('canvas').waitFor({ state: 'visible', timeout: 550 });
              }
              if (state === 'proactive') {
                // Take the frame while this one-shot is active and verify it settles.
                assert.ok(await field.locator('canvas').isVisible());
              }
              await field.screenshot({
                path: join(output, `particles-${state}.png`),
                timeout: 1500,
              });
              if (state === 'proactive') {
                await field.locator('canvas').waitFor({ state: 'hidden' });
                await zeroFrames(page, 'proactive-settled');
              }
            }
            await selectState(page, '思考', 'thinking');
            const canvas = page.locator('.pa-field canvas');
            await canvas.waitFor({ state: 'visible' });
            await page.emulateMedia({ reducedMotion: 'reduce' });
            await zeroFrames(page, 'system-reduced-motion');
            await page.screenshot({ path: join(output, 'reduced-motion.png'), fullPage: true });
            await page.emulateMedia({ reducedMotion: 'no-preference' });
            await canvas.waitFor({ state: 'visible' });
            const reduced = root.getByRole('checkbox', { name: '减少动效' });
            await reduced.check();
            await zeroFrames(page, 'demo-reduced-motion');
            await reduced.uncheck();
            await page.evaluate(() => window.scrollTo(0, 0));
            await canvas.waitFor({ state: 'visible' });
            // Force actual viewport clipping without tearing down the route.
            await page.evaluate(() => {
              document.body.style.paddingBottom = '2000px';
              window.scrollTo(0, 1300);
            });
            await canvas.waitFor({ state: 'hidden' });
            await zeroFrames(page, 'offscreen');
            await page.evaluate(() => window.scrollTo(0, 0));
            await canvas.waitFor({ state: 'visible' });
            const pendingAtHide = await page.evaluate(() => {
              window.dispatchEvent(new Event('pagehide'));
              return window.paCounters.pending();
            });
            assert.equal(pendingAtHide, 0, 'pagehide 当次事件取消待执行帧');
            await zeroFrames(page, 'pagehide-event');
            await page.evaluate(() => window.dispatchEvent(new Event('pageshow')));
            await canvas.waitFor({ state: 'visible' });
          }

          if (theme === 'light' && [1360, 375].includes(width)) {
            await selectState(page, '思考', 'thinking');
            const field = page.locator('.pa-field');
            await field.scrollIntoViewIfNeeded();
            await field.locator('canvas').waitFor({ state: 'visible' });
            const targetFps = mobile ? 30 : 60;
            const stats = await page.evaluate(
              async ({ seconds, targetFps }) => {
                window.paCounters.samples.length = 0;
                const start = performance.now();
                await new Promise((done) => setTimeout(done, seconds * 1000));
                const elapsedSeconds = (performance.now() - start) / 1000;
                const samples = window.paCounters.samples;
                const complete = samples.filter(
                  ({ fills, cpu }) => fills === 3 && Number.isFinite(cpu),
                );
                const costs = complete.map(({ cpu }) => cpu).sort((a, b) => a - b);
                const slowLimitMs = 1500 / targetFps;
                const slow = samples
                  .slice(1)
                  .filter((sample, i) => sample.start - samples[i].start > slowLimitMs).length;
                return {
                  elapsedSeconds,
                  frames: samples.length,
                  complete: complete.length,
                  minFrames: Math.ceil(elapsedSeconds * targetFps * 0.8),
                  maxFrames: Math.ceil(elapsedSeconds * targetFps) + 1,
                  p95DrawMs: costs[Math.ceil(costs.length * 0.95) - 1] ?? null,
                  slow,
                  slowLimitMs,
                  slowRatio: samples.length > 1 ? slow / (samples.length - 1) : 1,
                };
              },
              { seconds: measureSeconds, targetFps },
            );
            results.performance.push({ name, seconds: measureSeconds, targetFps, ...stats });
            const details = name + ' ' + JSON.stringify(stats);
            assert.equal(stats.complete, stats.frames, details);
            assert.ok(
              stats.complete >= stats.minFrames && stats.frames <= stats.maxFrames,
              details,
            );
            assert.ok(stats.slowRatio <= 0.05, details);
            assert.ok(stats.p95DrawMs !== null && stats.p95DrawMs <= (mobile ? 3 : 2), details);
          }
          assert.deepEqual({ traffic, errors }, { traffic: [], errors: [] });
          results.browser.push({ name, scenarios: 5, errors: 0, apiAndExternalRequests: 0 });
        } finally {
          await context.close();
        }
      }
    }

    const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
    try {
      await signInContext(context, { ...app });
      const page = await context.newPage();
      page.setDefaultTimeout(9000);
      await page.route(/^https?:/, (route) =>
        new URL(route.request().url()).origin === app.server ? route.continue() : route.abort(),
      );
      const seen = [];
      page.on('request', (request) => seen.push(request.url()));
      await page.goto(app.server + '/');
      await page.locator('.pa-page').waitFor();
      const key = `astral.startup-page:${encodeURIComponent(app.server)}:legacy`;
      assert.equal(await page.evaluate((key) => localStorage.getItem(key), key), null);
      results.startup.push('新账号默认进入 PA，未替用户保存选项');
      await page.getByRole('button', { name: '打开命令面板' }).click();
      const picker = page.getByRole('dialog', { name: '命令面板' }).getByRole('combobox');
      await picker.fill('连接与设置');
      await picker.press('Enter');
      const startup = page.getByRole('group', { name: '启动页选择' });
      for (const [label, target, value] of [
        ['工作台', '.mail-schedule-main', 'workspace'],
        ['上次对话', '.assistant-main', 'conversation'],
        ['Personal Agent', '.pa-page', 'personal-agent'],
      ]) {
        await startup.getByRole('button', { name: new RegExp('^' + label) }).click();
        assert.equal(await page.evaluate((key) => localStorage.getItem(key), key), value);
        seen.length = 0;
        await page.reload();
        await page.locator(target).waitFor();
        assert.equal(
          seen.some((url) => url.includes(budget.js.name)),
          value === 'personal-agent',
        );
        results.startup.push(`显式 ${value} 保存并在刷新恢复`);
        if (value !== 'personal-agent') {
          await page.getByRole('button', { name: '打开命令面板' }).click();
          await picker.fill('连接与设置');
          await picker.press('Enter');
        }
      }
    } finally {
      await context.close();
    }
  }

  if (process.env.ASTRAL_ELECTRON_PATH) {
    const { _electron } = await import(process.env.ASTRAL_PLAYWRIGHT_MODULE || 'playwright-core');
    const temp = await mkdtemp(join(tmpdir(), 'astral-pa-electron-'));
    let desktop;
    try {
      const dir = join(temp, 'app');
      const profile = join(temp, 'profile');
      await mkdir(dir);
      for (const name of await readdir(join(repoRoot, 'desktop'))) {
        if (/\.(cjs|json)$/.test(name)) await cp(join(repoRoot, 'desktop', name), join(dir, name));
      }
      await cp(distDir, join(dir, 'web'), { recursive: true });
      desktop = await _electron.launch({
        executablePath: process.env.ASTRAL_ELECTRON_PATH,
        args: [`--user-data-dir=${profile}`, dir],
        timeout: 60_000,
      });
      const runtime = await desktop.evaluate(({ app }) => ({
        profile: app.getPath('userData'),
        version: process.versions.electron,
      }));
      assert.equal(await realpath(runtime.profile), await realpath(profile));
      const page = await desktop.firstWindow();
      page.setDefaultTimeout(9000);
      const { traffic, errors } = await attachDemoGuards(page, 'null');
      await page.context().addInitScript(installCounters);
      // A fresh profile now opens the signed-out account page, so enter the local demo explicitly.
      await page.goto('astral://app/?demo=personal-agent');
      await page.getByRole('region', { name: '对话', exact: true }).waitFor();
      for (const [width, height] of [
        [1024, 640],
        [380, 620],
      ]) {
        for (const theme of ['light', 'dark']) {
          const actual = await desktop.evaluate(
            ({ BrowserWindow }, [width, height]) => {
              const win = BrowserWindow.getAllWindows()[0];
              win.setBounds({ width, height });
              return { bounds: win.getSize(), content: win.getContentSize() };
            },
            [width, height],
          );
          assert.deepEqual(actual.bounds, [width, height]);
          await page.evaluate(
            (theme) => localStorage.setItem('astral.appearanceMode', theme),
            theme,
          );
          await page.goto('astral://app/?demo=personal-agent');
          await page.getByRole('textbox', { name: '给 Personal Agent 写消息' }).waitFor();
          assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
          await assertNoOverflow(page);
          const box = await page.locator('.pa-composer').boundingBox();
          assert.ok(box && box.y + box.height <= actual.content[1]);
          await page.screenshot({ path: join(output, `electron-${width}x${height}-${theme}.png`) });
          results.electron.push({ theme, ...actual, electron: runtime.version });
        }
      }
      await page.locator('summary[aria-label="演示控制"]').click();
      const field = await selectState(page, '思考', 'thinking');
      await field.scrollIntoViewIfNeeded();
      await field.locator('canvas').waitFor({ state: 'visible' });
      const minimized = await desktop.evaluate(async ({ BrowserWindow }) => {
        const window = BrowserWindow.getAllWindows()[0];
        window.show();
        window.focus();
        window.minimize();
        // macOS reports visibility before the animated minimize transition settles.
        for (let attempt = 0; attempt < 50 && !window.isMinimized(); attempt++)
          await new Promise((done) => setTimeout(done, 100));
        return window.isMinimized();
      });
      assert.equal(minimized, true, '原生窗口未完成最小化');
      await page.waitForFunction(
        async () => (await window.astralDesktop.windowControls.status())?.visible === false,
        null,
        { polling: 50 },
      );
      await zeroFrames(page, 'electron-minimized');
      await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].restore());
      await field.locator('canvas').waitFor({ state: 'visible' });
      assert.deepEqual({ errors, traffic }, { errors: [], traffic: [] });
    } finally {
      await desktop?.close();
      await rm(temp, { recursive: true, force: true });
    }
  }
} finally {
  await browser?.close();
  await app.close();
  await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2));
}
console.log(JSON.stringify(results, null, 2));

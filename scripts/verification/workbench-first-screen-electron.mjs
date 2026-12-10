// Uses the real desktop shell and a synthetic loopback account.
// ASTRAL_PLAYWRIGHT_MODULE=... ASTRAL_ELECTRON_PATH=... node scripts/verification/workbench-first-screen-electron.mjs <dist> <out> [--baseline]
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { cp, mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startOfflineApp } from './offline-app.mjs';

const [distArgument, outputArgument] = process.argv.slice(2);
assert.ok(distArgument && outputArgument && process.env.ASTRAL_ELECTRON_PATH,
  '需要构建目录、输出目录及 ASTRAL_ELECTRON_PATH。');
const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const distDir = resolve(distArgument);
const output = resolve(outputArgument);
const baseline = process.argv.includes('--baseline');
const { _electron: electron } = await import(process.env.ASTRAL_PLAYWRIGHT_MODULE || 'playwright-core');
const sizes = [[1024, 640], [380, 620]];
const themes = ['light', 'dark'];
const projectName = '01 星屿桌面端与跨团队交付准备项目首屏验证长中文名称';
const summary = '核对发布候选和多端回归记录。\n确认交付清单后安排下一轮演练。';
const emptyName = '02 尚未安排下一步的合成项目';
const blockedName = '03 有阻塞依赖的合成项目';
const blocker = '等待隔离测试账号启用后再联调移动端。';
const endpoint = '/api/assistant/project-progress';

await mkdir(output, { recursive: true });
const temp = await mkdtemp(join(tmpdir(), 'astral-first-screen-electron-'));
let desktop;
let app;
let page;
const records = [];
const external = [];
const errors = [];

try {
  const appDir = join(temp, 'app');
  const profile = join(temp, 'profile');
  const desktopDir = join(repoRoot, 'desktop');
  await mkdir(appDir);
  for (const name of await readdir(desktopDir)) {
    if (/\.(cjs|json)$/.test(name)) await cp(join(desktopDir, name), join(appDir, name));
  }
  await cp(distDir, join(appDir, 'web'), { recursive: true });
  app = await startOfflineApp({ repoRoot, distDir, tag: 'first-screen', displayName: '首屏合成验收' });
  await createProject(projectName, summary);
  await createProject(emptyName, '');
  await createProject(blockedName, '', [{
    id: randomUUID(), title: '隔离联调', status: 'blocked', blocker, nextStep: '', evidence: [],
  }]);

  desktop = await electron.launch({
    executablePath: process.env.ASTRAL_ELECTRON_PATH,
    args: [`--user-data-dir=${profile}`, appDir],
    timeout: 60_000,
  });
  const runtime = await desktop.evaluate(({ app }) => ({
    profile: app.getPath('userData'), version: process.versions.electron,
  }));
  assert.equal(await realpath(runtime.profile), await realpath(profile));
  assert.equal(runtime.version, '45.1.0');
  page = await desktop.firstWindow();
  page.setDefaultTimeout(8000);
  await page.context().route(/^https?:/, async (route) => {
    const origin = new URL(route.request().url()).origin;
    if (origin === app.server) await route.continue();
    else {
      external.push(origin);
      await route.abort();
    }
  });
  page.on('pageerror', error => errors.push(error.message));
  await page.locator('.workspace').waitFor();
  for (const [width, height] of sizes) {
    for (const theme of themes) {
      const name = `${width}x${height}-${theme}`;
      const record = { name, checks: [] };
      records.push(record);
      try {
        record.window = await openWorkbench(page, width, height, theme);
        const panel = page.getByRole('region', { name: '项目进度' });
        await panel.getByRole('button', { name: '新建项目' }).waitFor();
        const action = baseline
          ? panel.locator(width <= 768 ? '.project-progress-mobile.project-progress-next' : '.project-progress-detail-next')
          : panel.getByRole('region', { name: '项目下一步' });
        const button = baseline
          ? panel.getByRole('button', { name: width <= 768 ? '项目详情' : '编辑进度' })
          : action.getByRole('button', { name: '编辑下一步' });
        await action.getByText(summary.replace('\n', ' '), { exact: true }).waitFor();
        await page.screenshot({ path: join(output, name + '.png'), animations: 'disabled' });
        record.geometry = await measure(page, action, button);
        assert.deepEqual(record.geometry.viewport, record.window.content);
        assert.equal(record.geometry.scrollTop, 0);
        assert.equal(record.geometry.overflow, 0);
        assert.equal(record.geometry.actionInside, true, '下一步未完整出现在首屏');
        assert.equal(record.geometry.buttonInside, true, '操作按钮未完整出现在首屏');
        if (!baseline) {
          const title = await panel.getByRole('heading', { name: projectName, exact: true }).boundingBox();
          assert.ok(title && title.y >= 0 && title.y + title.height <= record.geometry.action.y,
            '选中项目的完整标题应在下一步上方');
          assert.equal(await button.evaluate(node => {
            const rect = node.getBoundingClientRect();
            return node.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
          }), true, '下一步按钮被其他浮层遮挡');
          await verifyActions(page, panel, action, button, width, record);
        }
      } catch (error) {
        record.error = error.message;
        record.panelText = await page.getByRole('region', { name: '项目进度' }).allTextContents();
        await page.screenshot({ path: join(output, name + '-failure.png'), animations: 'disabled' });
      }
      console.log(record.error ? `FAIL ${name} ${record.error.split('\n')[0]}` : `PASS ${name}`);
    }
  }
  await writeFile(join(output, 'results.json'), JSON.stringify({
    baseline, electron: runtime.version, isolatedProfile: true, records, external, errors,
  }, null, 2) + '\n');
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
  if (records.some(record => record.error)) process.exitCode = 1;
} finally {
  try {
    if (page && !page.isClosed()) {
      await page.context().unrouteAll({ behavior: 'wait' });
      await page.close();
    }
    await desktop?.close();
  } finally {
    await app?.close();
    await rm(temp, { recursive: true, force: true });
  }
}

async function request(path, body, method = 'POST') {
  const response = await fetch(app.server + path, {
    method,
    headers: { Authorization: 'Bearer ' + app.owner.token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  assert.ok(response.ok, `合成项目夹具请求失败（${response.status}）`);
  return response.json();
}

async function createProject(name, nextStep, stages = []) {
  const { project } = await request(endpoint + '/projects', { name });
  await request(endpoint + '/projects/' + project.id, {
    revision: project.revision, version: '0.11.0', commit: '0d3845b', nextStep, stages,
  }, 'PATCH');
}

async function openWorkbench(page, width, height, theme) {
  const window = await desktop.evaluate(({ BrowserWindow }, [width, height]) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.setBounds({ width, height });
    return { bounds: win.getBounds(), content: win.getContentSize(), min: win.getMinimumSize() };
  }, [width, height]);
  assert.equal(window.bounds.width, width);
  assert.equal(window.bounds.height, height);
  assert.deepEqual(window.min, [380, 620]);
  await page.evaluate(({ account, theme }) => {
    localStorage.setItem('astral.settings', JSON.stringify({ url: account.server }));
    sessionStorage.setItem('astral.account', JSON.stringify(account));
    localStorage.setItem('astral.appearance', theme);
    localStorage.setItem('astral.appearanceMode', theme);
  }, { account: { ...app.owner, server: app.server }, theme });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
  const nav = page.locator(width <= 768 ? 'nav.mobile-bottom-nav' : 'aside.sidebar nav[aria-label="主导航"]');
  await nav.getByRole('button', { name: /^工作台/ }).click();
  return window;
}

async function measure(page, action, button) {
  const [actionRect, buttonRect] = await Promise.all([action.boundingBox(), button.boundingBox()]);
  const viewport = await page.evaluate(() => {
    const nav = document.querySelector('nav.mobile-bottom-nav');
    const navTop = nav?.getBoundingClientRect().top;
    return {
      width: innerWidth, height: innerHeight,
      bottom: navTop && navTop > 0 ? Math.min(navTop, innerHeight) : innerHeight,
      scrollTop: document.scrollingElement.scrollTop,
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
  const inside = box => !!box && box.y >= 0 && box.x >= 0 &&
    box.y + box.height <= viewport.bottom + 0.5 && box.x + box.width <= viewport.width + 0.5;
  return {
    viewport: [viewport.width, viewport.height], usableBottom: viewport.bottom,
    scrollTop: viewport.scrollTop, overflow: viewport.overflow,
    action: actionRect, button: buttonRect, actionInside: inside(actionRect), buttonInside: inside(buttonRect),
  };
}

async function choose(panel, width, name) {
  if (width <= 768) await panel.getByLabel('选择项目').selectOption({ label: name });
  else await panel.getByRole('button', { name: new RegExp(name) }).click();
}

async function verifyActions(page, panel, action, button, width, record) {
  await page.evaluate(() => document.activeElement?.blur());
  let focused = false;
  for (let i = 0; i < 50 && !focused; i++) {
    await page.keyboard.press('Tab');
    focused = await button.evaluate(node => document.activeElement === node);
  }
  assert.equal(focused, true, 'Tab 未到达下一步按钮');
  assert.equal((await measure(page, action, button)).scrollTop, 0);
  await page.keyboard.press('Enter');
  const editor = page.getByRole('dialog', { name: '编辑项目进度' });
  await editor.waitFor();
  const nextStep = editor.getByRole('textbox', { name: '项目下一步', exact: true });
  assert.equal(await nextStep.inputValue(), summary);
  assert.ok(await nextStep.evaluate(node => document.activeElement === node));
  await page.keyboard.press('Escape');
  await editor.waitFor({ state: 'hidden' });
  assert.ok(await button.evaluate(node => document.activeElement === node));
  record.checks.push('Tab 到达真实进度编辑，Enter 打开原两行内容，Esc 恢复焦点');

  const stats = page.locator('.workbench-summary');
  assert.equal(await stats.getAttribute('open'), null);
  await stats.locator('summary').press('Enter');
  assert.ok(await stats.getByRole('region', { name: '工作台摘要' }).isVisible());
  await stats.locator('summary').press('Enter');
  record.checks.push('统计默认收起并可键盘展开');

  await choose(panel, width, emptyName);
  await action.getByText('暂无下一步或阻塞。', { exact: true }).waitFor();
  assert.equal(await action.getByRole('button').count(), 0);
  assert.equal(await action.getByText(summary.replace('\n', ' '), { exact: true }).count(), 0);
  await choose(panel, width, blockedName);
  await action.getByText(blocker, { exact: true }).waitFor();
  await action.getByRole('button', { name: '处理阻塞' }).press('Enter');
  const dependency = editor.getByRole('textbox', { name: '阻塞依赖' });
  assert.equal(await dependency.inputValue(), blocker);
  assert.ok(await dependency.evaluate(node => document.activeElement === node));
  await page.keyboard.press('Escape');
  await editor.waitFor({ state: 'hidden' });
  record.checks.push('项目切换显示干净空态，阻塞可进入真实编辑');
}

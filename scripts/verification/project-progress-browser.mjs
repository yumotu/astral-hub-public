// Run the project-progress UI against a loopback app with synthetic data.
// Use --demo to open an interactive Mock window, or --live to exercise the real HTTP routes.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const [dist, output] = process.argv.slice(2).filter(arg => !arg.startsWith('--'));
if (!dist || !output) throw new Error('用法：node project-progress-browser.mjs <临时构建目录> <证据目录> [--demo|--live]');
const demo = process.argv.includes('--demo');
const live = process.argv.includes('--live');
const races = process.argv.includes('--races');
if (demo && live) throw new Error('交互 Demo 只使用 Mock。');
const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const endpoint = '/api/assistant/project-progress';
const cases = ['normal', 'empty', 'boundary'];
const screens = [[320, 568], [375, 812], [1360, 900]];
const themes = ['light', 'dark'];
const name = '网页交付演练';
const existingName = '待维护的已有项目';
const nextStep = '复核分享入口，再提交验收记录。';
const conflictDraft = '本地草稿：复跑小屏抽屉。';
const otherNextStep = '服务器上的下一步：核对并行修订。';
const captureText = '<img src="https://invalid.example/capture.png">\n**保留原样的两行文字**';
const stageNames = ['排期', '键盘回归', '等待依赖', '走查截图', '离线构建'];
const states = ['pending', 'running', 'blocked', 'pending_review', 'done'];
const labels = ['计划中', '进行中', '受阻', '待验收', '已完成'];
const at = '2026-12-08T08:00:00.000Z';

function seedInput(boundary) {
  return {
    version: '0.10.1', commit: '1dcff68',
    nextStep: boundary ? '下一步先检查超长内容。' + 'unbroken'.repeat(45) : nextStep,
    stages: stageNames.map((title, i) => ({
      id: randomUUID(), title, status: states[i], blocker: i === 2 ? '等待 Android 真机窗口。' : '',
      nextStep: i === 1 ? '检查返回后的焦点。' : '',
      evidence: i === 3 ? [{ label: '截图和断言记录', reference: boundary ? 'report/' + 'r'.repeat(580) : 'report/workbench/browser.json',
        version: '0.10.1', commit: '1dcff68' }] : [],
    })),
  };
}

function expose(project) {
  return {
    ...project,
    stages: project.stages.map(stage => {
      const match = item => item.version === project.version && item.commit === project.commit;
      const evidence = stage.evidence.map(item => ({ ...item, matchesCurrent: !!project.version && !!project.commit && match(item) }));
      return {
        ...stage, evidence,
        verification: evidence.some(item => item.matchesCurrent) ? 'matched' : 'unverified',
        confirmation: stage.confirmation ? { ...stage.confirmation, matchesCurrent: match(stage.confirmation) } : null,
      };
    }),
  };
}

function createMock(mode) {
  const initial = {
    id: 'mock-manual', name, source: 'manual', configured: true, revision: 2,
    captureCount: 21, ...seedInput(mode === 'boundary'),
  };
  const available = {
    id: 'mock-existing', name: existingName, source: 'existing', configured: false,
    revision: 0, version: '', commit: '', nextStep: '', stages: [], captureCount: 0,
  };
  if (mode === 'boundary') {
    initial.stages[4].confirmation = { at, version: '0.10.0', commit: 'older-sha' };
    initial.stages[4].evidence = [{ label: '上一版本的构建记录', reference: 'report/old-build.json', version: '0.10.0', commit: 'older-sha' }];
  }
  let projects = mode === 'empty' ? [] : [initial, available];
  const captures = Array.from({ length: initial.captureCount }, (_, i) => ({
    id: 'mock-capture-' + i, captureId: randomUUID(), projectId: initial.id,
    title: '合成捕获 ' + (21 - i), text: i === 20 ? '深海ＡＰＩ\n' + captureText : captureText, createdAt: at,
  }));
  let conflictOnEdit = mode === 'boundary';
  let paginationFailure = mode === 'boundary';
  return {
    restoreExisting: () => { projects.push(available); },
    handle(method, url, body) {
      if (url.pathname === endpoint && method === 'GET') return { json: { projects: projects.map(expose) } };
      if (url.pathname === endpoint + '/projects' && method === 'POST') {
        const project = { ...available, id: body.requestId ?? randomUUID(), name: body.name, source: 'manual', configured: true, revision: 1 };
        projects.push(project);
        return { status: 201, json: { project: expose(project) } };
      }
      const [, id, action] = new RegExp(`^${endpoint}/projects/([^/]+)(?:/(confirm|captures))?$`).exec(url.pathname) ?? [];
      const project = projects.find(item => item.id === decodeURIComponent(id ?? ''));
      if (!project) return { status: 404, json: { error: '合成项目已不可见' } };
      if (method === 'GET' && action === 'captures') {
        const before = url.searchParams.get('before');
        if (before && paginationFailure) {
          paginationFailure = false;
          return { status: 503, json: { error: '合成分页暂不可用' } };
        }
        const items = project.id !== initial.id ? [] : before ? captures.slice(20) : captures.slice(0, 20);
        return { json: { items, nextCursor: !before && items.length === 20 ? items.at(-1).id : null } };
      }
      if (method === 'PATCH' && !action) {
        if (mode === 'boundary' && id === available.id && body.nextStep === '失去目录访问时仍保留的草稿') {
          projects = projects.filter(item => item.id !== id);
          return { status: 404, json: { error: '合成目录权限发生变化' } };
        }
        if (conflictOnEdit && id === initial.id) {
          conflictOnEdit = false;
          project.revision++;
          project.nextStep = otherNextStep;
        }
        if (body.revision !== project.revision) return { status: 409, json: { error: '合成修订冲突' } };
        const { revision, stages, ...fields } = body;
        Object.assign(project, fields, {
          configured: true,
          revision: revision + 1,
          stages: stages.map(stage => {
            const previous = project.stages.find(item => item.id === stage.id);
            return { ...stage, confirmation: previous?.confirmation ?? null };
          }),
        });
        return { json: { project: expose(project) } };
      }
      if (method === 'POST' && action === 'confirm') {
        if (body.revision !== project.revision) return { status: 409, json: { error: '合成修订冲突' } };
        project.stages.find(stage => stage.id === body.stageId).confirmation = { at, version: project.version, commit: project.commit };
        project.revision++;
        return { json: { project: expose(project) } };
      }
      return { status: 405, json: { error: '意外的 Mock 请求' } };
    },
  };
}

const app = await startOfflineApp({ repoRoot, distDir: resolve(dist), tag: 'project-progress' });
const chromium = await loadChromium();
let browser;
const results = [];

try {
  await mkdir(output, { recursive: true });
  browser = await chromium.launch({ executablePath: chromePath, headless: !demo });
  if (demo) {
    const mode = process.env.ASTRAL_PROGRESS_SCENARIO ?? 'normal';
    const theme = process.env.ASTRAL_PROGRESS_THEME ?? 'light';
    const width = Number(process.env.ASTRAL_PROGRESS_WIDTH ?? '375');
    assert.ok(cases.includes(mode) && themes.includes(theme) && screens.some(([value]) => value === width));
    const { page } = await openWorkbench(width, screens.find(([value]) => value === width)[1], theme, mode);
    console.log(`可交互 Mock Demo 已在 Chrome 打开（${mode} / ${theme} / ${width}px） ${app.server} → 工作台 → 项目进度`);
    await page.waitForEvent('close', { timeout: 0 });
  } else if (live) {
    await verifyLive();
    await verifyRaces();
  } else if (races) {
    await verifyRaces();
  } else {
    for (const [width, height] of screens) {
      for (const theme of themes) {
        for (const mode of cases) await verifyMock(width, height, theme, mode);
      }
    }
  }
  if (!demo) await writeFile(resolve(output, live ? 'live-results.json' : races ? 'race-results.json' : 'mock-results.json'), JSON.stringify(results, null, 2));
} finally {
  await browser?.close();
  await app.close();
}

async function openWorkbench(width, height, theme, mode, application = app) {
  const mobile = width <= 768;
  const context = await browser.newContext({
    viewport: { width, height }, isMobile: mobile, hasTouch: mobile, colorScheme: theme,
    locale: 'zh-CN', timezoneId: 'Asia/Shanghai', serviceWorkers: 'block',
  });
  await signInContext(context, { ...application, theme });
  const mock = mode && createMock(mode);
  const requests = [];
  const pageErrors = [];
  const external = [];
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== application.server) {
      external.push(url.origin);
      await route.abort();
      return;
    }
    if (url.pathname.startsWith(endpoint)) {
      requests.push({ method: request.method(), path: url.pathname + url.search });
      if (mock) {
        await route.fulfill(mock.handle(request.method(), url, request.postDataJSON()));
        return;
      }
    }
    await route.continue();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto(application.server, { waitUntil: 'domcontentloaded' });
  const menu = mobile ? page.locator('nav.mobile-bottom-nav') : page.locator('aside.sidebar nav[aria-label="主导航"]');
  await menu.getByRole('button', { name: /^工作台/ }).click();
  const panel = page.getByRole('region', { name: '项目进度' });
  await panel.getByRole('button', { name: '新建项目' }).waitFor();
  await panel.scrollIntoViewIfNeeded();
  return { context, page, panel, dialog: page.getByRole('dialog'), requests, pageErrors, external, mock, mobile };
}

async function openDetails(view) {
  if (!view.mobile) return view.panel.locator('.project-progress-desktop .project-progress-details');
  await view.panel.getByRole('button', { name: '项目详情' }).click();
  await view.dialog.getByRole('heading', { name: '项目详情' }).waitFor();
  return view.dialog;
}

async function choose(view, projectName) {
  if (view.mobile) await view.panel.getByLabel('选择项目').selectOption({ label: projectName });
  else await view.panel.getByRole('button', { name: new RegExp(projectName) }).click();
}

async function assertNoOverflow(view) {
  const widths = await view.page.evaluate(() => [document.documentElement, document.body,
    document.querySelector('.project-progress-panel'), document.querySelector('dialog[open] .project-progress-dialog-body'),
  ].filter(Boolean).map(item => [item.clientWidth, item.scrollWidth]));
  for (const [client, scroll] of widths) assert.ok(scroll <= client + 1, `横向溢出：${client}/${scroll}`);
  return widths;
}

async function focused(locator) {
  await locator.waitFor();
  assert.equal(await locator.evaluate(node => document.activeElement === node), true, await locator.textContent());
}

async function back(view) {
  const state = await view.page.evaluate(() => {
    const selection = window.getSelection();
    const hadSelection = !!selection && !selection.isCollapsed;
    const dispatch = () => !window.dispatchEvent(new Event('astral-native-back', { cancelable: true }));
    const handled = dispatch();
    return { handled, hadSelection, selectionCleared: !selection || selection.isCollapsed };
  });
  assert.equal(state.handled, true);
  if (state.hadSelection) {
    assert.equal(state.selectionCleared, true);
    assert.equal(await view.page.evaluate(() => !window.dispatchEvent(new Event('astral-native-back', { cancelable: true }))), true);
  }
}

async function closeDetails(view) {
  if (view.mobile) {
    await back(view);
    await view.dialog.waitFor({ state: 'hidden' });
    await focused(view.panel.getByRole('button', { name: '项目详情' }));
  }
}

async function verifyMock(width, height, theme, mode) {
  const tag = `${width}-${theme}-${mode}`;
  const view = await openWorkbench(width, height, theme, mode);
  const { panel, page, dialog, requests } = view;
  const shot = (suffix, target = page) => target.screenshot({ path: resolve(output, tag + '-' + suffix + '.png') });
  const checks = [];
  try {
    assert.deepEqual(requests.map(item => item.path), [endpoint]);
    checks.push('仅在打开捕获后请求列表');
    await shot('overview');
    await assertNoOverflow(view);
    if (mode === 'empty') {
      await panel.getByText(/暂无项目/).waitFor();
      const starter = panel.getByRole('button', { name: '新建项目' });
      await starter.focus();
      await starter.press('Enter');
      await focused(dialog.getByRole('heading', { name: '新建项目' }));
      const last = dialog.getByRole('button', { name: '创建项目' });
      const first = dialog.getByRole('button', { name: '返回' });
      await first.focus();
      await first.press('Shift+Tab');
      await focused(last);
      await last.press('Tab');
      await focused(first);
      await dialog.getByLabel('项目名称').fill('合成手工项目');
      await last.click();
      await dialog.waitFor({ state: 'hidden' });
      await focused(starter);
      const detail = await openDetails(view);
      await detail.getByText(/暂无阶段/).waitFor();
      await shot('created');
      await closeDetails(view);
      checks.push('空态、键盘创建、焦点循环与恢复');
    } else {
      const detail = await openDetails(view);
      const stageColumn = detail.locator('.project-progress-stage-column');
      const evidenceColumn = view.mobile ? stageColumn : detail.getByRole('complementary', { name: '验收证据与下一步' });
      for (const label of labels) await detail.getByText(label, { exact: true }).waitFor();
      const review = evidenceColumn.locator('.project-progress-stages > li').filter({ has: page.getByRole('heading', { name: '走查截图' }) });
      await review.getByText('证据 · 版本与提交匹配').waitFor();
      const reviewStage = stageColumn.locator('.project-progress-stages > li').filter({ has: page.getByRole('heading', { name: '走查截图' }) });
      await reviewStage.getByText('待人工确认', { exact: true }).waitFor();
      await evidenceColumn.getByText('证据 · 未核验').first().waitFor();
      if (mode === 'boundary') await detail.getByText('有历史确认 · 当前待确认').waitFor();
      if (!view.mobile) {
        const [left, middle, right] = await Promise.all([
          panel.getByRole('group', { name: '项目列表' }).boundingBox(),
          stageColumn.boundingBox(),
          evidenceColumn.boundingBox(),
        ]);
        assert.ok(left && middle && right && left.x + left.width <= middle.x && middle.x + middle.width <= right.x,
          '桌面按项目、阶段、验收证据排序且三栏不重叠');
        await stageColumn.getByText('阻塞依赖').waitFor();
        assert.equal(await stageColumn.getByText('截图和断言记录', { exact: true }).count(), 0);
        await evidenceColumn.locator('.project-progress-detail-next').getByText(mode === 'boundary' ? /^下一步先检查超长内容/ : nextStep).waitFor();
        await evidenceColumn.getByText('匹配当前', { exact: true }).waitFor();
        if (mode === 'boundary') {
          await evidenceColumn.getByText('上一版本的构建记录').waitFor();
          await evidenceColumn.getByText('未核验（未匹配当前版本与提交）', { exact: true }).waitFor();
        }
        checks.push('桌面三栏顺序，右栏下一步、当前及边界历史证据可见');
      }
      await shot('details');
      await assertNoOverflow(view);
      const captureButton = detail.getByRole('button', { name: '捕获内容（21）' });
      await captureButton.click();
      await dialog.getByRole('heading', { name: '合成捕获 21' }).waitFor();
      assert.equal(await dialog.locator('ol > li').count(), 20);
      await dialog.getByText('查看正文').first().click();
      assert.equal(await dialog.locator('ol details p').first().textContent(), captureText);
      assert.equal(await dialog.locator('img').count(), 0);
      const search = dialog.getByRole('searchbox', { name: '查找捕获标题或正文' });
      await search.fill('合成  深海api');
      await dialog.getByText(/已加载的 20 条中没有匹配项.*更早/).waitFor();
      assert.equal(await dialog.locator('ol > li').count(), 0);
      await assertNoOverflow(view);
      await dialog.getByRole('button', { name: '加载更早的捕获' }).click();
      if (mode === 'boundary') {
        await dialog.getByRole('alert').filter({ hasText: '合成分页暂不可用' }).waitFor();
        assert.equal(await search.inputValue(), '合成  深海api');
        await shot('capture-query-retry');
        await dialog.getByRole('button', { name: '重试读取捕获' }).click();
      }
      await dialog.getByRole('heading', { name: '合成捕获 1', exact: true }).waitFor();
      assert.equal(await dialog.locator('ol > li').count(), 1);
      await dialog.getByText('查看正文').click();
      assert.equal(await dialog.locator('ol details p').textContent(), '深海ＡＰＩ\n' + captureText);
      assert.equal(await dialog.locator('img').count(), 0);
      await dialog.getByText(/匹配 1 条.*已加载 21 条/).waitFor();
      await assertNoOverflow(view);
      await shot('capture-query');
      await search.press('Escape');
      await focused(search);
      assert.equal(await search.inputValue(), '');
      checks.push('仅查已加载捕获、跨页保留关键词、标题和正文多词匹配、Esc 清空');
      assert.equal(await dialog.locator('ol > li').count(), 21);
      assert.equal(await dialog.getByRole('button', { name: '加载更早的捕获' }).count(), 0);
      await shot('captures');
      await page.keyboard.press('Escape');
      if (!view.mobile) await dialog.waitFor({ state: 'hidden' });
      await focused(captureButton);
      checks.push('五种阶段状态、证据和确认独立、捕获纯文本和游标分页、Esc 恢复焦点');

      const confirm = detail.getByRole('button', { name: '确认阶段 键盘回归' });
      await confirm.click();
      await dialog.getByRole('heading', { name: '人工确认阶段' }).waitFor();
      await back(view);
      if (!view.mobile) await dialog.waitFor({ state: 'hidden' });
      await focused(confirm);
      await confirm.click();
      await dialog.getByRole('button', { name: '记录人工确认' }).click();
      if (view.mobile) await focused(dialog.getByRole('heading', { name: '项目详情' }));
      else await dialog.waitFor({ state: 'hidden' });
      const running = stageColumn.locator('.project-progress-stages > li').filter({ has: page.getByRole('heading', { name: '键盘回归' }) });
      await running.getByText('已人工确认', { exact: true }).waitFor();
      await running.getByText('进行中', { exact: true }).waitFor();
      const runningEvidence = evidenceColumn.locator('.project-progress-stages > li').filter({ has: page.getByRole('heading', { name: '键盘回归' }) });
      await runningEvidence.getByText('证据 · 未核验').waitFor();
      await shot('confirmed');
      const edit = detail.getByRole('button', { name: '编辑进度' });
      await edit.click();
      await dialog.getByRole('textbox', { name: '项目下一步', exact: true }).fill(conflictDraft);
      await page.keyboard.press('Escape');
      if (!view.mobile) await dialog.waitFor({ state: 'hidden' });
      await focused(edit);
      await edit.click();
      assert.equal(await dialog.getByRole('textbox', { name: '项目下一步', exact: true }).inputValue(), conflictDraft);
      await dialog.getByRole('button', { name: '保存进度' }).click();
      if (mode === 'boundary') {
        await dialog.getByRole('alert').filter({ hasText: /草稿已保留/ }).waitFor();
        assert.equal(await dialog.getByRole('button', { name: '保存进度' }).isDisabled(), true);
        await dialog.getByRole('button', { name: '刷新服务器进度' }).click();
        await dialog.getByText(/查看服务器当前进度/).click();
        await dialog.getByText(otherNextStep).waitFor();
        await shot('conflict');
        assert.equal(await dialog.getByRole('textbox', { name: '项目下一步', exact: true }).inputValue(), conflictDraft);
        await dialog.getByRole('button', { name: '保留草稿并采用最新修订' }).click();
        await dialog.getByRole('button', { name: '保存进度' }).click();
      }
      await detail.locator('.project-progress-detail-next').getByText(conflictDraft, { exact: true }).waitFor();
      await closeDetails(view);
      await choose(view, existingName);
      const existing = await openDetails(view);
      await existing.getByRole('button', { name: '维护进度' }).click();
      await dialog.getByRole('button', { name: '添加阶段' }).click();
      await dialog.getByLabel('阶段标题').fill('合成阶段');
      await dialog.getByLabel('运行状态').selectOption('pending_review');
      await dialog.getByRole('button', { name: '添加证据' }).click();
      await dialog.getByLabel('证据名称').fill('无版本证据');
      await dialog.getByLabel('证据引用').fill('notes/synthetic.txt');
      if (mode === 'boundary') await dialog.getByRole('textbox', { name: '项目下一步', exact: true }).fill('失去目录访问时仍保留的草稿');
      await dialog.getByRole('button', { name: '保存进度' }).click();
      if (mode === 'boundary') {
        await dialog.getByRole('alert').waitFor();
        await dialog.getByRole('button', { name: '刷新服务器进度' }).click();
        await dialog.waitFor({ state: 'hidden' });
        await panel.getByRole('status').filter({ hasText: /草稿已保留/ }).waitFor();
        assert.equal(await panel.getByText(existingName, { exact: true }).count(), 0);
        view.mock.restoreExisting();
        await panel.getByRole('button', { name: '刷新项目' }).click();
        if (!view.mobile) await panel.getByRole('button', { name: new RegExp(existingName) }).waitFor();
        else await panel.getByLabel('选择项目').locator('option').filter({ hasText: existingName }).waitFor({ state: 'attached' });
        await choose(view, existingName);
        const restored = await openDetails(view);
        await restored.getByRole('button', { name: '维护进度' }).click();
        assert.equal(await dialog.getByRole('textbox', { name: '项目下一步', exact: true }).inputValue(), '失去目录访问时仍保留的草稿');
        await shot('restored-draft');
      } else {
        await existing.locator('.project-progress-stage-column').getByText('合成阶段', { exact: true }).waitFor();
        await existing.getByText('待验收', { exact: true }).waitFor();
        await existing.getByText('证据 · 未核验').waitFor();
      }
      checks.push('运行中人工确认、编辑未维护项目、返回恢复键盘焦点与草稿');
      if (mode === 'boundary') checks.push('409 保留草稿、显式采用新修订、目录失权后关闭并可恢复草稿');
    }
    await assertNoOverflow(view);
    assert.deepEqual(view.pageErrors, []);
    assert.deepEqual(view.external, []);
    results.push({ scenario: tag, checks: ['无横向溢出、无浏览器异常、无外网请求', ...checks], requests });
    console.log('PASS ' + tag);
  } catch (error) {
    await shot('failure').catch(() => {});
    throw new Error(tag, { cause: error });
  } finally {
    await view.context.close();
  }
}

async function verifyLive() {
  const view = await openWorkbench(375, 812, 'light');
  const { panel, dialog, page } = view;
  const syntheticName = '本地持久化验收项目';
  const existing = '工作台验收项目';
  const serverWrites = [];
  const liveStep = '本地浏览器持久化的下一步。';
  const retained = '目录移除后保留的真实服务草稿。';
  const request = liveRequests(app, serverWrites);

  try {
    const initial = await request(endpoint);
    const linked = initial.projects.find(project => project.name === existing);
    assert.equal(linked?.configured, false);
    await panel.getByRole('button', { name: '新建项目' }).click();
    await dialog.getByRole('textbox', { name: '项目名称' }).fill(syntheticName);
    await dialog.getByRole('button', { name: '创建项目' }).click();
    await dialog.waitFor({ state: 'hidden' });
    const manual = (await request(endpoint)).projects.find(project => project.name === syntheticName);
    assert.equal(manual?.source, 'manual');
    const path = endpoint + '/projects/' + manual.id;
    const detail = await openDetails(view);
    await detail.getByRole('button', { name: '编辑进度' }).click();
    await dialog.getByRole('textbox', { name: '项目下一步', exact: true }).fill(liveStep);
    await dialog.getByRole('textbox', { name: '当前版本' }).fill('0.10.1');
    await dialog.getByRole('textbox', { name: '当前提交' }).fill('1dcff68');
    await dialog.getByRole('button', { name: '添加阶段' }).click();
    await dialog.getByRole('textbox', { name: '阶段标题' }).fill('本地接口验收');
    await dialog.getByLabel('运行状态').selectOption('pending_review');
    await dialog.getByRole('button', { name: '添加证据' }).click();
    await dialog.getByRole('textbox', { name: '证据名称' }).fill('本机浏览器记录');
    await dialog.getByRole('textbox', { name: '证据引用' }).fill('verification/local-browser.json');
    await dialog.getByRole('textbox', { name: '证据版本' }).fill('0.10.1');
    await dialog.getByRole('textbox', { name: '证据提交' }).fill('1dcff68');
    const next = dialog.getByRole('textbox', { name: '项目下一步', exact: true });
    async function changeSection(name) {
      await page.locator('.page-section-trigger').click();
      await page.locator('.page-section-panel .page-section-item').filter({ hasText: name }).click();
    }
    async function returnToEditor(checkOther) {
      await dialog.getByRole('button', { name: '返回', exact: true }).click();
      await closeDetails(view);
      await changeSection('对话任务');
      await panel.waitFor({ state: 'detached' });
      await changeSection('今日概览');
      await panel.waitFor();
      if (checkOther) {
        await choose(view, existing);
        await (await openDetails(view)).getByRole('button', { name: '维护进度' }).click();
        assert.notEqual(await next.inputValue(), liveStep);
        await next.fill('仅第二个项目的临时草稿');
        await dialog.getByRole('button', { name: '放弃草稿' }).click();
        await detail.getByRole('button', { name: '维护进度' }).click();
        assert.equal(await next.inputValue(), '');
        await dialog.getByRole('button', { name: '放弃草稿' }).click();
        await closeDetails(view);
      }
      await choose(view, syntheticName);
      const documentStart = await page.evaluate(() => performance.timeOrigin);
      const reads = view.requests.filter(item => item.path === endpoint).length;
      const refresh = page.locator('.mail-schedule-heading-actions').getByRole('button', { name: /^刷新/ });
      await refresh.waitFor();
      const [event] = await Promise.all([
        Promise.race([
          page.waitForResponse(r => new URL(r.url()).pathname === endpoint),
          page.waitForEvent('framenavigated', frame => frame === page.mainFrame()).then(() => null),
        ]),
        refresh.click(),
      ]);
      assert.ok(event, 'workbench refresh must not navigate away');
      assert.equal(event.status(), 200);
      await panel.getByRole('button', { name: '项目详情' }).waitFor();
      assert.equal(await page.evaluate(() => performance.timeOrigin), documentStart, 'refresh must not reload the app');
      assert.equal(view.requests.filter(item => item.path === endpoint).length, reads + 1);
      assert.equal(await panel.getByLabel('选择项目').inputValue(), manual.id);
      await (await openDetails(view)).getByRole('button', { name: '编辑进度' }).click();
      assert.equal(await next.inputValue(), liveStep, 'editor survives leaving Today');
      assert.equal(await dialog.getByRole('textbox', { name: '证据名称' }).inputValue(), '本机浏览器记录');
    }
    await returnToEditor(true);
    await request(path, 'PATCH', { revision: manual.revision, version: '', commit: '', nextStep: otherNextStep, stages: [] });
    const stale = page.waitForResponse(response => new URL(response.url()).pathname === path && response.request().method() === 'PATCH');
    await dialog.getByRole('button', { name: '保存进度' }).click();
    assert.equal((await stale).status(), 409);
    await dialog.getByRole('alert').filter({ hasText: '草稿已保留' }).waitFor();
    assert.equal(await dialog.getByRole('textbox', { name: '项目下一步', exact: true }).inputValue(), liveStep);
    await returnToEditor(false);
    await dialog.getByText('修订冲突 · 草稿已保留').waitFor();
    assert.ok(await dialog.getByRole('button', { name: '保存进度' }).isDisabled());
    await page.screenshot({ path: resolve(output, 'live-375-retained-draft.png') });
    console.log('PASS project editor drafts across sections, separate projects, discard and 409');
    await dialog.getByRole('button', { name: '刷新服务器进度' }).click();
    await dialog.getByText(/查看服务器当前进度/).click();
    await dialog.locator('.project-progress-detail-next').getByText(otherNextStep).waitFor();
    await page.screenshot({ path: resolve(output, 'live-375-conflict.png') });
    await dialog.getByRole('button', { name: '保留草稿并采用最新修订' }).click();
    await dialog.getByRole('button', { name: '保存进度' }).click();
    await detail.getByText('证据 · 版本与提交匹配').waitFor();
    await detail.getByText('待验收', { exact: true }).waitFor();
    await detail.getByText('待人工确认', { exact: true }).waitFor();
    await detail.getByRole('button', { name: '确认阶段 本地接口验收' }).click();
    await dialog.getByRole('button', { name: '记录人工确认' }).click();
    await detail.getByText('已人工确认', { exact: true }).waitFor();
    await focused(dialog.getByRole('heading', { name: '项目详情' }));
    await closeDetails(view);
    await choose(view, existing);
    const linkedDetails = await openDetails(view);
    await linkedDetails.getByRole('button', { name: '维护进度' }).click();
    await dialog.getByRole('button', { name: '添加阶段' }).click();
    await dialog.getByRole('textbox', { name: '阶段标题' }).fill('无版本的独立确认');
    await dialog.getByLabel('运行状态').selectOption('running');
    await dialog.getByRole('button', { name: '保存进度' }).click();
    await linkedDetails.getByRole('button', { name: '确认阶段 无版本的独立确认' }).click();
    await dialog.getByRole('button', { name: '记录人工确认' }).click();
    await linkedDetails.getByText('已人工确认', { exact: true }).waitFor();
    await linkedDetails.getByText('进行中', { exact: true }).waitFor();
    await linkedDetails.getByText('证据 · 未核验').waitFor();
    await linkedDetails.getByRole('button', { name: '编辑进度' }).click();
    await dialog.getByRole('textbox', { name: '项目下一步', exact: true }).fill(retained);
    const managementPath = '/api/assistant/project-management';
    const management = (await request(managementPath)).projects.find(project => project.name === existing);
    assert.ok(management);
    const target = { origin: management.target.origin, projectId: management.target.projectId };
    const removed = await request(managementPath + '/remove', 'POST', { target, revision: management.revision });
    const unavailable = page.waitForResponse(response =>
      new URL(response.url()).pathname === endpoint + '/projects/' + linked.id && response.request().method() === 'PATCH');
    await dialog.getByRole('button', { name: '保存进度' }).click();
    assert.equal((await unavailable).status(), 404);
    await dialog.getByRole('alert').filter({ hasText: '项目暂不可见' }).waitFor();
    await dialog.getByRole('button', { name: '刷新服务器进度' }).click();
    await dialog.waitFor({ state: 'hidden' });
    await panel.getByRole('status').filter({ hasText: /草稿已保留/ }).waitFor();
    assert.equal(await panel.getByLabel('选择项目').locator('option').filter({ hasText: existing }).count(), 0);
    await request(managementPath + '/restore', 'POST', { target, revision: removed.project.revision });
    await panel.getByRole('button', { name: '刷新项目' }).click();
    await panel.getByLabel('选择项目').locator('option').filter({ hasText: existing }).waitFor({ state: 'attached' });
    await choose(view, existing);
    const restored = await openDetails(view);
    await restored.getByRole('button', { name: '编辑进度' }).click();
    assert.equal(await dialog.getByRole('textbox', { name: '项目下一步', exact: true }).inputValue(), retained);
    await page.screenshot({ path: resolve(output, 'live-375-restored-draft.png') });
    await assertNoOverflow(view);
    assert.deepEqual(view.pageErrors, []);
    assert.deepEqual(view.external, []);
  } finally {
    await view.context.close();
  }

  const fresh = await openWorkbench(1360, 900, 'dark');
  try {
    await choose(fresh, syntheticName);
    const detail = await openDetails(fresh);
    await detail.locator('.project-progress-detail-next').getByText(liveStep).waitFor();
    await detail.getByText('证据 · 版本与提交匹配').waitFor();
    await detail.getByText('已人工确认', { exact: true }).waitFor();
    await assertNoOverflow(fresh);
    await fresh.page.screenshot({ path: resolve(output, 'live-1360-persisted.png') });
    assert.deepEqual(fresh.pageErrors, []);
    assert.deepEqual(fresh.external, []);
  } finally {
    await fresh.context.close();
  }
  results.push({
    scenario: 'live-project-progress', branch: '375px light and fresh 1360px dark context', serverRequests: serverWrites,
    checks: ['真实 409 保留草稿并显式采用最新修订', '真实目录移除后 PATCH 404，刷新关闭且恢复目录后草稿可用',
      '创建手工项目、绑定已有项目、记录待验收和无版本独立人工确认', '新浏览器上下文读回保存的进度和人工确认'],
  });
  console.log('PASS live-project-progress');
  await verifyLiveCaptures();
}

function liveRequests(application, statuses) {
  return async (path, method = 'GET', body, expected = 200) => {
    const response = await fetch(application.server + path, {
      method,
      headers: { Authorization: 'Bearer ' + application.owner.token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    statuses.push({ method, path, status: response.status });
    const data = await response.json();
    assert.equal(response.status, expected, `${method} ${path} ${data.error ?? ''}`);
    return data;
  };
}

async function verifyLiveCaptures() {
  // A second isolated app keeps fixture seeding within the normal per-account write limit.
  const captureApp = await startOfflineApp({ repoRoot, distDir: resolve(dist), tag: 'progress-captures' });
  const statuses = [];
  try {
    const request = liveRequests(captureApp, statuses);
    const projectName = '本地捕获验收项目';
    const { project } = await request(endpoint + '/projects', 'POST', { name: projectName }, 201);
    const oldest = { projectId: project.id, captureId: randomUUID(), title: '最早的合成捕获', text: captureText };
    const created = await request(endpoint + '/captures', 'POST', oldest, 201);
    const replayed = await request(endpoint + '/captures', 'POST', oldest, 200);
    assert.equal(created.item.id, replayed.item.id);
    for (let i = 1; i <= 20; i++) {
      await request(endpoint + '/captures', 'POST', {
        projectId: project.id, captureId: randomUUID(), title: '新捕获 ' + i, text: captureText,
      }, 201);
    }
    const view = await openWorkbench(320, 568, 'dark', undefined, captureApp);
    try {
      await choose(view, projectName);
      assert.equal(view.requests.some(item => item.path.endsWith('/captures')), false);
      const detail = await openDetails(view);
      const opener = detail.getByRole('button', { name: '捕获内容（21）' });
      assert.equal(view.requests.some(item => item.path.endsWith('/captures')), false);
      await opener.click();
      await view.dialog.getByRole('heading', { name: '新捕获 20', exact: true }).waitFor();
      assert.equal(await view.dialog.locator('ol > li').count(), 20);
      const search = view.dialog.getByRole('searchbox', { name: '查找捕获标题或正文' });
      const reads = () => view.requests.filter(row => row.path.includes('/captures')).length;
      const beforeSearch = reads();
      await search.fill('最早 ＩＭＧ 两行');
      await view.dialog.getByText(/已加载的 20 条中没有匹配项/).waitFor();
      assert.equal(reads(), beforeSearch);
      await view.dialog.getByRole('button', { name: '加载更早的捕获' }).click();
      await view.dialog.getByRole('heading', { name: oldest.title }).waitFor();
      assert.equal(await view.dialog.locator('ol > li').count(), 1);
      assert.equal(reads(), beforeSearch + 1);
      await view.page.screenshot({ path: resolve(output, 'live-320-capture-search.png') });
      await view.dialog.getByRole('button', { name: '清空捕获查找' }).click();
      await focused(search);
      assert.equal(await view.dialog.locator('ol > li').count(), 21);
      assert.equal(view.requests.filter(item => item.path.includes('/captures?before=')).length, 1);
      const last = view.dialog.locator('ol > li').last();
      await last.getByText('查看正文').click();
      assert.equal(await last.locator('p').textContent(), captureText);
      assert.equal(await view.dialog.locator('img').count(), 0);
      await assertNoOverflow(view);
      await view.page.screenshot({ path: resolve(output, 'live-320-captures.png') });
      await back(view);
      await focused(opener);
      assert.deepEqual(view.pageErrors, []);
      assert.deepEqual(view.external, []);
      results.push({ scenario: 'live-captures', serverRequests: statuses, browserRequests: view.requests,
        checks: ['201 创建与 200 重放返回同一捕获', '用户打开前无捕获请求', '实际游标分页 20+1、纯文本与返回焦点'] });
      console.log('PASS live-captures');
    } finally {
      await view.context.close();
    }
  } finally {
    await captureApp.close();
  }
}

async function verifyHeaderRace(view, instance, request, width) {
  const { page, panel, dialog } = view;
  const button = (root, name) => root.getByRole('button', { name, exact: true });
  const refresh = page.locator('.mail-schedule-heading-actions').getByRole('button', { name: /^刷新/ });
  const url = instance.server + endpoint;
  // Hold the actual SQLite snapshot until the UI has acknowledged a newer operation.
  async function hold(failure = false) {
    const snapshot = Promise.withResolvers();
    const release = Promise.withResolvers();
    const delivered = Promise.withResolvers();
    await page.route(url, async route => {
      try {
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        const json = await response.json();
        snapshot.resolve();
        await release.promise;
        await route.fulfill(failure ? { status: 503, json: { error: '过期的失败' } } : { json });
      } catch (error) {
        snapshot.reject(error);
        if (!route.request().failure()) throw error;
      } finally { delivered.resolve(); }
    }, { times: 1 });
    await Promise.all([page.waitForRequest(url), refresh.click()]);
    await snapshot.promise;
    return async () => {
      release.resolve();
      await delivered.promise;
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(await button(panel, '重试读取项目').count(), 0);
      assert.equal(await panel.getByText(/已不在当前账号/).count(), 0);
    };
  }
  const createdName = '刷新期间的新项目';
  const afterCreate = await hold();
  await button(panel, '新建项目').click();
  await dialog.getByLabel('项目名称').fill(createdName);
  await button(dialog, '创建项目').click();
  await dialog.waitFor({ state: 'hidden' });
  await panel.getByText('项目已创建。').waitFor();
  await afterCreate();
  const rows = (await request(endpoint)).projects.filter(p => p.name === createdName);
  assert.equal(rows.length, 1);
  if (view.mobile) assert.equal(await panel.getByLabel('选择项目').inputValue(), rows[0].id);
  else assert.equal(await panel.getByRole('button', { name: new RegExp(createdName), pressed: true }).count(), 1);

  const afterEdit = await hold();
  const detail = await openDetails(view);
  await button(detail, '编辑进度').click();
  await dialog.getByRole('textbox', { name: '项目下一步', exact: true }).fill('保留更新后的下一步');
  await button(dialog, '添加阶段').click();
  await dialog.getByRole('textbox', { name: '阶段标题' }).fill('刷新并发验收');
  await dialog.getByLabel('运行状态').selectOption('running');
  await button(dialog, '保存进度').click();
  const confirm = button(detail, '确认阶段 刷新并发验收');
  await confirm.waitFor();
  await afterEdit();
  assert.ok(await confirm.isVisible());
  await closeDetails(view);

  const afterConfirm = await hold();
  await openDetails(view);
  await confirm.click();
  await button(dialog, '记录人工确认').click();
  await detail.getByText('已人工确认', { exact: true }).waitFor();
  await afterConfirm();
  assert.ok(await detail.getByText('已人工确认', { exact: true }).isVisible());
  await button(detail, '编辑进度').click();
  assert.equal(await dialog.getByRole('textbox', { name: '项目下一步', exact: true }).inputValue(), '保留更新后的下一步');
  await button(dialog, '放弃草稿').click();
  await closeDetails(view);

  for (const failure of [false, true]) {
    const afterManual = await hold(failure);
    const name = failure ? '更晚的手动刷新' : '手动刷新新增';
    await request(endpoint + '/projects', 'POST', { name }, 201);
    await button(panel, '刷新项目').click();
    const row = view.mobile ? panel.getByLabel('选择项目').locator('option').filter({ hasText: name })
      : panel.getByRole('button', { name: new RegExp(name) });
    await row.waitFor({ state: 'attached' });
    await afterManual();
    assert.equal(await row.count(), 1);
  }
  await page.screenshot({ path: resolve(output, 'refresh-order-' + width + '.png'), animations: 'disabled' });
}

async function verifyRaces() {
  const errors = [];
  for (const mode of ['refresh-order', 'captures', 'edit', 'removed', 'mismatched', 'create']) {
    for (const width of [1360, 375]) {
      const instance = await startOfflineApp({ repoRoot, distDir: resolve(dist), tag: 'project-race' });
      const request = liveRequests(instance, []);
      let view;
      try {
        const { project: original } = await request(endpoint + '/projects', 'POST', { name: 'Zulu' }, 201);
        await request(endpoint + '/captures', 'POST', {
          projectId: original.id, captureId: randomUUID(), title: '仅属于 Zulu', text: '原项目的正文',
        }, 201);
        view = await openWorkbench(width, width === 375 ? 812 : 900, width === 375 ? 'dark' : 'light', undefined, instance);
        const { page, panel, dialog } = view;
        const button = (root, name) => root.getByRole('button', { name, exact: true });
        if (mode === 'refresh-order') {
          await verifyHeaderRace(view, instance, request, width);
        } else if (mode === 'create') {
          const body = [], codes = [];
          await page.route(instance.server + endpoint + '/projects', async route => {
            body.push(route.request().postDataJSON());
            const response = await route.fetch();
            codes.push(response.status());
            if (body.length === 1) return route.fulfill({ status: 503, json: { error: '合成回执中断' } });
            await route.fulfill({ response });
          });
          const start = button(panel, '新建项目');
          const submit = dialog.getByRole('button', { name: /创建项目|重试原请求/ });
          const count = async () => (await request(endpoint)).projects.filter(x => x.name === '同名项目').length;
          await start.click();
          await dialog.getByLabel('项目名称').fill('同名项目');
          await submit.click();
          await dialog.getByRole('alert').waitFor();
          assert.equal(await count(), 1);
          await button(dialog, '返回').click();
          if (view.mobile) {
            await page.reload();
            await page.locator('nav.mobile-bottom-nav').getByRole('button', { name: /^工作台/ }).click();
          }
          await panel.getByText(/项目创建待核对/).waitFor();
          await start.click();
          assert.equal(await dialog.getByLabel('项目名称').inputValue(), '同名项目');
          assert.ok(!await dialog.getByLabel('项目名称').isEditable());
          assert.equal(body.length, 1);
          await page.screenshot({ path: resolve(output, 'pending-' + width + '.png'), animations: 'disabled' });
          await submit.click();
          await dialog.waitFor({ state: 'hidden' });
          assert.equal(await count(), 1, 'lost receipt retry must not create a second project');
          assert.ok(body[0].requestId);
          assert.deepEqual(body[1], body[0]);
          await start.click();
          await dialog.getByLabel('项目名称').fill('同名项目');
          await submit.click();
          await dialog.waitFor({ state: 'hidden' });
          assert.equal(await count(), 2);
          assert.notEqual(body[2].requestId, body[0].requestId);
          assert.deepEqual(codes, [201, 200, 201]);
        } else if (mode === 'mismatched') {
          const detail = await openDetails(view);
          await page.route(instance.server + endpoint + '/projects/' + original.id + '/captures', route =>
            route.fulfill({ json: { items: [{ projectId: randomUUID(), title: '其他项目的记录' }], nextCursor: randomUUID() } }),
            { times: 1 });
          await button(detail, '捕获内容（1）').click();
          await dialog.getByRole('alert').filter({ hasText: /不匹配/ }).waitFor();
          assert.equal(await dialog.getByText('其他项目的记录').count(), 0);
          await button(dialog, '重试读取捕获').click();
          await dialog.getByText('仅属于 Zulu', { exact: true }).waitFor();
          assert.ok(view.requests.some(item => item.path.endsWith(original.id + '/captures')));
        } else {
          await request(endpoint + '/projects', 'POST', { name: 'Alpha' }, 201);
          const release = Promise.withResolvers();
          await page.route(instance.server + endpoint, async route => {
            const response = await route.fetch();
            const { projects } = await response.json();
            await release.promise;
            await route.fulfill({ json: { projects: mode === 'removed' ? projects.filter(p => p.id !== original.id) : projects } });
          }, { times: 1 });
          const refreshing = page.waitForRequest(instance.server + endpoint);
          try {
            await button(panel, '刷新项目').click();
            await refreshing;
            const detail = await openDetails(view);
            await button(detail, mode === 'edit' ? '编辑进度' : '捕获内容（1）').click();
            if (mode === 'edit') await dialog.getByRole('textbox', { name: '项目下一步', exact: true }).waitFor();
            else await dialog.getByText('仅属于 Zulu', { exact: true }).waitFor();
          } finally {
            release.resolve();
          }
          if (mode === 'removed') {
            await dialog.waitFor({ state: 'hidden' });
            await panel.getByText(/Zulu.*已不在/).waitFor();
            assert.equal(await page.getByText('仅属于 Zulu', { exact: true }).count(), 0);
          } else {
            await page.waitForFunction(() => !document.querySelector('.project-progress-dialog header button')?.disabled);
            await page.screenshot({ path: resolve(output, mode + '-' + width + '.png'), animations: 'disabled' });
            assert.equal(await dialog.getByText('Zulu', { exact: true }).count(), 1, 'refresh changed the dialog project');
            if (mode === 'edit') {
              const step = dialog.getByRole('textbox', { name: '项目下一步', exact: true });
              await step.fill('正在编辑 Zulu');
              assert.equal(await step.inputValue(), '正在编辑 Zulu');
            }
            else assert.ok(await dialog.getByText('仅属于 Zulu', { exact: true }).isVisible());
          }
        }
        assert.deepEqual(view.external, []);
        assert.deepEqual(view.pageErrors, []);
        await assertNoOverflow(view);
        results.push({ scenario: 'race-' + mode, width });
        console.log('PASS', mode, width);
      } catch (error) {
        console.error('FAIL', mode, width, error.message);
        errors.push(error);
      } finally {
        await view?.context.close();
        await instance.close();
      }
    }
  }
  if (errors.length) throw new AggregateError(errors, 'Project race regressions');
}

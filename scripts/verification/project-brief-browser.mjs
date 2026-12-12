// Real panel, synthetic projects and an in-memory clipboard. No live endpoints.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { chromePath, loadChromium } from './offline-app.mjs';

const output = resolve(process.argv[2] || '/tmp/astral-project-brief');
await mkdir(output, { recursive: true });
const entry = 'virtual:project-brief';
const bundle = await build({
  root: fileURLToPath(new URL('../../web', import.meta.url)),
  configFile: false, envFile: false, logLevel: 'error',
  build: {
    write: false, cssCodeSplit: false, minify: false,
    rollupOptions: { input: entry, output: { inlineDynamicImports: true } },
  },
  plugins: [{
    name: 'brief',
    resolveId(id) { if (id === entry) return '\0' + entry; },
    load(id) {
      if (id !== '\0' + entry) return;
      return [
        "import { createElement as h } from 'react';",
        "import { createRoot } from 'react-dom/client';",
        "import '/src/motion.css';",
        "import '/src/style.css';",
        "import '/src/theme.css';",
        "import '/src/mail-schedule.css';",
        "import { ProjectProgressPanel } from '/src/ProjectProgressPanel';",
        "const root = createRoot(document.querySelector('main'));",
        "window.mount = sessionToken => root.render(h(ProjectProgressPanel, {",
        "  settings: { url: location.origin, sessionToken, model: 'synthetic' }, compactFirstScreen: innerHeight === 640,",
        "  onCloseDestination() {} }));",
        "window.mount('synthetic');",
      ].join('\n');
    },
  }],
});
const js = bundle.output.find(item => item.type === 'chunk').code;
const css = bundle.output.find(item => item.fileName.endsWith('.css')).source;
const origin = 'http://127.0.0.1:31835';
const endpoint = '/api/assistant/project-progress';
const version = { version: '1.0', commit: 'a121234' };
const evidence = { ...version, label: '保密证据', reference: 'reports/private.json', matchesCurrent: true };
const old = { ...evidence, version: '0.8', matchesCurrent: false };
const stage = (title, status, extra) => ({
  id: title, title, status, nextStep: '', blocker: '', evidence: [],
  confirmation: null, verification: 'unverified', ...extra,
});
const empty = {
  id: 'empty', name: '尚未规划', configured: false, source: 'existing', revision: 0,
  stages: [], version: '', commit: '', nextStep: '', captureCount: 0,
};
const normal = {
  ...empty, ...version, id: 'work', name: '迭代走查', configured: true, revision: 3,
  nextStep: '整理验收记录', captureCount: 2, captures: [{ text: '捕获原文' }],
  stages: [
    stage('键盘操作', 'running', { nextStep: '检查焦点', blocker: '旧依赖' }),
    stage('联调', 'blocked', { blocker: '等待测试环境' }),
    stage('界面走查', 'pending_review', { evidence: [evidence, old], verification: 'matched' }),
    stage('构建', 'done', { evidence: [old], confirmation: old, nextStep: '旧动作' }),
    stage('边界检查', 'pending', { nextStep: '查 /private/tmp/not-for-sharing' }),
  ],
};
const boundary = {
  ...normal, id: 'other', name: '短窗复核', nextStep: 'API_KEY=do-not-share',
  stages: Array.from({ length: 24 }, (_, index) => stage('检查项' + index + '长'.repeat(140), 'blocked',
    { blocker: '待核对'.repeat(160), nextStep: '核对编号 ' + index, confirmation: evidence })),
};
const chromium = await loadChromium();
const browser = await chromium.launch({ executablePath: chromePath, headless: !process.argv.includes('--demo') });
const results = [];
try {
  for (const size of [[320, 568], [390, 844], [1024, 640], [1280, 800]]) await verify(...size);
  await writeFile(resolve(output, 'results.json'), JSON.stringify(results, null, 2));
} finally {
  await browser.close();
}

async function verify(width, height) {
  const phone = width < 769;
  const context = await browser.newContext({
    viewport: { width, height }, hasTouch: phone, isMobile: phone,
    reducedMotion: 'reduce', serviceWorkers: 'block',
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  let list = [normal, empty, boundary], denied = false, reads = 0;
  const errors = [], checks = [];
  await page.addInitScript(() => {
    window.copies = [];
    Object.defineProperty(navigator, 'clipboard', { value: {
      async writeText(text) {
        window.copies.push(text);
        if (window.deny) throw new Error('synthetic');
      },
    } });
    document.execCommand = () => { throw new Error('unexpected native copy'); };
  });
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin || req.method() !== 'GET') {
      errors.push('unexpected request ' + req.method());
      return route.abort();
    }
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body:
      '<!doctype html><html lang="zh-CN" data-theme="' + (width === 320 || width === 1024 ? 'dark' : 'light') +
      '"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
      '<link rel="stylesheet" href="/test.css"><div class="workspace mail-schedule-workspace"><main class="mail-schedule-main mail-schedule-page"></main></div>' +
      '<script type="module" src="/test.js"></script></html>' });
    if (url.pathname === '/test.js') return route.fulfill({ contentType: 'text/javascript', body: js });
    if (url.pathname === '/test.css') return route.fulfill({ contentType: 'text/css', body: css });
    if (url.pathname === endpoint) {
      reads++;
      if (denied) return route.fulfill({ status: 403, json: { error: '权限已变化' } });
      return route.fulfill({ json: { projects: list } });
    }
    if (url.pathname.startsWith('/api/')) errors.push(url.pathname);
    return route.fulfill({ status: 204 });
  });

  const button = name => page.getByRole('button', { name, exact: true });
  const preview = button('进展摘要');
  const area = page.getByRole('textbox', { name: '项目进展摘要正文' });
  const copy = button('复制摘要');
  const dialog = page.getByRole('dialog');
  const focused = async node => assert(await node.evaluate(el => document.activeElement === el));
  const copies = () => page.evaluate(() => window.copies);
  const shot = async key => {
    const overflow = await page.evaluate(() =>
      [document.documentElement, ...document.querySelectorAll('dialog[open], .project-progress-dialog-body, .project-brief, .project-brief textarea')]
        .some(node => node.clientWidth && node.scrollWidth > node.clientWidth + 1));
    assert.equal(overflow, false, 'horizontal overflow in ' + key);
    await page.screenshot({ path: resolve(output, width + '-' + key + '.png'), animations: 'disabled' });
  };
  async function open() {
    if (phone) await button('项目详情').click();
    await preview.click();
    await area.waitFor();
    await focused(dialog.getByRole('heading', { name: '项目进展摘要' }));
    assert(await area.evaluate(el => el.readOnly));
    return area.inputValue();
  }
  async function close() {
    await page.keyboard.press('Escape');
    await area.waitFor({ state: 'hidden' });
    await focused(preview);
    if (phone) {
      await button('返回').click();
      await focused(button('项目详情'));
    }
  }
  async function select(project) {
    if (phone) await page.getByLabel('选择项目').selectOption(project.id);
    else await page.getByRole('group', { name: '项目列表' }).getByText(project.name).click();
  }
  const notify = () => page.evaluate(() => window.dispatchEvent(new Event('astral:project-capture-changed')));
  try {
    await page.goto(origin);
    const text = await open();
    assert.deepEqual(await copies(), []);
    for (const part of ['迭代走查', '等待测试环境', '整理验收记录', '检查焦点', '待验收', '证据匹配 1/2', '历史确认', '证据未匹配'])
      assert(text.includes(part), part);
    assert.doesNotMatch(text, /保密证据|private|捕获原文|旧依赖|旧动作|验收通过/);
    await shot('preview');
    await button('返回').focus();
    await page.keyboard.press('Shift+Tab');
    await focused(copy);
    await page.keyboard.press('Tab');
    await focused(button('返回'));
    await copy.click();
    await dialog.getByText('摘要已复制').waitFor();
    assert.deepEqual(await copies(), [text]);
    await close();
    checks.push('current project, exact copy after explicit click, focus trap and restoration');

    if (phone) await button('项目详情').click();
    await button('编辑进度').click();
    const draft = dialog.getByRole('textbox', { name: '项目下一步', exact: true });
    await draft.fill('未保存的本地备注');
    await button('返回').click();
    await preview.click();
    assert.equal(await area.inputValue(), text);
    await button('返回').click();
    await button('编辑进度').click();
    assert.equal(await draft.inputValue(), '未保存的本地备注');
    await button('返回').click();
    if (phone) await button('返回').click();
    checks.push('unsaved edits stay separate from the preview and survive returning');

    await select(empty);
    const blank = await open();
    assert.match(blank, /尚未规划/);
    assert.match(blank, /暂无阶段/);
    assert.match(blank, /下一步 · 未填写/);
    assert.doesNotMatch(blank, /迭代走查|测试环境/);
    await shot('empty');
    await close();
    checks.push('switch to a project with no action or stage');

    await select(boundary);
    const long = await open();
    assert.doesNotMatch(long, /do-not-share|API_KEY|迭代走查/);
    await page.evaluate(() => { window.deny = true; });
    await copy.click();
    await dialog.getByText(/复制失败/).waitFor();
    await focused(area);
    assert(await area.evaluate(el => el.selectionStart === 0 && el.selectionEnd === el.value.length));
    assert.deepEqual(await copies(), [text, long]);
    await shot('manual');
    await close();
    assert.equal(reads, 1);
    checks.push('long text, failed clipboard selected for manual copy, no extra reads');

    await select(normal);
    await open();
    await area.focus();
    list = [empty];
    await notify();
    await dialog.getByRole('alert').waitFor();
    assert.equal(await area.count(), 0);
    assert.equal(await copy.count(), 0);
    await focused(dialog.getByRole('heading', { name: '项目进展摘要' }));
    await shot('revoked');
    checks.push('project removed while preview open, no fallback to first project');

    list = [normal];
    await page.evaluate(() => window.mount('updated'));
    await open();
    list = [{ ...normal, revision: 4, nextStep: '新修订的下一步' }];
    await notify();
    await dialog.getByRole('alert').waitFor();
    assert.equal(await area.count(), 0);
    await button('返回').click();
    await dialog.waitFor({ state: 'hidden' });
    await button('刷新项目').click();
    assert.match(await open(), /新修订的下一步/);
    checks.push('changed revision stops stale copy until manual refresh');

    await page.evaluate(() => window.mount('replacement'));
    await dialog.waitFor({ state: 'hidden' });
    await open();
    denied = true;
    await notify();
    await dialog.getByRole('alert').waitFor();
    assert.equal(await copy.count(), 0);
    await page.evaluate(() => window.mount(''));
    await page.getByText(/登录账号后/).waitFor();
    assert.equal(await dialog.count(), 0);
    checks.push('permission denied and sign-out clear the preview');

    denied = false;
    list = [];
    await page.evaluate(() => window.mount('fresh'));
    await page.getByText(/暂无项目/).waitFor();
    assert.equal(await preview.count(), 0);
    assert.deepEqual(await copies(), [text, long]);
    assert.deepEqual(errors, []);
    checks.push('empty list without stale controls or automatic copies');
    console.log('PASS', width, checks.length);
    results.push({ width, height, checks, reads, errors });
    if (process.argv.includes('--demo')) {
      list = [normal, empty, boundary];
      await page.evaluate(() => { window.deny = false; window.mount('demo'); });
      await open();
      await page.waitForEvent('close', { timeout: 0 });
    }
  } catch (error) {
    await shot('failure').catch(() => {});
    console.log(width, checks, errors);
    throw error;
  } finally {
    await context.close();
  }
}

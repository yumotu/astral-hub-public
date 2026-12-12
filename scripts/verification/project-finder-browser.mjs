// node scripts/verification/project-finder-browser.mjs <out> [--live]
// Real panel with synthetic data. --live also tests the built shell and local HTTP service.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const output = resolve(process.argv[2] || '/tmp/astral-project-finder');
await mkdir(output, { recursive: true });
const entry = 'virtual:project-finder';
const bundle = await build({
  root: fileURLToPath(new URL('../../web', import.meta.url)),
  configFile: false,
  envFile: false,
  logLevel: 'error',
  build: {
    write: false,
    cssCodeSplit: false,
    minify: false,
    rollupOptions: { input: entry, output: { inlineDynamicImports: true } },
  },
  plugins: [
    {
      name: 'finder',
      resolveId(id) {
        if (id === entry) return '\0' + entry;
      },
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
          'window.mount = sessionToken => root.render(h(ProjectProgressPanel, {',
          "  settings: { url: location.origin, sessionToken, model: 'synthetic' }, compactFirstScreen: innerHeight === 640 || innerHeight === 620,",
          '  onCloseDestination() {} }));',
          "window.mount('synthetic');",
        ].join('\n');
      },
    },
  ],
});
const js = bundle.output.find((item) => item.type === 'chunk').code;
const css = bundle.output.find((item) => item.fileName.endsWith('.css')).source;
const origin = 'http://127.0.0.1:31862';
const endpoint = '/api/assistant/project-progress';

const sample = (id, name, version) => ({
  id,
  name,
  version,
  source: 'manual',
  configured: true,
  revision: 1,
  commit: '',
  captureCount: 1,
  stages: [],
  nextStep: '下一步 ' + version,
});
const first = sample('original', '首个项目', '起点');
const same = '相同名称';
const left = sample('manual-00000123', same, '一号');
const right = { ...sample('linked-00000124', same, '二号'), source: 'existing' };
const long = {
  ...sample('long', '长中文资料'.repeat(28) + '末尾 [a+b] <em>', '未维护'),
  configured: false,
};
const projects = [
  first,
  left,
  ...Array.from({ length: 96 }, (_, i) => sample('p' + i, '候选项目 ' + i, 'v' + i)),
  long,
  right,
];
const results = [];
const chromium = await loadChromium();
const browser = await chromium.launch({ executablePath: chromePath });
try {
  for (const [width, height] of [
    [1280, 800],
    [1024, 640],
    [390, 844],
    [380, 620],
    [320, 568],
  ])
    await verify(width, height);
  if (process.argv.includes('--live')) await verifyBuiltShell();
  await writeFile(resolve(output, 'results.json'), JSON.stringify(results, null, 2));
} finally {
  await browser.close();
}

async function verify(width, height) {
  const mobile = width <= 768;
  const compact = height === 640 || height === 620;
  const context = await browser.newContext({
    viewport: { width, height },
    hasTouch: mobile,
    isMobile: mobile,
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  let list = projects,
    denied = false,
    gate;
  const calls = [],
    errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin || req.method() !== 'GET') {
      errors.push('unexpected request ' + req.method());
      return route.abort();
    }
    if (url.pathname === '/')
      return route.fulfill({
        contentType: 'text/html',
        body:
          '<!doctype html><html lang="zh-CN" data-theme="' +
          (compact ? 'dark' : 'light') +
          '"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
          '<link rel="stylesheet" href="/test.css"><div class="workspace mail-schedule-workspace"><main class="mail-schedule-main mail-schedule-page"></main></div>' +
          '<script type="module" src="/test.js"></script></html>',
      });
    if (url.pathname === '/test.js')
      return route.fulfill({ contentType: 'text/javascript', body: js });
    if (url.pathname === '/test.css') return route.fulfill({ contentType: 'text/css', body: css });
    calls.push(url.pathname + url.search);
    if (url.pathname === endpoint) {
      await gate?.promise;
      return denied
        ? route.fulfill({ status: 403, json: { error: '合成目录不可用' } })
        : route.fulfill({ json: { projects: list } });
    }
    const project = list.find(
      (item) => url.pathname === endpoint + '/projects/' + item.id + '/captures',
    );
    if (project)
      return route.fulfill({
        json: {
          items: [
            {
              projectId: project.id,
              id: 'row',
              title: '捕获属于' + project.version,
              createdAt: '2026-12-01',
              text: '合成正文',
            },
          ],
          nextCursor: null,
        },
      });
    errors.push(url.pathname);
    return route.abort();
  });

  const panel = page.locator('.project-progress-panel');
  const dialog = page.getByRole('dialog');
  const button = (name) => page.getByRole('button', { name, exact: true });
  const trigger = button('快速找项目');
  const select = panel.getByLabel('选择项目');
  const active = async (id) => assert.equal(await select.inputValue(), id);
  const shot = async (name) => {
    assert.ok(
      await panel.evaluate((el) =>
        [
          document.documentElement,
          el,
          ...el.querySelectorAll(
            'dialog[open],dialog[open] .project-progress-dialog-body,.project-finder-results',
          ),
        ].every((node) => node.scrollWidth <= node.clientWidth + 1),
      ),
      width + ' ' + name,
    );
    await page.screenshot({
      path: resolve(output, width + '-' + name + '.png'),
      animations: 'disabled',
    });
  };
  try {
    await page.goto(origin);
    await button('刷新项目').waitFor();
    await active(first.id);
    const next = panel.locator('.project-progress-next:visible').first();
    await shot('initial');
    const position = await next.boundingBox();
    const input = dialog.getByRole('searchbox', { name: '查找项目名称' });
    const rows = dialog.getByRole('list', { name: '匹配的项目' }).getByRole('button');
    const focused = (el) => el.evaluate((node) => node === document.activeElement);
    const open = async () => {
      await trigger.click();
      await input.waitFor();
      assert.ok(await focused(input));
      assert.equal(await input.inputValue(), '');
    };
    const close = async () => {
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      assert.ok(await focused(trigger));
    };
    const details = async () => {
      if (!mobile) return panel.locator('.project-progress-details');
      await button('项目详情').click();
      return dialog;
    };
    const back = async () => {
      await dialog.getByRole('button', { name: '返回' }).click();
      if (mobile) await dialog.getByRole('button', { name: '返回' }).click();
      await dialog.waitFor({ state: 'hidden' });
    };
    const edit = async () => {
      await (await details()).getByRole('button', { name: '编辑进度' }).click();
      const step = dialog.getByRole('textbox', { name: '项目下一步' });
      await step.waitFor();
      return step;
    };
    const refresh = async () => {
      const read = page.waitForResponse(origin + endpoint);
      await button('刷新项目').click();
      await read;
      await page.waitForFunction(
        () => !document.querySelector('.project-progress-panel-heading button')?.disabled,
      );
    };
    const lookup = async (version) => {
      await open();
      await input.fill(same);
      await rows.filter({ hasText: version }).click();
      await dialog.waitFor({ state: 'hidden' });
    };
    const before = calls.length;
    await open();
    assert.equal(await rows.count(), 100);
    // The short-window drawer can still be sliding in on its first visible frame.
    await dialog.evaluate(async (el) =>
      Promise.all(el.getAnimations().map((animation) => animation.finished)),
    );
    const fieldY = (await input.boundingBox()).y;
    await input.fill('完全不存在');
    await dialog.getByText(/没有匹配/).waitFor();
    assert.equal(await rows.count(), 0);
    assert.equal((await input.boundingBox()).y, fieldY);
    await shot('zero');
    await button('清空查找').click();
    assert.ok(await focused(input));
    assert.equal(await rows.count(), 100);
    await input.fill('末尾 [A+B]');
    assert.equal(await rows.count(), 1);
    assert.equal(await rows.locator('em').count(), 0);
    await shot('long');
    await input.fill(same);
    assert.equal(await rows.count(), 2);
    assert.match(await rows.first().innerText(), /手工项目.*00000123/);
    assert.match(await rows.last().innerText(), /已有项目.*00000124/);
    await input.press('ArrowDown');
    assert.ok(await focused(rows.first()));
    await page.keyboard.press('ArrowDown');
    assert.ok(await focused(rows.last()));
    await shot('matches');
    await active(first.id);
    await close();
    await active(first.id);
    await open();
    await input.fill(same);
    await input.press('Enter');
    assert.ok(await focused(rows.first()));
    await page.keyboard.press('ArrowUp');
    assert.ok(await focused(input));
    await input.press('ArrowUp');
    await page.keyboard.press('Enter');
    await dialog.waitFor({ state: 'hidden' });
    await active(right.id);
    if (!mobile)
      assert.ok(
        await panel.locator('.project-progress-list button[aria-pressed=true]').evaluate((el) => {
          const box = el.closest('ul').getBoundingClientRect();
          const target = el.getBoundingClientRect();
          return target.top >= box.top - 1 && target.bottom <= box.bottom + 1;
        }),
      );
    assert.ok(await focused(trigger));
    assert.equal(calls.length, before);
    assert.equal(await next.locator('p').textContent(), right.nextStep);
    const draft = '只属于二号的编辑';
    await (await edit()).fill(draft);
    await back();
    await lookup(left.version);
    await active(left.id);
    assert.equal(await (await edit()).inputValue(), left.nextStep);
    await back();
    await (await details()).getByRole('button', { name: '捕获内容（1）' }).click();
    await dialog.getByText('捕获属于一号').waitFor();
    await back();
    await lookup(right.version);
    await (await details()).getByRole('button', { name: '捕获内容（1）' }).click();
    await dialog.getByText('捕获属于二号').waitFor();
    assert.equal(await dialog.getByText('捕获属于一号').count(), 0);
    await back();
    list = [left, first, right];
    gate = Promise.withResolvers();
    const started = page.waitForRequest(origin + endpoint);
    await button('刷新项目').click();
    await started;
    await open();
    await input.fill(same);
    assert.equal(await rows.count(), 0);
    gate.resolve();
    await rows.first().waitFor();
    assert.equal(await input.inputValue(), same);
    await close();
    await active(right.id);
    assert.equal(await (await edit()).inputValue(), draft);
    await back();
    list = [first, left];
    await refresh();
    await panel.getByText(/已不在.*草稿已保留/).waitFor();
    await active('');
    assert.equal(await panel.locator('.project-progress-next:visible').count(), 0);
    await shot('removed');
    list = [right, left, first];
    await refresh();
    await active('');
    await lookup(right.version);
    assert.equal(await (await edit()).inputValue(), draft);
    await back();
    await open();
    await input.fill(same);
    list = [first, left];
    await page.evaluate(() => window.dispatchEvent(new Event('astral:project-capture-changed')));
    await dialog.getByText(/部分项目已变化/).waitFor();
    assert.equal(await rows.count(), 1);
    assert.match(await rows.first().innerText(), /一号/);
    await close();
    denied = true;
    await refresh();
    await panel.getByRole('alert').waitFor();
    assert.equal(await trigger.count(), 0);
    await shot('denied');
    denied = false;
    list = [];
    await refresh();
    await panel.getByText(/暂无项目/).waitFor();
    assert.equal(await trigger.count(), 0);
    await shot('empty');
    list = projects;
    await refresh();
    await open();
    await input.fill('本次登录关键词');
    await page.evaluate(() => window.mount('second'));
    await dialog.waitFor({ state: 'hidden' });
    await open();
    assert.equal(await input.inputValue(), '');
    await close();
    assert.deepEqual(errors, []);
    assert.ok(
      calls.every((path) =>
        [
          endpoint,
          endpoint + '/projects/' + left.id + '/captures',
          endpoint + '/projects/' + right.id + '/captures',
        ].includes(path),
      ),
    );
    assert.ok(
      await page.evaluate(
        () =>
          ![localStorage, sessionStorage].some((store) =>
            JSON.stringify(store).includes('本次登录关键词'),
          ),
      ),
    );
    results.push({
      width,
      position,
      searchRequests: 0,
      count: 100,
      draftRestored: true,
      staleTargetCleared: true,
      focusRestored: true,
    });
    console.log('PASS', width, height);
  } finally {
    await context.close();
  }
}

async function verifyBuiltShell() {
  const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
  const app = await startOfflineApp({
    repoRoot,
    distDir: resolve(repoRoot, 'dist'),
    tag: 'finder',
  });
  try {
    // With identical metadata, only the ID can distinguish these real directory entries.
    const create = async () => {
      const response = await fetch(app.server + endpoint + '/projects', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + app.owner.token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: same }),
      });
      assert.equal(response.status, 201);
      return (await response.json()).project;
    };
    const pair = [await create(), await create()];
    for (const width of [320, 1360]) {
      const mobile = width < 769;
      const context = await browser.newContext({
        viewport: { width, height: mobile ? 568 : 900 },
        isMobile: mobile,
        hasTouch: mobile,
        reducedMotion: 'reduce',
        serviceWorkers: 'block',
      });
      try {
        await signInContext(context, app);
        const errors = [],
          reads = [];
        await context.route('**/*', (route) => {
          const url = new URL(route.request().url());
          if (url.origin !== app.server) {
            errors.push('unexpected origin');
            return route.abort();
          }
          if (url.pathname.startsWith(endpoint)) reads.push(url.pathname);
          return route.continue();
        });
        const page = await context.newPage();
        page.setDefaultTimeout(6000);
        page.on('pageerror', (error) => errors.push(error.message));
        await page.goto(app.server);
        await page
          .locator(mobile ? 'nav.mobile-bottom-nav' : 'aside.sidebar nav[aria-label="主导航"]')
          .getByRole('button', { name: /^工作台/ })
          .click();
        const panel = page.locator('.project-progress-panel');
        const trigger = panel.getByRole('button', { name: '快速找项目' });
        await trigger.waitFor();
        const select = panel.getByLabel('选择项目');
        const current = await select.inputValue();
        const target = pair.find((p) => p.id !== current);
        const count = reads.length;
        await trigger.click();
        const finder = page.getByRole('dialog', { name: '快速找项目' });
        await finder.getByRole('searchbox').fill(same);
        const options = finder.getByRole('list', { name: '匹配的项目' }).getByRole('button');
        assert.equal(await options.count(), 2);
        assert.equal(await select.inputValue(), current);
        await page.screenshot({
          path: resolve(output, 'live-' + width + '.png'),
          animations: 'disabled',
        });
        await options.filter({ hasText: target.id.slice(-8) }).click();
        await finder.waitFor({ state: 'hidden' });
        assert.equal(await select.inputValue(), target.id);
        assert.equal(reads.length, count);
        assert.deepEqual(errors, []);
        console.log('PASS built shell and real project IDs', width);
      } finally {
        await context.close();
      }
    }
  } finally {
    await app.close();
  }
}

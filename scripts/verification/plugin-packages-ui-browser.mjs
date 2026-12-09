// The plugin package section, its management and the plugin page inside the
// real web app, in a real browser, with an isolated app, the example plugin and
// a synthetic model. Run `npm run build` first: the app serves the built pages
// from dist/.
//
//   ASTRAL_PLAYWRIGHT_MODULE=<playwright-core/index.mjs> node scripts/verification/plugin-packages-ui-browser.mjs [输出目录]
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { appendFile, cp, mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { strToU8, zipSync } from 'fflate';
import { createApp } from '../../server/index.mjs';

const { chromium } = await import(process.env.ASTRAL_PLAYWRIGHT_MODULE || 'playwright-core');
const output = resolve(process.argv[2] || '/tmp/astral-plugin-packages-ui');
const root = await mkdtemp(join(tmpdir(), 'astral-plugin-packages-ui-'));
const widths = [1360, 768, 375, 320];
const adminWidths = [1360, 375, 320];
const heights = { 1360: 860, 768: 900, 375: 760, 320: 640 };
let app;
let browser;
let server;
const results = [];
const check = (name, condition, detail) => {
  results.push({ name, ok: !!condition, ...(condition ? {} : { detail }) });
  console.log(
    (condition ? '通过  ' : '失败  ') + name + (condition ? '' : '  ' + JSON.stringify(detail)),
  );
};
const watchdog = setTimeout(() => {
  check('验收脚本在限定时间内结束', false, '超过 420 秒');
  console.log(
    JSON.stringify({
      checks: results.length,
      failed: results.filter((item) => !item.ok).length,
      output,
    }),
  );
  process.exit(1);
}, 420000);

// Inside the app page: visible text below 12px and horizontal overflow.
const audit = () => {
  const small = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent.trim();
    const element = node.parentElement;
    if (!text || !element) continue;
    const style = getComputedStyle(element);
    const box = element.getBoundingClientRect();
    if (style.visibility === 'hidden' || style.display === 'none' || !box.width || !box.height)
      continue;
    if (parseFloat(style.fontSize) < 12) small.push(text.slice(0, 16) + ':' + style.fontSize);
  }
  const documentElement = document.documentElement;
  return {
    small,
    overflow: documentElement.scrollWidth - documentElement.clientWidth,
    pageOverflow: documentElement.scrollHeight - innerHeight,
  };
};

try {
  const index = new URL('../../dist/index.html', import.meta.url);
  let built = true;
  try {
    await readFile(index);
  } catch {
    built = false;
  }
  assert.ok(built, '没有找到 dist/index.html，请先执行 npm run build。');
  await mkdir(output, { recursive: true });

  const admin = 'plugin-packages-ui-admin-' + Date.now();
  const model = [];
  let clockOffset = 0;
  const appOptions = {
    now: () => Date.now() + clockOffset,
    token: admin,
    dataDir: root,
    startBriefings: false,
    startInvestmentScheduler: false,
    notifications: { start: false },
    piConfig: {
      url: 'http://plugin-packages-ui-pi',
      token: 'synthetic-fixture',
      fetch: async (url) => {
        const path = new URL(url).pathname;
        if (path === '/schedules/pending') return Response.json({ runs: [] });
        if (path === '/projects') return Response.json({ projects: [] });
        if (path === '/sessions/context')
          return Response.json({ model: 'synthetic-fixture-model', contextWindow: 128000 });
        return Response.json({ ok: true });
      },
    },
    aiConfig: {
      apiKey: 'synthetic-plugin-packages-key',
      model: 'synthetic-model',
      fetch: async (url, options) => {
        const text = JSON.parse(options.body).messages.at(-1).content;
        model.push(text);
        if (text.includes('失败')) return new Response('unavailable', { status: 500 });
        return Response.json({
          choices: [
            {
              finish_reason: 'stop',
              message: { content: '周三评审新界面\n周五前交季度小结\n回复设计师' },
            },
          ],
        });
      },
    },
  };
  // The app is started again below on the same data, to see what the server
  // makes of package files that changed after an import.
  const start = async () => {
    app = await createApp(appOptions);
    await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    server = 'http://127.0.0.1:' + app.server.address().port;
  };
  const stop = () => new Promise((resolve) => app.server.close(resolve));
  await start();
  const request = async (path, authorization, data, method = data ? 'POST' : 'GET') => {
    const response = await fetch(server + '/api' + path, {
      method,
      headers: {
        ...(authorization ? { Authorization: 'Bearer ' + authorization } : {}),
        ...(data ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(data ? { body: JSON.stringify(data) } : {}),
    });
    return { status: response.status, body: await response.json() };
  };
  const password = 'Plugin-Packages-UI-Password-2026!';
  const owner = (
    await request('/auth/bootstrap', admin, {
      username: 'owner',
      displayName: '管理员',
      password,
      adminToken: admin,
    })
  ).body;
  const invite = (await request('/auth/invitations', owner.token, {})).body;
  const member = (
    await request('/auth/register', null, {
      username: 'member',
      displayName: '成员',
      password,
      invite: invite.code,
    })
  ).body;

  browser = await chromium.launch({
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true,
  });
  const openApp = async (account, theme) => {
    const context = await browser.newContext({
      viewport: { width: widths[0], height: heights[widths[0]] },
      locale: 'zh-CN',
      timezoneId: 'Asia/Shanghai',
      colorScheme: theme,
    });
    await context.addInitScript(
      ({ account, theme }) => {
        // The page of a plugin runs in a frame of its own and keeps nothing of the account.
        if (self !== top || location.origin !== account.server) return;
        sessionStorage.setItem('astral.account', JSON.stringify(account));
        localStorage.setItem('astral.appearance', theme);
        localStorage.setItem('astral.appearanceMode', theme);
      },
      { account: { ...account, server }, theme },
    );
    const page = await context.newPage();
    const seen = { external: [], errors: [] };
    page.on('request', (req) => {
      if (!req.url().startsWith(server) && !/^(data|blob|about):/.test(req.url()))
        seen.external.push(req.url());
    });
    page.on('pageerror', (error) => seen.errors.push('pageerror: ' + error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') seen.errors.push(message.text().slice(0, 200));
    });
    await page.goto(server + '/', { waitUntil: 'domcontentloaded', timeout: 30000 });
    return { context, page, seen };
  };
  const openPlugins = async (page) => {
    const entry = page
      .locator('aside.sidebar')
      .getByRole('navigation', { name: '主导航' })
      .getByRole('button', { name: '载入或管理插件' });
    await entry.click({ timeout: 15000 });
    await page.locator('.plugins-overview-heading h1').waitFor({ timeout: 15000 });
  };
  const settle = (page) => page.waitForTimeout(500);
  // The frame object of the plugin page inside the app page.
  const pluginFrame = async (page) =>
    await (await page.locator('.plugin-page-embed iframe').elementHandle()).contentFrame();
  const section = (page) => page.locator('section.plugin-packages');
  const card = (page) => section(page).locator('[data-package="daily-brief"]');
  const flow = (page) => page.locator('.plugin-packages-flow');
  const dialog = (page) => page.locator('.plugin-packages-dialog');
  const button = (locator, name) => locator.getByRole('button', { name, exact: true });
  const text = async (locator) => (await locator.textContent()).replace(/\s+/g, ' ').trim();
  const listNotice = (page) => section(page).locator(':scope > .plugin-packages-notice').first();
  const back = (page) =>
    page.evaluate(() =>
      window.dispatchEvent(new Event('astral-native-back', { cancelable: true })),
    );
  const focusText = (page) =>
    page.evaluate(() => (document.activeElement?.textContent ?? '').replace(/\s+/g, ' ').trim());

  // Without packages the page is exactly what it was for a regular member.
  const first = await openApp(member, 'light');
  await openPlugins(first.page);
  await settle(first.page);
  check('没有导入插件包时，成员的插件页不显示这一分组', (await section(first.page).count()) === 0);
  await first.context.close();

  const plugin = join(root, 'daily-brief.astral-plugin');
  const repo = new URL('../..', import.meta.url).pathname;
  const pack = (directory, target) =>
    promisify(execFile)(process.execPath, ['scripts/pack-plugin.mjs', directory, target], {
      cwd: repo,
    });
  await pack('examples/plugins/daily-brief', plugin);
  // The same example with a higher version number, for an upgrade.
  const newer = join(root, 'newer');
  await cp(join(repo, 'examples/plugins/daily-brief'), newer, { recursive: true });
  const newerManifest = JSON.parse(await readFile(join(newer, 'manifest.json')));
  await writeFile(
    join(newer, 'manifest.json'),
    JSON.stringify({ ...newerManifest, version: '1.0.1' }, null, 2) + '\n',
  );
  const newerPlugin = join(root, 'daily-brief-1.0.1.astral-plugin');
  const exampleFiles = [
    'README.md',
    'index.mjs',
    'manifest.json',
    'ui/app.js',
    'ui/index.html',
    'ui/style.css',
  ];
  // Files an administrator might pick by mistake.
  const textFile = join(root, 'notes.txt');
  const plainFile = join(root, 'plain.astral-plugin');
  const largeFile = join(root, 'large.astral-plugin');
  const brokenFile = join(root, 'broken.astral-plugin');
  await writeFile(textFile, '只是一段笔记。');
  await writeFile(plainFile, '这不是插件包，只是改了扩展名的文本。');
  await writeFile(largeFile, new Uint8Array(1024 * 1024 + 1));
  await writeFile(
    brokenFile,
    zipSync({
      'manifest.json': strToU8(
        JSON.stringify({
          manifestVersion: 1,
          id: 'broken-pack',
          name: '坏包',
          description: '清单里缺少版本号',
          author: { name: '测试' },
          entry: 'index.mjs',
          functions: [
            {
              id: 'ping',
              description: '返回一句话',
              expose: ['assistant'],
              input: { type: 'object', properties: {}, required: [], additionalProperties: false },
            },
          ],
        }),
      ),
      'index.mjs': strToU8('export default {};'),
    }),
  );

  // ── The administrator ───────────────────────────────────────────────────────
  const ownerPage = await openApp(owner, 'light');
  const page = ownerPage.page;
  await openPlugins(page);
  const empty = {
    count: await text(section(page).locator('.plugin-packages-count')),
    state: await text(section(page).locator('.plugin-packages-empty h3')),
    detail: await text(section(page).locator('.plugin-packages-empty p')),
    import: await button(section(page), '导入插件包').count(),
    toolbar: await page.locator('.plugins-toolbar').count(),
  };
  check(
    '没有导入插件包时，管理员看到分组、空状态和「导入插件包」，内置插件仍在下方',
    empty.count === '尚未导入' &&
      empty.state === '还没有导入插件包' &&
      empty.detail ===
        '插件包由管理员导入，导入后会出现在这里。带页面的插件可以直接打开使用，其他插件在助手里调用。' &&
      empty.import === 1 &&
      empty.toolbar === 1,
    empty,
  );
  await button(section(page), '导入插件包').click();
  await page.locator('.plugin-packages-dropzone-input').waitFor({ timeout: 5000 });
  await settle(page);
  const importView = {
    title: await text(page.locator('.plugin-page-title h1')),
    meta: await text(page.locator('.plugin-page-title p')),
    heading: await page.locator('.plugins-overview-heading').count(),
    toolbar: await page.locator('.plugins-toolbar').count(),
    accept: await page.locator('.plugin-packages-dropzone-input').getAttribute('accept'),
    hint: await text(page.locator('.plugin-packages-dropzone-hint')),
    focus: await focusText(page),
  };
  check(
    '导入视图接管整页：有标题、说明、文件选择区和返回',
    importView.title === '导入插件包' &&
      importView.meta === '上传后先显示插件包的内容和它可以做的事，确认后才会导入。' &&
      importView.heading === 0 &&
      importView.toolbar === 0 &&
      importView.accept === '.astral-plugin' &&
      importView.hint === '文件扩展名是 .astral-plugin，压缩后不超过 1 MiB。' &&
      importView.focus === '插件',
    importView,
  );

  let uploads = 0;
  const countUploads = (req) => {
    if (req.method() === 'POST' && req.url().endsWith('/api/plugin-packages/imports')) uploads++;
  };
  page.on('request', countUploads);
  // The server's answer to choosing a file. A refused file may bring no answer.
  const staged = () =>
    page.waitForResponse((response) => response.url().endsWith('/api/plugin-packages/imports'), {
      timeout: 15000,
    });
  const pick = async (file) => {
    const answer = staged();
    await page.locator('.plugin-packages-dropzone-input').setInputFiles(file);
    return answer;
  };
  const refusal = () => flow(page).locator('.plugin-packages-notice.is-error').first();
  const waitNotice = (name) =>
    flow(page)
      .locator('.plugin-packages-notice', { hasText: name })
      .first()
      .waitFor({ timeout: 15000 });

  // A file that is not a plugin package is refused before anything is uploaded.
  await page.locator('.plugin-packages-dropzone-input').setInputFiles(textFile);
  await waitNotice('请选择扩展名是 .astral-plugin 的文件');
  check('扩展名不对的文件只提示，不上传', uploads === 0);
  await page.locator('.plugin-packages-dropzone-input').setInputFiles(largeFile);
  await waitNotice('插件包压缩后不能超过 1 MiB');
  const large = {
    title: await text(refusal().locator('b')),
    detail: await text(refusal().locator('.plugin-packages-notice-detail')),
  };
  check(
    '超过 1 MiB 的文件在上传前被拒绝，说法与服务器一致',
    uploads === 0 &&
      large.title === '这个插件包不能导入' &&
      large.detail === '插件包压缩后不能超过 1 MiB。',
    { ...large, uploads },
  );

  // Picking again opens the file chooser. Files that reach the server are
  // refused there, and the reason shown is the server's own.
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser', { timeout: 5000 }),
    button(refusal(), '重新选择').click(),
  ]);
  const plainAnswer = staged();
  await chooser.setFiles(plainFile);
  const plain = await plainAnswer;
  await waitNotice('文件不是有效的插件包');
  const refusedPlain = {
    status: plain.status(),
    title: await text(refusal().locator('b')),
    detail: await text(refusal().locator('.plugin-packages-notice-detail')),
  };
  check(
    '改了扩展名的文本文件被服务器拒绝，「重新选择」可以打开文件选择，原因显示的是服务器的中文说法',
    plain.status() === 400 &&
      refusedPlain.title === '这个插件包不能导入' &&
      refusedPlain.detail === '文件不是有效的插件包（zip 格式）。',
    refusedPlain,
  );
  const broken = await pick(brokenFile);
  await waitNotice('「version」');
  const refusedBroken = {
    status: broken.status(),
    text: await text(refusal()),
  };
  check(
    '清单缺字段时，原因指出是哪个字段',
    refusedBroken.status === 400 &&
      refusedBroken.text.startsWith('这个插件包不能导入') &&
      refusedBroken.text.includes('「version」应该是字符串'),
    refusedBroken,
  );

  const [again] = await Promise.all([
    page.waitForEvent('filechooser', { timeout: 5000 }),
    button(refusal(), '重新选择').click(),
  ]);
  const previewAnswer = staged();
  await again.setFiles(plugin);
  await previewAnswer;
  await page.locator('.plugin-packages-flow-actions').waitFor({ timeout: 5000 });
  await settle(page);
  const identity = page.locator('.plugin-packages-card.is-identity');
  const preview = {
    title: await text(page.locator('.plugin-page-title h1')),
    chip: await text(identity.locator('.plugin-packages-tag')),
    name: await text(identity.locator('h2')),
    facts: (await identity.locator('dt').allTextContents()).join('|'),
    values: (await identity.locator('dd').allTextContents()).join('|').replace(/\s+/g, ''),
    info: await text(page.locator('.plugin-packages-column > .plugin-packages-notice.is-info')),
    sections: (await page.locator('.plugin-packages-card-title').allTextContents()).join('|'),
    permissions: (
      await page.locator('.plugin-packages-permission-copy > b').allTextContents()
    ).join('|'),
    risks: (await page.locator('.plugin-packages-risk').allTextContents()).join('|'),
    hosts: (await page.locator('.plugin-packages-permission-list code').allTextContents()).join(
      '|',
    ),
    provided: (await page.locator('.plugin-packages-function-head code').allTextContents()).join(
      '|',
    ),
    where: (await page.locator('.plugin-packages-where').allTextContents()).join('|'),
    ui: await text(page.locator('.plugin-packages-identity-line')),
    files: await text(page.locator('.plugin-packages-files-count')),
    hint: await text(page.locator('.plugin-packages-flow-hint')),
    buttons: (await page.locator('.plugin-packages-flow-buttons button').allTextContents()).join(
      '|',
    ),
  };
  check(
    '确认页显示包信息、新插件提示、可以做的事、提供的功能、界面和文件数',
    preview.title === '确认导入插件包' &&
      preview.chip === '新插件' &&
      preview.name === '今日速览' &&
      preview.facts === '插件 id|作者|许可证|要求的星屿版本|文件大小|校验值' &&
      preview.values.startsWith('daily-brief|AstralHub|MIT|>=0.10.0|') &&
      preview.info === '这是一个新的插件，导入后处于启用状态。' &&
      preview.sections === '插件可以做的事|提供的功能|界面' &&
      preview.permissions === '调用星屿的模型|调用星屿功能' &&
      preview.risks === '中风险|中风险' &&
      preview.hosts === 'agenda.list|briefing.read' &&
      preview.provided === 'morning|tidy' &&
      preview.where === '在助手中使用|在助手中使用|在插件页面中使用' &&
      preview.ui === '今日速览ui/index.html' &&
      /^6 个，共 [\d.]+ (?:KiB|B)$/.test(preview.files) &&
      preview.hint === '这份预览 5 分钟内有效，过期后需要重新上传。' &&
      preview.buttons === '放弃|确认导入',
    preview,
  );

  // Widths and themes of the confirmation, before anything is registered.
  const layout = [];
  const shoot = async (name) => {
    for (const width of adminWidths) {
      await page.setViewportSize({ width, height: heights[width] });
      await page.evaluate(() => window.scrollTo(0, 0));
      await settle(page);
      const measured = await page.evaluate(audit);
      await page.screenshot({ path: join(output, `${name}-${width}-${page.theme}.png`) });
      if (measured.small.length || measured.overflow > 1)
        layout.push({ view: name, width, theme: page.theme, ...measured });
    }
  };
  const setTheme = async (theme) => {
    await page.setViewportSize({ width: 1360, height: 860 });
    await button(page, theme === 'dark' ? '切换为深色主题' : '切换为浅色主题').click();
    await page.waitForFunction((value) => document.documentElement.dataset.theme === value, theme, {
      timeout: 5000,
    });
    page.theme = theme;
  };
  page.theme = 'light';
  for (const theme of ['light', 'dark']) {
    if (theme === 'dark') await setTheme(theme);
    await shoot('admin-preview');
    // The confirmation stays in view at the bottom of a long preview.
    for (const width of adminWidths) {
      await page.setViewportSize({ width, height: heights[width] });
      await settle(page);
      const bar = await page.locator('.plugin-packages-flow-actions').evaluate((element) => {
        const box = element.getBoundingClientRect();
        return { top: box.top, bottom: box.bottom, viewport: innerHeight };
      });
      if (bar.bottom > bar.viewport + 1 || bar.top < 0)
        layout.push({ view: 'preview-bar', width, theme, ...bar });
    }
  }
  await setTheme('light');
  await page.locator('.plugin-packages-files summary').click();
  const files = (await page.locator('.plugin-packages-files li code').allTextContents())
    .sort()
    .join('|');
  check('文件列表可以展开，列出包里的每个文件', files === exampleFiles.join('|'), files);

  // A preview older than five minutes is refused by the server. That answer is
  // simulated here, because waiting is not practical.
  const expiredMessage = '导入预览已过期，请重新上传插件包。';
  await page.route('**/api/plugin-packages/imports/*/confirm', (route) =>
    route.fulfill({
      status: 409,
      contentType: 'application/json',
      body: JSON.stringify({ error: expiredMessage }),
    }),
  );
  await button(page.locator('.plugin-packages-flow-buttons'), '确认导入').click();
  await waitNotice(expiredMessage);
  const expired = {
    title: await text(page.locator('.plugin-page-title h1')),
    heading: await text(refusal().locator('b')),
    retry: await button(refusal(), '重新选择').count(),
    preview: await page.locator('.plugin-packages-flow-actions').count(),
  };
  check(
    '预览过期（模拟服务器的回答）：回到导入视图，提示过期并可以重新选择',
    expired.title === '导入插件包' &&
      expired.heading === '预览已过期' &&
      expired.retry === 1 &&
      expired.preview === 0,
    expired,
  );
  await page.unroute('**/api/plugin-packages/imports/*/confirm');
  for (const theme of ['light', 'dark']) {
    if (theme === 'dark') await setTheme(theme);
    await shoot('admin-import');
  }
  await setTheme('light');

  const registered = async () => (await request('/plugin-packages', owner.token)).body.packages;
  const gone = async (id) =>
    (await request('/plugin-packages/imports/' + id, owner.token)).status === 404;
  const enterImport = async () => {
    await button(section(page), '导入插件包').click();
    await page.locator('.plugin-packages-dropzone-input').waitFor({ timeout: 5000 });
  };
  const toPreview = async () => {
    const answer = staged();
    await page.locator('.plugin-packages-dropzone-input').setInputFiles(plugin);
    const id = (await (await answer).json()).importId;
    await page.locator('.plugin-packages-flow-actions').waitFor({ timeout: 5000 });
    return id;
  };

  // Leaving the preview gives the import up, whether by the system back action
  // or by the button.
  const [third] = await Promise.all([
    page.waitForEvent('filechooser', { timeout: 5000 }),
    button(refusal(), '重新选择').click(),
  ]);
  const backAnswer = staged();
  await third.setFiles(plugin);
  const stagedBack = (await (await backAnswer).json()).importId;
  await page.locator('.plugin-packages-flow-actions').waitFor({ timeout: 5000 });
  await back(page);
  await section(page).locator('.plugin-packages-empty').waitFor({ timeout: 5000 });
  await settle(page);
  check(
    '系统返回键离开确认页：没有登记，暂存的导入已放弃',
    (await registered()).length === 0 && (await gone(stagedBack)),
  );
  await enterImport();
  const stagedGivenUp = await toPreview();
  await button(page.locator('.plugin-packages-flow-buttons'), '放弃').click();
  await section(page).locator('.plugin-packages-empty').waitFor({ timeout: 5000 });
  await settle(page);
  check(
    '「放弃」离开确认页：没有登记，暂存的导入已放弃',
    (await registered()).length === 0 && (await gone(stagedGivenUp)),
  );
  // The back button of the import view returns to the list as well.
  await enterImport();
  await page.locator('.plugin-page-back').click();
  await section(page).locator('.plugin-packages-empty').waitFor({ timeout: 5000 });
  check('导入视图的返回按钮回到插件列表', (await flow(page).count()) === 0);

  // When the answer to the confirmation is lost, the preview stays and asks to
  // try again. The lost connection is simulated; the retry reaches the server.
  await enterImport();
  await toPreview();
  await page.route(
    '**/api/plugin-packages/imports/*/confirm',
    (route) => route.abort('connectionfailed'),
    {
      times: 1,
    },
  );
  await button(page.locator('.plugin-packages-flow-buttons'), '确认导入').click();
  await waitNotice('可以再试一次');
  const lost = {
    actions: await page.locator('.plugin-packages-flow-actions').count(),
    notice: await text(
      flow(page).locator('.plugin-packages-column > .plugin-packages-notice.is-error'),
    ),
  };
  check(
    '确认时连接中断（模拟）：留在确认页，提示可以再试一次',
    lost.actions === 1 && lost.notice.endsWith('可以再试一次，或者放弃这次导入。'),
    lost,
  );
  const confirmed = page.waitForResponse(
    (response) => response.url().endsWith('/confirm') && response.request().method() === 'POST',
    { timeout: 15000 },
  );
  await button(page.locator('.plugin-packages-flow-buttons'), '确认导入').click();
  assert.equal((await confirmed).status(), 200);
  await card(page).waitFor({ timeout: 10000 });
  await settle(page);
  const imported = {
    count: await text(section(page).locator('.plugin-packages-count')),
    notice: await text(listNotice(page)),
    toolbar: await page.locator('.plugins-toolbar').count(),
    focus: await focusText(page),
  };
  check(
    '确认后导入成功：回到列表，显示新插件和成功提示',
    imported.count === '已导入 1 个' &&
      imported.notice === '已导入「今日速览」1.0.0。' &&
      imported.toolbar === 1 &&
      imported.focus === '导入插件包',
    imported,
  );

  // The same version cannot be registered twice.
  await enterImport();
  const conflict = await pick(plugin);
  await waitNotice('已经登记了');
  const refusedAgain = {
    status: conflict.status(),
    title: await text(refusal().locator('b')),
    detail: await text(refusal().locator('.plugin-packages-notice-detail')),
  };
  check(
    '再次导入同一版本：显示版本冲突',
    refusedAgain.status === 409 &&
      refusedAgain.title === '这个插件包不能导入' &&
      refusedAgain.detail === '插件 daily-brief 已经登记了 1.0.0，请提供更高的版本号，或者先卸载。',
    refusedAgain,
  );

  // A file can be dropped on the zone as well as picked. A higher version of a
  // registered plugin replaces it, and the preview says so before anything changes.
  const importedRevision = (await registered())[0].revision;
  await pack(newer, newerPlugin);
  const transfer = await page.evaluateHandle(
    (encoded) => {
      const bytes = Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0));
      const data = new DataTransfer();
      data.items.add(new File([bytes], 'daily-brief-1.0.1.astral-plugin'));
      return data;
    },
    (await readFile(newerPlugin)).toString('base64'),
  );
  const dropped = staged();
  await page.locator('.plugin-packages-dropzone').dispatchEvent('drop', { dataTransfer: transfer });
  await dropped;
  await page.locator('.plugin-packages-flow-actions').waitFor({ timeout: 5000 });
  await settle(page);
  const upgrade = {
    refusal: await flow(page).locator('.plugin-packages-notice.is-error').count(),
    chip: await text(identity.locator('.plugin-packages-tag')),
    meta: await text(identity.locator('.plugin-packages-id p')),
    notices: await page
      .locator('.plugin-packages-column > .plugin-packages-notice')
      .evaluateAll((items) =>
        items.map(
          (item) => item.className.replace('plugin-packages-notice ', '') + ':' + item.textContent,
        ),
      ),
  };
  check(
    '把更高版本的插件包拖到选择区：显示确认页，说明将替换已登记的版本、权限没有变化',
    upgrade.refusal === 0 &&
      upgrade.chip === '替换已登记的版本' &&
      upgrade.meta === '版本 1.0.1 · Astral Hub' &&
      upgrade.notices.join('|') ===
        'is-info:将替换已登记的 1.0.0（当前已启用），替换后保持启用状态。|is-info:权限与已登记的版本相同。',
    upgrade,
  );
  await button(page.locator('.plugin-packages-flow-buttons'), '放弃').click();
  await card(page).waitFor({ timeout: 5000 });
  const kept = (await registered())[0];
  check(
    '放弃升级后，登记的仍是原来的版本，没有改动',
    kept.version === '1.0.0' && kept.revision === importedRevision,
    {
      version: kept.version,
      revision: kept.revision,
    },
  );
  await settle(page);
  const managed = {
    tags: (await card(page).locator('.plugin-packages-tag').allTextContents()).join('|'),
    buttons: (await card(page).getByRole('button').allTextContents()).join('|'),
  };
  check(
    '管理员的卡片带「打开页面」「详情」「停用」「卸载」',
    managed.tags === '有页面|可在助手中使用' && managed.buttons === '打开页面|详情|停用|卸载',
    managed,
  );
  page.off('request', countUploads);

  // A list that cannot be read again keeps what was read and says so. The
  // failed request is simulated.
  await page.route('**/api/plugin-packages', (route) => route.abort('connectionfailed'), {
    times: 1,
  });
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await listNotice(page).filter({ hasText: '插件包列表没有读取成功' }).waitFor({ timeout: 15000 });
  const unread = {
    cards: await section(page).locator('.plugin-packages-card').count(),
    refresh: await button(section(page), '刷新').count(),
  };
  check(
    '列表没有读取成功（模拟断网）：保留已有列表，提示并提供「刷新」',
    unread.cards === 1 && unread.refresh === 1,
    unread,
  );
  await button(section(page), '刷新').click();
  await listNotice(page).waitFor({ state: 'detached', timeout: 15000 });

  // The package changed elsewhere since the list was read: the server refuses.
  const changedMessage = '插件包已经被修改，请刷新后重试。';
  await page.route('**/api/plugin-packages/daily-brief', (route) =>
    route.fulfill({
      status: 409,
      contentType: 'application/json',
      body: JSON.stringify({ error: changedMessage }),
    }),
  );
  await button(card(page), '停用').click();
  await listNotice(page).filter({ hasText: changedMessage }).waitFor({ timeout: 15000 });
  const changed = {
    text: await text(listNotice(page)),
    refresh: await button(section(page), '刷新').count(),
    tags: (await card(page).locator('.plugin-packages-tag').allTextContents()).join('|'),
  };
  check(
    '停用时插件包已被修改（模拟服务器的回答）：提示并提供「刷新」，卡片不变',
    changed.text === changedMessage + '刷新' &&
      changed.refresh === 1 &&
      changed.tags === '有页面|可在助手中使用',
    changed,
  );
  await page.unroute('**/api/plugin-packages/daily-brief');
  await button(section(page), '刷新').click();
  await listNotice(page).waitFor({ state: 'detached', timeout: 15000 });

  await button(card(page), '停用').click();
  await card(page).locator('.plugin-packages-tag.is-off').waitFor({ timeout: 15000 });
  await settle(page);
  const disabled = {
    tags: (await card(page).locator('.plugin-packages-tag').allTextContents()).join('|'),
    open: await button(card(page), '打开页面').count(),
    enable: await button(card(page), '启用').count(),
    notice: await text(listNotice(page)),
  };
  check(
    '停用后显示「已停用」，不能打开页面，提示已停用',
    disabled.tags === '已停用' &&
      disabled.open === 0 &&
      disabled.enable === 1 &&
      disabled.notice === '已停用「今日速览」。',
    disabled,
  );
  await button(card(page), '启用').click();
  await card(page)
    .locator('.plugin-packages-tag.is-off')
    .waitFor({ state: 'detached', timeout: 15000 });
  await settle(page);
  check(
    '启用后恢复「打开页面」，提示已启用',
    (await button(card(page), '打开页面').count()) === 1 &&
      (await text(listNotice(page))) === '已启用「今日速览」。',
  );

  await button(card(page), '详情').click();
  await card(page).locator('.plugin-packages-details').waitFor({ timeout: 5000 });
  const registeredView = (await registered())[0];
  const details = {
    expanded: await button(card(page), '详情').getAttribute('aria-expanded'),
    facts: (await card(page).locator('.plugin-packages-facts dt').allTextContents()).join('|'),
    values: (await card(page).locator('.plugin-packages-facts dd').allTextContents()).join('|'),
    hash: await card(page).locator('.plugin-packages-facts code').getAttribute('title'),
    log: await card(page).locator('.plugin-packages-log').count(),
  };
  check(
    '「详情」显示导入时间、导入人、校验值和运行状态',
    details.expanded === 'true' &&
      details.facts === '导入时间|导入人|校验值|运行状态' &&
      details.values.includes(
        '|管理员|' + registeredView.sha256.slice(0, 12) + '|未运行，第一次使用时启动',
      ) &&
      details.hash === registeredView.sha256 &&
      details.log === 0,
    details,
  );
  await button(card(page), '详情').click();
  check(
    '再点一次「详情」收起',
    (await card(page).locator('.plugin-packages-details').count()) === 0,
  );

  // Widths and themes of the list and of the uninstall confirmation.
  for (const theme of ['light', 'dark']) {
    if (theme === 'dark') await setTheme(theme);
    await button(card(page), '详情').click();
    await card(page).locator('.plugin-packages-details').waitFor({ timeout: 5000 });
    await shoot('admin-list');
    await button(card(page), '详情').click();
    await button(card(page), '卸载').click();
    await dialog(page).waitFor({ timeout: 5000 });
    await settle(page);
    await shoot('admin-uninstall');
    await page.keyboard.press('Escape');
    await dialog(page).waitFor({ state: 'detached', timeout: 5000 });
  }
  await setTheme('light');
  await page.setViewportSize({ width: 1360, height: 860 });
  check(
    '管理员的列表、导入视图、确认页和卸载确认框在 1360/375/320px、深浅两套主题下都没有横向溢出或小于 12px 的文字，确认按钮始终可见',
    layout.length === 0,
    layout,
  );

  // Uninstalling asks first. The plugin stays registered until the member has
  // used it below.
  await button(card(page), '卸载').click();
  await dialog(page).waitFor({ timeout: 5000 });
  await settle(page);
  const asked = {
    role: await dialog(page).getAttribute('role'),
    modal: await dialog(page).getAttribute('aria-modal'),
    title: await text(dialog(page).locator('h2')),
    items: (await dialog(page).locator('.plugin-packages-dialog-list li').allTextContents()).join(
      '|',
    ),
    focus: await focusText(page),
    scroll: await page.evaluate(() => document.body.style.overflow),
  };
  check(
    '卸载前先确认：说明卸载后的影响，焦点进入确认框，页面不能滚动',
    asked.role === 'dialog' &&
      asked.modal === 'true' &&
      asked.title === '卸载「今日速览」？' &&
      asked.items ===
        '助手不再提供它的功能。|它为每个账号保存的数据会被删除。|需要重新导入才能恢复。' &&
      asked.focus === '取消' &&
      asked.scroll === 'hidden',
    asked,
  );
  await page.keyboard.press('Shift+Tab');
  const trapped = await focusText(page);
  await page.keyboard.press('Tab');
  const trappedBack = await focusText(page);
  check('Tab 键留在确认框内', trapped === '确认卸载' && trappedBack === '取消', {
    trapped,
    trappedBack,
  });
  await page.keyboard.press('Escape');
  await dialog(page).waitFor({ state: 'detached', timeout: 5000 });
  const escaped = {
    cards: await section(page).locator('.plugin-packages-card').count(),
    focus: await focusText(page),
    scroll: await page.evaluate(() => document.body.style.overflow),
  };
  check(
    'Esc 取消卸载：插件包还在，焦点回到「卸载」，页面恢复滚动',
    escaped.cards === 1 && escaped.focus === '卸载' && escaped.scroll !== 'hidden',
    escaped,
  );
  await button(card(page), '卸载').click();
  await dialog(page).waitFor({ timeout: 5000 });
  await page.locator('.pi-management-backdrop').click({ position: { x: 6, y: 6 } });
  await dialog(page).waitFor({ state: 'detached', timeout: 5000 });
  check('点击确认框外面也会取消，插件包还在', (await registered()).length === 1);

  // ── A regular member ────────────────────────────────────────────────────────
  // The full flow as a regular member, with the package the administrator imported above.
  const { context, page: memberPage, seen } = await openApp(member, 'light');
  await openPlugins(memberPage);
  await card(memberPage).waitFor({ timeout: 15000 });
  const listed = {
    title: await card(memberPage).locator('h3').textContent(),
    tags: (await card(memberPage).locator('.plugin-packages-tag').allTextContents()).join('|'),
    buttons: (await card(memberPage).getByRole('button').allTextContents()).join('|'),
    head: (
      await section(memberPage).locator('.plugin-packages-head button').allTextContents()
    ).join('|'),
    manage: await memberPage.locator('.plugin-packages-manage, .plugin-packages-empty').count(),
  };
  check(
    '「插件包」分组列出示例插件；成员没有导入入口和管理操作',
    listed.title === '今日速览' &&
      listed.tags === '有页面|可在助手中使用' &&
      listed.buttons === '打开页面' &&
      listed.head === '' &&
      listed.manage === 0,
    listed,
  );
  await card(memberPage).getByRole('button', { name: '打开页面' }).click();
  await memberPage.getByText('正在打开插件页面…').waitFor({ timeout: 5000 });
  check('打开时先显示加载状态', true);
  const frame = memberPage.frameLocator('.plugin-page-embed iframe');
  await frame.locator('.brief-run').waitFor({ timeout: 20000 });
  await memberPage.locator('.plugin-page-skeleton').waitFor({ state: 'detached', timeout: 5000 });
  const heading = {
    back: (await memberPage.locator('.plugin-page-back').textContent()).trim(),
    title: (await memberPage.locator('.plugin-page-title h1').textContent()).trim(),
    meta: (await memberPage.locator('.plugin-page-title p').textContent()).trim(),
    sandbox: await memberPage.locator('.plugin-page-embed iframe').getAttribute('sandbox'),
    title2: await memberPage.locator('.plugin-page-embed iframe').getAttribute('title'),
  };
  check(
    '插件页面在隔离区域中显示，带返回、标题和版本',
    heading.back === '插件' &&
      heading.title === '今日速览' &&
      heading.meta === '版本 1.0.0 · Astral Hub' &&
      heading.sandbox === 'allow-scripts' &&
      heading.title2 === '今日速览 插件页面',
    heading,
  );
  await frame.locator('#notes').fill('周三评审新界面；周五前交季度小结；记得回复设计师。');
  await frame.locator('#run').click();
  await frame.locator('.brief-points li').nth(2).waitFor({ timeout: 15000 });
  const points = (await frame.locator('.brief-points li').allTextContents()).join('|');
  check(
    '页面调用功能后显示结果',
    points === '周三评审新界面|周五前交季度小结|回复设计师' &&
      model.length === 1 &&
      /周三评审/.test(model[0]),
    { points, model },
  );
  await frame.locator('#notes').fill('这次让模型失败');
  await frame.locator('#run').click();
  await frame.locator('#status').filter({ hasText: '不可用' }).waitFor({ timeout: 15000 });
  check('功能失败时页面显示错误信息', true);
  const child = await pluginFrame(memberPage);
  await memberPage.getByRole('button', { name: '切换为深色主题' }).click();
  await child.waitForFunction(() => document.documentElement.dataset.theme === 'dark', null, {
    timeout: 5000,
  });
  check('切换主题会传到插件页面', true);
  await memberPage.getByRole('button', { name: '切换为浅色主题' }).click();
  await child.waitForFunction(() => document.documentElement.dataset.theme === 'light', null, {
    timeout: 5000,
  });

  // The system back action closes the page first instead of leaving the plugins page.
  await memberPage.evaluate(() =>
    window.dispatchEvent(new Event('astral-native-back', { cancelable: true })),
  );
  await memberPage.locator('.plugin-page').waitFor({ state: 'detached', timeout: 5000 });
  check(
    '系统返回键先关闭插件页面',
    (await memberPage.locator('.plugins-overview-heading h1').textContent()).includes('让工作空间'),
  );
  await card(memberPage).getByRole('button', { name: '打开页面' }).click();
  await frame.locator('.brief-run').waitFor({ timeout: 20000 });
  await memberPage.locator('.plugin-page-back').click();
  await card(memberPage).waitFor({ timeout: 5000 });
  check('页头按钮回到插件列表', (await memberPage.locator('.plugin-page').count()) === 0);

  // Widths and themes for both views.
  for (const theme of ['light', 'dark']) {
    const session =
      theme === 'light' ? { context, page: memberPage, seen } : await openApp(member, 'dark');
    if (theme !== 'light') await openPlugins(session.page);
    for (const width of widths) {
      await session.page.setViewportSize({ width, height: heights[width] });
      await settle(session.page);
      const measures = { list: await session.page.evaluate(audit) };
      await session.page.screenshot({ path: join(output, `list-${width}-${theme}.png`) });
      await session.page
        .locator('section.plugin-packages [data-package="daily-brief"]')
        .getByRole('button', { name: '打开页面' })
        .click();
      await session.page
        .locator('.plugin-page-skeleton')
        .waitFor({ state: 'detached', timeout: 20000 });
      await settle(session.page);
      measures.page = await session.page.evaluate(audit);
      const embed = await session.page.locator('.plugin-page-embed').boundingBox();
      measures.pageFits = !!embed && embed.y + embed.height <= heights[width] + 1;
      await session.page.screenshot({ path: join(output, `page-${width}-${theme}.png`) });
      await session.page.locator('.plugin-page-back').click();
      const problems = ['list', 'page']
        .filter((view) => {
          const value = measures[view];
          return (
            value.small.length || value.overflow > 1 || (view === 'page' && value.pageOverflow > 1)
          );
        })
        .map((view) => ({ view, ...measures[view] }));
      check(
        `${width}px ${theme === 'dark' ? '深色' : '浅色'}：列表和页面都没有横向溢出、小于 12px 的文字或整页滚动`,
        problems.length === 0 && measures.pageFits,
        problems.length ? problems : measures.pageFits ? undefined : '插件页面超出了视口',
      );
    }
    if (theme !== 'light') await session.context.close();
  }

  // ── An upgrade, for real ────────────────────────────────────────────────────
  // A higher version replaces the registered package. The plugin page is open in
  // another tab of the same account while the first upgrade is confirmed.
  const notices = () =>
    page
      .locator('.plugin-packages-column > .plugin-packages-notice')
      .evaluateAll((items) =>
        items.map(
          (item) => item.className.replace('plugin-packages-notice ', '') + ':' + item.textContent,
        ),
      );
  const confirmImport = async () => {
    const answer = page.waitForResponse(
      (response) => response.url().endsWith('/confirm') && response.request().method() === 'POST',
      { timeout: 15000 },
    );
    await button(page.locator('.plugin-packages-flow-buttons'), '确认导入').click();
    assert.equal((await answer).status(), 200);
    await card(page).waitFor({ timeout: 10000 });
    await settle(page);
  };
  const other = await ownerPage.context.newPage();
  other.on('request', (req) => {
    if (!req.url().startsWith(server) && !/^(data|blob|about):/.test(req.url()))
      ownerPage.seen.external.push(req.url());
  });
  other.on('pageerror', (error) => ownerPage.seen.errors.push('pageerror: ' + error.message));
  other.on('console', (message) => {
    if (message.type() === 'error') ownerPage.seen.errors.push(message.text().slice(0, 200));
  });
  await other.goto(server + '/', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await openPlugins(other);
  await card(other).waitFor({ timeout: 15000 });
  await button(card(other), '打开页面').click();
  const otherFrame = other.frameLocator('.plugin-page-embed iframe');
  await otherFrame.locator('.brief-run').waitFor({ timeout: 20000 });
  await other.locator('.plugin-page-skeleton').waitFor({ state: 'detached', timeout: 5000 });
  // A call starts the process of the version that is about to be replaced.
  await otherFrame.locator('#notes').fill('周三评审新界面；周五前交季度小结；记得回复设计师。');
  await otherFrame.locator('#run').click();
  await otherFrame.locator('.brief-points li').nth(2).waitFor({ timeout: 15000 });

  // Uploads and confirmations are limited to ten a minute for one account, and
  // the checks above have used them up. Moving the app's clock past that window
  // keeps this part from depending on how long the earlier checks took.
  clockOffset += 61_000;

  // Enabled: the page stays enabled and the process of the old version is stopped.
  await enterImport();
  await pick(newerPlugin);
  await page.locator('.plugin-packages-flow-actions').waitFor({ timeout: 5000 });
  await settle(page);
  const replacing = {
    chip: await text(identity.locator('.plugin-packages-tag')),
    notices: await notices(),
  };
  check(
    '启用状态下选择更高版本：确认页说明将替换已登记的版本，权限没有变化',
    replacing.chip === '替换已登记的版本' &&
      replacing.notices.join('|') ===
        'is-info:将替换已登记的 1.0.0（当前已启用），替换后保持启用状态。|is-info:权限与已登记的版本相同。',
    replacing,
  );
  await confirmImport();
  const afterUpgrade = (await registered())[0];
  const upgraded = {
    notice: await text(listNotice(page)),
    card: await text(card(page)),
    tags: (await card(page).locator('.plugin-packages-tag').allTextContents()).join('|'),
    version: afterUpgrade.version,
    enabled: afterUpgrade.enabled,
    runtime: afterUpgrade.runtime.state,
    focus: await focusText(page),
  };
  check(
    '确认升级后：回到列表，提示已更新到 1.0.1，插件保持启用且没有被标成运行出错，旧版本的进程已停止',
    upgraded.notice === '「今日速览」已更新到 1.0.1。' &&
      upgraded.card.includes('1.0.1 · Astral Hub') &&
      upgraded.tags === '有页面|可在助手中使用' &&
      upgraded.version === '1.0.1' &&
      upgraded.enabled === true &&
      upgraded.runtime === 'stopped' &&
      upgraded.focus === '导入插件包',
    upgraded,
  );
  // The page that was already open finds out about a change to its plugin when
  // its tab is seen reimported, or when a call from the page fails.
  const faultView = async (target) => {
    const fault = target.locator('.plugin-page-fault');
    if (!(await fault.count())) return null;
    return {
      kind: await fault.getAttribute('data-fault'),
      info: ((await fault.getAttribute('class')) ?? '').split(/\s+/).includes('is-info'),
      title: await text(fault.locator('h2')),
      text: await text(fault.locator(':scope > p')),
      buttons: (await fault.locator('.plugin-page-fault-actions button').allTextContents()).join(
        '|',
      ),
    };
  };
  const returnToOther = async () => {
    await other.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await settle(other);
  };
  const runInOther = async () => {
    await otherFrame.locator('#notes').fill('周三评审新界面；周五前交季度小结；记得回复设计师。');
    await otherFrame.locator('#run').click();
    await otherFrame.locator('.brief-points li').nth(2).waitFor({ timeout: 15000 });
  };
  const reopenFromNotice = async () => {
    await button(other.locator('.plugin-page-fault-actions'), '重新打开').click();
    await otherFrame.locator('.brief-run').waitFor({ timeout: 20000 });
    await other.locator('.plugin-page-skeleton').waitFor({ state: 'detached', timeout: 5000 });
  };
  const pageState = async () => ({
    version: await text(other.locator('.plugin-page-title p')),
    faults: await other.locator('.plugin-page-fault').count(),
  });
  // The tabs of one account share the theme, so it is set back to light for the
  // tab that manages the packages.
  const setFaultTheme = async (theme) => {
    if ((await other.evaluate(() => document.documentElement.dataset.theme)) === theme) return;
    await other.setViewportSize({ width: 1360, height: 860 });
    await button(other, theme === 'dark' ? '切换为深色主题' : '切换为浅色主题').click();
    await other.waitForFunction((value) => document.documentElement.dataset.theme === value, theme, {
      timeout: 5000,
    });
  };
  const shootFault = async (name) => {
    const problems = [];
    for (const theme of ['light', 'dark']) {
      await setFaultTheme(theme);
      for (const width of [1360, 375]) {
        await other.setViewportSize({ width, height: heights[width] });
        await settle(other);
        const measured = await other.evaluate(audit);
        await other.screenshot({ path: join(output, `${name}-${width}-${theme}.png`) });
        if (measured.small.length || measured.overflow > 1 || measured.pageOverflow > 1)
          problems.push({ width, theme, ...measured });
      }
    }
    await setFaultTheme('light');
    check(
      `${name}：桌面和 375px、浅色和深色下都没有横向溢出、小于 12px 的文字或整页滚动`,
      problems.length === 0,
      problems,
    );
  };

  const notYet = await pageState();
  check(
    '升级之后、回到标签页之前：已经打开的页面还是原来的版本，没有提示',
    notYet.version === '版本 1.0.0 · Astral Hub' && notYet.faults === 0,
    notYet,
  );
  await returnToOther();
  await other.locator('.plugin-page-fault[data-fault="upgraded"]').waitFor({ timeout: 15000 });
  const upgradedPage = await faultView(other);
  check(
    '回到标签页时发现插件已升级：页面提示插件已更新，说明新旧版本，并提供「重新打开」',
    upgradedPage.kind === 'upgraded' &&
      upgradedPage.info &&
      upgradedPage.title === '插件已更新' &&
      upgradedPage.text ===
        '「今日速览」已更新到 1.0.1。这个页面还是 1.0.0 的版本，重新打开后才能使用新版本。页面里还没处理的内容不会保留。' &&
      upgradedPage.buttons === '返回插件列表|重新打开',
    upgradedPage,
  );
  await shootFault('stale-upgraded');
  await reopenFromNotice();
  const reopened = await pageState();
  check(
    '按提示重新打开后：显示的是新版本，提示消失',
    reopened.version === '版本 1.0.1 · Astral Hub' && reopened.faults === 0,
    reopened,
  );
  await runInOther();
  check('重新打开后的页面可以调用功能', true);

  // A page that is open while its plugin is disabled finds out from a call that fails.
  await button(card(page), '停用').click();
  await card(page).locator('.plugin-packages-tag.is-off').waitFor({ timeout: 15000 });
  await settle(page);
  const quiet = await other.locator('.plugin-page-fault').count();
  await otherFrame.locator('#notes').fill('周三评审新界面；周五前交季度小结；记得回复设计师。');
  await otherFrame.locator('#run').click();
  await other.locator('.plugin-page-fault[data-fault="disabled"]').waitFor({ timeout: 15000 });
  const disabledPage = await faultView(other);
  check(
    '插件被停用时：页面里的一次调用让已经打开的页面提示插件已停用，只能返回插件列表',
    quiet === 0 &&
      disabledPage.kind === 'disabled' &&
      !disabledPage.info &&
      disabledPage.title === '插件已停用' &&
      disabledPage.text === '「今日速览」已被管理员停用，重新启用后才能继续使用。' &&
      disabledPage.buttons === '返回插件列表',
    { quiet, ...disabledPage },
  );
  await shootFault('stale-disabled');

  await button(card(page), '启用').click();
  await card(page)
    .locator('.plugin-packages-tag.is-off')
    .waitFor({ state: 'detached', timeout: 15000 });
  await settle(page);
  await returnToOther();
  await other.locator('.plugin-page-fault[data-fault="reenabled"]').waitFor({ timeout: 15000 });
  const reenabledPage = await faultView(other);
  check(
    '插件重新启用后：回到标签页时页面提示插件已重新启用，可以重新打开',
    reenabledPage.kind === 'reenabled' &&
      reenabledPage.info &&
      reenabledPage.title === '插件已重新启用' &&
      reenabledPage.text === '「今日速览」被停用后又重新启用。重新打开后可以继续使用。' &&
      reenabledPage.buttons === '返回插件列表|重新打开',
    reenabledPage,
  );
  await shootFault('stale-reenabled');
  await reopenFromNotice();
  const afterEnable = await pageState();
  check(
    '重新启用后按提示重新打开：页面恢复为可以使用的版本',
    afterEnable.version === '版本 1.0.1 · Astral Hub' && afterEnable.faults === 0,
    afterEnable,
  );
  await runInOther();

  // The plugin is uninstalled while its page is open in the other tab.
  await button(card(page), '卸载').click();
  await dialog(page).waitFor({ timeout: 5000 });
  await button(dialog(page), '确认卸载').click();
  await dialog(page).waitFor({ state: 'detached', timeout: 15000 });
  await section(page).locator('.plugin-packages-empty').waitFor({ timeout: 10000 });
  await settle(page);
  await returnToOther();
  await other.locator('.plugin-page-fault[data-fault="uninstalled"]').waitFor({ timeout: 15000 });
  const removedPage = await faultView(other);
  check(
    '插件被卸载后：回到标签页时页面提示插件已卸载，只能返回插件列表',
    removedPage.kind === 'uninstalled' &&
      !removedPage.info &&
      removedPage.title === '插件已卸载' &&
      removedPage.text === '「今日速览」已被管理员卸载，不能再使用。' &&
      removedPage.buttons === '返回插件列表',
    removedPage,
  );
  await shootFault('stale-uninstalled');
  await button(other.locator('.plugin-page-fault-actions'), '返回插件列表').click();
  await other.locator('.plugin-page').waitFor({ state: 'detached', timeout: 10000 });
  check(
    '提示里的「返回插件列表」回到插件列表',
    (await other.locator('section.plugin-packages').count()) === 1,
  );

  // The package is imported once more through the interface, so that the checks
  // below have a registered package to work with. It is the 1.0.1 file, because
  // they upgrade it to 1.0.2 below.
  clockOffset += 61_000;
  await enterImport();
  await pick(newerPlugin);
  await page.locator('.plugin-packages-flow-actions').waitFor({ timeout: 5000 });
  await confirmImport();
  const reimported = (await registered())[0];
  check(
    '卸载后重新导入：插件包回到列表，处于启用状态',
    reimported.version === '1.0.1' &&
      reimported.enabled === true &&
      (await card(page).count()) === 1,
    { version: reimported.version, enabled: reimported.enabled },
  );

  // Two answers of the server are simulated: a list that cannot be read leaves the
  // page as it is, and a package that failed verification stops its page.
  await returnToOther();
  await card(other).waitFor({ timeout: 15000 });
  await button(card(other), '打开页面').click();
  await otherFrame.locator('.brief-run').waitFor({ timeout: 20000 });
  await other.locator('.plugin-page-skeleton').waitFor({ state: 'detached', timeout: 5000 });
  await other.route('**/api/plugin-packages', (route) => route.abort('connectionfailed'));
  await returnToOther();
  const unreadable = {
    faults: await other.locator('.plugin-page-fault').count(),
    page: await otherFrame.locator('.brief-run').count(),
  };
  check(
    '回到标签页时插件列表没有读取成功（模拟断网）：页面保持原样，不显示提示',
    unreadable.faults === 0 && unreadable.page === 1,
    unreadable,
  );
  await other.unroute('**/api/plugin-packages');
  const registeredNow = (await registered())[0];
  await other.route('**/api/plugin-packages', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        packages: [
          {
            ...registeredNow,
            state: 'integrity',
            error: '包文件与导入时不一致，已停止使用。请重新导入这个插件。',
          },
        ],
      }),
    }),
  );
  await returnToOther();
  await other.locator('.plugin-page-fault[data-fault="integrity"]').waitFor({ timeout: 15000 });
  const verifiedPage = await faultView(other);
  check(
    '文件校验没有通过（模拟服务器的回答）：回到标签页时页面提示插件已停止使用，只能返回插件列表',
    verifiedPage.kind === 'integrity' &&
      !verifiedPage.info &&
      verifiedPage.title === '插件已停止使用' &&
      verifiedPage.text === '插件包的文件校验没有通过，已停止使用。请让管理员重新导入。' &&
      verifiedPage.buttons === '返回插件列表',
    verifiedPage,
  );
  await shootFault('stale-integrity');
  await other.unroute('**/api/plugin-packages');
  await other.close();

  // Disabled: the package stays disabled, and a new permission is pointed out.
  await button(card(page), '停用').click();
  await card(page).locator('.plugin-packages-tag.is-off').waitFor({ timeout: 15000 });
  const newest = join(root, 'newest');
  await cp(join(repo, 'examples/plugins/daily-brief'), newest, { recursive: true });
  const newestManifest = JSON.parse(await readFile(join(newest, 'manifest.json')));
  await writeFile(
    join(newest, 'manifest.json'),
    JSON.stringify(
      {
        ...newestManifest,
        version: '1.0.2',
        permissions: { ...newestManifest.permissions, storage: true },
      },
      null,
      2,
    ) + '\n',
  );
  const pageHtml = await readFile(join(newest, 'ui/index.html'), 'utf8');
  await writeFile(
    join(newest, 'ui/index.html'),
    pageHtml.replace('<h1>整理笔记</h1>', '<h1>整理笔记（1.0.2）</h1>'),
  );
  const newestPlugin = join(root, 'daily-brief-1.0.2.astral-plugin');
  await pack(newest, newestPlugin);
  await enterImport();
  await pick(newestPlugin);
  await page.locator('.plugin-packages-flow-actions').waitFor({ timeout: 5000 });
  await settle(page);
  const withMore = {
    chip: await text(identity.locator('.plugin-packages-tag')),
    notices: await notices(),
  };
  check(
    '停用状态下选择更高版本：确认页说明替换后保持停用，并指出新增的权限',
    withMore.chip === '替换已登记的版本' &&
      withMore.notices.join('|') ===
        'is-info:将替换已登记的 1.0.1（当前已停用），替换后保持停用，需要手动启用。|is-warning:与已登记的版本相比，新增了这些权限：保存数据。',
    withMore,
  );
  await shoot('admin-upgrade');
  await page.setViewportSize({ width: 1360, height: 860 });
  await confirmImport();
  const afterOffUpgrade = (await registered())[0];
  const keptOff = {
    notice: await text(listNotice(page)),
    tags: (await card(page).locator('.plugin-packages-tag').allTextContents()).join('|'),
    version: afterOffUpgrade.version,
    enabled: afterOffUpgrade.enabled,
    open: await button(card(page), '打开页面').count(),
  };
  check(
    '停用状态下确认升级：提示已更新到 1.0.2，插件仍是停用状态且没有被标成运行出错，不能打开页面',
    keptOff.notice === '「今日速览」已更新到 1.0.2。' &&
      keptOff.tags === '已停用' &&
      keptOff.version === '1.0.2' &&
      keptOff.enabled === false &&
      keptOff.open === 0,
    keptOff,
  );
  await button(card(page), '启用').click();
  await card(page)
    .locator('.plugin-packages-tag.is-off')
    .waitFor({ state: 'detached', timeout: 15000 });
  await settle(page);
  await button(card(page), '打开页面').click();
  const adminFrame = page.frameLocator('.plugin-page-embed iframe');
  await adminFrame.locator('.brief-run').waitFor({ timeout: 20000 });
  await page.locator('.plugin-page-skeleton').waitFor({ state: 'detached', timeout: 5000 });
  const served = {
    version: await text(page.locator('.plugin-page-title p')),
    heading: (await adminFrame.locator('h1').textContent()).trim(),
  };
  check(
    '启用后打开页面：显示新版本号，页面内容来自新版本的文件',
    served.version === '版本 1.0.2 · Astral Hub' && served.heading === '整理笔记（1.0.2）',
    served,
  );
  await adminFrame.locator('#notes').fill('周三评审新界面；周五前交季度小结；记得回复设计师。');
  await adminFrame.locator('#run').click();
  await adminFrame.locator('.brief-points li').nth(2).waitFor({ timeout: 15000 });
  check('升级后的插件页面可以调用功能', true);
  await page.locator('.plugin-page-back').click();
  await card(page).waitFor({ timeout: 5000 });

  // The file of a version that is no longer current is refused like a duplicate.
  await enterImport();
  await pick(plugin);
  await waitNotice('已经登记了');
  const older = {
    title: await text(refusal().locator('b')),
    detail: await text(refusal().locator('.plugin-packages-notice-detail')),
  };
  check(
    '升级后选择旧版本的文件：拒绝导入，并说明已经登记的版本',
    older.title === '这个插件包不能导入' &&
      older.detail === '插件 daily-brief 已经登记了 1.0.2，请提供更高的版本号，或者先卸载。',
    older,
  );
  await page.locator('.plugin-page-back').click();
  await card(page).waitFor({ timeout: 5000 });
  const versionsLeft = await readdir(join(root, 'private', 'plugin-packages', 'daily-brief'));
  check(
    '升级后磁盘上只保留最新版本的文件',
    versionsLeft.length === 1 && versionsLeft[0].startsWith('v1.0.2-'),
    versionsLeft,
  );

  // ── Package files that changed after the import ────────────────────────────
  // The server compares the files of every package with what was imported when
  // it starts, so the app is started again on the same data.
  await ownerPage.context.close();
  await context.close();
  await stop();
  const packageDir = join(root, 'private', 'plugin-packages', 'daily-brief');
  const [versionDir] = await readdir(packageDir);
  await appendFile(join(packageDir, versionDir, 'README.md'), '\n导入后被改动的一行。\n');
  await start();
  const ownerAgain = (await request('/auth/login', null, { username: 'owner', password })).body;
  const restarted = await openApp(ownerAgain, 'light');
  const late = restarted.page;
  await openPlugins(late);
  await card(late).locator('.plugin-packages-problem').waitFor({ timeout: 15000 });
  const tampered = {
    tags: (await card(late).locator('.plugin-packages-tag').allTextContents()).join('|'),
    warning: await card(late).locator('.plugin-packages-tag.is-warning').count(),
    problem: await text(card(late).locator('.plugin-packages-problem')),
    open: await button(card(late), '打开页面').count(),
    toggle: await text(button(card(late), '停用')),
  };
  check(
    '导入后文件被改动的插件包显示「已停止使用」和服务器的说明，不能打开页面',
    tampered.tags === '已停止使用' &&
      tampered.warning === 1 &&
      tampered.problem === '包文件与导入时不一致，已停止使用。请重新导入这个插件。' &&
      tampered.open === 0 &&
      tampered.toggle === '停用',
    tampered,
  );
  await button(card(late), '停用').click();
  await settle(late);
  const locked = {
    disabled: await button(card(late), '启用').isDisabled(),
    title: await button(card(late), '启用').getAttribute('title'),
    notice: await text(listNotice(late)),
  };
  check(
    '文件校验没有通过的插件包停用后不能重新启用，按钮说明原因',
    locked.disabled &&
      locked.title === '包文件校验没有通过，不能启用。请重新导入这个插件。' &&
      locked.notice === '已停用「今日速览」。',
    locked,
  );

  // ── Uninstalling, for real ───────────────────────────────────────────────────
  await button(card(late), '卸载').click();
  await dialog(late).waitFor({ timeout: 5000 });
  await settle(late);
  await button(dialog(late), '确认卸载').click();
  await dialog(late).waitFor({ state: 'detached', timeout: 15000 });
  await section(late).locator('.plugin-packages-empty').waitFor({ timeout: 10000 });
  await settle(late);
  const removed = {
    registered: (await registered()).length,
    count: await text(section(late).locator('.plugin-packages-count')),
    notice: await text(listNotice(late)),
    focus: await focusText(late),
    scroll: await late.evaluate(() => document.body.style.overflow),
  };
  check(
    '确认卸载后：插件包不再登记，回到空状态，提示已卸载，焦点落在「导入插件包」',
    removed.registered === 0 &&
      removed.count === '尚未导入' &&
      removed.notice === '已卸载「今日速览」。' &&
      removed.focus === '导入插件包' &&
      removed.scroll !== 'hidden',
    removed,
  );
  const filesLeft = await readdir(join(root, 'private', 'plugin-packages')).catch(() => []);
  check('卸载后包文件从磁盘上删除', filesLeft.length === 0, filesLeft);

  const relevant = (message) => /plugin-package|PluginPackage|astral-plugin-packages/.test(message);
  const logs = [
    ['成员', seen],
    ['管理员', ownerPage.seen],
    ['重启后的管理员', restarted.seen],
  ];
  for (const [who, log] of logs) {
    check(
      `${who}的页面没有与插件包相关的脚本错误`,
      log.errors.filter(relevant).length === 0,
      log.errors.filter(relevant),
    );
    check(
      `${who}的页面没有向其他主机发出请求`,
      log.external.length === 0,
      log.external.slice(0, 5),
    );
  }
  const others = logs.flatMap(([, log]) => log.errors);
  if (others.length)
    console.log('其他控制台信息（与插件包无关，未计入）：' + JSON.stringify(others.slice(0, 8)));
  await restarted.context.close();
} catch (error) {
  check('验收脚本完整运行', false, String(error.message).slice(0, 800));
} finally {
  clearTimeout(watchdog);
  await browser?.close();
  if (app) await new Promise((resolve) => app.server.close(resolve));
  await rm(root, { recursive: true, force: true });
}
const failed = results.filter((item) => !item.ok).length;
console.log(JSON.stringify({ checks: results.length, failed, output }));
process.exit(failed || results.length < 40 ? 1 : 0);

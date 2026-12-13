// Local signed-in shell, synthetic progress and transcripts. No model, mailbox or external services.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const output = resolve(process.argv[3] || join(tmpdir(), 'astral-pa-agentcore'));
await mkdir(output, { recursive: true });
const app = await startOfflineApp({
  repoRoot,
  distDir: resolve(process.argv[2] || 'dist'),
  tag: 'pa-core',
});
const results = [];
let browser;

async function verify(width, height, theme) {
  const phone = width < 700;
  const context = await browser.newContext({
    viewport: { width, height },
    isMobile: phone,
    hasTouch: phone,
    reducedMotion: 'reduce',
  });
  await signInContext(context, { ...app, theme });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const now = new Date().toISOString();
  const conversationId = randomUUID();
  const active = {
    nativeId: conversationId,
    origin: 'server',
    runtime: { backend: 'pi', projectId: null },
  };
  const choice = {
    id: randomUUID(),
    title: '城市与自然的观察笔记',
    active,
    segments: [active],
    updatedAt: now,
  };
  const task = {
    id: randomUUID(),
    status: 'waiting_user',
    revision: 1,
    runtime: 'Remote',
    origin: 'computer',
    title: '整理周末观鸟记录',
    createdAt: now,
    attention: '需要你确认对工作区的访问。',
  };
  task.authorizationRequest = {
    taskId: task.id,
    reason: '按日期整理观察表',
    deviceId: '合成电脑',
    projectId: '周末观察',
    access: 'read',
    execute: false,
  };
  const turns = Array.from({ length: 16 }, (_, i) => ({
    id: randomUUID(),
    seq: i + 1,
    input: '第 ' + (i + 1) + ' 次观察',
    output: '观察记录已经放在这里。',
    createdAt: now,
  }));
  Object.assign(turns.at(-1), {
    input: '周日清晨适合去哪里观察鸟类？',
    output: '沿河岸向东走，日出前后可以看到白鹭觅食。\n记得带上望远镜和记录本。',
  });
  let tasks = [];
  let failDelegation = true;
  const errors = [],
    writes = [],
    checks = [];
  const root = page.locator('.pa-conversation');
  const button = (name, container = root) => container.getByRole('button', { name, exact: true });
  const trigger = button('查看活动');
  const dialog = root.getByRole('dialog', { name: '活动' });
  const editor = root.getByRole('textbox', { name: '给 Personal Agent 写消息' });
  const shot = async (name) => {
    await page.evaluate(() => document.fonts.ready);
    const metrics = await root.evaluate((node) => {
      const header = node.querySelector('.pa-header');
      const viewport = node.querySelector('.pa-stream');
      const composer = node.querySelector('.pa-composer');
      const area = node.querySelector('dialog[open]') || node;
      return {
        overflow: Math.max(
          ...[document.documentElement, header, area, viewport, composer].map(
            (el) => el.scrollWidth - el.clientWidth,
          ),
        ),
        inside: [
          ...node.querySelectorAll('.pa-header button, dialog[open] .pa-source-close'),
        ].every((el) => {
          const rect = el.getBoundingClientRect();
          return (
            rect.width > 0 &&
            rect.left >= 0 &&
            rect.right <= innerWidth + 1 &&
            rect.bottom <= innerHeight + 1
          );
        }),
        input: composer.getBoundingClientRect().bottom,
        chat: viewport.clientHeight,
        outsideCards: node.querySelectorAll('.pa-care, .pa-inline:not(.pa-stream *)').length,
      };
    });
    assert.ok(metrics.overflow <= 1, name + ' ' + JSON.stringify(metrics));
    assert.ok(metrics.input <= height + 1 && metrics.chat > 150, JSON.stringify(metrics));
    assert.equal(metrics.outsideCards, 0);
    assert.ok(metrics.inside, 'all header actions and close fit');
    await page.screenshot({ path: join(output, [width, theme, name].join('-') + '.png') });
    checks.push({ name, ...metrics });
  };
  page.on('pageerror', (e) => errors.push(e.message));
  await context.route('**/*', async (route) => {
    const req = route.request();
    const { origin, pathname: path } = new URL(req.url());
    if (origin !== app.server) {
      errors.push('external');
      return route.abort();
    }
    const json = (json, status = 200) => route.fulfill({ json, status });
    if (path === '/api/assistant/conversations') return json({ conversations: [choice] });
    if (path === '/api/pi/conversations/' + conversationId) return json({ turns });
    if (path === '/api/superagent/tasks' && req.method() === 'GET')
      return failDelegation
        ? json({ error: '进度暂不可用' }, 503)
        : json({ tasks, runtimes: ['Pi'] });
    if (path === '/api/personal-agent/home') return json({ cards: [], sources: {}, asOf: now });
    if (path === '/api/pi/submissions') {
      writes.push(req.postDataJSON().id);
      return json({ error: '合成投递延迟' }, 503);
    }
    if (req.method() !== 'GET' && /^\/api\/(pi|superagent)\//.test(path)) {
      writes.push(path);
      return json({ error: '本场景不应写入' }, 409);
    }
    return route.continue();
  });
  try {
    await page.goto(app.server);
    await trigger.waitFor();
    assert.ok(
      (await page.locator('.global-theme-toggle:visible').count()) === 1,
      'one usable shell theme action',
    );
    await trigger.click();
    await dialog.getByText('委派进度暂时无法更新').waitFor();
    assert.equal(await dialog.getByText('暂无活动').count(), 0);
    await shot('unavailable');
    failDelegation = false;
    await button('刷新任务', dialog).click();
    await dialog.getByText('暂无活动').waitFor();
    await shot('empty');
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    assert.ok(await trigger.evaluate((el) => el === document.activeElement));
    await button('偏好设置').click();
    await root.getByRole('combobox', { name: '持续对话' }).selectOption(choice.id);
    await page.keyboard.press('Escape');
    await root.getByText(turns.at(-1).input).waitFor();
    await shot('conversation');
    tasks = [
      task,
      {
        ...task,
        id: randomUUID(),
        title: '等待整理的长标题' + '一二三四五六七八九十'.repeat(18),
        authorizationRequest: null,
        status: 'running',
        attention: '',
      },
    ];
    await trigger.click();
    const locate = dialog.getByRole('button', { name: /整理周末观鸟记录/ });
    await locate.waitFor({ timeout: 9000 });
    await shot('activity');
    await locate.focus();
    await page.keyboard.press('Enter');
    await dialog.waitFor({ state: 'detached' });
    const card = root.locator('#pa-current-task');
    await card.getByText(task.title).waitFor();
    assert.equal(await card.evaluate((el) => el === document.activeElement), true);
    assert.ok(await button('授权 30 分钟').isVisible());
    assert.deepEqual(writes, []);
    await shot('locate');
    await editor.fill('请暂存这份观察记录');
    await button('发送消息').click();
    await button('核对发送结果').waitFor();
    await editor.fill('待发的补充说明');
    await button('发送消息').click();
    await root.getByText('等待前一条消息核对送达').waitFor();
    await editor.fill('新草稿不发送');
    await trigger.click();
    await shot('delivery');
    await dialog.getByRole('button', { name: /请暂存这份观察记录/ }).click();
    await dialog.waitFor({ state: 'detached' });
    assert.equal(await editor.inputValue(), '新草稿不发送');
    const selected = await page.evaluate(() => document.activeElement?.getAttribute('data-turn'));
    assert.equal(selected, writes[0]);
    assert.equal(writes.length, 1);
    assert.deepEqual(errors, []);
    console.log('PASS', width, theme, checks.length);
    results.push({ width, height, theme, checks, errors, submissions: writes.length });
  } catch (error) {
    await page.screenshot({ path: join(output, width + '-failure.png') }).catch(() => {});
    throw error;
  } finally {
    await context.close();
  }
}

try {
  browser = await (await loadChromium()).launch({ executablePath: chromePath });
  for (const args of [
    [320, 640, 'dark'],
    [390, 844, 'light'],
    [1024, 640, 'dark'],
    [1360, 850, 'light'],
  ])
    await verify(...args);
} finally {
  await browser?.close();
  await app.close();
  await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2));
}

// Local signed-in shell, synthetic progress and transcripts. No model, mailbox or external services.
import { openPaTool, openPaSettings } from './pa-controls.mjs';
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
  const choice = {
    id: '11111111-1111-4111-a111-abcd12345678',
    title: '城市与自然的观察笔记',
    backend: 'pa', count: 16, createdAt: now, updatedAt: now,
  };
  const other = { ...choice, id: '44444444-4444-4444-a444-1234' + choice.id.slice(-8), count: 0 };
  const third = { ...choice, id: randomUUID(), title: '沿岸风声与远方的船', count: 0 };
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
    backend: 'pa', conversationId: choice.id, revision: 2, status: 'done',
    attachmentFiles: [], attachments: [],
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
  const trigger = button('星屿，查看活动');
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
          ...node.querySelectorAll('.pa-header > button, .pa-header .notification-center > summary, .pa-header .notification-badge, .pa-header .topbar-actions > button, dialog[open] .pa-source-close'),
        ].filter((el) => getComputedStyle(el).display !== 'none').every((el) => {
          const rect = el.getBoundingClientRect();
          return (
            rect.width > 0 && rect.top >= 0 &&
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
    if (!phone) {
      const drawer = await root
        .locator('.pa-sheet[open]')
        .evaluateAll((els) => els[0]?.getBoundingClientRect().toJSON());
      if (drawer)
        assert.ok(
          Math.abs(drawer.y) < 1 && Math.abs(drawer.y + drawer.height - height) < 1,
          'Desktop drawer must meet the viewport edges cleanly',
        );
    }
    const orb = await root.locator('.pa-identity .pa-field').boundingBox();
    assert.ok(orb && Math.abs(orb.width - orb.height) <= 1, 'orb must stay round');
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
    const collection = '/api/personal-agent/conversations';
    if (path === collection && req.method() === 'GET')
      return json({ configured: true, conversations: [choice, other, third] });
    const room = [choice, other, third].find(row => path === collection + '/' + row.id);
    if (room && req.method() === 'GET')
      return json({ conversation: room, tasks: room === choice ? turns : [] });
    if (path === '/api/superagent/tasks' && req.method() === 'GET')
      return failDelegation
        ? json({ error: '进度暂不可用' }, 503)
        : json({ tasks, runtimes: ['DPH'] });
    if (path === '/api/personal-agent/home') return json({ cards: [], sources: {}, asOf: now });
    if (path === '/api/personal-agent/messages' && req.method()==='POST') {
      assert.equal(req.postDataJSON().conversationId,choice.id);
      writes.push(req.postDataJSON().id);
      return json({ error: '合成投递延迟' }, 503);
    }
    if (req.method() !== 'GET' && /^\/api\/(pi|superagent|personal-agent|assistant)\//.test(path)) {
      writes.push(path);
      return json({ error: '本场景不应写入' }, 409);
    }
    return route.continue();
  });
  try {
    await page.goto(app.server);
    await trigger.waitFor();
    assert.equal(await page.locator('.global-theme-toggle:visible').count(), phone ? 0 : 1);
    assert.ok(await button('打开对话资料').isVisible());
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
    await openPaSettings(root);
    const menu = await root.getByRole('dialog', {name:'设置'}).boundingBox();
    assert.ok(menu.y>=0 && menu.x>=0 && menu.x+menu.width<=width+1 && menu.y+menu.height<=height+1);
    assert.equal(await root.getByRole('combobox',{name:'发送方式'}).inputValue(),'conversation');
    assert.equal(await page.locator('.global-theme-toggle:visible').count(), 1);
    await shot('preferences');
    await root.getByRole('combobox', { name: '目标话题' }).selectOption('pa:' + choice.id);
    await page.keyboard.press('Escape');
    await root.getByText(turns.at(-1).input).waitFor();
    const last = root.locator('[data-turn="' + turns.at(-1).id + '"]');
    const stamp = last.locator('.pa-author time');
    assert.equal(await stamp.getAttribute('datetime'), now);
    assert.match(await stamp.getAttribute('aria-label'), /^提问时间/);
    assert.equal(await root.locator('.pa-composer select,.pa-mode').count(), 0);
    await shot('conversation');
    await editor.fill('观察记录草稿'.repeat(38) + '\n别漏掉河岸的声音');
    const layout = await root.locator('.pa-composer').evaluate((form) => {
      const text = form.querySelector('textarea');
      const bounds = text.getBoundingClientRect();
      return {
        readable: parseFloat(getComputedStyle(text).fontSize) >= 16,
        controls: [...form.querySelectorAll('button')].every((button) => {
          const rect = button.getBoundingClientRect();
          return (
            (rect.right <= bounds.left + 1 || rect.left >= bounds.right - 1) &&
            rect.left >= 0 &&
            rect.right <= innerWidth + 1 &&
            rect.bottom <= innerHeight + 1 &&
            button.contains(
              document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2),
            )
          );
        }),
      };
    });
    assert.deepEqual(layout, { readable: true, controls: true });
    await shot('writing');
    assert.equal(writes.length, 0);
    const rooms = root.getByRole('dialog', { name: '会话', exact: true });
    await editor.fill('不应出现在目录里的草稿正文');
    await openPaTool(root, '切换会话');
    const same = rooms.getByRole('button', { name: /城市与自然的观察笔记/ });
    await same.first().waitFor();
    assert.equal(await same.count(), 2);
    assert.match(await same.first().innerText(), new RegExp(choice.id.slice(-12)));
    assert.match(await same.last().innerText(), new RegExp(other.id.slice(-12)));
    assert.equal(await rooms.getByText(/不应出现在目录/).count(), 0);
    assert.ok(
      await rooms.getByRole('button', { name: /新建对话/ }).evaluate((el) => {
        const rect = el.getBoundingClientRect();
        return el.contains(
          document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2),
        );
      }),
    );
    await shot('catalogue');
    await button('有草稿', rooms).click();
    assert.equal(await same.count(), 1);
    const filter = rooms.getByRole('searchbox', { name: '查找会话标题' });
    await filter.fill('沿岸');
    await rooms.getByText('没有符合条件的会话').waitFor();
    await button('有草稿', rooms).click();
    await rooms.getByText(third.title).waitFor();
    await filter.fill('');
    await same.last().click();
    await rooms.waitFor({ state: 'detached' });
    assert.equal(await editor.inputValue(), '');
    await editor.fill('另一段草稿');
    await openPaTool(root, '切换会话');
    await same.first().click();
    await rooms.waitFor({ state: 'detached' });
    assert.equal(await editor.inputValue(), '不应出现在目录里的草稿正文');
    await root.getByText(turns.at(-1).input).waitFor();
    await root
      .locator('input[type=file]')
      .setInputFiles({ name: '合成附件.txt', mimeType: 'text/plain', buffer: Buffer.from('合成') });
    await openPaTool(root, '切换会话');
    await rooms.getByText('请先处理输入框中的附件，再切换会话。').waitFor();
    assert.ok(await same.last().isDisabled());
    await page.keyboard.press('Escape');
    await button('移除 合成附件.txt').click();
    await editor.fill('');
    assert.deepEqual(writes, []);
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
    const unobstructed = await button('授权 30 分钟').evaluate((el) => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    });
    assert.ok(unobstructed, 'Reading controls must not cover the approval button');
    const decisions = await card.evaluate((el) => {
      const stop = el.querySelector('.pa-task-stop');
      const allow = el.querySelector('.pa-task-approve');
      const a = stop.getBoundingClientRect(),
        b = allow.getBoundingClientRect();
      return (
        a.height >= 43 &&
        b.height >= 43 &&
        (b.left - a.right >= 8 || b.top - a.bottom >= 8) &&
        getComputedStyle(stop).backgroundColor !== getComputedStyle(allow).backgroundColor
      );
    });
    assert.ok(decisions, 'Stop and approve must be separated and visually distinct');
    await button('回到刚才').click();
    assert.deepEqual(writes, []);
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
    const pending = root.locator('.pa-pending-turn').first();
    assert.ok(
      await pending.evaluate((el) => {
        const status = el.querySelector('[role="status"]');
        const reason = status.nextElementSibling;
        return (
          reason.tagName === 'SMALL' &&
          reason.getBoundingClientRect().top >= status.getBoundingClientRect().bottom
        );
      }),
      'Status and reason require separate lines',
    );
    await shot('delivery-closed');
    await openPaTool(root, '切换会话');
    await rooms.getByText(/消息待处理/).waitFor();
    await rooms.getByRole('button', { name: /新建对话/ }).click();
    await rooms.waitFor({ state: 'detached' });
    assert.equal(await editor.inputValue(), '');
    await editor.fill('空白会话里的独立草稿');
    await openPaTool(root, '切换会话');
    await same.first().click();
    assert.equal(await editor.inputValue(), '新草稿不发送');
    await openPaTool(root, '切换会话');
    await rooms.getByRole('button', { name: /继续新对话草稿/ }).click();
    assert.equal(await editor.inputValue(), '空白会话里的独立草稿');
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

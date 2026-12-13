// Only the transcript is synthetic. Planning, revision checks, agenda and receipts
// go through the application's local HTTP handlers with a fresh SQLite account.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const distDir = resolve(process.argv[2] || 'dist');
const out = resolve(process.argv[3] || 'out/pa-material-focus');
await mkdir(out, { recursive: true });
const results = [];
const browser = await (await loadChromium()).launch({ executablePath: chromePath });
async function check(width, height, theme) {
  const app = await startOfflineApp({ repoRoot, distDir, tag: 'material-focus' });
  const phone = width < 700;
  const context = await browser.newContext({
    viewport: { width, height },
    hasTouch: phone,
    isMobile: phone,
    reducedMotion: phone ? 'reduce' : 'no-preference',
  });
  await signInContext(context, { ...app, theme });
  const page = await context.newPage();
  page.setDefaultTimeout(6500);
  const root = page.locator('.pa-conversation');
  const drawer = root.getByRole('dialog', { name: '对话资料' });
  const plan = root.locator('.pa-plan');
  const button = (name, scope = drawer) => scope.getByRole('button', { name, exact: true });
  const group = (name) => drawer.locator('summary').filter({ hasText: name });
  const pick = (name) => drawer.getByRole('checkbox', { name, exact: true });
  const open = async () => {
    await button('打开对话资料', root).click();
    await group('对话纪要').waitFor();
  };
  const shot = async (name) => {
    await page.evaluate(() => document.fonts.ready);
    // Let the resized scrollport, keyboard and reading controls finish layout.
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))),
        ),
    );
    await page.screenshot({ path: join(out, width + '-' + name + '.png'), animations: 'disabled' });
    assert.deepEqual(
      await page.evaluate(() =>
        [
          document.documentElement,
          ...document.querySelectorAll(
            'dialog[open],.pa-focus,.pa-focus-body,.pa-focus-actions,.pa-plan',
          ),
        ]
          .filter((el) => el.scrollWidth > el.clientWidth + 1)
          .map((el) => [el.className, el.scrollWidth, el.clientWidth]),
      ),
      [],
      name + ' overflow',
    );
  };
  const history = randomUUID();
  const active = {
    nativeId: history,
    origin: 'server',
    runtime: { backend: 'pi', projectId: null },
  };
  const now = new Date().toISOString();
  const turns = [
    ['准备一份记录表', '包括时间、天气和鸟种三个字段。'],
    ['从哪里出发？', '从北门沿河岸走到木桥。'],
    ['沿途有哪些地方可以避雨？', '旧码头的长廊可以避雨。'],
    ['周日去哪里观察鸟类？', '去芦苇滩看白鹭，记得带望远镜。'],
  ].map(([input, output], i) => ({ id: randomUUID(), seq: i + 1, input, output, createdAt: now }));
  const conversation = {
    id: randomUUID(),
    title: '河岸观察笔记',
    active,
    segments: [active],
    updatedAt: now,
  };
  const errors = [],
    posts = [],
    commits = [];
  const read = async () => {
    const response = await fetch(app.server + '/api/superagent/agenda', {
      headers: { Authorization: 'Bearer ' + app.owner.token },
    });
    assert.equal(response.status, 200);
    return (await response.json()).items;
  };
  try {
    const before = await read();
    page.on('pageerror', (e) => errors.push(e.message));
    await context.route('**/*', async (route) => {
      const req = route.request();
      const { origin, pathname } = new URL(req.url());
      if (origin !== app.server) {
        errors.push('external');
        return route.abort();
      }
      if (req.method() === 'GET' && pathname === '/api/assistant/conversations')
        return route.fulfill({ json: { conversations: [conversation] } });
      if (req.method() === 'GET' && pathname === '/api/pi/conversations/' + history)
        return route.fulfill({ json: { turns } });
      if (req.method() !== 'GET') {
        if (pathname === '/api/personal-agent/runs') {
          posts.push(req.postDataJSON());
          const actual = await route.fetch();
          if (posts.length === 1 && actual.status() === 202)
            return route.fulfill({ status: 503, json: { error: '合成丢回执' } });
          return route.fulfill({ response: actual });
        }
        if (/^\/api\/personal-agent\/runs\/[^/]+\/confirm$/.test(pathname))
          commits.push(req.postDataJSON());
        else if (
          /^\/api\/(pi|assistant\/conversations|superagent|personal-agent)\//.test(pathname)
        ) {
          errors.push(pathname);
          return route.abort();
        }
      }
      return route.continue();
    });
    await page.goto(app.server);
    await button('星屿，查看活动', root).click();
    await button('切换会话', root).click();
    await root.getByRole('button', { name: /河岸观察笔记/ }).click();
    await root.getByText(turns.at(-1).input, { exact: true }).waitFor();
    await open();
    await group('对话纪要').click();
    await button('记为重点备忘 从哪里出发？').click();
    await group('对话纪要').click();
    await group('重点备忘录').click();
    await button('安排时间').click();
    await pick(turns[1].input).check();
    await button('对话纪要').click();
    assert.ok(await pick(turns[1].input).isChecked());
    await pick(turns[2].input).check();
    await pick(turns[3].input).check();
    assert.ok(await pick(turns[0].input).isDisabled());
    await shot('pick');
    await button('下一步 · 3/3').click();
    const title = drawer.getByRole('textbox', { name: '第 1 项短标题' });
    const duration = drawer.getByRole('combobox', { name: '第 1 项时长' });
    const preview = button('预览安排');
    await title.fill(' ');
    assert.ok(await preview.isDisabled());
    await title.fill('确认河岸集合位置');
    await title.press('Enter');
    assert.equal(posts.length, 0);
    await duration.selectOption('120');
    assert.equal(await duration.inputValue(), '120');
    await shot('longest-duration');
    await duration.selectOption('20');
    await drawer.getByRole('textbox', { name: '第 2 项短标题' }).fill('标记雨天备选');
    await drawer.getByRole('textbox', { name: '第 3 项短标题' }).fill('核对观测设备');
    await drawer.getByText('共 50 分钟').waitFor();
    await button('放弃草稿').click();
    await button('继续编辑').click();
    if (width === 320) {
      await title.focus();
      await page.setViewportSize({ width, height: 364 });
      const inside = async () =>
        page.waitForFunction(() => {
          const box = document.querySelector('.pa-focus-body').getBoundingClientRect();
          const field = document.activeElement.getBoundingClientRect();
          return box.bottom < 364 && field.top >= box.top && field.bottom <= box.bottom;
        });
      await inside();
      await shot('keyboard');
      await drawer.getByRole('textbox', { name: '第 3 项短标题' }).focus();
      await inside();
      await shot('keyboard-last');
      await page.setViewportSize({ width, height });
    }
    await page.keyboard.press('Escape');
    await button('下一步 · 3/3').waitFor();
    await button('关闭详情').click();
    await open();
    await group('对话纪要').click();
    await button('继续安排 · 3').click();
    assert.equal(await title.inputValue(), '确认河岸集合位置');
    assert.ok(
      await title.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      '8 CJK characters fit at rest',
    );
    assert.equal(await duration.inputValue(), '20');
    await shot('edit');
    await preview.click();
    await drawer.getByRole('alert').waitFor();
    assert.ok(
      await drawer
        .getByRole('alert')
        .evaluate((el) => el.getBoundingClientRect().bottom < innerHeight),
    );
    assert.equal((await read()).length, before.length);
    assert.equal(commits.length, 0);
    await shot('retry');
    await preview.click();
    await drawer.waitFor({ state: 'hidden' });
    const confirm = button('全部加入日程 · 3 项', plan);
    await confirm.waitFor();
    assert.equal(posts.length, 2);
    const picker = plan.getByRole('combobox', { name: '调整总时长' });
    await picker.waitFor();
    assert.equal(await picker.inputValue(), '50');
    await picker.selectOption('120');
    assert.equal(await picker.inputValue(), '120');
    assert.equal(await plan.locator('.pa-plan-confirm').count(), 0);
    await button('取消', plan).click();
    assert.equal(await picker.inputValue(), '50');
    assert.equal(posts.length, 2);
    await picker.selectOption('custom');
    const custom = plan.getByRole('textbox', { name: '自定义总时长（分钟）' });
    const adjust = button('预览调整', plan);
    assert.equal(await confirm.count(), 0);
    assert.equal(await custom.evaluate((el) => document.activeElement === el), true);
    assert.equal(await custom.getAttribute('inputmode'), 'numeric');
    assert.equal(
      (await custom.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))) >= 16,
      true,
    );
    for (const value of ['', '4', '481', '45.5', '50', '1e2']) {
      await custom.fill(value);
      assert.ok(await adjust.isDisabled(), value);
      await custom.press('Enter');
    }
    await shot('budget-invalid');
    await custom.press('Escape');
    assert.equal(await picker.inputValue(), '50');
    assert.equal(await picker.evaluate((el) => el === document.activeElement), true);
    assert.equal(posts.length, 2);
    await picker.selectOption('custom');
    await custom.fill('３７');
    if (width === 320) await page.setViewportSize({ width, height: 372 });
    await shot('budget-custom');
    const clipped = await plan.evaluate((el) => {
      const frame = el.closest('.pa-stream').getBoundingClientRect();
      return [...el.querySelectorAll('header,select,header button,form input,form button')].flatMap(
        (node) => {
          const rect = node.getBoundingClientRect();
          return rect.top >= frame.top - 1 &&
            rect.bottom <= frame.bottom + 1 &&
            rect.height >= 44 &&
            rect.left >= frame.left &&
            rect.right <= frame.right
            ? []
            : [{ field: node.tagName, box: rect.toJSON(), frame: frame.toJSON() }];
        },
      );
    });
    assert.deepEqual(
      clipped,
      [],
      'keep date, picker, close, entry and preview fully visible above keyboard',
    );
    if (width === 320) await page.setViewportSize({ width, height });
    await custom.press('Enter');
    await plan.getByText('从 50 分钟调整到 37 分钟').waitFor();
    assert.equal(posts.length, 3);
    assert.equal(posts[2].budget, 37);
    assert.equal(posts[2].parentId, posts[0].id);
    assert.equal(posts[2].focus, undefined);
    assert.equal(await picker.inputValue(), '37');
    assert.equal(await picker.locator('option[value="50"]').innerText(), '50 分钟 · 原');
    assert.equal(await plan.getByText('未排入 · 第 3 项 核对观测设备').count(), 0);
    await plan.getByText('暂缓 · 第 3 项 核对观测设备', { exact: true }).waitFor();
    assert.equal(await plan.locator('.pa-plan-selected').count(), 2);
    await shot('budget-compare');
    await picker.selectOption('custom');
    await custom.fill('5');
    await adjust.click();
    await plan.getByText('从 50 分钟调整到 5 分钟').waitFor();
    await plan.getByText('最短一项需要 15 分钟，请增加总时长。').waitFor();
    assert.equal(posts[3].parentId, posts[0].id);
    assert.equal(await plan.locator('.pa-plan-confirm').count(), 0);
    await shot('budget-empty');
    const emptyFrame = await plan.evaluate((el) => {
      const box = el.closest('.pa-stream').getBoundingClientRect();
      const header = el.querySelector('header').getBoundingClientRect();
      const footer = el.querySelector('footer').getBoundingClientRect();
      return { top: header.top - box.top, bottom: footer.bottom - box.top, height: box.height };
    });
    assert.ok(
      emptyFrame.top >= -1 && emptyFrame.bottom <= emptyFrame.height + 1,
      JSON.stringify(emptyFrame),
    );
    await button('返回原方案', plan).click();
    await confirm.waitFor();
    assert.equal(await picker.inputValue(), '50');
    assert.equal(await plan.locator('.pa-plan-selected').count(), 3);
    assert.equal(commits.length, 0);
    assert.equal((await read()).length, before.length);
    assert.deepEqual(posts[0], posts[1]);
    assert.deepEqual(posts[0].focus, [
      { title: '确认河岸集合位置', cost: 20 },
      { title: '标记雨天备选', cost: 15 },
      { title: '核对观测设备', cost: 15 },
    ]);
    const sent = JSON.stringify(posts);
    for (const t of turns)
      for (const value of [history, t.id, t.output, t.input]) assert.ok(!sent.includes(value));
    assert.equal(await plan.locator('.pa-plan-selected').count(), 3);
    assert.equal((await read()).length, before.length);
    assert.equal(commits.length, 0);
    await shot('preview');
    await confirm.click();
    await plan.getByText('已加入日程 · 3 项').waitFor();
    assert.equal(await picker.count(), 0);
    assert.deepEqual(
      commits.map((c) => c.count),
      [3],
    );
    const after = await read();
    assert.equal(after.length, before.length + 3);
    for (const item of posts[0].focus)
      assert.equal(after.filter((a) => a.title === '专注 · ' + item.title).length, 1);
    await shot('receipt');
    await open();
    await group('重点备忘录').click();
    await button('安排时间').waitFor();
    await button('移出重点备忘 从哪里出发？').waitFor();
    await button('安排时间').click();
    await pick(turns[1].input).check();
    await button('下一步 · 1/3').click();
    await button('放弃草稿').click();
    await button('确认放弃').click();
    await button('安排时间').waitFor();
    assert.equal(posts.length, 4);
    assert.equal(commits.length, 1);
    assert.deepEqual(errors, []);
    results.push({
      width,
      height,
      theme,
      plans: new Set(posts.map((p) => p.id)).size,
      tries: posts.length,
      commits: commits.length,
      inserted: after.length - before.length,
      errors,
    });
    console.log('PASS', width);
  } catch (error) {
    await page.screenshot({ path: join(out, width + '-failure.png') }).catch(() => {});
    throw error;
  } finally {
    await context.close();
    await app.close();
  }
}
try {
  for (const args of [
    [320, 640, 'dark'],
    [390, 844, 'light'],
    [1024, 640, 'dark'],
  ])
    await check(...args);
} finally {
  await browser.close();
  await writeFile(join(out, 'results.json'), JSON.stringify(results, null, 2));
}

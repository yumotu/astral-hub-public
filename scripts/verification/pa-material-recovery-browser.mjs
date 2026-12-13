// Native PA recordings are synthetic. Only the isolated app can receive a plan.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const distDir = resolve(process.argv[2] || 'dist');
const out = resolve(process.argv[3] || 'out/pa-material-recovery');
await mkdir(out, { recursive: true });
const results = [];
const browser = await (await loadChromium()).launch({ executablePath: chromePath });
async function check(width, height, theme) {
  const app = await startOfflineApp({ repoRoot, distDir, tag: 'material-recovery' });
  const phone = width < 700;
  const ctx = await browser.newContext({
    viewport: { width, height },
    hasTouch: phone,
    isMobile: phone,
    reducedMotion: phone ? 'reduce' : 'no-preference',
  });
  await signInContext(ctx, { ...app, theme });
  const page = await ctx.newPage();
  page.setDefaultTimeout(5600);
  const root = page.locator('.pa-conversation');
  const drawer = root.getByRole('dialog', { name: '对话资料' });
  const plan = root.locator('.pa-plan');
  const button = (name, scope = drawer) => scope.getByRole('button', { name, exact: true });
  const group = () => drawer.locator('summary').filter({ hasText: '对话纪要' });
  const pick = (name) => drawer.getByRole('checkbox', { name, exact: true });
  const open = async () => {
    await button('打开对话资料', root).click();
    await group().click();
  };
  const close = async () => button('关闭详情').click();
  const shot = async (name) => {
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(out, width + '-' + name + '.png'), animations: 'disabled' });
    const bad = await page.evaluate(() =>
      [
        document.documentElement,
        ...document.querySelectorAll(
          'dialog[open],.pa-focus,.pa-focus-body,.pa-focus-actions,.pa-plan',
        ),
      ]
        .filter((el) => el.scrollWidth > el.clientWidth + 1)
        .map((el) => el.className),
    );
    assert.deepEqual(bad, [], name + ' overflow');
  };
  const now = new Date().toISOString();
  const make = (title, count) => ({
    backend: 'pa',
    id: randomUUID(),
    title,
    count,
    createdAt: now,
    updatedAt: now,
  });
  const main = make('周末散步', 52),
    other = make('旅行路线', 1);
  const makeTurn = (room, i, input) => ({
    backend: 'pa',
    id: randomUUID(),
    seq: i,
    revision: 1,
    conversationId: room.id,
    status: 'done',
    input,
    output: '第 ' + i + ' 条 · ' + room.title + '的记录',
    attachments: [],
    attachmentFiles: [],
    thinkingLevel: 'off',
    createdAt: now,
    updatedAt: now,
  });
  const original = '标出避雨点',
    map = '绘制路线图',
    kit = '查看天气';
  const turns = Array.from({ length: 52 }, (_, i) =>
    makeTurn(main, i + 1, [original, map][i] ?? (i === 51 ? kit : '观察 ' + i)),
  );
  const twin = makeTurn(other, 1, original);
  turns[0].output = '建议沿河走。集合点旁有旧码头。';
  const switchTo = async (room) => {
    await button('星屿，查看活动', root).click();
    await button('切换会话', root).click();
    await root.getByRole('button', { name: new RegExp(room.title) }).click();
    await root.getByText(room === main ? kit : original, { exact: true }).waitFor();
  };
  let older = 0,
    replace = false;
  const gate = Promise.withResolvers();
  const paused = Promise.withResolvers();
  const pendingPreview = Promise.withResolvers();
  const errors = [],
    posts = [],
    commits = [];
  const api = async (body) => {
    const res = await fetch(app.server + '/api/superagent/agenda', {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + app.owner.token, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    assert.ok(res.ok, 'local calendar ' + res.status);
    return (await res.json()).items;
  };
  try {
    const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
    await api({
      kind: 'event',
      id: randomUUID(),
      title: '今天全天外出',
      notes: '',
      time: null,
      date,
    });
    const before = (await api()).length;
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/*', async (route) => {
      const req = route.request(),
        u = new URL(req.url()),
        path = u.pathname;
      if (u.origin !== app.server) {
        errors.push('external');
        return route.abort();
      }
      const json = (data, status = 200) => route.fulfill({ json: data, status });
      if (req.method() !== 'GET') {
        if (path === '/api/personal-agent/runs') {
          posts.push(req.postDataJSON());
          if (posts.length === 3) {
            const response = await route.fetch();
            paused.resolve();
            await pendingPreview.promise;
            return route.fulfill({ response });
          }
        } else if (/^\/api\/personal-agent\/runs\/[^/]+\/confirm$/.test(path))
          commits.push(req.postDataJSON());
        else if (/^\/api\/(personal-agent|superagent|assistant|pi)\//.test(path)) {
          errors.push(path);
          return route.abort();
        }
        return route.continue();
      }
      const base = '/api/personal-agent/conversations';
      if (path === base) return json({ conversations: [main, other], configured: false });
      if (path === base + '/' + other.id) return json({ conversation: other, tasks: [twin] });
      if (path === base + '/' + main.id) {
        if (!u.searchParams.has('before'))
          return json({ conversation: main, tasks: turns.slice(2) });
        if (u.searchParams.get('before') !== '3') errors.push('cursor');
        older++;
        if (older === 2) return json({ error: '模拟暂时离线' }, 503);
        if (older === 3) await gate.promise;
        return json({
          conversation: main,
          tasks: [replace ? { ...turns[0], id: randomUUID() } : turns[0], turns[1]],
        });
      }
      return route.continue();
    });
    await page.goto(app.server);
    await switchTo(main);
    await open();
    const find = drawer.getByRole('searchbox', { name: '查找已加载的纪要' });
    await find.fill('旧码头');
    await drawer.getByText('已加载的问答中没有匹配。').waitFor();
    assert.equal(await drawer.getByRole('button', { name: /更早的资料/ }).count(), 1);
    assert.equal(older, 0);
    await shot('search-empty');
    await button('加载更早的资料').click();
    const hit = button('定位原文 ' + original);
    await hit.locator('mark').waitFor();
    assert.equal(await find.inputValue(), '旧码头');
    assert.equal(older, 1);
    await shot('search-older');
    await hit.click();
    const phrase = root.locator('.pa-stream [data-turn="' + turns[0].id + '"] mark[data-pa-hit]');
    await phrase.waitFor();
    assert.equal(await phrase.innerText(), '旧码头');
    await button('回到查找结果', root).click();
    await hit.waitFor();
    assert.equal(await find.inputValue(), '旧码头');
    await button('清空查找').click();
    await button('记为重点备忘 ' + original).click();
    await button('安排时间').click();
    await pick(original).check();
    await pick(map).check();
    await pick(kit).check();
    await button('下一步 · 3/3').click();
    await button('今天').click();
    const field = (n) => drawer.getByRole('textbox', { name: '第 ' + n + ' 项短标题' });
    const duration = (n) => drawer.getByRole('combobox', { name: '第 ' + n + ' 项时长' });
    await field(1).fill('沿途避雨点');
    await field(2).fill('整理路线图');
    await duration(2).selectOption('25');
    await close();
    await switchTo(other);
    await open();
    await button('安排时间').waitFor();
    assert.equal(await drawer.getByText(/继续安排/).count(), 0);
    await close();
    const resume = async () => {
      await switchTo(main);
      await open();
      await button('继续安排 · 3').click();
      assert.equal(await field(2).inputValue(), '整理路线图');
      assert.equal(await duration(2).inputValue(), '25');
      assert.ok(await button('预览安排').isDisabled());
    };
    await resume();
    await shot('missing');
    assert.equal(older, 1);
    await button('找回原文 · 最多 5 页').click();
    await button('重试找回').waitFor();
    await shot('unavailable');
    await button('重试找回').click();
    await button('停止查找').click();
    gate.resolve();
    await button('继续查找').click();
    await page.waitForFunction(
      () => !document.querySelector('.pa-focus-actions .pa-focus-next').disabled,
    );
    assert.equal(older, 4);
    await shot('restored');
    await close();
    await switchTo(other);
    replace = true;
    await resume();
    await button('找回原文 · 最多 5 页').click();
    await button('从安排移除').waitFor();
    assert.ok(await button('预览安排').isDisabled());
    await shot('expired');
    await button('从安排移除').click();
    await shot('confirm-removal');
    await page.keyboard.press('Escape');
    assert.ok(await button('从安排移除').evaluate((el) => el === document.activeElement));
    assert.equal(await field(1).inputValue(), '沿途避雨点');
    await button('从安排移除').click();
    await button('确认移除').click();
    assert.equal(await field(1).inputValue(), '整理路线图');
    assert.equal(await duration(1).inputValue(), '25');
    assert.equal(await button('今天').getAttribute('aria-pressed'), 'true');
    assert.equal(posts.length, 0);
    await button('预览安排').click();
    await button('改看明天', plan).waitFor();
    assert.equal(await plan.locator('.pa-plan-confirm').count(), 0);
    await shot('blocked');
    await button('改看明天', plan).click();
    await button('全部加入日程 · 2 项', plan).waitFor();
    assert.equal(posts.length, 2);
    assert.deepEqual(posts[0].focus, [
      { title: '整理路线图', cost: 25 },
      { title: kit, cost: 15 },
    ]);
    assert.deepEqual(posts[1].focus, posts[0].focus);
    assert.ok(posts[1].goal.startsWith('明天'));
    assert.equal(commits.length, 0);
    assert.equal((await api()).length, before);
    await shot('tomorrow');
    await button('全部加入日程 · 2 项', plan).click();
    await plan.getByText('已加入日程 · 2 项').waitFor();
    assert.deepEqual(
      commits.map((r) => r.count),
      [2],
    );
    assert.equal((await api()).length, before + 2);
    await open();
    await drawer.locator('summary').filter({ hasText: '重点备忘录' }).click();
    await drawer.getByText(/已读到最早，仍有 1 条标记/).waitFor();
    await drawer.locator('summary').filter({ hasText: '重点备忘录' }).click();
    await button('安排时间').click();
    await pick(kit).check();
    await button('下一步 · 1/3').click();
    await field(1).fill('保留输入');
    await button('预览安排').click();
    await button('正在核对…').waitFor();
    await Promise.race([
      paused.promise,
      new Promise((_, reject) => {
        setTimeout(() => reject(new Error('preview did not reach the local app')), 5500).unref();
      }),
    ]);
    await page.keyboard.press('Escape');
    await drawer.getByText(/草稿已保留/).waitFor();
    pendingPreview.resolve();
    await button('预览安排').waitFor();
    assert.equal(await field(1).inputValue(), '保留输入');
    await close();
    await open();
    await button('继续安排 · 1').click();
    assert.equal(await field(1).inputValue(), '保留输入');
    assert.equal(posts.length, 3);
    assert.equal(commits.length, 1);
    assert.equal((await api()).length, before + 2);
    assert.deepEqual(errors, []);
    results.push({
      width,
      older,
      changedDay: true,
      latePreviewPreserved: true,
      commits: commits.length,
      errors,
    });
    console.log('PASS', width);
  } catch (error) {
    await page.screenshot({ path: join(out, width + '-failure.png') }).catch(() => {});
    throw error;
  } finally {
    gate.resolve();
    pendingPreview.resolve();
    await ctx.close();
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

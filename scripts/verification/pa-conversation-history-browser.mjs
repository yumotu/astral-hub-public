// node scripts/verification/pa-conversation-history-browser.mjs dist <output>
import { openPaTool, openPaSettings, paProfile } from './pa-controls.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const distDir = resolve(process.argv[2] || 'dist');
const output = resolve(process.argv[3] || join(tmpdir(), 'astral-pa-history'));
await mkdir(output, { recursive: true });
const app = await startOfflineApp({ repoRoot, distDir, tag: 'pa-history' });
const results = [];

async function verify(browser, width, height) {
  const context = await browser.newContext({
    viewport: { width, height },
    isMobile: width < 700,
    hasTouch: width < 700,
    reducedMotion: 'reduce',
  });
  await signInContext(context, { ...app, theme: width < 700 ? 'dark' : 'light' });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const errors = [],
    reads = [],
    writes = [];
  const [a, b] = ['长对话', '空对话'].map((title) => ({
    id: randomUUID(),
    title,
    backend: 'pa', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  }));
  const history = Array.from({ length: 111 }, (_, index) => ({
    id: randomUUID(),
    conversationId: a.id,
    seq: index + 1,
    status: 'done', backend: 'pa', revision: 2, attachments: [], attachmentFiles: [],
    input: '历史问题 ' + (index + 1),
    output: '合成回答 ' + (index + 1),
    createdAt: new Date(Date.UTC(2026, 1, 1, 0, index)).toISOString(),
  }));
  // A match beyond the current page, far below the fold of a single long reply.
  history[14].output =
    '堤岸，远山，潮水。\n'.repeat(75) + '日落时观察ＡＰＩ潮位表。' + '\n天气晴好。'.repeat(70);
  history[17].input = '观察api记录';
  const hold = Promise.withResolvers();
  const away = Promise.withResolvers();
  const released = Promise.withResolvers();
  let mismatched = 0;
  let added = [];
  let failResume = false;
  page.on('pageerror', (error) => errors.push(error.message));
  await context.route('**/*', async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    if (url.origin !== app.server) {
      errors.push('external');
      return route.abort();
    }
    if (request.method() === 'POST' && /^\/api\/(pi|assistant|superagent|personal-agent)\//.test(url.pathname)) {
      writes.push(url.pathname);
      return route.abort();
    }
    const json = (json, status = 200) => route.fulfill({ json, status });
    const path = '/api/personal-agent/conversations';
    const first = { ...a, count: history.length + added.length };
    const second = { ...b, count: 0 };
    if (url.pathname === path) return json({ configured: true, conversations: [first, second] });
    if (url.pathname === path + '/' + b.id) {
      if (mismatched === 1)
        return json({ conversation: { ...first, count: 1 }, tasks: [history[0]] });
      if (mismatched === 2)
        return json({ conversation: { ...second, count: 1 }, tasks: [history[0]] });
      return json({ conversation: second, tasks: [] });
    }
    if (url.pathname !== path + '/' + a.id) return route.continue();
    const before = Number(url.searchParams.get('before')) || null;
    reads.push(before);
    if ([1, 3].includes(reads.length)) return json({ error: '合成读取中断' }, 503);
    if (before && failResume) {
      failResume = false;
      return json({ error: '合成续读中断' }, 503);
    }
    const late = reads.length === 7;
    if (reads.length === 4) await hold.promise;
    if (late) await away.promise;
    try {
      await json({
        conversation: first,
        tasks: [...history, ...added].filter((t) => !before || t.seq < before).slice(-50),
      });
    } finally {
      if (late) released.resolve();
    }
  });
  const root = page.locator('.pa-conversation');
  const button = (name) => root.getByRole('button', { name, exact: true });
  const compose = root.getByRole('textbox', { name: '给 Personal Agent 写消息' });
  const turns = root.locator('[data-turn]');
  const earlier = button('加载更早对话');
  const waitForOlder = () =>
    page.waitForRequest((req) =>
      req.url().includes('/personal-agent/conversations/' + a.id + '?before='),
    );
  const choose = async (item) => {
    await openPaSettings(root);
    await root.getByRole('combobox', { name: '目标话题' }).selectOption('pa:' + item.id);
    await page.keyboard.press('Escape');
  };
  const waitForResponse = () =>
    page.waitForResponse((r) => new URL(r.url()).pathname.endsWith(b.id));
  const offset = (i) =>
    turns
      .nth(i)
      .evaluate(
        (row) =>
          row.getBoundingClientRect().top - row.closest('.pa-stream').getBoundingClientRect().top,
      );
  try {
    await page.goto(app.server);
    await choose(a);
    await button('重试读取对话').waitFor();
    await compose.fill('未发草稿');
    assert(await button('发送消息').isDisabled());
    await button('重试读取对话').click();
    await turns.nth(49).waitFor();
    assert.equal(await compose.inputValue(), '未发草稿');
    const find = paProfile(root);
    const sheet = root.getByRole('dialog', { name: '查找对话' });
    const field = sheet.getByRole('searchbox', { name: '查找已加载的消息' });
    const mark = root.locator('.pa-stream mark[data-pa-hit]');
    const stream = root.locator('.pa-stream');
    const top = () => stream.evaluate((el) => el.scrollTop);
    await openPaTool(root,'查找对话');
    await field.fill('api');
    await sheet.getByText('已加载的消息中没有匹配').waitFor();
    assert.equal(reads.length, 2);
    await sheet.getByRole('button', { name: '查找更早消息' }).click();
    await sheet.getByRole('alert').waitFor();
    assert.equal(await field.inputValue(), 'api');
    await page.keyboard.press('Escape');
    assert.equal(await field.inputValue(), '');
    await page.keyboard.press('Escape');
    await sheet.waitFor({ state: 'detached' });
    assert.ok(await find.evaluate((el) => el === document.activeElement));
    await button('重试加载更早对话').waitFor();
    assert.equal(await turns.count(), 50);
    await Promise.all([waitForOlder(), button('重试加载更早对话').click()]);
    await turns.nth(10).evaluate((row) => row.scrollIntoView({ block: 'start' }));
    const first = await offset(10);
    hold.resolve();
    await turns.nth(99).waitFor();
    const delta = (await offset(60)) - first;
    assert.ok(Math.abs(delta) < 2, 'lost reading position ' + delta);
    const beforeFind = await top();
    await page.keyboard.press('Control+f');
    await field.fill('api');
    await sheet.getByText(/匹配 2 条/).waitFor();
    await sheet.getByText('ＡＰＩ').waitFor();
    await page.screenshot({ path: join(output, width + '-find.png') });
    await field.press('ArrowDown');
    await field.press('Enter');
    await sheet.waitFor({ state: 'detached' });
    await mark.waitFor();
    assert.equal(await mark.innerText(), 'ＡＰＩ');
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.turn), history[14].id);
    assert.ok(
      await mark.evaluate((el) => {
        const view = el.closest('.pa-stream').getBoundingClientRect();
        const rect = el.getBoundingClientRect();
        return rect.top >= view.top && rect.bottom <= view.bottom;
      }),
    );
    await page.screenshot({ path: join(output, width + '-hit.png') });
    await button('回到刚才').click();
    assert.ok(Math.abs((await top()) - beforeFind) < 2, 'jump must preserve reading position');
    assert.equal(await mark.count(), 0);
    assert.equal(await compose.inputValue(), '未发草稿');
    await openPaTool(root,'查找对话');
    await field.fill('历史问题 1');
    await sheet.getByRole('button', { name: '查找更早消息' }).click();
    await sheet.getByText('已查至最早').waitFor();
    assert.equal(await field.inputValue(), '历史问题 1');
    await sheet.getByRole('button', { name: '关闭详情' }).click();
    await turns.nth(110).waitFor();
    assert.deepEqual(
      await turns.evaluateAll((items) => items.map((row) => row.dataset.turn)),
      history.map((t) => t.id),
    );
    assert.equal(await earlier.count(), 0);
    assert.equal(await compose.inputValue(), '未发草稿');
    await turns.first().scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(output, width + '-earliest.png') });
    await openPaTool(root,'查找对话');
    await field.fill('合成回答');
    await sheet.getByRole('button', { name: '显示更多匹配' }).click();
    assert.equal(await sheet.locator('mark').count(), 60);
    await field.press('Enter');
    await button('回到刚才').waitFor();
    const response = waitForResponse();
    await choose(b);
    await response;
    await turns.first().waitFor({ state: 'detached' });
    assert.equal(await compose.inputValue(), '');
    assert.equal(await button('回到刚才').count(), 0);
    assert.equal(await mark.count(), 0);
    assert.equal(await earlier.count(), 0);
    await choose(a);
    await Promise.all([waitForOlder(), earlier.click()]);
    const empty = waitForResponse();
    await choose(b);
    await empty;
    away.resolve();
    await released.promise;
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
    assert.equal(await turns.count(), 0);
    assert.equal(await earlier.count(), 0);
    assert.deepEqual(reads, [
      null,
      null,
      history[61].seq,
      history[61].seq,
      history[11].seq,
      null,
      history[61].seq,
    ]);
    // The response to B can arrive with a mismatched page or just one wrong row.
    // Neither is a usable empty history or evidence of delivery.
    await choose(a);
    await turns.nth(49).waitFor();
    mismatched = 1;
    await choose(b);
    const retry = button('重试读取对话');
    await retry.or(turns.first()).first().waitFor();
    assert.equal(await turns.count(), 0, 'wrong page exposed another conversation');
    await compose.fill('保留会话乙草稿');
    assert.ok(await button('发送消息').isDisabled());
    mismatched = 2;
    await Promise.all([waitForResponse(), retry.click()]);
    await retry.or(turns.first()).first().waitFor();
    assert.equal(await turns.count(), 0, 'wrong turn exposed another conversation');
    assert.ok(await button('发送消息').isDisabled());
    mismatched = 0;
    await Promise.all([waitForResponse(), retry.click()]);
    await retry.waitFor({ state: 'detached' });
    assert.equal(await compose.inputValue(), '保留会话乙草稿');
    assert.equal(await turns.count(), 0);
    assert.ok(await button('发送消息').isEnabled());

    const frames = () =>
      page.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() =>
              requestAnimationFrame(() => requestAnimationFrame(resolve)),
            ),
          ),
      );
    await choose(a);
    await turns.nth(49).waitFor();
    // Intentionally start reading on the newest page instead of restoring
    // the old page retained by the earlier search scenario.
    await stream.focus();
    // PageUp scrolls over several frames even with reduced motion. Wait for
    // the native gesture to finish before measuring the exact target offset.
    await stream.evaluate((el) => {
      el.dataset.pageUp = 'waiting';
      el.addEventListener(
        'scrollend',
        () => {
          el.dataset.pageUp = 'settled';
        },
        { once: true },
      );
    });
    await page.keyboard.press('PageUp');
    await root.locator('.pa-stream[data-page-up="settled"]').waitFor();
    await turns.nth(17).evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await button('回到底部').waitFor();
    await frames();
    assert.equal(await button('接着读').count(), 0);
    const resumeOffset = await offset(17);
    await choose(b);
    await turns.first().waitFor({ state: 'detached' });
    assert.equal(await button('回到底部').count(), 0);
    added = [
      {
        ...history.at(-1),
        id: randomUUID(),
        seq: history.at(-1).seq + 1,
        input: '追加问题',
        output: '这是一条新回复。',
        createdAt: '2026-02-02T00:00:00Z',
      },
    ];
    await choose(a);
    await button('1 条新回复').waitFor();
    await frames();
    const returnDelta = (await offset(16)) - resumeOffset;
    assert.ok(Math.abs(returnDelta) < 2, 'did not return to the same turn: ' + returnDelta);
    await page.screenshot({ path: join(output, width + '-resume.png') });
    await button('1 条新回复').click();
    await frames();
    assert.ok(await stream.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop <= 2));
    assert.equal(await button('1 条新回复').count(), 0);
    await earlier.click();
    await turns.nth(99).waitFor();
    await turns.nth(21).evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await button('回到底部').waitFor();
    await frames();
    const olderOffset = await offset(21);
    await choose(b);
    await turns.first().waitFor({ state: 'detached' });
    const beforeResume = reads.length;
    await choose(a);
    await button('接着读').waitFor();
    assert.equal(reads.length, beforeResume + 1, 'no automatic backfill');
    failResume = true;
    await button('接着读').click();
    await button('重试接着读').waitFor();
    assert.equal(await turns.count(), 50);
    await button('重试接着读').click();
    await turns.nth(99).waitFor();
    await frames();
    const resumeDelta = (await offset(21)) - olderOffset;
    assert.ok(Math.abs(resumeDelta) < 2, 'lost previous page position: ' + resumeDelta);
    assert.equal(await compose.inputValue(), '未发草稿');
    assert.ok(await button('回到底部').isVisible());
    assert.equal(await button('1 条新回复').count(), 0);
    assert.deepEqual(reads.slice(-3), [null, history[62].seq, history[62].seq]);
    assert.deepEqual(errors, []);
    assert.deepEqual(writes, []);
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
    );
    results.push({
      width,
      reads,
      delta,
      returnDelta,
      resumeDelta,
      distinct: history.length,
      errors,
      writes,
    });
    console.log('PASS', width, delta);
  } catch (error) {
    console.error(width, reads, errors, writes);
    await page.screenshot({ path: join(output, width + '-failed.png') }).catch(() => {});
    throw error;
  } finally {
    hold.resolve();
    away.resolve();
    await context.unrouteAll({ behavior: 'wait' });
    await context.close();
  }
}
let browser;
try {
  browser = await (await loadChromium()).launch({ executablePath: chromePath });
  for (const [width, height] of [
    [320, 568],
    [390, 844],
    [1360, 900],
  ])
    await verify(browser, width, height);
  await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2));
} finally {
  await browser?.close();
  await app.close();
}

// Local synthetic delivery responses, with no real messages or model calls.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const output = resolve(process.argv[3] || join(tmpdir(), 'astral-pa-outbox'));
await mkdir(output, { recursive: true });
const app = await startOfflineApp({
  repoRoot,
  distDir: resolve(process.argv[2] || 'dist'),
  tag: 'pa-outbox',
});
const results = [];
async function verify(browser, width, height, scenario) {
  const phone = width < 700;
  const context = await browser.newContext({
    viewport: { width, height },
    isMobile: phone,
    hasTouch: phone,
    reducedMotion: 'reduce',
  });
  await signInContext(context, { ...app, theme: phone ? 'dark' : 'light' });
  const page = await context.newPage();
  page.setDefaultTimeout(6500);
  const errors = [],
    posts = [],
    queries = [];
  const nativeId = randomUUID();
  const entry = {
    id: randomUUID(),
    title: '合成验收',
    active: { nativeId, origin: 'server', runtime: { backend: 'pi', projectId: null } },
  };
  const first = '请查看合成记录甲',
    second = '接着查看合成记录乙',
    fresh = '这份新稿不发送';
  page.on('pageerror', (e) => errors.push(e.message));
  await context.route('**/*', async (route) => {
    const req = route.request(),
      url = new URL(req.url()),
      path = url.pathname;
    if (url.origin !== app.server) {
      errors.push('external');
      return route.abort();
    }
    const json = (json, status = 200) => route.fulfill({ json, status });
    if (path === '/api/assistant/conversations') return json({ conversations: [entry] });
    if (path === '/api/pi/conversations/' + nativeId) {
      const turns =
        scenario !== 'retry' && posts.length
          ? [
              {
                seq: 15,
                id: posts[0].id,
                input: first,
                output: '回执先到历史甲',
                createdAt: new Date().toISOString(),
              },
            ]
          : [];
      return json({ turns });
    }
    if (path === '/api/pi/submissions') {
      const data = req.postDataJSON();
      posts.push(data);
      if (posts.length === 1) return json({ error: '合成投递回执中断' }, 503);
      return json(
        {
          task: {
            ...data,
            status: 'done',
            revision: 1,
            output: data.input === first ? '甲已收到' : '乙已收到',
            attachmentFiles: [],
            timeline: [],
            tools: [],
            thinking: '',
            createdAt: new Date().toISOString(),
          },
        },
        202,
      );
    }
    if (
      path.startsWith('/api/pi/tasks/') &&
      path !== '/api/pi/tasks/updates' &&
      path.endsWith(posts[0]?.id)
    ) {
      queries.push(path.split('/').at(-1));
      return json({ error: '未检索到回执' }, 404);
    }
    return route.continue();
  });
  const root = page.locator('.pa-conversation');
  const button = (name) => root.getByRole('button', { name, exact: true });
  const input = root.getByRole('textbox', { name: '给 Personal Agent 写消息' });
  const nav = page.locator(phone ? '.mobile-bottom-nav' : 'aside.sidebar');
  const send = async (text) => {
    await input.fill(text);
    await button('发送消息').click();
  };
  const lookup = button('核对发送结果');
  try {
    await page.goto(app.server);
    await button('偏好设置').click();
    await root.getByRole('combobox', { name: '持续对话' }).selectOption(entry.id);
    await page.keyboard.press('Escape');
    await send(first);
    await lookup.waitFor();
    if (scenario !== 'alone') {
      await send(second);
      await root.getByText('等待前一条消息核对送达').waitFor();
      await input.fill(fresh);
    }
    if (scenario === 'retry') {
      for (let i = 0; i < 2; i++) {
        const checked = page.waitForResponse((r) =>
          r.url().endsWith('/api/pi/tasks/' + posts[0].id),
        );
        await lookup.click();
        assert.equal((await checked).status(), 404);
        await root.getByText(/服务器暂无此请求的确认/).waitFor();
      }
      assert.deepEqual(queries, [posts[0].id, posts[0].id]);
      assert.equal(posts.length, 1);
      await page.screenshot({ path: join(output, width + '-queue.png') });
      await button('原编号重试').click();
      await root.getByText('甲已收到').waitFor();
    } else {
      await nav.getByRole('button', { name: /^工作台/ }).click();
      await root.waitFor({ state: 'detached' });
      await nav.getByRole('button', { name: /^星屿(?:，|$)/ }).click();
      await root.getByText('回执先到历史甲').waitFor();
      await lookup.waitFor({ state: 'detached' });
      assert.deepEqual(queries, []);
    }
    if (scenario !== 'alone') await root.getByText('乙已收到').waitFor();
    const expected =
      scenario === 'retry'
        ? [first, first, second]
        : scenario === 'alone'
          ? [first]
          : [first, second];
    assert.deepEqual(
      posts.map((p) => p.input),
      expected,
    );
    if (scenario === 'retry') assert.deepEqual(posts[1], posts[0]);
    assert.equal(new Set(posts.map((p) => p.id)).size, scenario === 'alone' ? 1 : 2);
    assert(posts.every((p) => p.conversationId === nativeId));
    assert.equal(await root.getByText(first, { exact: true }).count(), 1);
    assert.equal(await input.inputValue(), scenario === 'alone' ? '' : fresh);
    assert.equal(await lookup.count(), 0);
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
      false,
    );
    assert.deepEqual(errors, []);
    await page.screenshot({ path: join(output, width + '-' + scenario + '.png') });
    results.push({
      width,
      scenario,
      queries: queries.length,
      sequence: posts.map((p) => (p.id === posts[0].id ? 'A' : 'B')),
      errors,
    });
    console.log('PASS', width, scenario);
  } catch (e) {
    console.error(width, scenario, posts.length, queries.length, errors);
    await page.screenshot({ path: join(output, width + '-failure.png') }).catch(() => {});
    throw e;
  } finally {
    await context.close();
  }
}
let browser;
try {
  browser = await (await loadChromium()).launch({ executablePath: chromePath });
  for (const [width, height] of [
    [320, 568],
    [1024, 640],
  ])
    for (const mode of ['retry', 'history', 'alone']) await verify(browser, width, height, mode);
  await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2));
} finally {
  await browser?.close();
  await app.close();
}

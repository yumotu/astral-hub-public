// Local synthetic delivery responses, with no real messages or model calls.
import { openPaSettings } from './pa-controls.mjs';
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
  // Stable labels for distinct submission IDs; retries keep the same letter.
  const record = () => {
    const ids = [...new Set(posts.map((post) => post.id))];
    results.push({
      width,
      scenario,
      sequence: posts.map((post) => String.fromCharCode(65 + ids.indexOf(post.id))),
      queries: queries.length,
      errors,
    });
  };
  const nativeId = randomUUID();
  const entry = { id: 'pa:' + nativeId };
  const overlap = scenario.startsWith('overlap-');
  const handoff = scenario.startsWith('pa-hold-') || scenario === 'pa-take';
  const reload = scenario === 'pa-hold-reload';
  const identity = scenario.startsWith('identity-');
  const delayed = Promise.withResolvers();
  const opened = Promise.withResolvers();
  const conversation = {
    id: nativeId,
    title: '合成验收',
    backend: 'pa',
    count: 0,
    updatedAt: new Date().toISOString(),
  };
  const first = '请查看合成记录甲',
    second = '接着查看合成记录乙',
    fresh = '这份新稿不发送';
  const file = { id: randomUUID(), name: '附件.txt', bytes: 4, source: 'pa' };
  const base = '/api/personal-agent';
  const room = base + '/conversations/' + nativeId;
  const messages = base + '/messages';
  const confirmed = new Map();
  const task = (post, output, seq = 1) => ({
    ...post,
    backend: 'pa',
    seq,
    revision: 2,
    status: 'done',
    output,
    attachmentFiles: post.attachments.map(() => file),
    timeline: [],
    tools: [],
    thinking: '',
    createdAt: conversation.updatedAt,
  });
  let reads = 0,
    fileReads = 0,
    uploadCount = 0;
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
    if (path === '/api/assistant/conversations' && req.method() === 'GET')
      return json({ conversations: [] });
    if (path === base + '/conversations' && req.method() === 'GET')
      return json({ configured: true, conversations: [conversation] });
    if (path === room + '/files' && req.method() === 'POST') {
      uploadCount++;
      assert.equal(req.postDataBuffer().toString(), 'demo');
      return json({ file }, 201);
    }
    if (path === room + '/files/' + file.id && req.method() === 'GET') {
      fileReads++;
      if (scenario === 'pa-hold-retry' && fileReads === 1)
        return json({ error: '合成附件暂不可读' }, 503);
      if (scenario === 'pa-hold-delay') {
        opened.resolve();
        await delayed.promise;
      }
      return route.fulfill({ body: 'demo', contentType: 'text/plain' });
    }
    if (path === room && req.method() === 'GET') {
      const tasks = [];
      if (
        posts.length &&
        (['history', 'alone', 'pa-history', 'pa-late'].includes(scenario) || identity)
      ) {
        reads++;
        if (scenario === 'pa-history' && reads === 1) return json({ error: '延迟历史' }, 503);
        if (scenario === 'pa-late') {
          opened.resolve();
          await delayed.promise;
        }
        const a = task(posts[0], '回执先到历史甲');
        if (identity && reads === 1) {
          a.output = '不应出现的错配结果';
          if (scenario === 'identity-text') a.input = '不应出现的错配原文';
          if (scenario === 'identity-thinking')
            a.thinkingLevel = a.thinkingLevel === 'high' ? 'off' : 'high';
          if (scenario === 'identity-files') {
            a.attachments = [file.id];
            a.attachmentFiles = [file];
          }
        }
        tasks.push(a);
      }
      return json({ conversation: { ...conversation, count: tasks.length }, tasks });
    }
    if (path === messages && req.method() === 'POST') {
      const data = req.postDataJSON();
      posts.push(data);
      if (scenario === 'pa-errors') {
        if (posts.length === 1) {
          opened.resolve();
          await delayed.promise;
        }
        return json({ error: '合成同一错误' }, 422);
      }
      if (scenario === 'mismatch' && posts.length === 1)
        return json({ task: { ...task(data, '无关回执正文'), id: randomUUID() } }, 202);
      if (posts.length === 1) return json({ error: '合成投递回执中断' }, 503);
      const answer = task(
        data,
        data.input === first ? '甲已收到' : '乙已收到',
        data.input === first ? 1 : 2,
      );
      confirmed.set(data.id, answer);
      return json({ task: answer }, 202);
    }
    if (path.startsWith(messages + '/') && req.method() === 'GET') {
      const id = path.split('/').at(-1);
      if (url.searchParams.has('after')) {
        const known = confirmed.get(id);
        if (!known) {
          errors.push('polled unconfirmed message');
          return json({ error: '未确认' }, 404);
        }
        return json({ task: known });
      }
      queries.push(id);
      if (overlap || scenario === 'mismatch' || (handoff && (!reload || queries.length > 1))) {
        const index = queries.length;
        if (overlap) {
          await (index === 1 ? opened : delayed).promise;
          if (index === 1) return json({ error: '暂未找到' }, 404);
        }
        const matched = task(posts[0], '已核实甲');
        if (scenario === 'mismatch' && index === 1)
          return json({ task: { ...matched, input: '无关回执原文', output: '无关回执正文' } });
        confirmed.set(matched.id, matched);
        return json({ task: matched });
      }
      return json({ error: '未检索到回执' }, 404);
    }
    if (req.method() !== 'GET' && /^\/api\/(personal-agent|assistant|superagent|pi)\//.test(path)) {
      errors.push(path);
      return json({ error: '不允许其他写入' }, 409);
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
    await openPaSettings(root);
    await root.getByRole('combobox', { name: '目标话题' }).selectOption(entry.id);
    await page.keyboard.press('Escape');
    const stream = root.locator('.pa-stream');
    const pickFile = () =>
      root.locator('input[type=file]').setInputFiles({
        name: file.name,
        mimeType: 'text/plain',
        buffer: Buffer.from('demo'),
      });
    const leave = async () => {
      await nav.getByRole('button', { name: /^工作台/ }).click();
      await root.waitFor({ state: 'detached' });
    };
    const back = async () => {
      await nav.getByRole('button', { name: /^星屿(?:，|$)/ }).click();
      await root.waitFor();
    };
    if (handoff || scenario === 'pa-errors' || scenario === 'pa-late') {
      if (scenario === 'pa-errors') {
        await pickFile();
        await send(first);
        await stream.getByText('等待回执', { exact: true }).waitFor();
        await stream.getByText(first, { exact: true }).waitFor();
        await stream.getByText(file.name).first().waitFor();
        await send(second);
        await stream.getByText('排队中', { exact: true }).waitFor();
        assert.equal(posts.length, 1);
        assert.deepEqual(posts[0].attachments, [file.id]);
        await page.screenshot({ path: join(output, width + '-pa-sending.png') });
        delayed.resolve();
        const failed = root.locator('.pa-pending-turn');
        await failed.nth(1).getByText('合成同一错误').waitFor();
        assert.equal(await failed.getByText('合成同一错误').count(), 2);
        assert.ok((await failed.first().innerText()).includes(first));
        assert.ok((await failed.nth(1).innerText()).includes(second));
        await failed.nth(1).getByRole('button', { name: '重试发送' }).click();
        await page.waitForFunction(
          (count) => document.querySelectorAll('.pa-pending-turn').length === count,
          2,
        );
        await failed.nth(1).getByText('合成同一错误').waitFor();
        assert.deepEqual(
          posts.map((p) => p.input),
          [first, second, second],
        );
        assert.deepEqual(posts[1], posts[2]);
        await failed.nth(1).getByRole('button', { name: '取回到输入框' }).click();
        assert.equal(await input.inputValue(), second);
        assert.equal(await failed.count(), 1);
        await button('发送消息').click();
        await failed.nth(1).getByText('合成同一错误').waitFor();
        assert.equal(posts[3].input, second);
        assert.notEqual(posts[3].id, posts[1].id);
      } else {
        await send(first);
        await lookup.waitFor();
        if (handoff) await pickFile();
        await send(second);
        await stream.getByText('等待前一条消息核对送达').waitFor();
        if (scenario === 'pa-late') {
          await leave();
          await back();
          await stream.getByText('等待前一条消息核对送达').waitFor();
          await Promise.race([opened.promise, page.waitForTimeout(2500)]);
          assert.equal(reads, 1);
          await leave();
          delayed.resolve();
          await page.waitForTimeout(150);
          assert.deepEqual(queries, []);
        } else {
          const take = button('取回正文和附件');
          const existing = ['pa-take', 'pa-hold-existing'].includes(scenario) ? fresh : '';
          if (reload) {
            await page.reload();
            await root
              .getByText(/服务器暂无此请求的确认/)
              .first()
              .waitFor();
            await stream.getByText('已暂停，不会自动发送').waitFor();
            assert.deepEqual(queries, [posts[0].id]);
          }
          if (existing) await input.fill(existing);
          if (scenario === 'pa-hold-existing') {
            await leave();
            await back();
            await stream.getByText('等待前一条消息核对送达').waitFor();
            assert.equal(await input.inputValue(), fresh);
          }
          await take.click();
          if (scenario === 'pa-hold-delay' || scenario === 'pa-hold-retry') {
            await stream.getByText('已暂停，不会自动发送').waitFor();
            if (scenario === 'pa-hold-retry') await root.getByText('合成附件暂不可读').waitFor();
            else await Promise.race([opened.promise, page.waitForTimeout(2500)]);
            assert.equal(fileReads, 1);
            await page.screenshot({ path: join(output, width + '-' + scenario + '-held.png') });
            await lookup.click();
            await stream.getByText('已核实甲').waitFor();
            assert.equal(posts.length, 1);
            await stream.getByText('已暂停，不会自动发送').waitFor();
            delayed.resolve();
            if (scenario === 'pa-hold-retry') await take.click();
          }
          await root.locator('.pa-attachments').getByText(file.name).waitFor();
          await take.waitFor({ state: 'detached' });
          assert.equal(await input.inputValue(), [second, existing].filter(Boolean).join('\n\n'));
          assert.equal(uploadCount, 1);
          assert.equal(fileReads, scenario === 'pa-hold-retry' ? 2 : 1);
          if (['pa-hold-now', 'pa-hold-existing'].includes(scenario)) {
            await lookup.click();
            await stream.getByText('已核实甲').waitFor();
            assert.equal(await input.inputValue(), [second, existing].filter(Boolean).join('\n\n'));
          }
          assert.deepEqual(queries, scenario === 'pa-take' ? [] : [posts[0].id]);
        }
        assert.deepEqual(
          posts.map((p) => p.input),
          [first],
        );
      }
      assert(posts.every((p) => p.conversationId === nativeId));
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
        false,
      );
      assert.deepEqual(errors, []);
      await page.screenshot({ path: join(output, width + '-' + scenario + '.png') });
      record();
      console.log('PASS', width, scenario);
      return;
    }
    await send(first);
    await lookup.waitFor();
    if (scenario !== 'alone') {
      await send(second);
      await root.getByText('等待前一条消息核对送达').waitFor();
      await input.fill(fresh);
    }
    if (scenario === 'take') {
      await button('取回到输入框').click();
      assert.equal(await input.inputValue(), second + '\n\n' + fresh);
      await button('原编号重试').click();
      await root.getByText('甲已收到').waitFor();
      assert.deepEqual(posts, [posts[0], posts[0]]);
      assert.deepEqual(queries, []);
      assert.deepEqual(errors, []);
      assert.equal(await input.inputValue(), second + '\n\n' + fresh);
      await page.screenshot({ path: join(output, width + '-take.png') });
      record();
      console.log('PASS', width, scenario);
      return;
    }
    if (overlap) {
      const same = (r) => r.url().endsWith(messages + '/' + posts[0].id);
      for (let i = 0; i < 2; i++) {
        const started = page.waitForRequest(same);
        await lookup.click();
        await started;
      }
      const missing = page.waitForResponse((r) => same(r) && r.status() === 404);
      if (scenario === 'overlap-missing-first') {
        opened.resolve();
        await root.getByText(/服务器暂无此请求的确认/).waitFor();
        assert.equal(posts.length, 1);
      }
      delayed.resolve();
      await root.getByText('已核实甲').waitFor();
      await root.getByText('乙已收到').waitFor();
      opened.resolve();
      await missing;
      assert.deepEqual(queries, [posts[0].id, posts[0].id]);
      assert.equal(await root.getByText(/服务器暂无此请求的确认/).count(), 0);
    } else if (scenario === 'mismatch') {
      await root.getByText(/星屿回执与当前对话不符/).waitFor();
      const checked = page.waitForResponse((r) => r.url().endsWith(messages + '/' + posts[0].id));
      await lookup.click();
      assert.equal((await checked).status(), 200);
      await page.waitForTimeout(100);
      assert.equal(posts.length, 1);
      assert.equal(await root.getByText('无关回执正文').count(), 0);
      await root.getByText('等待前一条消息核对送达').waitFor();
      await page.screenshot({ path: join(output, width + '-mismatch-held.png') });
      await lookup.click();
      await root.getByText('已核实甲').waitFor();
      assert.deepEqual(queries, [posts[0].id, posts[0].id]);
    } else if (scenario === 'retry') {
      for (let i = 0; i < 2; i++) {
        const checked = page.waitForResponse((r) => r.url().endsWith(messages + '/' + posts[0].id));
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
      await leave();
      await back();
      if (identity || scenario === 'pa-history') {
        await button('重试读取对话').waitFor();
        assert.equal(posts.length, 1);
        await lookup.waitFor();
        await stream.getByText('等待前一条消息核对送达').waitFor();
        assert.doesNotMatch(await root.innerText(), /不应出现/);
        assert.equal(await input.inputValue(), fresh);
        await page.screenshot({ path: join(output, width + '-' + scenario + '-protected.png') });
        await button('重试读取对话').click();
      }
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
    record();
    console.log('PASS', width, scenario);
  } catch (e) {
    console.error(width, scenario, posts.length, queries.length, errors);
    console.error((await root.innerText({ timeout: 500 }).catch(() => '')).slice(-450));
    await page.screenshot({ path: join(output, width + '-failure.png') }).catch(() => {});
    throw e;
  } finally {
    opened.resolve();
    delayed.resolve();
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
    for (const mode of [
      'identity-text',
      'identity-thinking',
      'identity-files',
      'pa-hold-reload',
      'overlap-missing-first',
      'overlap-success-first',
      'mismatch',
      'pa-hold-now',
      'pa-hold-delay',
      'pa-hold-retry',
      'pa-hold-existing',
      'take',
      'pa-take',
      'pa-history',
      'pa-errors',
      'pa-late',
      'retry',
      'history',
      'alone',
    ])
      await verify(browser, width, height, mode);
  await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2));
} finally {
  await browser?.close();
  await app.close();
}

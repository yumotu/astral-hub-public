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
  const entry = {
    id: randomUUID(),
    title: '合成验收',
    active: { nativeId, origin: 'server', runtime: { backend: 'pi', projectId: null } },
  };
  const full = scenario.startsWith('pi-');
  const overlap = scenario.startsWith('overlap-');
  const handoff = scenario.startsWith('pi-hold-');
  const reload = scenario === 'pi-hold-reload';
  let failHistory = scenario === 'pi-hold-retry';
  const delayed = Promise.withResolvers();
  const opened = Promise.withResolvers();
  const conversation = {
    id: nativeId,
    title: entry.title,
    projectId: null,
    access: 'read',
    updatedAt: new Date().toISOString(),
  };
  let inPi = false;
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
    if (path === '/api/assistant/conversations')
      return json({
        conversations: [{ ...entry, updatedAt: conversation.updatedAt, segments: [entry.active] }],
      });
    if (full && path === '/api/pi/status')
      return json({ available: true, model: '合成', nativeSessions: true });
    if (full && path === '/api/pi/conversations') return json({ conversations: [conversation] });
    if (full && path === '/api/pi/tasks') return json({ tasks: [], cursor: 1 });
    if (full && path === '/api/pi/conversations/' + nativeId + '/files')
      return json({ file: { id: randomUUID(), name: '附件.txt', bytes: 4, mime: 'text/plain' } });
    if (path === '/api/pi/conversations/' + nativeId) {
      if (inPi && failHistory) return json({ error: '合成历史故障' }, 503);
      if (inPi && (scenario === 'pi-late' || scenario === 'pi-hold-delay')) {
        opened.resolve();
        await delayed.promise;
      }
      const turns =
        !overlap &&
        !['retry', 'take', 'pi-take', 'mismatch'].includes(scenario) &&
        posts.length &&
        (!full || (inPi && scenario !== 'pi-errors'))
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
      return json({ turns, conversation });
    }
    if (path === '/api/pi/submissions') {
      const data = req.postDataJSON();
      posts.push(data);
      if (scenario === 'pi-errors') {
        if (posts.length === 1) {
          opened.resolve();
          await delayed.promise;
        }
        return json({ error: '合成同一错误' }, 422);
      }
      if (scenario === 'mismatch' && posts.length === 1)
        return json(
          { task: { ...data, id: randomUUID(), output: '无关回执正文', status: 'done' } },
          202,
        );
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
      (path.endsWith(posts[0]?.id) || (reload && /^\/api\/pi\/tasks\/[a-f0-9-]{36}$/.test(path)))
    ) {
      queries.push(path.split('/').at(-1));
      if (overlap || scenario === 'mismatch') {
        const index = queries.length;
        if (overlap) {
          await (index === 1 ? opened : delayed).promise;
          if (index === 1) return json({ error: '暂未找到' }, 404);
        }
        const task = {
          ...posts[0],
          status: 'done',
          output: '已核实甲',
          revision: 1,
          attachmentFiles: [],
          timeline: [],
          tools: [],
          thinking: '',
          createdAt: new Date().toISOString(),
        };
        return json({
          task:
            index === 1 ? { ...task, conversationId: randomUUID(), output: '无关回执正文' } : task,
        });
      }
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
    await openPaSettings(root);
    await root.getByRole('combobox', { name: '目标话题' }).selectOption(entry.id);
    await page.keyboard.press('Escape');
    if (full) {
      const panel = page.locator('.server-chat-panel');
      const delivery = panel.getByRole('region', { name: '消息投递' });
      const field = panel.locator('.assistant-composer textarea');
      const existing = scenario === 'pi-hold-existing' ? '完整对话里未发的新稿' : '';
      if (existing) {
        await openPaSettings(root);
        await button('打开完整对话').click();
        await field.fill(existing);
        await nav.getByRole('button', { name: /^星屿(?:，|$)/ }).click();
        await root.waitFor();
      }
      const sendPi = async (text) => {
        await panel.locator('.assistant-composer textarea').fill(text);
        await panel.getByRole('button', { name: '发送给 Pi' }).click();
      };
      if (scenario !== 'pi-errors') {
        await send(first);
        await lookup.waitFor();
        if (scenario === 'pi-late') {
          await send(second);
          await root.getByText('等待前一条消息核对送达').waitFor();
        }
      }
      if (handoff) {
        await root.locator('input[type=file]').setInputFiles({
          name: '附件.txt',
          mimeType: 'text/plain',
          buffer: Buffer.from('demo'),
        });
        await send(second);
        await root.getByText('等待前一条消息核对送达').waitFor();
        if (reload) {
          await page.reload();
          await openPaSettings(root);
          await root.getByRole('combobox', { name: '目标话题' }).selectOption(entry.id);
          await page.keyboard.press('Escape');
          await root
            .getByText(/服务器暂无此请求的确认/)
            .first()
            .waitFor();
          await root.getByText('已暂停，不会自动发送').waitFor();
          assert.deepEqual(queries, [posts[0].id]);
        }
        inPi = true;
        await button(reload ? '到完整对话取回' : '暂停并到完整对话取回').click();
      } else {
        await openPaSettings(root);
        inPi = true;
        await button('打开完整对话').click();
      }
      await panel.waitFor();
      if (handoff) {
        await delivery.getByText('已暂停，不会自动发送').waitFor();
        if (failHistory) {
          const retry = panel.getByRole('button', { name: '重试读取历史' });
          await retry.waitFor();
          assert.equal(posts.length, 1);
          failHistory = false;
          await retry.click();
        }
        if (scenario === 'pi-hold-delay') {
          await delivery.getByText(/消息送达结果待核对/).waitFor();
          assert.equal(posts.length, 1);
          delayed.resolve();
        }
        await panel.getByText('回执先到历史甲').waitFor();
        await delivery.getByText(/消息送达结果待核对/).waitFor({ state: 'detached' });
        await delivery.getByText('已暂停，不会自动发送').waitFor();
        assert.equal(await field.inputValue(), existing);
        await page.screenshot({ path: join(output, width + '-' + scenario + '-held.png') });
        await delivery.getByRole('button', { name: '取回到输入框' }).click();
        await panel.getByRole('button', { name: '预览 附件.txt' }).waitFor();
        await delivery.waitFor({ state: 'detached' });
        if (reload) assert.deepEqual(queries, [posts[0].id]);
        assert.equal(await field.inputValue(), [second, existing].filter(Boolean).join('\n\n'));
        assert.deepEqual(
          posts.map((p) => p.input),
          [first],
        );
      } else if (scenario === 'pi-history') {
        await panel.getByText('回执先到历史甲').waitFor();
        await delivery.waitFor({ state: 'detached' });
        await sendPi(second);
        await delivery.getByText('已送达，等待任务同步').waitFor();
        assert.equal(await panel.locator('[data-message-id="' + posts[0].id + '"]').count(), 1);
        assert.deepEqual(
          posts.map((p) => p.input),
          [first, second],
        );
      } else if (scenario === 'pi-take') {
        const field = panel.locator('.assistant-composer textarea');
        await delivery.getByText(/消息送达结果待核对/).waitFor();
        const attach = panel.locator('input[type=file][aria-label="选择聊天附件"]');
        await attach.setInputFiles({
          name: '附件.txt',
          mimeType: 'text/plain',
          buffer: Buffer.from('demo'),
        });
        const file = panel.getByRole('button', { name: '预览 附件.txt' });
        await file.waitFor();
        await sendPi(second);
        await file.waitFor({ state: 'detached' });
        await delivery.getByText('等待前一条消息核对送达').waitFor();
        await field.fill(fresh);
        await delivery.getByRole('button', { name: '取回到输入框' }).click();
        await file.waitFor();
        assert.equal(await field.inputValue(), second + '\n\n' + fresh);
        assert.equal(await delivery.getByRole('button', { name: '取回到输入框' }).count(), 0);
        assert.equal(posts.length, 1);
        assert.deepEqual(queries, []);
      } else if (scenario === 'pi-late') {
        await Promise.race([opened.promise, page.waitForTimeout(2500)]);
        await delivery.getByText('等待前一条消息核对送达').waitFor();
        await nav.getByRole('button', { name: /^工作台/ }).click();
        await panel.waitFor({ state: 'detached' });
        const answered = page.waitForResponse((r) =>
          r.url().endsWith('/api/pi/conversations/' + nativeId),
        );
        delayed.resolve();
        assert.equal((await answered).status(), 200);
        await page.waitForTimeout(150);
        assert.deepEqual(
          posts.map((p) => p.input),
          [first],
        );
      } else {
        await panel.locator('input[type=file][aria-label="选择聊天附件"]').setInputFiles({
          name: '附件.txt',
          mimeType: 'text/plain',
          buffer: Buffer.from('demo'),
        });
        await panel.getByRole('button', { name: '预览 附件.txt' }).waitFor();
        await sendPi(first);
        await delivery.getByText('发送中', { exact: true }).waitFor();
        await delivery.getByText(/1 个附件.*请查看合成记录甲/).waitFor();
        assert.equal(await panel.locator('.pi-welcome').count(), 0);
        await sendPi(second);
        await delivery.getByText('本地排队').waitFor();
        assert.equal(posts.length, 1);
        await page.screenshot({ path: join(output, width + '-pi-sending.png') });
        delayed.resolve();
        const failed = delivery.locator('details');
        await failed.nth(1).waitFor();
        await failed.first().locator('summary').click();
        await failed.nth(1).locator('summary').click();
        assert.equal(await delivery.getByText('合成同一错误', { exact: true }).count(), 2);
        assert((await failed.first().innerText()).includes(first));
        assert((await failed.nth(1).innerText()).includes(second));
        await failed.nth(1).getByRole('button', { name: '原编号重试' }).click();
        await failed.nth(1).waitFor();
        assert.deepEqual(
          posts.map((p) => p.input),
          [first, second, second],
        );
        assert.deepEqual(posts[1], posts[2]);
        await failed.nth(1).locator('summary').click();
        await failed.nth(1).getByRole('button', { name: '放回输入框' }).click();
        assert.equal(await panel.locator('.assistant-composer textarea').inputValue(), second);
        assert.equal(await failed.count(), 1);
        await sendPi(second);
        await failed.nth(1).waitFor();
        assert.equal(posts[3].input, second);
        assert.notEqual(posts[3].id, posts[1].id);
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
      const same = (r) => r.url().endsWith('/api/pi/tasks/' + posts[0].id);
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
      await root.getByText(/送达回执与当前消息不匹配/).waitFor();
      const checked = page.waitForResponse((r) => r.url().endsWith('/api/pi/tasks/' + posts[0].id));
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
    record();
    console.log('PASS', width, scenario);
  } catch (e) {
    console.error(width, scenario, posts.length, queries.length, errors);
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
      'pi-hold-reload',
      'overlap-missing-first',
      'overlap-success-first',
      'mismatch',
      'pi-hold-now',
      'pi-hold-delay',
      'pi-hold-retry',
      'pi-hold-existing',
      'take',
      'pi-take',
      'pi-history',
      'pi-errors',
      'pi-late',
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

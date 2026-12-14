import assert from 'node:assert/strict';
import { join } from 'node:path';
import { openPaSettings, openPaTool, paProfile } from '../pa-controls.mjs';
import { builtPaths, checkoutDist, openBrowserRun, openSignedInContext, startScenarioApp, writeResults } from '../lib/browser-fixture.mjs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';

// Real app, loopback HTTP + temporary SQLite. Only completion data is synthetic.
async function paChat(args) {
  const { distDir, output: out } = builtPaths(args, 'out/pa-chat');
  await using runBrowser = await openBrowserRun(out);
  const browser = await runBrowser.launch();
  const results = [];
  async function exercise(width, height, theme) {
    const inputs = [],
      posts = [],
      errors = [],
      seen = [];
    await using app = await startScenarioApp({

      distDir,
      tag: 'pachat',
      syntheticCompletion: ({ messages, stream }, signal) => {
        assert.ok(stream);
        const question = messages.at(-1).content;
        inputs.push(question);
        const encoder = new TextEncoder();
        return new Response(
          new ReadableStream({
            start(c) {
              const delta = (content, finish_reason = null) =>
                c.enqueue(
                  encoder.encode(
                    'data: ' +
                      JSON.stringify({ choices: [{ delta: { content }, finish_reason }] }) +
                      '\n\n',
                  ),
                );
              delta('河岸记录');
              const timer = setTimeout(
                () => {
                  if (question === '西岸的桥在哪里') delta('。建议沿河慢走。拐弯处有一座鱼尾桥。');
                  delta(' · 已整理第 ' + inputs.length + ' 次提问', 'stop');
                  c.enqueue(encoder.encode('data: [DONE]\n\n'));
                  c.close();
                },
                question.includes('中止') ? 13000 : 600,
              );
              signal.addEventListener(
                'abort',
                () => {
                  clearTimeout(timer);
                  try {
                    c.close();
                  } catch {}
                },
                { once: true },
              );
            },
          }),
          { headers: { 'Content-Type': 'text/event-stream' } },
        );
      },
    });
    const context = await openSignedInContext(browser, {
      viewport: { width, height },
      hasTouch: width < 600,
      isMobile: width < 600,
      reducedMotion: width === 320 ? 'reduce' : 'no-preference',
    }, { ...app, theme });
    const page = await context.newPage();
    page.setDefaultTimeout(5300);
    const pa = page.locator('.pa-conversation'),
      field = pa.locator('.pa-write textarea'),
      stream = pa.locator('.pa-stream');
    const button = (name, scope = pa) =>
      scope.getByRole('button', { name, exact: typeof name === 'string' });
    const say = async (text) => {
      await field.fill(text);
      await button('发送消息').click();
    };
    async function shot(label) {
      await page.evaluate(() => document.fonts.ready);
      assert.ok(
        await pa.evaluate((root) =>
          [
            document.documentElement,
            root,
            ...root.querySelectorAll('dialog[open],.pa-stream,.pa-header,.pa-dock'),
          ].every((item) => item.scrollWidth <= item.clientWidth + 1),
        ),
        label + ' overflow',
      );
      await page.screenshot({ path: join(out, width + '-' + label + '.png') });
    }
    let drop = false;
    try {
      page.on('pageerror', (error) => errors.push(error.message));
      await page.route('**/*', async (route) => {
        const req = route.request(),
          { origin, pathname } = new URL(req.url());
        if (origin !== app.server) {
          errors.push('external request');
          return route.abort();
        }
        if (pathname.startsWith('/api/') && req.method() === 'POST') {
          posts.push(pathname);
          if (pathname === '/api/personal-agent/messages') {
            seen.push(req.postDataJSON().id);
            if (drop) {
              drop = false;
              const actual = await route.fetch();
              assert.equal(actual.status(), 202);
              return route.fulfill({ status: 503, json: { error: '模拟回执丢失' } });
            }
          }
        }
        return route.continue();
      });
      await page.goto(app.server + '/?demo=full&preview=materials');
      await button('在星屿继续').waitFor();
      assert.equal(await field.count(), 0);
      await button('在星屿继续').click();
      const bridge = pa.getByRole('dialog', { name: '在星屿继续' });
      await button('打开空白对话', bridge).waitFor();
      await shot('bridge');
      await page.keyboard.press('Escape');
      await bridge.waitFor({ state: 'hidden' });
      assert.equal(
        await button('在星屿继续').evaluate((node) => document.activeElement === node),
        true,
      );
      await button('在星屿继续').click();
      await button('选择要引用的原文', bridge).click();
      assert.equal(await bridge.getByRole('checkbox', { checked: true }).count(), 0);
      await bridge.getByRole('checkbox').first().check();
      await shot('quote');
      const last = bridge.locator('.pa-quote-list label').last();
      await last.scrollIntoViewIfNeeded();
      await last.evaluate((el) => el.scrollIntoView({ block: 'end', behavior: 'instant' }));
      const lastBox = await last.boundingBox();
      const bar = await bridge.locator('.pa-quote-actions').boundingBox();
      assert.ok(lastBox.y + lastBox.height <= bar.y, 'last quote flows above the action bar');
      await shot('quote-end');
      await button('带入 1 段原文', bridge).click();
      assert.match(await field.inputValue(), /周末想慢慢走一段/);
      assert.doesNotMatch(await field.inputValue(), /可以沿北岸/);
      assert.equal(await pa.locator('.pa-attachments').count(), 0);
      assert.equal(await stream.locator('[data-turn]').count(), 0);
      for (const mode of ['unconfigured', 'unavailable']) {
        await page.goto(app.server + '/?demo=full&demoDelivery=' + mode);
        await pa
          .getByText(mode === 'unconfigured' ? /尚未配置模型/ : /星屿暂时不可用/)
          .first()
          .waitFor();
        await field.fill('这是一份保留的草稿');
        assert.equal(await button('发送消息').isDisabled(), true);
        await button('重新检查').click();
        assert.equal(await field.inputValue(), '这是一份保留的草稿');
        await button('查看资料').click();
        const panel = pa.getByRole('dialog', { name: '对话资料' });
        await panel.locator('summary').filter({ hasText: '重点备忘' }).waitFor();
        await page.keyboard.press('Escape');
        await panel.waitFor({ state: 'hidden' });
        assert.ok(
          await button('查看资料').evaluate(
            (el) =>
              el === document.activeElement &&
              getComputedStyle(el.parentElement).overflow === 'visible',
          ),
          'focus returns to an unclipped resource shortcut',
        );
        assert.equal(await field.inputValue(), '这是一份保留的草稿');
        await field.blur();
        await shot(mode);
      }
      assert.deepEqual(posts, []);
      await page.goto(app.server);
      await field.waitFor();
      await pa.locator('.pa-write input[type=file]').setInputFiles({
        name: '观察记录.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('河岸合成记录，6点40集合。'),
      });
      await say('整理我的附件');
      await stream
        .getByText(/已整理第 1 次提问/)
        .first()
        .waitFor();
      await shot('first');
      await button('打开对话资料').click();
      const materials = pa.getByRole('dialog', { name: '对话资料' });
      await materials.locator('summary').filter({ hasText: '文件' }).click();
      await materials
        .getByText(/观察记录.txt/)
        .first()
        .waitFor();
      const uploaded = button(/^预览 观察记录.txt，我上传的/, materials);
      await uploaded.click();
      const preview = materials.getByRole('dialog', { name: '观察记录.txt' });
      await preview.getByText(/河岸合成记录，6点40集合/).waitFor();
      await page.keyboard.press('Escape');
      await preview.waitFor({ state: 'detached' });
      const source = button(/^定位原消息，观察记录.txt，我上传的/, materials);
      await source.click();
      await stream.locator('[data-turn] .chat-file-preview:focus').waitFor();
      await shot('source-file');
      await button('回到文件').click();
      await source.waitFor();
      await page.waitForFunction(() => document.activeElement?.classList.contains('pa-file-source'));
      await page.keyboard.press('Escape');
      await materials.waitFor({ state: 'hidden' });
      drop = true;
      await say('第二条，核对后继续');
      await button('核对发送结果').waitFor();
      await pa
        .locator('.pa-write input[type=file]')
        .setInputFiles({ name: '取回.txt', mimeType: 'text/plain', buffer: Buffer.from('未发附件') });
      await say('第三条，应当排队');
      await stream.getByText('等待前一条消息核对送达').waitFor();
      assert.equal(seen.length, 2);
      await shot('queued');
      const primary = await button('核对发送结果').evaluate(
        (el) => getComputedStyle(el).backgroundColor,
      );
      const secondary = await button('原编号重试').evaluate(
        (el) => getComputedStyle(el).backgroundColor,
      );
      assert.notEqual(primary, secondary);
      await button('取回正文和附件').click();
      await pa.locator('.pa-attachments').getByText('取回.txt').waitFor();
      assert.equal(await field.inputValue(), '第三条，应当排队');
      await button('核对发送结果').click();
      await stream
        .getByText(/已整理第 2 次提问/)
        .first()
        .waitFor();
      assert.equal(seen.length, 2);
      await button('发送消息').click();
      await stream
        .getByText(/已整理第 3 次提问/)
        .first()
        .waitFor();
      assert.equal(new Set(seen).size, 3);
      assert.equal(seen.length, 3);
      await say('中止本轮');
      await button('停止对话任务').waitFor();
      await button('停止对话任务').click();
      await stream
        .getByText(/已撤回|已停止/)
        .first()
        .waitFor();
      await page.reload();
      await stream
        .getByText(/已整理第 3 次提问/)
        .first()
        .waitFor();
      assert.equal(await stream.locator('[data-turn]').count(), 4);
      const stopped = stream.locator('[data-turn]').last();
      assert.equal(await button('将回复保存到待整理', stopped).count(), 0);
      assert.equal(await button('复制星屿回复', stopped).count(), 0);
      await say('本次对话纪要');
      await stream
        .getByText(/对话纪要（最近/)
        .first()
        .waitFor();
      assert.equal(inputs.length, 4);
      await shot('minutes');
      for (const prompt of ['西岸的桥在哪里', '沿岸的风景怎么样', '从哪里返程']) {
        const next = inputs.length + 1;
        await say(prompt);
        await stream
          .getByText(new RegExp('已整理第 ' + next + ' 次提问'))
          .first()
          .waitFor();
      }
      await page.reload();
      await stream
        .getByText(/已整理第 7 次提问/)
        .first()
        .waitFor();
      const sent = posts.length;
      await field.fill('这段话还没写完');
      await button('打开对话资料').click();
      await materials.locator('summary').filter({ hasText: '对话纪要' }).click();
      const search = materials.getByRole('searchbox', { name: '查找已加载的纪要' });
      await search.fill('鱼尾桥');
      await button('定位原文 西岸的桥在哪里', materials).click();
      await stream.locator('mark[data-pa-hit]').filter({ hasText: '鱼尾桥' }).waitFor();
      await button('回到查找结果').click();
      await search.waitFor();
      assert.equal(await search.inputValue(), '鱼尾桥');
      await shot('lookup');
      await page.keyboard.press('Escape');
      await materials.waitFor({ state: 'hidden' });
      assert.equal(await field.inputValue(), '这段话还没写完');
      await field.fill('');
      assert.equal(inputs.length, 7);
      assert.equal(posts.length, sent);
      await openPaTool(pa, '切换会话');
      await button(/^新建对话/, pa.getByRole('dialog', { name: '会话', exact: true })).click();
      await field.waitFor();
      assert.equal(await stream.locator('[data-turn]').count(), 0);
      assert.deepEqual(
        posts.filter(
          (path) => path.startsWith('/api/pi/') || path === '/api/assistant/conversations',
        ),
        [],
      );
      assert.deepEqual(errors, []);
      results.push({ width, height, theme, posts, models: inputs.length, lookup: true, errors });
    } catch (error) {
      await page.screenshot({ path: join(out, width + '-failed.png') });
      console.error({
        width,
        posts,
        errors,
        state: (await pa.innerText().catch(() => '')).slice(-520),
      });
      throw error;
    } finally {
      await context.close();

    }
  }
  try {
    for (const args of [
      [390, 844, 'dark'],
      [320, 640, 'light'],
      [1024, 640, 'light'],
      [1360, 850, 'dark'],
    ])
      await exercise(...args);
    console.log('PA Chat', results.length, 'viewports passed');
  } finally {
    await writeResults(out, results);

  }
}

// Retired conversations can be inspected, but never instantiate a sender.
async function paArchive(args) {
  const { distDir, output } = builtPaths(args, join(tmpdir(), 'astral-pa-archive'));
  await using runBrowser = await openBrowserRun(output);
  await using app = await startScenarioApp({
    distDir,
    tag: 'pa-archive',
  });
  const results = [];
  let browser;
  async function verify(width, height) {
    const phone = width < 700;
    const context = await openSignedInContext(browser, {
      viewport: { width, height },
      isMobile: phone,
      hasTouch: phone,
      reducedMotion: 'reduce',
    }, { ...app, theme: phone ? 'light' : 'dark' });
    const now = new Date().toISOString(),
      room = randomUUID(),
      oldId = randomUUID(),
      title = '沿岸观察';
    const native = { id: room, backend: 'pa', title, createdAt: now, updatedAt: now, count: 1 };
    const active = { origin: 'server', nativeId: room, runtime: { backend: 'pi', projectId: null } };
    const legacy = { id: oldId, active, segments: [active], title, updatedAt: now };
    const createRow = (input, status, conversationId = room) => ({
      payload: {
        id: randomUUID(),
        conversationId,
        input,
        attachments: [],
        projectId: null,
        access: 'read',
        mode: 'queue',
        parentId: null,
        thinkingLevel: 'off',
      },
      files: [],
      status,
      retrying: false,
      error: '',
      createdAt: now,
    });
    const old = createRow('核对旧观察笔记', 'unknown');
    const unrelated = createRow('不应显示的另一话题', 'unknown', randomUUID());
    const held = createRow('旧的待发送草稿', 'queued');
    const key = 'astral.outbox:' + JSON.stringify([app.server, app.owner.user.id, 'server']);
    const source = JSON.stringify([old, held, unrelated]);
    await context.addInitScript(
      ({ server, key, source }) => {
        if (location.origin === server) sessionStorage.setItem(key, source);
      },
      { server: app.server, key, source },
    );
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    const root = page.locator('.pa-conversation');
    const button = (name) => root.getByRole('button', { name, exact: true });
    const visible = async (text) => root.getByText(text, { exact: true }).first().waitFor();
    const readStorage = () => page.evaluate((k) => sessionStorage.getItem(k), key);
    const writes = [],
      errors = [],
      lookups = [];
    let release;
    const hold = new Promise((resolve) => (release = resolve));
    page.on('pageerror', (e) => errors.push(e.message));
    const turn = {
      ...old.payload,
      status: 'done',
      createdAt: now,
      revision: 2,
      output: '已核实的旧回复',
      attachmentFiles: [],
      tools: [],
      thinking: '',
    };
    await context.route('**/*', async (route) => {
      const req = route.request(),
        { origin, pathname: path } = new URL(req.url());
      if (origin !== app.server) {
        errors.push('external');
        return route.abort();
      }
      const send = (json, status = 200) => route.fulfill({ json, status });
      if (req.method() !== 'GET' && /^\/api\/(pi|superagent|personal-agent|assistant)\//.test(path)) {
        writes.push(path);
        return send({ error: 'unexpected write' }, 409);
      }
      if (path === '/api/personal-agent/conversations')
        return send({ configured: true, conversations: [native] });
      if (path === '/api/personal-agent/conversations/' + room)
        return send({
          conversation: native,
          tasks: [{ ...turn, backend: 'pa', seq: 1, input: '星屿新消息', output: '仅在新话题可见' }],
        });
      if (path === '/api/assistant/conversations') return send({ conversations: [legacy] });
      if (path === '/api/pi/conversations/' + room) return send({ turns: [] });
      if (path === '/api/superagent/tasks') return send({ tasks: [], runtimes: ['DPH'] });
      // Let the shell read its normal task feed. Only an explicit lookup can ask for a single id.
      if (path === '/api/pi/tasks/updates') return route.continue();
      if (path.startsWith('/api/pi/tasks/')) {
        lookups.push(path);
        if (lookups.length === 1) return send({ task: { ...turn, input: '不应显示的伪回执' } });
        if (lookups.length === 2) {
          await hold;
          return send({ task: { ...turn, output: '已离开的房间' } }).catch(() => {});
        }
        if (lookups.length === 3) return send({ error: 'missing' }, 404);
        return send({ task: turn });
      }
      return route.continue();
    });
    async function select(id) {
      await openPaSettings(root);
      await root.getByRole('combobox', { name: '目标话题' }).selectOption(id);
      await page.keyboard.press('Escape');
    }
    try {
      await page.goto(app.server);
      await select('pa:' + room);
      await visible('仅在新话题可见');
      assert.equal(await root.locator('.pa-pending-turn').count(), 0);
      assert.equal(await readStorage(), source);
      await select(oldId);
      await visible(old.payload.input);
      await visible(held.payload.input);
      assert.deepEqual(lookups, []);
      assert.equal(await root.locator('.pa-pending-turn').count(), 2);
      assert.equal(await button('复制旧消息').count(), 2);
      for (const name of ['原编号重试', '重试发送', '取回到输入框', '发送消息', '停止回复'])
        assert.equal(await button(name).count(), 0, name);
      const lookup = button('核对发送结果');
      await lookup.click();
      await visible('回执与旧消息不符，未确认送达。');
      assert.doesNotMatch(await root.innerText(), /不应显示|仅在新话题可见|已核实的旧回复/);
      await page.screenshot({ path: join(output, width + '-archive.png') });
      await lookup.click();
      await visible('正在核对旧消息…');
      await select('pa:' + room);
      await visible('仅在新话题可见');
      release();
      await select(oldId);
      await lookup.click();
      await visible('暂未查到记录，可稍后再核对。');
      await lookup.click();
      await visible('已核实的旧回复');
      await visible(held.payload.input);
      assert.doesNotMatch(await root.innerText(), /已离开的房间|不应显示|仅在新话题可见/);
      assert.equal(await lookup.count(), 0);
      assert.deepEqual(lookups, Array(4).fill('/api/pi/tasks/' + old.payload.id));
      assert.equal(await readStorage(), source);
      assert.deepEqual(writes, []);
      assert.deepEqual(errors, []);
      results.push({
        width,
        height,
        lookups: lookups.length,
        mutations: writes.length,
        storageIntact: true,
        errors,
      });
      console.log('PASS', width, 'isolated archived receipts');
    } catch (error) {
      console.error((await root.innerText().catch(() => '')).slice(0, 460));
      await page.screenshot({ path: join(output, width + '-failure.png') }).catch(() => {});
      throw error;
    } finally {
      release();
      await context.close();
    }
  }
  try {
    browser = await runBrowser.launch();
    for (const [w, h] of [
      [320, 640],
      [1024, 640],
    ])
      await verify(w, h);
  } finally {


    await writeResults(output, results);
  }
}


async function paConversationHistory(args) {
  const { distDir, output } = builtPaths(args, join(tmpdir(), 'astral-pa-history'));
  await using runBrowser = await openBrowserRun(output);
  await using app = await startScenarioApp({ distDir, tag: 'pa-history' });
  const results = [];

  async function verify(browser, width, height) {
    const context = await openSignedInContext(browser, {
      viewport: { width, height },
      isMobile: width < 700,
      hasTouch: width < 700,
      reducedMotion: 'reduce',
    }, { ...app, theme: width < 700 ? 'dark' : 'light' });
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
  {
    browser = await runBrowser.launch();
    for (const [width, height] of [
      [320, 568],
      [390, 844],
      [1360, 900],
    ])
      await verify(browser, width, height);
    await writeResults(output, results);
  }
}

// Local signed-in shell, synthetic progress and transcripts. No model, mailbox or external services.
async function paAgentcore(args) {
  const { distDir, output } = builtPaths(args, join(tmpdir(), 'astral-pa-agentcore'));
  await using runBrowser = await openBrowserRun(output);
  await using app = await startScenarioApp({
    distDir,
    tag: 'pa-core',
  });
  const results = [];
  let browser;

  async function verify(width, height, theme) {
    const phone = width < 700;
    const context = await openSignedInContext(browser, {
      viewport: { width, height },
      isMobile: phone,
      hasTouch: phone,
      reducedMotion: 'reduce',
    }, { ...app, theme });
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
    browser = await runBrowser.launch();
    for (const args of [
      [320, 640, 'dark'],
      [390, 844, 'light'],
      [1024, 640, 'dark'],
      [1360, 850, 'light'],
    ])
      await verify(...args);
  } finally {


    await writeResults(output, results);
  }
}


async function paUnsentDrafts(args) {
  const { distDir, output } = builtPaths(args, join(tmpdir(), 'astral-pa-unsent'), checkoutDist);
  await using runBrowser = await openBrowserRun(output);
  await using app = await startScenarioApp({
    distDir, tag: 'padrafts',
    syntheticCompletion: () => Response.json({
      choices: [{ finish_reason: 'stop', message: { content: '已收到合成内容' } }],
    }),
  });
  const results = [];

  function recognitionFixture() {
    window.SpeechRecognition = class {
      start() {
        window.finishSpeech = () => {
          this.onresult?.({ results: [{ 0: { transcript: '语音补充' }, isFinal: true }] });
          this.onend?.();
        };
      }
      stop() { this.onend?.(); }
      abort() {}
    };
  }

  async function run(browser, width, height) {
    const phone = width < 768;
    const context = await openSignedInContext(browser, {
      viewport: { width, height }, isMobile: phone, hasTouch: phone, reducedMotion: 'reduce',
    }, { ...app, theme: phone ? 'dark' : 'light' });
    await context.addInitScript(recognitionFixture);
    const page = await context.newPage();
    page.setDefaultTimeout(7500);
    const errors = [];
    const posts = [];
    const createIds = [], createdIds = [], uploaded = [], attachments = [];
    let replayCreate = false;
    const checks = [];
    const conversations = ['甲会话', '乙会话'].map((title) => ({
      id: randomUUID(), title,
      backend: 'pa', count: 0, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    }));
    const delivered = [];
    const computers = ['甲电脑', '乙电脑'].map((deviceName) => ({
      deviceName, projectName: '合成项目', deviceId: randomUUID(), projectId: randomUUID(), online: true,
    }));
    const firstExecutors = Promise.withResolvers();
    let runtimes = ['Pi', 'DPH', 'Remote'];
    let projects = computers;
    const alternate = app.server.replace('127.0.0.1', 'localhost');
    // Deliberately reuse the same ID and baseline in both accounts and both server identities.
    const memory = { id: randomUUID(), key: '合成印象', content: '原始记录', revision: 1, kind: 'inference' };
    let unavailable = false;
    let wrongReceipt = false;
    let listGate, sendGate, delegate, reject = false, archived = false;
    const other = { ...app.owner.user, role: 'user', id: randomUUID(), username: 'second' };
    page.on('pageerror', (error) => errors.push(error.message));
    await context.route('**/*', async (route) => {
      const req = route.request();
      const { origin, pathname } = new URL(req.url());
      if (origin !== app.server && origin !== alternate) {
        errors.push('external origin ' + origin);
        return route.abort();
      }
      const headers = {
        'Access-Control-Allow-Origin': app.server,
        'Access-Control-Allow-Headers': 'Authorization, Content-Type',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      };
      const json = (json, status = 200) => route.fulfill({ json, status, headers });
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      if (pathname === '/api/auth/logout') {
        delivered.length = 0;
        return json({ ok: true });
      }
      if (pathname === '/api/personal-agent/timeline') {
        const now = new Date().toISOString();
        const item = {
          id: memory.id, title: memory.key, kind: 'memory', reason: '工作区切换', occurredAt: now,
          sourceRef: { type: 'memory', id: memory.id }, action: { type: 'open-memory' },
        };
        return json({ asOf: now, items: [item], next: null, sources: { memory: 'ok' } });
      }
      if (pathname === '/api/memory/' + memory.id) {
        if (req.method() !== 'GET') errors.push('unexpected memory write');
        return unavailable ? json({error:'记忆暂不可用'}, 503) : json({memory});
      }
      if (pathname === '/api/auth/login') {
        const username = req.postDataJSON().username;
        return json({ ...app.owner, user: username === 'second' ? other : app.owner.user });
      }
      if (req.method() !== 'GET' &&
          (pathname.startsWith('/api/pi/') || pathname === '/api/assistant/conversations')) {
        errors.push('unexpected legacy write ' + pathname);
        return route.abort();
      }
      const collection = '/api/personal-agent/conversations';
      if (pathname === collection) {
        if (req.method() === 'POST') {
          posts.push('create');
          if (replayCreate) {
            createIds.push(req.postDataJSON().id);
            const response = await route.fetch();
            if (!response.ok()) return route.fulfill({ response });
            const { conversation } = await response.json();
            createdIds.push(conversation.id);
            if (createdIds.length === 1) return json({error: '创建回执中断'}, 503);
            return route.fulfill({ response });
          }
          return json({ error: '合成建会话故障' }, 503);
        }
        if (replayCreate) return route.continue();
        if (listGate) await listGate.promise;
        return json({ configured:true, conversations: archived ? conversations.slice(1) : conversations });
      }
      if (pathname.startsWith(collection + '/') && req.method()==='GET' && !replayCreate) {
        const room = conversations.find(item => pathname === collection + '/' + item.id);
        if (!room) return json({error:'未找到该会话'},404);
        const tasks = delivered.filter(item => item.conversationId === room.id);
        return json({conversation:{...room,count:tasks.length},tasks});
      }
      if (replayCreate && pathname.startsWith(collection + '/') && pathname.endsWith('/files')) {
        if (uploaded.length === 1) {
          uploaded.push(null);
          return json({ error: '第二个附件未传完' }, 503);
        }
        const response = await route.fetch();
        assert.equal(response.status(),201);
        uploaded.push((await response.json()).file.id);
        return route.fulfill({response});
      }
      if (pathname === '/api/personal-agent/messages' && req.method()==='POST') {
        const payload = req.postDataJSON();
        if (replayCreate) {
          attachments.push(payload.attachments);
          return route.continue();
        }
        posts.push(payload.id);
        if (sendGate) await sendGate.promise;
        if (reject) return json({ error: '合成发送失败' }, 422);
        const task = {
          ...payload,backend:'pa', seq:delivered.length+1, status: 'done', revision: 1, output: '已收到合成内容',
          attachmentFiles: [], thinking: '', timeline: [], tools: [], createdAt: new Date().toISOString(),
        };
        delivered.push(task);
        return json({task},202);
      }
      if (pathname === '/api/superagent/tasks' && req.method() === 'GET') {
        await firstExecutors.promise;
        return json({ tasks: [], runtimes, attachmentRuntimes: ['Pi'], computers: projects });
      }
      if (pathname === '/api/superagent/tasks' && req.method() === 'POST') {
        delegate = req.postDataJSON();
        assert.equal(delegate.runtime, 'DPH');
        posts.push(delegate.id);
        if (wrongReceipt)
          return json({ task: { ...delegate, id: randomUUID(), status: 'queued', revision: 1 } }, 201);
        return json({ error: '模拟回执中断' }, 503);
      }
      if (delegate && pathname === '/api/superagent/tasks/' + delegate.id) {
        if (wrongReceipt)
          return json({ task: { ...delegate, id: randomUUID(), status: 'done', report: '另一项任务' } });
        return json({ task: { ...delegate, status: 'done', report: '原委派已完成', revision: 1,
          createdAt: new Date().toISOString() } });
      }
      if (req.method() === 'POST' && /\/(files|authorize|computer\/tasks)$/.test(pathname)) {
        errors.push('unexpected write ' + pathname);
        return route.abort();
      }
      if (origin === alternate) {
        // A distinct loopback server identity with the same synthetic user. Never leave this fixture.
        if (pathname.endsWith('/updates')) {
          await delay(200);
          return json({ notifications: [], events: [], cursor: 0 });
        }
        const response = await route.fetch({ url: req.url().replace(alternate, app.server) })
          .catch(() => null);
        if (!response) return route.abort();
        return route.fulfill({ response, headers: { ...response.headers(), ...headers } });
      }
      return route.continue();
    });
    const root = page.locator('.pa-conversation');
    const nav = page.locator(phone ? '.mobile-bottom-nav' : 'aside.sidebar');
    const button = (parent, name) => parent.getByRole('button', { name, exact: typeof name === 'string' });
    const input = root.getByRole('textbox', { name: '给 Personal Agent 写消息' });
    const send = button(root, '发送消息');
    const select = (name) => root.getByRole('combobox', { name });
    async function preferences(name, value) {
      await openPaSettings(root);
      await select(name).selectOption(value);
      await page.keyboard.press('Escape');
    }
    async function expectText(text) {
      await input.waitFor();
      assert.equal(await input.inputValue(), text);
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    async function leave() {
      await button(nav, /^工作台/).click();
      await input.waitFor({ state: 'detached' });
    }
    async function back() {
      await button(nav, /^星屿(?:，|$)/).click();
      await input.waitFor();
    }
    async function roundTrip(text) {
      const before = posts.length;
      await leave();
      await back();
      await expectText(text);
      assert.equal(posts.length, before);
    }
    const noStorage = async (value) => {
      assert.equal(await page.evaluate((marker) =>
        [localStorage, sessionStorage].some((s) => JSON.stringify(s).includes(marker)), value), false);
    };
    const shot = (stage) => page.screenshot({ path: join(output, stage + '-' + width + '.png') });
    async function inspectMemory(expected, edit) {
      await openPaTool(root, '回忆');
      const timeline = page.getByRole('dialog', { name: '回忆', exact: true });
      await button(timeline, '打开原记录：合成印象').click();
      const detail = page.getByRole('dialog', { name: '合成印象' });
      const field = detail.getByRole('textbox', { name: '记忆内容' });
      if (unavailable) {
        await detail.getByText(/记忆暂不可用/).waitFor();
        assert.equal(await field.count(), 0);
        assert.ok(!(await detail.innerText()).includes(expected));
        unavailable = false;
        await button(detail, '重新读取').click();
      }
      await field.waitFor();
      assert.equal(await field.inputValue(), expected);
      if (edit) {
        await field.fill(edit);
        await noStorage(edit);
      }
      await page.keyboard.press('Escape');
      await detail.waitFor({ state: 'hidden' });
      await page.keyboard.press('Escape');
      await timeline.waitFor({ state: 'hidden' });
    }
    const conversation = (index) => preferences('目标话题', index === null ? '' : 'pa:' + conversations[index].id);
    const mode = (value) => preferences('发送方式', value);
    const runtime = (value) => preferences('执行器', value);
    const computer = (index) => preferences('电脑项目', computers[index].deviceId + ':' + computers[index].projectId);
    async function relogin(username, server = app.server) {
      if (phone) await button(nav, /^更多/).click();
      await page.locator('aside.sidebar .profile').click();
      await button(page, '退出登录').click();
      await page.locator('#account-server').fill(server);
      await page.locator('#account-username').fill(username);
      await page.locator('#account-password').fill('Synthetic-Only-2026');
      await page.locator('#account-password').press('Enter');
      await input.waitFor();
      await expectText('');
    }

    try {
      await page.goto(app.server);
      await expectText('');
      await mode('delegate');
      await input.fill('执行器读取中输入');
      assert(await send.isDisabled());
      firstExecutors.resolve();
      await root.locator('.pa-send:enabled').waitFor();
      await expectText('执行器读取中输入');
      const refreshTargets = async () => {
        const read = page.waitForResponse((response) =>
          response.url().endsWith('/api/superagent/tasks') && response.request().method() === 'GET');
        await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
        await (await read).finished();
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      };
      await openPaSettings(root);
      assert.equal(await select('执行器').inputValue(),'DPH');
      assert.equal(await select('执行器').locator('option[value="Pi"]').count(),0);
      await page.keyboard.press('Escape');
      await input.fill('只委派给 DPH 的草稿');
      runtimes = ['Pi', 'Remote'];
      await refreshTargets();
      await openPaSettings(root);
      await shot('missing-runtime');
      assert.equal(await select('执行器').inputValue(), 'DPH', 'never fall through to the first runtime');
      assert.match(await select('执行器').locator('option:checked').innerText(), /不可用/);
      assert(await send.isDisabled());
      await expectText('只委派给 DPH 的草稿');
      await page.keyboard.press('Escape');
      await input.press('Enter');
      assert.equal(posts.length, 0);
      await runtime('Remote');
      await expectText('');
      await input.fill('尚未选择电脑的草稿');
      runtimes = ['Remote', 'DPH', 'Pi'];
      await refreshTargets();
      await expectText('尚未选择电脑的草稿');
      await runtime('DPH');
      await expectText('只委派给 DPH 的草稿');
      await input.fill('');
      await runtime('Remote');
      await expectText('尚未选择电脑的草稿');
      await input.fill('');
      await runtime('DPH');
      runtimes = ['Pi', 'DPH', 'Remote'];
      checks.push('unavailable executor stays visible and blocked until reselected');
      await input.fill('');
      await mode('conversation');
      const sample = '  只存在内存的草稿\n下一行 https://example.invalid/path  ';
      await input.fill(sample);
      await root.locator('input[type=file]').setInputFiles({
        name: 'temporary-fixture.txt', mimeType: 'text/plain', buffer: Buffer.from('合成文件'),
      });
      await button(root, '移除 temporary-fixture.txt').waitFor();
      await roundTrip(sample);
      assert.equal(await root.locator('.pa-attachments').count(), 0);
      assert(await send.isDisabled(), 'restored text must not silently send without its attachment');
      await button(root, '仅保留正文').click();
      assert(await send.isEnabled());
      await noStorage('只存在内存的草稿');
      await noStorage('temporary-fixture.txt');
      await shot('restored');
      await input.fill('   \n ');
      await roundTrip('');
      assert.equal(await root.locator('[aria-label="快捷句"]').count(), 0);
      await input.fill('梳理今天的安排');
      await roundTrip('梳理今天的安排');
      await input.fill('');
      await button(root, '语音输入').click();
      await page.waitForFunction(() => !!window.finishSpeech);
      await input.fill('键盘继续补充');
      await page.evaluate(() => window.finishSpeech());
      await roundTrip('键盘继续补充 语音补充');
      checks.push('page return, whitespace, manual phrase, voice, no files or storage');

      await input.fill('新对话草稿');
      await conversation(0);
      await expectText('');
      await input.fill('甲私有草稿');
      await conversation(1);
      await expectText('');
      await input.fill('乙私有草稿');
      await conversation(0);
      await expectText('甲私有草稿');
      await leave();
      listGate = Promise.withResolvers();
      await back();
      await expectText('甲私有草稿');
      await input.fill('列表等待期间补充');
      assert(await send.isDisabled());
      listGate.resolve();
      listGate = null;
      await root.locator('.pa-send:enabled').waitFor();
      await expectText('列表等待期间补充');
      archived = true;
      await roundTrip('列表等待期间补充');
      await root.getByText(/原对话不可用/).waitFor();
      assert(await send.isDisabled());
      await openPaSettings(root);
      assert.equal(await select('目标话题').inputValue(), 'pa:' + conversations[0].id);
      assert.match(await select('目标话题').locator('option:checked').innerText(), /不可用/);
      await page.keyboard.press('Escape');
      archived = false;
      await roundTrip('列表等待期间补充');
      await root.locator('.pa-send:enabled').waitFor();
      await mode('delegate');
      await expectText('');
      await input.fill('独立委派草稿');
      await runtime('Remote');
      await expectText('');
      await computer(0);
      await input.fill('甲电脑未发');
      await computer(1);
      await expectText('');
      await computer(0);
      await roundTrip('甲电脑未发');
      // The remounted workspace first requests the old catalogue. Wait for
      // this specific target to become valid before withdrawing it.
      await root.locator('.pa-send:enabled').waitFor();
      projects = computers.slice(1);
      await refreshTargets();
      await root.getByText(/原电脑项目不可用，/).waitFor();
      await openPaSettings(root);
      assert.equal(await select('电脑项目').inputValue(), computers[0].deviceId + ':' + computers[0].projectId);
      assert.match(await select('电脑项目').locator('option:checked').innerText(), /不可用/);
      assert(await send.isDisabled());
      await expectText('甲电脑未发');
      await page.keyboard.press('Escape');
      projects = [...computers].reverse();
      await refreshTargets();
      await root.locator('.pa-send:enabled').waitFor();
      await expectText('甲电脑未发');
      await runtime('DPH');
      await expectText('独立委派草稿');
      await mode('conversation');
      await expectText('列表等待期间补充');
      await conversation(1);
      await expectText('乙私有草稿');
      await conversation(null);
      await expectText('新对话草稿');
      checks.push('delayed list, conversation, delegation, executor and project isolation');

      await input.fill('授权 ３０ 分钟！');
      await roundTrip('');
      await input.fill('撤销授权');
      await conversation(0);
      await conversation(null);
      await expectText('');
      await noStorage('授权 ３０ 分钟');
      await noStorage('撤销授权');
      await root.locator('input[type=file]').setInputFiles({
        name: 'fixture.txt', mimeType: 'text/plain', buffer: Buffer.from('合成'),
      });
      await input.fill('授权本次');
      await root.getByText('授权指令不能附带文件。').waitFor();
      assert(await send.isDisabled());
      await roundTrip('');
      await button(root, '放弃附件').click();
      assert.deepEqual(posts, []);
      await input.fill('建立失败应保留');
      await send.click();
      await root.getByText('合成建会话故障').waitFor();
      await roundTrip('建立失败应保留');
      assert.deepEqual(posts, ['create']);
      checks.push('authorization excluded and failed create retained');

      await conversation(0);
      await input.fill('明确拒绝后保留');
      reject = true;
      await send.click();
      await button(root, '重试发送').waitFor();
      await roundTrip('明确拒绝后保留');
      assert(await send.isDisabled());
      await shot('rejected');
      reject = false;
      await button(root, '重试发送').click();
      await root.getByText('已收到合成内容').first().waitFor();
      await expectText('');
      assert.equal(posts.length, 3);
      assert.equal(posts[1], posts[2], 'retry must use the original submission');
      await input.fill('相同文本');
      sendGate = Promise.withResolvers();
      await send.click();
      await root.getByText('等待回执').waitFor();
      await input.fill('相同文本');
      await root.locator('input[type=file]').setInputFiles({
        name: 'fresh.txt', mimeType: 'text/plain', buffer: Buffer.from('合成文件'),
      });
      await button(root, '移除 fresh.txt').waitFor();
      await leave();
      sendGate.resolve();
      sendGate = null;
      await back();
      await root.getByText('已收到合成内容').nth(1).waitFor();
      await expectText('相同文本');
      await root.getByText(/请重新选择.*1/).waitFor();
      assert.ok(await send.isDisabled());
      await button(root, '仅保留正文').click();
      assert.equal(posts.length, 4);
      await input.fill('');
      await roundTrip('');
      checks.push('rejection, explicit same-id retry, late receipt and identical new edit');

      await mode('delegate');
      await input.fill('回执稍后到达');
      await send.click();
      await root.getByText(/提交结果待核对/).waitFor();
      await roundTrip('回执稍后到达');
      assert(await send.isDisabled());
      await input.fill('修改中的内容');
      await input.fill('回执稍后到达');
      await button(root, '核对原回执').first().click();
      await button(root, '核对原回执').first().waitFor({ state: 'detached' });
      await expectText('回执稍后到达');
      assert.equal(posts.length, 5);
      await input.fill('等待 DPH 任务回执');
      await send.click();
      await root.getByText(/提交结果待核对/).waitFor();
      assert.ok(await button(root, '添加附件').isDisabled());
      await input.fill('新正文 · DPH 不借用旧附件通道');
      await button(root, '核对原回执').first().click();
      await button(root, '核对原回执').first().waitFor({ state: 'detached' });
      await expectText('新正文 · DPH 不借用旧附件通道');
      assert.equal(posts.length, 6);
      checks.push('DPH receipt preserves new input and cannot reuse the legacy file channel');
      wrongReceipt = true;
      await input.fill('本次委派仍需核对');
      await send.click();
      await root.getByText(/提交结果待核对/).waitFor();
      await expectText('本次委派仍需核对');
      assert.ok(await send.isDisabled());
      const reconcile = button(root, '核对原回执').first();
      await reconcile.click();
      await root.getByText(/委派回执与原任务不符/).waitFor();
      await expectText('本次委派仍需核对');
      assert.equal(await root.getByText('另一项任务').count(), 0);
      assert.ok(await send.isDisabled());
      wrongReceipt = false;
      await reconcile.click();
      await reconcile.waitFor({state: 'detached'});
      await expectText('');
      assert.equal(posts.length, 7);
      checks.push('mismatched submission and lookup never discard or retry a pending draft');
      await input.fill('刷新前草稿');
      await page.reload();
      await expectText('');
      await mode('delegate');
      await expectText('');
      await mode('conversation');
      checks.push('unknown delegation never replayed, exact snapshot, reload clears drafts');

      await inspectMemory(memory.content, '未提交的记忆甲');
      await roundTrip('');
      unavailable = true;
      await inspectMemory('未提交的记忆甲');
      await input.fill('退出前的合成草稿');
      await root.locator('input[type=file]').setInputFiles({
        name: 'first-account.txt', mimeType: 'text/plain', buffer: Buffer.from('合成'),
      });
      await noStorage('退出前的合成草稿');
      await relogin('second');
      assert.equal(await root.getByText(/请重新选择/).count(), 0);
      await inspectMemory(memory.content, '另一个工作区的记忆乙');
      await input.fill('另一个账号的合成草稿');
      await relogin(app.owner.user.username);
      await inspectMemory(memory.content);
      checks.push('memory drafts restore after a successful read only and clear on account change');
      await expectText('');
      await conversation(0);
      await expectText('');
      assert.equal(posts.length, 7);
      checks.push('sign out, switch account, original account signs in again');
      await input.fill('服务器甲的草稿');
      await inspectMemory(memory.content, '仅在服务器甲');
      await relogin(app.owner.user.username, alternate);
      await inspectMemory(memory.content, '仅在服务器乙');
      await input.fill('服务器乙的草稿');
      await relogin(app.owner.user.username);
      await inspectMemory(memory.content);
      await conversation(0);
      await expectText('');
      assert.equal(posts.length, 7);
      assert.deepEqual(errors, []);
      checks.push('same synthetic account on two loopback server identities');
      await conversation(null);
      replayCreate = true;
      async function serverConversations() {
        const result = await fetch(app.server + '/api/personal-agent/conversations', {
          headers: { Authorization: 'Bearer ' + app.owner.token },
        });
        assert(result.ok);
        return (await result.json()).conversations.map(item => item.id);
      }
      const before = new Set(await serverConversations());
      const picker = root.locator('input[type=file]');
      const files = ['first.txt', 'second.txt'].map(name => ({
        name, mimeType: 'text/plain', buffer: Buffer.from('合成附件'),
      }));
      await picker.setInputFiles(files);
      await roundTrip('');
      assert(await send.isDisabled());
      await button(root, '放弃附件').click();
      await input.fill('跨页恢复');
      await picker.setInputFiles(files);
      await send.click();
      await root.getByText('创建回执中断').waitFor();
      await roundTrip('跨页恢复');
      assert(await send.isDisabled());
      await picker.setInputFiles(files);
      await send.click();
      await root.getByText('第二个附件未传完').waitFor();
      assert.equal(createIds.length, 2);
      assert.equal(new Set(createIds).size, 1);
      assert.deepEqual(createdIds, createIds);
      const added = (await serverConversations()).filter(id => !before.has(id));
      assert.deepEqual(added, [createIds[0]]);
      await roundTrip('跨页恢复');
      await root.getByText(/请重新选择.*2/).waitFor();
      assert(await send.isDisabled());
      await shot('attachment-recover');
      await picker.setInputFiles(files[0]);
      assert(await send.isDisabled());
      await input.fill('跨页恢复后修改');
      assert(await send.isDisabled());
      assert.deepEqual(attachments, []);
      await picker.setInputFiles(files[1]);
      await send.click();
      await root.getByText('已收到合成内容').first().waitFor();
      assert.equal(uploaded.length, 4);
      assert.deepEqual(attachments, [uploaded.slice(2)]);
      await roundTrip('');
      assert.equal(await root.getByText(/请重新选择/).count(), 0);
      assert.deepEqual(errors, []);
      checks.push('real creation receipt replayed once, reselect all missing attachments before sending');
      results.push({
        width, height, checks, errors, explicitWrites: posts.length,
        recovery: {
          createAttempts: createIds.length, newServerConversations: added.length,
          submissions: attachments.length, filesAttached: attachments[0].length,
        },
      });
      console.log('PASS', width, checks.length);
    } catch (error) {
      console.error(width, checks, errors, 'writes', posts.length);
      await shot('failure').catch(() => {});
      throw error;
    } finally {
      firstExecutors.resolve();
      listGate?.resolve();
      sendGate?.resolve();
      await context.unrouteAll({ behavior: 'wait' });
      await context.close();
    }
  }

  let browser;
  {
    browser = await runBrowser.launch({ headless: true });
    for (const [width, height] of [[320, 568], [390, 844], [1360, 900]])
      await run(browser, width, height);
    await writeResults(output, results);
  }
}

export const scenarios = {
  'pa-chat': paChat,
  'pa-archive': paArchive,
  'pa-conversation-history': paConversationHistory,
  'pa-agentcore': paAgentcore,
  'pa-unsent-drafts': paUnsentDrafts,
};

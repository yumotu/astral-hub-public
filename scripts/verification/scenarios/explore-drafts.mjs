import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { createApp } from '../../../server/index.mjs';
import { learningFixture } from '../../../tests/fixtures/learning.mjs';
import { openBrowserRun, writeResults } from '../lib/browser-fixture.mjs';


async function exploreInsightDraft(args) {
  const output = resolve(args[0] ?? join(tmpdir(), 'astral-insight-draft'));
  await using runBrowser = await openBrowserRun(output);
  const dataDir = await mkdtemp(join(tmpdir(), 'explore-insight-db-'));
  const token = randomUUID();
  const handwritten = '手写结论：先比较两地同一时刻的读数。';
  const fixture = learningFixture();
  const errors = [],
    posts = [],
    checks = [];
  let app,
    browser,
    calls = 0;
  try {
    app = await createApp({
      token,
      dataDir,
      startBriefings: false,
      startFocusRadar: false,
      startInvestmentScheduler: false,
      notifications: { start: false },
      aiConfig: {
        apiKey: 'synthetic',
        model: 'deepseek-flash',
        fetch: async (_, options) => {
          calls++;
          const input = JSON.parse(JSON.parse(options.body).messages[1].content);
          const content = JSON.stringify(
            input.explanation
              ? { questions: fixture.questions }
              : { title: fixture.title, explanation: fixture.explanation },
          );
          return Response.json({
            choices: [{ finish_reason: 'stop', message: { content } }],
            usage: { prompt_tokens: 10, completion_tokens: 8 },
          });
        },
      },
    });
    app.server.listen(0, '127.0.0.1');
    await once(app.server, 'listening');
    const server = 'http://127.0.0.1:' + app.server.address().port;
    async function api(path, body, bearer = owner.token) {
      const response = await fetch(server + '/api/' + path, {
        method: body ? 'POST' : 'GET',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + bearer },
        body: body && JSON.stringify(body),
      });
      assert.ok(response.ok, path + ' ' + response.status);
      return response.json();
    }
    const owner = await api(
      'auth/bootstrap',
      { username: 'insighttest', password: randomUUID(), displayName: '合成读者', adminToken: token },
      token,
    );
    const create = async (title, importText) =>
      (await api('explore/conversations', { relation: 'root', title, importText })).conversation;
    const root = await create('甲地资料', '甲地观测：退潮。');
    const other = await create('乙地资料', '乙地观测：涨潮。');
    const { code } = await api('auth/invitations', {});
    const peer = await api(
      'auth/register',
      { username: 'secondreader', password: randomUUID(), displayName: '合成读者乙', invite: code },
      token,
    );
    const { conversation: peerCard } = await api(
      'explore/conversations',
      { relation: 'root', title: '其他账号资料', importText: '其他账号建议' },
      peer.token,
    );
    // Give the synthetic second account the very same card UUID to rule out accidental sharing.
    assert.equal(
      app.store.db
        .prepare('UPDATE explore_conversations SET id=? WHERE owner=? AND id=?')
        .run(root.id, peer.user.id, peerCard.id).changes,
      1,
    );
    browser = await runBrowser.launch();
    async function open(width) {
      const context = await browser.newContext({
        viewport: { width, height: width === 320 ? 640 : 844 },
        isMobile: width < 600,
        hasTouch: width < 600,
        serviceWorkers: 'block',
        reducedMotion: 'reduce',
      });
      await context.addInitScript(
        ({ server, owner, peer }) => {
          if (location.origin !== server) return;
          const account = location.search === '?peer' ? peer : owner;
          sessionStorage.setItem('astral.account', JSON.stringify({ ...account, server }));
        },
        { server, owner, peer },
      );
      await context.route('**/*', (route) =>
        new URL(route.request().url()).origin === server ? route.continue() : route.abort(),
      );
      const page = await context.newPage();
      page.setDefaultTimeout(6000);
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('request', (req) => {
        const path = new URL(req.url()).pathname;
        if (['/api/memory', '/api/learning/lessons'].includes(path) && req.method() === 'POST')
          posts.push({ path, body: req.postDataJSON() });
        if (path.startsWith('/api/learning/lessons/')) checks.push(path);
      });
      await page.goto(server);
      await page
        .getByRole('navigation')
        .getByRole('button', { name: '探索', exact: true })
        .filter({ visible: true })
        .first()
        .click();
      await page.locator('.explore-card-active').getByRole('heading', { name: root.title }).waitFor();
      const notes = page.getByRole('dialog', { name: '整理与沉淀' });
      const button = (name) => notes.getByRole('button', { name, exact: true });
      const show = async () => {
        await page.getByRole('button', { name: '整理与沉淀', exact: true }).click();
        await notes.waitFor();
      };
      const close = async () => {
        await button('关闭整理与沉淀').click();
        await notes.waitFor({ state: 'hidden' });
      };
      const shot = (name) => page.screenshot({ path: join(output, width + '-' + name + '.png') });
      return {
        page,
        notes,
        button,
        show,
        close,
        shot,
        field: notes.getByLabel('核心洞见'),
        second: notes.getByRole('checkbox', { name: /乙地资料/ }),
        memory: notes.getByLabel('同步到账号记忆'),
        lesson: notes.getByLabel('加入学习复习队列'),
      };
    }

    const layout = async (notes) => {
      const bounds = await notes.evaluate((el) => ({
        width: innerWidth,
        document: document.documentElement.scrollWidth,
        drawer: el.scrollWidth,
        inner: el.clientWidth,
      }));
      assert.ok(
        bounds.drawer <= bounds.inner && bounds.document <= bounds.width,
        JSON.stringify(bounds),
      );
      return bounds;
    };
    const evidence = [];
    for (const width of [320, 390, 1280]) {
      const { page, notes, button, show, close, shot, field, second, memory, lesson } =
        await open(width);
      await show();
      assert.equal(await field.inputValue(), root.importText);
      await field.fill(handwritten);
      await lesson.check();
      await second.check();
      assert.equal(await field.inputValue(), handwritten);
      assert.ok(!(await lesson.isChecked()));
      assert.ok(await button('确认同步').isDisabled());
      await memory.check();
      await page.keyboard.press('Escape');
      await notes.waitFor({ state: 'hidden' });
      await show();
      assert.ok((await second.isChecked()) && (await memory.isChecked()));
      assert.equal(await field.inputValue(), handwritten);
      await field.scrollIntoViewIfNeeded();
      evidence.push({ stage: 'restored', ...(await layout(notes)) });
      await shot('restored');
      await button('清空选择').click();
      assert.equal(await field.inputValue(), handwritten);
      assert.ok((await field.isDisabled()) && (await button('下载 Markdown').isDisabled()));
      await close();
      await show();
      await notes.getByText('请至少选择一张卡片。').waitFor();
      assert.ok((await field.isDisabled()) && (await button('确认同步').isDisabled()));
      await shot('empty');
      await second.check();
      await notes.getByText('查看所选卡片的建议').click();
      assert.equal(await notes.locator('details p').textContent(), other.importText);
      await button('采用建议并替换手写内容').scrollIntoViewIfNeeded();
      await shot('preview');
      evidence.push({ stage: 'suggestion', ...(await layout(notes)) });
      await button('采用建议并替换手写内容').click();
      assert.equal(await field.inputValue(), other.importText);
      await field.fill(handwritten);
      await button('丢弃本次整理').click();
      await button('取消丢弃').click();
      assert.equal(await field.inputValue(), handwritten);
      await button('丢弃本次整理').click();
      await shot('discard');
      await button('确认丢弃').click();
      await notes.waitFor({ state: 'hidden' });
      await show();
      assert.equal(await field.inputValue(), root.importText);
      assert.ok(
        !(await second.isChecked()) && !(await memory.isChecked()) && !(await lesson.isChecked()),
      );
      assert.equal(posts.length + checks.length + calls, 0);
      if (width !== 1280) {
        // A real memory save followed by a failed learning transfer, no model generation.
        await field.fill(handwritten + '视口' + width);
        await memory.check();
        await lesson.check();
        await page.route(
          '**/api/learning/lessons',
          (route) => route.fulfill({ status: 503, json: { error: 'synthetic' } }),
          { times: 1 },
        );
        await button('确认同步').click();
        await notes.getByText(/503/).waitFor();
        await close();
        await show();
        await notes.getByText('记忆已保存').waitFor();
        await notes.getByText(/503/).waitFor();
        await button('重试未确认项').scrollIntoViewIfNeeded();
        evidence.push({ stage: 'mobile-partial', posts: posts.length, ...(await layout(notes)) });
        await shot('partial');
        assert.deepEqual([posts.length, checks.length, calls], [2, 0, 0]);
        posts.length = 0;
        await page.context().close();
        continue;
      }

      await field.fill(handwritten);
      await memory.check();
      await lesson.check();
      await page.route(
        '**/api/learning/lessons',
        (route) => route.fulfill({ status: 503, json: { error: 'synthetic' } }),
        { times: 1 },
      );
      await button('确认同步').click();
      await notes.getByText('记忆已保存').waitFor();
      await notes.getByText(/503/).waitFor();
      await close();
      const switchCard = async (title) => {
        await page
          .locator('.explore-tree')
          .getByRole('button', { name: new RegExp('^' + title) })
          .click();
        await page.locator('.explore-card-active').getByRole('heading', { name: title }).waitFor();
        await show();
      };
      await switchCard(other.title);
      assert.equal(await field.inputValue(), other.importText);
      assert.equal(await notes.getByText('记忆已保存').count(), 0);
      assert.ok(!(await memory.isChecked()) && !(await lesson.isChecked()));
      await field.fill('乙地独立草稿');
      await close();
      await switchCard(root.title);
      assert.equal(await field.inputValue(), handwritten);
      await notes.getByText('记忆已保存').waitFor();
      await notes.getByText(/503/).waitFor();
      await button('重试未确认项').scrollIntoViewIfNeeded();
      await shot('partial');
      await second.check();
      await memory.check();
      await lesson.check();
      assert.equal(await notes.getByText('记忆已保存').count(), 0);
      assert.equal(await notes.getByText(/503/).count(), 0);
      await second.uncheck();
      await memory.check();
      await lesson.check();
      await field.fill(handwritten + '内容变更');
      assert.equal(await notes.getByText('记忆已保存').count(), 0);
      assert.equal(await notes.getByText(/503/).count(), 0);
      await field.fill(' ' + handwritten + ' ');
      await notes.getByText('记忆已保存').waitFor();
      assert.deepEqual([posts.length, checks.length, calls], [2, 0, 0]);
      await button('重试未确认项').click();
      await notes.getByText(/学习已入队/).waitFor();
      assert.equal(posts.length, 3);
      assert.deepEqual(posts[1], posts[2]);
      assert.equal(posts[2].body.topic, handwritten);
      assert.equal(posts[0].body.content, handwritten);
      await close();
      const path = 'learning/lessons/' + posts[2].body.id;
      for (let i = 0; i < 100 && (await api(path)).lesson.status === 'generating'; i++)
        await new Promise((done) => setTimeout(done, 30));
      assert.equal((await api(path)).lesson.status, 'ready');
      await show();
      await notes.getByText(/学习已入队/).waitFor();
      assert.ok(await button('确认同步').isDisabled());
      assert.deepEqual([posts.length, checks.length, calls], [3, 0, 2]);
      await button('刷新生成状态').click();
      await notes.getByText('讲义和练习已生成').waitFor();
      await close();
      await show();
      await notes.getByText('讲义和练习已生成').waitFor();
      await notes.getByText('记忆已保存').waitFor();
      await button('确认同步状态（仅查询学习任务）').scrollIntoViewIfNeeded();
      await shot('ready');
      assert.deepEqual([posts.length, checks.length, calls], [3, 1, 2]);
      await button('确认同步状态（仅查询学习任务）').click();
      await button('确认同步状态（仅查询学习任务）').waitFor();
      assert.deepEqual([posts.length, checks.length, calls], [3, 2, 2]);
      assert.equal(
        (await api('memory')).items.filter((item) => item.content === handwritten).length,
        1,
      );
      assert.equal((await api('learning/lessons')).lessons.length, 1);
      evidence.push({
        stage: 'explicit-only',
        posts: posts.length,
        checks: checks.length,
        modelCalls: calls,
      });
      await field.fill('临时草稿不落盘');
      assert.equal(await button('查看学习卡').count(), 0);
      await close();
      assert.ok(
        await page.evaluate(
          () =>
            ![localStorage, sessionStorage].some((s) => JSON.stringify(s).includes('临时草稿不落盘')),
        ),
      );
      await show();
      await field.fill(handwritten);
      await button('查看学习卡').click();
      await button('继续整理').click();
      assert.equal(await field.inputValue(), handwritten);
      assert.deepEqual([posts.length, checks.length, calls], [3, 2, 2]);
      await button('查看学习卡').click();
      await button('放弃草稿并查看').click();
      const title = page.locator('#learning-lesson-title');
      await title.waitFor();
      assert.equal(await title.innerText(), fixture.title);
      assert.deepEqual(checks.slice(2), ['/api/' + path]);
      assert.deepEqual([posts.length, calls], [3, 2]);
      await shot('direct-lesson');
      evidence.push({ stage: 'direct-lesson', exactReads: 1, extraTransfers: 0, extraModelCalls: 0 });
      await page
        .getByRole('navigation')
        .getByRole('button', { name: /^工作台/ })
        .filter({ visible: true })
        .first()
        .click();
      await page.locator('.explore-page').waitFor({ state: 'hidden' });
      await page
        .getByRole('navigation')
        .getByRole('button', { name: '探索', exact: true })
        .filter({ visible: true })
        .first()
        .click();
      await show();
      assert.equal(await field.inputValue(), root.importText);
      assert.ok(!(await memory.isChecked()) && !(await lesson.isChecked()));

      await field.fill(handwritten);
      await memory.check();
      await lesson.check();
      await page.route(
        '**/api/explore',
        (route) => route.fulfill({ status: 503, json: { error: 'maintenance' } }),
        { times: 1 },
      );
      await button('确认同步').click();
      await notes.getByText(/未能核对卡片/).waitFor();
      await close();
      await show();
      assert.equal(await field.inputValue(), handwritten);
      assert.equal(posts.length, 3);
      await page.route(
        '**/api/memory',
        (route) => route.fulfill({ status: 403, json: { error: 'revoked' } }),
        { times: 1 },
      );
      await button('确认同步').click();
      await notes.waitFor({ state: 'hidden' });
      await page.getByText(/当前账号无权访问/).waitFor();
      assert.ok(await page.getByRole('button', { name: '整理与沉淀', exact: true }).isDisabled());
      assert.equal(posts.length, 4);
      assert.equal(posts.at(-1).path, '/api/memory');
      await shot('denied');
      await page.getByRole('button', { name: '重新加载' }).click();
      await show();
      assert.equal(await field.inputValue(), root.importText);
      assert.ok(!(await lesson.isChecked()));
      await second.check();
      await field.fill(handwritten);
      await lesson.check();
      await close();
      const deleted = await fetch(server + '/api/explore/conversations/' + other.id, {
        method: 'DELETE',
        headers: { Authorization: 'Bearer ' + owner.token },
      });
      assert.ok(deleted.ok);
      await show();
      await button('确认同步').click();
      await notes.waitFor({ state: 'hidden' });
      await page.getByText(/整理涉及的卡片已移除/).waitFor();
      await show();
      assert.equal(await second.count(), 0);
      assert.equal(await field.inputValue(), root.importText);
      assert.ok(!(await lesson.isChecked()));
      await memory.check();
      await api('explore/highlights', { conversationId: root.id, quote: '退潮', sourceOffset: 5 });
      await button('确认同步').click();
      await notes.getByText(/卡片或建议已更新/).waitFor();
      assert.equal(await field.inputValue(), '退潮');
      assert.ok(!(await memory.isChecked()));
      await shot('updated');
      await field.fill(handwritten);
      await lesson.check();
      await page.route('**/api/explore', (route) => route.fulfill({ status: 401, body: '' }), {
        times: 1,
      });
      await button('确认同步').click();
      await notes.waitFor({ state: 'hidden' });
      await page.getByText(/登录已失效/).waitFor();
      assert.ok(await page.getByRole('button', { name: '整理与沉淀', exact: true }).isDisabled());
      await page.getByRole('button', { name: '重新加载' }).click();
      await show();
      assert.equal(await field.inputValue(), '退潮');
      assert.ok(!(await lesson.isChecked()));
      assert.deepEqual([posts.length, checks.length, calls], [4, 3, 2]);
      const switchAccount = async (query, title) => {
        await page.goto(server + query);
        if (!(await page.locator('.explore-page').isVisible()))
          await page
            .getByRole('navigation')
            .getByRole('button', { name: '探索', exact: true })
            .filter({ visible: true })
            .first()
            .click();
        await page.locator('.explore-card-active').getByRole('heading', { name: title }).waitFor();
        await show();
        assert.ok(!(await lesson.isChecked()) && !(await memory.isChecked()));
      };
      await field.fill(handwritten);
      await lesson.check();
      await close();
      await switchAccount('/?peer', peerCard.title);
      assert.equal(await field.inputValue(), peerCard.importText);
      await field.fill('其他账号的手写内容');
      await memory.check();
      await close();
      await switchAccount('/', root.title);
      assert.equal(await field.inputValue(), '退潮');
      assert.deepEqual([posts.length, checks.length, calls], [4, 3, 2]);
      evidence.push({ stage: 'same-card-id', accounts: 2, extraTransfers: 0 });
      evidence.push({
        stage: 'revoked-and-removed',
        blockedMemory: 1,
        newLessons: 0,
        modelCalls: calls,
      });
    }
    assert.deepEqual(errors, []);
    await writeResults(output, evidence, '\n');
    console.log('Explore insight drafts verified on Chrome 320 / 390 / 1280.', output);
  } finally {

    if (app?.server.listening) {
      app.server.closeAllConnections();
      await new Promise((done) => app.server.close(done));
    }
    await rm(dataDir, { recursive: true, force: true });
  }
}

// Real App shell with the in-memory full demo. Playwright fulfills static files locally.
async function exploreQuestionDrafts(args) {
  const output = resolve(args[0] || tmpdir() + '/astral-question-drafts');
  const dist = resolve('dist');
  const origin = 'http://127.0.0.1:4180';
  const alternate = 'http://localhost:4180';
  const marker = '仅供合成草稿验收';
  await using runBrowser = await openBrowserRun(output);

  // Observe the demo's in-memory fetch and storage, without recording prompts or credentials.
  function observeDemo(marker) {
    const probe = (window.probe = { writes: 0, chats: 0, leaked: false, aborted: false });
    for (const storage of [localStorage, sessionStorage]) {
      const set = storage.setItem.bind(storage);
      storage.setItem = (key, value) => {
        if ((key + value).includes(marker)) probe.leaked = true;
        set(key, value);
      };
    }
    const demo = window.fetch;
    let lastKey;
    window.fetch = async (input, init) => {
      const { pathname, origin } = new URL(
        input instanceof Request ? input.url : input,
        location.href,
      );
      const method = init?.method || input.method || 'GET';
      if (pathname.startsWith('/api/explore') && method !== 'GET') probe.writes++;
      if (pathname === '/api/explore/chat') {
        probe.chats++;
        const key = new Headers(init.headers).get('Idempotency-Key');
        probe.sameKey = !!key && lastKey === key;
        lastKey = key;
        probe.custom = !!JSON.parse(init.body).byok;
        if (probe.send === 'revoked') return Response.json({}, { status: 401 });
        if (probe.send === 'failure')
          return Response.json({ error: '模拟响应未确认' }, { status: 503 });
        if (probe.send === 'pending') {
          await new Promise((resolve, reject) => {
            probe.release = resolve;
            init.signal.addEventListener(
              'abort',
              () => {
                probe.aborted = true;
                reject(init.signal.reason);
              },
              { once: true },
            );
          });
        }
      } else if (String(input).includes(marker) || String(init?.body).includes(marker)) {
        probe.leaked = true;
      }
      if (pathname === '/api/explore') {
        probe.server = origin;
        if (typeof probe.read === 'number')
          return Response.json({ error: '模拟读取暂不可用' }, { status: probe.read });
        if (probe.read === 'removed') {
          const data = await (await demo(input, init)).json();
          return Response.json({
            ...data,
            conversations: data.conversations.filter((card) => card.relation === 'root'),
            highlights: [],
          });
        }
      }
      if (pathname === '/api/auth/login' && probe.other) {
        const session = await (await demo(input, init)).json();
        session.user.id = crypto.randomUUID();
        session.token = crypto.randomUUID();
        return Response.json(session);
      }
      return demo(input, init);
    };
  }

  async function check(browser, width) {
    const mobile = width < 768;
    const context = await browser.newContext({
      viewport: { width, height: mobile ? 780 : 840 },
      isMobile: mobile,
      hasTouch: mobile,
      reducedMotion: 'reduce',
      serviceWorkers: 'block',
    });
    const page = await context.newPage();
    page.setDefaultTimeout(6500);
    let errors = 0;
    let escaped = 0;
    page.on('pageerror', () => errors++);
    page.on('console', (message) => {
      if (message.text().includes(marker)) errors++;
    });
    await context.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      const path = resolve(dist, '.' + (url.pathname === '/' ? '/index.html' : url.pathname));
      if (
        url.origin !== origin ||
        !path.startsWith(dist + sep) ||
        url.pathname.startsWith('/api/') ||
        route.request().method() !== 'GET' ||
        decodeURIComponent(url.href).includes(marker)
      ) {
        escaped++;
        return route.abort();
      }
      await route.fulfill({ path });
    });
    const button = (root, name) => root.getByRole('button', { name }).first();
    const bottom = page.getByRole('navigation', { name: '底部导航' });
    const sidebar = page.locator('aside.sidebar');
    const nav = mobile ? bottom : sidebar;
    const question = page.getByRole('textbox', { name: '探索问题' });
    const send = button(page, '发送探索问题');
    const learn = async () => {
      if (mobile) await button(bottom, /^更多/).click();
      await button(sidebar, /打开插件 学习|^学习(?:，|$)/).click();
      await page.locator('.learning-page').waitFor();
    };
    const home = async () => {
      await button(nav, /^星屿(?:，|$)/).click();
      await page.locator('.pa-page').waitFor();
    };
    const explore = () => button(nav, /^探索$/).click();
    const returnToCard = async (leave = home) => {
      await leave();
      await question.waitFor({ state: 'detached' });
      await explore();
    };
    const card = async (name) => {
      const active = page.locator('.explore-card[data-role="active"] h2');
      if ((await active.textContent()) === name) return;
      if (mobile) await button(page, /打开知识树/).click();
      await button(
        page.getByRole('list', { name: '知识树卡片' }),
        new RegExp('^' + name + ' ·'),
      ).click();
      await active.filter({ hasText: name }).waitFor();
      assert.equal(await active.textContent(), name);
    };
    const expectDraft = async (text = '') => {
      assert.ok((await question.inputValue()) === text, 'unexpected composer contents');
      assert.equal(await send.isDisabled(), !text);
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    };
    const mode = (settings) =>
      page.evaluate((settings) => {
        Object.assign(window.probe, settings);
      }, settings);
    const checkWrites = async (count) => {
      const stats = await page.evaluate(() => {
        const { writes, chats, leaked } = window.probe;
        return { writes, chats, leaked: leaked || !!window.nativeStorageLeak };
      });
      assert.deepEqual(stats, { writes: count, chats: count, leaked: false });
    };
    const shoot = (name) =>
      page.screenshot({
        path: resolve(output, width + '-' + name + '.png'),
        mask: [question],
        maskColor: '#293649',
      });
    const child = '弯曲时空';
    const root = '黑洞与弯曲时空';
    const a = '  ' + marker + '甲\n问题 [1]？  ';
    const b = marker + '乙 <b> & 第二张卡';
    try {
      await page.addInitScript((marker) => {
        const set = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
          if ((key + value).includes(marker)) window.nativeStorageLeak = true;
          return set.call(this, key, value);
        };
      }, marker);
      await page.goto(origin + '/?demo=full');
      await page.locator('.pa-page').waitFor();
      await page.evaluate(observeDemo, marker);
      await explore();
      await expectDraft();
      await context.setOffline(true);
      await page.locator('.explore-offline').waitFor();
      await question.fill(a);
      assert.ok(await question.evaluate((editor) => document.activeElement === editor));
      await question.press('Control+Enter');
      assert.ok(await send.isDisabled());
      await context.setOffline(false);
      await page.locator('.explore-send:enabled').waitFor();
      await expectDraft(a);
      await card(root);
      await expectDraft();
      await question.fill(b);
      await returnToCard(learn);
      await card(root);
      await expectDraft(b);
      await card(child);
      await expectDraft(a);
      await shoot('restored');
      await question.fill('');
      await returnToCard();
      await card(child);
      await expectDraft();
      await card(root);
      await expectDraft(b);
      await mode({ read: 503 });
      await returnToCard();
      await page.getByText('模拟读取暂不可用').waitFor();
      await shoot('unavailable');
      await mode({ read: null });
      await button(page, '重新加载').click();
      await card(root);
      await expectDraft(b);
      await card(child);
      await question.fill(a);
      await mode({ read: 'removed' });
      await returnToCard();
      await expectDraft(b);
      await mode({ read: null });
      await returnToCard();
      await card(child);
      await expectDraft();
      for (const status of [403, 401]) {
        await question.fill(a);
        await mode({ read: status });
        await returnToCard();
        await page
          .getByText(status === 403 ? /当前账号无权访问/ : /登录已失效/)
          .first()
          .waitFor();
        await mode({ read: null });
        await button(page, '重新加载').click();
        await card(child);
        await expectDraft();
        await card(root);
        await expectDraft();
        await card(child);
      }
      await checkWrites(0);

      await question.fill('合成发送成功');
      await question.press('Control+Enter');
      await page.getByText(/针对「合成发送成功」/).waitFor();
      await returnToCard();
      await card(child);
      await expectDraft();
      await checkWrites(1);

      await mode({ send: 'failure' });
      await question.fill(a);
      await send.click();
      await page.getByText('模拟响应未确认').waitFor();
      await expectDraft(a);
      await send.click();
      await page.waitForFunction(() => window.probe.chats === 3 && window.probe.sameKey);
      await page.getByText('模拟响应未确认').waitFor();
      await returnToCard();
      await card(child);
      await expectDraft();
      await checkWrites(3);

      await mode({ send: 'pending' });
      await question.fill(a);
      await send.click();
      await page.waitForFunction(() => window.probe.chats === 4);
      await returnToCard(learn);
      await card(child);
      await expectDraft();
      assert.ok(await page.evaluate(() => window.probe.aborted));
      await checkWrites(4);

      await question.fill('较早的问题');
      await send.click();
      await page.waitForFunction(() => window.probe.chats === 5);
      await question.fill(a);
      await page.evaluate(() => window.probe.release());
      await page.getByText(/针对「较早的问题」/).waitFor();
      await returnToCard();
      await card(child);
      await expectDraft(a);
      await checkWrites(5);

      await mode({ send: null });
      await button(page, '配置探索模型').click();
      const model = page.getByRole('dialog', { name: '探索模型' });
      await model.getByLabel('使用自定义 API').check();
      await model.getByLabel('API Base URL').fill('https://synthetic.invalid/v1');
      await model.getByLabel('API Key').fill(marker + '-synthetic');
      await model.getByLabel('模型名称').fill('synthetic');
      await button(model, '保存').click();
      await send.click();
      await page.getByText(/演示模式仅使用本地仿真模型/).waitFor();
      assert.ok(await page.evaluate(() => window.probe.custom));
      await card(root);
      await question.fill(b);
      await returnToCard();
      await card(root);
      await expectDraft();
      await card(child);
      await expectDraft();
      await checkWrites(6);

      await question.fill(a);
      await card(root);
      await question.fill(b);
      await mode({ send: 'revoked' });
      await send.click();
      await page
        .getByText(/登录已失效/)
        .first()
        .waitFor();
      await expectDraft();
      await button(page, '重新加载').click();
      await card(child);
      await expectDraft();
      await returnToCard();
      await card(root);
      await expectDraft();
      await card(child);
      await expectDraft();
      await checkWrites(7);

      if (!mobile) {
        // Same demo card IDs, same token after re-login, then another account and another origin.
        for (const [server, other] of [
          [origin, false],
          [origin, true],
          [alternate, false],
        ]) {
          await question.fill(a);
          await mode({ other });
          await sidebar.locator('.profile').click();
          await button(page, '退出登录').click();
          await page.locator('#account-server').fill(server);
          await page.locator('#account-username').fill('synthetic');
          await page.locator('#account-password').fill('Synthetic-Only-2026');
          await page.locator('#account-password').press('Enter');
          await page.locator('.pa-page').waitFor();
          await explore();
          await card(child);
          await expectDraft();
          assert.equal(await page.evaluate(() => window.probe.server), server);
          await checkWrites(7);
        }
      }
      await question.fill(a);
      await checkWrites(7);
      await page.reload();
      await page.locator('.pa-page').waitFor();
      await page.evaluate(observeDemo, marker);
      await explore();
      await expectDraft();
      await shoot('empty');
      await checkWrites(0);
      assert.equal(errors, 0);
      assert.equal(escaped, 0);
      return {
        width,
        explicitSends: 7,
        automaticWrites: 0,
        leaks: 0,
        accountChanges: mobile ? 0 : 3,
      };
    } finally {
      await context.close();
    }
  }

  const browser = await runBrowser.launch({ args: ['--disable-background-networking'] });
  {
    const results = [];
    for (const width of [1280, 390, 320]) {
      const result = await check(browser, width);
      console.log(result);
      results.push(result);
    }
    await writeResults(output, results);
  }
}

export const scenarios = {
  'explore-insight-draft': exploreInsightDraft,
  'explore-question-drafts': exploreQuestionDrafts,
};

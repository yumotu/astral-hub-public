// ASTRAL_PLAYWRIGHT_MODULE=... node scripts/verification/explore-insight-draft-browser.mjs <output-dir>
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createApp } from '../../server/index.mjs';
import { learningFixture } from '../../tests/fixtures/learning.mjs';
import { chromePath, loadChromium } from './offline-app.mjs';

const output = resolve(process.argv[2] ?? join(tmpdir(), 'astral-insight-draft'));
await mkdir(output, { recursive: true });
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
  const chromium = await loadChromium();
  browser = await chromium.launch({ executablePath: chromePath });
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
  await writeFile(join(output, 'results.json'), JSON.stringify(evidence, null, 2) + '\n');
  console.log('Explore insight drafts verified on Chrome 320 / 390 / 1280.', output);
} finally {
  await browser?.close();
  if (app?.server.listening) {
    app.server.closeAllConnections();
    await new Promise((done) => app.server.close(done));
  }
  await rm(dataDir, { recursive: true, force: true });
}

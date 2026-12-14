import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { openBrowserRun, writeResults } from '../lib/browser-fixture.mjs';
import { exploreHarnessCards, startExploreHarness } from '../lib/explore-fixture.mjs';

// Standalone ExplorePage. The shell and LearningPage are intentionally replaced by a callback spy.
async function exploreOpenLesson(args) {
  const output = resolve(args[0] ?? join(tmpdir(), 'explore-open-lesson'));
  await using resources = new AsyncDisposableStack();
  await using runBrowser = await openBrowserRun(output);
  const harness = `
import { createRoot } from 'react-dom/client';
import './motion.css';
import './style.css';
import './theme.css';
import ExplorePage from './ExplorePage';
const app = createRoot(document.querySelector('main'));
window.opened = [];
window.mount = (account='first',wired=true) => {
  const settings = {url:location.origin, sessionToken:'synthetic-'+account};
  app.render(<ExplorePage scope={account} settings={settings} connected
    themeLabel="切换主题" onTheme={()=>{}} onOpenLesson={wired ? id=>window.opened.push({id,account}) : undefined} />);
};
window.mount();
`;
  const { origin: server, document: harnessDocument } = await startExploreHarness(resources, { target: 'lesson', source: harness });
  const cards = exploreHarnessCards();
  const logs = [];
  async function verify(browser, server, width) {
    const context = await browser.newContext({
      viewport: { width, height: width === 320 ? 640 : 844 },
      hasTouch: width < 600,
      isMobile: width < 600,
      reducedMotion: 'reduce',
      serviceWorkers: 'block',
    });
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    const errors = [],
      requests = [],
      posts = [];
    page.on('pageerror', (error) => errors.push(error.message));
    let status = 'generating',
      last;
    await context.route('**/*', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== server) return route.abort();
      if (url.pathname === '/')
        return route.fulfill({
          contentType: 'text/html',
          body: harnessDocument,
        });
      if (!url.pathname.startsWith('/api/')) return route.continue();
      requests.push(req.method() + ' ' + url.pathname);
      if (url.pathname === '/api/explore' && req.method() === 'GET')
        return route.fulfill({ json: { conversations: cards, highlights: [] } });
      if (url.pathname === '/api/memory' && req.method() === 'POST')
        return route.fulfill({ status: 503, json: {} });
      if (url.pathname === '/api/learning/lessons' && req.method() === 'POST') {
        last = req.postDataJSON();
        posts.push(last);
      } else if (req.method() !== 'GET' || url.pathname !== '/api/learning/lessons/' + last?.id) {
        errors.push('unexpected API ' + url.pathname);
        return route.abort();
      }
      if (status === 'unavailable') return route.fulfill({ status: 503, json: {} });
      const lesson = { ...last, status };
      if (status === 'wrong') Object.assign(lesson, { id: randomUUID(), status: 'ready' });
      return route.fulfill({ json: { lesson } });
    });
    const collect = page.getByRole('button', { name: '整理与沉淀', exact: true });
    const dialog = page.getByRole('dialog', { name: '整理与沉淀' });
    const button = (name) => dialog.getByRole('button', { name, exact: true });
    const open = button('查看学习卡');
    const field = dialog.getByLabel('核心洞见');
    const memory = dialog.getByLabel('同步到账号记忆');
    const lesson = dialog.getByLabel('加入学习复习队列');
    const shot = async (name) => {
      const fits = await dialog.evaluate(
        (el) =>
          el.scrollWidth <= el.clientWidth && document.documentElement.scrollWidth <= innerWidth,
      );
      assert.ok(fits, name);
      await page.screenshot({ path: join(output, width + '-' + name + '.png') });
    };
    const opened = () => page.evaluate(() => window.opened);
    try {
      await page.goto(server);
      await collect.click();
      assert.equal(await open.count(), 0);
      await shot('empty');
      await lesson.check();
      await button('确认同步').click();
      await dialog.getByText(/学习已入队/).waitFor();
      const firstId = last.id;
      assert.deepEqual(await opened(), []);
      const expectOpens = [];
      const follow = async (button, account, id) => {
        const before = requests.length;
        await button.click();
        await dialog.waitFor({ state: 'hidden' });
        expectOpens.push({ account, id });
        assert.deepEqual(await opened(), expectOpens);
        assert.equal(
          requests.length,
          before,
          'viewing a receipt must not trigger any Explore request',
        );
      };
      const close = button('关闭整理与沉淀');
      const confirm = button('放弃草稿并查看');
      const cancel = button('继续整理');
      const refresh = button('刷新生成状态');
      const query = button('确认同步状态（仅查询学习任务）');
      await open.scrollIntoViewIfNeeded();
      await shot('generating');
      await follow(open, 'first', firstId);
      await collect.click();
      status = 'unavailable';
      await refresh.click();
      await dialog.getByText(/503/).waitFor();
      assert.equal(await open.count(), 0);
      await shot('failed-refresh');
      status = 'ready';
      await refresh.click();
      await dialog.getByText('讲义和练习已生成').waitFor();
      await open.scrollIntoViewIfNeeded();
      await shot('ready');
      await follow(open, 'first', firstId);
      await collect.click();
      await field.fill('改过的洞见');
      assert.equal(await open.count(), 0);
      await field.fill(cards[0].importText);
      await open.waitFor();
      await lesson.uncheck();
      assert.equal(await open.count(), 0);
      await lesson.check();
      await dialog.getByRole('checkbox', { name: /第二张/ }).check();
      await lesson.check();
      assert.equal(await open.count(), 0);
      await dialog.getByRole('checkbox', { name: /第二张/ }).uncheck();
      await lesson.check();
      await memory.check();
      const beforeGuard = requests.length;
      await open.click();
      await dialog.getByText(/账号记忆尚未确认保存/).waitFor();
      assert.ok(await cancel.evaluate((el) => el === document.activeElement));
      await shot('guard');
      await cancel.press('Enter');
      assert.ok(await open.evaluate((el) => el === document.activeElement));
      assert.equal(await field.inputValue(), cards[0].importText);
      assert.ok(await memory.isChecked());
      assert.equal(await confirm.count(), 0);
      await open.click();
      await field.fill('确认期间修改');
      assert.equal(await confirm.count(), 0);
      assert.equal(await open.count(), 0);
      await field.fill(cards[0].importText);
      await open.click();
      assert.equal(beforeGuard, requests.length);
      await follow(confirm, 'first', firstId);
      await collect.click();
      await memory.uncheck();
      // Focus can move to the composer after the dialog closes but before the next paint.
      const heldFocus = await close.evaluate(async button => {
        button.focus();
        button.click();
        await Promise.resolve();
        const field = document.querySelector('[aria-label="探索问题"]');
        field.focus();
        const acquired = document.activeElement === field;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return { acquired, retained: document.activeElement === field };
      });
      assert.deepEqual(heldFocus, { acquired: true, retained: true });
      const composer = page.getByRole('textbox', { name: '探索问题' });
      await composer.fill('未发送提问');
      await collect.click();
      await open.click();
      await dialog.getByText(/还有其他探索输入/).waitFor();
      await cancel.click();
      await close.click();
      assert.equal(await composer.inputValue(), '未发送提问');
      await composer.fill('');
      await collect.click();
      status = 'error';
      await query.click();
      await dialog.getByText(/学习生成失败/).waitFor();
      assert.equal(await open.count(), 0);
      await shot('failed');
      status = 'ready';
      await button('新建重试生成').click();
      await open.waitFor();
      const retryId = last.id;
      assert.notEqual(retryId, firstId);
      await follow(open, 'first', retryId);
      await collect.click();
      await field.fill('另一条待核对内容');
      status = 'wrong';
      await button('确认同步').click();
      await dialog.getByText(/学习记录与本次请求不一致/).waitFor();
      assert.equal(await open.count(), 0);
      await field.fill(cards[0].importText);
      await open.click();
      await confirm.waitFor();
      // Reuse identical card IDs in the same mounted page after switching account and token.
      await page.evaluate(() => window.mount('second'));
      await dialog.waitFor({ state: 'hidden' });
      await collect.click();
      assert.equal(await confirm.count(), 0);
      assert.equal(await open.count(), 0);
      assert.ok(!(await lesson.isChecked()));
      status = 'ready';
      await field.fill('另一个账号的洞见');
      await lesson.check();
      await button('确认同步').click();
      await open.waitFor();
      const otherId = last.id;
      assert.notEqual(otherId, firstId);
      await follow(open, 'second', otherId);
      // A partial failure must not submit memory or regenerate the lesson during navigation.
      await collect.click();
      await memory.check();
      await button('确认同步').click();
      await dialog.getByText(/503/).waitFor();
      await open.click();
      await dialog.getByText(/账号记忆尚未确认保存/).waitFor();
      await shot('partial');
      await follow(confirm, 'second', otherId);
      assert.equal(requests.filter((req) => req === 'POST /api/memory').length, 1);
      await page.getByRole('button', { name: '导入文献', exact: true }).click();
      await page.getByLabel('文献标题').fill('未完成的导入');
      await page.getByRole('button', { name: '取消', exact: true }).click();
      await collect.click();
      await button('重试未确认项').waitFor();
      await memory.uncheck();
      await open.click();
      await cancel.click();
      await close.click();
      await page.getByRole('button', { name: '导入文献', exact: true }).click();
      assert.equal(await page.getByLabel('文献标题').inputValue(), '未完成的导入');
      await page.getByRole('button', { name: '取消', exact: true }).click();

      await page.evaluate(() => window.mount('second', false));
      await collect.click();
      await dialog.getByText('讲义和练习已生成').waitFor();
      assert.equal(await open.count(), 0, 'unwired shells must not display a dead action');
      assert.equal(posts.length, 4);
      assert.deepEqual(await opened(), expectOpens);
      assert.deepEqual(errors, []);
      logs.push({
        width,
        lessonPosts: posts.length,
        memoryPosts: requests.filter((req) => req === 'POST /api/memory').length,
        opened: expectOpens,
        extraRequestsOnOpen: 0,
      });
    } catch (e) {
      console.error(errors);
      throw e;
    } finally {
      await context.close();
    }
  }
  const browser = await runBrowser.launch();
    for (const width of [1280, 390, 320]) await verify(browser, server, width);
    await writeResults(output, logs, '\n');
    console.log('Standalone ExplorePage verified at 1280, 390 and 320px.', output);
}

// Standalone ExplorePage. The shell and PA are replaced by callback spies. Run with <output-dir> --demo.
async function exploreOpenMemory(args) {
  const output = resolve(
    args.find((arg) => arg !== '--demo') ?? join(tmpdir(), 'explore-open-memory'),
  );
  await using resources = new AsyncDisposableStack();
  await using runBrowser = await openBrowserRun(output);
  const harness = `
import { createRoot } from 'react-dom/client';
import './motion.css';
import './style.css';
import './theme.css';
import ExplorePage from './ExplorePage';
const app = createRoot(document.querySelector('main'));
window.opened = [];
window.mount = (account='first',wired=true) => {
  const settings = {url:location.origin, sessionToken:'synthetic-'+account};
  app.render(<ExplorePage scope={account} settings={settings} connected
    themeLabel="切换主题" onTheme={()=>{}} onOpenLesson={id=>window.opened.push({target:'lesson',id,account})}
    onOpenMemory={wired ? id=>window.opened.push({target:'memory',id,account}) : undefined} />);
};
window.mount();
`;
  const { origin: server, document: harnessDocument } = await startExploreHarness(resources, { target: 'memory', source: harness });
  const cards = exploreHarnessCards();
  const logs = [];
  async function verify(browser, server, width) {
    const context = await browser.newContext({
      viewport: { width, height: width === 320 ? 640 : 844 },
      hasTouch: width < 600,
      isMobile: width < 600,
      reducedMotion: 'reduce',
      serviceWorkers: 'block',
    });
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    const errors = [],
      requests = [],
      posts = [];
    page.on('pageerror', (error) => errors.push(error.message));
    let mode = 'saved',
      lessonStatus = 'ready',
      last,
      lastLesson;
    await context.route('**/*', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== server) return route.abort();
      if (url.pathname === '/')
        return route.fulfill({
          contentType: 'text/html',
          body: harnessDocument,
        });
      if (!url.pathname.startsWith('/api/')) return route.continue();
      requests.push(req.method() + ' ' + url.pathname);
      if (url.pathname === '/api/explore' && req.method() === 'GET')
        return route.fulfill({ json: { conversations: cards, highlights: [] } });
      if (url.pathname === '/api/memory' && req.method() === 'POST') {
        last = req.postDataJSON();
        posts.push(last);
        if (mode === 'wrong')
          return route.fulfill({ json: { memory: { ...last, id: randomUUID() } } });
        if (mode === 'wrong-content')
          return route.fulfill({ json: { memory: { ...last, content: '旧的洞见' } } });
        if (mode === 'denied') return route.fulfill({ status: 403, json: {} });
        if (mode === 'unavailable') return route.fulfill({ status: 503, json: {} });
        if (mode === 'duplicate') return route.fulfill({ status: 409, json: {} });
        return route.fulfill({ status: 201, json: { memory: last } });
      }
      if (
        req.method() === 'GET' &&
        url.pathname === '/api/memory/' + last?.id &&
        mode === 'duplicate'
      )
        return route.fulfill({ json: { memory: last } });
      if (url.pathname === '/api/learning/lessons' && req.method() === 'POST') {
        lastLesson = req.postDataJSON();
        if (lessonStatus === 'unavailable') return route.fulfill({ status: 503, json: {} });
        return route.fulfill({ json: { lesson: { ...lastLesson, status: lessonStatus } } });
      }
      if (req.method() === 'GET' && url.pathname === '/api/learning/lessons/' + lastLesson?.id)
        return route.fulfill({ json: { lesson: { ...lastLesson, status: lessonStatus } } });
      errors.push('Unexpected API ' + url.pathname);
      return route.abort();
    });
    const collect = page.getByRole('button', { name: '整理与沉淀', exact: true });
    const dialog = page.getByRole('dialog', { name: '整理与沉淀' });
    const button = (name) => dialog.getByRole('button', { name, exact: true });
    const open = button('查看账号回忆');
    const study = button('查看学习卡');
    const field = dialog.getByLabel('核心洞见');
    const memory = dialog.getByLabel('同步到账号记忆');
    const lesson = dialog.getByLabel('加入学习复习队列');
    const shot = async (name) => {
      const fits = await dialog.evaluate(
        (el) =>
          el.scrollWidth <= el.clientWidth && document.documentElement.scrollWidth <= innerWidth,
      );
      assert.ok(fits, name);
      await page.screenshot({ path: join(output, width + '-' + name + '.png') });
    };
    const opened = () => page.evaluate(() => window.opened);
    try {
      await page.goto(server);
      await collect.click();
      assert.equal(await open.count(), 0);
      await shot('empty');

      await memory.check();
      mode = 'wrong';
      await button('确认同步').click();
      await dialog.getByText(/记忆与本次洞见不一致/).waitFor();
      assert.equal(await open.count(), 0);
      await shot('wrong');
      const retry = button('重试未确认项');
      const sync = button('确认同步');
      const cancel = button('继续整理');
      const confirm = button('放弃草稿并查看');
      const close = button('关闭整理与沉淀');
      const expected = [];
      const follow = async (action, account, target, id) => {
        const before = requests.length;
        await action.press('Enter');
        await dialog.waitFor({ state: 'hidden' });
        expected.push({ target, id, account });
        assert.deepEqual(await opened(), expected);
        assert.equal(requests.length, before, 'a receipt link must not send any requests');
      };
      mode = 'wrong-content';
      await retry.click();
      await retry.waitFor();
      await dialog.getByText(/记忆与本次洞见不一致/).waitFor();
      assert.equal(await open.count(), 0);
      mode = 'unavailable';
      await retry.click();
      await dialog.getByText(/503/).waitFor();
      assert.equal(await open.count(), 0);
      mode = 'duplicate';
      await retry.click();
      await open.waitFor();
      assert.equal(posts.length, 4);
      assert.ok(posts.every((p) => p.id === last.id));
      assert.equal(requests.filter((path) => path === 'GET /api/memory/' + last.id).length, 1);
      const firstId = last.id;
      assert.deepEqual(await opened(), []);
      await open.scrollIntoViewIfNeeded();
      await shot('saved');
      await follow(open, 'first', 'memory', firstId);

      await collect.click();
      await memory.uncheck();
      assert.equal(await open.count(), 0);
      await memory.check();
      await field.fill('内容已修改');
      assert.equal(await open.count(), 0);
      await field.fill(cards[0].importText);
      await open.waitFor();
      const second = dialog.getByRole('checkbox', { name: /第二张卡片/ });
      await second.check();
      await memory.check();
      assert.equal(await open.count(), 0);
      await second.uncheck();
      await memory.check();
      await open.waitFor();
      await context.setOffline(true);
      await dialog.getByText(/当前离线/).waitFor();
      assert.ok(await open.isDisabled());
      await shot('offline');
      await context.setOffline(false);
      await dialog.getByText(/当前离线/).waitFor({ state: 'hidden' });
      await lesson.check();
      await open.click();
      await dialog.getByText(/学习任务尚未确认提交/).waitFor();
      assert.ok(await cancel.evaluate((el) => el === document.activeElement));
      await shot('pending');
      await cancel.press('Enter');
      assert.ok(await open.evaluate((el) => el === document.activeElement));
      assert.ok(await lesson.isChecked());
      assert.equal(await field.inputValue(), cards[0].importText);
      assert.deepEqual(await opened(), expected);
      await open.click();
      await field.fill('在确认期间改动');
      assert.equal(await confirm.count(), 0);
      assert.equal(await open.count(), 0);
      await field.fill(cards[0].importText);
      lessonStatus = 'unavailable';
      await sync.click();
      await dialog.getByText(/503/).waitFor();
      assert.equal(await study.count(), 0);
      await open.click();
      await confirm.waitFor();
      await cancel.click();
      lessonStatus = 'generating';
      await retry.click();
      await study.waitFor();
      assert.notEqual(lastLesson.id, firstId);
      assert.equal(posts.length, 4);
      await open.click();
      await dialog.getByText(/还有学习回执/).waitFor();
      await shot('lesson');
      await cancel.click();
      lessonStatus = 'ready';
      await button('刷新生成状态').click();
      await dialog.getByText('讲义和练习已生成').waitFor();
      await open.click();
      await dialog.getByText(/还有学习回执/).waitFor();
      await follow(confirm, 'first', 'memory', firstId);

      // Even with both receipts visible, departure must use the target just confirmed.
      await collect.click();
      await close.click();
      const composer = page.getByRole('textbox', { name: '探索问题' });
      await composer.fill('未发送提问');
      await collect.click();
      await open.click();
      await confirm.waitFor();
      await study.click();
      await dialog.getByText(/还有其他探索输入/).waitFor();
      await cancel.click();
      assert.ok(await study.evaluate((el) => el === document.activeElement));
      await close.click();
      assert.equal(await composer.inputValue(), '未发送提问');
      await collect.click();
      await study.click();
      await open.click();
      await dialog.getByText(/还有学习回执/).waitFor();
      await follow(confirm, 'first', 'memory', firstId);
      await collect.click();
      await open.click();
      await study.click();
      await follow(confirm, 'first', 'lesson', lastLesson.id);

      await collect.click();
      await open.click();
      await confirm.waitFor();
      await page.evaluate(() => window.mount('second'));
      await dialog.waitFor({ state: 'hidden' });
      await collect.click();
      assert.equal(await confirm.count(), 0);
      assert.equal(await open.count(), 0);
      assert.equal(await study.count(), 0);
      assert.equal(await composer.inputValue(), '');
      await field.fill('乙账号自己的洞见');
      await memory.check();
      mode = 'saved';
      await sync.click();
      await open.waitFor();
      assert.notEqual(last.id, firstId);
      await follow(open, 'second', 'memory', last.id);

      const switchTo = async (card) => {
        if (width < 600) await page.getByRole('button', { name: '打开知识树与待消化' }).click();
        await page
          .locator('.explore-tree')
          .getByRole('button', { name: new RegExp('^' + card.title) })
          .click();
        await page
          .locator('.explore-card-active')
          .getByRole('heading', { name: card.title })
          .waitFor();
        await collect.click();
      };
      await switchTo(cards[1]);
      await field.fill('另一张卡片上的草稿');
      await close.click();
      await switchTo(cards[0]);
      await open.click();
      await dialog.getByText(/还有其他探索输入/).waitFor();
      await cancel.click();
      await close.click();
      await switchTo(cards[1]);
      assert.equal(await field.inputValue(), '另一张卡片上的草稿');
      await close.click();
      await switchTo(cards[0]);
      await close.click();
      await page.evaluate(() => window.mount('second', false));
      await collect.click();
      await dialog.getByText('记忆已保存').waitFor();
      assert.equal(await open.count(), 0, 'no link without shell wiring');
      await page.evaluate(() => window.mount('second', true));
      await open.waitFor();
      await field.fill('拒绝案例');
      mode = 'denied';
      await sync.click();
      await dialog.waitFor({ state: 'hidden' });
      await page.getByText(/当前账号无权访问/).waitFor();
      assert.ok(await collect.isDisabled());
      await page.getByRole('button', { name: '重新加载' }).click();
      await collect.click();
      assert.equal(await open.count(), 0);
      assert.equal(await confirm.count(), 0);
      assert.equal(posts.length, 6);
      assert.deepEqual(await opened(), expected);
      assert.deepEqual(errors, []);
      logs.push({
        width,
        mode: 'component',
        callbacks: expected,
        memoryPosts: posts.length,
        lessonPosts: requests.filter((r) => r === 'POST /api/learning/lessons').length,
        extraRequestsOnOpen: 0,
        offlineBlocked: true,
        deniedCleared: true,
      });
    } finally {
      await context.close();
    }
  }

  const browser = await runBrowser.launch();
    for (const width of [1280, 390, 320]) await verify(browser, server, width);
    await writeResults(output, logs, '\n');
    console.log('Standalone ExplorePage verified at 1280, 390 and 320px.', output);
}

export const scenarios = {
  'explore-open-lesson': exploreOpenLesson,
  'explore-open-memory': exploreOpenMemory,
};

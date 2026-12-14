import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createApp } from '../../../server/index.mjs';
import { READING_KEY } from '../../../web/src/explore/reading-position.ts';
import { openBrowserRun, writeResults } from '../lib/browser-fixture.mjs';
import { startExploreReader } from '../lib/explore-fixture.mjs';

async function exploreExcerptExport(args) {
  const output = resolve(
    args.find((arg) => arg !== '--demo') ?? join(tmpdir(), 'astral-excerpts'),
  );
  const demo = args.includes('--demo');
  await using resources = new AsyncDisposableStack();
  await using runBrowser = await openBrowserRun(output);
  const errors = [];
  const evidence = [];
  const { api, owner, server } = await startExploreReader(resources, {
    tag: 'excerpts', username: 'excerpttest', demo,
      aiConfig: {
        apiKey: 'synthetic',
        model: 'deepseek-flash',
        fetch: async () =>
          Response.json({
            choices: [{ finish_reason: 'stop', message: { content: '私有继承回答' } }],
            usage: { prompt_tokens: 8, completion_tokens: 5 },
          }),
      },
  });
    const create = async (data) => (await api('explore/conversations', data)).conversation;
    const same = '相同的观测';
    const ticks = '`'.repeat(5);
    const long =
      '  制表\t与换行\r\n' + ticks + '\n<em>原样保留</em>\n' + '长'.repeat(23500) + '𠀀结束  ';
    const root = await create({
      relation: 'root',
      title: '私有标题来自正文',
      importText: '私有标题来自正文\n私有锚点\n' + same + '\n' + same,
    });
    await api('explore/chat', { conversationId: root.id, text: '私有继承提问' });
    const child = await create({
      relation: 'child',
      title: '私有子卡名',
      sourceConversationId: root.id,
      anchor: '私有锚点',
      importText: '私有子卡原文\n' + long + '\n' + same,
    });
    assert.equal(child.messages.length, 2);
    const other = await create({
      relation: 'root',
      title: '未选中的卡片',
      importText: '未选中的摘录',
    });
    const empty = await create({ relation: 'root', title: '无摘录资料', importText: '私有空卡原文' });
    for (const [card, quote, sourceOffset] of [
      [child, long, child.importText.indexOf(long)],
      [root, same, root.importText.indexOf(same)],
      [other, other.importText, 0],
      [child, same, child.importText.lastIndexOf(same)],
      [root, same, root.importText.lastIndexOf(same)],
    ])
      await api('explore/highlights', { conversationId: card.id, quote, sourceOffset });
    const browser = await runBrowser.launch();
    for (const width of [320, 390, 1280]) {
      const mobile = width < 600;
      const context = await browser.newContext({
        viewport: { width, height: width === 320 ? 640 : 844 },
        isMobile: mobile,
        hasTouch: mobile,
        serviceWorkers: 'block',
        reducedMotion: 'reduce',
      });
      await context.route('**/*', (route) =>
        new URL(route.request().url()).origin === server ? route.continue() : route.abort(),
      );
      await context.addInitScript(
        ({ server, owner }) => {
          if (location.origin !== server) return;
          sessionStorage.setItem('astral.account', JSON.stringify({ ...owner, server }));
          window.copies = [];
          Object.defineProperty(navigator, 'clipboard', {
            value: {
              async writeText(text) {
                if (window.rejectCopy) throw new DOMException('denied', 'NotAllowedError');
                if (window.deferCopy) await new Promise((resolve) => (window.completeCopy = resolve));
                window.copies.push(text);
              },
            },
          });
        },
        { server, owner },
      );
      const page = await context.newPage();
      page.setDefaultTimeout(9000);
      const requests = [];
      const copies = () => page.evaluate(() => window.copies);
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('request', (r) => {
        const path = new URL(r.url()).pathname;
        if (path.startsWith('/api/explore') || !['GET', 'OPTIONS', 'HEAD'].includes(r.method()))
          requests.push([r.method(), path]);
      });
      await page.goto(server);
      await page
        .getByRole('navigation')
        .getByRole('button', { name: '探索', exact: true })
        .filter({ visible: true })
        .first()
        .click();
      await page.locator('.explore-card-active').getByRole('heading', { name: root.title }).waitFor();
      const theme = width === 390 ? 'light' : 'dark';
      if ((await page.evaluate(() => document.documentElement.dataset.theme)) !== theme)
        await page
          .locator('.explore-header')
          .getByRole('button', { name: /切换为.*主题/ })
          .click();
      assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), theme);
      const open = page.getByRole('button', { name: '整理与沉淀', exact: true });
      const notes = page.getByRole('dialog', { name: '整理与沉淀' });
      const button = (name) => notes.getByRole('button', { name, exact: true });
      const check = (card) => notes.getByRole('checkbox', { name: new RegExp(card.title) });
      const copy = button('复制 Markdown');
      const download = button('下载 Markdown');
      const field = notes.getByLabel('核心洞见');
      const shot = async (name) => {
        assert.ok(
          await notes.evaluate(
            (el) =>
              el.scrollWidth <= el.clientWidth && document.documentElement.scrollWidth <= innerWidth,
          ),
          width + ' overflow ' + name,
        );
        await page.screenshot({ path: join(output, width + '-' + name + '.png') });
      };
      await open.click();
      await check(child).check();
      await field.fill('私有手写洞见');
      await notes.getByLabel('同步到账号记忆').check();
      const before = requests.length;
      assert.deepEqual(await copies(), []);
      await copy.click();
      const [full] = await copies();
      for (const item of [
        root.title,
        child.title,
        child.anchor,
        '私有继承提问',
        '私有继承回答',
        long,
      ])
        assert.ok(full.includes(item));
      assert.doesNotMatch(full, /未选中|私有手写洞见/);
      await shot('full');
      const all = notes.getByRole('radio', { name: '完整笔记' });
      const excerpts = notes.getByRole('radio', { name: '仅摘录' });
      const toggle = button('预览 Markdown');
      const preview = notes.getByRole('region', { name: 'Markdown 预览' });
      const focused = (el) => el.evaluate((node) => document.activeElement === node);
      const save = async (filename, text) => {
        const [file] = await Promise.all([page.waitForEvent('download'), download.click()]);
        assert.equal(file.suggestedFilename(), filename);
        const path = join(output, width + '-' + filename);
        await file.saveAs(path);
        assert.equal(await readFile(path, 'utf8'), text);
      };
      const checkPreview = async (expected) => {
        await preview.waitFor();
        assert.equal(await preview.textContent(), expected);
        assert.equal(await preview.locator('*').count(), 0);
        assert.ok(await preview.evaluate((el) => el.scrollWidth <= el.clientWidth));
      };
      assert.ok(await all.isChecked());
      await save('探索笔记.md', full);
      await toggle.focus();
      await page.keyboard.press('Enter');
      await checkPreview(full);
      await all.focus();
      await page.keyboard.press('ArrowRight');
      assert.ok(await excerpts.isChecked());
      const quote = '```text\n' + same + '\n```';
      const fence = ticks + '`';
      const expected =
        [
          '# 探索摘录',
          '## 卡片 1',
          quote,
          quote,
          '## 卡片 2',
          fence + 'text\n' + long + '\n' + fence,
          quote,
        ].join('\n\n') + '\n';
      await checkPreview(expected);
      assert.equal((await copies()).length, 1);
      assert.equal(await field.inputValue(), '私有手写洞见');
      assert.ok(await notes.getByLabel('同步到账号记忆').isChecked());
      await preview.focus();
      await shot('excerpts');
      await page.keyboard.press('Escape');
      assert.ok(await focused(toggle));
      assert.equal(await preview.count(), 0);
      await toggle.click();
      await page.evaluate(() => (window.rejectCopy = true));
      await copy.click();
      await notes.getByText(/无法复制/).waitFor();
      assert.equal((await copies()).length, 1);
      await shot('denied');
      await page.evaluate(() => {
        window.rejectCopy = false;
        window.deferCopy = true;
      });
      await copy.click();
      await page.waitForFunction(() => !!window.completeCopy);
      await all.check();
      assert.ok(await copy.isDisabled());
      assert.ok(await download.isEnabled());
      await notes.getByText(/正在复制《探索摘录.md》/).waitFor();
      await page.evaluate(() => {
        window.completeCopy();
        window.deferCopy = false;
      });
      await checkPreview(full);
      await notes.getByText(/正在复制/).waitFor({ state: 'hidden' });
      assert.ok(await copy.isEnabled());
      assert.equal(await notes.getByText('Markdown 已复制').count(), 0);
      await excerpts.check();
      await button('全选').click();
      assert.ok((await preview.textContent()).includes(other.importText));
      await button('清空选择').click();
      assert.ok(
        (await copy.isDisabled()) && (await download.isDisabled()) && (await toggle.isDisabled()),
      );
      assert.equal(await preview.count(), 0);
      await notes.getByText('请至少选择一张卡片。').waitFor();
      await check(empty).check();
      await notes.getByText(/所选卡片暂无摘录/).waitFor();
      assert.ok(
        (await copy.isDisabled()) && (await download.isDisabled()) && (await toggle.isDisabled()),
      );
      await shot('empty');
      await check(child).check();
      const childOnly =
        ['# 探索摘录', '## 卡片 1', fence + 'text\n' + long + '\n' + fence, quote].join('\n\n') +
        '\n';
      await checkPreview(childOnly);
      await check(root).check();
      await checkPreview(expected);
      await context.setOffline(true);
      await notes.getByText(/当前离线，仍可复制/).waitFor();
      await copy.click();
      await notes.getByText('Markdown 已复制').waitFor();
      await save('探索摘录.md', expected);
      assert.deepEqual(await copies(), [full, expected, expected]);
      assert.equal(await field.inputValue(), '私有手写洞见');
      await shot('offline');
      assert.deepEqual(requests.slice(before), []);
      evidence.push({
        width,
        theme,
        fullBytes: Buffer.byteLength(full),
        excerptBytes: Buffer.byteLength(expected),
        excerptCount: 4,
        matchingPreviewCopyDownload: true,
        emptyDisabled: true,
        deniedRecovered: true,
        delayedCopyIsolated: true,
        offline: true,
        exportRequests: requests.length - before,
      });
      await context.close();
    }
    assert.deepEqual(errors, []);
    await writeResults(output, evidence, '\n');
    console.log('Explore Markdown verification passed on Chrome 320 / 390 / 1280.', output);
}

async function exploreReadingOutline(args) {
  const output = resolve(args[0] ?? join(tmpdir(), 'astral-outline'));
  const demo = args.includes('--demo');
  await using resources = new AsyncDisposableStack();
  await using runBrowser = await openBrowserRun(output);
  const errors = [];
  const evidence = [];
  const { api, owner, adminToken, server } = await startExploreReader(resources, {
    tag: 'outline', username: 'outlinetest', demo,
  });
    const { code } = await api('auth/invitations', {});
    const other = await api(
      'auth/register',
      { username: 'outlinetestb', password: randomUUID(), displayName: '合成读者乙', invite: code },
      adminToken,
    );
    const create = async (data) => (await api('explore/conversations', data)).conversation;
    const repeated = '相同的观测';
    const paragraph = '清晨记录潮位、水温和风向。天空逐渐放晴，岸线慢慢露出。';
    const chapter = '第二章　潮水与岸线';
    const imported = [
      '# 海岸手记',
      '\u{1F30A}[[海面]]与𠀀字',
      '~~~text',
      '# 代码示例',
      '第一章 误判',
      '~~~',
      '## ' + repeated,
      ...Array(40).fill(paragraph),
      chapter,
      ...Array(35).fill(paragraph),
      '## ' + repeated,
      ...Array(30).fill(paragraph),
    ].join('\r\n');
    const visible = imported.replace('[[海面]]', '海面');
    const plain = Array(123).fill(paragraph).join('\n\n');
    const dense = await create({
      relation: 'root',
      title: '多章资料',
      importText: Array.from({ length: 102 }, (_, i) => '# 章节 ' + (i + 1) + '\n' + paragraph).join(
        '\n',
      ),
    });
    const short = await create({
      relation: 'root',
      title: '短文',
      importText: '# 概要\n一页内读完。',
    });
    const fallback = await create({ relation: 'root', title: '重复的段落', importText: plain });
    const root = await create({ relation: 'root', title: '潮汐变化', importText: imported });
    const browser = await runBrowser.launch();
    for (const width of [1280, 390, 320]) {
      const mobile = width < 600;
      const context = await browser.newContext({
        viewport: { width, height: width === 320 ? 640 : 844 },
        isMobile: mobile,
        hasTouch: mobile,
        reducedMotion: mobile ? 'reduce' : 'no-preference',
        serviceWorkers: 'block',
      });
      await context.route('**/*', (route) =>
        new URL(route.request().url()).origin === server ? route.continue() : route.abort(),
      );
      await context.addInitScript(
        ({ owner, other, server }) => {
          if (location.origin === server)
            sessionStorage.setItem(
              'astral.account',
              JSON.stringify({ ...(location.search === '?other' ? other : owner), server }),
            );
        },
        { owner, other, server },
      );
      const page = await context.newPage();
      page.setDefaultTimeout(9000);
      const requests = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('request', (req) => {
        const url = new URL(req.url());
        if (
          !['GET', 'HEAD', 'OPTIONS'].includes(req.method()) ||
          url.pathname.startsWith('/api/explore') ||
          url.pathname.startsWith('/api/learning') ||
          url.pathname.startsWith('/api/memory')
        )
          requests.push([req.method(), url.pathname]);
      });
      const nav = page
        .getByRole('navigation')
        .getByRole('button', { name: '探索', exact: true })
        .filter({ visible: true })
        .first();
      const card = page.locator('.explore-card-active');
      const source = card.locator('.explore-reading [data-explore-source]');
      const body = card.getByRole('region', { name: '原文与对话' });
      const trigger = card.getByRole('button', { name: '原文目录', exact: true });
      const menu = card.getByRole('navigation', { name: '原文目录' });
      const links = menu.getByRole('button');
      const composer = card.getByRole('textbox', { name: '探索问题' });
      const shot = async (name) => {
        assert.ok(
          await page.evaluate(() =>
            [
              document.documentElement,
              ...document.querySelectorAll(
                '.explore-card-active,.explore-card-body,.explore-outline-panel,.explore-composer-box',
              ),
            ].every((el) => el.scrollWidth <= el.clientWidth),
          ),
          width + ' ' + name,
        );
        await page.screenshot({ path: join(output, width + '-' + name + '.png') });
      };
      const show = async (title) => {
        await card.getByRole('heading', { name: title, exact: true }).waitFor();
        await card.evaluate(async (el) => Promise.all(el.getAnimations().map((a) => a.finished)));
      };
      const switchTo = async (title) => {
        if (mobile) await page.getByRole('button', { name: '打开知识树与待消化' }).click();
        await page
          .locator('.explore-rail .explore-tree')
          .getByRole('button', { name: new RegExp(title) })
          .click();
        await show(title);
      };
      await page.goto(server + '/?other');
      await nav.click();
      await page.getByRole('heading', { name: '开始一次探索' }).waitFor();
      assert.equal(await trigger.count(), 0);
      await shot('empty');
      await page.goto(server);
      if (!(await page.locator('.explore-page').isVisible())) await nav.click();
      await card.waitFor();
      await switchTo(root.title);
      assert.equal(await source.textContent(), visible);
      await shot('article');
      const before = requests.length;
      const focused = (el) => el.evaluate((n) => document.activeElement === n);
      const mark = source.locator('mark[data-jump]');
      async function checkJump(text, offset, original = visible) {
        await mark.first().waitFor();
        const at = await mark.first().evaluate((el) => {
          const range = document.createRange();
          range.selectNodeContents(el.closest('[data-explore-source]'));
          range.setEndBefore(el);
          const rect = el.getBoundingClientRect();
          const body = el.closest('.explore-card-body').getBoundingClientRect();
          return {
            offset: range.toString().length,
            inView: rect.top >= body.top && rect.top < body.bottom,
          };
        });
        assert.deepEqual(at, { offset, inView: true });
        assert.equal((await mark.allTextContents()).join(''), text);
        assert.equal(await source.textContent(), original);
        assert.ok(await focused(body));
        assert.equal(await menu.count(), 0);
      }
      await composer.fill('这是一条未发送的问题');
      await trigger.focus();
      await page.keyboard.press('Enter');
      await menu.waitFor();
      assert.equal(await links.count(), 4);
      assert.ok(await focused(links.first()));
      assert.equal(await links.filter({ hasText: repeated }).count(), 2);
      assert.equal(await links.filter({ hasText: '代码示例' }).count(), 0);
      await shot('outline');
      await page.keyboard.press('Escape');
      assert.ok(await focused(trigger));
      await page.keyboard.press('Space');
      for (let i = 0; i < 3; i++) await page.keyboard.press('Tab');
      assert.ok(await focused(links.last()));
      await page.keyboard.press('Enter');
      await checkJump(repeated, visible.lastIndexOf(repeated));
      await shot('second');
      const scroll = await body.evaluate((el) => el.scrollTop);
      assert.ok(scroll > 0);
      await mark.waitFor({ state: 'hidden' });
      assert.equal(await source.textContent(), visible);
      await switchTo(short.title);
      assert.equal(await trigger.count(), 0);
      await switchTo(root.title);
      assert.ok(Math.abs((await body.evaluate((el) => el.scrollTop)) - scroll) < 3);
      assert.equal(await composer.inputValue(), '这是一条未发送的问题');
      const press = async (locator) => (mobile ? locator.tap() : locator.click());
      await press(trigger);
      await press(links.filter({ hasText: repeated }).first());
      await checkJump(repeated, visible.indexOf(repeated));
      await press(trigger);
      await press(links.filter({ hasText: chapter }));
      await checkJump(chapter, visible.indexOf(chapter));
      // A new selection must survive the expiration of the old jump marker.
      await mark.first().evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const selected = window.getSelection();
        selected.removeAllRanges();
        selected.addRange(range);
      });
      const toolbar = page.getByRole('form', { name: '划词提问' });
      await toolbar.waitFor();
      await page.waitForTimeout(2350);
      assert.equal(await page.evaluate(() => window.getSelection().toString()), chapter);
      assert.ok(await toolbar.isVisible());
      await toolbar.getByRole('button', { name: '关闭划词提问' }).click();
      await mark.waitFor({ state: 'hidden' });
      await press(trigger);
      await switchTo(dense.title);
      assert.equal(await menu.count(), 0);
      await press(trigger);
      await press(menu.getByRole('button', { name: '下一页目录' }));
      const item = menu.locator('li button').first();
      assert.ok(await focused(item));
      await press(item);
      await checkJump('章节 49', dense.importText.indexOf('章节 49'), dense.importText);
      await switchTo(fallback.title);
      await context.setOffline(true);
      await page.getByText(/探索当前离线/).waitFor();
      await press(trigger);
      await shot('offline');
      const target = links.filter({ hasText: '第61段' });
      await press(target);
      const start = (paragraph.length + 2) * 60;
      await checkJump(paragraph.slice(0, 24), start, plain);
      await shot('paragraph');
      assert.deepEqual(requests.slice(before), []);
      evidence.push({
        width,
        visibleSourceIntact: true,
        duplicateOffsets: [visible.indexOf(repeated), visible.lastIndexOf(repeated)],
        offlineParagraphOffset: start,
        resumedScroll: scroll,
        keyboard: true,
        selectionSurvivedExpiry: true,
        outlineRequests: requests.length - before,
      });
      await context.close();
    }
    assert.deepEqual(errors, []);
    await writeResults(output, evidence, '\n');
    console.log('Explore reading outline verified on Chrome 1280 / 390 / 320.', output);
}

async function exploreLocalFind(args) {
  const output = resolve(args[0] ?? join(tmpdir(), 'astral-local-find'));
  const demo = args.includes('--demo');
  await using resources = new AsyncDisposableStack();
  await using runBrowser = await openBrowserRun(output);
  const errors = [];
  const evidence = [];
  const { api, owner, adminToken, server } = await startExploreReader(resources, {
    tag: 'find', username: 'findtest', demo,
  });
    const { code } = await api('auth/invitations', {});
    const other = await api(
      'auth/register',
      { username: 'findtestb', password: randomUUID(), displayName: '合成读者乙', invite: code },
      adminToken,
    );
    const create = async (data) => (await api('explore/conversations', data)).conversation;
    const sameTitle = '观测记录';
    const quote = '岸边高度相同';
    const literal = '<b>潮汐</b> [a+b]?';
    const imported =
      '甲地测量，' +
      quote +
      '。\n' +
      '𠀀[[潮位]]和水温\n'.repeat(95) +
      '乙地测量，' +
      quote +
      '。\n末段 ' +
      literal +
      ' 测量完毕。';
    const visible = imported.replaceAll('[[', '').replaceAll(']]', '');
    const root = await create({ relation: 'root', title: '海岸研究', importText: imported });
    for (const part of ['甲地测量', '乙地测量'])
      await create({
        relation: 'child',
        title: sameTitle,
        sourceConversationId: root.id,
        anchor: part,
        sourceOffset: visible.indexOf(part),
      });
    await api('explore/highlights', {
      conversationId: root.id,
      quote,
      sourceOffset: visible.indexOf(quote),
    });
    await api('explore/highlights', {
      conversationId: root.id,
      quote,
      sourceOffset: visible.lastIndexOf(quote),
    });
    const browser = await runBrowser.launch();
    for (const width of [1280, 390, 320]) {
      const mobile = width < 600;
      const context = await browser.newContext({
        viewport: { width, height: width === 320 ? 640 : 844 },
        isMobile: mobile,
        hasTouch: mobile,
        reducedMotion: mobile ? 'reduce' : 'no-preference',
        serviceWorkers: 'block',
      });
      await context.route('**/*', (route) =>
        new URL(route.request().url()).origin === server ? route.continue() : route.abort(),
      );
      await context.addInitScript(
        ({ owner, other, server }) => {
          if (location.origin === server)
            sessionStorage.setItem(
              'astral.account',
              JSON.stringify({ ...(location.search === '?other' ? other : owner), server }),
            );
        },
        { owner, other, server },
      );
      const page = await context.newPage();
      page.setDefaultTimeout(9000);
      const requests = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('request', (req) => {
        const url = new URL(req.url());
        if (
          url.pathname.startsWith('/api/explore') ||
          url.pathname.startsWith('/api/learning') ||
          url.pathname.startsWith('/api/memory')
        )
          requests.push([req.method(), url.pathname]);
      });
      const nav = page
        .getByRole('navigation')
        .getByRole('button', { name: '探索', exact: true })
        .filter({ visible: true })
        .first();
      const rail = page.locator('.explore-rail');
      const toggle = rail.getByRole('button', { name: '查找探索记录' });
      const field = rail.getByRole('searchbox');
      const result = rail.getByRole('list', { name: '查找结果' }).getByRole('button');
      const clear = rail.getByRole('button', { name: '清空查找' });
      const tree = rail.getByRole('tab', { name: '知识树' });
      const digest = rail.getByRole('tab', { name: /待消化/ });
      const card = page.locator('.explore-card[data-role=active]');
      const question = card.getByRole('textbox', { name: '探索问题' });
      const heading = (name) => card.getByRole('heading', { name, exact: true });
      const show = async () => {
        if (mobile) await page.getByRole('button', { name: '打开知识树与待消化' }).click();
        await rail.waitFor();
        if (!(await field.isVisible())) await toggle.click();
        await field.waitFor();
      };
      const shot = async (name) => {
        const fit = await rail.evaluate((el) =>
          [
            el,
            el.querySelector('.explore-rail-top'),
            el.querySelector('[role=tabpanel]:not([hidden])'),
            document.documentElement,
          ].every((n) => n.scrollWidth <= n.clientWidth),
        );
        assert.ok(fit, name + ' overflow at ' + width);
        await page.screenshot({ path: join(output, width + '-' + name + '.png') });
      };
      await page.goto(server);
      await nav.click();
      await heading(root.title).waitFor();
      if (mobile) {
        const navBox = await page.locator('.mobile-bottom-nav').boundingBox();
        const sendBox = await card.getByRole('button', { name: '发送探索问题' }).boundingBox();
        assert.ok(navBox && sendBox && sendBox.y + sendBox.height <= navBox.y);
      }
      await question.fill('保留我的问题');
      const before = requests.length;
      await show();
      assert.ok(await field.evaluate((el) => document.activeElement === el));
      const treeList = rail.getByRole('list', { name: '知识树卡片' });
      assert.equal(await treeList.getByRole('button').count(), 3);
      assert.equal(await rail.locator('.explore-tree svg path').count(), 2);
      await field.fill('   ');
      assert.ok(await treeList.isVisible());
      await field.fill('没有匹配的记录-x97');
      await rail.getByText(/没有匹配的记录，/).waitFor();
      await shot('no-match');
      assert.ok(
        await page.evaluate(
          () =>
            ![localStorage, sessionStorage].some((s) =>
              JSON.stringify(s).includes('没有匹配的记录-x97'),
            ),
        ),
      );
      await clear.click();
      assert.ok(await field.evaluate((el) => document.activeElement === el));
      await field.fill('长'.repeat(129));
      await rail.getByText(/查找词过长/).waitFor();
      await field.press('Escape');
      await treeList.waitFor();
      await field.evaluate((el) => {
        el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '观测');
        el.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true, data: '观测' }));
        el.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true }),
        );
      });
      assert.ok(await treeList.isVisible());
      await field.evaluate((el) =>
        el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '观测' })),
      );
      await result.nth(1).waitFor();
      await field.fill(sameTitle);
      assert.equal(await result.count(), 2);
      assert.match(await result.nth(1).innerText(), /乙地测量/);
      await shot('same-title');
      await field.press('ArrowDown');
      await page.keyboard.press('ArrowDown');
      assert.ok(await result.nth(1).evaluate((el) => document.activeElement === el));
      await page.keyboard.press('Enter');
      await heading(sameTitle).waitFor();
      await card.locator('.explore-anchor blockquote').filter({ hasText: '乙地测量' }).waitFor();
      await show();
      await field.fill('甲地测量');
      await result.filter({ hasText: '引用' }).click();
      await card.locator('.explore-anchor blockquote').filter({ hasText: '甲地测量' }).waitFor();
      await show();
      await field.fill(literal);
      assert.equal(await result.count(), 1);
      assert.equal(await result.locator('b').count(), 0);
      assert.equal(await result.locator('mark').textContent(), literal);
      await shot('literal');
      await result.click();
      await heading(root.title).waitFor();
      await card.locator('mark[data-jump]').filter({ hasText: literal }).waitFor();
      assert.equal(await question.inputValue(), '保留我的问题');
      await show();
      await digest.click();
      await field.fill(root.title);
      assert.equal(await result.count(), 2);
      await field.fill('岸边');
      assert.equal(await result.filter({ hasText: '甲地测量' }).count(), 1);
      await shot('excerpt');
      await result.filter({ hasText: '乙地测量' }).click();
      const mark = card.locator('mark[data-jump]').filter({ hasText: quote });
      await mark.waitFor();
      const offset = await mark.evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el.closest('[data-explore-source]'));
        range.setEndBefore(el);
        return range.toString().length;
      });
      assert.equal(offset, visible.lastIndexOf(quote));
      await show();
      await tree.click();
      await field.fill(sameTitle);
      await clear.click();
      await treeList.waitFor();
      assert.equal(await treeList.getByRole('button').count(), 3);
      await field.press('Escape');
      assert.ok(await toggle.evaluate((el) => document.activeElement === el));
      const searchRequests = requests.length - before;
      assert.equal(searchRequests, 0);
      await toggle.click();
      await field.fill('不会跨账号的词');
      await page.goto(server + '/?other');
      if (!(await page.locator('.explore-page').isVisible())) await nav.click();
      await heading('开始一次探索').waitFor();
      if (mobile) await page.getByRole('button', { name: '打开知识树与待消化' }).click();
      assert.equal(await field.count(), 0);
      await toggle.click();
      assert.equal(await field.inputValue(), '');
      await field.fill(root.title);
      await rail.getByText('暂无探索卡片。').waitFor();
      await shot('empty');
      await digest.click();
      await rail.getByText('暂无摘录。').waitFor();
      evidence.push({
        width,
        offset,
        searchRequests,
        duplicateCards: 2,
        repeatedExcerpts: 2,
        accountReset: true,
      });
      await context.close();
    }
    assert.deepEqual(errors, []);
    await writeResults(output, evidence, '\n');
    console.log('Explore local find verified on Chrome 1280 / 390 / 320.', output);
}

async function exploreReadingPosition(args) {
  const output = resolve(args[0] ?? join(tmpdir(), 'explore-reading-position'));
  await using runBrowser = await openBrowserRun(output);
  const dataDir = await mkdtemp(join(tmpdir(), 'explore-reading-db-'));
  const articleName = '潮汐观测笔记';
  const same = '同一地点，水面高度随时间变化。';
  const paragraphs = Array.from(
    { length: 90 },
    (_, i) =>
      `观测记录 ${i + 1}\n${same}在[[潮位]]达到峰值前，记录员每隔十分钟测量一次水深，并复核岸边刻度、风向和当地气压。\n\n`,
  );
  const article = paragraphs.join('');
  const startOf = (index) =>
    paragraphs.slice(0, index).join('').replaceAll('[[', '').replaceAll(']]', '').length +
    paragraphs[index].indexOf(same);
  const evidence = [];
  const errors = [];
  let app, browser;
  try {
    const adminToken = 'synthetic-reading-' + randomUUID();
    app = await createApp({
      token: adminToken,
      dataDir,
      startBriefings: false,
      startFocusRadar: false,
      startInvestmentScheduler: false,
      notifications: { start: false },
      aiConfig: {
        apiKey: 'synthetic',
        model: 'deepseek-flash',
        fetch: async () =>
          Response.json({
            choices: [
              {
                finish_reason: 'stop',
                message: { content: '合成回复：潮位变化需结合观测时刻分析。' },
              },
            ],
            usage: { prompt_tokens: 10, completion_tokens: 8 },
          }),
      },
    });
    app.server.listen(0, '127.0.0.1');
    await once(app.server, 'listening');
    const server = 'http://127.0.0.1:' + app.server.address().port;
    async function api(path, body, token) {
      const response = await fetch(server + '/api/' + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify(body),
      });
      assert.ok(response.ok, path + ' ' + response.status);
      return response.json();
    }
    const owner = await api(
      'auth/bootstrap',
      { username: 'readinga', password: randomUUID(), displayName: '合成读者甲', adminToken },
      adminToken,
    );
    const { code } = await api('auth/invitations', {}, owner.token);
    const other = await api(
      'auth/register',
      { username: 'readingb', password: randomUUID(), displayName: '合成读者乙', invite: code },
      adminToken,
    );
    browser = await runBrowser.launch();
    async function open(mobile) {
      const context = await browser.newContext({
        viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 900 },
        isMobile: mobile,
        hasTouch: mobile,
        reducedMotion: mobile ? 'reduce' : 'no-preference',
        serviceWorkers: 'block',
      });
      await context.route('**/*', (route) =>
        new URL(route.request().url()).origin === server ? route.continue() : route.abort(),
      );
      await context.addInitScript(
        ({ server, owner, other, key }) => {
          if (location.origin !== server) return;
          const params = new URLSearchParams(location.search);
          const account = params.has('second') ? other : owner;
          sessionStorage.setItem('astral.account', JSON.stringify({ ...account, server }));
          if (params.has('corrupt')) sessionStorage.setItem(key, '{bad');
          if (params.has('denied')) {
            for (const method of ['getItem', 'setItem']) {
              const real = Storage.prototype[method];
              Storage.prototype[method] = function (name, ...args) {
                if (name === key) throw new DOMException('Denied', 'SecurityError');
                return real.call(this, name, ...args);
              };
            }
          }
        },
        { server, owner, other, key: READING_KEY },
      );
      const page = await context.newPage();
      page.on('pageerror', (e) => errors.push(e.message));
      page.setDefaultTimeout(7500);
      return page;
    }
    const nav = (page, name) =>
      page.getByRole('navigation').getByRole('button', { name }).filter({ visible: true }).first();
    const body = (page) => page.getByRole('region', { name: '原文与对话' });
    async function show(page, name = articleName) {
      if (!(await page.locator('.explore-page').isVisible())) await nav(page, /^探索$/).click();
      const card = page.locator('.explore-card-active');
      await card.getByRole('heading', { name, exact: true }).waitFor();
      await card.evaluate(async (el) => {
        await Promise.all(el.getAnimations().map((animation) => animation.finished));
      });
    }
    async function switchCard(page, title) {
      const toggle = page.getByRole('button', { name: '打开知识树与待消化' });
      if (await toggle.isVisible()) await toggle.click();
      await page
        .locator('.explore-tree')
        .getByRole('button', { name: new RegExp('^' + title) })
        .click();
      await show(page, title);
    }
    async function crossPage(page) {
      await nav(page, /^工作台/).click();
      await page.locator('.explore-page').waitFor({ state: 'hidden' });
      await show(page);
    }
    const screenshot = (page, name) => page.screenshot({ path: join(output, name + '.png') });
    // Observe an independently known occurrence in the rendered DOM, never the app's stored value.
    async function line(page, index, move = false) {
      return body(page).evaluate(
        async (el, { offset, move }) => {
          const walker = document.createTreeWalker(
            el.querySelector('.explore-reading [data-explore-source]'),
            NodeFilter.SHOW_TEXT,
          );
          while (walker.nextNode()) {
            const node = walker.currentNode;
            if (offset >= node.length) {
              offset -= node.length;
              continue;
            }
            const range = document.createRange();
            range.setStart(node, offset);
            range.setEnd(node, offset + 1);
            const delta = () => range.getBoundingClientRect().top - el.getBoundingClientRect().top;
            if (move) el.scrollTop += delta() - 13;
            await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
            return {
              delta: Math.round(delta()),
              scroll: el.scrollTop,
              width: innerWidth,
              overflow:
                document.documentElement.scrollWidth > innerWidth || el.scrollWidth > el.clientWidth,
            };
          }
          throw new Error('Missing fixture offset');
        },
        { offset: startOf(index), move },
      );
    }
    async function verify(page, index, stage, move = false) {
      const value = await line(page, index, move);
      evidence.push({ stage, index, ...value });
      assert.ok(
        !value.overflow && Math.abs(value.delta - 13) <= 3 && value.scroll > 0,
        stage + ' ' + JSON.stringify(value),
      );
    }
    const top = async (page) => assert.equal(await body(page).evaluate((el) => el.scrollTop), 0);
    const desktop = await open(false);
    await desktop.goto(server);
    await nav(desktop, /^探索$/).click();
    await desktop.getByRole('heading', { name: '开始一次探索' }).waitFor();
    await screenshot(desktop, 'empty');
    const create = async (input, who = owner) =>
      (await api('explore/conversations', input, who.token)).conversation;
    const root = await create({ relation: 'root', title: articleName, importText: article });
    const alternate = await create({ relation: 'root', title: '第二篇资料', importText: article });
    await create({
      relation: 'child',
      sourceConversationId: root.id,
      anchor: same,
      sourceOffset: startOf(8),
      title: '第九段引用',
    });
    const secondRoot = await create(
      { relation: 'root', title: articleName, importText: article },
      other,
    );
    // Force the same synthetic article ID for both owners to exercise scope, not just UUID separation.
    const changed = app.store.db
      .prepare('UPDATE explore_conversations SET id=? WHERE owner=? AND id=?')
      .run(root.id, other.user.id, secondRoot.id);
    assert.equal(changed.changes, 1);
    await desktop.evaluate(
      ({ server, id }) =>
        sessionStorage.setItem('astral.explore.active:' + encodeURIComponent(server) + ':legacy', id),
      { server, id: alternate.id },
    );
    await desktop.reload();
    await show(desktop, '第二篇资料');
    await top(desktop);
    await desktop.evaluate(
      (server) =>
        sessionStorage.removeItem('astral.explore.active:' + encodeURIComponent(server) + ':legacy'),
      server,
    );
    await switchCard(desktop, articleName);
    await top(desktop);
    await body(desktop).hover();
    await desktop.mouse.wheel(0, 670);
    await desktop.waitForFunction(
      () => document.querySelector('.explore-card-body')?.scrollTop >= 665,
    );
    const wheel = await body(desktop).evaluate((el) => el.scrollTop);
    await crossPage(desktop);
    const resumed = await body(desktop).evaluate((el) => el.scrollTop);
    assert.ok(Math.abs(wheel - resumed) <= 2);
    evidence.push({ stage: 'wheel', wheel, resumed });
    await verify(desktop, 53, 'desktop-scroll', true);
    await switchCard(desktop, '第二篇资料');
    await top(desktop);
    await verify(desktop, 24, 'other-card', true);
    await switchCard(desktop, articleName);
    await verify(desktop, 53, 'card-return');
    await crossPage(desktop);
    await verify(desktop, 53, 'page-return');
    await desktop.reload();
    await show(desktop);
    await verify(desktop, 53, 'reload');
    await screenshot(desktop, 'desktop-resumed');
    await desktop.setViewportSize({ width: 390, height: 844 });
    await verify(desktop, 53, 'narrow-reflow');
    await desktop.reload();
    await show(desktop);
    await verify(desktop, 53, 'narrow-reload');
    await desktop.setViewportSize({ width: 1280, height: 900 });
    await verify(desktop, 53, 'wide-reflow');
    await switchCard(desktop, '第二篇资料');
    await verify(desktop, 24, 'second-return');
    await switchCard(desktop, '第九段引用');
    await desktop.getByRole('button', { name: /回到原文/ }).click();
    await show(desktop);
    const mark = desktop.locator('.explore-reading mark[data-jump]');
    await mark.waitFor();
    assert.equal(await mark.textContent(), same);
    const jump = await line(desktop, 8);
    assert.ok(jump.delta > 20 && jump.delta < 400, JSON.stringify(jump));
    evidence.push({ stage: 'explicit-jump', ...jump });
    await screenshot(desktop, 'explicit-jump');
    await mark.waitFor({ state: 'hidden' });
    await verify(desktop, 42, 'before-send', true);
    const composer = desktop.getByRole('textbox', { name: '探索问题' });
    await composer.fill('为什么会有周期变化？');
    await composer.press('Control+Enter');
    await desktop.getByText(/合成回复：潮位变化/).waitFor();
    await desktop.waitForFunction(() => {
      const el = document.querySelector('.explore-card-body');
      return el && el.scrollHeight - el.scrollTop - el.clientHeight < 2;
    });
    assert.ok(await composer.evaluate((el) => document.activeElement === el));
    await screenshot(desktop, 'explicit-send');
    await desktop.goto(server + '/?second');
    await show(desktop);
    await top(desktop);
    await verify(desktop, 16, 'other-account', true);
    await desktop.goto(server);
    await show(desktop);
    await verify(desktop, 42, 'account-return');
    const raw = await desktop.evaluate((key) => sessionStorage.getItem(key), READING_KEY);
    assert.ok(
      raw &&
        raw.length <= 8192 &&
        ![owner.user.id, owner.token, other.user.id, server, same, articleName, '为什么'].some(
          (value) => raw.includes(value),
        ),
    );
    await desktop.goto(server + '/?corrupt');
    await show(desktop);
    await top(desktop);
    await screenshot(desktop, 'corrupt-reset');
    await desktop.goto(server + '/?denied');
    await show(desktop);
    await verify(desktop, 39, 'storage-denied', true);
    await crossPage(desktop);
    await verify(desktop, 39, 'memory-fallback');
    const phone = await open(true);
    await phone.goto(server);
    await show(phone);
    await top(phone);
    await verify(phone, 66, 'touch-scroll', true);
    await switchCard(phone, '第二篇资料');
    await switchCard(phone, articleName);
    await verify(phone, 66, 'touch-card-return');
    await crossPage(phone);
    await verify(phone, 66, 'touch-page-return');
    await phone.reload();
    await show(phone);
    await verify(phone, 66, 'touch-reload');
    await screenshot(phone, 'phone-resumed');
    await body(phone).focus();
    await phone.keyboard.press('Home');
    await phone.waitForFunction(() => document.querySelector('.explore-card-body')?.scrollTop === 0);
    await crossPage(phone);
    await top(phone);
    assert.deepEqual(errors, []);
    await writeFile(join(output, 'positions.json'), JSON.stringify(evidence, null, 2) + '\n');
    console.log('Explore resume verified on Chrome 1280×900 and 390×844.', output);
  } finally {

    if (app?.server.listening) {
      app.server.closeAllConnections();
      await new Promise((done) => app.server.close(done));
    }
    await rm(dataDir, { recursive: true, force: true });
  }
}

export const scenarios = {
  'explore-excerpt-export': exploreExcerptExport,
  'explore-reading-outline': exploreReadingOutline,
  'explore-local-find': exploreLocalFind,
  'explore-reading-position': exploreReadingPosition,
};

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { signInContext } from '../offline-app.mjs';
import { builtPaths, openBrowserRun, openSignedInContext, startScenarioApp, writeResults } from '../lib/browser-fixture.mjs';

// Local signed-in shell, synthetic progress and transcripts. No model, mailbox or external services.
async function paResources(args) {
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
    const conversationId = randomUUID();
    const active = {
      nativeId: conversationId,
      origin: 'server',
      runtime: { backend: 'pi', projectId: null },
    };
    const choice = {
      id: '11111111-1111-4111-a111-abcd12345678',
      title: '城市与自然的观察笔记',
      active,
      segments: [active],
      updatedAt: now,
    };
    const turns = Array.from({ length: 50 }, (_, i) => ({
      id: randomUUID(),
      seq: i + 2,
      input: '第 ' + (i + 1) + ' 次观察',
      output: '观察记录已经放在这里。',
      createdAt: now,
    }));
    Object.assign(turns.at(-1), {
      input: '周日清晨适合去哪里观察鸟类？',
      output: '沿河岸向东走，日出前后可以看到白鹭觅食。\n记得带上望远镜和记录本。',
    });
    const file = { id: randomUUID(), name: '观测记录.md', bytes: 18, source: 'server' };
    turns[1].attachments = [file];
    turns[2].artifacts = [file];
    const otherFile = { ...file, id: randomUUID() };
    const longName = { ...file, id: randomUUID(), name: '附加文件'.repeat(18) + '北岸终稿.md' };
    const twin = { ...file, id: randomUUID() };
    turns[3].attachments = [otherFile, twin];
    turns[4].supplements = [
      {
        id: randomUUID(),
        input: '补充的现场照片说明' + '沿着河岸走。'.repeat(14) + '第二处浅滩',
        attachments: [longName],
      },
    ];
    const reads = [];
    turns[3].output =
      '前情回顾。下一步是画出河岸路线图。' +
      '沿河岸慢慢走到北边的木桥。'.repeat(36) +
      '在河堤旁的 Ｃａｆｅ́ 门前集合。' +
      '走过小桥后跟着路标继续往东。'.repeat(36);
    turns[6].output = '结论另存。Ｃａｆｅ́ 附近还有一座山。';
    const other = {
      ...choice,
      id: randomUUID(),
      title: '新话题',
      active: { ...active, nativeId: randomUUID() },
    };
    const errors = [],
      writes = [];
    let calendar = 0,
      older = 0,
      emptyReads = 0;
    const oldest = {
      id: randomUUID(),
      seq: 1,
      input: '最早的一次观察',
      output: '建议用 v1.2.3。',
      attachments: [{ ...file, id: randomUUID(), name: '旧版封面.png' }],
      createdAt: now,
    };
    const root = page.locator('.pa-conversation');
    const button = (name, container = root) => container.getByRole('button', { name, exact: true });
    const trigger = button('星屿，查看活动');
    const drawer = root.getByRole('dialog', { name: '对话资料' });
    const summary = (name) => drawer.locator('summary').filter({ hasText: name });
    const open = async (name = '对话资料') => {
      await trigger.click();
      await button(name, root.getByRole('dialog', { name: '活动' })).click();
    };
    const shot = async (name) => {
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: join(output, width + '-' + name + '.png') });
      assert.ok(
        await page.evaluate(
          () =>
            document.body.scrollWidth <= innerWidth + 1 &&
            [...document.querySelectorAll('dialog[open],.pa-header,.pa-composer')].every(
              (el) => el.scrollWidth <= el.clientWidth + 1,
            ),
        ),
        name + ' no overflow',
      );
    };
    const cdp = await context.newCDPSession(page);
    async function swipe(x, y, dx, dy = 0) {
      const event = (type, i) =>
        cdp.send('Input.dispatchTouchEvent', {
          type,
          touchPoints:
            i === null
              ? []
              : [{ x: Math.round(x + (dx * i) / 6), y: Math.round(y + (dy * i) / 6), id: 3 }],
        });
      await event('touchStart', 0);
      for (let i = 1; i <= 6; i++) await event('touchMove', i);
      await event('touchEnd', null);
      await page.waitForTimeout(120);
    }
    const home = async () => {
      await page.keyboard.press('Escape');
      await drawer.waitFor({ state: 'detached' });
    };
    let resumeOlder;
    const pendingOlder = new Promise((resolve) => {
      resumeOlder = resolve;
    });
    let releaseDismissed;
    const afterClose = new Promise((resolve) => {
      releaseDismissed = resolve;
    });
    page.on('pageerror', (e) => errors.push(e.message));
    await context.route('**/*', async (route) => {
      const req = route.request();
      const { origin, pathname: path } = new URL(req.url());
      if (origin !== app.server) {
        errors.push('external');
        return route.abort();
      }
      const json = (json, status = 200) => route.fulfill({ json, status });
      if (path === '/api/assistant/conversations') return json({ conversations: [choice, other] });
      if (path === '/api/pi/conversations/' + other.active.nativeId) {
        if (++emptyReads === 1) return json({ error: '读取失败' }, 503);
        return json({ turns: [] });
      }
      if (
        path === '/api/pi/conversations/' + conversationId &&
        new URL(req.url()).searchParams.has('before')
      ) {
        if (new URL(req.url()).searchParams.get('before') !== '2') errors.push('wrong cursor');
        if (++older === 1) return json({ error: '读取失败' }, 503);
        if (older === 3) await pendingOlder;
        if (older === 6) await afterClose;
        if (older > 6) return json({ turns: [] });
        if (older === 4) return json({ error: '暂时无法读取第一页' }, 503);
        return json({ turns: [oldest] });
      }
      if (path === '/api/pi/conversations/' + conversationId) return json({ turns });
      if (path.startsWith('/api/pi/conversations/' + conversationId + '/files/')) {
        const id = path.split('/').at(-1);
        reads.push(id);
        if (reads.length === 1) return json({ error: '暂时未能读取附件' }, 503);
        if (id === file.id || id === otherFile.id)
          return route.fulfill({
            body: id === file.id ? '本地附件试读' : '原稿附件试读',
            contentType: 'text/plain',
          });
        return json({ error: '未找到文件' }, 404);
      }
      if (path === '/api/superagent/agenda') {
        if (++calendar === 1) return json({ error: '模拟离线' }, 503);
        return json({
          items: [
            {
              id: randomUUID(),
              kind: 'event',
              title: '河岸采风',
              date: '2099-06-01',
              time: '14:00',
              done: false,
            },
          ],
        });
      }
      if (req.method() !== 'GET' && /^\/api\/(pi|superagent|personal-agent)\//.test(path)) {
        writes.push(path);
        return json({}, 409);
      }
      return route.continue();
    });
    try {
      await page.goto(app.server);
      await trigger.waitFor();
      assert.equal(await root.locator('.pa-mode,.pa-preferences,.pa-quick').count(), 0);
      await open('切换会话');
      await root.getByRole('button', { name: /城市与自然/ }).click();
      await root.getByText(turns.at(-1).input).waitFor();
      await shot('home');
      const stream = root.locator('.pa-stream');
      const rect = await stream.boundingBox();
      const y = Math.round(rect.y + rect.height * 0.49);
      if (phone) {
        await swipe(width - 4, y, -150);
        await swipe(width - 62, y, -25);
        await swipe(width - 62, y, -70, 119);
        assert.equal(await drawer.count(), 0);
        await swipe(width - 65, y, -158);
      } else await button('打开对话资料').click();
      await drawer.waitFor();
      await summary('对话纪要').waitFor();
      await shot('drawer');
      assert.equal(calendar, 0);
      assert.match(await summary('文件').innerText(), /4/);
      await summary('文件').click();
      const sources = drawer.locator('.pa-file-source');
      assert.equal(await sources.count(), 4);
      assert.match(await sources.first().innerText(), /补充的现场照片说明/);
      assert.match(await sources.nth(1).innerText(), /附件 1.*第 4 次观察/);
      assert.match(await sources.nth(2).innerText(), /附件 2.*第 4 次观察/);
      assert.match(await sources.nth(3).innerText(), /第 3 次观察/);
      const originals = drawer.getByRole('button', { name: /^预览 观测记录.md/ });
      assert.equal(await originals.count(), 3);
      assert.equal(
        await originals.evaluateAll(
          (els) => new Set(els.map((el) => el.getAttribute('aria-label'))).size,
        ),
        3,
      );
      assert.ok(
        await drawer
          .locator('.chat-file-copy')
          .evaluateAll((els) =>
            els.every(
              (el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().height < 24,
            ),
          ),
      );
      assert.ok(
        await drawer
          .locator('.chat-file-name')
          .first()
          .evaluate(
            (el) => el.lastChild.textContent === '.md' && el.scrollWidth <= el.clientWidth + 1,
          ),
      );
      assert.notEqual(
        await originals.first().getAttribute('aria-label'),
        await originals.last().getAttribute('aria-label'),
      );
      assert.deepEqual(reads, []);
      await shot('file-sources');
      const fileQuery = drawer.getByRole('searchbox', { name: '查找文件名或关联提问' });
      const source = drawer.getByRole('combobox', { name: '文件来源' });
      const startFind = button('查找文件', drawer);
      await startFind.click();
      await page.waitForFunction(
        () => document.activeElement?.getAttribute('aria-label') === '查找文件名或关联提问',
      );
      assert.deepEqual(await source.locator('option').allTextContents(), [
        '全部来源',
        '我上传的',
        '星屿回复',
        '我的补充',
      ]);
      await fileQuery.fill('观测　.MD');
      await source.selectOption('supplement');
      await drawer.getByText('已加载的文件中没有匹配。').waitFor();
      assert.equal(await sources.count(), 0);
      assert.equal(await source.inputValue(), 'supplement');
      await shot('file-empty');
      await fileQuery.fill('照片　.md');
      assert.equal(await sources.count(), 1);
      assert.match(await sources.innerText(), /现场照片说明/);
      await fileQuery.fill('北岸 浅滩');
      const nameLine = drawer.locator('.chat-file-name');
      assert.equal(await nameLine.locator('mark').textContent(), '北岸');
      assert.ok(
        await nameLine.evaluate(
          (el) =>
            el.textContent.endsWith('.md') &&
            el.scrollWidth <= el.clientWidth + 1 &&
            el.clientHeight <= 66,
        ),
      );
      assert.equal(await sources.locator('mark').textContent(), '浅滩');
      assert.ok(
        await sources.locator('mark').evaluate((el) => {
          const r = el.getBoundingClientRect(),
            b = el.closest('span').getBoundingClientRect();
          return r.right <= b.right + 1 && r.bottom <= b.bottom + 1;
        }),
      );
      await shot('file-deep-match');
      await button('重置筛选', drawer).click();
      assert.equal(await source.inputValue(), 'all');
      assert.equal(await fileQuery.inputValue(), '');
      assert.equal(await sources.count(), 4);
      await source.selectOption('upload');
      await fileQuery.fill('４   观测');
      assert.equal(await sources.count(), 2);
      assert.deepEqual(await drawer.locator('.chat-file-copy').allTextContents(), [
        '同名 1',
        '同名 2',
      ]);
      if (width === 320) await page.setViewportSize({ width, height: 390 });
      await page.waitForFunction(() => {
        const field = document.querySelector('.pa-file-filters input');
        const dialog = field.closest('dialog');
        return (
          field.getBoundingClientRect().top >=
            dialog.querySelector('header').getBoundingClientRect().bottom - 1 &&
          dialog.querySelector('.pa-file-source').getBoundingClientRect().bottom <=
            dialog.getBoundingClientRect().bottom + 1
        );
      });
      assert.ok(
        await source.evaluate((el) => {
          const style = getComputedStyle(el);
          const ctx = document.createElement('canvas').getContext('2d');
          ctx.font = style.fontSize + ' ' + style.fontFamily;
          const available =
            el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
          return (
            parseFloat(style.fontSize) >= 16 &&
            el.clientHeight >= 42 &&
            Array.from(el.options).every((o) => ctx.measureText(o.textContent).width <= available)
          );
        }),
      );
      await shot('file-filtered');
      if (width === 320) await page.setViewportSize({ width, height });
      await sources.nth(1).click();
      await stream
        .locator('[data-chat-file="server:' + twin.id + '"] .chat-file-preview:focus')
        .waitFor();
      await button('回到文件').click();
      await sources.nth(1).waitFor();
      assert.equal(await source.inputValue(), 'upload');
      assert.equal(await fileQuery.inputValue(), '４   观测');
      assert.ok(await sources.nth(1).evaluate((el) => el === document.activeElement));
      await shot('file-return');
      await fileQuery.focus();
      await page.keyboard.press('Escape');
      assert.equal(await fileQuery.inputValue(), '');
      assert.equal(await source.inputValue(), 'upload');
      await page.keyboard.press('Escape');
      assert.ok(await startFind.evaluate((el) => el === document.activeElement));
      assert.equal(await sources.count(), 4);
      assert.deepEqual(reads, []);
      assert.equal(older, 0);
      await originals.last().click();
      const preview = drawer.getByRole('dialog', { name: '观测记录.md' });
      await preview.getByText('暂时未能读取附件').waitFor();
      await shot('file-error');
      await button('重新读取文件', preview).click();
      await preview.getByText('本地附件试读').waitFor();
      await shot('preview');
      await page.keyboard.press('Escape');
      await preview.waitFor({ state: 'detached' });
      assert.ok(await drawer.isVisible());
      assert.ok(await originals.last().evaluate((el) => el === document.activeElement));
      await originals.first().click();
      await preview.getByText('原稿附件试读').waitFor();
      await page.keyboard.press('Escape');
      await preview.waitFor({ state: 'detached' });
      assert.deepEqual(reads, [file.id, file.id, otherFile.id]);
      for (const [i, turn, doc] of [
        [3, turns[2], file],
        [2, turns[3], twin],
        [1, turns[3], otherFile],
        [0, turns[4], longName],
      ]) {
        await sources.nth(i).focus();
        await page.keyboard.press('Enter');
        await drawer.waitFor({ state: 'hidden' });
        const target = stream.locator('[data-turn="' + turn.id + '"] .chat-file-preview:focus');
        await target.waitFor();
        assert.ok((await target.getAttribute('aria-label')).includes(doc.name));
        assert.equal(
          await target.evaluate((el) => el.closest('[data-chat-file]').dataset.chatFile),
          'server:' + doc.id,
        );
        assert.ok(
          await target.evaluate((el) => {
            const r = el.getBoundingClientRect(),
              frame = el.closest('.pa-stream').getBoundingClientRect();
            return r.top >= frame.top && r.bottom <= frame.bottom;
          }),
        );
        if (i === 1) await shot('file-target');
        if (i === 2) await page.keyboard.press('Escape');
        else await button('回到文件').click();
        await sources.nth(i).waitFor();
        await page.waitForFunction(
          (i) => document.querySelectorAll('.pa-file-source')[i] === document.activeElement,
          i,
        );
      }
      assert.deepEqual(reads, [file.id, file.id, otherFile.id]);
      await summary('文件').click();
      await summary('日程').click();
      await drawer.getByText('日程暂时无法读取。', { exact: false }).waitFor();
      await button('重试', drawer).click();
      await drawer.getByText('河岸采风').waitFor();
      await shot('agenda');
      await summary('日程').click();
      await summary('对话纪要').click();
      const search = drawer.getByRole('searchbox', { name: '查找已加载的纪要' });
      await search.fill('４   次观察 café');
      const found = button('定位原文 第 4 次观察', drawer);
      await found.locator('mark').waitFor();
      const wholeWord = async (mark) => {
        assert.equal(await mark.textContent(), 'Ｃａｆｅ́');
        const bounds = await mark.evaluate((el) => {
          const style = getComputedStyle(el);
          const ctx = document.createElement('canvas').getContext('2d');
          ctx.font = style.fontSize + ' ' + style.fontFamily;
          const word = ctx.measureText(el.textContent);
          return {
            ink: word.actualBoundingBoxRight,
            width: word.width,
            pad: parseFloat(style.paddingInlineEnd),
          };
        });
        assert.ok(bounds.ink <= bounds.width + bounds.pad, JSON.stringify(bounds));
        assert.equal(
          await mark.evaluate((el) => {
            const range = document.createRange();
            range.selectNodeContents(el);
            return new Set(Array.from(range.getClientRects(), (rect) => Math.round(rect.top))).size;
          }),
          1,
          'short word stays on one line',
        );
      };
      await wholeWord(found.locator('mark'));
      assert.match(await found.innerText(), /河堤旁/);
      assert.equal(await drawer.locator('.pa-minute:visible').count(), 1);
      assert.equal(older, 0);
      if (width === 320) await page.setViewportSize({ width, height: 390 });
      await page.evaluate(
        () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
      );
      assert.ok(
        await found.evaluate((el) => {
          const drawer = el.closest('dialog');
          const input = drawer.querySelector('.pa-material-find').getBoundingClientRect();
          return (
            input.top >= drawer.querySelector('header').getBoundingClientRect().bottom &&
            el.getBoundingClientRect().bottom <= drawer.getBoundingClientRect().bottom
          );
        }),
        'field and first result clear the sticky header and keyboard',
      );
      await shot('full-match');
      if (width === 320) await page.setViewportSize({ width, height });
      await found.click();
      await drawer.waitFor({ state: 'detached' });
      const marked = stream.locator('[data-turn="' + turns[3].id + '"] mark[data-pa-hit]');
      const inView = async () => {
        await marked.waitFor();
        await wholeWord(marked);
        assert.ok(
          await marked.evaluate((el) => {
            const box = el.closest('.pa-stream').getBoundingClientRect();
            const rect = el.getBoundingClientRect();
            return rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1;
          }),
        );
      };
      await inView();
      await shot('full-source');
      await button('回到查找结果').click();
      await marked.waitFor({ state: 'detached' });
      await found.waitFor();
      assert.equal(await search.inputValue(), '４   次观察 café');
      await page.waitForFunction(
        () => document.activeElement?.getAttribute('aria-label') === '定位原文 第 4 次观察',
      );
      await shot('full-return');
      const long = '沿河岸慢慢走到北边的木桥。'.repeat(8);
      await search.fill(long);
      assert.equal(await found.locator('mark').textContent(), long);
      assert.ok(await found.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
      await shot('long-match');
      // With text in a native search box, Escape clears it before closing the dialog.
      await page.keyboard.press('Escape');
      assert.equal(await search.inputValue(), '');
      assert.ok(await drawer.isVisible());
      await home();
      await open();
      await summary('对话纪要').click();
      assert.equal(await search.inputValue(), '');
      await button('记为重点备忘 第 4 次观察', drawer).click();
      await drawer.getByText('下一步是画出河岸路线图。').first().waitFor();
      const others = [8, 9, 10, 11, 12, 13, 14];
      for (const n of others) await button('记为重点备忘 第 ' + n + ' 次观察', drawer).click();
      await summary('对话纪要').click();
      await summary('重点备忘').click();
      await button('移出重点备忘 第 4 次观察', drawer).waitFor();
      await shot('pinned');
      const markedSearch = drawer.getByRole('searchbox', { name: '查找已加载的备忘' });
      await markedSearch.fill('café');
      assert.equal(await drawer.locator('.pa-minute:visible').count(), 1);
      await wholeWord(found.locator('mark'));
      await shot('pinned-match');
      await found.click();
      await inView();
      await page.keyboard.press('Escape');
      await found.waitFor();
      assert.equal(await markedSearch.inputValue(), 'café');
      await button('清空查找', drawer).click();
      for (const n of others) await button('移出重点备忘 第 ' + n + ' 次观察', drawer).click();
      await button('加载更早的资料', drawer).click();
      await button('重新读取资料', drawer).waitFor();
      await button('移出重点备忘 第 4 次观察', drawer).waitFor();
      await button('重新读取资料', drawer).click();
      await drawer.getByText('建议用 v1.2.3。').waitFor({ state: 'attached' });
      assert.equal(older, 2);
      assert.match(await summary('对话纪要').innerText(), /51/);
      await summary('文件').click();
      await startFind.click();
      await fileQuery.fill('封面');
      assert.equal(await sources.count(), 1);
      await drawer.locator('.pa-file-item .kind-image').waitFor();
      assert.equal(await drawer.locator('.pa-file-item .chat-file-thumbnail').count(), 0);
      await fileQuery.fill('仅在更早页查找的不存在文件');
      await drawer.getByText('已查至最早，没有匹配的文件。').waitFor();
      await summary('文件').click();
      await summary('对话纪要').click();
      await search.fill('１.２.３');
      assert.deepEqual(
        await search.evaluate((input) => [
          getComputedStyle(input).outlineStyle,
          getComputedStyle(input.parentElement).outlineStyle,
          getComputedStyle(input.parentElement).outlineWidth,
        ]),
        ['none', 'solid', '2px'],
      );
      await shot('matched');
      await button('记为重点备忘 最早的一次观察', drawer).click();
      await search.fill('一个不存在的段落');
      assert.equal(await drawer.getByRole('button', { name: /记为重点备忘/ }).count(), 0);
      await search.fill('');
      await summary('对话纪要').click();
      await drawer.locator('h2').scrollIntoViewIfNeeded();
      if (phone) {
        const r = await drawer.locator('h2').boundingBox();
        await swipe(r.x + 12, r.y + 8, 150);
        await drawer.waitFor({ state: 'detached' });
      } else await home();
      await open();
      await summary('重点备忘').click();
      await button('定位原文 第 4 次观察', drawer).click();
      await drawer.waitFor({ state: 'detached' });
      await page.waitForFunction((id) => {
        const el = document.querySelector('[data-turn="' + id + '"]');
        if (!el) return false;
        const { top, bottom } = el.getBoundingClientRect();
        return bottom > 60 && top < innerHeight - 75;
      }, turns[3].id);
      await open('切换会话');
      await root.getByRole('button', { name: /新话题/ }).click();
      await open();
      await button('重新读取资料', drawer).click();
      await summary('对话纪要').click();
      await drawer.getByText('还没有可整理的对话。').waitFor();
      assert.equal(emptyReads, 2);
      await summary('对话纪要').click();
      await summary('重点备忘').click();
      await drawer.getByText(/在对话纪要里点书签/).waitFor();
      assert.equal(await drawer.getByText(/第 4 次观察/).count(), 0);
      await home();
      await open('切换会话');
      await root.getByRole('button', { name: /城市与自然/ }).click();
      await root.getByText(turns.at(-1).input).waitFor();
      await open();
      await summary('重点备忘').click();
      const recover = button('找回已标记的原文', drawer);
      await recover.waitFor();
      assert.equal(older, 2, 'opening bookmarks never fetches more pages by itself');
      assert.equal(await button('移除标记', drawer).count(), 0);
      await shot('recovery');
      const inflight = page.waitForRequest((r) => r.url().includes('before=2'));
      await recover.click();
      await inflight;
      await button('停止查找', drawer).click();
      resumeOlder();
      await recover.click();
      await button('重新读取资料', drawer).waitFor();
      await button('移出重点备忘 第 4 次观察', drawer).waitFor();
      await button('重新读取资料', drawer).click();
      await button('定位原文 最早的一次观察', drawer).waitFor();
      assert.equal(older, 5);
      await shot('restored');
      await button('定位原文 最早的一次观察', drawer).click();
      await page.waitForFunction((id) => {
        const r = document.querySelector('[data-turn="' + id + '"]')?.getBoundingClientRect();
        return r && r.top >= 0 && r.bottom <= innerHeight;
      }, oldest.id);
      // Only a complete read can prove that a stored reference is unavailable.
      await open('切换会话');
      await root.getByRole('button', { name: /新话题/ }).click();
      await open('切换会话');
      await root.getByRole('button', { name: /城市与自然/ }).click();
      await root.getByText(turns.at(-1).input).waitFor();
      await open();
      await summary('重点备忘').click();
      const pending = page.waitForRequest((r) => r.url().includes('before=2'));
      await recover.click();
      await pending;
      await home();
      releaseDismissed();
      await open();
      await summary('重点备忘').click();
      await recover.click();
      await button('移除标记', drawer).click();
      await button('取消', drawer).click();
      assert.match(await summary('重点备忘录').innerText(), /2/);
      await button('移除标记', drawer).click();
      await shot('remove');
      await button('确认移除', drawer).click();
      assert.match(await summary('重点备忘录').innerText(), /1/);
      await button('定位原文 第 4 次观察', drawer).waitFor();
      assert.equal(older, 7);
      await home();
      await open('设置');
      const settings = root.getByRole('dialog', { name: '设置' });
      await settings.locator('summary').filter({ hasText: '星屿发送偏好' }).waitFor();
      assert.equal(await settings.locator('details[open]').count(), 0);
      await settings.locator('summary').filter({ hasText: '星屿发送偏好' }).click();
      await settings.getByRole('group', { name: '发送偏好' }).waitFor();
      await shot('settings');
      assert.deepEqual(writes, []);
      assert.deepEqual(errors, []);
      results.push({
        width,
        height,
        theme,
        method: phone ? 'touch' : 'button',
        exactPassage: true,
        fileSources: true,
        fileLookup: true,
        calendar,
        older,
        emptyReads,
        writes,
        errors,
      });
      console.log('PASS', width);
    } catch (error) {
      await page.screenshot({ path: join(output, width + '-failure.png') }).catch(() => {});
      throw error;
    } finally {
      resumeOlder();
      releaseDismissed();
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

// Only the transcript is synthetic. Planning, revision checks, agenda and receipts
// go through the application's local HTTP handlers with a fresh SQLite account.
async function paMaterialFocus(args) {
  const { distDir, output: out } = builtPaths(args, 'out/pa-material-focus');
  await using runBrowser = await openBrowserRun(out);
  const results = [];
  const browser = await runBrowser.launch();
  async function check(width, height, theme) {
    await using app = await startScenarioApp({ distDir, tag: 'material-focus' });
    const phone = width < 700;
    const context = await openSignedInContext(browser, {
      viewport: { width, height },
      hasTouch: phone,
      isMobile: phone,
      reducedMotion: phone ? 'reduce' : 'no-preference',
    }, { ...app, theme });
    const page = await context.newPage();
    page.setDefaultTimeout(6500);
    const root = page.locator('.pa-conversation');
    const drawer = root.getByRole('dialog', { name: '对话资料' });
    const plan = root.locator('.pa-plan');
    const button = (name, scope = drawer) => scope.getByRole('button', { name, exact: true });
    const group = (name) => drawer.locator('summary').filter({ hasText: name });
    const pick = (name) => drawer.getByRole('checkbox', { name, exact: true });
    const open = async () => {
      await button('打开对话资料', root).click();
      await group('对话纪要').waitFor();
    };
    const shot = async (name) => {
      await page.evaluate(() => document.fonts.ready);
      // Let the resized scrollport, keyboard and reading controls finish layout.
      await page.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))),
          ),
      );
      await page.screenshot({ path: join(out, width + '-' + name + '.png'), animations: 'disabled' });
      assert.deepEqual(
        await page.evaluate(() =>
          [
            document.documentElement,
            ...document.querySelectorAll(
              'dialog[open],.pa-focus,.pa-focus-body,.pa-focus-actions,.pa-plan',
            ),
          ]
            .filter((el) => el.scrollWidth > el.clientWidth + 1)
            .map((el) => [el.className, el.scrollWidth, el.clientWidth]),
        ),
        [],
        name + ' overflow',
      );
    };
    const history = randomUUID();
    const active = {
      nativeId: history,
      origin: 'server',
      runtime: { backend: 'pi', projectId: null },
    };
    const now = new Date().toISOString();
    const turns = [
      ['准备一份记录表', '包括时间、天气和鸟种三个字段。'],
      ['从哪里出发？', '从北门沿河岸走到木桥。'],
      ['沿途有哪些地方可以避雨？', '旧码头的长廊可以避雨。'],
      ['周日去哪里观察鸟类？', '去芦苇滩看白鹭，记得带望远镜。'],
    ].map(([input, output], i) => ({ id: randomUUID(), seq: i + 1, input, output, createdAt: now }));
    const conversation = {
      id: randomUUID(),
      title: '河岸观察笔记',
      active,
      segments: [active],
      updatedAt: now,
    };
    const errors = [],
      posts = [],
      commits = [];
    const read = async () => {
      const response = await fetch(app.server + '/api/superagent/agenda', {
        headers: { Authorization: 'Bearer ' + app.owner.token },
      });
      assert.equal(response.status, 200);
      return (await response.json()).items;
    };
    try {
      const before = await read();
      page.on('pageerror', (e) => errors.push(e.message));
      await context.route('**/*', async (route) => {
        const req = route.request();
        const { origin, pathname } = new URL(req.url());
        if (origin !== app.server) {
          errors.push('external');
          return route.abort();
        }
        if (req.method() === 'GET' && pathname === '/api/assistant/conversations')
          return route.fulfill({ json: { conversations: [conversation] } });
        if (req.method() === 'GET' && pathname === '/api/pi/conversations/' + history)
          return route.fulfill({ json: { turns } });
        if (req.method() !== 'GET') {
          if (pathname === '/api/personal-agent/runs') {
            posts.push(req.postDataJSON());
            const actual = await route.fetch();
            if (posts.length === 1 && actual.status() === 202)
              return route.fulfill({ status: 503, json: { error: '合成丢回执' } });
            return route.fulfill({ response: actual });
          }
          if (/^\/api\/personal-agent\/runs\/[^/]+\/confirm$/.test(pathname))
            commits.push(req.postDataJSON());
          else if (
            /^\/api\/(pi|assistant\/conversations|superagent|personal-agent)\//.test(pathname)
          ) {
            errors.push(pathname);
            return route.abort();
          }
        }
        return route.continue();
      });
      await page.goto(app.server);
      await button('星屿，查看活动', root).click();
      await button('切换会话', root).click();
      await root.getByRole('button', { name: /河岸观察笔记/ }).click();
      await root.getByText(turns.at(-1).input, { exact: true }).waitFor();
      await open();
      await group('对话纪要').click();
      await button('记为重点备忘 从哪里出发？').click();
      await group('对话纪要').click();
      await group('重点备忘录').click();
      await button('安排时间').click();
      await pick(turns[1].input).check();
      await button('对话纪要').click();
      assert.ok(await pick(turns[1].input).isChecked());
      await pick(turns[2].input).check();
      await pick(turns[3].input).check();
      assert.ok(await pick(turns[0].input).isDisabled());
      await shot('pick');
      await button('下一步 · 3/3').click();
      const title = drawer.getByRole('textbox', { name: '第 1 项短标题' });
      const duration = drawer.getByRole('combobox', { name: '第 1 项时长' });
      const preview = button('预览安排');
      await title.fill(' ');
      assert.ok(await preview.isDisabled());
      await title.fill('确认河岸集合位置');
      await title.press('Enter');
      assert.equal(posts.length, 0);
      await duration.selectOption('120');
      assert.equal(await duration.inputValue(), '120');
      await shot('longest-duration');
      await duration.selectOption('20');
      await drawer.getByRole('textbox', { name: '第 2 项短标题' }).fill('标记雨天备选');
      await drawer.getByRole('textbox', { name: '第 3 项短标题' }).fill('核对观测设备');
      await drawer.getByText('共 50 分钟').waitFor();
      await button('放弃草稿').click();
      await button('继续编辑').click();
      if (width === 320) {
        await title.focus();
        await page.setViewportSize({ width, height: 364 });
        const inside = async () =>
          page.waitForFunction(() => {
            const box = document.querySelector('.pa-focus-body').getBoundingClientRect();
            const field = document.activeElement.getBoundingClientRect();
            return box.bottom < 364 && field.top >= box.top && field.bottom <= box.bottom;
          });
        await inside();
        await shot('keyboard');
        await drawer.getByRole('textbox', { name: '第 3 项短标题' }).focus();
        await inside();
        await shot('keyboard-last');
        await page.setViewportSize({ width, height });
      }
      await page.keyboard.press('Escape');
      await button('下一步 · 3/3').waitFor();
      await button('关闭详情').click();
      await open();
      await group('对话纪要').click();
      await button('继续安排 · 3').click();
      assert.equal(await title.inputValue(), '确认河岸集合位置');
      assert.ok(
        await title.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
        '8 CJK characters fit at rest',
      );
      assert.equal(await duration.inputValue(), '20');
      await shot('edit');
      await preview.click();
      await drawer.getByRole('alert').waitFor();
      assert.ok(
        await drawer
          .getByRole('alert')
          .evaluate((el) => el.getBoundingClientRect().bottom < innerHeight),
      );
      assert.equal((await read()).length, before.length);
      assert.equal(commits.length, 0);
      await shot('retry');
      await preview.click();
      await drawer.waitFor({ state: 'hidden' });
      const confirm = button('全部加入日程 · 3 项', plan);
      await confirm.waitFor();
      assert.equal(posts.length, 2);
      const picker = plan.getByRole('combobox', { name: '调整总时长' });
      await picker.waitFor();
      assert.equal(await picker.inputValue(), '50');
      await picker.selectOption('120');
      assert.equal(await picker.inputValue(), '120');
      assert.equal(await plan.locator('.pa-plan-confirm').count(), 0);
      await button('取消', plan).click();
      assert.equal(await picker.inputValue(), '50');
      assert.equal(posts.length, 2);
      await picker.selectOption('custom');
      const custom = plan.getByRole('textbox', { name: '自定义总时长（分钟）' });
      const adjust = button('预览调整', plan);
      assert.equal(await confirm.count(), 0);
      assert.equal(await custom.evaluate((el) => document.activeElement === el), true);
      assert.equal(await custom.getAttribute('inputmode'), 'numeric');
      assert.equal(
        (await custom.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))) >= 16,
        true,
      );
      for (const value of ['', '4', '481', '45.5', '50', '1e2']) {
        await custom.fill(value);
        assert.ok(await adjust.isDisabled(), value);
        await custom.press('Enter');
      }
      await shot('budget-invalid');
      await custom.press('Escape');
      assert.equal(await picker.inputValue(), '50');
      assert.equal(await picker.evaluate((el) => el === document.activeElement), true);
      assert.equal(posts.length, 2);
      await picker.selectOption('custom');
      await custom.fill('３７');
      if (width === 320) await page.setViewportSize({ width, height: 372 });
      await shot('budget-custom');
      const clipped = await plan.evaluate((el) => {
        const frame = el.closest('.pa-stream').getBoundingClientRect();
        return [...el.querySelectorAll('header,select,header button,form input,form button')].flatMap(
          (node) => {
            const rect = node.getBoundingClientRect();
            return rect.top >= frame.top - 1 &&
              rect.bottom <= frame.bottom + 1 &&
              rect.height >= 44 &&
              rect.left >= frame.left &&
              rect.right <= frame.right
              ? []
              : [{ field: node.tagName, box: rect.toJSON(), frame: frame.toJSON() }];
          },
        );
      });
      assert.deepEqual(
        clipped,
        [],
        'keep date, picker, close, entry and preview fully visible above keyboard',
      );
      if (width === 320) await page.setViewportSize({ width, height });
      await custom.press('Enter');
      await plan.getByText('从 50 分钟调整到 37 分钟').waitFor();
      assert.equal(posts.length, 3);
      assert.equal(posts[2].budget, 37);
      assert.equal(posts[2].parentId, posts[0].id);
      assert.equal(posts[2].focus, undefined);
      assert.equal(await picker.inputValue(), '37');
      assert.equal(await picker.locator('option[value="50"]').innerText(), '50 分钟 · 原');
      assert.equal(await plan.getByText('未排入 · 第 3 项 核对观测设备').count(), 0);
      await plan.getByText('暂缓 · 第 3 项 核对观测设备', { exact: true }).waitFor();
      assert.equal(await plan.locator('.pa-plan-selected').count(), 2);
      await shot('budget-compare');
      await picker.selectOption('custom');
      await custom.fill('5');
      await adjust.click();
      await plan.getByText('从 50 分钟调整到 5 分钟').waitFor();
      await plan.getByText('最短一项需要 15 分钟，请增加总时长。').waitFor();
      assert.equal(posts[3].parentId, posts[0].id);
      assert.equal(await plan.locator('.pa-plan-confirm').count(), 0);
      await shot('budget-empty');
      const emptyFrame = await plan.evaluate((el) => {
        const box = el.closest('.pa-stream').getBoundingClientRect();
        const header = el.querySelector('header').getBoundingClientRect();
        const footer = el.querySelector('footer').getBoundingClientRect();
        return { top: header.top - box.top, bottom: footer.bottom - box.top, height: box.height };
      });
      assert.ok(
        emptyFrame.top >= -1 && emptyFrame.bottom <= emptyFrame.height + 1,
        JSON.stringify(emptyFrame),
      );
      await button('返回原方案', plan).click();
      await confirm.waitFor();
      assert.equal(await picker.inputValue(), '50');
      assert.equal(await plan.locator('.pa-plan-selected').count(), 3);
      assert.equal(commits.length, 0);
      assert.equal((await read()).length, before.length);
      assert.deepEqual(posts[0], posts[1]);
      assert.deepEqual(posts[0].focus, [
        { title: '确认河岸集合位置', cost: 20 },
        { title: '标记雨天备选', cost: 15 },
        { title: '核对观测设备', cost: 15 },
      ]);
      const sent = JSON.stringify(posts);
      for (const t of turns)
        for (const value of [history, t.id, t.output, t.input]) assert.ok(!sent.includes(value));
      assert.equal(await plan.locator('.pa-plan-selected').count(), 3);
      assert.equal((await read()).length, before.length);
      assert.equal(commits.length, 0);
      await shot('preview');
      await confirm.click();
      await plan.getByText('已加入日程 · 3 项').waitFor();
      assert.equal(await picker.count(), 0);
      assert.deepEqual(
        commits.map((c) => c.count),
        [3],
      );
      const after = await read();
      assert.equal(after.length, before.length + 3);
      for (const item of posts[0].focus)
        assert.equal(after.filter((a) => a.title === '专注 · ' + item.title).length, 1);
      await shot('receipt');
      await open();
      await group('重点备忘录').click();
      await button('安排时间').waitFor();
      await button('移出重点备忘 从哪里出发？').waitFor();
      await button('安排时间').click();
      await pick(turns[1].input).check();
      await button('下一步 · 1/3').click();
      await button('放弃草稿').click();
      await button('确认放弃').click();
      await button('安排时间').waitFor();
      assert.equal(posts.length, 4);
      assert.equal(commits.length, 1);
      assert.deepEqual(errors, []);
      results.push({
        width,
        height,
        theme,
        plans: new Set(posts.map((p) => p.id)).size,
        tries: posts.length,
        commits: commits.length,
        inserted: after.length - before.length,
        errors,
      });
      console.log('PASS', width);
    } catch (error) {
      await page.screenshot({ path: join(out, width + '-failure.png') }).catch(() => {});
      throw error;
    } finally {
      await context.close();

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

    await writeResults(out, results);
  }
}

// Real PA and agenda routes, isolated local SQLite and synthetic dates.
async function paMaterialAgenda(args) {
  const { distDir, output: out } = builtPaths(args, 'out/pa-material-agenda');
  await using runBrowser = await openBrowserRun(out);
  const browser = await runBrowser.launch();
  const results = [];
  async function check(width, height, theme, timezoneId) {
    await using app = await startScenarioApp({ distDir, tag: 'paagenda' });
    const ctx = await browser.newContext({
      viewport: { width, height },
      hasTouch: width < 700,
      isMobile: width < 700,
      timezoneId,
      reducedMotion: width === 320 ? 'reduce' : 'no-preference',
    });
    const page = await ctx.newPage();
    const errors = [],
      writes = [];
    const api = async (method, suffix = '', body) => {
      const response = await fetch(app.server + '/api/superagent/agenda' + suffix, {
        method,
        headers: { Authorization: 'Bearer ' + app.owner.token, 'Content-Type': 'application/json' },
        body: body && JSON.stringify(body),
      });
      assert.ok(response.ok, method + ' ' + response.status);
      return response.json();
    };
    const pa = page.locator('.pa-conversation'),
      drawer = pa.getByRole('dialog', { name: '对话资料' }),
      detail = pa.getByRole('dialog', { name: '日程与待办' });
    const files = drawer.locator('summary').filter({ hasText: '文件' }).first();
    const dayToggle = drawer.locator('summary').filter({ hasText: '日程' }).first();
    const open = async () => {
      await pa.getByRole('button', { name: '打开对话资料' }).click();
      await dayToggle.click();
    };
    const shot = async (name) => {
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: join(out, width + '-' + name + '.png'), animations: 'disabled' });
      assert.ok(
        await page.evaluate(() =>
          [document.documentElement, ...document.querySelectorAll('dialog[open]')].every(
            (x) => x.scrollWidth <= x.clientWidth + 1,
          ),
        ),
        name + ' horizontal overflow',
      );
    };
    let offline = false;
    let fullReads = 0;
    try {
      // startOfflineApp creates its own temporary SQLite and seeds a workbench
      // for Shanghai. Isolate this synthetic account before setting local dates.
      for (const row of (await api('GET')).items)
        await api('DELETE', '/' + row.id, { revision: row.revision });
      await signInContext(ctx, { ...app, theme });
      page.setDefaultTimeout(5000);
      page.on('pageerror', (e) => errors.push(e.message));
      await page.route('**/*', async (route) => {
        const r = route.request(),
          url = new URL(r.url());
        if (url.origin !== app.server) {
          errors.push('external');
          return route.abort();
        }
        if (url.pathname.startsWith('/api/superagent/agenda')) {
          if (r.method() === 'GET' && url.pathname === '/api/superagent/agenda' && !url.search)
            fullReads++;
          if (r.method() !== 'GET') writes.push([r.method(), url.pathname]);
          if (offline && r.method() === 'GET')
            return route.fulfill({ status: 503, json: { error: '临时不可用' } });
        }
        return route.continue();
      });
      await page.goto(app.server);
      await pa.waitFor();
      const { noon, today, tomorrow, midnight } = await page.evaluate(() => {
        const d = new Date(),
          fmt = new Intl.DateTimeFormat('sv-SE');
        const noon = d.setHours(12, 0, 5, 0),
          today = fmt.format(d);
        const midnight = d.setHours(24, 0, 5, 0);
        return { noon, today, midnight, tomorrow: fmt.format(d) };
      });
      await page.clock.setFixedTime(noon);
      await open();
      await drawer.getByText('暂无定时安排。').waitFor();
      assert.equal(await drawer.locator('.pa-resource-target').count(), 0);
      await shot('empty');
      await page.keyboard.press('Escape');
      await drawer.waitFor({ state: 'detached' });
      const add = async (title, time, kind = 'event', date = today) =>
        (await api('POST', '', { id: randomUUID(), title, time, date, kind })).item;
      for (let i = 0; i < 6; i++) await add('早些行程 ' + i, '08:0' + i);
      await add('复核材料', '10:12', 'todo');
      await add('今日看看路线', null, 'todo');
      await add('以后再读', null, 'todo', null);
      const next = await add('木桥集合', '12:01');
      await add('下午核对集合路线和备选路线'.repeat(5), '15:00');
      await add('晨间观鸟', '08:40', 'event', tomorrow);
      await open();
      await drawer.getByText('账号近期安排').waitFor();
      await shot('initial');
      const lead = drawer.locator('.pa-agenda-next');
      await lead.getByText('木桥集合').waitFor();
      assert.equal(await drawer.getByText('木桥集合').count(), 1);
      assert.ok(await lead.evaluate((e) => e.getBoundingClientRect().bottom <= innerHeight));
      await files.click();
      await lead.click();
      const field = detail.getByRole('textbox', { name: '名称' });
      await field.waitFor();
      assert.equal(await field.inputValue(), '木桥集合');
      await field.fill('木桥集合草稿');
      await page.keyboard.press('Escape');
      await detail.waitFor({ state: 'detached' });
      await lead.waitFor();
      await page.waitForFunction(() => document.activeElement?.classList.contains('pa-agenda-next'));
      assert.ok(await files.evaluate((el) => el.parentElement.open));
      assert.deepEqual(writes, []);
      await lead.click();
      await field.waitFor();
      assert.equal(await field.inputValue(), '木桥集合草稿');
      await field.fill('木桥集合（已核对）');
      await detail.getByRole('button', { name: '保存', exact: true }).click();
      await detail.getByRole('form', { name: '编辑事项' }).waitFor({ state: 'detached' });
      await detail.getByRole('button', { name: '关闭详情' }).click();
      await lead.getByText('木桥集合（已核对）').waitFor();
      assert.deepEqual(writes, [['PATCH', '/api/superagent/agenda/' + next.id]]);
      await files.click();
      const group = (label) => drawer.locator('summary').filter({ hasText: label }).first();
      await group('逾期待办').click();
      await drawer.getByText('复核材料', { exact: true }).waitFor();
      await shot('overdue');
      // Resume just before the minute changes. The next tick must be local,
      // with no second foreground event or live backend polling.
      await page.clock.setFixedTime(noon + 114000);
      const visibleRead = page.waitForResponse(
        (r) => r.url() === app.server + '/api/superagent/agenda' && r.request().method() === 'GET',
      );
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await visibleRead;
      await drawer.getByText('今天 12:01', { exact: true }).waitFor();
      const beforeTick = fullReads;
      await page.clock.setFixedTime(noon + 2 * 60000);
      await lead.getByText(/下午核对/).waitFor();
      assert.equal(fullReads, beforeTick);
      await shot('tick');
      await group('今天早些时候').click();
      await drawer.getByText('木桥集合（已核对）').waitFor();
      await page.clock.setFixedTime(midnight);
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await lead.getByText('晨间观鸟').waitFor();
      assert.equal(await drawer.getByText('木桥集合（已核对）').count(), 0);
      await drawer.getByText('今日看看路线').waitFor();
      await shot('midnight');
      await lead.click();
      await field.waitFor();
      assert.equal(await field.inputValue(), '晨间观鸟');
      const original = (await api('GET')).items.find((i) => i.title === '晨间观鸟');
      await api('DELETE', '/' + original.id, { revision: original.revision });
      await page.keyboard.press('Escape');
      await drawer.getByText(/原事项已不在/).waitFor();
      assert.ok(await dayToggle.evaluate((el) => document.activeElement === el));
      assert.equal(await lead.count(), 0);
      await shot('removed');
      await page.keyboard.press('Escape');
      await drawer.waitFor({ state: 'detached' });
      offline = true;
      await open();
      await drawer.getByText(/日程暂时无法读取/).waitFor();
      await shot('error');
      offline = false;
      await drawer.getByRole('button', { name: '重试', exact: true }).click();
      await drawer.getByText('账号近期安排').waitFor();
      assert.equal(writes.length, 1);
      // Legacy generated suffix, hand-written text containing the same clock,
      // then a concurrent change made on a second local HTTP connection.
      await page.keyboard.press('Escape');
      await drawer.waitFor({ state: 'detached' });
      const memo = '保留 08:15 的旧车票，到 08:15 结束。';
      const legacy = '星屿专注时段 · 15 分钟\n到 08:15 结束。原事项仍需自行处理。\n' + memo;
      const focusId = randomUUID();
      await api('POST', '', {
        id: focusId,
        title: '专注 · 木桥集合',
        kind: 'event',
        date: tomorrow,
        time: '08:00',
        notes: legacy,
      });
      const getFocus = async () => (await api('GET')).items.find((i) => i.id === focusId);
      await open();
      const focus = drawer.locator('[data-agenda-id="' + focusId + '"]');
      await focus.getByText(/08:00–08:15 · 15 分钟/).waitFor();
      await focus.click();
      const form = detail.getByRole('form', { name: '编辑事项' });
      const click = (name) => detail.getByRole('button', { name, exact: true }).click();
      const time = form.locator('input[type=time]');
      const note = form.getByRole('textbox', { name: '备注', exact: true });
      const clock = form.locator('.sa-focus-clock strong');
      await clock.waitFor();
      await page.waitForFunction(() => {
        const node = document.querySelector('dialog[open] .sa-focus-clock strong');
        if (!node) return false;
        const { left, right, top, bottom } = node.getBoundingClientRect();
        return [top + 1, bottom - 1].every((y) =>
          node.contains(document.elementFromPoint((left + right) / 2, y)),
        );
      });
      await shot('focus-open');
      assert.equal(await note.inputValue(), memo);
      await time.fill('17:45');
      await form.getByText('17:45–18:00 · 15 分钟', { exact: true }).waitFor();
      await form.getByText(/旧备注写着到 08:15/).waitFor();
      await shot('focus-edited');
      await click('撤去定时');
      await form.getByText('未定时 · 15 分钟', { exact: true }).waitFor();
      await click('恢复定时');
      assert.equal(await time.inputValue(), '17:45');
      await time.fill('23:55');
      await form.getByText('23:55–次日 00:10 · 15 分钟', { exact: true }).waitFor();
      await click('移除旧结束时间');
      await click('撤销移除');
      await click('移除旧结束时间');
      assert.equal(await note.inputValue(), memo);
      assert.equal((await getFocus()).notes, legacy);
      assert.equal(writes.length, 1, 'no implicit edits');
      await shot('focus-midnight');
      await api('PATCH', '/' + focusId, { revision: 1, notes: legacy + '\n另一端的补充' });
      const conflict = page.waitForResponse(
        (r) => r.request().method() === 'PATCH' && r.url().endsWith(focusId),
      );
      await click('保存');
      assert.equal((await conflict).status(), 409);
      await click('重新读取');
      await click('保留我的修改');
      assert.equal(await note.inputValue(), memo + '\n另一端的补充');
      assert.equal(await time.inputValue(), '23:55');
      await click('保存');
      await form.waitFor({ state: 'detached' });
      const current = await getFocus();
      assert.equal(
        current.notes,
        legacy.replace('到 08:15 结束。原事项', '原事项') + '\n另一端的补充',
      );
      assert.equal(current.revision, 3);
      assert.equal(current.time, '23:55');
      assert.equal(current.id, focusId);
      await click('关闭详情');
      await focus.getByText(/23:55–次日 00:10 · 15 分钟/).waitFor();
      await shot('focus-drawer');
      await focus.click();
      await click('导出日历文件');
      await form.getByText(/保留本地开始时间和 15 分钟时长/).waitFor();
      await form.getByRole('checkbox', { name: '包含备注' }).check();
      const file = page.waitForEvent('download');
      await click('下载 .ics');
      const data = (await readFile(await (await file).path(), 'utf8')).replaceAll('\r\n ', '');
      assert.match(data, /T235500\r\nDURATION:PT15M\r\n/);
      assert.doesNotMatch(data, /到 08:15 结束。原事项/);
      assert.ok(data.includes(memo + '\\n另一端的补充'));
      assert.deepEqual(writes.slice(1), [
        ['PATCH', '/api/superagent/agenda/' + focusId],
        ['PATCH', '/api/superagent/agenda/' + focusId],
      ]);
      await shot('focus-export');
      // A different year from the open month, and two same-named events with
      // different durations. The controlled failure is a GET, never a write.
      const day = '2098-12-31';
      const first = await add('路线核对', '17:20', 'event', day);
      const second = (
        await api('POST', '', {
          id: randomUUID(),
          date: day,
          kind: 'event',
          title: '路线核对',
          time: '17:50',
          notes: '星屿专注时段 · 15 分钟',
        })
      ).item;
      await add('夜间值班', '00:00', 'event', '2099-01-01');
      await add('无固定时间', null, 'event', day);
      for (let i = 0; i < 4; i++) await add('上午时段 ' + i, '10:0' + i, 'event', day);
      const save = form.getByRole('button', { name: '保存', exact: true });
      const keep = form.getByRole('checkbox', { name: '我确认保留重叠' });
      const check = form.getByRole('group', { name: '核对改期' });
      const date = form.locator('input[type=date]');
      const nextButton = check.getByRole('button', { name: /填入下一档/ });
      const bringIntoView = async () =>
        check.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      offline = true;
      await date.fill(day);
      await form.getByText(/暂时无法核对日程/).waitFor();
      await time.fill('17:45');
      assert.ok(await save.isDisabled());
      await shot('overlap-unavailable');
      offline = false;
      await click('重新核对');
      await check.getByText('与 2 项日程重叠').waitFor();
      for (const event of [first, second])
        assert.ok((await check.innerText()).includes(event.id.slice(-8)));
      assert.match(await check.innerText(), /时长未知的日程按 60 分钟估算/);
      assert.match(await nextButton.innerText(), /18:20–18:35/);
      assert.match(await check.innerText(), /1 项未定时/);
      const animation = await check
        .locator('strong')
        .evaluate((el) => getComputedStyle(el).animationDuration);
      assert.equal(animation, width === 320 ? '0s' : '0.15s');
      await bringIntoView();
      await shot('overlap');
      assert.equal(await keep.isChecked(), false);
      assert.ok(await save.isDisabled());
      await keep.check();
      await time.fill('17:46');
      assert.equal(
        await keep.isChecked(),
        false,
        'editing the time revokes an earlier acknowledgment',
      );
      assert.ok(await save.isDisabled());
      await nextButton.click();
      await check.getByText(/尚未保存/).waitFor();
      assert.equal(await time.inputValue(), '18:20');
      assert.equal(await date.inputValue(), day);
      assert.equal((await getFocus()).time, '23:55');
      await shot('overlap-fill');
      await time.fill('10:00');
      await check.getByText('与 4 项日程重叠').waitFor();
      const expandMore = check.locator('summary');
      assert.equal(await expandMore.innerText(), '另外 1 项重叠日程');
      await expandMore.focus();
      await page.keyboard.press('Enter');
      await check.getByText('上午时段 3', { exact: true }).waitFor();
      await expandMore.click();
      await time.fill('23:55');
      await check.getByText('夜间值班', { exact: true }).waitFor();
      assert.match(await check.innerText(), /次日 00:00–01:00/);
      assert.equal(await nextButton.count(), 0);
      assert.ok(await save.isDisabled());
      await bringIntoView();
      await shot('overlap-midnight');
      await time.fill('17:45');
      await note.fill('改期后仍需带上望远镜');
      await keep.focus();
      await page.keyboard.press('Space');
      assert.ok(await keep.isChecked());
      assert.equal(writes.length, 3, 'suggesting, selecting and editing never submit');
      // The other client inserts a third meeting after the user reviewed two.
      await add('临时讨论', '17:55', 'event', day);
      const changed = page.waitForResponse(
        (r) => r.request().method() === 'PATCH' && r.url().endsWith(focusId),
      );
      await save.click();
      const response = await changed;
      assert.equal(response.status(), 409);
      assert.equal((await response.json()).code, 'AGENDA_FOCUS_CHANGED');
      await check.getByText('与 3 项日程重叠').waitFor();
      assert.ok(await check.locator('ul').evaluate((el) => el.scrollHeight <= el.clientHeight + 1));
      assert.equal(await keep.isChecked(), false);
      assert.ok(await save.isDisabled());
      assert.equal(await note.inputValue(), '改期后仍需带上望远镜');
      assert.equal((await getFocus()).revision, 3);
      await bringIntoView();
      await shot('overlap-stale');
      if (width === 390) {
        await keep.check();
      } else {
        await nextButton.click();
        assert.equal(await time.inputValue(), '18:55');
      }
      await save.click();
      await form.waitFor({ state: 'detached' });
      const moved = await getFocus();
      assert.equal(moved.revision, 4);
      assert.equal(moved.date, day);
      assert.equal(moved.time, width === 390 ? '17:45' : '18:55');
      assert.ok(moved.notes.endsWith('改期后仍需带上望远镜'));
      assert.equal(writes.length, 5);
      assert.deepEqual(errors, []);
      results.push({
        width,
        height,
        theme,
        timezoneId,
        focusRestored: true,
        draftRestored: true,
        midnight: true,
        localMinute: true,
        staleTarget: true,
        focus: { end: '次日 00:10', conflictPreserved: true, icsDuration: 'PT15M' },
        move: {
          nameClash: true,
          estimated: true,
          nextYear: true,
          staleRejected: true,
          saved: moved.time,
        },
        writes: writes.length,
        errors,
      });
      console.log('PASS', width);
    } catch (e) {
      await page.screenshot({ path: join(out, width + '-failure.png') }).catch(() => {});
      throw e;
    } finally {
      await ctx.close();

    }
  }
  try {
    for (const args of [
      [320, 640, 'light', 'Asia/Shanghai'],
      [390, 844, 'dark', 'America/Los_Angeles'],
      [1024, 640, 'light', 'Pacific/Kiritimati'],
    ])
      await check(...args);
  } finally {

    await writeResults(out, results);
  }
}

// Native PA recordings are synthetic. Only the isolated app can receive a plan.
async function paMaterialRecovery(args) {
  const { distDir, output: out } = builtPaths(args, 'out/pa-material-recovery');
  await using runBrowser = await openBrowserRun(out);
  const results = [];
  const browser = await runBrowser.launch();
  async function check(width, height, theme) {
    await using app = await startScenarioApp({ distDir, tag: 'material-recovery' });
    const phone = width < 700;
    const ctx = await openSignedInContext(browser, {
      viewport: { width, height },
      hasTouch: phone,
      isMobile: phone,
      reducedMotion: phone ? 'reduce' : 'no-preference',
    }, { ...app, theme });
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

    await writeResults(out, results);
  }
}

// Local PA with real HTTP and isolated SQLite history. The clipboard is a per-page
// stub. A download is an actual Chromium file in a temporary browser profile.
async function paExcerpts(args) {
  const { distDir, output: out } = builtPaths(args, 'out/pa-excerpts');
  await using runBrowser = await openBrowserRun(out);
  const results = [];
  const room = randomUUID();
  const native = randomUUID();
  const other = randomUUID();
  const turns = [
    ['在哪里等？', '晴天在木桥西侧等。看到蓝色路牌就到了。'],
    ['哪些要带上？', '不要带出这一句。带上望远镜与 v1.2.3 记录表。'],
    ['在哪里等？', '下雨就到南侧长廊。不要在桥下等。'],
    ['补充记录', '𠮷和中文'.repeat(112) + '。'],
  ];
  await using app = await startScenarioApp({
    distDir,
    tag: 'excerpt',
    seed({ db, ownerId }) {
      const at = new Date().toISOString();
      const record = db.prepare('INSERT INTO private_records(owner,id,data) VALUES(?,?,?)');
      record.run(
        'pa:rooms:' + ownerId,
        native,
        JSON.stringify({
          id: native,
          backend: 'pa',
          title: '新对话中的摘记',
          count: 8,
          createdAt: at,
          updatedAt: at,
        }),
      );
      for (let seq = 1; seq <= 8; seq++) {
        const id = randomUUID();
        record.run(
          'pa:messages:' + ownerId + ':' + native,
          String(seq).padStart(12, '0'),
          JSON.stringify({
            id,
            seq,
            backend: 'pa',
            conversationId: native,
            createdAt: at,
            status: 'done',
            revision: 1,
            projectId: null,
            access: 'read',
            mode: 'queue',
            thinkingLevel: 'off',
            thinking: '',
            tools: [],
            attachments: [],
            attachmentFiles: [],
            input: '行程问题 ' + seq,
            output: seq === 2 ? '早晨先看天气。备选地点在石塔。' : '按原计划。',
          }),
        );
        record.run('pa:receipts:' + ownerId, id, JSON.stringify({ seq, conversationId: native }));
      }
      const create = db.prepare(
        'INSERT INTO pi_conversations(owner,id,title,created_at,updated_at) VALUES(?,?,?,?,?)',
      );
      const insert = db.prepare(
        'INSERT INTO pi_turns(id,owner,conversation_id,input,output,created_at) VALUES(?,?,?,?,?,?)',
      );
      create.run(ownerId, room, '木桥观察札记', at, at);
      create.run(ownerId, other, '整理旧照片', at, at);
      for (const [input, output] of turns) insert.run(randomUUID(), ownerId, room, input, output, at);
      insert.run(randomUUID(), ownerId, other, '另一段对话', '整理照片。', at);
    },
  });
  let browser;
  async function run(width, height, theme) {
    const phone = width < 700;
    const ctx = await browser.newContext({
      viewport: { width, height },
      hasTouch: phone,
      isMobile: phone,
      reducedMotion: width === 320 ? 'reduce' : 'no-preference',
    });
    try {
      await signInContext(ctx, { ...app, theme });
      const page = await ctx.newPage();
      page.setDefaultTimeout(5000);
      const errors = [],
        writes = [],
        reads = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('dialog', (d) => {
        errors.push('native-dialog');
        void d.dismiss();
      });
      await ctx.route('**/*', (route) => {
        const req = route.request();
        const { origin, pathname } = new URL(req.url());
        if (origin !== app.server) {
          errors.push('external');
          return route.abort();
        }
        if (
          req.method() !== 'GET' &&
          /^\/api\/(pi|assistant\/conversations|superagent|personal-agent)\//.test(pathname)
        ) {
          writes.push(pathname);
          return route.abort();
        }
        if (pathname === '/api/pi/conversations/' + room) reads.push(pathname);
        if (pathname === '/api/personal-agent/conversations/' + native) reads.push(pathname);
        return route.continue();
      });
      await page.addInitScript(() => {
        window.copies = [];
        window.failCopy = true;
        Object.defineProperty(navigator, 'clipboard', {
          value: {
            writeText: async (value) => {
              if (window.failCopy) throw Error('synthetic clipboard unavailable');
              window.copies.push(value);
            },
          },
        });
      });
      const pa = page.locator('.pa-conversation');
      const drawer = pa.getByRole('dialog', { name: '对话资料' });
      const button = (name, scope = drawer) => scope.getByRole('button', { name, exact: true });
      const summary = (name) => drawer.locator('summary').filter({ hasText: name });
      const pick = drawer.getByRole('region', { name: '整理摘记' });
      const phrase = (text) => pick.getByRole('checkbox', { name: text });
      const shot = async (name) => {
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({
          path: join(out, width + '-' + name + '.png'),
          animations: 'disabled',
        });
        assert.deepEqual(
          await page.evaluate(() =>
            [
              document.documentElement,
              ...document.querySelectorAll(
                'dialog[open],.pa-excerpts,.pa-excerpts pre,.pa-focus-actions,.pa-focus-body',
              ),
            ]
              .filter((el) => el.scrollWidth > el.clientWidth + 1)
              .map((el) => el.className),
          ),
          [],
          name + ' overflow',
        );
      };
      const open = () => button('打开对话资料', pa).click();
      const select = async (title) => {
        await button('星屿，查看活动', pa).click();
        await button('切换会话', pa).click();
        await pa.getByRole('button', { name: title }).click();
      };
      const exit = async () => {
        await page.keyboard.press('Escape');
        await drawer.waitFor({ state: 'detached' });
      };
      try {
        await page.goto(app.server);
        await select(/木桥观察札记/);
        await pa.getByText('补充记录', { exact: true }).waitFor();
        await open();
        await summary('对话纪要').click();
        await button('记为重点备忘 哪些要带上？').click();
        await summary('对话纪要').click();
        await summary('重点备忘录').click();
        await button('整理摘记').click();
        assert.ok(await button('预览').isDisabled());
        const middle = phrase(/带上望远镜/);
        await middle.press('Space');
        assert.ok(await middle.isChecked());
        await button('对话纪要').click();
        for (const [position, match] of [
          [3, /下雨就到/],
          [1, /晴天在木桥/],
        ]) {
          const header = summary('第 ' + position + ' 轮');
          await header.click();
          await phrase(match).check();
        }
        await shot('selected');
        await button('预览 · 3 句').click();
        const preview = pick.locator('pre');
        const text = await preview.textContent();
        assert.match(
          text,
          /晴天在木桥西侧等。[\s\S]+带上望远镜与 v1\.2\.3 记录表。[\s\S]+下雨就到南侧长廊。/u,
        );
        assert.doesNotMatch(text, /看到蓝色|在哪里等|不要带出|不要在桥下|另一段对话|补充记录/);
        assert.deepEqual(await page.evaluate(() => window.copies), []);
        await shot('preview');
        await button('复制纯文本').click();
        await pick.getByText(/未能复制/).waitFor();
        await page.evaluate(() => {
          window.failCopy = false;
        });
        await button('复制纯文本').click();
        await pick.getByText(/已复制到剪贴板/).waitFor();
        assert.deepEqual(await page.evaluate(() => window.copies), [text]);
        await page.evaluate(() => {
          const original = URL.createObjectURL;
          URL.createObjectURL = () => {
            URL.createObjectURL = original;
            throw Error('synthetic failure');
          };
        });
        await button('下载 .txt').click();
        await pick.getByText(/未能请求下载/).waitFor();
        await shot('failure');
        const download = page.waitForEvent('download');
        await button('下载 .txt').click();
        const file = await download;
        assert.equal(file.suggestedFilename(), '星屿摘记.txt');
        assert.equal(await readFile(await file.path(), 'utf8'), text);
        await page.keyboard.press('Escape');
        await button('预览 · 3 句').waitFor();
        await page.keyboard.press('Escape');
        const resume = button('继续摘记 · 3');
        await resume.waitFor();
        assert.ok(await resume.evaluate((e) => document.activeElement === e));
        await exit();
        await open();
        await summary('对话纪要').click();
        await resume.click();
        await button('清空选择').click();
        await page.keyboard.press('Escape');
        await button('预览 · 3 句').waitFor();
        await button('清空选择').click();
        await button('确认清空').click();
        assert.ok(await button('预览').isDisabled());
        await phrase(/𠮷和中文/).check();
        await button('预览 · 1 句').click();
        assert.ok((await preview.textContent()).includes(turns[3][1]));
        await shot('long');
        await button('返回选句').click();
        await button('收起').click();
        await exit();
        await select(/整理旧照片/);
        await pa.getByText('另一段对话', { exact: true }).waitFor();
        await open();
        await summary('对话纪要').click();
        await button('整理摘记').click();
        assert.ok(await button('预览').isDisabled());
        await button('重点备忘录').click();
        await pick.getByText(/暂无备忘/).waitFor();
        await shot('empty');
        await button('收起').click();
        await exit();
        await select(/新对话中的摘记/);
        await pa.getByText('行程问题 8', { exact: true }).waitFor();
        const field = pa.locator('.pa-composer textarea');
        await field.fill('这是我还没有发送的草稿。');
        await open();
        await summary('对话纪要').click();
        const find = drawer.getByRole('searchbox', { name: '查找已加载的纪要' });
        await find.fill('石塔');
        await drawer.getByText('匹配 1 条问答').waitFor();
        await button('整理摘记').click();
        await pick.getByText('已匹配 1 轮').waitFor();
        assert.equal(await pick.locator('details').count(), 1);
        await phrase(/备选地点在石塔/).check();
        await shot('filtered');
        await button('查看全部').click();
        assert.equal(await pick.locator('details').count(), 8);
        assert.ok(await phrase(/备选地点在石塔/).isChecked());
        await button('预览 · 1 句').click();
        assert.match(await preview.textContent(), /第 2 轮.*\n答：备选地点在石塔。$/);
        await button('返回选句').click();
        await button('收起').click();
        assert.equal(await find.inputValue(), '石塔');
        await exit();
        assert.equal(await field.inputValue(), '这是我还没有发送的草稿。');
        assert.deepEqual(writes, []);
        assert.deepEqual(errors, []);
        assert.ok(reads.includes('/api/pi/conversations/' + room));
        assert.ok(reads.includes('/api/personal-agent/conversations/' + native));
        results.push({
          width,
          height,
          theme,
          items: 3,
          copyRetry: true,
          downloadMatches: true,
          switchClears: true,
          originalSearch: true,
          unsentDraft: true,
          reads: reads.length,
          errors,
          writes,
        });
        console.log('PASS', width);
      } catch (e) {
        await shot('failure-page').catch(() => {});
        throw e;
      }
    } finally {
      await ctx.close();
    }
  }
  try {
    browser = await runBrowser.launch();
    for (const args of [
      [320, 640, 'light'],
      [390, 844, 'dark'],
      [1024, 640, 'light'],
      [1280, 800, 'dark'],
    ])
      await run(...args);
  } finally {


    await writeResults(out, results);
  }
}

export const scenarios = {
  'pa-resources': paResources,
  'pa-material-focus': paMaterialFocus,
  'pa-material-agenda': paMaterialAgenda,
  'pa-material-recovery': paMaterialRecovery,
  'pa-excerpts': paExcerpts,
};

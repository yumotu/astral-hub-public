// Local signed-in shell, synthetic progress and transcripts. No model, mailbox or external services.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const output = resolve(process.argv[3] || join(tmpdir(), 'astral-pa-agentcore'));
await mkdir(output, { recursive: true });
const app = await startOfflineApp({
  repoRoot,
  distDir: resolve(process.argv[2] || 'dist'),
  tag: 'pa-core',
});
const results = [];
let browser;

async function verify(width, height, theme) {
  const phone = width < 700;
  const context = await browser.newContext({
    viewport: { width, height },
    isMobile: phone,
    hasTouch: phone,
    reducedMotion: 'reduce',
  });
  await signInContext(context, { ...app, theme });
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
  browser = await (await loadChromium()).launch({ executablePath: chromePath });
  for (const args of [
    [320, 640, 'dark'],
    [390, 844, 'light'],
    [1024, 640, 'dark'],
    [1360, 850, 'light'],
  ])
    await verify(...args);
} finally {
  await browser?.close();
  await app.close();
  await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2));
}

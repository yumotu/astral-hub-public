// Local PA with real HTTP and isolated SQLite history. The clipboard is a per-page
// stub. A download is an actual Chromium file in a temporary browser profile.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const distDir = resolve(process.argv[2] || 'dist');
const out = resolve(process.argv[3] || 'out/pa-excerpts');
const results = [];
await mkdir(out, { recursive: true });
const room = randomUUID();
const native = randomUUID();
const other = randomUUID();
const turns = [
  ['在哪里等？', '晴天在木桥西侧等。看到蓝色路牌就到了。'],
  ['哪些要带上？', '不要带出这一句。带上望远镜与 v1.2.3 记录表。'],
  ['在哪里等？', '下雨就到南侧长廊。不要在桥下等。'],
  ['补充记录', '𠮷和中文'.repeat(112) + '。'],
];
const app = await startOfflineApp({
  repoRoot,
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
  browser = await (await loadChromium()).launch({ executablePath: chromePath });
  for (const args of [
    [320, 640, 'light'],
    [390, 844, 'dark'],
    [1024, 640, 'light'],
    [1280, 800, 'dark'],
  ])
    await run(...args);
} finally {
  await browser?.close();
  await app.close();
  await writeFile(join(out, 'results.json'), JSON.stringify(results, null, 2));
}

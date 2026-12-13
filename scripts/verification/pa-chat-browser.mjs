// Real app, loopback HTTP + temporary SQLite. Only completion data is synthetic.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';
import { openPaTool } from './pa-controls.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const distDir = resolve(process.argv[2] || 'dist');
const out = resolve(process.argv[3] || 'out/pa-chat');
await mkdir(out, { recursive: true });
const browser = await (await loadChromium()).launch({ executablePath: chromePath });
const results = [];
async function exercise(width, height, theme) {
  const inputs = [],
    posts = [],
    errors = [],
    seen = [];
  const app = await startOfflineApp({
    repoRoot,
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
  const context = await browser.newContext({
    viewport: { width, height },
    hasTouch: width < 600,
    isMobile: width < 600,
    reducedMotion: width === 320 ? 'reduce' : 'no-preference',
  });
  await signInContext(context, { ...app, theme });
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
    await app.close();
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
  await writeFile(join(out, 'results.json'), JSON.stringify(results, null, 2));
  await browser.close();
}

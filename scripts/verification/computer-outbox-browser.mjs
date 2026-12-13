// Built assistant UI, synthetic computer and local-only submission receipts.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const distDir = resolve(process.argv[2] || 'dist');
const out = resolve(process.argv[3] || '/tmp/astral-computer-outbox');
await mkdir(out, { recursive: true });
const app = await startOfflineApp({ repoRoot, distDir, tag: 'computeroutbox' });
const results = [];
async function check(browser, width, height) {
  const phone = width < 700;
  const context = await browser.newContext({
    viewport: { width, height },
    hasTouch: phone,
    isMobile: phone,
    reducedMotion: 'reduce',
  });
  await signInContext(context, { ...app, theme: phone ? 'dark' : 'light' });
  const target = { deviceId: randomUUID(), projectId: randomUUID(), conversationId: randomUUID() };
  const { deviceId, projectId, conversationId } = target;
  const now = new Date().toISOString();
  const device = {
    id: deviceId,
    name: '合成电脑',
    online: true,
    lastSeen: now,
    capabilities: ['chat_export'],
  };
  const project = { id: projectId, name: '合成项目', readOnly: true, allowExecute: false };
  const conversation = {
    id: conversationId,
    deviceId,
    projectId,
    title: '离线核对',
    updatedAt: now,
    version: 1,
  };
  const active = {
    origin: 'computer',
    nativeId: conversationId,
    runtime: {
      backend: 'pi',
      location: 'computer',
      deviceId,
      projectId,
      sessionKey: conversationId,
    },
  };
  const unified = { ...conversation, id: randomUUID(), active, segments: [active] };
  await context.addInitScript(
    ({ target, owner }) => {
      const key = JSON.stringify([location.origin, owner]);
      localStorage.setItem('astral.assistant.target:' + key, JSON.stringify(target));
      localStorage.setItem(
        'astral.assistant.unified:' + key,
        JSON.stringify({ origin: 'computer', nativeId: target.conversationId }),
      );
    },
    { target, owner: app.owner.user.id },
  );
  const posts = [],
    errors = [];
  let lookups = 0;
  const completed = (body) => ({
    ...body,
    status: 'done',
    output: '已确认合成回执',
    thinking: '',
    tools: [],
    createdAt: now,
    phase: '',
    parentId: null,
  });
  const release = Promise.withResolvers();
  const page = await context.newPage();
  page.setDefaultTimeout(7000);
  page.on('pageerror', (error) => errors.push(error.message));
  await context.route('**/*', async (route) => {
    const request = route.request(),
      url = new URL(request.url()),
      path = url.pathname;
    if (url.origin !== app.server) {
      errors.push('external');
      return route.abort();
    }
    const reply = (json, status = 200) => route.fulfill({ json, status });
    if (path === '/api/assistant/conversations') return reply({ conversations: [unified] });
    if (path === '/api/relay/devices') return reply({ devices: [device] });
    if (path === '/api/relay/projects') return reply({ projects: [project] });
    if (path === '/api/relay/conversations') return reply({ conversations: [conversation] });
    if (path === '/api/relay/conversations/' + conversationId)
      return reply({ conversation, next: null, jobs: [] });
    if (path === '/api/relay/submissions') {
      posts.push(request.postDataJSON());
      if (posts.length === 2)
        return reply(
          { job: { ...completed(posts[1]), deviceId: randomUUID(), output: '其他电脑内容' } },
          202,
        );
      if (posts.length === 3) return reply({ job: completed(posts[2]) }, 202);
      await release.promise;
      return reply({ error: '合成投递被拒绝' }, 422);
    }
    if (posts[1] && path === '/api/relay/jobs/' + posts[1].id) {
      lookups++;
      const job = completed(posts[1]);
      return reply({
        job: lookups === 1 ? { ...job, projectId: randomUUID(), output: '其他项目内容' } : job,
      });
    }
    if (path.startsWith('/api/relay/') && request.method() !== 'GET') {
      errors.push(path);
      return route.abort();
    }
    return route.continue();
  });
  try {
    await page.goto(app.server);
    await page.locator('.workspace').waitFor();
    const panel = page.locator('.computer-chat');
    if (!(await panel.isVisible()))
      await page
        .locator(phone ? '.mobile-bottom-nav' : 'aside.sidebar')
        .getByRole('button', { name: phone ? /^助手/ : /^智能助手/ })
        .click();
    const field = panel.locator('textarea');
    const button = (name) => panel.getByRole('button', { name, exact: true });
    const delivery = panel.getByRole('region', { name: '消息投递' });
    const first = '远端消息甲',
      second = '暂留本地乙',
      fresh = '编辑中的丙';
    await field.fill(first);
    await page.waitForFunction(
      () =>
        document
          .querySelector('.computer-chat [aria-label="发送给电脑Agent"]')
          ?.getAttribute('aria-disabled') !== 'true',
    );
    await button('发送给电脑Agent').click();
    await delivery.getByText('发送中').waitFor();
    await field.fill(second);
    await button('发送给电脑Agent').click();
    await delivery.getByText('本地排队').waitFor();
    await field.fill(fresh);
    await page.screenshot({ path: resolve(out, width + '-queue.png') });
    const take = button('取回到输入框');
    assert((await take.boundingBox()).height >= 32);
    if (phone) await take.tap();
    else await take.press('Enter');
    assert.equal(await field.evaluate((el) => el === document.activeElement), true);
    assert.equal(await field.inputValue(), second + '\n\n' + fresh);
    assert.equal(await button('取回到输入框').count(), 0);
    release.resolve();
    await delivery.locator('summary').click();
    await button('放回输入框').click();
    assert.equal(await field.inputValue(), [first, second, fresh].join('\n\n'));
    assert.equal(await delivery.count(), 0);
    assert.equal(posts.length, 1);
    assert.equal(posts[0].input, first);
    for (const key of Object.keys(target)) assert.equal(posts[0][key], target[key]);
    assert.equal(posts[0].execute, false);
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
      false,
    );
    assert.deepEqual(errors, []);
    await page.screenshot({ path: resolve(out, width + '-recovered.png') });
    const recoveryPosts = posts.length;
    await field.fill('核对回执的设备与项目');
    await button('发送给电脑Agent').click();
    await delivery.locator('summary').click();
    await delivery.getByText(/送达回执与当前消息不匹配/).waitFor();
    await field.fill('已核对后才应投递');
    await button('发送给电脑Agent').click();
    await delivery.getByText('等待前一条消息核对送达').waitFor();
    const checked = page.waitForResponse((r) => r.url().endsWith('/api/relay/jobs/' + posts[1].id));
    await button('查询送达').click();
    assert.equal((await checked).status(), 200);
    await page.waitForTimeout(100);
    assert.equal(posts.length, 2);
    assert.equal(await panel.getByText(/其他电脑内容|其他项目内容/).count(), 0);
    await page.screenshot({ path: resolve(out, width + '-mismatch.png') });
    await button('查询送达').click();
    await delivery.waitFor({ state: 'detached' });
    assert.equal(lookups, 2);
    assert.equal(posts.length, 3);
    assert.equal(posts[2].input, '已核对后才应投递');
    assert.deepEqual(errors, []);
    results.push({
      width,
      recoveryPosts,
      restored: 3,
      lookups,
      afterCorrectReceipt: posts.length,
      errors,
    });
    console.log('PASS computer', width);
  } catch (error) {
    await page.screenshot({ path: resolve(out, width + '-failure.png') }).catch(() => {});
    console.error(width, posts.length, errors);
    throw error;
  } finally {
    release.resolve();
    await context.close();
  }
}
let browser;
try {
  browser = await (await loadChromium()).launch({ executablePath: chromePath });
  await check(browser, 390, 844);
  await check(browser, 1360, 900);
  await writeFile(resolve(out, 'results.json'), JSON.stringify(results, null, 2));
} finally {
  await browser?.close();
  await app.close();
}

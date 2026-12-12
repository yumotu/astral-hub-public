// Actual Pi page and keyboard, loopback app, synthetic conversations and held fork responses.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';
const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const distDir = resolve(process.argv[2] || 'dist');
const output = resolve(process.argv[3] || '/tmp/astral-pi-drafts');
const button = (root, name) => root.getByRole('button', { name, exact: true });
const results = [];
await mkdir(output, { recursive: true });
const app = await startOfflineApp({ repoRoot, distDir, tag: 'pidraft' });
let browser;
try {
  browser = await (await loadChromium()).launch({ executablePath: chromePath });
  for (const width of [390, 1360, 320]) await check(width);
  await writeFile(resolve(output, 'results.json'), JSON.stringify(results, null, 2));
} finally {
  await browser?.close();
  await app.close();
}
async function check(width) {
  const phone = width < 600;
  const ctx = await browser.newContext({
    viewport: { width, height: width === 320 ? 620 : 844 },
    isMobile: phone,
    hasTouch: phone,
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
  });
  const history = [];
  const unified = [];
  function add(title, id = randomUUID()) {
    const item = {
      id,
      title,
      projectId: null,
      access: 'read',
      updatedAt: new Date().toISOString(),
    };
    const active = {
      origin: 'server',
      nativeId: id,
      runtime: {
        backend: 'pi',
        location: 'server',
        deviceId: null,
        projectId: null,
        connectionId: null,
        sessionKey: id,
      },
    };
    history.push(item);
    unified.push({ ...item, id: randomUUID(), active, segments: [active] });
    return item;
  }
  const source = add('原始对话'),
    other = add('独立会话');
  const turns = Array.from({ length: 18 }, (_, i) => ({
    id: 'turn-' + i,
    seq: i + 1,
    createdAt: new Date(1765202400000 + i * 1000).toISOString(),
    input: i ? '原问题' + i : '开头的一段文字',
    output: i === 16 ? '完整长文' + '字'.repeat(8000) + '结尾' : '合成回复' + i,
  }));
  const errors = [],
    external = [],
    writes = [],
    forks = [];
  let pending;
  await signInContext(ctx, { ...app, theme: width === 390 ? 'dark' : 'light' });
  await ctx.addInitScript(
    ({ user, id }) => {
      localStorage.setItem('astral.pi.last::' + user, id);
      localStorage.setItem(
        'astral.assistant.unified:' + JSON.stringify([location.origin, user]),
        JSON.stringify({ origin: 'server', nativeId: id }),
      );
    },
    { user: app.owner.user.id, id: source.id },
  );
  const path = '/api/pi/conversations/' + source.id;
  await ctx.route('**/*', async (route) => {
    const req = route.request(),
      url = new URL(req.url()),
      p = url.pathname;
    if (url.origin !== app.server) {
      external.push(url.origin);
      return route.abort();
    }
    if (p === '/api/assistant/conversations')
      return route.fulfill({ json: { conversations: unified } });
    if (p === '/api/pi/conversations') return route.fulfill({ json: { conversations: history } });
    if (p === '/api/pi/status')
      return route.fulfill({ json: { available: true, model: '仿真', nativeSessions: true } });
    if (p === '/api/pi/skills')
      return route.fulfill({
        json: { skills: [{ name: 'review', description: '复核', enabled: true }] },
      });
    if (p.endsWith('/inspect'))
      return route.fulfill({ json: { commands: [], sessionContext: null } });
    if (p === '/api/pi/tasks') return route.fulfill({ json: { tasks: [], cursor: 1 } });
    if (p === path + '/fork') {
      const body = req.postDataJSON(),
        current = pending;
      forks.push(body);
      const ok = await current.allow.promise;
      if (ok === 'lost') add('已建待核对' + forks.length, body.id);
      if (!ok || ok === 'lost') return route.fulfill({ status: 503, json: { error: '合成分支失败' } });
      const conversation = history.find(row => row.id === body.id) ?? add('已确认分支' + forks.length, body.id);
      return route.fulfill({
        json: { conversation, draft: { input: '取自历史提问', attachments: [] } },
      });
    }
    if (p.startsWith('/api/pi/conversations/') && p.endsWith('/files') && req.method() === 'POST') {
      return route.fulfill({
        json: {
          file: {
            id: randomUUID(),
            bytes: req.postDataBuffer().length,
            name: url.searchParams.get('name'),
            mime: 'text/plain',
          },
        },
      });
    }
    if (p.startsWith('/api/pi/') && req.method() !== 'GET') {
      writes.push(p);
      return route.abort();
    }
    const conversation = history.find((item) => p === '/api/pi/conversations/' + item.id);
    if (conversation)
      return route.fulfill({ json: { conversation, turns: conversation === source ? turns : [] } });
    return route.continue();
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(6000);
  page.on('pageerror', (error) => errors.push(error.message));
  const panel = page.locator('.server-chat-panel');
  const composer = panel.locator('.assistant-composer textarea');
  const command = button(page, '打开Pi命令');
  const list = panel.locator('#pi-command-menu');
  async function roundTrip() {
    const nav = page.locator(
      phone ? 'nav.mobile-bottom-nav' : 'aside.sidebar nav[aria-label="主导航"]',
    );
    await nav.getByRole('button', { name: /^工作台/ }).click();
    await page.getByRole('region', { name: '项目进度' }).waitFor();
    await nav.getByRole('button', { name: phone ? /^助手$/ : /^智能助手/ }).click();
    await panel.locator('[data-message-id="turn-17"]').waitFor();
  }
  async function protectedCommands(draft) {
    await command.click();
    for (const name of ['status', 'compact', 'new']) {
      const item = list
        .getByRole('option')
        .filter({ has: page.getByText('/' + name, { exact: true }) });
      await item.waitFor({ state: 'attached' });
      assert.ok(await item.isDisabled(), 'draft cannot become /' + name + ' arguments');
    }
    await composer.press('Enter');
    assert.equal(await composer.inputValue(), draft);
    await composer.press('Escape');
  }
  const long = '中文草稿𠮷\n' + '保留文字和标点。'.repeat(45);
  async function switchTo(item) {
    const nav = button(page, '打开项目与对话');
    if (await nav.isVisible()) await nav.click();
    const filter = page.locator('.unified-conversation-navigation input[placeholder="搜索对话或项目"]');
    await filter.fill(item.title);
    await page
      .locator('.unified-conversation-navigation')
      .getByText(item.title, { exact: true })
      .click();
    await page.getByRole('heading', { name: item.title, exact: true }).waitFor();
  }
  async function branch(i) {
    pending = { allow: Promise.withResolvers() };
    const edit = button(panel.locator('[data-message-id="turn-' + i + '"]'), '编辑并分支');
    await Promise.all([page.waitForRequest(app.server + path + '/fork'), edit.click()]);
  }
  async function lostReceipt(mode) {
    await switchTo(source);
    await branch(17);
    pending.allow.resolve('lost');
    await page.getByText('合成分支失败', { exact: true }).waitFor();
    const id = forks.at(-1).id;
    const target = history.find(row => row.id === id);
    await roundTrip();
    await switchTo(target);
    const suggestions = panel.locator('.pi-suggestions button');
    await suggestions.first().waitFor();
    if (mode !== 'untouched') {
      await composer.fill('在目的分支新写的内容');
      if (mode === 'cleared' || mode === 'attachment') await composer.fill('');
      if (mode === 'attachment') {
        await panel.locator('input[type=file]').first().setInputFiles({
          name: '目标稿.txt', mimeType: 'text/plain', buffer: Buffer.from('new file'),
        });
        await button(panel, '预览 目标稿.txt').waitFor();
      }
    }
    const expected = mode === 'untouched' ? '取自历史提问' : await composer.inputValue();
    await switchTo(source);
    await branch(17);
    assert.equal(forks.at(-1).id, id);
    pending.allow.resolve(true);
    await page.getByRole('heading', { name: target.title, exact: true }).waitFor();
    assert.equal(await composer.inputValue(), expected, 'replayed fork ' + mode);
    assert.equal(await button(panel, '预览 目标稿.txt').count(), Number(mode === 'attachment'));
    if (mode === 'cleared') await suggestions.first().waitFor();
    else assert.equal(await suggestions.count(), 0);
    if (mode === 'edited') await shot('branch-replayed');
  }
  async function shot(label) {
    await page.screenshot({ path: resolve(output, width + '-' + label + '.png') });
    if (label !== 'failed')
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  }
  async function replyInbox() {
    const reply = (id) => button(panel.locator('[data-message-id="turn-' + id + '"]'), '将回复保存到待整理');
    const inbox = page.getByRole('dialog', { name: '待整理' });
    const editor = inbox.getByRole('textbox', { name: 'Pi 回复摘录' });
    const save = button(inbox, '保存到待整理');
    const items = () => page.evaluate(() => Object.keys(localStorage)
      .filter(key => key.startsWith('astral.capture-inbox:'))
      .flatMap(key => JSON.parse(localStorage.getItem(key)).items));
    const submissions = [];
    const record = req => {
      if (req.method() !== 'GET' && new URL(req.url()).pathname.startsWith('/api/')) submissions.push(req.url());
    };
    page.on('request', record);
    await composer.fill('保留输入');
    await reply(17).click();
    assert.equal(await editor.inputValue(), turns[17].output);
    await page.keyboard.press('Escape');
    await inbox.waitFor({ state: 'hidden' });
    assert.ok(await reply(17).evaluate(el => el === document.activeElement));
    assert.deepEqual(await items(), []);
    await reply(16).click();
    assert.equal(await editor.inputValue(), turns[16].output);
    assert.ok(await save.isDisabled());
    await editor.fill('  ');
    assert.ok(await save.isDisabled());
    await editor.fill('保留结尾的摘录');
    await ctx.setOffline(true);
    await inbox.getByText('当前离线，可继续保存到本机。').waitFor();
    await shot('reply-preview');
    await save.click();
    await inbox.getByText('Pi 回复 · 本机已保存', { exact: true }).waitFor();
    await shot('reply-saved');
    await page.keyboard.press('Escape');
    await inbox.waitFor({ state: 'hidden' });
    await ctx.setOffline(false);
    await reply(16).click();
    await editor.fill('保留结尾的摘录');
    await save.click();
    await inbox.getByText('Pi 回复 · 本机已保存', { exact: true }).waitFor();
    const rows = await items();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].text, '保留结尾的摘录');
    await page.keyboard.press('Escape');
    await inbox.waitFor({ state: 'hidden' });
    assert.equal(await composer.inputValue(), '保留输入');
    await composer.fill('');
    page.off('request', record);
    assert.deepEqual(submissions, []);
  }
  try {
    await page.goto(app.server);
    await page.locator('.workspace').waitFor();
    if (!(await panel.isVisible())) {
      if (phone) await button(page.locator('nav.mobile-bottom-nav'), '助手').click();
      else
        await page
          .locator('aside.sidebar')
          .getByRole('button', { name: /^智能助手/ })
          .click();
    }
    await panel.locator('[data-message-id="turn-17"]').waitFor();
    await replyInbox();
    await command.click();
    await list.waitFor();
    await composer.press('Escape');
    await list.waitFor({ state: 'hidden' });
    assert.equal(await composer.inputValue(), '');
    await composer.fill(long);
    await composer.evaluate((el) => el.setSelectionRange(2, 9, 'backward'));
    await command.click();
    await list.waitFor();
    await shot('commands');
    await composer.press('Escape');
    await list.waitFor({ state: 'hidden' });
    assert.equal(await composer.inputValue(), long, 'Escape must retain the draft');
    assert.deepEqual(
      await composer.evaluate((el) => [el.selectionStart, el.selectionEnd, el.selectionDirection]),
      [2, 9, 'backward'],
    );
    await command.click();
    await list.waitFor();
    await panel.locator('.assistant-toolbar').click({ position: { x: 1, y: 1 } });
    await list.waitFor({ state: 'hidden' });
    assert.equal(await composer.inputValue(), long);
    await command.click();
    await list.getByRole('option').filter({ hasText: '/skill选择' }).click();
    await list.getByRole('option').filter({ hasText: '/skill:review' }).click();
    assert.equal(await composer.inputValue(), '/skill:review ' + long);
    const limit = '满'.repeat(8000);
    await composer.fill(limit);
    await command.click();
    await list.getByRole('option').filter({ hasText: '/plan' }).click();
    await page.getByRole('alert').filter({ hasText: '插入命令后会超过输入长度上限' }).waitFor();
    assert.equal(await composer.inputValue(), limit);
    await composer.fill('/pla');
    await composer.press('Tab');
    assert.equal(await composer.inputValue(), '/plan ');
    await composer.fill('初版草稿');
    await protectedCommands('初版草稿');
    await roundTrip();
    assert.equal(await composer.inputValue(), '初版草稿');
    await button(page, '查找本对话消息').click();
    const find = page.getByRole('searchbox', { name: '查找消息正文' });
    await find.fill('开头的一段文字');
    await find.press('Enter');
    await panel.locator('[data-message-id="turn-0"][data-find-hit="user"]').waitFor();
    await find.press('Escape');
    await branch(0);
    await composer.fill('初版草稿+续写段落');
    await panel
      .locator('input[type=file]')
      .first()
      .setInputFiles({ name: '续写.txt', mimeType: 'text/plain', buffer: Buffer.from('sample') });
    await button(panel, '预览 续写.txt').waitFor();
    pending.allow.resolve(true);
    await page.getByRole('heading', { name: '已确认分支1', exact: true }).waitFor();
    assert.equal(await composer.inputValue(), '取自历史提问');
    assert.equal(await button(panel, '预览 续写.txt').count(), 0);
    await switchTo(source);
    assert.equal(await composer.inputValue(), '初版草稿+续写段落');
    await button(panel, '预览 续写.txt').waitFor();
    await shot('restored');
    await composer.fill('');
    await protectedCommands('');
    await branch(17);
    await composer.fill('失败也保留的草稿');
    pending.allow.resolve(false);
    await page.getByText('合成分支失败', { exact: true }).waitFor();
    assert.equal(await composer.inputValue(), '失败也保留的草稿');
    await roundTrip();
    assert.equal(await composer.inputValue(), '失败也保留的草稿');
    await button(panel, '预览 续写.txt').waitFor();
    await branch(17);
    await switchTo(other);
    await composer.fill('另一条对话的草稿');
    await switchTo(source);
    const done = page.waitForResponse((r) => r.url().endsWith('/fork'));
    pending.allow.resolve(true);
    await done;
    await page.waitForFunction(() => {
      const b = document.querySelector(
        '[data-message-id="turn-17"] .message-action[title*="分支"]',
      );
      return b && !b.disabled;
    });
    assert.equal(await composer.inputValue(), '失败也保留的草稿');
    await switchTo(other);
    assert.equal(await composer.inputValue(), '另一条对话的草稿');
    assert.equal(forks.length, 3);
    assert.equal(forks[1].id, forks[2].id);
    for (const mode of ['edited', 'untouched', 'cleared', 'attachment']) await lostReceipt(mode);
    assert.equal(forks.length, 11);
    await switchTo(other);
    assert.equal(await panel.locator('.pi-suggestions button').count(), 0);
    await composer.fill('');
    await panel.locator('.pi-suggestions button').first().click();
    assert.equal(await composer.inputValue(), '帮我把一个想法整理成行动清单');
    assert.equal(await panel.locator('.pi-suggestions button').count(), 0);
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
    assert.deepEqual(writes, []);
    results.push({
      width,
      commands: true,
      replyInbox: true,
      forks: forks.length,
      attachment: true,
      errors,
      writes,
      external,
    });
    console.log('PASS', width);
  } catch (error) {
    await shot('failed');
    throw error;
  } finally {
    pending?.allow.resolve(false);
    await ctx.close();
  }
}

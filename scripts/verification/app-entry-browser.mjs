// Entry routing in a real browser: launch links, notification entries and forged ids.
// Isolated HTTP/SQLite with a synthetic account; headless Chrome, not a physical phone.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { createApp } from '../../server/index.mjs';

const playwright = await import(process.env.ASTRAL_PLAYWRIGHT_MODULE || 'playwright-core');
const chromium = playwright.chromium ?? playwright.default.chromium;
const output = resolve(process.argv[2] || '/tmp/astral-app-entry-ui');
await mkdir(output, { recursive: true });
const root = await mkdtemp(join(tmpdir(), 'astral-app-entry-ui-'));
let app, browser;
const results = [];
try {
  const admin = 'entry-ui-isolated-admin-' + randomUUID();
  app = await createApp({
    token: admin,
    dataDir: root,
    startBriefings: false,
    notifications: { start: false },
    piConfig: { url: 'http://fixture-pi', token: 'fixture', fetch: async () => Response.json({ ok: true }) },
  });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const server = 'http://127.0.0.1:' + app.server.address().port;
  async function req(path, token, input, method = 'POST') {
    const res = await fetch(server + '/api' + path, {
      method: input ? method : 'GET',
      headers: {
        Authorization: 'Bearer ' + token,
        ...(input ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(input ? { body: JSON.stringify(input) } : {}),
    });
    const json = await res.json();
    assert.ok(res.ok, JSON.stringify({ path, code: res.status, json }));
    return json;
  }
  const owner = await req('/auth/bootstrap', admin, {
    username: 'entryui',
    displayName: '隔离演示',
    password: 'isolated-ui-password',
    adminToken: admin,
  });
  const userId = owner.user.id;
  const conversation = randomUUID();
  await req('/pi/conversations', owner.token, { id: conversation, projectId: null, access: 'read' });
  await req('/pi/conversations/' + conversation, owner.token, { title: '入口验收对话' }, 'PATCH');
  // Notices are written straight to the store; the app reads them through its normal routes.
  const insert = app.store.db.prepare(
    'INSERT INTO app_notifications(owner,id,dedupe,payload,created_at) VALUES(?,?,?,?,?)',
  );
  const notice = (ownerId, payload) => {
    const id = randomUUID();
    insert.run(ownerId, id, id, JSON.stringify({ ...payload, id }), new Date().toISOString());
    return id;
  };
  const mail = notice(userId, {
    kind: 'mail',
    title: '入口验收邮件',
    body: '正文',
    target: { type: 'mail', mailbox: 'INBOX', uid: 7, revision: 'a'.repeat(64), uidValidity: '1' },
  });
  const contacts = notice(userId, { kind: 'friend', title: '入口验收申请', body: '正文', target: { type: 'contacts' } });
  const task = notice(userId, {
    kind: 'completed',
    title: '入口验收完成',
    body: '正文',
    conversationId: conversation,
    taskId: null,
  });
  const foreignConversation = randomUUID();
  const foreign = notice('another-account', {
    kind: 'completed',
    title: '其他账号的通知',
    body: '正文',
    conversationId: foreignConversation,
  });
  const denied = await fetch(server + '/api/notifications/' + foreign, {
    headers: { Authorization: 'Bearer ' + owner.token },
  });
  assert.equal(denied.status, 404);

  browser = await chromium.launch({
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true,
  });
  for (const width of [375, 320])
    for (const theme of ['light', 'dark']) {
      const context = await browser.newContext({
        viewport: { width, height: 900 },
        timezoneId: 'Asia/Shanghai',
        colorScheme: theme,
      });
      await context.addInitScript(
        ({ account, theme }) => {
          if (location.origin !== account.server) return;
          sessionStorage.setItem('astral.account', JSON.stringify(account));
          localStorage.setItem('astral.appearance', theme);
          localStorage.setItem('astral.appearanceMode', theme);
          // Hide the draggable pet so screenshots show the page the entry opened.
          const style = document.createElement('style');
          style.textContent = '.pet-overlay{display:none!important}';
          document.addEventListener('DOMContentLoaded', () => document.head.appendChild(style));
        },
        { account: { ...owner, server }, theme },
      );
      const page = await context.newPage();
      page.setDefaultTimeout(18000);
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      const where = () =>
        page.evaluate(
          (userId) => ({
            // The assistant pages have no top bar; every other page names itself in the crumb.
            at: document.querySelector('.topbar .crumb b')?.textContent || 'assistant',
            last: Object.entries(localStorage).find(
              ([key]) => key.startsWith('astral.pi.last:') && key.endsWith(':' + userId),
            )?.[1],
            title: document.body.innerText.includes('入口验收对话'),
            overflow: document.documentElement.scrollWidth > innerWidth,
          }),
          userId,
        );
      const launch = async (query) => {
        await page.goto(server + '/' + query);
        await page.locator('main').first().waitFor();
        await page.waitForTimeout(900);
        return where();
      };
      const checks = [];

      // Cold starts: the link is present when the app boots.
      let state = await launch(`?piConversation=${conversation}`);
      assert.equal(state.at, 'assistant');
      assert.equal(state.last, conversation);
      assert.ok(state.title, 'the opened conversation is listed by its title');
      await page.screenshot({ path: join(output, `entry-conversation-${width}-${theme}.png`), fullPage: true });
      checks.push('launch-link-conversation');

      state = await launch(`?notification=${mail}`);
      assert.equal(state.at, '邮件');
      assert.ok(!state.overflow);
      await page.screenshot({ path: join(output, `entry-mail-${width}-${theme}.png`), fullPage: true });
      checks.push('launch-link-notification-mail');

      state = await launch(`?notification=${contacts}`);
      assert.equal(state.at, '联系人');
      checks.push('launch-link-notification-contacts');

      state = await launch(`?notification=${task}`);
      assert.equal(state.at, 'assistant');
      assert.equal(state.last, conversation);
      checks.push('launch-link-notification-conversation');

      // Forged or foreign ids open nothing.
      state = await launch(`?notification=${foreign}`);
      assert.equal(state.at, 'assistant');
      assert.notEqual(state.last, foreignConversation);
      state = await launch('?piConversation=not-an-id&notification=..%2F' + conversation);
      assert.equal(state.at, 'assistant');
      assert.notEqual(state.last, 'not-an-id');
      checks.push('forged-and-foreign-ignored');

      // Warm start: the app is open on another page when a notice is tapped.
      await page.goto(server + '/?notification=' + contacts);
      await page.locator('.topbar .crumb b').waitFor();
      await page.locator('.notification-center > summary').click();
      await page.locator('.notification-list button').filter({ hasText: '入口验收邮件' }).click();
      await page.waitForFunction(() => document.querySelector('.topbar .crumb b')?.textContent === '邮件');
      checks.push('open-app-notification-tap');

      assert.deepEqual(errors, []);
      results.push({ width, theme, checks, errors, overflow: false });
      await context.close();
    }
  // Signed out, a launch link cannot open an account's conversation.
  const signedOut = await browser.newContext({ viewport: { width: 375, height: 900 } });
  const page = await signedOut.newPage();
  await page.goto(server + '/?piConversation=' + conversation);
  await page.locator('main').first().waitFor();
  await page.waitForTimeout(900);
  const opened = await page.evaluate(
    (id) => ({
      at: document.querySelector('.topbar .crumb b')?.textContent || 'assistant',
      stored: [...Object.values(localStorage)].includes(id),
    }),
    conversation,
  );
  assert.deepEqual(opened, { at: 'assistant', stored: false });
  await signedOut.close();
  await writeFile(
    join(output, 'results.json'),
    JSON.stringify(
      {
        execution:
          'isolated HTTP/SQLite with a synthetic account; headless Chrome, not a physical phone',
        results,
      },
      null,
      2,
    ) + '\n',
  );
  console.log(JSON.stringify(results));
} finally {
  await browser?.close();
  if (app) {
    app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
  }
  await rm(root, { recursive: true, force: true });
}

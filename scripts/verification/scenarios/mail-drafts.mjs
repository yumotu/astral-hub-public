// Real MailPage and MailComposer, isolated browser. No servers, mail transports or model services.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { build } from 'vite';
import { openBrowserRun, writeResults } from '../lib/browser-fixture.mjs';

async function mailComposeDraft(args) {
  const output = resolve(args[0] || '/tmp/astral-mail-compose');
  await using runBrowser = await openBrowserRun(output);
  const entry = 'virtual:mail-compose';
  const bundle = await build({
    root: fileURLToPath(new URL('../../../web', import.meta.url)),
    configFile: false,
    envFile: false,
    logLevel: 'error',
    build: {
      write: false,
      cssCodeSplit: false,
      minify: false,
      rollupOptions: { input: entry, output: { inlineDynamicImports: true } },
    },
    plugins: [
      {
        name: 'test-mail',
        resolveId(id) {
          if (id === entry) return '\0' + entry;
        },
        load(id) {
          if (id !== '\0' + entry) return;
          return `
        import { createElement as h } from 'react';
        import { createRoot } from 'react-dom/client';
        import { flushSync } from 'react-dom';
        import '/src/motion.css';
        import '/src/style.css';
        import '/src/theme.css';
        import '/src/assistant-deepseek.css';
        import '/src/icons.css';
        import '/src/chat-layout.css';
        import '/src/page-kit.css';
        import { MailPage } from '/src/MailPage';
        import '/src/mail-workspace.css';
        import { persistSession } from '/src/session';
        window.logout = () => persistSession(null);
        const root = createRoot(document.getElementById('root'));
        let key = 0;
        window.mountMail = (id = 'a', url = location.origin) => {
          const settings = { url, sessionToken: 'synthetic', model: 'synthetic' };
          flushSync(() => root.render(h(MailPage, {
            key: ++key, settings, session: { user: { id } }, login() {},
          })));
        };
        window.mountMail();
      `;
        },
      },
    ],
  });
  const js = bundle.output.find((item) => item.type === 'chunk').code;
  const css = bundle.output.find((item) => item.fileName.endsWith('.css')).source;
  const origin = 'http://127.0.0.1:31961';
  const other = 'http://127.0.0.1:31962';
  const address = 'reader@example.invalid';
  const date = '2026-11-02T00:00:00.000Z';
  const account = { provider: 'qq', providerLabel: 'QQ', address, createdAt: date, updatedAt: date };
  const legacy = {
    ['astral.mail.compose:' + address + ':new']: JSON.stringify({
      id: 'old-new',
      text: '旧版无归属的新邮件',
      to: 'wrong@example.invalid',
      subject: '旧标题',
    }),
    ['astral.mail.draft:' + address + ':INBOX:1']: '旧版无归属的回复',
    ['astral.mail.compose:' + address + ':INBOX:1']: JSON.stringify({
      id: 'old',
      text: '旧版写信窗口',
      to: 'wrong@example.invalid',
      subject: '旧标题',
    }),
  };
  const message = (uid, sender) => ({
    uid,
    subject: '阅读计划 ' + uid,
    from: sender,
    fromAddress: sender,
    replyTo: sender,
    messageId: '<' + sender + '>',
    to: address,
    text: '合成邮件正文 ' + uid,
    date,
    hasHtml: false,
    size: 512,
    seen: true,
    flagged: false,
    attachments: [],
  });
  const button = (el, name) => el.getByRole('button', { name, exact: true });
  const browser = await runBrowser.launch();
  const results = [];
  {
    for (const [width, height] of [
      [320, 568],
      [390, 844],
      [1280, 800],
    ])
      await verify(width, height);
    await writeResults(output, results);
  }

  async function verify(width, height) {
    const context = await browser.newContext({
      viewport: { width, height },
      hasTouch: width < 600,
      isMobile: width < 600,
      reducedMotion: 'reduce',
      serviceWorkers: 'block',
    });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    page.setDefaultNavigationTimeout(10000);
    const errors = [],
      checks = [],
      writes = [];
    const mails = [message(1, 'first@example.invalid'), message(2, 'second@example.invalid')];
    let validity = '123',
      current = account,
      empty = false,
      fail = false;
    let gate,
      simulate = '';
    const assistance = [];
    let race;
    let cursor = 0;
    const remoteDrafts = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await context.route('**/*', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      const path = url.pathname;
      const headers = {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      };
      const json = (json, status = 200) => route.fulfill({ json, headers, status });
      if (url.origin !== origin && url.origin !== other) {
        errors.push('unexpected remote URL');
        return route.abort();
      }
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      // Only synthetic acknowledgements. No HTTP requests escape.
      if (path === '/api/mail/compose/draft' && req.method() === 'POST') {
        remoteDrafts.push(req.postDataJSON());
        return json({ draftMailbox: 'Drafts' });
      }
      if (race && path === '/api/mail/compose/assist' && req.method() === 'POST') {
        const { id, conversationId } = req.postDataJSON();
        race.task = {
          id,
          conversationId,
          status: 'running',
          revision: 1,
          createdAt: new Date().toISOString(),
        };
        return json({ task: race.task }, 202);
      }
      if (race && path === '/api/mail/compose/send' && req.method() === 'POST') {
        const current = race;
        current.started.resolve();
        await current.release.promise;
        return current.ok ? json({ ok: true }) : json({ error: '合成回执中断' }, 503);
      }
      if (req.method() === 'POST' && path === '/api/mail/compose/assist') {
        const p = req.postDataJSON();
        assistance.push(p);
        if (assistance.length === 1) return route.abort();
        if (assistance.length === 2) return json({ task: {} }, 202);
        const task = { ...p, status: 'done', output: '合成起草结果' };
        if (assistance.length === 3) task.id = 'other';
        if (assistance.length === 4) task.conversationId = 'other';
        return json({ task }, 202);
      }
      if (req.method() === 'POST' && simulate && path === '/api/mail/compose/prepare') {
        const { to, subject, text } = req.postDataJSON();
        writes.push('prepare');
        return json({
          from: address,
          to: simulate === 'mismatch' ? ['wrong@example.invalid'] : to,
          subject,
          text,
          confirmation: 'stub-confirmation',
          expiresAt: Date.now() + 60000,
        });
      }
      if (
        req.method() === 'POST' &&
        path === '/api/mail/compose/send' &&
        ['expired-client', 'expired-server', 'conflict'].includes(simulate)
      ) {
        writes.push('confirm');
        return json(
          simulate === 'conflict'
            ? { error: '已提交，请核对' }
            : { error: '发送确认已过期', code: 'MAIL_CONFIRMATION_EXPIRED' },
          409,
        );
      }
      if (
        req.method() === 'POST' &&
        ['success', 'unknown', 'malformed'].includes(simulate) &&
        path === '/api/mail/compose/send'
      ) {
        writes.push('confirm');
        if (simulate === 'malformed') return json({});
        return simulate === 'unknown' ? route.abort() : json({ ok: true });
      }
      if (req.method() !== 'GET') {
        errors.push('unexpected write ' + path);
        return route.abort();
      }
      if (path === '/')
        return route.fulfill({
          contentType: 'text/html',
          body: `
      <!doctype html><html lang="zh-CN" data-theme="${width === 320 ? 'dark' : 'light'}">
      <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
      <link rel="stylesheet" href="/test.css">
      <div class="workspace mail-workspace plugin-workspace"><main class="mail-main" id="root"></main></div>
      <script type="module" src="/test.js"></script></html>`,
        });
      if (path === '/test.js') return route.fulfill({ contentType: 'text/javascript', body: js });
      if (path === '/test.css') return route.fulfill({ contentType: 'text/css', body: css });
      if (path === '/api/pi/tasks') return json({ tasks: [], cursor: 0 });
      if (path === '/api/pi/tasks/updates') {
        await delay(150);
        if (race?.complete && race.task) {
          race.complete = false;
          const task = {
            ...race.task,
            status: 'done',
            revision: 2,
            output: '挂起期间收到的助手建议',
          };
          return json({
            cursor: ++cursor,
            events: [{ seq: cursor, taskId: task.id, event: { type: 'task', task } }],
          });
        }
        return json({ events: [], cursor: 0 });
      }
      if (path === '/api/mail/account') return json({ account: current });
      if (path === '/api/mail/cache')
        return json({
          settings: { cacheMB: 128, retentionDays: 365, pageSize: 50 },
          usage: { entries: 0, bytes: 0 },
        });
      if (path === '/api/mail/mailboxes')
        return json({
          mailboxes: [
            { path: 'INBOX', name: '收件箱' },
            { path: 'Archive', name: '归档' },
          ],
        });
      if (path === '/api/mail/messages')
        return json({
          messages: empty
            ? []
            : mails.map(({ uid, subject, from, to, date, size, seen }) => ({
                uid,
                subject,
                from,
                to,
                date,
                size,
                seen,
              })),
          total: empty ? 0 : mails.length,
          hasMore: false,
          uidValidity: validity,
        });
      const mail = mails.find((item) => path === '/api/mail/messages/' + item.uid);
      if (mail) {
        if (fail) return json({ error: '合成邮件读取失败' }, 503);
        if (gate && mail.uid === 1) {
          gate.started.resolve();
          await gate.finish.promise;
        }
        return json(mail);
      }
      if (path.startsWith('/api/')) errors.push('unexpected ' + path);
      return route.fulfill({ status: 204, headers });
    });
    const composer = page.locator('.mail-composer');
    const body = composer.getByLabel('邮件正文');
    const to = composer.getByLabel('收件人', { exact: true });
    const subject = composer.getByLabel('主题', { exact: true });
    const write = button(page, '写邮件');
    const reply = button(page, '回复');
    const row = (uid) => page.locator('[data-mail-uid="' + uid + '"]');
    const shot = async (label) => {
      const overflow = await page.evaluate(() =>
        [
          document.documentElement,
          ...document.querySelectorAll(
            '.mail-composer, .mail-composer > header, .mail-composer > footer',
          ),
        ]
          .filter((node) => node.clientWidth && node.scrollWidth > node.clientWidth + 1)
          .map((node) => node.className),
      );
      assert.deepEqual(overflow, [], 'overflow ' + label);
      await page.screenshot({
        path: resolve(output, width + '-' + label + '.png'),
        animations: 'disabled',
      });
    };
    async function mount(id, server = origin) {
      await page.evaluate(([id, url]) => window.mountMail(id, url), [id, server]);
      await write.waitFor();
    }
    async function close() {
      await page.keyboard.press('Escape');
      await composer.waitFor({ state: 'hidden' });
    }
    async function open(uid = 1) {
      await row(uid).click();
      if (width < 600) await page.locator('.mail-list-panel').waitFor({ state: 'hidden' });
      await page.locator('.mail-reader-actions button:enabled').filter({ hasText: '回复' }).waitFor();
    }
    async function edit(recipient, text = '') {
      await body.waitFor();
      assert.equal(await to.inputValue(), recipient);
      assert.equal(await body.inputValue(), text);
      assert(await composer.evaluate((node) => node.contains(document.activeElement)));
    }
    async function back() {
      if (width < 600) await button(page, '返回邮件列表').click();
    }
    async function folder(box) {
      await back();
      const loaded = page.waitForResponse((r) => {
        const url = new URL(r.url());
        return url.pathname === '/api/mail/messages' && url.searchParams.get('mailbox') === box;
      });
      if (width < 600) await page.getByLabel('选择邮件文件夹').selectOption(box);
      else await page.locator('.mail-folders button').filter({ hasText: box }).click();
      await loaded;
      await open();
      await reply.click();
    }
    async function refresh() {
      await button(page, '邮件同步').click();
      await button(page, '刷新邮件').click();
    }
    async function explicitConfirm() {
      await button(composer, '检查并发送').click();
      const alert = page.getByRole('alertdialog');
      assert(await alert.evaluate((node) => node.contains(document.activeElement)));
      assert(await button(alert, '确认发送').isDisabled());
      await page.keyboard.press('Shift+Tab');
      assert(await alert.evaluate((node) => node.contains(document.activeElement)));
      await alert.getByRole('checkbox').check();
      if (simulate === 'expired-client')
        await page.evaluate(() => {
          window.originalNow = Date.now;
          Date.now = () => window.originalNow() + 360000;
        });
      await button(alert, '确认发送').click();
      if (simulate === 'expired-client')
        await page.evaluate(() => {
          Date.now = window.originalNow;
        });
    }
    async function legacyIntact() {
      assert(
        await page.evaluate(
          (legacy) =>
            Object.entries(legacy).every(([key, value]) => localStorage.getItem(key) === value),
          legacy,
        ),
      );
    }
    try {
      await page.goto(origin);
      await write.waitFor();
      await page.evaluate((data) => {
        for (const [key, value] of Object.entries(data)) localStorage.setItem(key, value);
      }, legacy);
      await write.click();
      await edit('');
      await to.fill('intended@example.invalid');
      await subject.fill('独立主题');
      await body.fill('账号甲的写信草稿');
      await close();
      await mount('b');
      await write.click();
      await edit('');
      await shot('other-account');
      await close();
      await open();
      assert.equal(await page.getByText('旧版无归属的回复').count(), 0);
      await reply.click();
      await edit(mails[0].replyTo);
      await shot('old-isolated');
      await close();
      await legacyIntact();
      checks.push('same address, separate application users and no legacy reply or wrong recipient');

      await mount('a', other);
      await write.click();
      await edit('');
      await close();
      await mount('a');
      await write.click();
      await edit('intended@example.invalid', '账号甲的写信草稿');
      assert.equal(await subject.inputValue(), '独立主题');
      await composer.getByLabel('给邮件助手的要求').fill('写信专用要求');
      await close();
      assert(await write.evaluate((el) => document.activeElement === el));
      await page.reload();
      await write.click();
      await edit('intended@example.invalid', '账号甲的写信草稿');
      assert.equal(await composer.getByLabel('给邮件助手的要求').inputValue(), '写信专用要求');
      await shot('restored');
      const otherTab = await context.newPage();
      otherTab.setDefaultTimeout(5000);
      otherTab.on('pageerror', (error) => errors.push(error.message));
      const otherBody = otherTab.getByLabel('邮件正文');
      async function editElsewhere(content) {
        await otherTab.reload();
        await button(otherTab, '写邮件').click();
        await otherBody.fill(content);
        await otherTab.keyboard.press('Escape');
        await otherBody.waitFor({ state: 'hidden' });
      }
      await otherTab.goto(origin);
      await button(otherTab, '写邮件').click();
      await otherBody.fill('先保存的邮箱新版');
      await button(otherTab, '保存到邮箱草稿').click();
      await otherTab.getByText(/已保存到邮箱草稿/).waitFor();
      await otherTab.keyboard.press('Escape');
      await otherBody.waitFor({ state: 'hidden' });
      await button(composer, '保存到邮箱草稿').click();
      const stale = composer.getByRole('region', { name: '草稿版本冲突' });
      await stale.waitFor();
      assert.deepEqual(
        remoteDrafts.map((item) => item.text),
        ['先保存的邮箱新版'],
      );
      await button(stale, '采用另一版').click();
      await stale.waitFor({ state: 'hidden' });
      assert.equal(await body.inputValue(), '先保存的邮箱新版');
      checks.push('unchanged stale tab cannot replace the newer remote mailbox draft');
      await editElsewhere('另一页的新正文');
      await subject.fill('本页的新标题');
      const conflict = composer.getByRole('region', { name: '草稿版本冲突' });
      await conflict.waitFor();
      assert.equal(await subject.inputValue(), '本页的新标题');
      await conflict.getByText('另一页的新正文', { exact: true }).waitFor();
      assert.ok(await button(composer, '检查并发送').isDisabled());
      await page.keyboard.press('Escape');
      assert.ok(await conflict.isVisible());
      assert.ok(await conflict.evaluate((el) => el.contains(document.activeElement)));
      await shot('conflict');
      // A newer write after the conflict appeared invalidates the displayed choice.
      await editElsewhere('另一页再次修改');
      await button(conflict, '保留本页版本').click();
      await conflict.getByText('另一页再次修改', { exact: true }).waitFor();
      assert.equal(await subject.inputValue(), '本页的新标题');
      await button(conflict, '采用另一版').click();
      await conflict.waitFor({ state: 'hidden' });
      assert.equal(await body.inputValue(), '另一页再次修改');
      assert.equal(await subject.inputValue(), '独立主题');
      await editElsewhere('第三次修改');
      await body.fill('账号甲的写信草稿');
      await button(conflict, '保留本页版本').click();
      await conflict.waitFor({ state: 'hidden' });
      simulate = 'success';
      await button(composer, '检查并发送').click();
      const openPreview = page.getByRole('alertdialog');
      await openPreview.getByRole('checkbox').check();
      await editElsewhere('确认时刚刚保存的正文');
      await button(openPreview, '确认发送').click();
      await conflict.getByText('确认时刚刚保存的正文', { exact: true }).waitFor();
      await openPreview.waitFor({ state: 'hidden' });
      assert.deepEqual(writes.splice(0), ['prepare']);
      assert.equal(await body.inputValue(), '账号甲的写信草稿');
      assert.ok(await body.isEditable());
      await button(conflict, '保留本页版本').click();
      await conflict.waitFor({ state: 'hidden' });
      simulate = '';
      checks.push(
        'another tab editing after preview prevents dispatch even after explicit confirmation',
      );
      await close();
      await otherTab.close();
      await page.reload();
      await write.click();
      await edit('intended@example.invalid', '账号甲的写信草稿');
      assert.equal(await subject.inputValue(), '独立主题');
      assert.deepEqual(writes, []);
      checks.push(
        'two tabs keep conflicting text, refuse stale decisions and accept either explicit choice',
      );
      await button(composer, '让 Agent 协助').click();
      await composer.getByText(/无法连接服务器/).waitFor();
      await close();
      await page.reload();
      await write.click();
      await edit('intended@example.invalid', '账号甲的写信草稿');
      assert.equal(assistance.length, 1);
      await body.fill('用户继续编辑');
      await shot('assist-pending');
      for (let i = 2; i <= 5; i++) {
        await button(composer, '按原内容重试').click();
        if (i < 5) {
          await composer.getByText(/起草回执不匹配/).waitFor();
          assert.equal(await button(composer, '采用此正文').count(), 0);
          await close();
          await write.click();
          await edit('intended@example.invalid', '用户继续编辑');
        } else await button(composer, '采用此正文').waitFor();
        assert.equal(assistance.length, i);
        assert.deepEqual(assistance.at(-1), assistance[0]);
      }
      assert.equal(await body.inputValue(), '用户继续编辑');
      await body.fill('账号甲的写信草稿');
      await button(composer, '让 Agent 协助').click();
      await page.waitForFunction(() => !!document.querySelector('.mail-compose-suggestion'));
      assert.equal(assistance.length, 6);
      assert.notEqual(assistance.at(-1).id, assistance[0].id);
      checks.push(
        'lost and mismatched assist replies keep the original request across close and reload',
      );
      await close();
      checks.push('different server, reload, compose fields, assistant instruction and return focus');

      // Hold decryption of A's saved draft while B opens a fresh editor.
      await mount('a');
      await page.evaluate(() => {
        const original = crypto.subtle.decrypt.bind(crypto.subtle);
        window.held = Promise.withResolvers();
        crypto.subtle.decrypt = async (...args) => {
          crypto.subtle.decrypt = original;
          window.started = true;
          await window.held.promise;
          const value = await original(...args);
          window.released = true;
          return value;
        };
      });
      await write.click();
      await page.waitForFunction(() => window.started);
      await page.keyboard.press('Escape');
      await page.locator('.mail-compose-overlay').waitFor({ state: 'hidden' });
      await write.click();
      await page.getByText(/正在读取本机草稿/).waitFor();
      await mount('b');
      await write.click();
      await edit('');
      await body.fill('不应被覆盖');
      await page.evaluate(() => window.held.resolve());
      await page.waitForFunction(() => window.released);
      await edit('', '不应被覆盖');
      await close();
      await mount('a');
      checks.push('cancel pending read and reject delayed draft after user change');

      await open();
      await reply.click();
      await edit(mails[0].replyTo);
      await body.fill('回复甲正文');
      await subject.fill('修改过的回复主题');
      await close();
      await page.getByText('回复甲正文').waitFor();
      assert(await reply.evaluate((el) => document.activeElement === el));
      await button(page, '继续编辑').click();
      await edit(mails[0].replyTo, '回复甲正文');
      assert.equal(await subject.inputValue(), '修改过的回复主题');
      await close();
      await back();
      await open(2);
      assert.equal(await page.getByText('回复甲正文').count(), 0);
      await reply.click();
      await edit(mails[1].replyTo);
      await body.fill('回复乙正文');
      await close();
      await back();
      await open();
      await reply.click();
      await edit(mails[0].replyTo, '回复甲正文');
      await close();
      await page.reload();
      await reply.click();
      await edit(mails[0].replyTo, '回复甲正文');
      await close();
      checks.push('reply preview and editor reopen only for the exact selected message');

      await folder('Archive');
      await edit(mails[0].replyTo);
      await body.fill('归档中的回复');
      await close();
      await folder('INBOX');
      await edit(mails[0].replyTo, '回复甲正文');
      await close();
      checks.push('identical UID, sender, validity and Message-ID in separate folders');

      validity = '124';
      await refresh();
      await reply.waitFor({ state: 'hidden' });
      await open();
      await reply.click();
      await edit(mails[0].replyTo);
      await body.fill('新有效期的草稿');
      await close();
      mails[0] = { ...mails[0], messageId: '<replacement@example.invalid>' };
      const replaced = page.waitForResponse(
        (r) => new URL(r.url()).pathname === '/api/mail/messages/1',
      );
      await refresh();
      await replaced;
      await reply.click();
      await edit(mails[0].replyTo);
      await body.fill('替代邮件的草稿');
      await close();
      mails[0] = { ...mails[0], replyTo: 'updated@example.invalid' };
      const updated = page.waitForResponse(
        (r) => new URL(r.url()).pathname === '/api/mail/messages/1',
      );
      await refresh();
      await updated;
      await reply.click();
      await edit(mails[0].replyTo);
      await shot('changed-recipient');
      await close();
      checks.push('same UID, changed UIDVALIDITY, message ID or Reply-To');

      validity = null;
      await refresh();
      await reply.waitFor({ state: 'hidden' });
      await open();
      await reply.click();
      await edit(mails[0].replyTo);
      await composer.getByText(/仅本页保留/).waitFor();
      await body.fill('临时回复');
      await close();
      await reply.click();
      await edit(mails[0].replyTo, '临时回复');
      await shot('temporary');
      await close();
      await page.reload();
      await reply.click();
      await edit(mails[0].replyTo);
      await close();
      checks.push('without UIDVALIDITY the same editor survives close, but not reload');

      await back();
      if (width >= 600) await button(page, '返回邮件上一级').click();
      gate = { started: Promise.withResolvers(), finish: Promise.withResolvers() };
      await row(1).click();
      await Promise.race([
        gate.started.promise,
        delay(5000, null, { ref: false }).then(() => assert.fail('missing detail request')),
      ]);
      await back();
      await open(2);
      gate.finish.resolve();
      await reply.click();
      await edit(mails[1].replyTo);
      await close();
      gate = null;
      await back();
      fail = true;
      await row(1).click();
      await page.getByText('合成邮件读取失败').waitFor();
      if (await reply.count()) assert(await reply.isDisabled());
      await shot('read-failure');
      fail = false;
      await back();
      checks.push('late details and failed revalidation do not authorize another reply');

      validity = '125';
      mails[0] = { ...mails[0], messageId: null };
      await mount('a');
      await open();
      await reply.click();
      await composer.getByText(/仅本页保留/).waitFor();
      await body.fill('没有邮件标识');
      await close();
      await reply.click();
      await edit(mails[0].replyTo, '没有邮件标识');
      await close();
      await page.reload();
      await reply.click();
      await edit(mails[0].replyTo);
      await close();
      checks.push('missing Message-ID cannot reuse persistent drafts');

      current = { ...account, updatedAt: '2026-12-09T12:00:00Z' };
      empty = true;
      await mount('a');
      await page.locator('.mail-empty-list').waitFor();
      await shot('empty');
      await write.click();
      await edit('');
      await close();
      current = account;
      empty = false;
      await mount('a');
      await write.click();
      await edit('intended@example.invalid', '账号甲的写信草稿');
      assert.deepEqual(writes, []);
      for (simulate of ['expired-client', 'expired-server']) {
        await explicitConfirm();
        await composer.getByText(/确认已过期/).waitFor();
        assert.equal(await body.isEditable(), true);
        assert.equal(await button(composer, '检查并发送').isEnabled(), true);
        assert.equal(await composer.getByText(/发送结果待核对/).count(), 0);
        await shot(simulate);
        await close();
        await page.reload();
        await write.click();
        await edit('intended@example.invalid', '账号甲的写信草稿');
        assert.equal(await body.isEditable(), true);
        assert.equal(await subject.inputValue(), '独立主题');
        assert.deepEqual(
          writes.splice(0),
          simulate === 'expired-client' ? ['prepare'] : ['prepare', 'confirm'],
        );
      }
      checks.push('expiry before dispatch or on the server retains a fully editable draft');
      simulate = 'mismatch';
      await button(composer, '检查并发送').click();
      await composer.getByText(/请返回核对/).waitFor();
      assert.equal(await page.getByRole('alertdialog').count(), 0);
      simulate = 'unknown';
      await explicitConfirm();
      await composer.getByText(/发送结果待核对/).waitFor();
      await close();
      await page.reload();
      await write.click();
      await edit('intended@example.invalid', '账号甲的写信草稿');
      await composer.getByText(/发送结果待核对/).waitFor();
      assert.equal(await button(composer, '检查并发送').count(), 0);
      await shot('unknown');
      assert.deepEqual(writes, ['prepare', 'prepare', 'confirm']);
      await button(composer, '已核对，清空并另写').click();
      await edit('');
      await to.fill('conflict@example.invalid');
      await subject.fill('确认冲突');
      await body.fill('未能确认发送结果');
      simulate = 'conflict';
      await explicitConfirm();
      await composer.getByText(/发送结果待核对/).waitFor();
      assert.equal(await body.isEditable(), false);
      assert.deepEqual(writes.splice(-2), ['prepare', 'confirm']);
      await button(composer, '已核对，清空并另写').click();
      await edit('');
      await to.fill('another@example.invalid');
      await subject.fill('模拟确认');
      await body.fill('回执缺少成功标记');
      simulate = 'malformed';
      await explicitConfirm();
      await composer.getByText(/发送结果待核对/).waitFor();
      await close();
      await write.click();
      await edit('another@example.invalid', '回执缺少成功标记');
      await button(composer, '已核对，清空并另写').click();
      await to.fill('confirmed@example.invalid');
      await subject.fill('模拟确认');
      await body.fill('模拟成功正文');
      simulate = 'success';
      await explicitConfirm();
      await button(composer, '完成').click();
      await write.click();
      await edit('');
      await close();
      await page.reload();
      await write.click();
      await edit('');
      await close();
      assert.deepEqual(writes, [
        'prepare',
        'prepare',
        'confirm',
        'prepare',
        'confirm',
        'prepare',
        'confirm',
      ]);
      checks.push(
        'reconnect and empty inbox, mismatched confirmation blocked, synthetic unknown and success never resend',
      );
      for (const complete of [false, true]) {
        for (const ok of [true, false]) {
          current = { ...account, updatedAt: 'connection-' + complete + '-' + ok };
          await mount('a');
          await write.click();
          await edit('');
          race = { started: Promise.withResolvers(), release: Promise.withResolvers(), ok };
          await to.fill('compose@example.invalid');
          await subject.fill('并发确认');
          await body.fill('需要核对的原文');
          await composer.getByLabel('给邮件助手的要求').fill('简短');
          await button(composer, '让 Agent 协助').click();
          await button(composer, '停止起草').waitFor();
          simulate = 'success';
          await explicitConfirm();
          await Promise.race([
            race.started.promise,
            delay(3000, null, { ref: false }).then(() => assert.fail('send did not start')),
          ]);
          race.complete = complete;
          if (complete) {
            await button(composer, '采用此正文').waitFor();
            await page.evaluate(
              () =>
                new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
            );
          }
          race.release.resolve();
          if (ok) await button(composer, '完成').click();
          else {
            await composer.getByText(/发送结果待核对/).waitFor();
            await close();
          }
          race = undefined;
          await page.reload();
          await write.click();
          await edit(ok ? '' : 'compose@example.invalid', ok ? '' : '需要核对的原文');
          assert.equal(await body.isEditable(), ok);
          if (!ok) {
            await composer.getByText(/发送结果待核对/).waitFor();
            assert.equal(await button(composer, '检查并发送').count(), 0);
          }
          await close();
          checks.push('assistant completed during send=' + complete + ', confirmed=' + ok);
        }
      }
      const dump = () =>
        page.evaluate(async () => {
          const opening = indexedDB.open('astral-mail-archive-v1');
          const db = await new Promise((resolve) => {
            opening.onsuccess = () => resolve(opening.result);
          });
          const entries = db.transaction('entries').objectStore('entries').getAll();
          const rows = await new Promise((resolve) => {
            entries.onsuccess = () => resolve(entries.result);
          });
          db.close();
          return {
            plain: JSON.stringify([localStorage, sessionStorage, rows]),
            drafts: rows.filter((row) => row.scope.startsWith('compose-v2:')).length,
          };
        });
      const { plain, drafts } = await dump();
      assert(drafts > 0);
      for (const value of [
        '账号甲的写信草稿',
        '独立主题',
        '回复甲正文',
        '临时回复',
        '写信专用要求',
        'stub-confirmation',
      ])
        assert(!plain.includes(value));
      await page.evaluate(() => window.logout());
      assert.equal((await dump()).drafts, 0);
      await legacyIntact();
      checks.push('new records sealed, sign-out clears archive while legacy keys stay untouched');
      assert.deepEqual(errors, []);
      console.log('PASS', width, checks.length);
      results.push({ width, height, checks, errors, simulatedActions: writes });
    } catch (error) {
      console.error(width, checks, errors);
      await shot('failure').catch(() => {});
      throw error;
    } finally {
      gate?.finish.resolve();
      race?.release.resolve();
      await context.unrouteAll({ behavior: 'wait' });
      await context.close();
    }
  }
}

export const scenarios = { 'mail-compose-draft': mailComposeDraft };

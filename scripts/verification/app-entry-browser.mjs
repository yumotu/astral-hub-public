// Entry routing in a real browser: launch links, notification entries and forged ids.
// Isolated HTTP/SQLite with synthetic accounts. Native entries use a simulated Capacitor bridge.
import { openPaTool, openPaSettings } from './pa-controls.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { createPiConversations } from '../../server/pi-conversations.mjs';
import { emptyRemote } from './lib/empty-remote.mjs';
import { createApp } from '../../server/index.mjs';
import { chromePath } from './offline-app.mjs';

const playwright = await import(process.env.ASTRAL_PLAYWRIGHT_MODULE || 'playwright-core');
const chromium = playwright.chromium ?? playwright.default.chromium;
const output = resolve(process.argv[2] || '/tmp/astral-app-entry-ui');
await mkdir(output, { recursive: true });
const root = await mkdtemp(join(tmpdir(), 'astral-app-entry-ui-'));
let app, browser;
const results = [];
const reports = [];
const delegatedInput = '合流验收：委派一次合成任务';
const delegatedReport = '合流验收：合成执行器已完成';
const ownerAgenda = '合流验收：账号一专属待办';
const otherAgenda = '合流验收：账号二专属待办';
try {
  const admin = 'entry-ui-isolated-admin-' + randomUUID();
  app = await createApp({
    token: admin,
    dataDir: root,
    startBriefings: false,
    startPersonalSchedules: false,
    startFocusRadar: false,
    startInvestmentScheduler: false,
    startSuperagentDph: false,
    subagentAdapters: {
      DPH: {
        async start({ task }) {
          reports.push(task.id);
          return { status: 'succeeded', report: delegatedReport };
        },
      },
    },
    notifications: { start: false },
    dshRemote: emptyRemote(),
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
  const { code: invite } = await req('/auth/invitations', owner.token, {});
  const other = await req('/auth/register', owner.token, {
    username: 'entryother', displayName: '第二账号', password: 'isolated-ui-password', invite,
  });
  const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
  for (const [account, title] of [[owner, ownerAgenda], [other, otherAgenda]]) {
    await req('/superagent/agenda', account.token, { id: randomUUID(), kind: 'todo', title, date });
  }
  // Notices are written straight to the store; the app reads them through its normal routes.
  const insert = app.store.db.prepare(
    'INSERT INTO app_notifications(owner,id,dedupe,payload,created_at) VALUES(?,?,?,?,?)',
  );
  const notice = (ownerId, payload) => {
    const id = randomUUID();
    insert.run(ownerId, id, id, JSON.stringify({ ...payload, id }), new Date().toISOString());
    return id;
  };
  async function seedEntries(account) {
    const userId = account.user.id;
    const conversation = randomUUID();
    // New Pi execution is retired. Reproduce a pre-upgrade record through its store.
    const history = createPiConversations(app.store.db);
    history.create(userId, conversation);
    history.patch(userId, conversation, { title: '入口验收对话' });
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
    const briefingRun = randomUUID();
    const cycleRun = randomUUID();
    const now = Date.now();
    app.store.db.prepare('INSERT INTO personal_briefing_runs VALUES(?,?,?,?,?,?,?,?)')
      .run(userId, briefingRun, 'scheduled', 'test-slot', 'succeeded', now, now, '入口验收旧简报正文');
    app.store.db.prepare(`
      INSERT INTO personal_schedule_runs(owner,id,plan_id,slot,task_id,status,summary,scheduled_at,finished_at,config)
      VALUES(?,?,?,?,?,'succeeded',?,?,?,?)
    `).run(userId, cycleRun, randomUUID(), 'test-slot', randomUUID(), '入口验收周期正文', now, now,
      JSON.stringify({ name: '入口验收周期', target: { kind: 'server' } }));
    const briefing = notice(userId, {
      kind: 'briefing', title: '入口验收旧简报', body: '正文',
      target: { type: 'superagent-briefing', runId: briefingRun },
    });
    const cycle = notice(userId, {
      kind: 'briefing', title: '入口验收周期报告', body: '正文',
      target: { type: 'superagent-cycle', runId: cycleRun },
    });
    const missingRun = randomUUID();
    const missingCycle = notice(userId, {
      kind: 'briefing', title: '已失效的周期通知', body: '正文',
      target: { type: 'superagent-cycle', runId: missingRun },
    });
    return { userId, conversation, mail, contacts, task, briefing, briefingRun, cycle, cycleRun, missingCycle, missingRun };
  }
  const { conversation, briefing } = await seedEntries(owner);
  const foreignConversation = randomUUID();
  const foreign = notice(other.user.id, {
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
    executablePath: chromePath,
    headless: true,
  });
  for (const width of [375, 320])
    for (const theme of ['light', 'dark']) {
      // Each cold-start matrix performs repeated launches. Isolate its recipient
      // from the other viewports and the native owner, leaving real rate limits in force.
      const account = await req('/auth/register', owner.token, {
        username: 'entry' + width + theme, displayName: '入口矩阵' + width + theme,
        password: 'isolated-ui-password', invite: (await req('/auth/invitations', owner.token, {})).code,
      });
      const { userId, conversation, mail, contacts, task, briefing, briefingRun, cycle, cycleRun,
        missingCycle, missingRun } = await seedEntries(account);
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
        },
        { account: { ...account, server }, theme },
      );
      const page = await context.newPage();
      page.setDefaultTimeout(18000);
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      // Verify the actual historical read, independent of legacy preference keys.
      let openedConversation;
      page.on('response', res => {
        const id = /^\/api\/pi\/conversations\/([^/]+)$/.exec(new URL(res.url()).pathname)?.[1];
        if (id && res.request().method() === 'GET' && res.ok()) openedConversation = id;
        if (res.status() === 429) errors.push('Unexpected rate limit on ' + new URL(res.url()).pathname);
      });
      const where = () =>
        page.evaluate(
          (last) => ({
            // The assistant pages have no top bar; every other page names itself in the crumb.
            at: document.querySelector('.topbar .crumb b, .pa-header .pa-identity strong')?.textContent || 'assistant',
            last,
            title: document.querySelector('.assistant-workspace-heading h1')?.textContent === '入口验收对话',
            readOnly: document.querySelector('.assistant-workspace-heading .pi-model-status')?.textContent === 'Pi 历史 · 只读',
            overflow: document.documentElement.scrollWidth > innerWidth,
          }),
          openedConversation,
        );
      const launch = async (query) => {
        openedConversation = undefined;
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
      assert.ok(state.readOnly);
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
      assert.ok(state.readOnly);
      checks.push('launch-link-notification-conversation');

      // Forged or foreign ids open nothing.
      state = await launch(`?notification=${foreign}`);
      assert.equal(state.at, '星屿');
      assert.notEqual(state.last, foreignConversation);
      state = await launch('?piConversation=not-an-id&notification=..%2F' + conversation);
      assert.equal(state.at, '星屿');
      assert.notEqual(state.last, 'not-an-id');
      state = await launch(`?notification=${mail}&%6eotification=${mail}&piConversation=${conversation}`);
      assert.equal(state.at, '星屿');
      checks.push('forged-foreign-and-duplicate-ignored');

      for (const [id, runId, endpoint, body] of [
        [briefing, briefingRun, 'briefing', '入口验收旧简报正文'],
        [cycle, cycleRun, 'cycles', '入口验收周期正文'],
      ]) {
        const report = page.waitForResponse((res) =>
          res.url() === `${server}/api/superagent/${endpoint}?run=${runId}` && res.ok());
        [state] = await Promise.all([launch(`?notification=${id}`), report]);
        assert.equal(state.at, '星屿');
        await page.locator('.pa-page').waitFor();
        const dialog = page.getByRole('dialog', { name: endpoint === 'briefing' ? '简报' : '周期计划' });
        await dialog.getByText(body, { exact: true }).waitFor();
        if (endpoint === 'briefing') {
          const geometry = await dialog.evaluate((el) => {
            const form = el.querySelector('form[aria-label="设置周期简报"]');
            const visible = [...form.querySelectorAll('select, input:not([type="checkbox"]), button')];
            const box = form.getBoundingClientRect();
            const bounds = visible.map(control => control.getBoundingClientRect());
            return {
              count: bounds.length,
              clipped: bounds.some(b => b.height < 32 || b.left < box.left - 1 || b.right > box.right + 1),
              overflow: el.scrollWidth > el.clientWidth + 1 || form.scrollWidth > form.clientWidth + 1,
              grid: getComputedStyle(form).display,
            };
          });
          assert.ok(geometry.count >= 5);
          assert.equal(geometry.grid, 'grid', 'briefing styling must load before visiting the agenda');
          assert.equal(geometry.clipped || geometry.overflow, false, JSON.stringify(geometry));
        }
        assert.equal(await page.locator('.superagent-caretaker.is-page').count(), 0);
        assert.equal((await where()).overflow, false);
        await page.screenshot({ path: join(output, `entry-${endpoint}-${width}-${theme}.png`) });
        checks.push('notification-run-' + endpoint);
      }

      if (theme === 'light') {
        const index = server + '/api/superagent/cycles';
        const target = index + '?run=' + cycleRun;
        const stale = index + '?run=' + missingRun;
        const panel = page.getByRole('dialog', { name: '周期计划' });
        const report = panel.locator('.sa-cycle-report').filter({ hasText: '入口验收周期' });
        const requests = [];
        page.on('request', req => {
          if (req.url().startsWith(index)) requests.push([req.method(), req.url()]);
        });
        const gone = page.waitForResponse(res => res.url() === stale && res.status() === 404);
        await Promise.all([launch('?notification=' + missingCycle), gone]);
        await report.locator('summary').waitFor({ timeout: 4000 });
        await panel.getByText(/通知指向的周期报告已不可用/).waitFor();
        assert.equal(await panel.locator('.sa-cycle-report[open]').count(), 0);
        const poll = page.waitForResponse(res => res.url() === index && res.ok());
        await poll;
        assert.equal(requests.filter(([, url]) => url === stale).length, 1);
        assert.ok(await panel.getByText(/通知指向的周期报告已不可用/).isVisible());
        assert.equal((await where()).overflow, false);
        await page.screenshot({ path: join(output, `entry-cycle-missing-${width}.png`) });
        checks.push('missing-report-retains-recent-list-without-redirect-or-repeat');

        // A transient outage must retry the specific report, never a different row.
        await page.route(target, route => route.fulfill({ status: 503, json: { error: '合成读取中断' } }), { times: 1 });
        const interrupted = page.waitForResponse(res => res.url() === target && res.status() === 503);
        await Promise.all([launch('?notification=' + cycle), interrupted]);
        const retry = panel.getByRole('button', { name: '重新读取', exact: true });
        await retry.waitFor({ timeout: 2000 });
        const recovered = page.waitForResponse(res => res.url() === target && res.ok());
        await retry.click();
        await recovered;
        await report.getByText('入口验收周期正文', { exact: true }).waitFor();
        await report.locator('summary').click();
        await page.waitForResponse(res => res.url() === target && res.ok());
        assert.equal(await panel.locator('.sa-cycle-report[open]').count(), 0);
        assert.equal(await retry.count(), 0);
        assert.ok(requests.every(([method]) => method === 'GET'));
        checks.push('retry-specific-cycle-after-outage-without-reopening-or-writing');
      }

      // Warm start: the app is open on another page when a notice is tapped.
      await page.goto(server + '/?notification=' + contacts);
      // Wait for the notification destination, not the initial startup page's crumb.
      await page.locator('.topbar .crumb b').filter({ hasText: /^联系人$/ }).waitFor();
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
      at: document.querySelector('.topbar .crumb b, .pa-header .pa-identity strong')?.textContent || 'assistant',
      stored: [...Object.values(localStorage)].includes(id),
    }),
    conversation,
  );
  assert.deepEqual(opened, { at: '我的账号', stored: false });
  assert.equal(await page.locator('.pa-page').count(), 0);
  await signedOut.close();
  const native = await browser.newContext({ viewport: { width: 1024, height: 640 } });
  await native.addInitScript(() => {
    window.CapacitorCustomPlatform = { name: 'android' };
    let listenerId = 0;
    window.Capacitor = {
      PluginHeaders: [{ name: 'AstralEntry', methods: [
        { name: 'addListener', rtype: 'callback' }, { name: 'removeListener', rtype: 'callback' },
      ] }],
      nativeCallback(plugin, method, options, callback) {
        if (method === 'addListener') {
          const id = String(++listenerId);
          window.deliverEntry = callback;
          const retained = sessionStorage.getItem('retained-native-url');
          if (retained) {
            sessionStorage.removeItem('retained-native-url');
            queueMicrotask(() => callback({ url: retained }));
          }
          return Promise.resolve(id);
        }
        if (options.callbackId === String(listenerId)) window.deliverEntry = undefined;
        return Promise.resolve();
      },
    };
  });
  const nativePage = await native.newPage();
  nativePage.setDefaultTimeout(18000);
  await nativePage.goto(server);
  await nativePage.waitForFunction(() => window.deliverEntry);
  await nativePage.evaluate(() => {
    sessionStorage.setItem('retained-native-url', 'astralhub://page?page=superagent');
    localStorage.setItem('astral.startup-page:' + encodeURIComponent(location.origin) + ':legacy', 'workspace');
  });
  await nativePage.reload();
  await nativePage.getByLabel('用户名').waitFor();
  await nativePage.waitForFunction(() => !sessionStorage.getItem('retained-native-url'));
  assert.equal(await nativePage.locator('.pa-page').count(), 0);
  const nativeChecks = ['retained-native-link-waits-for-account'];
  const login = async (username) => {
    await nativePage.getByLabel('服务器地址').fill(server);
    await nativePage.getByLabel('用户名').fill(username);
    await nativePage.getByLabel('密码', { exact: true }).fill('isolated-ui-password');
    await nativePage.locator('form').getByRole('button', { name: '登录', exact: true }).click();
  };
  let unreadReads = 0;
  let unreadCount = 3;
  await nativePage.route('**/api/focus-radar/unread', (route) => {
    unreadReads++;
    return route.fulfill({ json: { unreadCount } });
  });
  await login('entryui');
  await nativePage.locator('.pa-page').waitFor();
  await nativePage.locator('nav[aria-label="主导航"] .unread-count[aria-label="3 条未读动态"]').waitFor();
  assert.equal(unreadReads, 1);
  assert.equal(await nativePage.locator('.superagent-caretaker').count(), 0);
  unreadCount = 4;
  await nativePage.evaluate(() => window.dispatchEvent(new Event('astral:unread-change')));
  await nativePage.locator('nav[aria-label="主导航"] .unread-count[aria-label="4 条未读动态"]').waitFor();
  assert.equal(unreadReads, 2);
  nativeChecks.push('native-queue-overrides-workspace-startup', 'single-pa-badge-subscription-refresh');

  await nativePage.waitForFunction(() => window.deliverEntry);
  const sendNative = (entry) => nativePage.evaluate((value) => window.deliverEntry(value), entry);
  const legacyUnread = nativePage.waitForResponse('**/api/focus-radar/unread');
  await sendNative({ url: 'astralhub://page?page=superagent&view=legacy' });
  await legacyUnread;
  await nativePage.locator('.superagent-caretaker.is-page').waitFor();
  await nativePage.waitForFunction(() => !document.querySelector('.pa-page'));
  assert.equal(await nativePage.locator('.superagent-caretaker').count(), 1);
  assert.equal(unreadReads, 3);
  nativeChecks.push('single-visible-legacy-badge-subscription');
  await sendNative({ url: 'astralhub://page?page=focus-radar' });
  await nativePage.locator('.focus-radar').waitFor();
  await sendNative({ url: 'astralhub://page?page=superagent' });
  await nativePage.locator('.pa-page').waitFor();
  const paCard = (title) => nativePage.getByRole('button', { name: '打开原记录：' + title, exact: true });
  await openPaTool(nativePage.locator('.pa-conversation'), '今日简报');
  await paCard(ownerAgenda).waitFor();
  assert.equal(await paCard(otherAgenda).count(), 0);
  const ownHome = await req('/personal-agent/home', owner.token);
  const agendaCard = ownHome.cards.find((card) => card.title === ownerAgenda);
  assert.equal(agendaCard?.sourceRef.type, 'agenda');
  assert.equal(agendaCard?.action.type, 'open-agenda');
  const recall = nativePage.getByRole('dialog', { name: '回忆' });
  await openPaTool(nativePage.locator('.pa-conversation'),'回忆');
  await recall.getByRole('button', { name: '打开原记录：' + ownerAgenda, exact: true }).waitFor();
  assert.equal(await recall.getByRole('button', { name: '打开原记录：' + otherAgenda, exact: true }).count(), 0);
  await nativePage.keyboard.press('Escape');
  await recall.waitFor({ state: 'hidden' });
  await openPaSettings(nativePage.locator('.pa-conversation'));
  await nativePage.getByRole('combobox', { name: '发送方式' }).selectOption('delegate');
  await nativePage.keyboard.press('Escape');

  await nativePage.getByRole('textbox', { name: '给 Personal Agent 写消息' }).fill(delegatedInput);
  const [receipt] = await Promise.all([
    nativePage.waitForResponse((response) =>
      response.url() === server + '/api/superagent/tasks' && response.request().method() === 'POST'),
    nativePage.getByRole('button', { name: '发送消息', exact: true }).click(),
  ]);
  assert.equal(receipt.status(), 202);
  const { task: delegated } = await receipt.json();
  await nativePage.locator('[aria-label="委派记录"]').getByText(delegatedReport, { exact: true }).waitFor();
  assert.deepEqual(reports, [delegated.id]);
  assert.equal((await req('/superagent/tasks/' + delegated.id, owner.token)).task.status, 'succeeded');
  assert.deepEqual(
    await req('/superagent/tasks/' + delegated.id, other.token),
    { task: null },
  );
  nativeChecks.push('live-pa-home-timeline-and-delegation');
  await nativePage.getByRole('navigation', { name: '主导航' })
    .getByRole('button', { name: '智能助手', exact: true }).click();
  await nativePage.locator('.assistant-workspace-heading').waitFor();
  nativeChecks.push('legacy-mode-focus-radar-return-to-pa', 'pa-opens-pi');

  const draft = '原生入口合成草稿';
  await sendNative({ draft: { source: 'share', text: draft }, deliveryId: randomUUID() });
  const share = nativePage.getByRole('region', { name: '待带入的草稿' });
  await share.getByText(draft, { exact: true }).waitFor();
  assert.deepEqual(reports, [delegated.id]);
  nativeChecks.push('native-share-pending-unsent-workspace-draft');

  // A normal reload without an entry respects both startup options.
  await nativePage.reload();
  await nativePage.waitForFunction(() => document.querySelector('.topbar .crumb b')?.textContent === '工作台');
  await nativePage.evaluate(() =>
    localStorage.setItem('astral.startup-page:' + encodeURIComponent(location.origin) + ':legacy', 'conversation'));
  await nativePage.reload();
  await nativePage.locator('.assistant-workspace-heading').waitFor();
  nativeChecks.push('workspace-and-pi-startup-options');

  // Use two real session generations. Hold owner A's notification response until owner B signs in.
  const releaseNotice = Promise.withResolvers();
  const finishedNotice = Promise.withResolvers();
  await nativePage.route(`**/api/notifications/${briefing}`, async (route) => {
    const response = await route.fetch();
    await nativePage.evaluate(() => { window.oldNoticeHeld = true; });
    await releaseNotice.promise;
    await route.fulfill({ response }).catch(() => {});
    finishedNotice.resolve();
  });
  await nativePage.waitForFunction(() => window.deliverEntry);
  await sendNative({ url: `astralhub://notification?id=${briefing}` });
  await nativePage.waitForFunction(() => window.oldNoticeHeld);
  await nativePage.locator('.sidebar .profile').click();
  await nativePage.getByRole('button', { name: '退出登录' }).click();
  await nativePage.getByLabel('用户名').waitFor();
  unreadCount = 0;
  await login('entryother');
  await nativePage.locator('.pa-page').waitFor();
  releaseNotice.resolve();
  await finishedNotice.promise;
  await openPaTool(nativePage.locator('.pa-conversation'), '今日简报');
  await paCard(otherAgenda).waitFor();
  assert.equal(await paCard(ownerAgenda).count(), 0);
  assert.equal(await nativePage.getByRole('dialog', { name: '简报', exact: true }).count(), 0);
  assert.equal(await nativePage.locator('nav[aria-label="主导航"] .unread-count').count(), 0);
  assert.equal(await nativePage.getByText(delegatedInput, { exact: true }).count(), 0);
  await openPaTool(nativePage.locator('.pa-conversation'),'回忆');
  await recall.getByRole('button', { name: '打开原记录：' + otherAgenda, exact: true }).waitFor();
  assert.equal(await recall.getByRole('button', { name: '打开原记录：' + ownerAgenda, exact: true }).count(), 0);
  nativeChecks.push('live-pa-home-and-timeline-isolated-after-switch');
  nativeChecks.push('account-switch-discards-old-notice-and-badge');
  await native.close();

  const demo = await browser.newPage();
  await demo.goto(server + '/?demo=superagent');
  await demo.locator('.pa-demo').waitFor();
  await demo.goto(server + '/?demo=superagent&view=legacy');
  await demo.locator('.superagent-caretaker.is-page').waitFor();
  await demo.close();
  nativeChecks.push('phase-one-pa-and-legacy-demo-links');
  await writeFile(
    join(output, 'results.json'),
    JSON.stringify(
      {
        execution: 'isolated HTTP/SQLite, two synthetic accounts, headless Chrome, simulated Capacitor bridge',
        results,
        nativeChecks,
      },
      null,
      2,
    ) + '\n',
  );
  console.log(JSON.stringify({ results, nativeChecks }));
} finally {
  await browser?.close();
  if (app) {
    app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
  }
  await rm(root, { recursive: true, force: true });
}

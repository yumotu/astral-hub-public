import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { signInContext } from '../offline-app.mjs';
import { openPaSettings, paProfile } from '../pa-controls.mjs';
import { builtPaths, exactButton, openBrowserRun, openSignedInContext, startScenarioApp, writeResults } from '../lib/browser-fixture.mjs';
import { tmpdir } from 'node:os';

// Real signed-in application, disposable SQLite, no remote executors or mail.
async function paPlan(args) {
  const { distDir, output: out } = builtPaths(args, 'out/pa-planning');
  await using runBrowser = await openBrowserRun(out);
  const results = [];
  const browser = await runBrowser.launch();
  async function check(width, height, theme) {
    await using app = await startScenarioApp({ distDir, tag: 'plan' });
    const context = await openSignedInContext(browser, {
      viewport: { width, height },
      hasTouch: width < 700,
      isMobile: width < 700,
      reducedMotion: 'reduce',
    }, { ...app, theme });
    const page = await context.newPage();
    page.setDefaultTimeout(7500);
    const errors = [],
      writes = [],
      reads = [];
    const api = async (path, body, method = body ? 'POST' : 'GET') => {
      const r = await fetch(app.server + '/api/' + path, {
        method,
        headers: { Authorization: 'Bearer ' + app.owner.token, 'Content-Type': 'application/json' },
        body: body && JSON.stringify(body),
      });
      const v = await r.json();
      assert.ok(r.ok, path + ' ' + r.status);
      return v;
    };
    const rows = async () => (await api('superagent/agenda')).items;
    const add = (title) =>
      api('superagent/agenda', {
        id: randomUUID(),
        title,
        kind: 'todo',
        time: null,
        date: null,
        notes: '',
      });
    const pa = page.locator('.pa-conversation');
    const panel = pa.locator('.pa-plan');
    const editor = pa.locator('.pa-composer textarea');
    const button = (name, scope = pa) =>
      scope.getByRole('button', { name, exact: typeof name === 'string' });
    const send = async (msg) => {
      await editor.fill(msg);
      await button('发送消息').click();
    };
    const confirm = button(/^全部加入日程/, panel);
    const bounds = {};
    const onScreen = async (key, target) => {
      const b = await target.evaluate((el) => {
        const view = el.closest('.pa-stream').getBoundingClientRect();
        const rect = el.getBoundingClientRect();
        return { top: rect.top, bottom: rect.bottom, min: view.top, max: view.bottom };
      });
      bounds[key] = b;
      assert.ok(b.min <= b.top + 1 && b.bottom <= b.max + 1, key + ' ' + JSON.stringify(b));
    };
    const shot = async (name) => {
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: join(out, width + '-' + name + '.png') });
      assert.ok(
        await pa.evaluate((el) =>
          [
            el,
            document.documentElement,
            ...el.querySelectorAll('.pa-stream,.pa-plan,dialog[open]'),
          ].every((v) => v.scrollWidth <= v.clientWidth + 1),
        ),
        name + ' no overflow',
      );
    };
    let lose = false;
    let receiptView = 'live';
    let checkFault;
    try {
      for (const title of [
        '核对集合点变更 8 分钟',
        '补齐路线图 12 分钟',
        '标出沿途避雨点 10 分钟',
        '查看实时公交 6 分钟',
      ])
        await add(title);
      const before = await rows();
      await context.route('**/*', async (route) => {
        const req = route.request();
        const { origin, pathname } = new URL(req.url());
        if (origin !== app.server) {
          errors.push('external');
          return route.abort();
        }
        if (
          pathname === '/api/superagent/agenda' &&
          receiptView !== 'live' &&
          req.method() === 'GET'
        ) {
          if (receiptView === 'unavailable')
            return route.fulfill({ status: 503, json: { error: '临时离线' } });
          const items = (await rows()).filter((item) => item.title.startsWith('专注 ·'));
          return route.fulfill({
            json: { items: receiptView === 'missing' ? items.slice(1) : items },
          });
        }
        if (pathname.startsWith('/api/personal-agent/runs')) {
          if (req.method() === 'GET') {
            reads.push(pathname);
            if (checkFault && pathname.endsWith('/' + writes[3].id)) {
              const fault = checkFault;
              checkFault = undefined;
              if (fault === 'offline')
                return route.fulfill({ status: 503, json: { error: '暂时无法核对日程' } });
              const response = await route.fetch();
              const data = await response.json();
              if (fault === 'all-archived') {
                data.run.receipt.items = data.run.receipt.items.map(({ id, original }) => ({
                  id,
                  original,
                  archived: true,
                }));
              } else if (fault === 'wrong-order') data.run.receipt.items.reverse();
              else await fault();
              return route.fulfill({ response, json: data });
            }
          } else {
            writes.push({ pathname, ...req.postDataJSON() });
            if (pathname.endsWith('/confirm') && lose) {
              lose = false;
              const actual = await route.fetch();
              assert.equal(actual.status(), 200);
              return route.fulfill({ status: 503, json: { error: '合成回执丢失' } });
            }
          }
        } else if (
          req.method() !== 'GET' &&
          /^\/api\/(pi|assistant\/conversations|superagent\/(tasks|agenda)|personal-agent\/(messages|conversations))/.test(
            pathname,
          )
        ) {
          errors.push(pathname);
          return route.abort();
        }
        return route.continue();
      });
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(app.server);
      await editor.waitFor();
      await send('明天上午只有40分钟，帮我安排');
      await confirm.waitFor();
      const original = await panel.locator('.pa-plan-rows >button').count();
      assert.ok(original >= 2);
      assert.equal((await rows()).length, before.length);
      const motion = await panel.locator('.pa-plan-rows').evaluate((el) => ({
        reduced: matchMedia('(prefers-reduced-motion: reduce)').matches,
        animation: getComputedStyle(el).animationName,
        active: el.getAnimations().length,
      }));
      assert.deepEqual(motion, { reduced: true, animation: 'none', active: 0 });
      await shot('plan');
      await onScreen('heading', panel.locator('header'));
      await onScreen('batch', confirm);
      const modelNote = pa.getByText(/尚未配置模型/);
      assert.equal(await modelNote.count(), 0);
      await editor.fill('谈谈河岸的四季变化');
      await modelNote.waitFor();
      assert.ok(await button('发送消息').isDisabled());
      await editor.fill('');
      await modelNote.waitFor({ state: 'hidden' });
      await onScreen('returnToPlan', confirm);
      await send('改成20分钟');
      await panel.getByText('从 40 分钟调整到 20 分钟').waitFor();
      assert.equal(writes[1].parentId, writes[0].id);
      await shot('adjusted');
      await onScreen('adjustedHeading', panel.locator('header'));
      await onScreen('adjustedBatch', confirm);
      assert.equal(await panel.getByText('可以继续说「改成 20 分钟」。').count(), 0);
      await add('临时加入的待办 5 分钟');
      await confirm.click();
      await panel.getByRole('alert').waitFor();
      assert.equal((await rows()).length, before.length + 1);
      await shot('conflict');
      await onScreen('conflict', button('重新读取', panel));
      assert.equal(await confirm.count(), 0);
      const conflict = {
        message: await panel.getByRole('alert').innerText(),
        added: (await rows()).length - before.length - 1,
      };
      await button('重新读取', panel).click();
      await button('重新规划', panel).waitFor();
      await shot('stale');
      await onScreen('recover', button('重新规划', panel));
      await button('重新规划', panel).click();
      await confirm.waitFor();
      await shot('recovered');
      await panel.getByText('原始请求', { exact: true }).waitFor();
      const budget = panel.getByRole('combobox', { name: '调整总时长' });
      assert.equal(await budget.inputValue(), '20');
      assert.equal(await budget.evaluate((el) => el.selectedOptions[0].textContent), '20 分钟');
      assert.equal((await rows()).length, before.length + 1);
      const count = await panel.locator('.pa-plan-rows >button').count();
      assert.ok(count >= 2, 'multi slot');
      assert.equal(await confirm.innerText(), '全部加入日程 · ' + count + ' 项');
      lose = true;
      await confirm.click();
      await panel.getByText(/加入结果待核对/).waitFor();
      await button('重新读取', panel).click();
      await panel.getByText('已加入日程 · ' + count + ' 项').waitFor();
      assert.equal(await confirm.count(), 0);
      assert.equal((await rows()).length, before.length + 1 + count);
      assert.deepEqual(
        writes.filter((r) => r.pathname.endsWith('/confirm')).map((r) => r.count),
        [writes[2].count, count],
      );
      assert.equal(writes[4].revision > 0, true);
      await shot('receipt');
      await onScreen('receipt', panel.locator('header'));
      await button('打开对话资料').click();
      const drawer = pa.getByRole('dialog', { name: '对话资料' });
      await drawer.locator('summary').filter({ hasText: '日程' }).click();
      await drawer.getByText('本轮已加入').waitFor();
      assert.equal(
        await drawer.locator('.pa-resource-target').filter({ hasText: '专注 ·' }).count(),
        count,
      );
      await shot('drawer');
      const refreshAgenda = () =>
        page.evaluate(() => window.dispatchEvent(new Event('astral:agenda-changed')));
      receiptView = 'only';
      await refreshAgenda();
      await drawer.getByText('下一项已在上方显示。').waitFor();
      await drawer.getByText('下一项 · 来自本轮', { exact: true }).waitFor();
      assert.doesNotMatch(
        await drawer.locator('.pa-agenda-next small').first().innerText(),
        /来自本轮/,
      );
      assert.equal(await drawer.locator('[data-agenda-id]').count(), count);
      const visibleIds = await drawer
        .locator('[data-agenda-id]')
        .evaluateAll((entries) => entries.map((el) => el.dataset.agendaId));
      assert.equal(new Set(visibleIds).size, count);
      await shot('agenda-receipt');
      receiptView = 'missing';
      await refreshAgenda();
      await drawer.getByText('1 项已不在当前日程中，请核对。').waitFor();
      assert.equal(await drawer.locator('[data-agenda-id]').count(), count - 1);
      receiptView = 'unavailable';
      await refreshAgenda();
      await drawer.getByText('本轮已加入 ' + count + ' 项，当前状态待核对。').waitFor();
      assert.equal(await drawer.locator('[data-agenda-id]').count(), 0);
      await shot('agenda-unavailable');
      receiptView = 'live';
      await button('重试', drawer).click();
      await drawer.getByText('本轮已加入', { exact: true }).waitFor();
      assert.equal(
        await drawer.locator('.pa-resource-target').filter({ hasText: '专注 ·' }).count(),
        count,
      );
      await page.keyboard.press('Escape');
      await page.reload();
      await panel.getByText('已加入日程 · ' + count + ' 项').waitFor();
      await button('收起方案').click();
      await pa.getByRole('button', { name: '星屿，查看活动' }).click();
      await pa.locator('.pa-plan-history summary').click();
      await pa.locator('.pa-plan-history button').filter({ hasText: '已加入日程' }).first().click();
      await panel.getByText('已加入日程 · ' + count + ' 项').waitFor();
      assert.equal(writes.length, 5);
      assert.equal((await rows()).length, before.length + 1 + count);
      // Independent local HTTP client edits real rows without emitting any browser event.
      const runPath = 'personal-agent/runs/' + writes[3].id;
      const { receipt } = (await api(runPath)).run;
      assert.equal(receipt.ids.length, 3);
      const [moved, floating, removed] = receipt.items;
      const initialSlot = (i) => '原定 ' + i.date + ' ' + i.time;
      const change = (item, patch) =>
        api(
          'superagent/agenda/' + item.id,
          { revision: item.revision, ...patch },
          patch ? 'PATCH' : 'DELETE',
        );
      const later = new Date(Date.parse(moved.date) + 86400000).toISOString().slice(0, 10);
      const title = '改在桥西集合';
      const downloads = [];
      page.on('download', (file) => downloads.push(file));
      const openExport = button('导出本轮', panel);
      const calendar = pa.getByRole('dialog', { name: '导出本轮日程' });
      const download = button('下载 2 项 · .ics', calendar);
      checkFault = 'all-archived';
      await openExport.click();
      await calendar.getByText(/已全部归档/).waitFor();
      assert.equal(await button(/下载/, calendar).count(), 0);
      await button('返回回执', calendar).click();
      await openExport.click();
      await button('下载 3 项 · .ics', calendar).waitFor();
      assert.equal(await calendar.locator('li').count(), 3);
      await shot('calendar-batch');
      const entered = Promise.withResolvers();
      const release = Promise.withResolvers();
      checkFault = () => {
        entered.resolve();
        return release.promise;
      };
      const timeout = setTimeout(() => entered.reject(new Error('下载前未发起复核')), 8000);
      try {
        await Promise.all([button('下载 3 项 · .ics', calendar).click(), entered.promise]);
        await page.keyboard.press('Escape');
      } finally {
        clearTimeout(timeout);
        release.resolve();
      }
      assert.ok(await openExport.evaluate((node) => node === document.activeElement));
      await change(moved, { date: later, time: '09:45', title });
      await change(floating, { time: null });
      await change(removed);
      await button('打开对话资料').click();
      await drawer.locator('summary').filter({ hasText: '日程' }).click();
      const active = drawer.locator('[data-agenda-id="' + moved.id + '"]');
      await active.getByText('已改期 · ' + initialSlot(moved)).waitFor();
      assert.match(await active.innerText(), /09:45/);
      await drawer
        .locator('[data-agenda-id="' + floating.id + '"]')
        .getByText('已撤去定时 · ' + initialSlot(floating))
        .waitFor();
      await drawer.locator('.pa-agenda-archive').getByText(initialSlot(removed)).waitFor();
      assert.equal(await drawer.locator('[data-agenda-id="' + removed.id + '"]').count(), 0);
      assert.equal(await drawer.getByText(removed.title, { exact: true }).count(), 0);
      await drawer.locator('.pa-agenda-archive').scrollIntoViewIfNeeded();
      await shot('drawer-changed');
      await page.keyboard.press('Escape');
      await panel.getByText('确认时加入 3 项 · 已归档 1 项').waitFor();
      const linked = panel.locator('.pa-plan-rows button').filter({ hasText: title });
      assert.ok((await linked.innerText()).includes(later + ' 09:45'));
      await linked.getByText('已改期 · ' + initialSlot(moved)).waitFor();
      await panel.getByText('已撤去定时 · ' + initialSlot(floating)).waitFor();
      await panel.locator('.pa-plan-archive').getByText(initialSlot(removed)).waitFor();
      assert.equal(await panel.locator('.pa-plan-rows button').count(), 2);
      assert.ok(!(await panel.innerText()).includes(removed.title));
      await shot('changed');
      for (const fault of ['offline', 'wrong-order']) {
        checkFault = fault;
        await button('核对日程', panel).click();
        await panel.getByRole('alert').waitFor();
        await panel.getByText(/以下为上次读取/).waitFor();
        assert.ok(await linked.isDisabled());
        assert.equal(await confirm.count(), 0);
        if (fault === 'offline') await shot('check-failed');
        await button('重新读取', panel).click();
        await panel.getByText('确认时加入 3 项 · 已归档 1 项').waitFor();
        assert.ok(await linked.isEnabled());
      }
      // The independent writer may edit an item after preview but before download.
      checkFault = 'offline';
      await openExport.click();
      await calendar.getByRole('alert').waitFor();
      await button('重新核对', calendar).click();
      await download.waitFor();
      assert.equal(await calendar.locator('li').count(), 2);
      assert.match(await calendar.innerText(), /09:45/);
      assert.match(await calendar.innerText(), /全天/);
      assert.match(await calendar.innerText(), /已归档，不导出/);
      assert.ok(!(await calendar.innerText()).includes(removed.title));
      await shot('calendar-revised');
      checkFault = 'wrong-order';
      await download.click();
      await calendar.getByRole('alert').waitFor();
      assert.equal(await download.count(), 0);
      await button('重新核对', calendar).click();
      await download.waitFor();
      await change(
        { ...moved, revision: 2 },
        { date: moved.date, time: moved.time, title: '已恢复原时刻' },
      );
      await download.click();
      await calendar.getByText(/日程已变化，未下载/).waitFor();
      assert.equal(downloads.length, 0);
      await calendar.getByText('已恢复原时刻').waitFor();
      await shot('calendar-stale');
      const ready = page.waitForEvent('download');
      await download.click();
      const file = await ready;
      assert.equal(file.suggestedFilename(), '星屿-本轮日程.ics');
      const text = (await readFile(await file.path(), 'utf8')).replaceAll('\r\n ', '');
      assert.equal(downloads.length, 1);
      assert.equal(text.match(/BEGIN:VEVENT/g).length, 2);
      assert.equal(new Set(text.match(/^UID:.+$/gm)).size, 2);
      assert.ok(text.includes('DTSTART;VALUE=DATE:' + floating.date.replaceAll('-', '')));
      assert.ok(text.includes('SUMMARY:' + floating.title));
      assert.ok(text.includes('SUMMARY:已恢复原时刻'));
      for (const denied of [...receipt.ids, title, removed.title, 'DESCRIPTION:'])
        assert.ok(!text.includes(denied));
      await button('返回回执', calendar).click();
      await calendar.waitFor({ state: 'detached' });
      // Local agenda notifications also refresh ordinary (non-focus) confirmations.
      await refreshAgenda();
      await panel.getByText('已编辑 · 时间未变').waitFor();
      assert.equal(
        (await panel.locator('.pa-plan-rows button').first().innerText()).split('\n')[0],
        '已恢复原时刻',
      );
      assert.equal(await panel.getByText(/已改期/).count(), 0);
      assert.equal(writes.length, 5);
      assert.equal((await rows()).length, before.length + count);
      await openPaSettings(pa);
      await pa.getByRole('combobox', { name: '发送方式' }).selectOption('planning');
      await page.keyboard.press('Escape');
      await send('明天傍晚的准备清单');
      await panel.getByText('明天傍晚的准备清单').waitFor();
      await button('放弃方案').click();
      await panel.getByText(/已停止，没有添加日程/).waitFor();
      assert.equal((await rows()).length, before.length + count);
      assert.deepEqual(errors, []);
      results.push({
        width,
        height,
        theme,
        original,
        conflict,
        motion,
        bounds,
        count,
        calendar: { downloads: downloads.length, events: 2, staleStopped: true },
        changes: ['rescheduled', 'untimed', 'archived', 'unavailable', 'wrong-order', 'restored'],
        reads: reads.length,
        writes: writes.map((r) => r.pathname),
        errors,
      });
      console.log('PASS', width, original, count);
    } catch (e) {
      console.log(
        (await pa.innerText().catch(() => '')).slice(-440),
        writes.map((r) => r.pathname),
        errors,
      );
      await page.screenshot({ path: join(out, width + '-failure.png') });
      throw e;
    } finally {
      await context.close();

    }
  }
  try {
    for (const arr of [
      [390, 844, 'light'],
      [320, 640, 'dark'],
      [1024, 640, 'light'],
      [1360, 850, 'dark'],
    ])
      await check(...arr);
  } finally {

    await writeResults(out, results);
  }
}

// Calendar time is controlled only in the isolated HTTP server. Leave the browser clock real.
async function paPlanDates(args) {
  const { distDir, output: out } = builtPaths(args, 'out/pa-plan-dates');
  await using runBrowser = await openBrowserRun(out);
  const results = [];
  const browser = await runBrowser.launch();
  // The demo has a real waiting-for-approval card immediately after the plan.
  // When the loading row disappears the stream must keep the date in view.
  async function carryAboveTask(page, server, pa, shot) {
    await page.goto(server + '/?demo=full&preview=materials');
    const byName = (scope, name) => scope.getByRole('button', { name, exact: true });
    await byName(pa, '打开对话资料').click();
    const drawer = pa.getByRole('dialog', { name: '对话资料' });
    await drawer.locator('summary').filter({ hasText: '重点备忘录' }).click();
    await byName(drawer, '安排时间').click();
    await drawer.getByRole('checkbox').first().check();
    await byName(drawer, '对话纪要').click();
    for (let n = 0; n < 2; n++)
      await drawer.getByRole('checkbox', { checked: false }).first().check();
    await byName(drawer, '下一步 · 3/3').click();
    for (let i = 1; i <= 3; i++)
      await drawer.getByRole('textbox', { name: '第 ' + i + ' 项短标题' }).fill('核对资料 ' + i);
    await byName(drawer, '预览安排').click();
    const panel = pa.locator('.pa-plan');
    await byName(panel, '全部加入日程 · 3 项').waitFor();
    await byName(pa, '在星屿继续').click();
    await byName(pa, '打开空白对话').click();
    const editor = pa.locator('.pa-composer textarea');
    await editor.waitFor();
    await byName(pa, '星屿，查看活动').click();
    await pa.locator('.pa-plan-history summary').click();
    await pa.locator('.pa-plan-history button').filter({ hasText: '45 分钟' }).click();
    await byName(panel, '全部加入日程 · 3 项').waitFor();
    await editor.fill('改成30分钟');
    await byName(pa, '发送消息').click();
    await byName(panel, '全部加入日程 · 2 项').click();
    await byName(panel, '续排暂缓项').click();
    const date = panel.getByRole('combobox', { name: '续排日期' });
    const tomorrow = await date.locator('option').last().getAttribute('value');
    await date.selectOption(tomorrow);
    await byName(panel, '预览续排').click();
    await byName(panel, '全部加入日程 · 1 项').waitFor();
    await pa.getByText('整理演示项目文档', { exact: true }).first().waitFor();
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
        ),
    );
    const bounds = await panel.evaluate((el) => {
      const frame = el.closest('.pa-stream').getBoundingClientRect();
      return {
        dateTop: el.querySelector('header').getBoundingClientRect().top - frame.top,
        buttonBottom: el.querySelector('.pa-plan-confirm').getBoundingClientRect().bottom - frame.top,
        height: frame.height,
      };
    });
    await shot('carry-with-task');
    assert.ok((await panel.locator('header').innerText()).includes(tomorrow));
    assert.ok(
      bounds.dateTop >= -1 && bounds.buttonBottom <= bounds.height + 1,
      JSON.stringify(bounds),
    );
    return bounds;
  }
  async function check(width, height, theme) {
    let clock = Date.parse('2030-01-02T02:00:00Z');
    await using app = await startScenarioApp({ distDir, tag: 'plandates', now: () => clock });
    const context = await browser.newContext({
      viewport: { width, height },
      hasTouch: width < 700,
      isMobile: width < 700,
      reducedMotion: 'reduce',
    });
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    const errors = [],
      writes = [];
    let dropAck = false;
    const base = '/api/personal-agent/runs';
    const pa = page.locator('.pa-conversation');
    const panel = pa.locator('.pa-plan');
    const heading = panel.locator('header strong');
    const headingText = () =>
      heading.evaluate((el) => {
        const choice = el.closest('header').querySelector('select');
        return choice ? el.innerText + ' · ' + choice.selectedOptions[0].textContent : el.innerText;
      });
    const btn = (name) => panel.getByRole('button', { name, exact: true });
    const confirm = btn('全部加入日程 · 2 项');
    const choose = panel.getByRole('combobox', { name: '选择目标日期' });
    const preview = btn('预览安排');
    async function api(path, body) {
      const res = await fetch(app.server + path, {
        method: body ? 'POST' : 'GET',
        headers: { Authorization: 'Bearer ' + app.owner.token, 'Content-Type': 'application/json' },
        body: body && JSON.stringify(body),
      });
      assert.ok(res.ok, path + ' ' + res.status);
      return res.json();
    }
    const rows = async () => (await api('/api/superagent/agenda')).items;
    const shot = async (name) => {
      await page.evaluate(() => document.fonts.ready);
      assert.ok(
        await pa.evaluate((el) =>
          [
            document.documentElement,
            el,
            ...el.querySelectorAll('.pa-stream,.pa-plan,.pa-replan'),
          ].every((e) => e.scrollWidth <= e.clientWidth + 1),
        ),
        name + ' overflow',
      );
      await page.screenshot({ path: join(out, width + '-' + name + '.png') });
    };
    try {
      await signInContext(context, { ...app, theme });
      const focus = [
        { title: '核对集合位置', cost: 20 },
        { title: '整理路线图', cost: 15 },
      ];
      const before = (await rows()).length;
      await api(base, { id: randomUUID(), goal: '明天上午安排两项对话资料', focus });
      await context.route('**/*', async (route) => {
        const req = route.request();
        const { origin, pathname } = new URL(req.url());
        if (
          origin !== app.server ||
          (req.method() !== 'GET' &&
            /^\/api\/(pi|assistant\/conversations|superagent\/(tasks|agenda))/.test(pathname))
        ) {
          errors.push(pathname);
          return route.abort();
        }
        if (pathname.startsWith(base) && req.method() === 'POST') writes.push(req.postDataJSON());
        if (dropAck && pathname.endsWith('/confirm')) {
          dropAck = false;
          const res = await route.fetch();
          assert.equal(res.status(), 200);
          return route.fulfill({ status: 503, json: { error: '合成丢失回执' } });
        }
        return route.continue();
      });
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(app.server);
      await pa.getByRole('button', { name: '星屿，查看活动' }).click();
      await pa.locator('.pa-plan-history summary').click();
      await pa.locator('.pa-plan-history button').filter({ hasText: '原始请求' }).first().click();
      await confirm.waitFor();
      clock += 22 * 3600_000;
      await confirm.click();
      await btn('重新读取').click();
      await panel.getByText(/首个时段已经开始/).waitFor();
      assert.equal(await confirm.count(), 0);
      await panel.getByText('仍排 2030-01-03').waitFor();
      await shot('started');
      await btn('重新规划').click();
      await confirm.waitFor();
      assert.equal(writes.at(-1).anchor.date, '2030-01-03');
      assert.deepEqual(writes.at(-1).focus, focus);
      assert.match(writes.at(-1).goal, /08:00–12:00/);
      assert.match(await panel.innerText(), /08:05/);
      assert.equal(await headingText(), '2030-01-03 · 35 分钟');
      await shot('replanned');
      const original = writes.at(-1).id;
      const duration = panel.getByRole('combobox', { name: '调整总时长' });
      await duration.selectOption('25');
      assert.equal(await confirm.count(), 0);
      clock += 22 * 3600_000;
      const rejected = page.waitForResponse(
        (r) => r.url() === app.server + base && r.request().method() === 'POST',
      );
      await btn('预览调整').click();
      assert.equal((await rejected).status(), 409);
      await panel.getByRole('alert').waitFor();
      assert.equal(writes.at(-1).parentId, original);
      assert.equal(await duration.count(), 0);
      assert.equal(await panel.locator('.pa-plan-confirm').count(), 0);
      assert.equal((await rows()).length, before);
      await shot('budget-expired');
      await btn('重新读取').click();
      await choose.waitFor();
      await page.reload();
      await choose.waitFor();
      assert.equal(await choose.inputValue(), '');
      assert.equal(await preview.isDisabled(), true);
      assert.equal(await confirm.count(), 0);
      await shot('expired');
      await choose.selectOption('2030-01-04');
      clock += 24 * 3600_000;
      await preview.click();
      await btn('重新读取').click();
      await choose.waitFor();
      assert.equal(await choose.inputValue(), '');
      assert.equal(await preview.isDisabled(), true);
      await choose.selectOption('2030-01-06');
      await panel.getByText('目标 2030-01-06').waitFor();
      await shot('choose');
      await preview.click();
      await confirm.waitFor();
      assert.match(writes.at(-1).goal, /08:00–12:00/);
      const previewHeading = await headingText();
      assert.equal(previewHeading, '2030-01-06 · 35 分钟');
      await shot('new-date');
      assert.equal((await rows()).length, before);
      await confirm.click();
      await panel.getByText('已加入日程 · 2 项').waitFor();
      assert.equal(await headingText(), '原方案 · ' + previewHeading);
      assert.equal(
        await panel.locator('.pa-plan-rows button').filter({ hasText: '2030-01-06' }).count(),
        2,
      );
      await shot('receipt');
      const after = await rows();
      assert.equal(after.length, before + 2);
      for (const item of focus)
        assert.ok(after.some((x) => x.title.includes(item.title) && x.date === '2030-01-06'));
      const attempts = writes.map((w) => w.anchor?.date ?? w.count ?? w.budget);
      assert.deepEqual(attempts, [2, '2030-01-03', 25, '2030-01-04', '2030-01-06', 2]);
      // Three positions, two indistinguishable labels, only thirty minutes free.
      const prior = await rows();
      const id = randomUUID();
      await api(base, {
        id,
        goal: '今天 13:00–13:30 安排三份记录',
        focus: ['核对集合位置', '整理示意图', '核对集合位置'].map((title) => ({ title, cost: 15 })),
      });
      await btn('收起方案').click();
      await pa.getByRole('button', { name: '星屿，查看活动' }).click();
      await pa.locator('.pa-plan-history summary').click();
      await pa.locator('.pa-plan-history button').filter({ hasText: '三份记录' }).click();
      await confirm.waitFor();
      await panel.getByText('未排入 · 第 3 项 核对集合位置').waitFor();
      const offset = writes.length;
      await confirm.click();
      const carry = btn('续排暂缓项');
      const selector = panel.getByRole('combobox', { name: '续排日期' });
      const previewCarry = btn('预览续排');
      await carry.waitFor();
      assert.equal(await headingText(), '原方案 · 2030-01-05 · 30 分钟');
      assert.equal((await rows()).length, prior.length + 2);
      assert.match(await panel.locator('.pa-carry').innerText(), /第 3 项 · 核对集合位置 · 15 分钟/);
      await shot('remaining');
      await page.reload();
      await carry.click();
      assert.equal(await selector.inputValue(), '');
      assert.ok(await previewCarry.isDisabled());
      assert.equal(await selector.evaluate((e) => e === document.activeElement), true);
      await selector.selectOption('2030-01-05');
      await page.keyboard.press('Escape');
      assert.equal(await selector.count(), 0);
      assert.equal(await carry.evaluate((e) => e === document.activeElement), true);
      await carry.click();
      assert.equal(await selector.inputValue(), '');
      await shot('carry-empty');
      await selector.selectOption('2030-01-05');
      await previewCarry.click();
      await panel.getByText('当前没有足够的连续空档。').waitFor();
      assert.equal(await btn('全部加入日程 · 1 项').count(), 0);
      await btn('改看明天').click();
      const addOne = btn('全部加入日程 · 1 项');
      await addOne.waitFor();
      assert.equal(await panel.locator('.pa-plan-selected').count(), 1);
      assert.match(await panel.locator('.pa-plan-selected').innerText(), /第 3 项 · 15 分钟/);
      assert.match(await headingText(), /2030-01-06/);
      assert.equal((await rows()).length, prior.length + 2);
      await shot('carry-preview');
      dropAck = true;
      await addOne.click();
      await btn('重新读取').click();
      await panel.getByText('已加入日程 · 1 项').waitFor();
      await shot('carry-receipt');
      await btn('返回原回执').click();
      await btn('查看续排回执').waitFor();
      assert.equal(await carry.count(), 0);
      await shot('carry-linked');
      await btn('查看续排回执').click();
      await panel.getByText('已加入日程 · 1 项').waitFor();
      const actions = writes.slice(offset);
      assert.deepEqual(
        actions.map((w) => w.count ?? w.anchor.date),
        [2, '2030-01-05', '2030-01-06', 1],
      );
      for (const w of actions.filter((w) => w.anchor)) {
        assert.equal(w.carryFrom, id);
        assert.equal(w.focus, undefined);
      }
      const added = (await rows()).filter((item) => !prior.some((prev) => prev.id === item.id));
      assert.equal(added.length, 3);
      assert.equal(
        added.filter((item) => item.date === '2030-01-06' && item.title.includes('核对集合位置'))
          .length,
        1,
      );
      const withTask = width === 390 ? await carryAboveTask(page, app.server, pa, shot) : undefined;
      assert.deepEqual(errors, []);
      results.push({
        withTask,
        width,
        height,
        theme,
        attempts,
        previewHeading,
        firstAvailable: '08:05',
        carry: { initial: 2, remaining: 1, added: added.length, lostAckRecovered: !dropAck },
        added: after.length - before,
      });
    } catch (e) {
      await page.screenshot({ path: join(out, width + '-failure.png') }).catch(() => {});
      throw e;
    } finally {
      await context.close();

    }
  }
  {
    for (const s of [
      [320, 640, 'dark'],
      [390, 844, 'light'],
      [1024, 640, 'dark'],
    ])
      await check(...s);
    await writeResults(out, results);
    console.log('PA plan dates passed', results.length);
  }
}

// Actual PA tree and signed-in workspace, disposable account and synthetic choices.
async function choiceSearch(args) {
  const { distDir, output } = builtPaths(args, join(tmpdir(), 'astral-dropdowns'));
  await using runBrowser = await openBrowserRun(output);
  await using app = await startScenarioApp({
    distDir,
    tag: 'choices',
  });
  const results = [];
  let browser;
  async function run(width, height, theme, reduce) {
    const phone = width <= 768;
    const context = await openSignedInContext(browser, {
      viewport: { width, height },
      hasTouch: phone,
      isMobile: phone,
      reducedMotion: reduce === 'os' ? 'reduce' : 'no-preference',
    }, { ...app, theme });
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    const writes = [],
      errors = [],
      motion = [],
      views = [];
    const rooms = Array.from({ length: 32 }, (_, i) => {
      const active = {
        nativeId: randomUUID(),
        origin: 'server',
        runtime: { backend: 'pi', projectId: null },
      };
      return {
        id: randomUUID(),
        title: '第' + (i + 1) + '次讨论',
        active,
        segments: [active],
        updatedAt: new Date().toISOString(),
      };
    });
    const same = '沿海湿地鸟类春季迁徙与越冬调查的资料汇总和下轮联合观测日程';
    for (const i of [0, 1])
      Object.assign(rooms[i], {
        title: same,
        id: '11111111-1111-4111-a111-' + (i ? 'bbbb' : 'aaaa') + '12345678',
      });
    const computers = ['甲', '乙', '丙'].map((name, i) => ({
      deviceId: randomUUID(),
      projectId: randomUUID(),
      deviceName: name + '电脑',
      projectName: '观察记录',
      online: i !== 1,
    }));
    const root = page.locator('.pa-conversation');
    const button = (name, scope = root) => scope.getByRole('button', { name, exact: true });
    const trigger = paProfile(root),
      panel = root.getByRole('dialog',{name:'设置',exact:true});
    const finder = panel.locator('dialog.choice-search[open]');
    const search = finder.getByRole('searchbox');
    const items = finder.locator('.choice-list button');
    const input = root.getByRole('textbox', { name: '给 Personal Agent 写消息' });
    const select = (name) => root.getByRole('combobox', { name, exact: true });
    const focused = async (locator) =>
      assert.ok(
        await locator.evaluate((el) => el === document.activeElement),
        'Expected focus on ' + locator,
      );
    const back = async () =>
      assert.ok(
        await page.evaluate(
          () => !dispatchEvent(new Event('astral-native-back', { cancelable: true })),
        ),
      );
    const tag = [width, theme, reduce || 'motion'].join('-');
    async function check(label, locator) {
      await locator.waitFor();
      const geometry = await locator.evaluate(async (el) => {
        await Promise.allSettled(el.getAnimations().map((a) => a.finished));
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        const lum = (css) => {
          ctx.fillStyle = css;
          ctx.fillRect(0, 0, 1, 1);
          return [...ctx.getImageData(0, 0, 1, 1).data]
            .slice(0, 3)
            .map((v) => v / 255)
            .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
            .reduce((total, v, i) => total + v * [0.2126, 0.7152, 0.0722][i], 0);
        };
        function ratio(label) {
          let parent = label;
          while (
            parent.parentElement &&
            getComputedStyle(parent).backgroundColor === 'rgba(0, 0, 0, 0)'
          )
            parent = parent.parentElement;
          const a = lum(getComputedStyle(label).color),
            b = lum(getComputedStyle(parent).backgroundColor);
          return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        }
        const ratios = [
          ...el.querySelectorAll(
            '.choice-field>small,.pa-pref-links button,.choice-list small,.choice-list button,.choice-query [role="status"]',
          ),
        ].map(ratio);
        const r = el.getBoundingClientRect();
        const trigger = document.querySelector('.pa-preference-settings summary').getBoundingClientRect();
        return {
          x: r.left,
          y: r.top,
          bottom: r.bottom,
          right: r.right,
          side: el.dataset.side,
          gap: Math.max(0, trigger.left - r.right, r.left - trigger.right),
          overflow: Math.max(
            el.scrollWidth - el.clientWidth,
            document.documentElement.scrollWidth - innerWidth,
          ),
          width: innerWidth,
          height: innerHeight,
          contrast: Math.min(21, ...ratios),
          wrapped: [...el.querySelectorAll('.choice-field > label')]
            .filter((label) => {
              const range = document.createRange();
              range.selectNodeContents(label);
              return range.getClientRects().length !== 1;
            })
            .map((label) => label.textContent),
          hits: [...el.querySelectorAll('select,button:enabled,input')]
            .filter((node) => {
              const b = node.getBoundingClientRect();
              return b.height > 0 && b.height < 40;
            })
            .map((node) => node.getAttribute('aria-label') || node.tagName),
        };
      });
      views.push({ label, ...geometry });
      assert.ok(
        geometry.x >= -1 &&
          geometry.y >= -1 &&
          geometry.right <= geometry.width + 1 &&
          geometry.bottom <= geometry.height + 1 &&
          geometry.overflow <= 1,
        label + JSON.stringify(geometry),
      );
      assert.deepEqual(geometry.hits, []);
      assert.deepEqual(geometry.wrapped, []);
      assert.ok(geometry.contrast >= 4.5, label + ' contrast ' + geometry.contrast);
      await page.screenshot({ path: join(output, tag + '-' + label + '.png') });
      return geometry;
    }
    page.on('pageerror', (e) => errors.push(e.message));
    await context.route('**/*', async (route) => {
      const req = route.request();
      const { origin, pathname } = new URL(req.url());
      if (origin !== app.server) {
        errors.push('external');
        return route.abort();
      }
      const json = (json) => route.fulfill({ json });
      if (
        pathname.startsWith('/api/') &&
        req.method() !== 'GET' &&
        /\/(superagent|assistant|pi|personal-agent)\//.test(pathname)
      ) {
        writes.push(pathname);
        return route.fulfill({ status: 409, json: { error: '本次不写入' } });
      }
      if (pathname === '/api/assistant/conversations') return json({ conversations: rooms.slice(1) });
      if (pathname === '/api/personal-agent/conversations')
        return json({configured:true, conversations:[{id: rooms[0].id,title:same,backend:'pa',count:0}]});
      if (pathname.startsWith('/api/pi/conversations/')) return json({ turns: [] });
      if (pathname === '/api/superagent/tasks')
        return json({ tasks: [], runtimes: ['Pi', 'Remote'], computers });
      return route.continue();
    });
    try {
      await page.goto(app.server);
      await trigger.waitFor();
      await page.evaluate((reduce) => {
        if (reduce === 'app') document.documentElement.dataset.motion = 'reduced';
        window.effects = [];
        document.addEventListener(
          'animationstart',
          (e) => {
            if (e.target.matches('.pa-panel,.choice-search'))
              window.effects.push(e.animationName);
          },
          true,
        );
      }, reduce);
      await input.fill('请保留这段未发文字');
      await trigger.press('Enter');
      await button('设置').press('Enter');
      const summary = panel.locator('summary');
      await summary.press('Enter');
      await focused(summary);
      await page.keyboard.press('Tab');
      const p = await check('preferences', panel);
      assert.equal(p.gap, 0);
      await focused(select('发送方式'));
      const lookup = button('查找目标话题');
      await lookup.click();
      const bounds = await check('find', finder);
      if (phone) assert.equal(bounds.side, 'sheet');
      await focused(search);
      await search.fill('不在列表');
      await finder.getByText(/没有匹配项/).waitFor();
      await check('empty', finder);
      await search.press('Escape');
      assert.equal(await search.inputValue(), '');
      await search.fill('鸟类');
      assert.equal(await items.count(), 2);
      assert.match(await items.first().innerText(), /星屿对话/);
      assert.match(await items.last().innerText(), /旧对话 · 只读/);
      await search.press('Enter');
      await focused(items.first());
      await page.keyboard.press('End');
      await focused(items.last());
      await page.keyboard.press('Home');
      await focused(items.first());
      await page.keyboard.press('ArrowUp');
      await focused(search);
      if (phone) {
        await page.setViewportSize({ width, height: 326 });
        await page.waitForFunction(
          () =>
            document.querySelector('.choice-search').getBoundingClientRect().bottom <=
            innerHeight + 1,
        );
        await check('keyboard', finder);
        assert.ok(
          await items.last().evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight),
          'the second duplicate identifier should be visible above the keyboard',
        );
        await page.setViewportSize({ width, height });
        await page.waitForFunction(
          () =>
            Math.abs(
              document.querySelector('.choice-search').getBoundingClientRect().bottom - innerHeight,
            ) <= 1,
        );
      }
      await search.fill('ＢＢＢＢ 观测');
      assert.equal(await items.count(), 1);
      await search.press('Enter');
      await finder.waitFor({ state: 'detached' });
      await focused(lookup);
      assert.equal(await select('目标话题').inputValue(), rooms[1].id);
      assert.match(await select('目标话题').locator('option:checked').innerText(), /^旧对话 · 只读/);
      const selected = await check('selected', panel);
      const heading = await panel.locator('h2').boundingBox();
      assert.ok(heading.y >= selected.y-1 && heading.y+heading.height<=height, 'Settings heading visible');
      assert.ok(await lookup.evaluate(el => {
        const r=el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
      }),'The long choice must leave its lookup reachable');
      await lookup.click();
      await focused(search);
      await back();
      await finder.waitFor({ state: 'detached' });
      await focused(lookup);
      await page.keyboard.press('Escape');
      await focused(trigger);
      await openPaSettings(root);
      await select('目标话题').selectOption('');
      await button('关闭详情', panel).click();
      await panel.waitFor({ state: 'detached' });
      assert.equal(await input.inputValue(), '请保留这段未发文字');
      await openPaSettings(root);
      await select('发送方式').selectOption('delegate');
      await select('执行器').selectOption('Remote');
      await button('查找电脑项目').click();
      await check('computers', finder);
      assert.equal(await finder.getByRole('button', { name: /乙电脑/ }).isDisabled(), true);
      await search.fill('电脑');
      await search.press('ArrowDown');
      await page.keyboard.press('ArrowDown');
      await focused(finder.getByRole('button', { name: /丙电脑/ }));
      await page.keyboard.press('Enter');
      assert.equal(
        await select('电脑项目').inputValue(),
        computers[2].deviceId + ':' + computers[2].projectId,
      );
      await back();
      await focused(trigger);
      motion.push(...(await page.evaluate(() => window.effects)));
      if (reduce) assert.deepEqual(motion, []);
      else
        assert.ok(
          motion.includes('pa-panel-reveal') && motion.includes(phone ? 'choice-rise' : 'ui-fade-in'),
        );
      assert.deepEqual(errors, []);
      assert.deepEqual(writes, []);
      results.push({ width, height, theme, reduce, views, motion, writes, errors });
      console.log('PASS', tag, views.length, motion.length);
    } catch (error) {
      console.error(tag, errors, writes);
      await page.screenshot({ path: join(output, tag + '-failure.png') }).catch(() => {});
      throw error;
    } finally {
      await context.close();
    }
  }
  try {
    browser = await runBrowser.launch();
    for (const spec of [
      [320, 568, 'dark', false],
      [390, 844, 'light', 'os'],
      [380, 620, 'light', 'app'],
      [1024, 640, 'dark', false],
      [1360, 850, 'light', 'app'],
    ])
      await run(...spec);
  } finally {


    await writeResults(output, results);
  }
}

// Real isolated schedules with notifications routed to a seeded manual report.
// All schedules stay paused. Manual generation reads only synthetic agenda data.
async function briefingEditor(args) {
  const { distDir, output } = builtPaths(args, '/tmp/astral-briefing-editor');
  await using runBrowser = await openBrowserRun(output);
  await using app = await startScenarioApp({
    distDir,
    tag: 'briefedit',
  });
  const endpoint = '/api/superagent/briefing';
  const results = [],
    failures = [];
  let browser;
  async function call(body, method = body ? 'PUT' : 'GET') {
    const response = await fetch(app.server + endpoint + (method === 'POST' ? '/run' : ''), {
      method,
      headers: { Authorization: 'Bearer ' + app.owner.token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.ok(response.ok, 'fixture endpoint ' + response.status);
    return response.json();
  }
  const reportId = randomUUID(),
    notification = randomUUID();
  try {
    await call({ id: reportId }, 'POST');
    browser = await runBrowser.launch();
    for (const width of [320, 1280]) {
      for (const scenario of [
        'report',
        'save',
        'conflict',
        'adopt',
        'retry',
        'lost',
        'manual',
        'missing',
      ]) {
        try {
          await inspect(width, scenario);
        } catch (error) {
          failures.push({ width, scenario, error: error.message.slice(0, 300) });
          console.error(width, scenario, error.message.slice(0, 155));
        }
      }
    }
    assert.deepEqual(failures, []);
  } finally {


    await writeFile(join(output, 'results.json'), JSON.stringify({ results, failures }, null, 2));
  }

  async function inspect(width, scenario) {
    const mobile = width < 700;
    const context = await browser.newContext({
      viewport: { width, height: mobile ? 740 : 860 },
      isMobile: mobile,
      hasTouch: mobile,
      reducedMotion: 'reduce',
      serviceWorkers: 'block',
    });
    const gate = Promise.withResolvers();
    const errors = [],
      puts = [],
      runs = [];
    try {
      const previous = await call();
      const seed = {
        revision: previous.schedule?.revision ?? 0,
        enabled: false,
        cadence: 'daily',
        time: '08:00',
        weekday: 1,
        timezone: 'Asia/Shanghai',
      };
      const initial = await call(seed);
      const { revision } = initial.schedule;
      await signInContext(context, { ...app, theme: mobile ? 'dark' : 'light' });
      const page = await context.newPage();
      page.setDefaultTimeout(4000);
      page.on('pageerror', (e) => errors.push(e.message));
      await context.route('**/*', async (route) => {
        const req = route.request(),
          url = new URL(req.url());
        if (url.origin !== app.server) {
          errors.push('external');
          return route.abort();
        }
        if (url.pathname === '/api/notifications/' + notification)
          return route.fulfill({
            json: {
              notification: {
                id: notification,
                target: { type: 'superagent-briefing', runId: reportId },
              },
            },
          });
        if (url.pathname === endpoint && req.method() === 'PUT') {
          const data = req.postDataJSON();
          puts.push(data);
          if (data.enabled) {
            errors.push('enabled');
            return route.abort();
          }
          if (scenario === 'save') await gate.promise;
          if (scenario === 'lost') {
            const response = await route.fetch();
            assert.equal(response.status(), 200);
            return route.fulfill({ status: 503, json: { error: '已中断保存回执' } });
          }
          if (scenario === 'retry' && puts.length === 1)
            return route.fulfill({ status: 503, json: { error: '未收到保存回执' } });
        }
        if (url.pathname === endpoint + '/run' && req.method() === 'POST') {
          runs.push(req.postDataJSON().id);
          if (runs.length === 1) {
            if (scenario === 'missing') return route.fulfill({ json: initial });
            const response = await route.fetch();
            assert.equal(response.status(), 200);
            return route.fulfill({ response, json: initial });
          }
        }
        await route.continue();
      });
      await page.goto(app.server + '/?notification=' + notification);
      const panel = page.getByRole('dialog', { name: '简报', exact: true });
      const time = panel.locator('input[type="time"]');
      const zone = panel.locator('input[placeholder="Asia/Shanghai"]');
      const save = exactButton(panel, '保存计划');
      const report = panel.locator('#sa-briefing-' + reportId);
      await time.waitFor();
      assert.equal(await time.inputValue(), '08:00');
      const refresh = async () => {
        const done = page.waitForResponse(
          (res) => new URL(res.url()).pathname === endpoint && res.request().method() === 'GET',
        );
        await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
        await done;
        await page.waitForTimeout(125);
      };
      const shot = async (tag) => page.screenshot({ path: join(output, width + '-' + tag + '.png') });
      if (scenario === 'report') {
        await report.locator('summary').click();
        assert.equal(await report.evaluate((el) => el.open), false);
        await time.focus();
        await refresh();
        assert.equal(
          await report.evaluate((el) => el.open),
          false,
          'passive refresh reopened a collapsed report',
        );
        assert.ok(await time.evaluate((el) => el === document.activeElement));
      } else if (scenario === 'adopt') {
        await time.fill('09:15');
        await call({ ...seed, time: '12:40', timezone: 'UTC', revision });
        await refresh();
        await exactButton(panel, '采用服务器计划').click();
        assert.equal(await time.inputValue(), '12:40');
        assert.equal(await zone.inputValue(), 'UTC');
        assert.equal(puts.length, 0);
        assert.equal(await save.isEnabled(), true);
        await refresh();
        assert.equal(await exactButton(panel, '保留本机修改').count(), 0);
      } else if (scenario === 'lost') {
        await time.fill('09:15');
        await save.click();
        await panel.getByText(/已中断保存回执/).waitFor();
        await exactButton(panel, '重新读取').click();
        await panel.getByText(/服务器已保存这份计划/).waitFor();
        assert.equal(await time.inputValue(), '09:15');
        assert.equal(puts.length, 1);
        assert.equal((await call()).schedule.revision, revision + 1);
        assert.equal(await exactButton(panel, '保留本机修改').count(), 0);
      } else if (scenario === 'manual' || scenario === 'missing') {
        await exactButton(panel, '立即生成').click();
        await panel.getByText(/未核实本次简报/).waitFor();
        await page.reload();
        const lookup = page.waitForRequest(
          (req) =>
            req.method() === 'GET' &&
            new URL(req.url()).pathname === endpoint &&
            new URL(req.url()).searchParams.get('run') === runs[0],
        );
        await exactButton(panel, '核对本次生成').click();
        await lookup;
        assert.equal(runs.length, 1, '核对本次生成只能读取已有记录');
        if (scenario === 'missing') {
          await exactButton(panel, '原编号重试生成').click();
          assert.equal(runs.length, 2);
          assert.equal(runs[0], runs[1]);
        }
        await panel.getByText('已生成简报。', { exact: true }).waitFor();
        assert.equal(runs.length, scenario === 'manual' ? 1 : 2);
        assert.equal((await call()).runs.length, initial.runs.length + 1);
      } else {
        await time.fill('09:15');
        if (scenario === 'save') {
          const sent = page.waitForRequest(
            (req) => new URL(req.url()).pathname === endpoint && req.method() === 'PUT',
          );
          await save.click();
          await sent;
          assert.equal(
            await time.isDisabled(),
            true,
            'save still allowed edits to the submitted snapshot',
          );
          assert.equal(await zone.isDisabled(), true);
          gate.resolve();
        } else if (scenario === 'conflict') {
          await call({ ...seed, time: '10:00', timezone: 'UTC', revision });
          const rejected = page.waitForResponse(
            (res) => res.status() === 409 && new URL(res.url()).pathname === endpoint,
          );
          await save.click();
          await rejected;
          const keep = exactButton(panel, '保留本机修改');
          await keep.waitFor();
          await refresh();
          assert.equal(await time.inputValue(), '09:15');
          assert.equal(await zone.inputValue(), 'Asia/Shanghai');
          assert.equal(await save.isDisabled(), true);
          await panel
            .getByText(/10:00.*UTC/)
            .first()
            .waitFor();
          await shot('conflict');
          await keep.click();
          assert.equal(await time.inputValue(), '09:15');
          assert.equal(await zone.inputValue(), 'UTC');
          assert.equal(puts.length, 1);
          await save.click();
        } else {
          await save.click();
          await panel.getByText(/未收到保存回执/).waitFor();
          const done = page.waitForResponse(
            (res) => res.request().method() === 'GET' && new URL(res.url()).pathname === endpoint,
          );
          await exactButton(panel, '重新读取').click();
          await done;
          await page.waitForTimeout(120);
          assert.equal(await time.inputValue(), '09:15', 'reread replaced an unsaved edit');
          await save.click();
        }
        await panel.getByText('已保存周期计划。', { exact: true }).waitFor();
        const saved = (await call()).schedule;
        assert.equal(saved.time, '09:15');
        assert.equal(saved.enabled, false);
        assert.equal(saved.timezone, scenario === 'conflict' ? 'UTC' : 'Asia/Shanghai');
        assert.deepEqual(
          puts.map((p) => p.revision),
          scenario === 'conflict'
            ? [revision, revision + 1]
            : scenario === 'retry'
              ? [revision, revision]
              : [revision],
        );
      }
      assert.deepEqual(errors, []);
      assert.equal(await panel.evaluate((el) => el.scrollWidth > el.clientWidth + 1), false);
      await shot(scenario + '-done');
      results.push({ width, scenario, saves: puts.length, manualPosts: runs.length, errors });
      console.log('PASS', width, scenario);
    } finally {
      gate.resolve();
      await context.close();
    }
  }
}

export const scenarios = {
  'pa-plan': paPlan,
  'pa-plan-dates': paPlanDates,
  'choice-search': choiceSearch,
  'briefing-editor': briefingEditor,
};

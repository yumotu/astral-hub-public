// Real signed-in application, disposable SQLite, no remote executors or mail.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';
import { openPaTool, openPaSettings } from './pa-controls.mjs';
const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const distDir = resolve(process.argv[2] || 'dist');
const out = resolve(process.argv[3] || 'out/pa-planning');
await mkdir(out, { recursive: true });
const results = [];
const browser = await (await loadChromium()).launch({ executablePath: chromePath });
async function check(width, height, theme) {
  const app = await startOfflineApp({ repoRoot, distDir, tag: 'plan' });
  const context = await browser.newContext({
    viewport: { width, height },
    hasTouch: width < 700,
    isMobile: width < 700,
    reducedMotion: 'reduce',
  });
  await signInContext(context, { ...app, theme });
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
    await app.close();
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
  await browser.close();
  await writeFile(join(out, 'results.json'), JSON.stringify(results, null, 2));
}

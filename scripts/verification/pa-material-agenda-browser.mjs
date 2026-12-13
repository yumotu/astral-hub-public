// Real PA and agenda routes, isolated local SQLite and synthetic dates.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';
const repoRoot = fileURLToPath(new URL('../..', import.meta.url)),
  distDir = resolve(process.argv[2] || 'dist'),
  out = resolve(process.argv[3] || 'out/pa-material-agenda');
await mkdir(out, { recursive: true });
const browser = await (await loadChromium()).launch({ executablePath: chromePath });
const results = [];
async function check(width, height, theme, timezoneId) {
  const app = await startOfflineApp({ repoRoot, distDir, tag: 'paagenda' });
  const ctx = await browser.newContext({
    viewport: { width, height },
    hasTouch: width < 700,
    isMobile: width < 700,
    timezoneId,
    reducedMotion: width === 320 ? 'reduce' : 'no-preference',
  });
  const page = await ctx.newPage();
  const errors = [],
    writes = [];
  const api = async (method, suffix = '', body) => {
    const response = await fetch(app.server + '/api/superagent/agenda' + suffix, {
      method,
      headers: { Authorization: 'Bearer ' + app.owner.token, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    assert.ok(response.ok, method + ' ' + response.status);
    return response.json();
  };
  const pa = page.locator('.pa-conversation'),
    drawer = pa.getByRole('dialog', { name: '对话资料' }),
    detail = pa.getByRole('dialog', { name: '日程与待办' });
  const files = drawer.locator('summary').filter({ hasText: '文件' }).first();
  const dayToggle = drawer.locator('summary').filter({ hasText: '日程' }).first();
  const open = async () => {
    await pa.getByRole('button', { name: '打开对话资料' }).click();
    await dayToggle.click();
  };
  const shot = async (name) => {
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(out, width + '-' + name + '.png'), animations: 'disabled' });
    assert.ok(
      await page.evaluate(() =>
        [document.documentElement, ...document.querySelectorAll('dialog[open]')].every(
          (x) => x.scrollWidth <= x.clientWidth + 1,
        ),
      ),
      name + ' horizontal overflow',
    );
  };
  let offline = false;
  let fullReads = 0;
  try {
    // startOfflineApp creates its own temporary SQLite and seeds a workbench
    // for Shanghai. Isolate this synthetic account before setting local dates.
    for (const row of (await api('GET')).items)
      await api('DELETE', '/' + row.id, { revision: row.revision });
    await signInContext(ctx, { ...app, theme });
    page.setDefaultTimeout(5000);
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/*', async (route) => {
      const r = route.request(),
        url = new URL(r.url());
      if (url.origin !== app.server) {
        errors.push('external');
        return route.abort();
      }
      if (url.pathname.startsWith('/api/superagent/agenda')) {
        if (r.method() === 'GET' && url.pathname === '/api/superagent/agenda' && !url.search)
          fullReads++;
        if (r.method() !== 'GET') writes.push([r.method(), url.pathname]);
        if (offline && r.method() === 'GET')
          return route.fulfill({ status: 503, json: { error: '临时不可用' } });
      }
      return route.continue();
    });
    await page.goto(app.server);
    await pa.waitFor();
    const { noon, today, tomorrow, midnight } = await page.evaluate(() => {
      const d = new Date(),
        fmt = new Intl.DateTimeFormat('sv-SE');
      const noon = d.setHours(12, 0, 5, 0),
        today = fmt.format(d);
      const midnight = d.setHours(24, 0, 5, 0);
      return { noon, today, midnight, tomorrow: fmt.format(d) };
    });
    await page.clock.setFixedTime(noon);
    await open();
    await drawer.getByText('暂无定时安排。').waitFor();
    assert.equal(await drawer.locator('.pa-resource-target').count(), 0);
    await shot('empty');
    await page.keyboard.press('Escape');
    await drawer.waitFor({ state: 'detached' });
    const add = async (title, time, kind = 'event', date = today) =>
      (await api('POST', '', { id: randomUUID(), title, time, date, kind })).item;
    for (let i = 0; i < 6; i++) await add('早些行程 ' + i, '08:0' + i);
    await add('复核材料', '10:12', 'todo');
    await add('今日看看路线', null, 'todo');
    await add('以后再读', null, 'todo', null);
    const next = await add('木桥集合', '12:01');
    await add('下午核对集合路线和备选路线'.repeat(5), '15:00');
    await add('晨间观鸟', '08:40', 'event', tomorrow);
    await open();
    await drawer.getByText('账号近期安排').waitFor();
    await shot('initial');
    const lead = drawer.locator('.pa-agenda-next');
    await lead.getByText('木桥集合').waitFor();
    assert.equal(await drawer.getByText('木桥集合').count(), 1);
    assert.ok(await lead.evaluate((e) => e.getBoundingClientRect().bottom <= innerHeight));
    await files.click();
    await lead.click();
    const field = detail.getByRole('textbox', { name: '名称' });
    await field.waitFor();
    assert.equal(await field.inputValue(), '木桥集合');
    await field.fill('木桥集合草稿');
    await page.keyboard.press('Escape');
    await detail.waitFor({ state: 'detached' });
    await lead.waitFor();
    await page.waitForFunction(() => document.activeElement?.classList.contains('pa-agenda-next'));
    assert.ok(await files.evaluate((el) => el.parentElement.open));
    assert.deepEqual(writes, []);
    await lead.click();
    await field.waitFor();
    assert.equal(await field.inputValue(), '木桥集合草稿');
    await field.fill('木桥集合（已核对）');
    await detail.getByRole('button', { name: '保存', exact: true }).click();
    await detail.getByRole('form', { name: '编辑事项' }).waitFor({ state: 'detached' });
    await detail.getByRole('button', { name: '关闭详情' }).click();
    await lead.getByText('木桥集合（已核对）').waitFor();
    assert.deepEqual(writes, [['PATCH', '/api/superagent/agenda/' + next.id]]);
    await files.click();
    const group = (label) => drawer.locator('summary').filter({ hasText: label }).first();
    await group('逾期待办').click();
    await drawer.getByText('复核材料', { exact: true }).waitFor();
    await shot('overdue');
    // Resume just before the minute changes. The next tick must be local,
    // with no second foreground event or live backend polling.
    await page.clock.setFixedTime(noon + 114000);
    const visibleRead = page.waitForResponse(
      (r) => r.url() === app.server + '/api/superagent/agenda' && r.request().method() === 'GET',
    );
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await visibleRead;
    await drawer.getByText('今天 12:01', { exact: true }).waitFor();
    const beforeTick = fullReads;
    await page.clock.setFixedTime(noon + 2 * 60000);
    await lead.getByText(/下午核对/).waitFor();
    assert.equal(fullReads, beforeTick);
    await shot('tick');
    await group('今天早些时候').click();
    await drawer.getByText('木桥集合（已核对）').waitFor();
    await page.clock.setFixedTime(midnight);
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await lead.getByText('晨间观鸟').waitFor();
    assert.equal(await drawer.getByText('木桥集合（已核对）').count(), 0);
    await drawer.getByText('今日看看路线').waitFor();
    await shot('midnight');
    await lead.click();
    await field.waitFor();
    assert.equal(await field.inputValue(), '晨间观鸟');
    const original = (await api('GET')).items.find((i) => i.title === '晨间观鸟');
    await api('DELETE', '/' + original.id, { revision: original.revision });
    await page.keyboard.press('Escape');
    await drawer.getByText(/原事项已不在/).waitFor();
    assert.ok(await dayToggle.evaluate((el) => document.activeElement === el));
    assert.equal(await lead.count(), 0);
    await shot('removed');
    await page.keyboard.press('Escape');
    await drawer.waitFor({ state: 'detached' });
    offline = true;
    await open();
    await drawer.getByText(/日程暂时无法读取/).waitFor();
    await shot('error');
    offline = false;
    await drawer.getByRole('button', { name: '重试', exact: true }).click();
    await drawer.getByText('账号近期安排').waitFor();
    assert.equal(writes.length, 1);
    // Legacy generated suffix, hand-written text containing the same clock,
    // then a concurrent change made on a second local HTTP connection.
    await page.keyboard.press('Escape');
    await drawer.waitFor({ state: 'detached' });
    const memo = '保留 08:15 的旧车票，到 08:15 结束。';
    const legacy = '星屿专注时段 · 15 分钟\n到 08:15 结束。原事项仍需自行处理。\n' + memo;
    const focusId = randomUUID();
    await api('POST', '', {
      id: focusId,
      title: '专注 · 木桥集合',
      kind: 'event',
      date: tomorrow,
      time: '08:00',
      notes: legacy,
    });
    const getFocus = async () => (await api('GET')).items.find((i) => i.id === focusId);
    await open();
    const focus = drawer.locator('[data-agenda-id="' + focusId + '"]');
    await focus.getByText(/08:00–08:15 · 15 分钟/).waitFor();
    await focus.click();
    const form = detail.getByRole('form', { name: '编辑事项' });
    const click = (name) => detail.getByRole('button', { name, exact: true }).click();
    const time = form.locator('input[type=time]');
    const note = form.getByRole('textbox', { name: '备注', exact: true });
    const clock = form.locator('.sa-focus-clock strong');
    await clock.waitFor();
    await page.waitForFunction(() => {
      const node = document.querySelector('dialog[open] .sa-focus-clock strong');
      if (!node) return false;
      const { left, right, top, bottom } = node.getBoundingClientRect();
      return [top + 1, bottom - 1].every((y) =>
        node.contains(document.elementFromPoint((left + right) / 2, y)),
      );
    });
    await shot('focus-open');
    assert.equal(await note.inputValue(), memo);
    await time.fill('17:45');
    await form.getByText('17:45–18:00 · 15 分钟', { exact: true }).waitFor();
    await form.getByText(/旧备注写着到 08:15/).waitFor();
    await shot('focus-edited');
    await click('撤去定时');
    await form.getByText('未定时 · 15 分钟', { exact: true }).waitFor();
    await click('恢复定时');
    assert.equal(await time.inputValue(), '17:45');
    await time.fill('23:55');
    await form.getByText('23:55–次日 00:10 · 15 分钟', { exact: true }).waitFor();
    await click('移除旧结束时间');
    await click('撤销移除');
    await click('移除旧结束时间');
    assert.equal(await note.inputValue(), memo);
    assert.equal((await getFocus()).notes, legacy);
    assert.equal(writes.length, 1, 'no implicit edits');
    await shot('focus-midnight');
    await api('PATCH', '/' + focusId, { revision: 1, notes: legacy + '\n另一端的补充' });
    const conflict = page.waitForResponse(
      (r) => r.request().method() === 'PATCH' && r.url().endsWith(focusId),
    );
    await click('保存');
    assert.equal((await conflict).status(), 409);
    await click('重新读取');
    await click('保留我的修改');
    assert.equal(await note.inputValue(), memo + '\n另一端的补充');
    assert.equal(await time.inputValue(), '23:55');
    await click('保存');
    await form.waitFor({ state: 'detached' });
    const current = await getFocus();
    assert.equal(
      current.notes,
      legacy.replace('到 08:15 结束。原事项', '原事项') + '\n另一端的补充',
    );
    assert.equal(current.revision, 3);
    assert.equal(current.time, '23:55');
    assert.equal(current.id, focusId);
    await click('关闭详情');
    await focus.getByText(/23:55–次日 00:10 · 15 分钟/).waitFor();
    await shot('focus-drawer');
    await focus.click();
    await click('导出日历文件');
    await form.getByText(/保留本地开始时间和 15 分钟时长/).waitFor();
    await form.getByRole('checkbox', { name: '包含备注' }).check();
    const file = page.waitForEvent('download');
    await click('下载 .ics');
    const data = (await readFile(await (await file).path(), 'utf8')).replaceAll('\r\n ', '');
    assert.match(data, /T235500\r\nDURATION:PT15M\r\n/);
    assert.doesNotMatch(data, /到 08:15 结束。原事项/);
    assert.ok(data.includes(memo + '\\n另一端的补充'));
    assert.deepEqual(writes.slice(1), [
      ['PATCH', '/api/superagent/agenda/' + focusId],
      ['PATCH', '/api/superagent/agenda/' + focusId],
    ]);
    await shot('focus-export');
    // A different year from the open month, and two same-named events with
    // different durations. The controlled failure is a GET, never a write.
    const day = '2098-12-31';
    const first = await add('路线核对', '17:20', 'event', day);
    const second = (
      await api('POST', '', {
        id: randomUUID(),
        date: day,
        kind: 'event',
        title: '路线核对',
        time: '17:50',
        notes: '星屿专注时段 · 15 分钟',
      })
    ).item;
    await add('夜间值班', '00:00', 'event', '2099-01-01');
    await add('无固定时间', null, 'event', day);
    for (let i = 0; i < 4; i++) await add('上午时段 ' + i, '10:0' + i, 'event', day);
    const save = form.getByRole('button', { name: '保存', exact: true });
    const keep = form.getByRole('checkbox', { name: '我确认保留重叠' });
    const check = form.getByRole('group', { name: '核对改期' });
    const date = form.locator('input[type=date]');
    const nextButton = check.getByRole('button', { name: /填入下一档/ });
    const bringIntoView = async () =>
      check.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    offline = true;
    await date.fill(day);
    await form.getByText(/暂时无法核对日程/).waitFor();
    await time.fill('17:45');
    assert.ok(await save.isDisabled());
    await shot('overlap-unavailable');
    offline = false;
    await click('重新核对');
    await check.getByText('与 2 项日程重叠').waitFor();
    for (const event of [first, second])
      assert.ok((await check.innerText()).includes(event.id.slice(-8)));
    assert.match(await check.innerText(), /时长未知的日程按 60 分钟估算/);
    assert.match(await nextButton.innerText(), /18:20–18:35/);
    assert.match(await check.innerText(), /1 项未定时/);
    const animation = await check
      .locator('strong')
      .evaluate((el) => getComputedStyle(el).animationDuration);
    assert.equal(animation, width === 320 ? '0s' : '0.15s');
    await bringIntoView();
    await shot('overlap');
    assert.equal(await keep.isChecked(), false);
    assert.ok(await save.isDisabled());
    await keep.check();
    await time.fill('17:46');
    assert.equal(
      await keep.isChecked(),
      false,
      'editing the time revokes an earlier acknowledgment',
    );
    assert.ok(await save.isDisabled());
    await nextButton.click();
    await check.getByText(/尚未保存/).waitFor();
    assert.equal(await time.inputValue(), '18:20');
    assert.equal(await date.inputValue(), day);
    assert.equal((await getFocus()).time, '23:55');
    await shot('overlap-fill');
    await time.fill('10:00');
    await check.getByText('与 4 项日程重叠').waitFor();
    const expandMore = check.locator('summary');
    assert.equal(await expandMore.innerText(), '另外 1 项重叠日程');
    await expandMore.focus();
    await page.keyboard.press('Enter');
    await check.getByText('上午时段 3', { exact: true }).waitFor();
    await expandMore.click();
    await time.fill('23:55');
    await check.getByText('夜间值班', { exact: true }).waitFor();
    assert.match(await check.innerText(), /次日 00:00–01:00/);
    assert.equal(await nextButton.count(), 0);
    assert.ok(await save.isDisabled());
    await bringIntoView();
    await shot('overlap-midnight');
    await time.fill('17:45');
    await note.fill('改期后仍需带上望远镜');
    await keep.focus();
    await page.keyboard.press('Space');
    assert.ok(await keep.isChecked());
    assert.equal(writes.length, 3, 'suggesting, selecting and editing never submit');
    // The other client inserts a third meeting after the user reviewed two.
    await add('临时讨论', '17:55', 'event', day);
    const changed = page.waitForResponse(
      (r) => r.request().method() === 'PATCH' && r.url().endsWith(focusId),
    );
    await save.click();
    const response = await changed;
    assert.equal(response.status(), 409);
    assert.equal((await response.json()).code, 'AGENDA_FOCUS_CHANGED');
    await check.getByText('与 3 项日程重叠').waitFor();
    assert.ok(await check.locator('ul').evaluate((el) => el.scrollHeight <= el.clientHeight + 1));
    assert.equal(await keep.isChecked(), false);
    assert.ok(await save.isDisabled());
    assert.equal(await note.inputValue(), '改期后仍需带上望远镜');
    assert.equal((await getFocus()).revision, 3);
    await bringIntoView();
    await shot('overlap-stale');
    if (width === 390) {
      await keep.check();
    } else {
      await nextButton.click();
      assert.equal(await time.inputValue(), '18:55');
    }
    await save.click();
    await form.waitFor({ state: 'detached' });
    const moved = await getFocus();
    assert.equal(moved.revision, 4);
    assert.equal(moved.date, day);
    assert.equal(moved.time, width === 390 ? '17:45' : '18:55');
    assert.ok(moved.notes.endsWith('改期后仍需带上望远镜'));
    assert.equal(writes.length, 5);
    assert.deepEqual(errors, []);
    results.push({
      width,
      height,
      theme,
      timezoneId,
      focusRestored: true,
      draftRestored: true,
      midnight: true,
      localMinute: true,
      staleTarget: true,
      focus: { end: '次日 00:10', conflictPreserved: true, icsDuration: 'PT15M' },
      move: {
        nameClash: true,
        estimated: true,
        nextYear: true,
        staleRejected: true,
        saved: moved.time,
      },
      writes: writes.length,
      errors,
    });
    console.log('PASS', width);
  } catch (e) {
    await page.screenshot({ path: join(out, width + '-failure.png') }).catch(() => {});
    throw e;
  } finally {
    await ctx.close();
    await app.close();
  }
}
try {
  for (const args of [
    [320, 640, 'light', 'Asia/Shanghai'],
    [390, 844, 'dark', 'America/Los_Angeles'],
    [1024, 640, 'light', 'Pacific/Kiritimati'],
  ])
    await check(...args);
} finally {
  await browser.close();
  await writeFile(join(out, 'results.json'), JSON.stringify(results, null, 2));
}

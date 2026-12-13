// Real PA and agenda routes, isolated local SQLite and synthetic dates.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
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

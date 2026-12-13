// Real PA, loopback API and isolated SQLite. Plans stay paused, no execution endpoint is permitted.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const distDir = resolve(process.argv[2] || 'dist');
const output = resolve(process.argv[3] || '/tmp/astral-cycle-editor');
await mkdir(output, { recursive: true });
const chromium = await loadChromium();
const browser = await chromium.launch({ executablePath: chromePath });
const results = [], errors = [];
const button = (root, name) => root.getByRole('button', { name, exact: true });
const endpoint = '/api/superagent/cycles';

async function verify(width, scenario) {
  const app = await startOfflineApp({ repoRoot, distDir, tag: 'cycleeditor' });
  const mobile = width < 700;
  const ctx = await browser.newContext({ viewport: { width, height: mobile ? 844 : 900 }, hasTouch: mobile, isMobile: mobile });
  const page = await ctx.newPage();
  page.setDefaultTimeout(5500);
  const id = randomUUID();
  const plan = {
    id, name: '观测计划', prompt: '原始提示', template: 'custom', cadence: 'daily',
    time: '08:30', timezone: 'Asia/Shanghai', target: { kind: 'server', runtime: 'Pi', projectId: 'P1' },
    enabled: false,
  };
  const requests = [], issues = [];
  let piDown = scenario === 'missing', reads = 0;
  const hold = Promise.withResolvers();
  try {
    const reduced = scenario === 'picker' && width === 390;
    if (reduced) await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript(() => {
      window.panelAnimations = [];
      document.addEventListener('animationstart', event => {
        if (event.animationName === 'pa-panel-reveal')
          window.panelAnimations.push(event.target.getAttribute('aria-label'));
      }, true);
    });
    const server = async (method, body) => {
      const response = await fetch(app.server + endpoint + (method === 'PATCH' ? '/' + id : ''), {
        headers: { Authorization: 'Bearer ' + app.owner.token, 'Content-Type': 'application/json' },
        method, body: body && JSON.stringify(body),
      });
      assert.ok(response.ok, 'fixture ' + method + ' ' + response.status);
      return response.json();
    };
    await server('POST', plan);
    await signInContext(ctx, { ...app, theme: mobile ? 'dark' : 'light' });
    await ctx.route(/^https?:/, async route => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin !== app.server) { issues.push('external'); return route.abort(); }
      if (url.pathname === '/api/pi/projects') return piDown
        ? route.fulfill({ status: 503, json: { error: '模拟目录暂时不可读' } })
        : route.fulfill({ json: { projects: [
          { id: 'P1', name: '项目一' },
          { id: 'A01234567', name: '海洋观测与早晚记录' },
          { id: 'B01234567', name: '海洋观测与早晚记录' },
        ] } });
      if (url.pathname === '/api/goals' && req.method() === 'GET')
        return route.fulfill({ json: { goals: [
          { id: 'one', title: '复习讲义' }, { id: 'two', title: '复习讲义' },
        ] } });
      if (url.pathname === '/api/superagent/tasks' && req.method() === 'GET') {
        const response = await route.fetch();
        return route.fulfill({ json: { ...await response.json(), runtimeAvailability: {
          DPH: { available: true, configured: true, projectId: 'D2', projectName: '项目二' },
        } } });
      }
      if (url.pathname.startsWith(endpoint)) {
        if (req.method() === 'GET') reads++;
        else {
          if (req.method() !== 'PATCH' || url.pathname !== endpoint + '/' + id || req.postDataJSON().enabled !== false) {
            issues.push('unexpected cycle action');
            return route.abort();
          }
          requests.push(req.postDataJSON());
          if (scenario === 'slow') await hold.promise;
        }
      }
      return route.continue();
    });
    page.on('pageerror', e => issues.push(e.message));
    await page.goto(app.server);
    await page.locator('.pa-conversation').waitFor();
    await page.keyboard.press('Control+k');
    await page.getByRole('combobox', { name: '搜索命令' }).fill('打开个人周期面板');
    await page.getByRole('option', { name: /打开个人周期面板/ }).click();
    const panel = page.getByRole('region', { name: '周期计划管理' });
    const form = panel.locator('.sa-cycle-form');
    const edit = button(panel.locator('.sa-cycle').filter({ hasText: plan.name }), '编辑');
    const prompt = form.getByRole('textbox', { name: '本期要完成什么', exact: true });
    const target = form.getByRole('combobox', { name: '固定执行目标', exact: true });
    const save = button(form, '保存计划');
    const shot = async label => {
      assert.ok(await form.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth));
      await page.screenshot({ path: join(output, width + '-' + label + '.png'), animations: 'disabled' });
    };
    await edit.waitFor();
    if (scenario === 'picker') {
      await edit.click();
      const choices = target.locator('option', { hasText: '海洋观测' });
      await choices.first().waitFor({ state: 'attached' });
      assert.equal(new Set(await choices.allTextContents()).size, 2, 'same-name project choices are ambiguous');
      await prompt.fill('核对目标时请保留的计划文字');
      const lookup = button(form, '查找固定执行目标');
      await lookup.click();
      const dialog = form.getByRole('dialog', { name: '查找固定执行目标' });
      const search = dialog.getByRole('searchbox');
      await search.fill('海洋观测');
      await shot('targets');
      await search.press('Enter');
      assert.equal(await target.inputValue(), 'server:P1');
      assert.ok(await dialog.isVisible());
      await page.keyboard.press('Escape');
      assert.equal(await search.inputValue(), '');
      await search.fill('B01234567');
      await search.press('Enter');
      assert.equal(await target.inputValue(), 'server:B01234567');
      assert.ok(await lookup.evaluate(el => document.activeElement === el));
      const goal = form.getByRole('combobox', { name: '关联目标', exact: true });
      const findGoal = button(form, '查找关联目标');
      await findGoal.click();
      const query = form.getByRole('searchbox');
      await query.fill('复习');
      await shot('goals');
      await query.press('ArrowDown');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      assert.equal(await goal.inputValue(), 'two');
      const caption = form.locator('.choice-field > small').filter({ hasText: '编号 two' });
      await caption.waitFor();
      assert.ok(await caption.evaluate(el => {
        const { left, top, right, bottom } = el.getBoundingClientRect();
        return left >= 0 && top > 0 && right <= innerWidth && bottom < innerHeight &&
          el.contains(document.elementFromPoint(left + 6, bottom - 2));
      }), 'the selected goal identifier should be readable without further scrolling');
      assert.equal(await target.inputValue(), 'server:B01234567');
      assert.equal(await prompt.inputValue(), '核对目标时请保留的计划文字');
      assert.equal(requests.length, 0);
      const close = button(page.getByRole('dialog', { name: '周期计划', exact: true }), '关闭详情');
      assert.ok(await close.evaluate(el => {
        const r = el.getBoundingClientRect();
        return r.top >= 0 && el.contains(document.elementFromPoint(r.x + 6, r.y + 12));
      }), 'after picking a target, the close control stays accessible');
      assert.deepEqual(await page.evaluate(() => window.panelAnimations), reduced ? [] : ['周期计划']);
      await shot('picked');
    } else if (scenario === 'switch') {
      await button(panel, '新建计划').click();
      await prompt.fill('保留新建草稿');
      for (const control of [button(panel, '工作区变更'), edit, button(panel, '新建计划'), button(form, '关闭计划编辑')]) {
        await control.click();
        assert.equal(await prompt.inputValue(), '保留新建草稿');
        await button(form, '继续编辑').click();
      }
      await edit.click();
      await button(form, '放弃').click();
      assert.equal(await prompt.inputValue(), plan.prompt);
      assert.equal(requests.length, 0);
    } else {
      await edit.click();
      await target.locator('option', { hasText: '项目二' }).waitFor({ state: 'attached' });
      await prompt.fill('本机修改');
      if (scenario === 'missing') {
        const retry = button(form, '重新读取选项');
        await retry.scrollIntoViewIfNeeded();
        assert.ok(await retry.evaluate(el => {
          const field = el.closest('[role="status"]')?.previousElementSibling;
          return field?.querySelector('select[aria-invalid="true"]') && el.querySelector('svg') &&
            el.clientHeight >= 42 && getComputedStyle(el).borderTopStyle === 'solid' &&
            getComputedStyle(el).backgroundColor !== 'rgba(0, 0, 0, 0)';
        }), 'recovery must sit by the invalid choice with a visible action');
        await shot('missing');
        assert.equal(await target.inputValue(), 'server:P1');
        assert.match(await target.locator('option:checked').innerText(), /P1/);
        assert.ok(await save.isDisabled());
        assert.equal(requests.length, 0);
        piDown = false;
        await button(form, '重新读取选项').click();
        await target.locator('option', { hasText: '项目一' }).waitFor({ state: 'attached' });
        assert.equal(await prompt.inputValue(), '本机修改');
        await save.click();
      } else if (scenario === 'slow') {
        const submitted = page.waitForRequest(req => req.method() === 'PATCH' && req.url().endsWith(id));
        await save.click();
        await submitted;
        assert.ok(await prompt.isDisabled(), 'saving must protect the submitted text');
        assert.ok(await target.isDisabled());
        assert.ok(await edit.isDisabled());
        hold.resolve();
      } else {
        const second = (await server('PATCH', { revision: 1, time: '16:20', prompt: '远端修改' })).plan;
        assert.equal(second.revision, 2);
        const conflict = page.waitForResponse(res => res.url().endsWith(id) && res.status() === 409);
        await save.click();
        await conflict;
        await form.getByText(/计划已更新/).waitFor();
        const nextPoll = page.waitForResponse(res => res.url().endsWith(endpoint) && res.request().method() === 'GET');
        await nextPoll;
        await form.getByText(/计划已更新/).waitFor();
        assert.equal(await prompt.inputValue(), '本机修改');
        assert.ok(await save.isDisabled());
        assert.equal(requests.length, 1);
        await button(form, '重新读取计划').click();
        await form.getByText('远端修改', { exact: true }).waitFor();
        await shot('conflict');
        await button(form, '保留我的修改').click();
        assert.equal(await prompt.inputValue(), '本机修改');
        assert.equal(await form.locator('input[type=time]').inputValue(), '16:20');
        await save.click();
        await form.waitFor({ state: 'hidden' });
        assert.deepEqual(requests.map(item => item.revision), [1, 2]);
      }
      await form.waitFor({ state: 'hidden' });
      const saved = (await server('GET')).plans.find(item => item.id === id);
      assert.equal(saved.prompt, '本机修改');
      assert.deepEqual(saved.target, plan.target);
      assert.equal(saved.enabled, false);
      assert.equal(saved.time, scenario === 'conflict' ? '16:20' : plan.time);
      assert.equal(requests.length, scenario === 'conflict' ? 2 : 1);
    }
    assert.deepEqual(issues, []);
    results.push({ width, scenario, reads, revisions: requests.map(x => x.revision) });
    console.log('PASS', width, scenario);
  } catch (error) {
    await page.screenshot({ path: join(output, width + '-' + scenario + '-failed.png'), animations: 'disabled' });
    console.error('FAIL', width, scenario, error.message);
    errors.push(error);
  } finally {
    hold.resolve();
    await ctx.close();
    await app.close();
  }
}
try {
  for (const width of [320, 390, 1280]) {
    const cases = width === 320 ? ['picker'] : ['picker', 'missing', 'switch', 'slow', 'conflict'];
    for (const scenario of cases) await verify(width, scenario);
  }
  await writeFile(join(output, 'results.json'), JSON.stringify({ results, failures: errors.length }, null, 2));
  if (errors.length) throw new AggregateError(errors);
} finally {
  await browser.close();
}

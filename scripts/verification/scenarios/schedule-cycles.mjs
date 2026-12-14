import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { signInContext } from '../offline-app.mjs';
import { builtPaths, exactButton, openBrowserRun, startScenarioApp, writeResults } from '../lib/browser-fixture.mjs';
import { createSuperAgent } from '../../../server/superagent.mjs';

// Real PA, loopback API and isolated SQLite. Plans stay paused, no execution endpoint is permitted.
async function cycleEditor(args) {
  const { distDir, output } = builtPaths(args, '/tmp/astral-cycle-editor');
  await using runBrowser = await openBrowserRun(output);
  const browser = await runBrowser.launch();
  const results = [], errors = [];
  const endpoint = '/api/superagent/cycles';

  async function verify(width, scenario) {
    await using app = await startScenarioApp({ distDir, tag: 'cycleeditor' });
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
      const edit = exactButton(panel.locator('.sa-cycle').filter({ hasText: plan.name }), '编辑');
      const prompt = form.getByRole('textbox', { name: '本期要完成什么', exact: true });
      const target = form.getByRole('combobox', { name: '固定执行目标', exact: true });
      const save = exactButton(form, '保存计划');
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
        const lookup = exactButton(form, '查找固定执行目标');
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
        const findGoal = exactButton(form, '查找关联目标');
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
        const close = exactButton(page.getByRole('dialog', { name: '周期计划', exact: true }), '关闭详情');
        assert.ok(await close.evaluate(el => {
          const r = el.getBoundingClientRect();
          return r.top >= 0 && el.contains(document.elementFromPoint(r.x + 6, r.y + 12));
        }), 'after picking a target, the close control stays accessible');
        assert.deepEqual(await page.evaluate(() => window.panelAnimations), reduced ? [] : ['周期计划']);
        await shot('picked');
      } else if (scenario === 'switch') {
        await exactButton(panel, '新建计划').click();
        await prompt.fill('保留新建草稿');
        for (const control of [exactButton(panel, '工作区变更'), edit, exactButton(panel, '新建计划'), exactButton(form, '关闭计划编辑')]) {
          await control.click();
          assert.equal(await prompt.inputValue(), '保留新建草稿');
          await exactButton(form, '继续编辑').click();
        }
        await edit.click();
        await exactButton(form, '放弃').click();
        assert.equal(await prompt.inputValue(), plan.prompt);
        assert.equal(requests.length, 0);
      } else {
        await edit.click();
        await target.locator('option', { hasText: '项目二' }).waitFor({ state: 'attached' });
        await prompt.fill('本机修改');
        if (scenario === 'missing') {
          const retry = exactButton(form, '重新读取选项');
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
          await exactButton(form, '重新读取选项').click();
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
          await exactButton(form, '重新读取计划').click();
          await form.getByText('远端修改', { exact: true }).waitFor();
          await shot('conflict');
          await exactButton(form, '保留我的修改').click();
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

    }
  }
  {
    for (const width of [320, 390, 1280]) {
      const cases = width === 320 ? ['picker'] : ['picker', 'missing', 'switch', 'slow', 'conflict'];
      for (const scenario of cases) await verify(width, scenario);
    }
    await writeFile(join(output, 'results.json'), JSON.stringify({ results, failures: errors.length }, null, 2));
    if (errors.length) throw new AggregateError(errors);
  }
}

// Local synthetic account. Pause all executors, simulate a grant in the UI, use real SQLite for revisions and reports.
async function cycleConfirm(args) {
  const { distDir, output } = builtPaths(args, '/tmp/astral-cycle-confirm');
  await using runBrowser = await openBrowserRun(output);
  const browser = await runBrowser.launch();
  const endpoint = '/api/superagent/cycles';
  const results = [];
  async function verify(width) {
    const mobile = width < 700;
    const id = randomUUID(),
      taskId = randomUUID();
    let settle;
    await using app = await startScenarioApp({

      distDir,
      tag: 'cycleconfirm',
      seed({ db, ownerId }) {
        const ledger = createSuperAgent(db);
        const [a, b] = db
          .prepare('SELECT id,config FROM personal_schedules WHERE owner=? ORDER BY rowid')
          .all(ownerId);
        ledger.create(ownerId, { id: taskId, title: '早期报告', input: '仅合成数据', runtime: 'Pi' });
        ledger.report(ownerId, taskId, {
          status: 'waiting_user',
          revision: 1,
          attention: '这是第 51 条待确认运行',
        });
        const insert =
          db.prepare(`INSERT INTO personal_schedule_runs(owner,id,plan_id,slot,task_id,status,scheduled_at,config,notified)
   VALUES(?,?,?,?,?,?,?,?,1)`);
        insert.run(
          ownerId,
          randomUUID(),
          a.id,
          'old',
          taskId,
          'waiting_user',
          1700000000000,
          a.config,
        );
        for (let i = 0; i < 50; i++)
          insert.run(
            ownerId,
            randomUUID(),
            b.id,
            'new' + i,
            randomUUID(),
            'succeeded',
            1700000000001,
            b.config,
          );
        settle = () => ledger.report(ownerId, taskId, { status: 'cancelled', revision: 2 });
      },
    });
    const ctx = await browser.newContext({
      viewport: { width, height: mobile ? 844 : 900 },
      isMobile: mobile,
      hasTouch: mobile,
      reducedMotion: 'reduce',
    });
    const writes = [],
      errors = [];
    const request = async (method, fields) => {
      const response = await fetch(app.server + endpoint + (method === 'PATCH' ? '/' + id : ''), {
        method,
        headers: { Authorization: 'Bearer ' + app.owner.token, 'Content-Type': 'application/json' },
        body: fields && JSON.stringify(fields),
      });
      assert.ok(response.ok, method + ' ' + response.status);
      return response.json();
    };
    try {
      const name = '确认版本测试';
      await request('POST', {
        id,
        name,
        prompt: '原任务',
        template: 'custom',
        cadence: 'daily',
        time: '08:30',
        timezone: 'Asia/Shanghai',
        target: { kind: 'server', runtime: 'Pi', projectId: null },
        enabled: false,
      });
      await signInContext(ctx, { ...app, theme: mobile ? 'dark' : 'light' });
      const page = await ctx.newPage();
      page.setDefaultTimeout(9500);
      let grant = 'first',
        race = false;
      page.on('pageerror', (e) => errors.push(e.message));
      await ctx.route(/^https?:/, async (route) => {
        const req = route.request(),
          url = new URL(req.url());
        if (url.origin !== app.server) {
          errors.push('external');
          return route.abort();
        }
        if (
          url.pathname.startsWith('/api/superagent/') &&
          req.method() !== 'GET' &&
          !url.pathname.startsWith(endpoint)
        ) {
          errors.push('unexpected task mutation');
          return route.abort();
        }
        if (!url.pathname.startsWith(endpoint)) return route.continue();
        if (req.method() === 'GET' && url.pathname === endpoint) {
          const response = await route.fetch(),
            snap = await response.json();
          const plan = snap.plans.find((p) => p.id === id);
          if (plan) {
            plan.backgroundLeaseId = grant;
            plan.authorization = { active: true, scope: 'scheduled', expiresAt: null };
          }
          return route.fulfill({ json: snap });
        }
        if (req.method() !== 'DELETE' || url.pathname !== endpoint + '/' + id) {
          errors.push(req.method() + ' unexpected cycle operation');
          return route.abort();
        }
        writes.push(req.postDataJSON().revision);
        if (race) {
          race = false;
          await request('PATCH', { revision: 2, prompt: '确认和送达之间修改' });
        }
        return route.continue();
      });
      await page.goto(app.server);
      await page.locator('.pa-conversation').waitFor();
      await page.keyboard.press('Control+k');
      await page.getByRole('combobox', { name: '搜索命令' }).fill('打开个人周期面板');
      await page.getByRole('option', { name: /打开个人周期面板/ }).click();
      const panel = page.getByRole('region', { name: '周期计划管理' });
      const card = panel.locator('.sa-cycle').filter({ hasText: name });
      const confirm = exactButton(card, '确认删除');
      const stale = card.getByText(/原确认已失效/);
      async function shot(label, el) {
        await el.evaluate((e) => e.scrollIntoView({ block: 'center', behavior: 'instant' }));
        assert.ok(
          await panel.evaluate(
            (el) =>
              el.scrollWidth <= el.clientWidth + 1 &&
              document.documentElement.scrollWidth <= innerWidth,
          ),
        );
        await page.screenshot({
          path: join(output, width + '-' + label + '.png'),
          animations: 'disabled',
        });
      }
      await panel.getByText(/4 个计划 · 1 项待确认/).waitFor();
      await exactButton(panel, '查看待确认运行').click();
      const opened = panel.locator('.sa-cycle-report[open]');
      await opened.getByText('这是第 51 条待确认运行').waitFor();
      assert.ok(await opened.locator('summary').evaluate((el) => el === document.activeElement));
      await shot('waiting', opened);
      const read = page.waitForResponse(
        (r) =>
          new URL(r.url()).pathname === '/api/superagent/tasks/' + taskId &&
          r.request().method() === 'GET',
      );
      await exactButton(opened, '查看待确认任务').click();
      assert.equal((await read).status(), 200);
      const task = page.locator('#pa-current-task');
      await task.getByText('早期报告', { exact: true }).waitFor();
      await page.waitForFunction(() => document.activeElement?.id === 'pa-current-task');
      assert.deepEqual(writes, []);
      await page.keyboard.press('Control+k');
      await page.getByRole('combobox', { name: '搜索命令' }).fill('打开个人周期面板');
      await page.getByRole('option', { name: /打开个人周期面板/ }).click();
      await exactButton(panel, '查看待确认运行').click();
      await opened.getByText('这是第 51 条待确认运行').waitFor();
      settle();
      await panel.getByText('当前没有待确认的运行。').waitFor();
      await panel.getByText(/4 个计划 · 0 项待确认/).waitFor();
      await exactButton(panel, '返回最近运行').click();
      await exactButton(card, '删除').click();
      await request('PATCH', { revision: 1, prompt: '仅修改任务说明' });
      await stale.waitFor();
      assert.ok(await confirm.isDisabled());
      assert.deepEqual(writes, []);
      await shot('stale', stale);
      await exactButton(card, '取消').click();
      await exactButton(card, '撤销后台授权').click();
      grant = 'changed';
      await stale.waitFor();
      assert.ok(await exactButton(card, '确认撤销').isDisabled());
      await exactButton(card, '取消').click();
      assert.deepEqual(writes, []);
      race = true;
      await exactButton(card, '删除').click();
      const conflict = page.waitForResponse(
        (r) => r.request().method() === 'DELETE' && r.status() === 409,
      );
      const refreshed = page.waitForResponse(
        async (r) =>
          r.request().method() === 'GET' &&
          new URL(r.url()).pathname === endpoint &&
          (await r.json()).plans.some((p) => p.id === id && p.revision === 3),
      );
      await confirm.click();
      await conflict;
      await refreshed;
      await panel.getByText(/计划已更新，请刷新/).waitFor();
      assert.deepEqual(writes, [2]);
      await exactButton(card, '删除').click();
      await confirm.click();
      await card.waitFor({ state: 'detached' });
      assert.deepEqual(writes, [2, 3]);
      assert.ok(!(await request('GET')).plans.find((p) => p.id === id));
      assert.deepEqual(errors, []);
      results.push({
        width,
        waitingAt: 51,
        exactTaskFocused: true,
        resolved: true,
        staleDeleteBlocked: true,
        changedGrantBlocked: true,
        revisions: writes,
        errors,
      });
    } finally {
      await ctx.close();

    }
  }
  {
    for (const width of [390, 1360, 320]) {
      await verify(width);
      console.log('PASS', width);
    }
    await writeResults(output, results, '\n');
  }
}

// Local HTTP + disposable SQLite. No manual launches, devices or model calls.
async function cycleHistory(args) {
  const { distDir, output: out } = builtPaths(args, '/tmp/astral-cycle-history');
  await using runBrowser = await openBrowserRun(out);
  const browser = await runBrowser.launch();
  const endpoint = '/api/superagent/cycles';
  const results = [];

  async function verify(width) {
    const ids = [];
    const pending = randomUUID();
    let pendingKey;
    let add;
    await using app = await startScenarioApp({

      distDir,
      tag: 'cyclehistory',
      seed({ db, ownerId }) {
        const plan = db
          .prepare('SELECT id,config FROM personal_schedules WHERE owner=? LIMIT 1')
          .get(ownerId);
        pendingKey = [ownerId, plan.id];
        const insert =
          db.prepare(`INSERT INTO personal_schedule_runs(owner,id,plan_id,slot,task_id,status,summary,scheduled_at,config,notified)
    VALUES(?,?,?,?,?,'succeeded',?,?,?,1)`);
        add = (n) => {
          const id = randomUUID();
          insert.run(
            ownerId,
            id,
            plan.id,
            n === 32 ? 'manual:' + pending : id,
            randomUUID(),
            '合成记录 ' + n,
            1700000000000,
            plan.config,
          );
          ids.unshift(id);
        };
        for (let n = 1; n <= 103; n++) add(n);
      },
    });
    const mobile = width < 600;
    const ctx = await browser.newContext({
      viewport: { width, height: mobile ? 800 : 900 },
      isMobile: mobile,
      hasTouch: mobile,
      reducedMotion: 'reduce',
    });
    const errors = [],
      requests = [];
    let fault = 503;
    const blocked = Promise.withResolvers();
    try {
      await signInContext(ctx, { ...app, theme: mobile ? 'dark' : 'light' });
      await ctx.addInitScript(
        ({ server, pendingKey, pending }) => {
          if (location.origin === server)
            sessionStorage.setItem(
              'astral.cycle.pending:' + JSON.stringify([server, ...pendingKey]),
              pending,
            );
        },
        { server: app.server, pendingKey, pending },
      );
      const page = await ctx.newPage();
      page.setDefaultTimeout(8000);
      page.on('pageerror', (e) => errors.push(e.message));
      await ctx.route(/^https?:/, async (route) => {
        const req = route.request(),
          url = new URL(req.url());
        if (url.origin !== app.server) {
          errors.push('external');
          return route.abort();
        }
        if (!url.pathname.startsWith(endpoint)) return route.continue();
        if (req.method() !== 'GET') {
          errors.push(req.method());
          return route.abort();
        }
        if (url.pathname !== endpoint + '/reports') return route.continue();
        requests.push(url.searchParams.get('before'));
        if (fault === -1) {
          await blocked.promise;
          return route.continue().catch(() => {});
        }
        if (fault) {
          const status = fault;
          fault = 0;
          return route.fulfill({ status, json: { error: '模拟翻页失败' } });
        }
        return route.continue();
      });
      await page.goto(app.server);
      await page.locator('.pa-conversation').waitFor();
      await page.keyboard.press('Control+k');
      await page.getByRole('combobox', { name: '搜索命令' }).fill('打开个人周期面板');
      await page.getByRole('option', { name: /打开个人周期面板/ }).click();
      const section = page.getByRole('region', { name: '周期计划管理' }).locator('.sa-cycle-reports');
      const rows = section.locator('.sa-cycle-report');
      const older = exactButton(section, '更早运行');
      const back = exactButton(section, '回到最新');
      const heading = section.getByRole('heading');
      async function pageAt(first, count) {
        await rows.first().waitFor();
        const list = await rows.locator('p').allTextContents();
        assert.deepEqual(
          list,
          Array.from({ length: count }, (_, n) => '合成记录 ' + (first - n)),
        );
        assert.ok(
          await section.evaluate(
            (el) =>
              el.scrollWidth <= el.clientWidth + 1 &&
              document.documentElement.scrollWidth <= window.innerWidth,
          ),
        );
      }
      await exactButton(section, '查看全部运行').click();
      await pageAt(103, 50);
      await exactButton(section, '返回翻页栏').press('Enter');
      assert.ok(await heading.evaluate((el) => el === document.activeElement));
      assert.equal(requests.length, 0);
      await older.press('Enter');
      await section.getByText('翻页失败，当前记录已保留。').waitFor();
      await pageAt(103, 50);
      await exactButton(section, '重试翻页').click();
      await section.getByText(/第 2 页/).waitFor();
      assert.equal(requests[0], ids[49]);
      assert.equal(requests[1], requests[0]);
      await pageAt(53, 50);
      assert.ok(await heading.evaluate((el) => el === document.activeElement));
      await rows.first().locator('summary').press('Enter');
      const refreshed = page.waitForResponse(
        (res) => new URL(res.url()).pathname === endpoint && res.request().method() === 'GET',
      );
      add(104);
      await refreshed;
      await pageAt(53, 50);
      assert.equal(await rows.locator('p:visible').count(), 1);
      await page.screenshot({ path: join(out, width + '-history.png'), animations: 'disabled' });
      await exactButton(page, '查看本次报告').click();
      const target = rows.filter({ hasText: '合成记录 32' });
      await target.locator('p').waitFor();
      assert.ok(await target.locator('summary').evaluate((el) => el === document.activeElement));
      await exactButton(page, '已核对本次结果').click();
      await exactButton(page, '查看本次报告').waitFor({ state: 'hidden' });
      await pageAt(53, 50);
      await older.click();
      await section.getByText(/第 3 页/).waitFor();
      await pageAt(3, 3);
      assert.equal(await older.count(), 0);
      await exactButton(section, '较新一页').click();
      await section.getByText(/第 2 页/).waitFor();
      await pageAt(53, 50);
      fault = 404;
      await older.click();
      await section.getByText('历史记录已变化，请回到最新。').waitFor();
      await pageAt(53, 50);
      await back.click();
      await pageAt(104, 50);
      fault = -1;
      await older.click();
      await section.getByText('正在读取运行记录…').waitFor();
      await exactButton(section, '收起记录').click();
      blocked.resolve();
      await exactButton(section, '查看全部运行').click();
      await pageAt(104, 50);
      assert.deepEqual(errors, []);
      results.push({
        width,
        first: 50,
        second: 50,
        last: 3,
        refresh: 104,
        recovered: [503, 404],
        reads: requests.length,
        recoveredManualReport: 32,
        errors,
      });
    } finally {
      blocked.resolve();
      await ctx.close();

    }
  }
  {
    for (const width of [320, 390, 1360]) await verify(width);
    await writeResults(out, results, '\n');
    console.log(JSON.stringify(results));
  }
}

// Real PA shell with a loopback account. Never forward a manual trigger to an executor.
async function cycleReceipts(args) {
  const { distDir, output: out } = builtPaths(args, '/tmp/astral-cycle-receipts');
  await using runBrowser = await openBrowserRun(out);
  const browser = await runBrowser.launch();
  const endpoint = '/api/superagent/cycles';
  const button = (parent, name) => parent.getByRole('button', { name, exact: true });
  const results = [];

  async function verify(width) {
    await using app = await startScenarioApp({ distDir, tag: 'cyclereceipts' });
    const mobile = width < 700;
    const ctx = await browser.newContext({ viewport: { width, height: mobile ? 844 : 900 }, isMobile: mobile, hasTouch: mobile });
    const page = await ctx.newPage();
    page.setDefaultTimeout(6500);
    const planId = randomUUID();
    const errors = [], requests = [], checks = [];
    const runs = new Map();
    let mode = 'lost', visible = false;
    const plan = {
      id: planId, name: '观测计划', template: 'custom', prompt: '合成示例', cadence: 'once',
      date: '2001-01-01', time: '12:00', timezone: 'Asia/Shanghai', enabled: false,
      target: { kind: 'server', runtime: 'Pi', projectId: null },
    };
    try {
      const seed = await fetch(app.server + endpoint, {
        headers: { Authorization: 'Bearer ' + app.owner.token, 'Content-Type': 'application/json' },
        method: 'POST', body: JSON.stringify(plan),
      });
      assert.equal(seed.status, 201);
      await seed.json();
      await signInContext(ctx, { ...app, theme: mobile ? 'dark' : 'light' });
      page.on('pageerror', e => errors.push(e.message));
      await ctx.route(/^https?:/, async route => {
        const req = route.request(), url = new URL(req.url());
        if (url.origin !== app.server) { errors.push('external'); return route.abort(); }
        if (!url.pathname.startsWith(endpoint)) return route.continue();
        if (req.method() === 'GET') {
          const response = await route.fetch();
          const snapshot = await response.json();
          const history = visible ? [...runs.values()].reverse() : [];
          // Newer reports with the same title and timestamp hide the matching
          // manual report below the compact list. Only the exact slot may open.
          const newer = history.length ? ['a', 'b'].map(key => ({
            ...history[0], id: 'auto-' + key, slot: 'daily:' + key, summary: '同名自动报告 ' + key,
          })) : [];
          return route.fulfill({ json: { ...snapshot, runs: [...newer, ...history] } });
        }
        // The only PATCH allowed through is resuming a spent, paused one-off.
        if (req.method() === 'PATCH' && url.pathname === endpoint + '/' + planId && req.postDataJSON().enabled === true)
          return route.continue();
        if (req.method() !== 'POST' || url.pathname !== endpoint + '/' + planId + '/run') {
          errors.push('unexpected mutation');
          return route.abort();
        }
        const { id } = req.postDataJSON();
        requests.push(id);
        if (mode === 'merged') return route.fulfill({ status: 202, json: { run: { merged: true } } });
        if (!runs.has(id)) runs.set(id, {
          id: randomUUID(), planId, title: plan.name, taskId: randomUUID(), slot: 'manual:' + id,
          scheduledAt: new Date().toISOString(), usage: {}, origin: 'server',
          status: ['lost', 'mismatch'].includes(mode) ? 'succeeded' : mode, summary: '合成报告 ' + (runs.size + 1),
        });
        if (mode === 'lost') return route.fulfill({ status: 503, json: { error: '模拟回执中断' } });
        const run = runs.get(id);
        return route.fulfill({ status: 202, json: { run: mode === 'mismatch' ? { ...run, slot: 'manual:' + randomUUID() } : run } });
      });
      const panel = page.getByRole('region', { name: '周期计划管理' });
      const card = panel.locator('.sa-cycle').filter({ hasText: plan.name });
      const open = async () => {
        await page.goto(app.server);
        await page.locator('.pa-conversation').waitFor();
        await page.keyboard.press('Control+k');
        await page.getByRole('combobox', { name: '搜索命令' }).fill('打开个人周期面板');
        await page.getByRole('option', { name: /打开个人周期面板/ }).click();
        await card.waitFor();
      };
      const shot = async label => {
        await card.scrollIntoViewIfNeeded();
        assert.ok(await card.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth));
        await page.screenshot({ path: join(out, width + '-' + label + '.png'), animations: 'disabled' });
      };
      const run = button(card, '立即运行'), retry = button(card, '按原编号重试'), ack = button(card, '已核对本次结果');
      const notice = text => panel.locator('.sa-cycles-notice').filter({ hasText: text }).waitFor();
      await open();
      await button(card, '恢复').click();
      await panel.getByRole('alert').filter({ hasText: '未来时间' }).waitFor();
      await card.getByText('已暂停', { exact: true }).waitFor();
      checks.push('spent-once-resume-blocked');

      await run.click();
      await retry.waitFor();
      assert.equal(requests.length, 1);
      await open();
      await retry.waitFor();
      assert.equal(requests.length, 1);
      await shot('lost');
      mode = 'succeeded';
      await retry.click();
      await notice('已完成');
      assert.equal(requests[1], requests[0]);
      assert.equal(runs.size, 1);
      checks.push('same-id-after-reload');

      mode = 'lost';
      await run.click();
      await retry.waitFor();
      assert.notEqual(requests[2], requests[0]);
      visible = true;
      await open();
      await ack.waitFor();
      await card.getByText(/上次手动运行已完成/).waitFor();
      assert.equal(await run.count(), 0);
      await shot('received');
      assert.equal(await panel.locator('.sa-cycle-report').count(), 2);
      await button(card, '查看本次报告').click();
      const opened = panel.locator('.sa-cycle-report[open]');
      await opened.getByText('合成报告 2', { exact: true }).waitFor();
      assert.equal(await opened.count(), 1);
      assert.ok(await opened.locator('summary').evaluate(el => document.activeElement === el));
      await page.screenshot({ path: join(out, width + '-exact-report.png'), animations: 'disabled' });
      await page.keyboard.press('Enter');
      await opened.waitFor({ state: 'detached' });
      await page.waitForResponse(r => r.url() === app.server + endpoint && r.request().method() === 'GET');
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(await opened.count(), 0);
      checks.push('open-exact-report-no-poll-reopen');
      await ack.click();
      await notice('未发起新的运行');
      assert.equal(requests.length, 3);
      checks.push('report-matched-without-dispatch');

      visible = false;
      mode = 'mismatch';
      await run.click();
      await panel.getByRole('alert').filter({ hasText: '回执不匹配' }).waitFor();
      mode = 'succeeded';
      await retry.click();
      await notice('已完成');
      assert.equal(requests[3], requests[4]);
      assert.equal(runs.size, 3);
      checks.push('reject-mismatched-slot');

      visible = true;
      for (const [status, label] of [['merged','已合并'], ['queued','已排队'], ['failed','运行失败'], ['unknown','结果待核对']]) {
        mode = status;
        await run.click();
        await notice(label);
        assert.doesNotMatch(await panel.innerText(), /已安排本次运行/);
        if (status === 'unknown') {
          await ack.waitFor();
          await shot('unknown');
          await ack.click();
          await notice('未发起新的运行');
        }
        checks.push(status);
      }
      assert.equal(requests.length, 9);
      assert.equal(new Set(requests).size, 7);
      assert.deepEqual(errors, []);
      results.push({ width, checks, errors, requests: requests.length, distinctIds: new Set(requests).size });
    } catch (error) {
      await page.screenshot({ path: join(out, width + '-error.png') }).catch(() => {});
      throw error;
    } finally {
      await ctx.close();

    }
  }
  {
    for (const width of [390, 1280]) await verify(width);
    await writeResults(out, results);
    console.log(JSON.stringify(results));
  }
}

export const scenarios = {
  'cycle-editor': cycleEditor,
  'cycle-confirm': cycleConfirm,
  'cycle-history': cycleHistory,
  'cycle-receipts': cycleReceipts,
};

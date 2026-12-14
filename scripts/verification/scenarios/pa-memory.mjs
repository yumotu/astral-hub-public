import assert from 'node:assert/strict';
import { join } from 'node:path';
import { signInContext } from '../offline-app.mjs';
import { assertNoHorizontalOverflow, builtPaths, checkoutDist, exactButton, openBrowserRun, openSignedInContext, startScenarioApp, writeResults } from '../lib/browser-fixture.mjs';
import { openPaTool } from '../pa-controls.mjs';
import { randomUUID } from 'node:crypto';

// Verify PA links against real local records, with no model or remote service.
async function paLinks(args) {
  const { distDir, output } = builtPaths(args, '/tmp/astral-pa-links', checkoutDist);
  await using runBrowser = await openBrowserRun(output);
  const browser = await runBrowser.launch({ headless: true });
  const results = [];
  try {
    for (const [width, height] of [
      [1280, 800],
      [390, 844],
    ]) {
      await using app = await startScenarioApp({ distDir, tag: 'pa-links', pages: 'normal' });
      const mobile = width < 600;
      const context = await browser.newContext({
        viewport: { width, height },
        isMobile: mobile,
        hasTouch: mobile,
      });
      const errors = [];
      const external = [];
      async function api(path, method = 'GET', body) {
        const response = await fetch(app.server + '/api' + path, {
          method,
          headers: { Authorization: 'Bearer ' + app.owner.token, 'Content-Type': 'application/json' },
          body: body ? JSON.stringify(body) : undefined,
        });
        assert.ok(response.ok, method + ' ' + path + ' returned ' + response.status);
        if (response.status !== 204) return response.json();
      }
      try {
        for (const title of ['关于行星的笔记', '有关恒星的记录']) {
          await api('/explore/conversations', 'POST', {
            title,
            relation: 'root',
            importText: '合成资料 · ' + title,
          });
        }
        const { conversations } = await api('/explore');
        const [first, second] = conversations;
        assert.notEqual(first.id, second.id);
        await signInContext(context, { ...app, theme: mobile ? 'dark' : 'light' });
        const page = await context.newPage();
        page.setDefaultTimeout(8000);
        page.on('pageerror', (e) => errors.push(e.message));
        await page.route(/^https?:/, (route) => {
          const url = new URL(route.request().url());
          if (url.origin === app.server) return route.continue();
          external.push(url.origin);
          return route.abort();
        });
        const nav = page.locator(mobile ? '.mobile-bottom-nav' : 'aside.sidebar');
        const go = (name) => nav.getByRole('button', { name }).click();
        const pa = page.locator('.pa-conversation');
        async function query(kind, question) {
          await pa.getByRole('textbox', { name: '给 Personal Agent 写消息' }).fill(question);
          await pa.getByRole('button', { name: '发送消息' }).click();
          const links = pa.locator('[data-query="' + kind + '"] .pa-inline button');
          await links.nth(1).waitFor();
          return links;
        }
        async function capture(name) {
          await assertNoHorizontalOverflow(page);
          await page.screenshot({
            path: join(output, width + '-' + name + '.png'),
            animations: 'disabled',
          });
        }
        await page.goto(app.server);
        await pa.waitFor();
        const active = page.locator('.explore-card[data-role="active"]');
        const heading = active.locator('#explore-card-title');
        await go(/^探索$/);
        await heading.waitFor();
        assert.equal(await heading.innerText(), first.title);
        await go(/^星屿(?:，|$)/);
        const links = await query('explore', '查看探索记录');
        assert.equal(await links.nth(1).locator('strong').innerText(), second.title);
        await links.nth(1).click();
        await heading.waitFor();
        assert.equal(await heading.innerText(), second.title);
        await capture('exact-explore');
        await go(/^星屿(?:，|$)/);
        const stale = await query('explore', '查看探索记录');
        await api('/explore/conversations/' + first.id, 'DELETE');
        await stale.first().click();
        await active.getByText(/这条探索记录已删除或不可用/).waitFor();
        assert.equal(await heading.count(), 0);
        await capture('missing-explore');
        await active.getByRole('button', { name: '打开最近的卡片' }).click();
        await heading.waitFor();
        assert.equal(await heading.innerText(), second.title);
        await go(/^星屿(?:，|$)/);
        await go(/^探索$/);
        await heading.waitFor();
        assert.equal(await heading.innerText(), second.title);
        const { lessons } = await api('/learning/lessons');
        const lessonTitle = page.locator('#learning-lesson-title');
        for (const index of [0, 1]) {
          await go(/^星屿(?:，|$)/);
          const choices = await query('learning', '查看学习进度');
          assert.equal(await choices.nth(index).locator('strong').innerText(), lessons[index].title);
          await choices.nth(index).click();
          await lessonTitle.waitFor();
          assert.equal(await lessonTitle.innerText(), lessons[index].title);
        }
        await capture('exact-lesson');
        // A warm list and cached lesson must not hide a failed direct detail GET.
        // Retry the same record both via its row and the independent error action.
        await go(/^星屿(?:，|$)/);
        const retryLinks = await query('learning', '查看学习进度');
        let reads = 0;
        await page.route('**/api/learning/lessons/' + lessons[1].id, async (route) => {
          reads++;
          if (reads <= 2 || reads === 4)
            return route.fulfill({ status: 503, json: { error: '合成课程读取中断 ' + reads } });
          if (reads === 3)
            return route.fulfill({ json: { lesson: { ...lessons[1], status: 'generating' } } });
          await route.continue();
        });
        await retryLinks.nth(1).click();
        const section = page.locator('.learning-page');
        await section.getByText(/合成课程读取中断 1/).waitFor();
        assert.equal(await lessonTitle.count(), 0);
        await section.locator('.learning-record-row[aria-current="true"]').click();
        await section.getByText(/合成课程读取中断 2/).waitFor();
        const retry = section.getByRole('button', { name: '重新读取课程' });
        await retry.click();
        await section.locator('.learning-generating').waitFor();
        await section.getByText(/合成课程读取中断 4/).waitFor();
        await capture('lesson-poll-interrupted');
        await retry.click();
        await section.locator('.learning-lesson .learning-q').first().waitFor();
        assert.equal(await lessonTitle.innerText(), lessons[1].title);
        assert.equal(await retry.count(), 0);
        assert.equal(reads, 5);
        await capture('lesson-recovered');
        await go(/^星屿(?:，|$)/);
        const old = await query('learning', '查看学习进度');
        // Invalidate a previously cached detail to exercise the vanished-record case.
        await page.route('**/api/learning/lessons/' + lessons[0].id, (route) =>
          route.fulfill({ status: 404, json: { error: '学习记录不存在。' } }),
        );
        await old.first().click();
        await page
          .locator('.learning-page')
          .getByText(/这条学习记录已删除或不可用/)
          .waitFor();
        assert.equal(await lessonTitle.count(), 0);
        await capture('missing-lesson');
        await go(/^星屿(?:，|$)/);
        const composer = pa.getByRole('textbox', { name: '给 Personal Agent 写消息' });
        const unfinished = '稍等，先核对一下日程';
        await composer.fill(unfinished);
        // The main workbench actions should be usable even with no previous report.
        // Opening the panel is read-only. Creating or running a plan is separate.
        const planWrites = [];
        page.on('request', (r) => {
          if (r.method() !== 'GET' && /\/api\/superagent\/(agenda|cycles)(?:$|\/)/.test(r.url()))
            planWrites.push(r.method() + ' ' + new URL(r.url()).pathname);
        });
        async function panel(title, label) {
          const dialog = page.getByRole('dialog', { name: title, exact: true });
          await dialog.waitFor();
          await dialog.getByRole('region', { name: label, exact: true }).waitFor();
          assert.equal(await pa.count(), 1);
          await capture('panel-' + title);
          await page.keyboard.press('Escape');
          await dialog.waitFor({ state: 'hidden' });
          await pa.waitFor();
          assert.equal(await composer.inputValue(), unfinished);
        }
        await go(/^工作台/);
        const workbench = page.locator('.mail-schedule-panel-actions');
        await workbench.getByRole('button', { name: '日程与待办' }).click();
        await panel('日程与待办', '个人日程和待办');
        await go(/^工作台/);
        await workbench.getByRole('button', { name: '周期简报' }).click();
        await panel('周期计划', '周期计划管理');
        await page.keyboard.press('Control+k');
        const command = page.getByRole('combobox', { name: '搜索命令' });
        await command.fill('打开个人周期面板');
        await command.press('Enter');
        await panel('周期计划', '周期计划管理');
        assert.deepEqual(planWrites, []);
        assert.deepEqual(errors, []);
        assert.deepEqual(external, []);
        results.push({
          width,
          height,
          explore: ['exact', 'missing', 'return'],
          learning: ['exact', 'same-row-retry', 'detail-retry', 'poll-retry', 'missing'],
          recoveryReads: reads,
          schedule: ['workbench-agenda', 'workbench-cycles', 'command-cycles'],
          planWrites,
          errors,
          external,
        });
      } finally {
        await context.close();

      }
    }
  } finally {

    await writeResults(output, results);
  }
  console.log(JSON.stringify(results));
}

// Real PA, memory endpoints and timeline cursor. Only the requested pagination failures are synthetic.
async function paRecall(args) {
  const { distDir, output } = builtPaths(args, '/tmp/astral-pa-recall');
  await using runBrowser = await openBrowserRun(output);
  await using app = await startScenarioApp({
    distDir,
    tag: 'recall',
  });
  const results = [];
  let browser;
  const marker = '试验检索标记9876';
  const title = '星轨 ＰＩ [a.*]';
  try {
    for (let index = 0; index < 25; index++) {
      const res = await fetch(app.server + '/api/memory', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + app.owner.token, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: randomUUID(),
          kind: 'fact',
          key: index === 0 ? title : '合成记忆 ' + index,
          content: '原记录内容 ' + index,
        }),
      });
      assert.equal(res.status, 201);
      if (!index) await new Promise((done) => setTimeout(done, 10));
    }
    browser = await runBrowser.launch();
    for (const width of [320, 390, 1280]) await verify(width);
  } finally {


    await writeResults(output, results);
  }

  async function verify(width) {
    const mobile = width < 600;
    const context = await openSignedInContext(browser, {
      viewport: { width, height: width === 320 ? 640 : 820 },
      isMobile: mobile,
      hasTouch: mobile,
      serviceWorkers: 'block',
      reducedMotion: 'reduce',
    }, { ...app, theme: mobile ? 'dark' : 'light' });
    const page = await context.newPage();
    page.setDefaultTimeout(7500);
    const errors = [],
      cursors = [],
      writes = [];
    let fault = 503,
      reads = 0;
    page.on('pageerror', (e) => errors.push(e.message));
    await context.route('**/*', async (route) => {
      const req = route.request(),
        url = new URL(req.url());
      if (
        url.origin !== app.server ||
        decodeURIComponent(url.href).includes(marker) ||
        req.postData()?.includes(marker)
      ) {
        errors.push('external request or query sent');
        return route.abort();
      }
      if (url.pathname === '/api/personal-agent/timeline') {
        if (url.searchParams.get('limit') === '20') reads++;
        if (url.searchParams.has('before')) {
          cursors.push(url.searchParams.get('before'));
          if (fault) {
            const status = fault;
            fault = 0;
            if (status === 'changed') {
              const response = await route.fetch();
              const snapshot = await response.json();
              return route.fulfill({
                response,
                json: { ...snapshot, asOf: '2001-01-01T00:00:00.000Z' },
              });
            }
            return route.fulfill({ status, json: { error: '合成翻页故障' } });
          }
        }
      }
      if (/^\/api\/(memory|personal-agent)/.test(url.pathname) && req.method() !== 'GET')
        writes.push(req.method());
      return route.continue();
    });
    const pa = page.locator('.pa-conversation');
    const dialog = page.getByRole('dialog', { name: '回忆', exact: true });
    const rows = dialog.locator('.pa-timeline li');
    const more = exactButton(dialog, '加载更多');
    const input = dialog.getByRole('searchbox', { name: '查找已加载的回忆' });
    async function backgroundUpdate() {
      const priorReads = reads;
      await page.evaluate(() => {
        window.dispatchEvent(new CustomEvent('astral:task-report'));
        window.dispatchEvent(new Event('astral:agenda-changed'));
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await page.waitForTimeout(180);
      assert.equal(reads, priorReads, 'background activity must not discard a timeline page');
      assert.equal(await dialog.getByText(/时间线可能有更新/).count(), 1);
    }
    async function shot(name) {
      const overflow = await dialog.evaluate(
        (d) => d.scrollWidth > d.clientWidth + 1 || document.documentElement.scrollWidth > innerWidth,
      );
      assert.equal(overflow, false);
      await page.screenshot({ path: join(output, width + '-' + name + '.png') });
    }
    try {
      await page.goto(app.server);
      await openPaTool(pa,'回忆');
      await exactButton(dialog, '记忆').click();
      await dialog.locator('.pa-timeline li[data-kind="memory"]').nth(19).waitFor();
      assert.equal(await rows.count(), 20);
      await more.click();
      await dialog
        .getByText(/合成翻页故障/)
        .first()
        .waitFor();
      assert.equal(await rows.count(), 20);
      await backgroundUpdate();
      await exactButton(dialog, '重试').click();
      await rows.nth(24).waitFor();
      assert.equal(await rows.count(), 25);
      assert.equal(cursors.length, 2);
      assert.equal(cursors[1], cursors[0]);
      assert.equal(await more.count(), 0);
      await backgroundUpdate();
      assert.equal(await rows.count(), 25);
      const trigger = exactButton(dialog, '查找回忆');
      await trigger.press('Enter');
      await input.waitFor();
      assert.ok(await input.evaluate((el) => el === document.activeElement));
      const baseline = reads;
      await input.fill(marker);
      await dialog
        .getByText(/没有匹配/)
        .first()
        .waitFor();
      assert.equal(await rows.count(), 0);
      await input.fill('PI　星轨 [a.*]');
      await rows.getByText(title, { exact: true }).waitFor();
      await backgroundUpdate();
      assert.equal(await rows.count(), 1);
      assert.equal(reads, baseline);
      await shot('match');
      const record = exactButton(dialog, '打开原记录：' + title);
      await record.click();
      const detail = page.getByRole('dialog', { name: title, exact: true });
      const field = detail.getByLabel('记忆内容');
      await field.waitFor();
      assert.equal(await field.inputValue(), '原记录内容 0');
      await page.keyboard.press('Escape');
      await detail.waitFor({ state: 'hidden' });
      assert.ok(await record.evaluate((el) => el === document.activeElement));
      assert.equal(await input.inputValue(), 'PI　星轨 [a.*]');
      await input.press('Escape');
      assert.equal(await input.inputValue(), '');
      await input.press('Escape');
      await input.waitFor({ state: 'hidden' });
      assert.ok(await trigger.evaluate((el) => el === document.activeElement));

      await exactButton(dialog, '刷新').click();
      await more.waitFor();
      await trigger.click();
      await input.fill('星轨');
      await dialog
        .getByText(/没有匹配/)
        .first()
        .waitFor();
      await backgroundUpdate();
      assert.equal(await input.inputValue(), '星轨');
      await shot('partial');
      fault = 400;
      await more.click();
      await dialog
        .getByText(/游标已失效/)
        .first()
        .waitFor();
      assert.equal(await more.count(), 0);
      await exactButton(dialog, '刷新时间线').click();
      fault = 'changed';
      await more.click();
      await dialog
        .getByText(/时间线已变化/)
        .first()
        .waitFor();
      assert.equal(await record.count(), 0);
      assert.equal(await more.count(), 0);
      await exactButton(dialog, '刷新时间线').click();
      await more.click();
      await record.waitFor();
      assert.equal(await input.inputValue(), '星轨');
      await input.fill(marker);
      await exactButton(dialog, '关闭详情').click();
      await openPaTool(pa,'回忆');
      await trigger.waitFor();
      assert.equal(await input.count(), 0);
      assert.equal(
        await page.evaluate(
          (m) =>
            [localStorage, sessionStorage].some((s) =>
              Object.values(s).some((v) => String(v).includes(m)),
            ),
          marker,
        ),
        false,
      );
      assert.deepEqual(errors, []);
      assert.deepEqual(writes, []);
      results.push({
        width,
        reads,
        pages: cursors.length,
        sameCursor: true,
        snapshotMismatchBlocked: true,
        errors,
        writes,
      });
      console.log(
        'PASS',
        width,
        '25, 503 retry, local search, exact source, Esc, 400 refresh, changed snapshot, no writes',
      );
    } catch (cause) {
      console.error({ width, reads, pages: cursors.length, errors, writes });
      await page.screenshot({ path: join(output, width + '-failure.png') });
      throw cause;
    } finally {
      await context.close();
    }
  }
}

// The timeline is synthetic. Memory detail is served by an isolated real account.
async function paRecallSources(args) {
  const { distDir, output } = builtPaths(args, '/tmp/astral-pa-recall-sources');
  await using runBrowser = await openBrowserRun(output);
  await using app = await startScenarioApp({
    distDir,
    tag: 'sources',
  });
  const record = (type, title) => {
    const id = randomUUID();
    return {
      id: type + ':' + id,
      kind: type,
      title,
      reason: '合成记录',
      occurredAt: new Date().toISOString(),
      sourceRef: { type, id },
      action: { type: 'open-' + type },
    };
  };
  const radar = record('radar', '雷达甲'),
    memory = record('memory', '记忆乙'),
    task = record('task', '委派丙'),
    other = record('radar', '雷达丁');
  const items = [radar, memory, task, other],
    results = [];
  const dialog = (page, name) => page.getByRole('dialog', { name, exact: true });
  let browser;
  try {
    const saved = await fetch(app.server + '/api/memory', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + app.owner.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: memory.sourceRef.id,
        kind: 'fact',
        key: memory.title,
        content: '合成原文乙',
      }),
    });
    assert.equal(saved.status, 201);
    browser = await runBrowser.launch();
    for (const width of [390, 1280]) await verify(width);
  } finally {


    await writeResults(output, results);
  }
  async function verify(width) {
    const mobile = width < 600;
    const context = await openSignedInContext(browser, {
      viewport: { width, height: 844 },
      isMobile: mobile,
      hasTouch: mobile,
      serviceWorkers: 'block',
      reducedMotion: 'reduce',
    }, { ...app, theme: mobile ? 'dark' : 'light' });
    const page = await context.newPage();
    page.setDefaultTimeout(5200);
    const errors = [],
      writes = [],
      requests = [];
    const recall = dialog(page, '回忆'),
      memoryDetail = dialog(page, memory.title);
    const open = (item) =>
      recall.getByRole('button', { name: '打开原记录：' + item.title, exact: true });
    const retry = recall.getByRole('button', { name: '重新打开原记录' });
    let gate,
      fail = false;
    page.on('pageerror', (e) => errors.push(e.message));
    await context.route('**/*', async (route) => {
      const req = route.request(),
        url = new URL(req.url()),
        path = url.pathname;
      if (url.origin !== app.server) {
        errors.push('external');
        return route.abort();
      }
      if (path === '/api/personal-agent/timeline' && url.searchParams.get('limit') === '20')
        return route.fulfill({
          json: { items, next: null, asOf: new Date().toISOString(), sources: {} },
        });
      const isTask = path === '/api/superagent/tasks/' + task.sourceRef.id;
      if (isTask || path === '/api/focus-radar') {
        requests.push(isTask ? 'task' : 'radar');
        if (req.method() !== 'GET') writes.push(path);
        const wait = gate;
        gate = undefined;
        if (wait) {
          wait.seen.resolve();
          await wait.release.promise;
        }
        try {
          if (fail) return await route.fulfill({ status: 503, json: { error: '原记录暂时不可用' } });
          if (isTask) return await route.fulfill({ json: { task: null } });
          return await route.fulfill({
            json: {
              items: [radar, other].map((n) => ({
                id: n.sourceRef.id,
                title: n.title,
                summary: n.title + '正文',
              })),
            },
          });
        } finally {
          wait?.done.resolve();
        }
      }
      return route.continue();
    });
    const pause = async (item) => {
      const hold = {
        seen: Promise.withResolvers(),
        release: Promise.withResolvers(),
        done: Promise.withResolvers(),
      };
      gate = hold;
      const started = page.waitForRequest(
        (req) =>
          new URL(req.url()).pathname ===
          (item === task ? '/api/superagent/tasks/' + item.sourceRef.id : '/api/focus-radar'),
      );
      await open(item).click();
      await started;
      return async () => {
        hold.release.resolve();
        await hold.done.promise;
        await page.waitForTimeout(125);
      };
    };
    const pressEsc = async () => page.keyboard.press('Escape');
    const show = async () => {
      await openPaTool(page.locator('.pa-conversation'),'回忆');
      await open(radar).waitFor();
    };
    const close = async () => {
      await pressEsc();
      await recall.waitFor({ state: 'hidden' });
    };
    try {
      await page.goto(app.server);
      await show();
      const finish = await pause(radar);
      await open(memory).click();
      const body = memoryDetail.getByLabel('记忆内容');
      await body.waitFor();
      await finish();
      assert.equal(await body.isVisible(), true, 'a delayed radar must not replace the newer memory');
      assert.equal(await body.inputValue(), '合成原文乙');
      await pressEsc();
      await memoryDetail.waitFor({ state: 'hidden' });
      assert.equal(await open(memory).evaluate((el) => document.activeElement === el), true);
      const late = await pause(radar);
      await recall.getByText(/正在读取关注雷达/).waitFor();
      await close();
      await late();
      assert.equal(await page.getByRole('dialog').count(), 0);
      await show();
      const first = await pause(radar);
      await open(other).click();
      const second = dialog(page, other.title);
      await second.getByText('雷达丁正文').waitFor();
      await first();
      assert.equal(await second.isVisible(), true);
      await pressEsc();
      await second.waitFor({ state: 'hidden' });
      for (const item of [radar, task]) {
        fail = true;
        await open(item).click();
        await retry.waitFor();
        await recall.getByText(/原记录暂时不可用/).waitFor();
        assert.equal(
          await page
            .locator('.pa-dock')
            .getByText(/原记录暂时不可用/)
            .count(),
          0,
        );
        await page.screenshot({ path: join(output, width + '-' + item.kind + '-error.png') });
        fail = false;
        await retry.click();
        if (item === radar) {
          await dialog(page, radar.title).getByText('雷达甲正文').waitFor();
          await pressEsc();
          await dialog(page, radar.title).waitFor({ state: 'hidden' });
          assert.equal(await open(radar).evaluate((el) => el === document.activeElement), true);
        } else await recall.getByText(/此任务已不可见/).waitFor();
      }
      const end = await pause(task);
      await recall.getByText(/正在读取任务/).waitFor();
      await open(memory).click();
      await body.waitFor();
      await end();
      await pressEsc();
      await memoryDetail.waitFor({ state: 'hidden' });
      assert.equal(await retry.count(), 0);
      await close();
      assert.deepEqual(errors, []);
      assert.deepEqual(writes, []);
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
        false,
      );
      results.push({ width, requests, errors, writes });
      console.log('PASS', width, 'radar supersession, close, 503 retry, task supersession, focus');
    } catch (error) {
      await page.screenshot({ path: join(output, width + '-failure.png') });
      throw error;
    } finally {
      gate?.release.resolve();
      await context.close();
    }
  }
}

export const scenarios = {
  'pa-links': paLinks,
  'pa-recall': paRecall,
  'pa-recall-sources': paRecallSources,
};

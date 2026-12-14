import assert from 'node:assert/strict';
import { agendaTrigger, openAgendaGroup } from '../pa-agenda-entry.mjs';
import { paProfile } from '../pa-controls.mjs';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { signInContext } from '../offline-app.mjs';
import { builtPaths, checkoutDist, exactButton, openBrowserRun, startScenarioApp, writeResults } from '../lib/browser-fixture.mjs';

// Run after npm run build. Synthetic account, real loopback API and SQLite, no external services.
async function agendaDraft(args) {
  const { distDir, output } = builtPaths(args, '/tmp/astral-agenda-drafts', checkoutDist);
  await using runBrowser = await openBrowserRun(output);
  const browser = await runBrowser.launch();
  const results = [];
  const failures = [];
  const path = '/api/superagent/agenda';

  async function run(width, height) {
    await using app = await startScenarioApp({ distDir, tag: 'agenda-draft' });
    const mobile = width < 600;
    const ctx = await browser.newContext({ viewport: { width, height }, isMobile: mobile, hasTouch: mobile });
    const writes = [], errors = [];
    try {
      await signInContext(ctx, { ...app, theme: mobile ? 'dark' : 'light' });
      const page = await ctx.newPage();
      page.setDefaultTimeout(6500);
      page.on('pageerror', error => errors.push(error.message));
      await ctx.route(/^https?:/, route => {
        const url = new URL(route.request().url());
        if (url.origin === app.server) return route.continue();
        errors.push('unexpected origin: ' + url.origin);
        return route.abort();
      });
      page.on('request', req => {
        const url = new URL(req.url());
        if ((url.pathname === path || url.pathname.startsWith(path + '/')) && req.method() !== 'GET')
          writes.push({ method: req.method(), body: req.postDataJSON() });
      });
      async function api(method, body, id = '') {
        const res = await fetch(app.server + path + (id ? '/' + id : ''), {
          method, headers: { Authorization: 'Bearer ' + app.owner.token, 'Content-Type': 'application/json' },
          body: body && JSON.stringify(body),
        });
        assert.ok(res.ok, 'synthetic API ' + method + ' returned ' + res.status);
        return res.json();
      }
      const date = await page.evaluate(() => {
        const now = new Date();
        return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
      });
      const { item } = await api('POST', { id: randomUUID(), title: '原定的阅读讨论', date, time: '14:00', kind: 'event' });
      await page.goto(app.server);
          const open = await agendaTrigger(page);
      await open.click();
      const dialog = page.getByRole('dialog', { name: '日程与待办' });
      const form = dialog.getByRole('form');
      const reopen = async () => {
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden' });
        await open.click();
        await dialog.waitFor();
      };
      const name = form.getByLabel('名称'), notes = form.getByLabel('备注');
      async function shot(stage) {
        assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth && document.documentElement.scrollWidth <= innerWidth));
        await page.screenshot({ path: join(output, width + '-' + stage + '.png'), animations: 'disabled' });
      }
      const verifyTabs = async (current, other) => {
        const draft = await notes.inputValue();
        await exactButton(dialog, current).click();
        assert.ok(await form.isVisible(), '点击当前标签不能丢失表单');
        assert.equal(await notes.inputValue(), draft);
        assert.ok(await exactButton(dialog, other).isDisabled());
      };
      await exactButton(dialog, '编辑 ' + item.title).click();
      await notes.fill('我的备注不能被覆盖');
      await verifyTabs('日历', '待办');
      if (width === 320) {
        await reopen();
        assert.equal(await notes.inputValue(), '我的备注不能被覆盖');
      }
      const moved = (await api('PATCH', { revision: item.revision, date: '2100-02-03', time: '16:45',
        title: '另一端已改期' }, item.id)).item;
      const conflict = page.waitForResponse(res => res.request().method() === 'PATCH' && res.url().endsWith(path + '/' + item.id));
      await exactButton(form, '保存').click();
      assert.equal((await conflict).status(), 409);
      const read = page.waitForResponse(res => res.request().method() === 'GET' && new URL(res.url()).pathname === path);
      await exactButton(dialog, '重新读取').click();
      assert.equal((await read).url(), app.server + path, '冲突后必须跨月定位原编号');
      await exactButton(dialog, '采用服务器版本').waitFor();
      assert.equal(await notes.inputValue(), '我的备注不能被覆盖');
      assert.equal(await name.inputValue(), item.title);
      assert.equal(writes.length, 1);
      await shot('conflict');
      await exactButton(dialog, '保留我的修改').click();
      assert.equal(await name.inputValue(), moved.title);
      assert.equal(await form.getByLabel('日期').inputValue(), moved.date);
      assert.equal(await form.getByLabel('时间').inputValue(), moved.time);
      assert.equal(await notes.inputValue(), '我的备注不能被覆盖');
      await exactButton(form, '保存').click();
      await form.waitFor({ state: 'hidden' });
      assert.equal(writes[1].body.revision, moved.revision);
      const saved = (await api('GET')).items.find(row => row.id === item.id);
      assert.equal(saved.notes, '我的备注不能被覆盖');
      assert.equal(saved.date, moved.date);
      assert.equal(saved.revision, moved.revision + 1);
      await exactButton(dialog, '编辑 ' + moved.title).click();
      await notes.fill('第二次本地编辑');
      const latest = (await api('PATCH', { revision: saved.revision, notes: '服务器新备注' }, item.id)).item;
      await exactButton(form, '保存').click();
      await exactButton(dialog, '重新读取').click();
      await exactButton(dialog, '采用服务器版本').click();
      assert.equal(await notes.inputValue(), latest.notes);
      await exactButton(form, '取消').click();
      assert.equal(writes.length, 3);
      await exactButton(dialog, '待办').click();
      await exactButton(dialog, '新增待办').click();
      await name.fill('保留首次提交编号');
      await notes.fill('第一次提交已落账，回执丢失');
      await verifyTabs('待办', '日历');
      await ctx.setOffline(true);
      await page.waitForFunction(() => !navigator.onLine);
      await exactButton(form, '保存').click();
      await dialog.getByText(/当前离线，尚未发送本次请求/).waitFor();
      assert.ok(await name.isEditable());
      assert.equal(writes.length, 3);
      await ctx.setOffline(false);
      await page.waitForFunction(() => navigator.onLine);
      await page.route('**' + path, async route => {
        if (route.request().method() !== 'POST') return route.fallback();
        const saved = await route.fetch();
        assert.equal(saved.status(), 201);
        await route.fulfill({ status: 503, json: { error: '模拟回执丢失' } });
      }, { times: 1 });
      await exactButton(form, '保存').click();
      await exactButton(dialog, '重新读取').waitFor();
      assert.equal(writes.length, 4);
      const sent = writes.at(-1).body;
      await reopen();
      assert.ok(await form.isVisible(), '关窗再开须保留尚未核对的原请求');
      assert.equal(await notes.inputValue(), sent.notes);
      assert.ok(!(await name.isEditable()));
      assert.ok(await page.evaluate(text => ![localStorage, sessionStorage].some(
        storage => JSON.stringify(storage).includes(text)), sent.notes));
      assert.equal(writes.length, 4);
      await page.route('**' + path, async route => {
        assert.equal(route.request().method(), 'GET');
        await route.fulfill({ json: { items: [] } });
      }, { times: 1 });
      await exactButton(dialog, '重新读取').click();
      await dialog.getByText(/暂未查到原提交/).waitFor();
      assert.equal(await name.inputValue(), sent.title);
      assert.equal(await notes.inputValue(), sent.notes);
      assert.ok(!(await name.isEditable()));
      await shot('uncertain');
      await exactButton(dialog, '重试原请求').click();
      await form.waitFor({ state: 'hidden' });
      assert.equal(writes.length, 5);
      assert.deepEqual(writes.at(-1), writes.at(-2));
      const rows = (await api('GET')).items.filter(row => row.title === sent.title);
      assert.equal(rows.length, 1);
      assert.equal(rows[0].id, sent.id);
      await reopen();
      assert.equal(await form.count(), 0);
      await exactButton(dialog, '待办').click();
      await exactButton(dialog, '新增待办').click();
      await name.fill('只读找回已创建的事项');
      await page.route('**' + path, async route => {
        const committed = await route.fetch();
        assert.equal(committed.status(), 201);
        await route.fulfill({ status: 503, json: { error: '回执超时' } });
      }, { times: 1 });
      await exactButton(form, '保存').click();
      await exactButton(dialog, '重新读取').click();
      await exactButton(dialog, '采用服务器版本').click();
      await dialog.getByRole('form', { name: '编辑事项' }).waitFor();
      assert.equal(await name.inputValue(), '只读找回已创建的事项');
      assert.equal(writes.length, 6);
      assert.deepEqual(errors, []);
      results.push({ width, height, merged: true, adopted: true, offlineNoWrite: true, sameRequest: true,
        savedOnce: true, readOnlyRecovery: true, reopened: true, writes: writes.length });
    } finally {
      await ctx.close();

    }
  }
  {
    for (const [width, height] of [[320, 680], [390, 844], [1360, 900]]) {
      try { await run(width, height); }
      catch (error) { failures.push({ width, error: String(error) }); console.error(width, error); }
    }
    await writeFile(join(output, 'results.json'), JSON.stringify({ results, failures }, null, 2) + '\n');
    assert.deepEqual(failures, []);
    console.log(JSON.stringify(results));
  }
}

// Run after npm run build. Synthetic account, real loopback API and SQLite, no external services.
async function agendaResume(args) {
  const { distDir, output } = builtPaths(args, '/tmp/astral-agenda-resumes', checkoutDist);
  await using runBrowser = await openBrowserRun(output);
  const browser = await runBrowser.launch();
  const results = [];
  const failures = [];
  const path = '/api/superagent/agenda';

  async function run(width, height) {
    await using app = await startScenarioApp({ distDir, tag: 'agenda-resume' });
    const mobile = width < 600;
    const ctx = await browser.newContext({
      viewport: { width, height },
      isMobile: mobile,
      hasTouch: mobile,
    });
    const writes = [],
      errors = [];
    try {
      await signInContext(ctx, { ...app, theme: mobile ? 'dark' : 'light' });
      const page = await ctx.newPage();
      page.setDefaultTimeout(6500);
      page.on('pageerror', (error) => errors.push(error.message));
      await ctx.route(/^https?:/, (route) => {
        const url = new URL(route.request().url());
        if (url.origin === app.server) return route.continue();
        errors.push('unexpected origin: ' + url.origin);
        return route.abort();
      });
      page.on('request', (req) => {
        const url = new URL(req.url());
        if ((url.pathname === path || url.pathname.startsWith(path + '/')) && req.method() !== 'GET')
          writes.push({ method: req.method(), body: req.postDataJSON() });
      });
      async function api(method, body, id = '') {
        const res = await fetch(app.server + path + (id ? '/' + id : ''), {
          method,
          headers: { Authorization: 'Bearer ' + app.owner.token, 'Content-Type': 'application/json' },
          body: body && JSON.stringify(body),
        });
        assert.ok(res.ok, 'synthetic API ' + method + ' returned ' + res.status);
        return res.json();
      }
      const date = await page.evaluate(() => {
        const now = new Date();
        return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
      });
      // A and B use distinct PA deep links but share one account's in-memory draft store.
      const a = (
        await api('POST', {
          id: randomUUID(),
          title: '日程甲',
          kind: 'event',
          date,
          time: '00:01',
          notes: '最初备注',
        })
      ).item;
      const b = (
        await api('POST', {
          id: randomUUID(),
          title: '日程乙',
          kind: 'event',
          date,
          time: '00:02',
          notes: '乙原文',
        })
      ).item;
      await page.goto(app.server);
          const dialog = page.getByRole('dialog', { name: '日程与待办' });
      const form = dialog.getByRole('form', { name: '编辑事项' });
      const notes = form.getByRole('textbox', { name: '备注', exact: true });
      const drawer = await openAgendaGroup(page);
      const openItem = async (item) => {
        const row = drawer.locator('[data-agenda-id="' + item.id + '"]');
        await row.waitFor({ state: 'attached' });
        const collapsed = drawer.locator('.pa-agenda-group:not([open])').filter({
          has: page.locator('[data-agenda-id="' + item.id + '"]'),
        });
        if (await collapsed.count()) await collapsed.locator('summary').click();
        await row.getByText(item.title, { exact: true }).click();
      };
      const openA = () => openItem(a);
      const exportFile = exactButton(form, '导出日历文件');
      const recheck = exactButton(form, '重新读取');
      const adopt = exactButton(form, '采用服务器版本');
      const close = async () => {
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden' });
      };
      const viaB = async () => {
        await close();
        await openItem(b);
        assert.equal(await notes.inputValue(), b.notes);
        await exactButton(form, '取消').click();
        await form.waitFor({ state: 'hidden' });
      };
      const row = exactButton(dialog, '编辑 日程甲');
      await openA();
      await notes.fill('保留甲草稿');
      await viaB();
      await row.click();
      assert.equal(await notes.inputValue(), '保留甲草稿', '列表编辑应保留 A 的未提交备注');
      assert.equal(await exportFile.count(), 0);
      await close();
      await openA();
      assert.equal(await notes.inputValue(), '保留甲草稿');
      assert.equal(writes.length, 0);
      const outcomes = [];
      for (const phase of ['slow', 'race', 'direct', 'conflict']) {
        const text = {
          slow: '保存会议纪要',
          race: '会前核对议程',
          direct: '保留补充材料',
          conflict: '本机的讨论记录',
        }[phase];
        await notes.fill(text);
        if (phase === 'race')
          await page.evaluate(() => {
            window.agendaSaved = false;
            window.addEventListener(
              'astral:agenda-changed',
              () => {
                window.agendaSaved = true;
              },
              { once: true },
            );
          });
        const resume = Promise.withResolvers();
        const endpoint = app.server + path + '/' + a.id;
        await page.route(
          endpoint,
          async (route) => {
            await resume.promise;
            await route.continue();
          },
          { times: 1 },
        );
        const response = page.waitForResponse(
          (res) => res.url() === endpoint && res.request().method() === 'PATCH',
        );
        try {
          await Promise.all([
            page.waitForRequest(
              (request) => request.url() === endpoint && request.method() === 'PATCH',
            ),
            exactButton(form, '保存').click(),
          ]);
          await viaB();
          if (phase === 'conflict') {
            const current = (await api('GET')).items.find((item) => item.id === a.id);
            await api('PATCH', { revision: current.revision, notes: '另一端的备注' }, a.id);
          }
          if (phase !== 'race') {
            if (phase === 'direct') {
              await close();
              await openA();
              await dialog.getByText('上次提交还在处理中，请稍后重新读取。').waitFor();
            } else await row.click();
            assert.equal(await notes.inputValue(), text);
            assert.equal(await exportFile.count(), 0);
            assert.equal(await adopt.count(), 0);
            assert.ok(await recheck.isDisabled());
          }
        } finally {
          resume.resolve();
        }
        const status = (await response).status();
        assert.equal(status, phase === 'conflict' ? 409 : 200);
        if (phase === 'race') {
          await page.waitForFunction(() => window.agendaSaved);
          await row.click();
        }
        assert.equal(await notes.inputValue(), text);
        assert.equal(await exportFile.count(), 0);
        await recheck.click();
        await adopt.waitFor();
        await adopt.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
        assert.equal(await exportFile.count(), 0);
        assert.equal(await notes.inputValue(), text);
        assert.ok(
          await dialog.evaluate(
            (el) =>
              el.scrollWidth <= el.clientWidth && document.documentElement.scrollWidth <= innerWidth,
          ),
        );
        await page.screenshot({
          path: join(output, width + '-' + phase + '.png'),
          animations: 'disabled',
        });
        await adopt.click();
        const confirmed = phase === 'conflict' ? '另一端的备注' : text;
        assert.equal(await notes.inputValue(), confirmed);
        await exportFile.click();
        await form.getByRole('checkbox', { name: '包含备注' }).check();
        const file = page.waitForEvent('download');
        await exactButton(form, '下载 .ics').click();
        const target = join(output, width + '-' + phase + '.ics');
        await (await file).saveAs(target);
        const lines = (await readFile(target, 'utf8')).split('\r\n');
        assert.deepEqual(
          lines.filter((x) => x.startsWith('DESCRIPTION:')),
          ['DESCRIPTION:' + confirmed],
        );
        outcomes.push({ phase, status, verified: true });
      }
      assert.equal(writes.length, 4);
      const all = (await api('GET')).items;
      assert.deepEqual(
        all.find((item) => item.id === b.id),
        b,
      );
      assert.deepEqual(errors, []);
      results.push({
        width,
        height,
        unsaved: true,
        writes: writes.length,
        outcomes,
        otherUnchanged: true,
      });
    } finally {
      await ctx.close();

    }
  }
  {
    for (const [width, height] of [
      [320, 680],
      [390, 844],
      [1360, 900],
    ]) {
      try {
        await run(width, height);
      } catch (error) {
        failures.push({ width, error: String(error) });
        console.error(width, error);
      }
    }
    await writeFile(
      join(output, 'results.json'),
      JSON.stringify({ results, failures }, null, 2) + '\n',
    );
    assert.deepEqual(failures, []);
    console.log(JSON.stringify(results));
  }
}

// Temporary accounts and a real loopback SQLite store. Only the fixture client may write.
async function agendaFind(args) {
  const { distDir, output } = builtPaths(args, '/tmp/astral-agenda-find', checkoutDist);
  await using runBrowser = await openBrowserRun(output);
  const browser = await runBrowser.launch();
  const results = [];

  async function run(width, height, theme) {
    await using app = await startScenarioApp({ distDir, tag: 'agendafind' });
    const ctx = await browser.newContext({ viewport: { width, height }, isMobile: width < 600, hasTouch: width < 600 });
    const page = await ctx.newPage();
    page.setDefaultTimeout(5000);
    const issues = [];
    const url = app.server + '/api/superagent/agenda';
    let reads = 0, fail = false;
    try {
      async function fixture(method, body, id) {
        const response = await fetch(url + (id ? '/' + id : ''), {
          method, headers: { Authorization: 'Bearer ' + app.owner.token, 'Content-Type': 'application/json' },
          body: body && JSON.stringify(body),
        });
        assert.ok(response.ok, method + ' ' + response.status);
        return response.json();
      }
      // startOfflineApp seeds a workbench calendar. Establish a genuine empty snapshot first.
      for (const { id, revision } of (await fixture('GET')).items) await fixture('DELETE', { revision }, id);
      assert.equal((await fixture('GET')).items.length, 0);
      await signInContext(ctx, { ...app, theme });
      page.on('pageerror', error => issues.push(error.message));
      await ctx.route(/^https?:/, route => {
        const req = route.request();
        if (new URL(req.url()).origin !== app.server) {
          issues.push('external request');
          return route.abort();
        }
        if (req.url().startsWith(url) && req.method() !== 'GET') {
          issues.push('unexpected agenda mutation');
          return route.abort();
        }
        if (req.url() === url) {
          reads++;
          if (fail) return route.fulfill({ status: 503, json: { error: '合成短暂故障' } });
        }
        return route.continue();
      });
      const parent = page.getByRole('dialog', { name: '日程与待办' });
      const open = exactButton(parent, '跨月查找');
      const find = page.getByRole('dialog', { name: '跨月查找' });
      const search = find.getByRole('textbox');
      const list = find.locator('.sa-agenda-find-list');
      const form = parent.getByRole('form', { name: '编辑事项' });
      async function shot(label) {
        assert.ok(await find.evaluate(el => el.scrollWidth <= el.clientWidth && document.documentElement.scrollWidth <= innerWidth &&
          el.getBoundingClientRect().left >= 0 && el.getBoundingClientRect().right <= innerWidth &&
          [...el.querySelectorAll('button')].every(b => b.scrollWidth <= b.clientWidth)), 'horizontal overflow');
        await page.screenshot({ path: join(output, width + '-' + label + '.png'), animations: 'disabled' });
      }
      await page.goto(app.server);
      await (await agendaTrigger(page)).click();
      await open.click();
      await find.getByText('还没有日程或待办').waitFor();
      assert.ok(await search.evaluate(e => e === document.activeElement));
      await shot('empty');
      await page.keyboard.press('Escape');
      await find.waitFor({ state: 'hidden' });
      assert.ok(await open.evaluate(e => e === document.activeElement));
      const title = '周末读书会';
      const a = randomUUID(), b = randomUUID(), completed = randomUUID();
      await fixture('POST', { id: a, title, kind: 'event', notes: 'ＡＢＣ 一号', date: '2099-02-03' });
      await fixture('POST', { id: b, title, kind: 'event', notes: 'ＡＢＣ 二号', date: '2099-05-03' });
      await fixture('POST', { id: completed, title: '校对年表', kind: 'todo' });
      await fixture('PATCH', { revision: 1, done: true }, completed);
      await fixture('POST', { id: randomUUID(), title: '未排期的研究', kind: 'todo', notes: '长备注'.repeat(350) });
      for (let i = 0; i < 21; i++) await fixture('POST', { id: randomUUID(), title: '普通待办 ' + i, kind: 'todo' });
      fail = true;
      await open.click();
      await find.getByText(/未能读取最新日程/).waitFor();
      await search.fill('abc');
      await shot('retry');
      fail = false;
      await exactButton(find, '重新读取').click();
      await find.getByText('2 条').waitFor();
      const beforeFilter = reads;
      await search.fill('无此条目');
      await find.getByText('没有匹配的事项').waitFor();
      await search.fill('');
      await exactButton(list, '显示更多').click();
      assert.equal(await list.getByRole('button').count(), 25);
      await find.getByLabel('只看未完成').check();
      await find.getByText('24 条').waitFor();
      await search.fill('年表');
      await find.getByText('没有匹配的事项').waitFor();
      await search.fill('读书会 abc');
      await find.getByText('2 条').waitFor();
      await shot('months');
      assert.equal(reads, beforeFilter);
      await fixture('DELETE', { revision: 1 }, a);
      await list.getByText(/一号/).click();
      await find.getByText(/已归档或不可用/).waitFor();
      assert.equal(await list.getByRole('button').count(), 1);
      await fixture('PATCH', { revision: 1, date: '2100-08-03', notes: '新备注' }, b);
      await list.getByText(/二号/).click();
      await form.waitFor();
      assert.equal(await form.getByLabel('日期').inputValue(), '2100-08-03');
      assert.equal(await form.getByLabel('备注').inputValue(), '新备注');
      assert.ok(await form.getByLabel('名称').evaluate(e => e === document.activeElement));
      await form.getByLabel('备注').fill('本机未保存');
      assert.ok(await open.isDisabled());
      await exactButton(form, '取消').click();
      await open.click();
      await search.fill('未排期的研究');
      await list.getByText('未排期的研究').click();
      assert.equal(await form.getByLabel('日期').inputValue(), '');
      assert.equal(await exactButton(parent, '待办').getAttribute('aria-pressed'), 'true');
      await exactButton(form, '取消').click();
      await open.click();
      await search.fill('未排期的研究');
      await list.getByText('未排期的研究').waitFor();
      const entered = Promise.withResolvers(), release = Promise.withResolvers(), settled = Promise.withResolvers();
      await page.route(url, async route => {
        const response = await route.fetch();
        entered.resolve();
        await release.promise;
        try { await route.fulfill({ response }); } finally { settled.resolve(); }
      }, { times: 1 });
      try {
        await list.getByText('未排期的研究').click();
        await entered.promise;
        const handled = await page.evaluate(() => !window.dispatchEvent(new Event('astral-native-back', { cancelable: true })));
        assert.equal(handled, true);
        await find.waitFor({ state: 'hidden' });
      } finally {
        release.resolve();
      }
      await settled.promise;
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.ok(await open.evaluate(e => e === document.activeElement));
      assert.equal(await form.count(), 0);
      assert.deepEqual(issues, []);
      results.push({ width, height, theme, fullReads: reads, filterRequests: 0, writesFromPage: 0,
        empty: true, recovered503: true, archived: true, moved: true, undated: true, keyboardFocus: true, lateResultDismissed: true });
    } catch (error) {
      await page.screenshot({ path: join(output, width + '-failure.png') });
      throw error;
    } finally {
      await ctx.close();

    }
  }

  {
    for (const args of [[320, 640, 'light'], [390, 844, 'dark'], [1280, 800, 'light']]) await run(...args);
    await writeResults(output, results, '\n');
    console.log(JSON.stringify(results));
  }
}

// Chromium and an isolated loopback server. All entries belong to a disposable synthetic account.
async function agendaLimit(args) {
  const { distDir, output } = builtPaths(args, '/tmp/astral-agenda-limits', checkoutDist);
  await using runBrowser = await openBrowserRun(output);
  const browser = await runBrowser.launch();
  const results = [], failures = [];
  const path = '/api/superagent/agenda';

  async function run(width, height, scenario) {
    await using app = await startScenarioApp({ distDir, tag: 'agendalimit' });
    const mobile = width < 600;
    const ctx = await browser.newContext({ viewport: { width, height }, isMobile: mobile, hasTouch: mobile });
    try {
      const writes = [], lookups = [], issues = [];
      const endpoint = app.server + path;
      async function api(method = 'GET', body, id) {
        const res = await fetch(endpoint + (id ? '/' + id : ''), {
          method, headers: { Authorization: 'Bearer ' + app.owner.token, 'Content-Type': 'application/json' },
          body: body && JSON.stringify(body),
        });
        assert.ok(res.ok, method + ' returned ' + res.status);
        return res.json();
      }
      const rows = async () => (await api()).items;
      const remove = '仅归档这条合成事项';
      const title = '本次新增 ' + width;
      if (scenario === 'capacity') {
        await api('POST', { id: randomUUID(), kind: 'todo', title: remove });
        for (let n = (await rows()).length; n < 500; n++) {
          await api('POST', { id: randomUUID(), kind: 'event', title: '容量校验 ' + n, date: '2099-11-01' });
        }
        assert.equal((await rows()).length, 500);
      }
      await signInContext(ctx, { ...app, theme: mobile ? 'dark' : 'light' });
      const page = await ctx.newPage();
      page.setDefaultTimeout(6000);
      page.on('pageerror', error => issues.push(error.message));
      await ctx.route(/^https?:/, route => {
        if (new URL(route.request().url()).origin === app.server) return route.continue();
        issues.push('external request');
        return route.abort();
      });
      page.on('request', req => {
        if (req.method() !== 'POST') return;
        if (req.url() === endpoint) writes.push(req.postDataJSON());
        if (req.url() === endpoint + '/creation-receipt') lookups.push(req.postDataJSON());
      });
      const dialog = page.getByRole('dialog', { name: '日程与待办' });
      const form = dialog.getByRole('form');
      const pa = page.locator('.pa-conversation');
      const profile = paProfile(pa);
      const activity = pa.getByRole('dialog', { name: '活动', exact: true });
      const entry = exactButton(activity, '日程');
      async function checkStatus(label) {
        assert.match(await profile.getAttribute('aria-description'), label);
        assert.ok(await profile.evaluate(el => {
          const bar = el.closest('.pa-header');
          return bar.scrollWidth <= bar.clientWidth && document.documentElement.scrollWidth <= innerWidth &&
            [...bar.querySelectorAll('button, summary')].filter(b => !b.closest('.notification-list')).every(b => {
              const bounds = b.getBoundingClientRect();
              return bounds.left >= 0 && bounds.right <= innerWidth && b.scrollWidth <= b.clientWidth;
            });
        }), '日程状态应完整可见且不得挤出其他入口');
        await profile.click();
        assert.match(await entry.innerText(), label);
        assert.ok(await entry.evaluate((el) => el.scrollWidth <= el.clientWidth));
        await page.screenshot({ path: join(output, width + '-summary.png'), animations: 'disabled' });
      }
      const notes = '暂存后不应丢失的备注';
      async function shot(name) {
        assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth && document.documentElement.scrollWidth <= innerWidth));
        await page.screenshot({ path: join(output, width + '-' + name + '.png'), animations: 'disabled' });
      }
      await page.goto(app.server);
      await profile.click();
      await entry.click();
      await exactButton(dialog, '待办').click();
      await exactButton(dialog, '新增待办').click();
      await form.getByLabel('名称').fill(title);
      await form.getByLabel('备注').fill(notes);
      if (scenario === 'capacity') {
        await exactButton(form, '保存').click();
        await form.getByText(/500 条未归档/).waitFor();
        assert.ok(await form.getByLabel('名称').isEditable());
        await shot('full');
        await exactButton(form, '暂存并整理').click();
        await form.waitFor({ state: 'hidden' });
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden' });
        await checkStatus(/草稿/);
        await entry.click();
        await exactButton(dialog, '待办').click();
        await exactButton(dialog, '编辑 ' + remove).click();
        await exactButton(form, '归档').click();
        await exactButton(form, '确认归档').click();
        await form.waitFor({ state: 'hidden' });
        assert.equal((await rows()).length, 499);
        await exactButton(dialog, '继续填写').click();
        assert.equal(await form.getByLabel('名称').inputValue(), title);
        assert.equal(await form.getByLabel('备注').inputValue(), notes);
        await exactButton(form, '保存').click();
        await form.waitFor({ state: 'hidden' });
        assert.equal((await rows()).length, 500);
        assert.equal((await rows()).filter(row => row.id === writes[0].id).length, 1);
        assert.equal(lookups.length, 0);
      } else {
        await page.route(endpoint, async route => {
          const res = await route.fetch();
          assert.equal(res.status(), 201);
          await route.fulfill({ status: 503, json: { error: '模拟回执中断' } });
        }, { times: 1 });
        await exactButton(form, '保存').click();
        await exactButton(form, '重试原请求').waitFor();
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden' });
        await checkStatus(/待核对/);
        await entry.click();
        const id = writes[0].id;
        const { revision } = (await rows()).find(row => row.id === id);
        if (scenario === 'archived') {
          await api('DELETE', { revision }, id);
          await exactButton(form, '重试原请求').click();
          await dialog.getByText(/原事项已归档/).waitFor();
          assert.equal(await form.count(), 0);
          assert.equal((await rows()).some(row => row.id === id), false);
          assert.deepEqual(lookups, [writes[0]]);
        } else {
          const changed = '另一端已改名';
          await api('PATCH', { revision, title: changed }, id);
          await exactButton(form, '重试原请求').click();
          await form.getByText(/另一端已改名/).waitFor();
          assert.equal(await form.getByLabel('名称').inputValue(), title);
          assert.equal(await dialog.getByText('已添加待办。', { exact: true }).count(), 0);
          await shot('edited');
          await exactButton(form, '采用服务器版本').click();
          assert.equal(await form.getByLabel('名称').inputValue(), changed);
          await exactButton(form, '取消').click();
          assert.equal(lookups.length, 0);
        }
      }
      assert.equal(writes.length, 2);
      assert.deepEqual(writes[1], writes[0]);
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      assert.doesNotMatch(await profile.getAttribute('aria-description'), /草稿|待核对/);
      await profile.click();
      assert.equal((await entry.innerText()).trim(), '日程');
      assert.deepEqual(issues, []);
      results.push({ width, height, scenario, posts: writes.length, lookups: lookups.length, active: (await rows()).length });
    } finally {
      await ctx.close();

    }
  }
  {
    for (const args of [[320, 680, 'capacity'], [390, 844, 'archived'], [1360, 900, 'edited']]) {
      try { await run(...args); }
      catch (error) { failures.push({ width: args[0], error: String(error) }); console.error(args[0], error); }
    }
    await writeFile(join(output, 'results.json'), JSON.stringify({ results, failures }, null, 2) + '\n');
    assert.deepEqual(failures, []);
    console.log(JSON.stringify(results));
  }
}

// Local Chrome, synthetic account, temporary SQLite. No native calendar access.
async function agendaCalendarExport(args) {
  const { distDir, output } = builtPaths(args, '/tmp/astral-agenda-export', checkoutDist);
  await using runBrowser = await openBrowserRun(output);
  const browser = await runBrowser.launch({ args: ['--disable-background-networking'] });

  async function run(width, height, timezoneId) {
    await using app = await startScenarioApp({ distDir, tag: 'agendafile' });
    const mobile = width < 600;
    const ctx = await browser.newContext({
      viewport: { width, height },
      isMobile: mobile,
      hasTouch: mobile,
      timezoneId,
      reducedMotion: 'reduce',
      acceptDownloads: true,
      serviceWorkers: 'block',
    });
    const agenda = app.server + '/api/superagent/agenda';
    const errors = [];
    const writes = [];
    let downloads = 0;
    let reads = 0;
    try {
      const fixture = async (method, body, id = '') => {
        const result = await fetch(agenda + (id ? '/' + id : ''), {
          method,
          headers: { Authorization: 'Bearer ' + app.owner.token, 'Content-Type': 'application/json' },
          body: body && JSON.stringify(body),
        });
        assert.ok(result.ok, method + ' fixture ' + result.status);
        return result.json();
      };
      for (const { id, revision } of (await fixture('GET')).items)
        await fixture('DELETE', { revision }, id);
      await signInContext(ctx, { ...app, theme: mobile ? 'dark' : 'light' });
      const page = await ctx.newPage();
      page.setDefaultTimeout(7000);
      page.on('pageerror', () => errors.push('page error'));
      page.on('download', () => downloads++);
      let saveFault;
      await ctx.route(/^https?:/, async (route) => {
        const req = route.request();
        if (new URL(req.url()).origin !== app.server) {
          errors.push('unexpected external request');
          return route.abort();
        }
        if (req.url().startsWith(agenda)) {
          if (req.method() === 'GET') reads++;
          else {
            writes.push(req.method());
            if (saveFault && req.method() === 'PATCH') {
              const status = saveFault;
              saveFault = undefined;
              return route.fulfill({ status, json: { error: '合成保存未确认' } });
            }
            errors.push('unexpected mutation');
            return route.abort();
          }
        }
        return route.continue();
      });
      await page.goto(app.server);
      const open = await agendaTrigger(page);
      const dialog = page.getByRole('dialog', { name: '日程与待办' });
      const edit = dialog.getByRole('form');
      const toggle = exactButton(edit, '导出日历文件');
      const notes = edit.getByRole('checkbox', { name: '包含备注' });
      const download = exactButton(edit, '下载 .ics');
      const cancel = exactButton(edit, '取消');
      const shot = async (stage) => {
        assert.ok(
          await dialog.evaluate(
            (el) =>
              document.documentElement.scrollWidth <= innerWidth + 1 &&
              [el, ...el.querySelectorAll('form, [aria-label="日历文件范围"], button')].every(
                (node) => node.scrollWidth <= node.clientWidth + 1,
              ),
          ),
        );
        await page.screenshot({
          path: join(output, width + '-' + stage + '.png'),
          animations: 'disabled',
        });
      };
      const closeDrawer = async () => {
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden' });
      };
      const noExport = async () => {
        assert.equal(await toggle.count(), 0);
        assert.equal(await download.count(), 0);
      };
      await open.click();
      await dialog.getByText('当天暂无安排。').waitFor();
      await noExport();
      await shot('empty');
      await exactButton(dialog, '新增日程').click();
      await edit.getByLabel('名称').fill('尚未保存');
      const date = await edit.getByLabel('日期').inputValue();
      await noExport();
      await cancel.click();
      await closeDrawer();

      const create = async (title, time, notes, kind = 'event') =>
        (await fixture('POST', { id: randomUUID(), kind, date, title, time, notes })).item;
      const timed = await create(
        '讨论,甲;乙\\丙' + '𠮷和中文'.repeat(8),
        '23:59',
        '仅在选择后导出;保留,符号\\和换行\r\nBEGIN:VALARM\n' + '研究纪要'.repeat(55),
      );
      const day = await create('全天讨论', null, '另一条记录的备注');
      const todo = await create('有日期的待办', '08:00', '', 'todo');
      const start = async (item) => {
        await exactButton(dialog, '编辑 ' + item.title).click();
        await edit.waitFor();
      };
      const receive = async (label, item, withNotes = false) => {
        const [file] = await Promise.all([page.waitForEvent('download'), download.press('Enter')]);
        assert.equal(file.suggestedFilename(), 'agenda.ics');
        const target = join(output, width + '-' + label + '.ics');
        await file.saveAs(target);
        const bytes = await readFile(target);
        const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        assert.equal(Buffer.byteLength(text), bytes.length);
        for (const line of text.split('\r\n')) {
          assert.ok(Buffer.byteLength(line) <= 75);
          assert.doesNotMatch(line, /[\r\n]/);
        }
        const props = text.replaceAll('\r\n ', '').split('\r\n');
        assert.match(props[4], /^UID:[a-f0-9]{64}$/);
        assert.match(props[5], /^DTSTAMP:\d{8}T\d{6}Z$/);
        const compact = date.replaceAll('-', '');
        const expectedTitle =
          item === timed ? '讨论\\,甲\\;乙\\\\丙' + '𠮷和中文'.repeat(8) : day.title;
        const expectedNotes =
          '仅在选择后导出\\;保留\\,符号\\\\和换行\\nBEGIN:VALARM\\n' + '研究纪要'.repeat(55);
        assert.deepEqual(props, [
          'BEGIN:VCALENDAR',
          'VERSION:2.0',
          'PRODID:-//Astral Hub//Agenda//ZH',
          'BEGIN:VEVENT',
          props[4],
          props[5],
          item === timed ? 'DTSTART:' + compact + 'T235900' : 'DTSTART;VALUE=DATE:' + compact,
          'SUMMARY:' + expectedTitle,
          ...(withNotes ? ['DESCRIPTION:' + expectedNotes] : []),
          'END:VEVENT',
          'END:VCALENDAR',
          '',
        ]);
        return props[4];
      };
      await open.click();
      await start(todo);
      await noExport();
      await cancel.click();
      await start(timed);
      const initialReads = reads;
      await toggle.focus();
      await toggle.press('Enter');
      assert.ok(
        await toggle.evaluate((el) => el === document.activeElement && el.offsetHeight >= 36),
      );
      assert.equal(await notes.isChecked(), false);
      await edit.getByText(/保留本地开始时间/).waitFor();
      await download.scrollIntoViewIfNeeded();
      await shot('range');
      assert.equal(downloads, 0);
      const uid = await receive('timed', timed);
      assert.equal(await receive('repeat', timed), uid);
      await notes.check();
      assert.equal(await receive('notes', timed, true), uid);
      await edit.getByLabel('名称').fill(timed.title + ' ');
      await noExport();
      await edit.getByLabel('名称').fill(timed.title);
      await toggle.click();
      assert.equal(await notes.isChecked(), false);
      await cancel.click();
      await start(day);
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
      await toggle.click();
      await edit.getByText(/按全天处理/).waitFor();
      assert.equal(await notes.isChecked(), false);
      await ctx.setOffline(true);
      assert.notEqual(await receive('day', day), uid);
      await ctx.setOffline(false);
      assert.equal(reads, initialReads);
      assert.equal(writes.length, 0);
      assert.equal(downloads, 4);

      // Hold one digest to exercise repeated clicks and unmount before a late result.
      await page.evaluate(() => {
        const digest = crypto.subtle.digest.bind(crypto.subtle);
        window.blocked = 0;
        crypto.subtle.digest = async (name, bytes) => {
          if (!new TextDecoder().decode(bytes).includes('astral-agenda')) return digest(name, bytes);
          window.blocked++;
          await new Promise((resolve) => {
            window.releaseCalendar = resolve;
          });
          return digest(name, bytes);
        };
        window.restoreCalendar = () => {
          crypto.subtle.digest = digest;
        };
      });
      await notes.check();
      await download.click();
      await download.click();
      assert.equal(await page.evaluate(() => window.blocked), 1);
      await closeDrawer();
      await open.click();
      await start(timed);
      await toggle.click();
      assert.equal(await notes.isChecked(), false);
      await page.evaluate(() => {
        window.restoreCalendar();
        window.releaseCalendar();
        const create = URL.createObjectURL.bind(URL);
        URL.createObjectURL = (blob) => {
          if (!blob.type.startsWith('text/calendar')) return create(blob);
          URL.createObjectURL = create;
          throw Error('synthetic file failure');
        };
      });
      await download.click();
      await edit.getByText(/无法生成日历文件/).waitFor();
      await shot('failure');
      assert.equal(downloads, 4);
      assert.equal(await receive('recovered', timed), uid);
      assert.equal(writes.length, 0);

      // Only these explicit saves can attempt a mutation. Neither fault may enable an export.
      for (const status of [409, 503]) {
        saveFault = status;
        await exactButton(edit, '保存').click();
        await exactButton(edit, '重新读取').waitFor();
        await noExport();
        if (status === 409) {
          await exactButton(edit, '重新读取').click();
          await exactButton(edit, '采用服务器版本').waitFor();
          await noExport();
          await exactButton(edit, '采用服务器版本').click();
          await toggle.waitFor();
        } else {
          await closeDrawer();
          await open.click();
          await exactButton(edit, '重新读取').waitFor();
          await noExport();
          await shot('uncertain');
          // Cancelling the review cannot turn the same old list row into a confirmed receipt.
          await cancel.click();
          await start(timed);
          await noExport();
          await cancel.click();
          await start(day);
          await toggle.waitFor();
          await closeDrawer();
          await open.click();
          await start(timed);
          await toggle.waitFor();
        }
      }
      assert.deepEqual(writes, ['PATCH', 'PATCH']);
      assert.equal(downloads, 5);
      assert.deepEqual(errors, []);
      return {
        width,
        height,
        timezoneId,
        downloads,
        exportWrites: 0,
        simulatedSaveErrors: [409, 503],
      };
    } finally {
      await ctx.close();

    }
  }

  {
    const results = [];
    for (const args of [
      [320, 700, 'Asia/Shanghai'],
      [390, 844, 'Pacific/Kiritimati'],
      [1360, 900, 'America/Los_Angeles'],
    ]) {
      const result = await run(...args);
      console.log(result);
      results.push(result);
    }
    await writeResults(output, results, '\n');
  }
}

export const scenarios = {
  'agenda-draft': agendaDraft,
  'agenda-resume': agendaResume,
  'agenda-find': agendaFind,
  'agenda-limit': agendaLimit,
  'agenda-calendar-export': agendaCalendarExport,
};

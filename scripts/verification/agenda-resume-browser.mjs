// Run after npm run build. Synthetic account, real loopback API and SQLite, no external services.
import assert from 'node:assert/strict';
import { openAgendaGroup } from './pa-agenda-entry.mjs';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const distDir = resolve(process.argv[2] || join(repoRoot, 'dist'));
const output = resolve(process.argv[3] || '/tmp/astral-agenda-resumes');
await mkdir(output, { recursive: true });
const chromium = await loadChromium();
const browser = await chromium.launch({ executablePath: chromePath });
const results = [];
const failures = [];
const path = '/api/superagent/agenda';

async function run(width, height) {
  const app = await startOfflineApp({ repoRoot, distDir, tag: 'agenda-resume' });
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
    const button = (root, name) => root.getByRole('button', { name, exact: true });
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
    const exportFile = button(form, '导出日历文件');
    const recheck = button(form, '重新读取');
    const adopt = button(form, '采用服务器版本');
    const close = async () => {
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
    };
    const viaB = async () => {
      await close();
      await openItem(b);
      assert.equal(await notes.inputValue(), b.notes);
      await button(form, '取消').click();
      await form.waitFor({ state: 'hidden' });
    };
    const row = button(dialog, '编辑 日程甲');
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
          button(form, '保存').click(),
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
      await button(form, '下载 .ics').click();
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
    await app.close();
  }
}
try {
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
} finally {
  await browser.close();
}

// npm run build && node scripts/verification/agenda-calendar-export-browser.mjs dist <output-dir>
// Local Chrome, synthetic account, temporary SQLite. No native calendar access.
import assert from 'node:assert/strict';
import { agendaTrigger } from './pa-agenda-entry.mjs';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const distDir = resolve(process.argv[2] || join(repoRoot, 'dist'));
const output = resolve(process.argv[3] || '/tmp/astral-agenda-export');
await mkdir(output, { recursive: true });
const button = (root, name) => root.getByRole('button', { name, exact: true });
const browser = await (
  await loadChromium()
).launch({ executablePath: chromePath, args: ['--disable-background-networking'] });

async function run(width, height, timezoneId) {
  const app = await startOfflineApp({ repoRoot, distDir, tag: 'agendafile' });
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
    const toggle = button(edit, '导出日历文件');
    const notes = edit.getByRole('checkbox', { name: '包含备注' });
    const download = button(edit, '下载 .ics');
    const cancel = button(edit, '取消');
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
    await button(dialog, '新增日程').click();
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
      await button(dialog, '编辑 ' + item.title).click();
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
      await button(edit, '保存').click();
      await button(edit, '重新读取').waitFor();
      await noExport();
      if (status === 409) {
        await button(edit, '重新读取').click();
        await button(edit, '采用服务器版本').waitFor();
        await noExport();
        await button(edit, '采用服务器版本').click();
        await toggle.waitFor();
      } else {
        await closeDrawer();
        await open.click();
        await button(edit, '重新读取').waitFor();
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
    await app.close();
  }
}

try {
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
  await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2) + '\n');
} finally {
  await browser.close();
}

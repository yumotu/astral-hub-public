// Run with ASTRAL_PLAYWRIGHT_MODULE set, from the repository root.
// node scripts/verification/capture-inbox-filter-browser.mjs [output-directory]
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'vite';
import { createCaptureInbox } from '../../shared/capture-inbox.mjs';
import { chromePath, loadChromium } from './offline-app.mjs';

const output = resolve(process.argv[2] || resolve(tmpdir(), 'astral-capture-inbox-filter'));
await mkdir(output, { recursive: true });
const server = 'https://demo.astral.invalid';
const long = '长文开头\n' + '中文记录'.repeat(1050) + 'https://example.invalid/' + 'A'.repeat(500) + '尾标';
const agendaText = '提醒原文\r\n  https://example.invalid/time  ';
const projectText = '会议原文 · ＡＢＣ\nhttps://example.invalid/Release?x=2';
const results = [];

async function seed(owner) {
  const data = new Map();
  const inbox = createCaptureInbox({
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
  }, server, owner);
  const save = (text, source = 'share') =>
    inbox.save({ id: randomUUID(), text, source, truncated: false });
  if (owner === 'demo-b') {
    await save('第二个账号独有');
  } else {
    for (let i = 0; i < 18; i++) await save('背景记录 ' + i);
    await save(long, 'link');
    const done = await save('已归档的资料');
    await inbox.prepare(done.id, { kind: 'project', title: '验收文档', projectId: 'demo-project' });
    await inbox.complete(done.id, 'demo-receipt');
    const pending = await save('回执未知的资料');
    await inbox.prepare(pending.id, { kind: 'agenda', title: '核对发票', date: '2099-12-09', time: '11:00' });
    await save('准备移除的划词', 'selection');
    await save(agendaText);
    await save(projectText);
  }
  return { key: inbox.key, value: data.get(inbox.key) };
}

async function run(browser, url, width, height) {
  const context = await browser.newContext({
    viewport: { width, height }, locale: 'zh-CN', reducedMotion: 'reduce',
  });
  const errors = [];
  await context.route('**/*', (route) => {
    const dest = new URL(route.request().url());
    if (dest.origin === new URL(url).origin) return route.continue();
    errors.push(dest.origin);
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  page.on('pageerror', (err) => errors.push(err.message));
  await page.addInitScript((theme) => {
    localStorage.setItem('astral.appearance', theme);
    localStorage.setItem('astral.appearanceMode', theme);
  }, width === 320 ? 'dark' : 'light');
  const a = await seed('demo-a');
  const b = await seed('demo-b');
  const button = (root, name) => root.getByRole('button', { name, exact: true });
  const open = () => button(page, '待整理').click();
  const box = page.getByRole('dialog', { name: '待整理' });
  const click = (name) => button(box, name).click();
  const close = () => click('关闭待整理');
  const search = box.getByRole('searchbox', { name: '搜索已保存的内容' });
  const rows = box.locator('article');
  const item = (text) => rows.filter({ hasText: text });
  const requests = () => page.evaluate(() => window.captureDemoRequests);
  const writes = async () => (await requests()).filter((r) => r.body);
  const stored = () => page.evaluate((key) => localStorage.getItem(key), a.key);
  const install = (record) => page.evaluate(({ key, value }) => {
    localStorage.setItem(key, value);
    window.dispatchEvent(new StorageEvent('storage', { key, newValue: value }));
  }, record);
  const save = async (label) => {
    const overflow = await box.evaluate((dialog) => {
      const elements = [document.documentElement, dialog, ...dialog.querySelectorAll(
        'article, section, form, header, .capture-inbox-filters, .capture-inbox-actions, .capture-inbox-text',
      )];
      return elements.filter((node) => node.scrollWidth > node.clientWidth + 1)
        .map((node) => [node.className, node.clientWidth, node.scrollWidth]);
    });
    assert.deepEqual(overflow, [], label + ' has horizontal overflow');
    await page.screenshot({ path: resolve(output, label + '-' + width + '.png') });
  };

  try {
    await page.goto(url);
    await open();
    await box.getByText(/本机暂无待整理内容/).waitFor();
    assert.equal(await search.count(), 0);
    await save('empty');
    await install({ key: a.key, value: '{invalid' });
    await box.getByRole('alert').filter({ hasText: '无法读取' }).waitFor();
    assert.equal(await stored(), '{invalid');
    await save('storage-error');
    await install(a);
    await install(b);
    await search.waitFor();
    assert.equal(await rows.count(), 24);
    await save('all');
    const initialY = (await search.boundingBox()).y;
    await search.fill('abc  Release?x=2');
    await search.press('Enter');
    assert.equal(await rows.count(), 1);
    await item('会议原文').waitFor();
    await click('已完成');
    await box.getByText(/没有匹配的记录/).waitFor();
    await save('no-match');
    assert.equal((await search.boundingBox()).y, initialY, 'search position should stay stable');
    await click('清除搜索');
    assert.equal(await rows.count(), 1);
    await search.fill('验收文档');
    await item('已归档的资料').waitFor();
    await search.press('Escape');
    assert.equal(await search.inputValue(), '');
    assert.equal(await button(box, '已完成').getAttribute('aria-pressed'), 'true');
    await click('待核对');
    await search.fill('核对发票');
    await item('回执未知的资料').getByRole('button', { name: '重试原请求' }).waitFor();
    assert.equal(await rows.count(), 1);
    await button(box, '返回全部').press('Enter');
    assert.equal(await rows.count(), 24);
    assert.equal(await search.inputValue(), '');
    await search.fill('长文 尾标');
    assert.equal(await rows.count(), 1);
    assert(await button(item('长文开头'), '写入项目').isDisabled());
    await save('long');
    assert.deepEqual(await requests(), []);
    assert.equal(await stored(), a.value);

    // Simulate a new system delivery while the native dialog is already open.
    await search.fill('无结果的关键词');
    await click('已完成');
    await page.getByText('模拟系统分享', { exact: true }).dispatchEvent('click');
    await box.getByRole('region', { name: '刚带入的内容' }).waitFor();
    await click('待保存 1');
    await save('incoming');
    assert.equal(await stored(), a.value);
    await click('保存到待整理');
    await box.getByText('已保存到本机待整理。').waitFor();
    await item('整理会议记录').waitFor();
    assert.equal(await rows.count(), 1);
    assert.equal((await writes()).length, 0);
    await click('返回全部');
    assert.equal(await rows.count(), 25);

    const project = item('会议原文');
    const removing = item('准备移除的划词');
    await button(project, '写入项目').click();
    await project.getByLabel('目标项目').selectOption('demo-project');
    await project.getByLabel('标题').fill('手改的项目标题');
    await page.keyboard.press('Escape');
    await box.waitFor({ state: 'hidden' });
    await page.getByLabel('模拟接口').selectOption('reordered');
    await open();
    await button(removing, '转成提醒').click();
    await button(project, '写入项目').click();
    assert.equal(await project.getByLabel('目标项目').inputValue(), 'demo-project');
    assert.equal(await project.getByLabel('目标项目').locator('option').nth(1).getAttribute('value'), 'other-project');
    assert.equal(await project.getByLabel('标题').inputValue(), '手改的项目标题');
    await close();
    await page.getByLabel('模拟接口').selectOption('withdrawn');
    await open();
    assert.equal(await project.getByLabel('目标项目').inputValue(), '', 'reopening must revalidate an old selection');
    await project.getByText(/原项目已不可用/).waitFor();
    await button(removing, '转成提醒').click();
    await button(project, '写入项目').click();
    const destination = project.getByLabel('目标项目');
    assert.equal(await destination.inputValue(), '', 'a missing destination must never silently switch to the first project');
    assert.equal(await destination.evaluate((select) => select.checkValidity()), false);
    await project.getByText(/原项目已不可用/).waitFor();
    assert.ok(await button(project, '确认写入项目').isDisabled());
    await save('withdrawn');
    // The submit handler must independently check that the current choice was explicit.
    await destination.evaluate((select) => {
      select.value = 'other-project';
      select.form.requestSubmit();
    });
    await box.getByText(/请重新选择目标项目/).waitFor();
    assert.equal((await writes()).length, 0);
    await destination.selectOption('other-project');
    assert.equal(await project.getByText(/原项目已不可用/).count(), 0);
    await button(removing, '从本机移除').click();
    await search.fill('无结果的关键词');
    await click('待核对');
    assert.equal(await rows.count(), 2);
    assert.equal(await project.getByLabel('标题').inputValue(), '手改的项目标题');
    assert.equal(await project.getByLabel('目标项目').inputValue(), 'other-project');
    await button(removing, '确认移除').waitFor();
    await click('查看保留项 (2)');
    assert(await project.evaluate((node) => document.activeElement === node));
    await save('editing');
    await button(removing, '取消移除').click();
    assert.equal(await rows.count(), 1);
    assert.equal((await writes()).length, 0);
    await button(project, '确认写入项目').click();
    await project.getByText('已写入项目', { exact: true }).waitFor();
    assert.equal((await writes()).length, 1);
    assert.equal((await writes())[0].body.title, '手改的项目标题');
    assert.equal((await writes())[0].body.projectId, 'other-project');
    assert.equal((await writes())[0].body.text, projectText);
    await save('result');
    await click('返回全部');
    await search.fill('手改的项目标题');
    assert.equal(await rows.count(), 1);
    await close();

    await page.getByLabel('模拟接口').selectOption('fail');
    await open();
    assert.equal(await search.inputValue(), '');
    await click('未处理');
    const reminder = item('提醒原文');
    await button(reminder, '转成提醒').click();
    await reminder.getByLabel('标题').fill('下午开会');
    await reminder.getByLabel('日期').fill('2099-12-09');
    await reminder.getByLabel('时间').fill('14:25');
    await click('已完成');
    await search.fill('完全不相干');
    assert.equal(await reminder.getByLabel('日期').inputValue(), '2099-12-09');
    assert.equal(await reminder.getByLabel('时间').inputValue(), '14:25');
    assert.equal(await reminder.getByLabel('标题').inputValue(), '下午开会');
    assert.equal((await writes()).length, 1);
    const beforeDraft = await stored();
    await close();
    await open();
    assert.equal(await reminder.getByLabel('日期').inputValue(), '2099-12-09');
    assert.equal(await reminder.getByLabel('时间').inputValue(), '14:25');
    await button(removing, '转成提醒').click();
    await removing.getByLabel('标题').fill('另一条的暂存');
    await button(reminder, '转成提醒').click();
    assert.equal(await reminder.getByLabel('标题').inputValue(), '下午开会');
    await page.evaluate(async () => (await import('/src/back-navigation.ts')).backLayers.handle());
    await box.waitFor({ state: 'hidden' });
    await open();
    await context.setOffline(true);
    await box.getByText('当前离线，可继续保存到本机。').waitFor();
    await button(reminder, '确认创建提醒').click();
    await box.getByText(/未提交.*联网/).waitFor();
    assert.equal((await writes()).length, 1);
    assert.equal(await stored(), beforeDraft);
    assert.equal(await reminder.getByLabel('时间').inputValue(), '14:25');
    await reminder.getByLabel('时间').fill('14:26');
    await save('offline-edit');
    await context.setOffline(false);
    await reminder.getByLabel('时间').fill('14:25');
    await button(reminder, '确认创建提醒').click();
    await box.getByText(/模拟回执丢失/).waitFor();
    await button(reminder, '重试原请求').waitFor();
    await context.setOffline(true);
    await button(reminder, '重试原请求').click();
    await box.getByText(/联网后可重试原请求/).waitFor();
    assert.equal((await writes()).length, 2);
    assert.equal(await button(reminder, '转成提醒').count(), 0);
    await context.setOffline(false);
    assert.equal(await button(reminder, '从本机移除').count(), 0);
    await save('lost');
    const operation = (await writes())[1];
    assert.equal(operation.body.notes, agendaText);
    assert.equal(operation.body.time, '14:25');
    await click('待核对');
    await search.fill('下午开会');
    assert.equal(await rows.count(), 1);
    assert.equal((await writes()).length, 2);
    // An unrelated editor must survive both a filter change and the retry settling.
    await click('返回全部');
    await button(removing, '转成提醒').click();
    assert.equal(await removing.getByLabel('标题').inputValue(), '另一条的暂存');
    await removing.getByLabel('标题').fill('暂未提交的提醒');
    await click('待核对');
    await search.fill('下午开会');
    assert.equal(await rows.count(), 2);
    // Delay preparation inside the synthetic account's real Web Lock.
    await page.evaluate((key) => new Promise((ready) => {
      navigator.locks.request(key, () => new Promise((release) => {
        window.releaseTestLock = release;
        ready();
      }));
    }), a.key);
    await button(reminder, '重试原请求').click();
    await button(reminder, '提交中…').waitFor();
    await search.fill('已切换关键词');
    assert.equal(await rows.count(), 2);
    assert.equal((await writes()).length, 2);
    assert(await button(reminder, '提交中…').isDisabled());
    await page.evaluate(() => window.releaseTestLock());
    await reminder.getByText('已创建日程提醒', { exact: true }).waitFor();
    assert.equal(await removing.getByLabel('标题').inputValue(), '暂未提交的提醒');
    await button(removing, '取消').click();
    assert.equal((await writes()).length, 3);
    assert.deepEqual((await writes())[2], operation);
    await save('replayed');
    await search.fill('不应保存的检索词');
    await close();
    await button(page, '切换演示账号').click();
    await open();
    await item('第二个账号独有').waitFor();
    assert.equal(await rows.count(), 1);
    assert.equal(await search.inputValue(), '');
    assert.equal(await button(box, '全部').getAttribute('aria-pressed'), 'true');
    await save('other');
    await close();
    await button(page, '切换演示账号').click();
    await open();
    assert.equal(await rows.count(), 25);
    await search.fill('准备移除的划词');
    await button(removing, '从本机移除').click();
    await click('已完成');
    await button(removing, '确认移除').click();
    await removing.waitFor({ state: 'detached' });
    await click('返回全部');
    assert.equal(await rows.count(), 24);
    assert.equal((await writes()).length, 3);
    assert.deepEqual((await requests()).map(({ path, body }) => (body ? 'POST ' : 'GET ') + path), [
      // Initially, twice on reopen, twice on editing the project again.
      ...Array(5).fill('GET /assistant/project-progress'),
      'POST /assistant/project-progress/captures',
      'POST /superagent/agenda',
      'POST /superagent/agenda',
    ]);
    assert.equal(await page.evaluate(() =>
      [localStorage, sessionStorage].some((s) => JSON.stringify(s).includes('不应保存的检索词'))), false);
    assert.deepEqual(errors, []);
    results.push({ width, height, saved: await rows.count(), directoryReads: 5,
      automaticProjectWrites: 0, explicitPosts: 3, errors });
    console.log('PASS', width, height);
  } catch (error) {
    await page.screenshot({ path: resolve(output, 'failure-' + width + '.png') }).catch(() => {});
    console.error(width, errors);
    throw error;
  } finally {
    await context.close();
  }
}

const vite = await createServer({
  configFile: false,
  root: 'web',
  server: { host: '127.0.0.1', port: 0, fs: { allow: [resolve()] } },
});
let browser;
try {
  await vite.listen();
  const url = vite.resolvedUrls.local[0] + 'capture-inbox-demo.html';
  const chromium = await loadChromium();
  browser = await chromium.launch({ executablePath: chromePath, headless: true });
  for (const [width, height] of [[320, 568], [390, 844], [1360, 900]]) {
    await run(browser, url, width, height);
  }
  await writeFile(resolve(output, 'results.json'), JSON.stringify(results, null, 2));
} finally {
  await browser?.close();
  await vite.close();
}

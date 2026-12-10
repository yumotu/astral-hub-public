import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createServer } from 'vite';
import { chromePath, loadChromium } from './offline-app.mjs';

const out = resolve(process.argv[2] || '/tmp/astral-capture-inbox-demo');
await mkdir(out, { recursive: true });
const vite = await createServer({
  configFile: false,
  root: 'web',
  server: { host: '127.0.0.1', port: 0, fs: { allow: [resolve()] } },
});
let browser;
try {
  await vite.listen();
  const location = vite.resolvedUrls.local[0] + 'capture-inbox-demo.html';
  const chromium = await loadChromium();
  browser = await chromium.launch({ executablePath: chromePath, headless: true });
  const context = await browser.newContext({ viewport: { width: 320, height: 760 } });
  const page = await context.newPage();
  const outside = [];
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (request) => {
    if (!request.url().startsWith('http://127.0.0.1:')) outside.push(request.url());
  });
  await page.goto(location);
  const opener = page.getByRole('button', { name: '待整理', exact: true });
  const box = page.getByRole('dialog', { name: '待整理' });
  const close = () => box.getByRole('button', { name: '关闭待整理' }).click();
  const share = () => page.getByRole('button', { name: '模拟系统分享' }).click();
  const save = () => box.getByRole('button', { name: '保存到待整理' }).click();
  const toggle = () => page.getByRole('button', { name: '切换演示账号' }).click();
  const mode = (value) => page.getByLabel('模拟接口').selectOption(value);
  const requests = () =>
    page.evaluate(() => window.captureDemoRequests.filter((item) => item.body));
  await opener.click();
  await box.getByText('本机暂无待整理内容。', { exact: false }).waitFor();
  await page.screenshot({ path: resolve(out, 'empty-320.png') });
  await close();

  await share();
  await opener.click();
  await context.setOffline(true);
  await box.getByText('当前离线，可继续保存到本机。').waitFor();
  await save();
  await box.getByText('已保存到本机待整理。').waitFor();
  assert.equal(await box.locator('article').count(), 1);
  assert.equal((await requests()).length, 0);
  await context.setOffline(false);
  await close();
  await share();
  await opener.click();
  await save();
  assert.equal(await box.locator('article').count(), 1, 'same delivery ID stays one record');
  await close();
  await page.getByRole('button', { name: '再次独立分享' }).click();
  await opener.click();
  await save();
  await box.locator('article').nth(1).waitFor();
  assert.equal(
    await box.locator('article').count(),
    2,
    'same text in separate deliveries stays separate',
  );
  await close();
  await toggle();
  await opener.click();
  assert.equal(await box.locator('article').count(), 0);
  await close();
  await toggle();

  await mode('empty');
  await opener.click();
  let item = box.locator('article').first();
  await item.getByRole('button', { name: '写入项目', exact: true }).click();
  await item.getByText('当前账号暂无可选项目。').waitFor();
  assert.equal(await item.getByRole('button', { name: '确认写入项目' }).isDisabled(), true);
  await close();
  await mode('normal');
  await opener.click();
  await item.getByRole('button', { name: '写入项目', exact: true }).click();
  await item.getByLabel('目标项目').selectOption('demo-project');
  assert.equal((await requests()).length, 0);
  await item.getByRole('button', { name: '确认写入项目' }).click();
  await item.getByText('已完成', { exact: false }).first().waitFor();
  const [project] = await requests();
  assert.equal(project.path, '/assistant/project-progress/captures');
  assert.equal(project.body.text, '  https://example.invalid/meeting\r\n整理会议记录。  ');
  assert.equal(project.body.projectId, 'demo-project');
  await page.screenshot({ path: resolve(out, 'project-320.png') });
  await close();

  await mode('fail');
  await opener.click();
  item = box.locator('article').nth(1);
  await item.getByRole('button', { name: '转成提醒' }).click();
  await item.getByLabel('日期').fill('2099-12-09');
  await item.getByLabel('时间').fill('18:35');
  await item.getByRole('button', { name: '确认创建提醒' }).click();
  await box.getByText('模拟回执丢失', { exact: false }).waitFor();
  const agenda = (await requests()).at(-1);
  assert.equal(agenda.path, '/superagent/agenda');
  await page.screenshot({ path: resolve(out, 'retry-320.png') });
  await page.reload();
  await opener.click();
  item = box.locator('article').nth(1);
  await item.getByRole('button', { name: '重试原请求' }).click();
  await item.getByText('已创建日程提醒').waitFor();
  assert.deepEqual(
    (await requests()).at(-1),
    agenda,
    'retry after reload sends the exact stored payload',
  );
  await close();

  await page.getByRole('button', { name: '分享长文本' }).click();
  await opener.click();
  await save();
  await box
    .getByText('项目条目最多 4000 字符，日程备注最多 2000 字符。', { exact: false })
    .waitFor();
  const oversized = box.locator('article').first();
  assert.equal(await oversized.getByRole('button', { name: '写入项目' }).isDisabled(), true);
  assert.equal(await oversized.getByRole('button', { name: '转成提醒' }).isDisabled(), true);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  assert.deepEqual(outside, []);
  assert.deepEqual(errors, []);
  await page.screenshot({ path: resolve(out, 'oversize-320.png') });
  console.log(
    '通过 Mock Demo：空态、离线、事件重放、独立同文分享、账号切换、项目确认、日程失败重试、超限。',
  );
} finally {
  await browser?.close();
  await vite.close();
}

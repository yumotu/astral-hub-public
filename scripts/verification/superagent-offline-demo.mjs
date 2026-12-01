import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
const { chromium } = await import(process.env.ASTRAL_PLAYWRIGHT_MODULE || 'playwright-core');
const output = resolve(process.argv[2] || '/tmp/astral-superagent-demo');
await mkdir(output, { recursive: true });
const browser = await chromium.launch({
  executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true,
});
const results = [];
try {
  for (const width of [1360, 375, 320])
    for (const theme of ['light', 'dark']) {
      const context = await browser.newContext({
        viewport: { width, height: 900 },
        colorScheme: theme,
        timezoneId: 'Asia/Shanghai',
        offline: true,
      });
      const page = await context.newPage();
      page.setDefaultTimeout(18000);
      const errors = [],
        network = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('request', (r) => {
        if (/^https?:/.test(r.url())) network.push(r.url());
      });
      await page.goto(
        pathToFileURL(
          join(
            output,
            width === 1360 ? 'superagent-cycles-desktop.html' : 'superagent-cycles-mobile.html',
          ),
        ).href +
          '?theme=' +
          theme,
      );
      const frame =
        width === 1360 ? page : await (await page.waitForSelector('iframe')).contentFrame();
      assert.ok(frame);
      await frame.getByRole('navigation', { name: '演示导航' }).waitFor();
      assert.equal(await frame.evaluate(() => document.documentElement.dataset.theme), theme);
      if (width !== 1360) {
        await page.waitForFunction(
          (theme) => document.documentElement.dataset.theme === theme,
          theme,
        );
      }
      await frame.getByRole('button', { name: '周期计划', exact: true }).click();
      await frame.getByRole('tab', { name: '周期', exact: true }).click();
      const panel = frame.getByRole('region', { name: '周期计划管理' });
      assert.equal(await panel.locator('.sa-cycle').count(), 5);
      const lease = panel
        .locator('.sa-cycle')
        .filter({ has: frame.getByText('每周研究归档', { exact: true }) });
      const leaseText = await lease.locator('.sa-cycle-permission').innerText();
      await lease.getByRole('button', { name: '暂停', exact: true }).click();
      await lease.getByRole('button', { name: '恢复', exact: true }).click();
      assert.equal(await lease.locator('.sa-cycle-permission').innerText(), leaseText);
      assert.ok(await frame.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      assert.ok(await panel.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
      await frame.evaluate(() => {
        for (const e of document.querySelectorAll('.superagent-follow-panel,.sa-personal-content'))
          e.scrollTop = 0;
        window.scrollTo(0, 0);
      });
      await page.screenshot({ path: join(output, `cycles-${width}-${theme}.png`) });
      if (width === 1360 && theme === 'dark')
        await page.screenshot({ path: join(output, 'cycles-desktop-preview.png') });
      // Read-only computer runs must open a computer report, never a server/DPH one.
      const read = panel
        .locator('.sa-cycle')
        .filter({ has: frame.getByText('电脑只读巡检', { exact: true }) });
      await read.getByRole('button', { name: '立即运行', exact: true }).click();
      const report = panel.locator('.sa-cycle-report').filter({ hasText: '电脑只读巡检' }).first();
      await report.locator('summary').click();
      await report.getByRole('button', { name: '执行对话', exact: true }).click();
      await frame.getByRole('dialog', { name: '电脑执行记录', exact: true }).waitFor();
      await frame.getByRole('button', { name: '返回管家', exact: true }).click();
      const waiting = panel
        .locator('.sa-cycle-report')
        .filter({ hasText: '整理演示项目文档' })
        .first();
      await waiting.locator('summary').click();
      await waiting.getByRole('button', { name: '返回管家处理授权' }).click();
      const chat = frame.getByRole('textbox', { name: '和 SuperAgent 对话' });
      await chat.fill('授权两小时');
      await frame.getByRole('button', { name: '发送给 SuperAgent' }).click();
      await frame.getByRole('region', { name: '待授权的电脑操作' }).waitFor({ state: 'detached' });
      await frame.getByRole('button', { name: '周期计划', exact: true }).click();
      await frame.getByRole('tab', { name: '周期', exact: true }).click();
      const approved = frame
        .locator('.sa-cycle')
        .filter({ has: frame.getByText('整理演示项目文档', { exact: true }) });
      await approved.getByText(/后台授权至/).waitFor();
      // Background leases live on the plan, never on the composer's instant lease bar.
      assert.equal(
        await frame.getByRole('button', { name: '撤销当前授权', exact: true }).count(),
        0,
      );
      await approved.getByRole('button', { name: '撤销后台授权', exact: true }).click();
      const revokeConfirm = approved.getByRole('alert').filter({ hasText: '确认撤销后台授权' });
      await revokeConfirm.waitFor();
      await revokeConfirm.getByRole('button', { name: '取消', exact: true }).click();
      await approved.getByText(/后台授权至/).waitFor();
      await approved.getByRole('button', { name: '撤销后台授权', exact: true }).click();
      await approved
        .getByRole('alert')
        .getByRole('button', { name: '确认撤销', exact: true })
        .click();
      assert.equal(
        await approved.getByRole('button', { name: '撤销后台授权', exact: true }).count(),
        0,
      );
      await approved.getByText('本期触发后将向你申请独立后台授权').waitFor();
      await approved.getByRole('button', { name: '立即运行', exact: true }).click();
      const newWaiting = panel
        .locator('.sa-cycle-report')
        .filter({ hasText: '整理演示项目文档' })
        .first();
      await newWaiting.locator('summary').click();
      await newWaiting.getByRole('button', { name: '返回管家处理授权' }).waitFor();
      await frame.getByRole('button', { name: 'DPH 执行', exact: true }).click();
      const dialog = frame.getByRole('dialog', { name: 'DPH 执行对话', exact: true });
      await dialog
        .getByText(/CORAL-42/)
        .first()
        .waitFor();
      assert.ok(await dialog.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
      await page.screenshot({ path: join(output, `dph-execution-${width}-${theme}.png`) });
      await dialog.getByRole('button', { name: '返回管家', exact: true }).click();
      // Real form controls operate entirely offline.
      await panel.getByRole('button', { name: '日程与待办', exact: true }).click();
      await panel.getByRole('textbox', { name: '名称', exact: true }).fill('演示数据 · 新建计划');
      await panel.getByRole('button', { name: '保存计划', exact: true }).click();
      const created = panel
        .locator('.sa-cycle')
        .filter({ has: frame.getByText('演示数据 · 新建计划', { exact: true }) });
      await created.getByRole('button', { name: '删除', exact: true }).click();
      const deleteConfirm = created.getByRole('alert').filter({ hasText: '确认删除计划' });
      await deleteConfirm.waitFor();
      await deleteConfirm.getByRole('button', { name: '取消', exact: true }).click();
      assert.equal(await created.count(), 1);
      await created.getByRole('button', { name: '删除', exact: true }).click();
      await created
        .getByRole('alert')
        .getByRole('button', { name: '确认删除', exact: true })
        .click();
      assert.equal(await created.count(), 0);
      // The outer mobile chrome follows an in-frame user theme switch as well.
      await frame
        .getByRole('button', { name: theme === 'dark' ? '浅色' : '深色', exact: true })
        .click();
      const next = theme === 'dark' ? 'light' : 'dark';
      assert.equal(await frame.evaluate(() => document.documentElement.dataset.theme), next);
      if (width !== 1360)
        await page.waitForFunction(
          (theme) => document.documentElement.dataset.theme === theme,
          next,
        );
      assert.deepEqual(errors, []);
      assert.deepEqual(network, []);
      results.push({
        width,
        height: 900,
        theme,
        offline: true,
        checks: [
          '5 generated plans',
          'pause/resume keeps lease',
          'computer origin report',
          'waiting -> chat grant -> plan revoke (cancel/confirm) -> waiting',
          'background lease absent from instant lease bar',
          'DPH execution',
          'create + inline two-step delete',
          'no horizontal overflow',
          'outer/iframe theme sync',
        ],
        errors,
        networkRequests: network.length,
        screenshots: [`cycles-${width}-${theme}.png`, `dph-execution-${width}-${theme}.png`],
      });
      await context.close();
    }
  await writeFile(
    join(output, 'offline-demo-results.json'),
    JSON.stringify({ generatedAt: new Date().toISOString(), synthetic: true, results }, null, 2) +
      '\n',
  );
  console.log(JSON.stringify(results, null, 2));
} finally {
  await browser.close();
}

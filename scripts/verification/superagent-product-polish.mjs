// Fully offline UI acceptance. No local DPH configuration or model is opened.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
const { chromium } = await import(process.env.ASTRAL_PLAYWRIGHT_MODULE || 'playwright-core');
const output = resolve(process.argv[2] || '/tmp/astral-superagent-product-polish');
await mkdir(output, { recursive: true });
const browser = await chromium.launch({
  executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true,
});
const results = [];
async function noOverflow(frame) {
  return frame.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
}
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
      page.setDefaultTimeout(15000);
      const errors = [],
        requests = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('request', (r) => {
        if (/^https?:/.test(r.url())) requests.push(r.url());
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
      const input = frame.getByRole('textbox', { name: '和 SuperAgent 对话', exact: true });
      await input.waitFor();
      await page.waitForTimeout(400);
      assert.equal(await frame.evaluate(() => document.documentElement.dataset.theme), theme);
      assert.ok((await frame.locator('.superagent-chat-row.user').count()) >= 2);
      assert.ok((await frame.locator('.superagent-task-heading strong').count()) >= 2);
      assert.equal(
        await frame
          .locator('.superagent-chat-bubble p')
          .filter({ hasText: /^演示数据[：:]/ })
          .count(),
        0,
      );
      const text = await frame.locator('.superagent-conversation').innerText();
      assert.doesNotMatch(text, /subagent|Relay|演示数据[：:]/);
      await frame.getByRole('combobox', { name: '执行器', exact: true }).selectOption('Remote');
      const card = frame.locator('.superagent-computer-approval').first();
      const approval = frame.getByRole('region', { name: '待授权的电脑操作' });
      await card.waitFor();
      const layout = await frame.evaluate(() => {
        const rect = (selector) => {
          const e = document.querySelector(selector),
            r = e.getBoundingClientRect();
          return { x: r.x, y: r.y, width: r.width, height: r.height };
        };
        const hint = document.querySelector('.superagent-composer-hint');
        return {
          approval: rect('.superagent-computer-approvals'),
          compose: rect('.superagent-caretaker-compose'),
          duration: rect('.superagent-approval-actions select'),
          conversation: rect('.superagent-caretaker-messages'),
          card: rect('.superagent-computer-approval'),
          approvalOverflow: [
            ...document.querySelectorAll(
              '.superagent-computer-approval,.superagent-approval-actions',
            ),
          ].some((e) => e.scrollWidth > e.clientWidth + 1),
          hintDisplay: getComputedStyle(hint).display,
          // Seeded plan leases are background leases: no instant lease bar yet.
          lease: document.querySelector('.superagent-computer-leasebar')
            ? rect('.superagent-computer-leasebar')
            : null,
        };
      });
      assert.ok(
        Math.abs(layout.approval.x - layout.compose.x) <= 1 &&
          Math.abs(layout.approval.width - layout.compose.width) <= 1,
        'approval and composer must align',
      );
      assert.equal(layout.approvalOverflow, false);
      assert.ok(
        layout.duration.width <= 190 && layout.duration.width < layout.approval.width * 0.6,
      );
      assert.ok(layout.conversation.height >= 180, 'chat history must remain readable');
      if (width <= 420) {
        assert.equal(layout.hintDisplay, 'none');
        assert.ok(layout.card.height <= 180);
      }
      assert.ok(
        await card
          .getByRole('button', { name: '授权', exact: true })
          .evaluate((e) => getComputedStyle(e).backgroundColor !== 'rgba(0, 0, 0, 0)'),
      );
      assert.equal(layout.lease, null, 'background plan lease must not appear as an instant lease');
      await input.fill('修改演示工作项目的 README，加一行验收备注');
      await frame.getByRole('button', { name: '发送给 SuperAgent' }).click();
      const instantCard = frame
        .locator('.superagent-computer-approval')
        .filter({ hasText: '修改演示工作项目的 README' });
      await instantCard.waitFor();
      await instantCard.getByRole('combobox', { name: /授权时长/ }).selectOption('授权两小时');
      await instantCard.getByRole('button', { name: '授权', exact: true }).click();
      // The seeded background request is still pending, so the region stays mounted.
      await instantCard.waitFor({ state: 'detached' });
      const leasebar = frame.getByLabel('电脑授权状态');
      await leasebar.waitFor();
      const lease = await leasebar.evaluate((e) => {
        const label = e.querySelector('small').getBoundingClientRect(),
          button = e.querySelector('button').getBoundingClientRect();
        return {
          labelY: (label.top + label.bottom) / 2,
          buttonY: (button.top + button.bottom) / 2,
          height: e.getBoundingClientRect().height,
          overflow: e.scrollWidth > e.clientWidth,
        };
      });
      assert.ok(
        Math.abs(lease.labelY - lease.buttonY) <= 2 && !lease.overflow && lease.height <= 28,
      );
      assert.ok(await noOverflow(frame));
      await page.screenshot({
        animations: 'disabled',
        path: join(output, `product-chat-${width}-${theme}.png`),
      });
      await frame.getByRole('button', { name: '撤销当前授权', exact: true }).click();
      await frame.getByText('已撤销对应电脑授权。', { exact: true }).waitFor();
      assert.equal(await frame.getByLabel('电脑授权状态').count(), 0);
      await card.getByRole('button', { name: '暂不授权', exact: true }).click();
      assert.equal(await frame.locator('.superagent-computer-approval').count(), 0);
      await frame.getByText('已暂缓，等待你继续授权', { exact: true }).waitFor();
      assert.ok(
        (await frame.locator('.superagent-task-status').filter({ hasText: '待你确认' }).count()) >
          0,
      );
      await frame.getByRole('button', { name: '继续授权', exact: true }).click();
      await card.waitFor();
      // Native identifiers and raw technical fields are collapsed in the user view.
      await frame.getByRole('button', { name: 'DPH 执行', exact: true }).click();
      const dialog = frame.getByRole('dialog', { name: 'DPH 执行对话', exact: true });
      await dialog
        .getByRole('list', { name: '处理过程' })
        .getByText('查阅工作区资料', { exact: true })
        .waitFor();
      await dialog.getByText('1 轮 · 输入 910 / 输出 140 tokens', { exact: true }).waitFor();
      const main = await dialog
        .locator('header,.sa-dph-boundary,.sa-dph-message,.sa-dph-operations,.sa-dph-usage')
        .allInnerTexts();
      assert.doesNotMatch(
        main.join('\n'),
        /succeeded|completed|personal_workspace|inputTokens|outputTokens|turns/,
      );
      assert.equal(await dialog.locator('.sa-dph-technical code').first().isVisible(), false);
      const modal = await dialog.evaluate((e) => ({
        height: e.getBoundingClientRect().height,
        width: e.getBoundingClientRect().width,
        overflow: e.scrollWidth > e.clientWidth,
        transcriptHeight: e.querySelector('.sa-dph-transcript').clientHeight,
        transcriptScroll: e.querySelector('.sa-dph-transcript').scrollHeight,
      }));
      assert.ok(modal.height <= 900 * 0.82 + 1 && !modal.overflow);
      await page.screenshot({
        animations: 'disabled',
        path: join(output, `product-execution-${width}-${theme}.png`),
      });
      await dialog.locator('.sa-dph-technical>summary').click();
      assert.equal(await dialog.locator('.sa-dph-technical code').first().isVisible(), true);
      assert.ok(await dialog.evaluate((e) => e.scrollWidth <= e.clientWidth));
      await dialog.locator('.sa-dph-technical>summary').click();
      await dialog.getByRole('button', { name: '返回管家', exact: true }).click();
      await frame.getByRole('button', { name: '周期计划', exact: true }).click();
      await frame.getByRole('tab', { name: '周期', exact: true }).click();
      const panel = frame.getByRole('region', { name: '周期计划管理' });
      assert.equal(await panel.locator('.sa-cycle').count(), 5);
      const density = await panel.evaluate((e) => {
        const r = (s) => {
          const n = e.querySelector(s),
            v = n.getBoundingClientRect();
          return { top: v.top, bottom: v.bottom, height: v.height };
        };
        return {
          templates: r('.sa-cycle-templates'),
          reports: r('.sa-cycle-reports'),
          plans: r('.sa-cycle-list'),
          firstPlan: r('.sa-cycle'),
          feedbackCount: e.querySelectorAll('.sa-cycles-notice').length,
        };
      });
      assert.ok(
        density.templates.height <= 36 &&
          density.reports.top < density.plans.top &&
          density.firstPlan.top < 850,
        'recent work and plans must be visible on the first screen',
      );
      assert.equal(density.feedbackCount, 0);
      if (width <= 760) {
        assert.equal(
          await frame.getByRole('button', { name: '收起跟进', exact: true }).isVisible(),
          false,
        );
        assert.equal(
          await frame.getByRole('button', { name: '关闭个人助理面板', exact: true }).isVisible(),
          true,
        );
      }
      await page.screenshot({
        animations: 'disabled',
        path: join(output, `product-cycles-${width}-${theme}.png`),
      });
      const leasedPlan = panel
        .locator('.sa-cycle')
        .filter({ has: frame.getByText('每周研究归档', { exact: true }) });
      const before = await leasedPlan.locator('.sa-cycle-permission').innerText();
      await leasedPlan.getByRole('button', { name: '暂停', exact: true }).click();
      await panel.getByRole('button', { name: '关闭操作反馈', exact: true }).click();
      assert.equal(await panel.locator('.sa-cycles-notice').count(), 0);
      await leasedPlan.getByRole('button', { name: '恢复', exact: true }).click();
      assert.equal(await leasedPlan.locator('.sa-cycle-permission').innerText(), before);
      await panel.getByRole('button', { name: '关闭操作反馈', exact: true }).click();
      const pendingReport = panel
        .locator('.sa-cycle-report')
        .filter({ hasText: '整理演示项目文档' })
        .first();
      await pendingReport.locator('summary').click();
      await pendingReport.getByRole('button', { name: '返回管家处理授权' }).click();
      await input.waitFor();
      const pendingCard = frame.locator('.superagent-computer-approval');
      await pendingCard.getByRole('combobox', { name: /授权时长/ }).selectOption('授权两小时');
      await pendingCard.getByRole('button', { name: '授权', exact: true }).click();
      await approval.waitFor({ state: 'detached' });
      // The composer lease bar only exposes instant leases; a background plan
      // lease is never listed there and must be revoked inside the plan card.
      assert.equal(await frame.getByRole('button', { name: '撤销当前授权', exact: true }).count(), 0);
      assert.equal(await frame.getByLabel('电脑授权状态').count(), 0);
      assert.ok(await noOverflow(frame));
      await frame.getByRole('button', { name: '周期计划', exact: true }).click();
      await frame.getByRole('tab', { name: '周期', exact: true }).click();
      const waitingPlan = panel
        .locator('.sa-cycle')
        .filter({ has: frame.getByText('整理演示项目文档', { exact: true }) });
      await waitingPlan.getByText(/后台授权至/).waitFor();
      await waitingPlan.getByRole('button', { name: '撤销后台授权', exact: true }).click();
      const revokeConfirm = waitingPlan.getByRole('alert').filter({ hasText: '确认撤销后台授权' });
      await revokeConfirm.waitFor();
      assert.ok(await noOverflow(frame));
      await revokeConfirm.getByRole('button', { name: '取消', exact: true }).click();
      assert.equal(await waitingPlan.getByRole('alert').count(), 0);
      await waitingPlan.getByText(/后台授权至/).waitFor();
      await waitingPlan.getByRole('button', { name: '撤销后台授权', exact: true }).click();
      await waitingPlan
        .getByRole('alert')
        .getByRole('button', { name: '确认撤销', exact: true })
        .click();
      assert.equal(
        await waitingPlan.getByRole('button', { name: '撤销后台授权', exact: true }).count(),
        0,
      );
      await waitingPlan.getByText('本期触发后将向你申请独立后台授权').waitFor();
      await waitingPlan.getByRole('button', { name: '立即运行', exact: true }).click();
      await panel
        .locator('.sa-cycle-report')
        .filter({ hasText: '整理演示项目文档' })
        .first()
        .getByText(/待你确认/)
        .waitFor();
      // Inline two-step delete keeps history and never removes a plan on one click.
      const disposable = panel
        .locator('.sa-cycle')
        .filter({ has: frame.getByText('电脑只读巡检', { exact: true }) });
      await disposable.getByRole('button', { name: '删除', exact: true }).click();
      const deleteConfirm = disposable.getByRole('alert').filter({ hasText: '确认删除计划' });
      await deleteConfirm.waitFor();
      await deleteConfirm.getByRole('button', { name: '取消', exact: true }).click();
      assert.equal(await disposable.count(), 1);
      await disposable.getByRole('button', { name: '删除', exact: true }).click();
      await disposable
        .getByRole('alert')
        .getByRole('button', { name: '确认删除', exact: true })
        .click();
      assert.equal(await disposable.count(), 0);
      assert.equal(await panel.locator('.sa-cycle').count(), 4);
      // Editing then closing asks before discarding unsaved changes.
      const leasedPlan2 = panel
        .locator('.sa-cycle')
        .filter({ has: frame.getByText('每周研究归档', { exact: true }) });
      await leasedPlan2.getByRole('button', { name: '编辑', exact: true }).click();
      const form = panel.locator('.sa-cycle-form');
      await form.getByRole('textbox', { name: '名称', exact: true }).fill('每周研究归档 · 未保存');
      await form.getByRole('button', { name: '关闭计划编辑', exact: true }).click();
      const discard = form.getByRole('alert').filter({ hasText: '放弃未保存修改' });
      await discard.waitFor();
      await discard.getByRole('button', { name: '继续编辑', exact: true }).click();
      assert.equal(
        await form.getByRole('textbox', { name: '名称', exact: true }).inputValue(),
        '每周研究归档 · 未保存',
      );
      await form.getByRole('button', { name: '关闭计划编辑', exact: true }).click();
      await form
        .getByRole('alert')
        .getByRole('button', { name: '放弃', exact: true })
        .click();
      assert.equal(await panel.locator('.sa-cycle-form').count(), 0);
      await leasedPlan2.getByText('每周研究归档', { exact: true }).waitFor();
      assert.deepEqual(errors, []);
      assert.deepEqual(requests, []);
      results.push({
        width,
        height: 900,
        theme,
        offline: true,
        modelCalls: 0,
        layout,
        lease,
        modal,
        density,
        checks: [
          'task title + status badges',
          '2 user questions + delegation + reports',
          'no repeated demo prefixes',
          'approval alignment and bounded controls',
          'defer -> resume -> background grant -> plan revoke (cancel/confirm) -> waiting',
          'instant lease bar excludes background plan lease; instant grant + revoke',
          'inline two-step delete keeps history',
          'unsaved edit discard confirm',
          'Chinese execution labels + usage',
          'technical details collapsed',
          'content-sized dialog <=82vh',
          'single mobile follow close control',
          'compact templates + recent work before plans',
          'feedback close',
          'no narrow-screen hint or horizontal overflow',
        ],
        screenshots: ['chat', 'execution', 'cycles'].map(
          (s) => `product-${s}-${width}-${theme}.png`,
        ),
        pageErrors: errors,
        networkRequests: requests.length,
      });
      await context.close();
    }
  await writeFile(
    join(output, 'product-polish-results.json'),
    JSON.stringify({ at: new Date().toISOString(), modelCalls: 0, results }, null, 2) + '\n',
  );
  console.log(
    JSON.stringify(
      {
        groups: results.length,
        modelCalls: 0,
        errors: 0,
        networkRequests: 0,
        screenshots: results.flatMap((r) => r.screenshots),
      },
      null,
      2,
    ),
  );
} finally {
  await browser.close();
}

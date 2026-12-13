// Calendar time is controlled only in the isolated HTTP server. Leave the browser clock real.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const distDir = resolve(process.argv[2] || 'dist');
const out = resolve(process.argv[3] || 'out/pa-plan-dates');
await mkdir(out, { recursive: true });
const results = [];
const browser = await (await loadChromium()).launch({ executablePath: chromePath });
// The demo has a real waiting-for-approval card immediately after the plan.
// When the loading row disappears the stream must keep the date in view.
async function carryAboveTask(page, server, pa, shot) {
  await page.goto(server + '/?demo=full&preview=materials');
  const byName = (scope, name) => scope.getByRole('button', { name, exact: true });
  await byName(pa, '打开对话资料').click();
  const drawer = pa.getByRole('dialog', { name: '对话资料' });
  await drawer.locator('summary').filter({ hasText: '重点备忘录' }).click();
  await byName(drawer, '安排时间').click();
  await drawer.getByRole('checkbox').first().check();
  await byName(drawer, '对话纪要').click();
  for (let n = 0; n < 2; n++)
    await drawer.getByRole('checkbox', { checked: false }).first().check();
  await byName(drawer, '下一步 · 3/3').click();
  for (let i = 1; i <= 3; i++)
    await drawer.getByRole('textbox', { name: '第 ' + i + ' 项短标题' }).fill('核对资料 ' + i);
  await byName(drawer, '预览安排').click();
  const panel = pa.locator('.pa-plan');
  await byName(panel, '全部加入日程 · 3 项').waitFor();
  await byName(pa, '在星屿继续').click();
  await byName(pa, '打开空白对话').click();
  const editor = pa.locator('.pa-composer textarea');
  await editor.waitFor();
  await byName(pa, '星屿，查看活动').click();
  await pa.locator('.pa-plan-history summary').click();
  await pa.locator('.pa-plan-history button').filter({ hasText: '45 分钟' }).click();
  await byName(panel, '全部加入日程 · 3 项').waitFor();
  await editor.fill('改成30分钟');
  await byName(pa, '发送消息').click();
  await byName(panel, '全部加入日程 · 2 项').click();
  await byName(panel, '续排暂缓项').click();
  const date = panel.getByRole('combobox', { name: '续排日期' });
  const tomorrow = await date.locator('option').last().getAttribute('value');
  await date.selectOption(tomorrow);
  await byName(panel, '预览续排').click();
  await byName(panel, '全部加入日程 · 1 项').waitFor();
  await pa.getByText('整理演示项目文档', { exact: true }).first().waitFor();
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
      ),
  );
  const bounds = await panel.evaluate((el) => {
    const frame = el.closest('.pa-stream').getBoundingClientRect();
    return {
      dateTop: el.querySelector('header').getBoundingClientRect().top - frame.top,
      buttonBottom: el.querySelector('.pa-plan-confirm').getBoundingClientRect().bottom - frame.top,
      height: frame.height,
    };
  });
  await shot('carry-with-task');
  assert.ok((await panel.locator('header').innerText()).includes(tomorrow));
  assert.ok(
    bounds.dateTop >= -1 && bounds.buttonBottom <= bounds.height + 1,
    JSON.stringify(bounds),
  );
  return bounds;
}
async function check(width, height, theme) {
  let clock = Date.parse('2030-01-02T02:00:00Z');
  const app = await startOfflineApp({ repoRoot, distDir, tag: 'plandates', now: () => clock });
  const context = await browser.newContext({
    viewport: { width, height },
    hasTouch: width < 700,
    isMobile: width < 700,
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const errors = [],
    writes = [];
  let dropAck = false;
  const base = '/api/personal-agent/runs';
  const pa = page.locator('.pa-conversation');
  const panel = pa.locator('.pa-plan');
  const heading = panel.locator('header strong');
  const headingText = () =>
    heading.evaluate((el) => {
      const choice = el.closest('header').querySelector('select');
      return choice ? el.innerText + ' · ' + choice.selectedOptions[0].textContent : el.innerText;
    });
  const btn = (name) => panel.getByRole('button', { name, exact: true });
  const confirm = btn('全部加入日程 · 2 项');
  const choose = panel.getByRole('combobox', { name: '选择目标日期' });
  const preview = btn('预览安排');
  async function api(path, body) {
    const res = await fetch(app.server + path, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + app.owner.token, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    assert.ok(res.ok, path + ' ' + res.status);
    return res.json();
  }
  const rows = async () => (await api('/api/superagent/agenda')).items;
  const shot = async (name) => {
    await page.evaluate(() => document.fonts.ready);
    assert.ok(
      await pa.evaluate((el) =>
        [
          document.documentElement,
          el,
          ...el.querySelectorAll('.pa-stream,.pa-plan,.pa-replan'),
        ].every((e) => e.scrollWidth <= e.clientWidth + 1),
      ),
      name + ' overflow',
    );
    await page.screenshot({ path: join(out, width + '-' + name + '.png') });
  };
  try {
    await signInContext(context, { ...app, theme });
    const focus = [
      { title: '核对集合位置', cost: 20 },
      { title: '整理路线图', cost: 15 },
    ];
    const before = (await rows()).length;
    await api(base, { id: randomUUID(), goal: '明天上午安排两项对话资料', focus });
    await context.route('**/*', async (route) => {
      const req = route.request();
      const { origin, pathname } = new URL(req.url());
      if (
        origin !== app.server ||
        (req.method() !== 'GET' &&
          /^\/api\/(pi|assistant\/conversations|superagent\/(tasks|agenda))/.test(pathname))
      ) {
        errors.push(pathname);
        return route.abort();
      }
      if (pathname.startsWith(base) && req.method() === 'POST') writes.push(req.postDataJSON());
      if (dropAck && pathname.endsWith('/confirm')) {
        dropAck = false;
        const res = await route.fetch();
        assert.equal(res.status(), 200);
        return route.fulfill({ status: 503, json: { error: '合成丢失回执' } });
      }
      return route.continue();
    });
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(app.server);
    await pa.getByRole('button', { name: '星屿，查看活动' }).click();
    await pa.locator('.pa-plan-history summary').click();
    await pa.locator('.pa-plan-history button').filter({ hasText: '原始请求' }).first().click();
    await confirm.waitFor();
    clock += 22 * 3600_000;
    await confirm.click();
    await btn('重新读取').click();
    await panel.getByText(/首个时段已经开始/).waitFor();
    assert.equal(await confirm.count(), 0);
    await panel.getByText('仍排 2030-01-03').waitFor();
    await shot('started');
    await btn('重新规划').click();
    await confirm.waitFor();
    assert.equal(writes.at(-1).anchor.date, '2030-01-03');
    assert.deepEqual(writes.at(-1).focus, focus);
    assert.match(writes.at(-1).goal, /08:00–12:00/);
    assert.match(await panel.innerText(), /08:05/);
    assert.equal(await headingText(), '2030-01-03 · 35 分钟');
    await shot('replanned');
    const original = writes.at(-1).id;
    const duration = panel.getByRole('combobox', { name: '调整总时长' });
    await duration.selectOption('25');
    assert.equal(await confirm.count(), 0);
    clock += 22 * 3600_000;
    const rejected = page.waitForResponse(
      (r) => r.url() === app.server + base && r.request().method() === 'POST',
    );
    await btn('预览调整').click();
    assert.equal((await rejected).status(), 409);
    await panel.getByRole('alert').waitFor();
    assert.equal(writes.at(-1).parentId, original);
    assert.equal(await duration.count(), 0);
    assert.equal(await panel.locator('.pa-plan-confirm').count(), 0);
    assert.equal((await rows()).length, before);
    await shot('budget-expired');
    await btn('重新读取').click();
    await choose.waitFor();
    await page.reload();
    await choose.waitFor();
    assert.equal(await choose.inputValue(), '');
    assert.equal(await preview.isDisabled(), true);
    assert.equal(await confirm.count(), 0);
    await shot('expired');
    await choose.selectOption('2030-01-04');
    clock += 24 * 3600_000;
    await preview.click();
    await btn('重新读取').click();
    await choose.waitFor();
    assert.equal(await choose.inputValue(), '');
    assert.equal(await preview.isDisabled(), true);
    await choose.selectOption('2030-01-06');
    await panel.getByText('目标 2030-01-06').waitFor();
    await shot('choose');
    await preview.click();
    await confirm.waitFor();
    assert.match(writes.at(-1).goal, /08:00–12:00/);
    const previewHeading = await headingText();
    assert.equal(previewHeading, '2030-01-06 · 35 分钟');
    await shot('new-date');
    assert.equal((await rows()).length, before);
    await confirm.click();
    await panel.getByText('已加入日程 · 2 项').waitFor();
    assert.equal(await headingText(), previewHeading);
    assert.equal(
      await panel.locator('.pa-plan-rows button').filter({ hasText: '2030-01-06' }).count(),
      2,
    );
    await shot('receipt');
    const after = await rows();
    assert.equal(after.length, before + 2);
    for (const item of focus)
      assert.ok(after.some((x) => x.title.includes(item.title) && x.date === '2030-01-06'));
    const attempts = writes.map((w) => w.anchor?.date ?? w.count ?? w.budget);
    assert.deepEqual(attempts, [2, '2030-01-03', 25, '2030-01-04', '2030-01-06', 2]);
    // Three positions, two indistinguishable labels, only thirty minutes free.
    const prior = await rows();
    const id = randomUUID();
    await api(base, {
      id,
      goal: '今天 13:00–13:30 安排三份记录',
      focus: ['核对集合位置', '整理示意图', '核对集合位置'].map((title) => ({ title, cost: 15 })),
    });
    await btn('收起方案').click();
    await pa.getByRole('button', { name: '星屿，查看活动' }).click();
    await pa.locator('.pa-plan-history summary').click();
    await pa.locator('.pa-plan-history button').filter({ hasText: '三份记录' }).click();
    await confirm.waitFor();
    await panel.getByText('未排入 · 第 3 项 核对集合位置').waitFor();
    const offset = writes.length;
    await confirm.click();
    const carry = btn('续排暂缓项');
    const selector = panel.getByRole('combobox', { name: '续排日期' });
    const previewCarry = btn('预览续排');
    await carry.waitFor();
    assert.equal(await headingText(), '2030-01-05 · 30 分钟');
    assert.equal((await rows()).length, prior.length + 2);
    assert.match(await panel.locator('.pa-carry').innerText(), /第 3 项 · 核对集合位置 · 15 分钟/);
    await shot('remaining');
    await page.reload();
    await carry.click();
    assert.equal(await selector.inputValue(), '');
    assert.ok(await previewCarry.isDisabled());
    assert.equal(await selector.evaluate((e) => e === document.activeElement), true);
    await selector.selectOption('2030-01-05');
    await page.keyboard.press('Escape');
    assert.equal(await selector.count(), 0);
    assert.equal(await carry.evaluate((e) => e === document.activeElement), true);
    await carry.click();
    assert.equal(await selector.inputValue(), '');
    await shot('carry-empty');
    await selector.selectOption('2030-01-05');
    await previewCarry.click();
    await panel.getByText('当前没有足够的连续空档。').waitFor();
    assert.equal(await btn('全部加入日程 · 1 项').count(), 0);
    await btn('改看明天').click();
    const addOne = btn('全部加入日程 · 1 项');
    await addOne.waitFor();
    assert.equal(await panel.locator('.pa-plan-selected').count(), 1);
    assert.match(await panel.locator('.pa-plan-selected').innerText(), /第 3 项 · 15 分钟/);
    assert.match(await headingText(), /2030-01-06/);
    assert.equal((await rows()).length, prior.length + 2);
    await shot('carry-preview');
    dropAck = true;
    await addOne.click();
    await btn('重新读取').click();
    await panel.getByText('已加入日程 · 1 项').waitFor();
    await shot('carry-receipt');
    await btn('返回原回执').click();
    await btn('查看续排回执').waitFor();
    assert.equal(await carry.count(), 0);
    await shot('carry-linked');
    await btn('查看续排回执').click();
    await panel.getByText('已加入日程 · 1 项').waitFor();
    const actions = writes.slice(offset);
    assert.deepEqual(
      actions.map((w) => w.count ?? w.anchor.date),
      [2, '2030-01-05', '2030-01-06', 1],
    );
    for (const w of actions.filter((w) => w.anchor)) {
      assert.equal(w.carryFrom, id);
      assert.equal(w.focus, undefined);
    }
    const added = (await rows()).filter((item) => !prior.some((prev) => prev.id === item.id));
    assert.equal(added.length, 3);
    assert.equal(
      added.filter((item) => item.date === '2030-01-06' && item.title.includes('核对集合位置'))
        .length,
      1,
    );
    const withTask = width === 390 ? await carryAboveTask(page, app.server, pa, shot) : undefined;
    assert.deepEqual(errors, []);
    results.push({
      withTask,
      width,
      height,
      theme,
      attempts,
      previewHeading,
      firstAvailable: '08:05',
      carry: { initial: 2, remaining: 1, added: added.length, lostAckRecovered: !dropAck },
      added: after.length - before,
    });
  } catch (e) {
    await page.screenshot({ path: join(out, width + '-failure.png') }).catch(() => {});
    throw e;
  } finally {
    await context.close();
    await app.close();
  }
}
try {
  for (const s of [
    [320, 640, 'dark'],
    [390, 844, 'light'],
    [1024, 640, 'dark'],
  ])
    await check(...s);
  await writeFile(join(out, 'results.json'), JSON.stringify(results, null, 2));
  console.log('PA plan dates passed', results.length);
} finally {
  await browser.close();
}

// Actual PA tree and signed-in workspace, disposable account and synthetic choices.
import { openPaSettings, paProfile } from './pa-controls.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const output = resolve(process.argv[3] || join(tmpdir(), 'astral-dropdowns'));
await mkdir(output, { recursive: true });
const app = await startOfflineApp({
  repoRoot,
  distDir: resolve(process.argv[2] || 'dist'),
  tag: 'choices',
});
const results = [];
let browser;
async function run(width, height, theme, reduce) {
  const phone = width <= 768;
  const context = await browser.newContext({
    viewport: { width, height },
    hasTouch: phone,
    isMobile: phone,
    reducedMotion: reduce === 'os' ? 'reduce' : 'no-preference',
  });
  await signInContext(context, { ...app, theme });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const writes = [],
    errors = [],
    motion = [],
    views = [];
  const rooms = Array.from({ length: 32 }, (_, i) => {
    const active = {
      nativeId: randomUUID(),
      origin: 'server',
      runtime: { backend: 'pi', projectId: null },
    };
    return {
      id: randomUUID(),
      title: '第' + (i + 1) + '次讨论',
      active,
      segments: [active],
      updatedAt: new Date().toISOString(),
    };
  });
  const same = '沿海湿地鸟类春季迁徙与越冬调查的资料汇总和下轮联合观测日程';
  for (const i of [0, 1])
    Object.assign(rooms[i], {
      title: same,
      id: '11111111-1111-4111-a111-' + (i ? 'bbbb' : 'aaaa') + '12345678',
    });
  const computers = ['甲', '乙', '丙'].map((name, i) => ({
    deviceId: randomUUID(),
    projectId: randomUUID(),
    deviceName: name + '电脑',
    projectName: '观察记录',
    online: i !== 1,
  }));
  const root = page.locator('.pa-conversation');
  const button = (name, scope = root) => scope.getByRole('button', { name, exact: true });
  const trigger = paProfile(root),
    panel = root.getByRole('dialog',{name:'设置',exact:true});
  const finder = panel.locator('dialog.choice-search[open]');
  const search = finder.getByRole('searchbox');
  const items = finder.locator('.choice-list button');
  const input = root.getByRole('textbox', { name: '给 Personal Agent 写消息' });
  const select = (name) => root.getByRole('combobox', { name, exact: true });
  const focused = async (locator) =>
    assert.ok(
      await locator.evaluate((el) => el === document.activeElement),
      'Expected focus on ' + locator,
    );
  const back = async () =>
    assert.ok(
      await page.evaluate(
        () => !dispatchEvent(new Event('astral-native-back', { cancelable: true })),
      ),
    );
  const tag = [width, theme, reduce || 'motion'].join('-');
  async function check(label, locator) {
    await locator.waitFor();
    const geometry = await locator.evaluate(async (el) => {
      await Promise.allSettled(el.getAnimations().map((a) => a.finished));
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      const lum = (css) => {
        ctx.fillStyle = css;
        ctx.fillRect(0, 0, 1, 1);
        return [...ctx.getImageData(0, 0, 1, 1).data]
          .slice(0, 3)
          .map((v) => v / 255)
          .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
          .reduce((total, v, i) => total + v * [0.2126, 0.7152, 0.0722][i], 0);
      };
      function ratio(label) {
        let parent = label;
        while (
          parent.parentElement &&
          getComputedStyle(parent).backgroundColor === 'rgba(0, 0, 0, 0)'
        )
          parent = parent.parentElement;
        const a = lum(getComputedStyle(label).color),
          b = lum(getComputedStyle(parent).backgroundColor);
        return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      }
      const ratios = [
        ...el.querySelectorAll(
          '.choice-field>small,.pa-pref-links button,.choice-list small,.choice-list button,.choice-query [role="status"]',
        ),
      ].map(ratio);
      const r = el.getBoundingClientRect();
      const trigger = document.querySelector('.pa-preference-settings summary').getBoundingClientRect();
      return {
        x: r.left,
        y: r.top,
        bottom: r.bottom,
        right: r.right,
        side: el.dataset.side,
        gap: Math.max(0, trigger.left - r.right, r.left - trigger.right),
        overflow: Math.max(
          el.scrollWidth - el.clientWidth,
          document.documentElement.scrollWidth - innerWidth,
        ),
        width: innerWidth,
        height: innerHeight,
        contrast: Math.min(21, ...ratios),
        wrapped: [...el.querySelectorAll('.choice-field > label')]
          .filter((label) => {
            const range = document.createRange();
            range.selectNodeContents(label);
            return range.getClientRects().length !== 1;
          })
          .map((label) => label.textContent),
        hits: [...el.querySelectorAll('select,button:enabled,input')]
          .filter((node) => {
            const b = node.getBoundingClientRect();
            return b.height > 0 && b.height < 40;
          })
          .map((node) => node.getAttribute('aria-label') || node.tagName),
      };
    });
    views.push({ label, ...geometry });
    assert.ok(
      geometry.x >= -1 &&
        geometry.y >= -1 &&
        geometry.right <= geometry.width + 1 &&
        geometry.bottom <= geometry.height + 1 &&
        geometry.overflow <= 1,
      label + JSON.stringify(geometry),
    );
    assert.deepEqual(geometry.hits, []);
    assert.deepEqual(geometry.wrapped, []);
    assert.ok(geometry.contrast >= 4.5, label + ' contrast ' + geometry.contrast);
    await page.screenshot({ path: join(output, tag + '-' + label + '.png') });
    return geometry;
  }
  page.on('pageerror', (e) => errors.push(e.message));
  await context.route('**/*', async (route) => {
    const req = route.request();
    const { origin, pathname } = new URL(req.url());
    if (origin !== app.server) {
      errors.push('external');
      return route.abort();
    }
    const json = (json) => route.fulfill({ json });
    if (
      pathname.startsWith('/api/') &&
      req.method() !== 'GET' &&
      /\/(superagent|assistant|pi|personal-agent)\//.test(pathname)
    ) {
      writes.push(pathname);
      return route.fulfill({ status: 409, json: { error: '本次不写入' } });
    }
    if (pathname === '/api/assistant/conversations') return json({ conversations: rooms.slice(1) });
    if (pathname === '/api/personal-agent/conversations')
      return json({configured:true, conversations:[{id: rooms[0].id,title:same,backend:'pa',count:0}]});
    if (pathname.startsWith('/api/pi/conversations/')) return json({ turns: [] });
    if (pathname === '/api/superagent/tasks')
      return json({ tasks: [], runtimes: ['Pi', 'Remote'], computers });
    return route.continue();
  });
  try {
    await page.goto(app.server);
    await trigger.waitFor();
    await page.evaluate((reduce) => {
      if (reduce === 'app') document.documentElement.dataset.motion = 'reduced';
      window.effects = [];
      document.addEventListener(
        'animationstart',
        (e) => {
          if (e.target.matches('.pa-panel,.choice-search'))
            window.effects.push(e.animationName);
        },
        true,
      );
    }, reduce);
    await input.fill('请保留这段未发文字');
    await trigger.press('Enter');
    await button('设置').press('Enter');
    const summary = panel.locator('summary');
    await summary.press('Enter');
    await focused(summary);
    await page.keyboard.press('Tab');
    const p = await check('preferences', panel);
    assert.equal(p.gap, 0);
    await focused(select('发送方式'));
    const lookup = button('查找目标话题');
    await lookup.click();
    const bounds = await check('find', finder);
    if (phone) assert.equal(bounds.side, 'sheet');
    await focused(search);
    await search.fill('不在列表');
    await finder.getByText(/没有匹配项/).waitFor();
    await check('empty', finder);
    await search.press('Escape');
    assert.equal(await search.inputValue(), '');
    await search.fill('鸟类');
    assert.equal(await items.count(), 2);
    assert.match(await items.first().innerText(), /星屿对话/);
    assert.match(await items.last().innerText(), /旧对话 · 只读/);
    await search.press('Enter');
    await focused(items.first());
    await page.keyboard.press('End');
    await focused(items.last());
    await page.keyboard.press('Home');
    await focused(items.first());
    await page.keyboard.press('ArrowUp');
    await focused(search);
    if (phone) {
      await page.setViewportSize({ width, height: 326 });
      await page.waitForFunction(
        () =>
          document.querySelector('.choice-search').getBoundingClientRect().bottom <=
          innerHeight + 1,
      );
      await check('keyboard', finder);
      assert.ok(
        await items.last().evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight),
        'the second duplicate identifier should be visible above the keyboard',
      );
      await page.setViewportSize({ width, height });
      await page.waitForFunction(
        () =>
          Math.abs(
            document.querySelector('.choice-search').getBoundingClientRect().bottom - innerHeight,
          ) <= 1,
      );
    }
    await search.fill('ＢＢＢＢ 观测');
    assert.equal(await items.count(), 1);
    await search.press('Enter');
    await finder.waitFor({ state: 'detached' });
    await focused(lookup);
    assert.equal(await select('目标话题').inputValue(), rooms[1].id);
    assert.match(await select('目标话题').locator('option:checked').innerText(), /^旧对话 · 只读/);
    const selected = await check('selected', panel);
    const heading = await panel.locator('h2').boundingBox();
    assert.ok(heading.y >= selected.y-1 && heading.y+heading.height<=height, 'Settings heading visible');
    assert.ok(await lookup.evaluate(el => {
      const r=el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    }),'The long choice must leave its lookup reachable');
    await lookup.click();
    await focused(search);
    await back();
    await finder.waitFor({ state: 'detached' });
    await focused(lookup);
    await page.keyboard.press('Escape');
    await focused(trigger);
    await openPaSettings(root);
    await select('目标话题').selectOption('');
    await button('关闭详情', panel).click();
    await panel.waitFor({ state: 'detached' });
    assert.equal(await input.inputValue(), '请保留这段未发文字');
    await openPaSettings(root);
    await select('发送方式').selectOption('delegate');
    await select('执行器').selectOption('Remote');
    await button('查找电脑项目').click();
    await check('computers', finder);
    assert.equal(await finder.getByRole('button', { name: /乙电脑/ }).isDisabled(), true);
    await search.fill('电脑');
    await search.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await focused(finder.getByRole('button', { name: /丙电脑/ }));
    await page.keyboard.press('Enter');
    assert.equal(
      await select('电脑项目').inputValue(),
      computers[2].deviceId + ':' + computers[2].projectId,
    );
    await back();
    await focused(trigger);
    motion.push(...(await page.evaluate(() => window.effects)));
    if (reduce) assert.deepEqual(motion, []);
    else
      assert.ok(
        motion.includes('pa-panel-reveal') && motion.includes(phone ? 'choice-rise' : 'ui-fade-in'),
      );
    assert.deepEqual(errors, []);
    assert.deepEqual(writes, []);
    results.push({ width, height, theme, reduce, views, motion, writes, errors });
    console.log('PASS', tag, views.length, motion.length);
  } catch (error) {
    console.error(tag, errors, writes);
    await page.screenshot({ path: join(output, tag + '-failure.png') }).catch(() => {});
    throw error;
  } finally {
    await context.close();
  }
}
try {
  browser = await (await loadChromium()).launch({ executablePath: chromePath });
  for (const spec of [
    [320, 568, 'dark', false],
    [390, 844, 'light', 'os'],
    [380, 620, 'light', 'app'],
    [1024, 640, 'dark', false],
    [1360, 850, 'light', 'app'],
  ])
    await run(...spec);
} finally {
  await browser?.close();
  await app.close();
  await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2));
}

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { chromePath, loadChromium } from './offline-app.mjs';

const dist = resolve(process.argv[2] || 'dist-demo');
const output = resolve(process.argv[3] || 'out/full-demo');
const forced = process.argv.includes('--forced');
const start = forced ? '/' : '/?demo=full';
const types = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2',
  '.wasm': 'application/wasm', '.ico': 'image/x-icon',
};
const apiNetwork = [];
const server = createServer(async (request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname;
  if (path.startsWith('/api/')) {
    apiNetwork.push(path);
    return response.writeHead(404).end();
  }
  try {
    const file = resolve(dist, '.' + (path === '/' ? '/index.html' : decodeURIComponent(path)));
    if (!file.startsWith(dist + sep)) return response.writeHead(404).end();
    const body = await readFile(file);
    response.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream' }).end(body);
  } catch {
    response.writeHead(404).end();
  }
});

await mkdir(output, { recursive: true });
await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
const origin = 'http://127.0.0.1:' + server.address().port;
const chromium = await loadChromium();
let browser;
const results = [];
let normalEntry;
const button = (scope, name) => scope.getByRole('button', { name }).first();
const visible = (locator) => locator.filter({ visible: true }).first().waitFor({ state: 'visible' });

async function open(page, mobile, label, pinned = false) {
  const sidebar = page.locator('aside.sidebar');
  if (mobile) {
    const bottom = page.getByRole('navigation', { name: '底部导航' });
    if (pinned) return button(bottom, label).click();
    await button(bottom, /^更多/).click();
  }
  await button(sidebar, label).click();
}

async function screenshot(page, result, name) {
  const geometry = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    width: document.documentElement.scrollWidth,
  }));
  assert.ok(geometry.width <= geometry.viewport, JSON.stringify({ name, ...geometry }));
  await page.screenshot({ path: resolve(output, result.device + '-' + name + '.png'), animations: 'disabled' });
  result.pages.push(name);
}

async function walk(page, result, mobile) {
  await page.goto(origin + start);
  const pa = page.locator('.pa-page');
  result.stage = 'PA';
  await visible(pa.getByText('今天，从哪里开始？', { exact: true }));
  await button(pa, /整理演示项目文档/).click();
  const current = pa.locator('#pa-current-task');
  await button(current, '授权 30 分钟').click();
  await visible(current.getByText('已完成', { exact: true }));
  await button(pa, 'Chronicle').click();
  await visible(pa.getByText('项目回顾偏好', { exact: true }));
  await screenshot(page, result, 'personal-agent');

  result.stage = 'Pi';
  await open(page, mobile, mobile ? /^助手$/ : /^智能助手$/, true);
  const composer = page.getByRole('textbox', { name: '发送给 Pi 的问题' });
  await composer.fill('请用一句话概括验收计划。');
  await button(page, '发送给 Pi').click();
  await visible(page.getByText(/如果需要深入比较/));
  await screenshot(page, result, 'pi');
  if (mobile) await button(page, '打开项目与对话').click();
  await button(page.locator('.unified-conversation-navigation'), /^新对话$/).click();
  const chooseTarget = page.getByRole('dialog', { name: '新对话' });
  await button(chooseTarget, /Pi · 星屿演示工作区/).click();
  await chooseTarget.waitFor({ state: 'hidden' });
  assert.equal(await composer.inputValue(), '');

  result.stage = 'Explore';
  await open(page, mobile, /^探索$/, true);
  const explore = page.locator('.explore-page');
  const active = explore.locator('.explore-card[data-role="active"]');
  await visible(active.getByRole('heading', { name: '弯曲时空' }));
  await visible(explore.locator('.explore-card[data-role="parent"]'));
  const passage = active.getByText(/把空间想象成一张绷紧的弹性薄膜/).first();
  await passage.scrollIntoViewIfNeeded();
  await passage.evaluate((node, mobile) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
    node.dispatchEvent(new Event(mobile ? 'touchend' : 'pointerup', { bubbles: true }));
  }, mobile);
  await button(explore.getByRole('group', { name: '划词操作' }), /^深挖$/).click();
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '探索问题');
  const prompt = '这个锚点怎样影响光的传播？';
  await active.getByRole('textbox', { name: '探索问题' }).fill(prompt);
  await button(active, '发送探索问题').click();
  await visible(active.getByText(/针对「这个锚点怎样影响光的传播？/));
  if (mobile) await button(explore, '打开知识树与待消化').click();
  const rail = explore.getByRole('complementary', { name: '探索导航' });
  await rail.getByRole('tab', { name: /待消化/ }).click();
  await button(rail, '用自己的话复述').click();
  const feynman = page.getByRole('dialog', { name: '费曼复述' });
  await feynman.getByRole('textbox').fill('事件视界是一条只能单向穿越的边界。可以把它类比成瀑布上游的临界线：越过后水流比船更快，哪怕船用最大的力向上划，也只能继续到下游。黑洞里面的光同样无法向外传播。');
  await button(feynman, '提交校验').click();
  await feynman.waitFor({ state: 'hidden' });
  const universe = explore.getByRole('region', { name: '思维宇宙' });
  await visible(universe.locator('canvas'));
  await visible(universe.getByText('刚刚点亮', { exact: true }));
  await screenshot(page, result, 'explore');

  result.stage = 'Workbench';
  await open(page, mobile, /^工作台$/, true);
  await visible(page.getByText('下一步', { exact: true }));
  await button(page, '待整理').click();
  const inbox = page.getByRole('dialog', { name: '待整理' });
  await button(inbox, '写入项目').click();
  await inbox.getByLabel('目标项目').selectOption({ label: '星屿发布演练' });
  await button(inbox, '确认写入项目').click();
  await visible(inbox.getByText('已写入项目。', { exact: true }));
  await button(inbox, '关闭待整理').click();
  if (mobile) await button(page, '项目详情').click();
  await visible(page.getByRole('button', { name: '捕获内容（2）' }));
  if (mobile) await page.keyboard.press('Escape');
  await screenshot(page, result, 'workbench');

  result.stage = 'Mail';
  await open(page, mobile, /打开插件 邮件|^邮件(?:，|$)/);
  await page.getByText('项目周报等待确认', { exact: true }).first().click();
  await visible(page.getByRole('heading', { name: '项目周报等待确认' }));
  await visible(page.getByText(/本周工作台走查已完成/));
  await screenshot(page, result, 'mail');

  result.stage = 'Investment';
  await open(page, mobile, /投资研究/);
  const investment = page.locator('.investment-page');
  await visible(investment.getByText('我的资产', { exact: true }));
  await button(investment, /^刷新$/).click();
  await visible(investment.getByText('沪深300ETF', { exact: true }));
  await screenshot(page, result, 'investment');

  result.stage = 'Learning';
  await open(page, mobile, /打开插件 学习|^学习(?:，|$)/);
  const learning = page.locator('.learning-page');
  await learning.locator('.learning-record-row').first().click();
  const question = learning.locator('.learning-q[data-state="none"]').filter({ has: page.locator('.learning-option') }).first();
  await question.locator('.learning-option').first().click();
  await question.locator('.learning-q-actions .primary').click();
  await visible(learning.locator('.learning-feedback'));
  await screenshot(page, result, 'learning');

  result.stage = 'Social';
  await open(page, mobile, /^联系人/);
  await page.locator('.social-conv').first().click();
  const message = '双端演示联调完成。';
  await page.getByRole('textbox', { name: '聊天消息' }).fill(message);
  await button(page, '发送消息').click();
  await visible(page.getByText(message, { exact: true }));
  await screenshot(page, result, 'social');
  result.stage = 'offline map';
  if (mobile) {
    await button(page, '返回联系人列表').click();
    await page.locator('.page-section-trigger').click();
    await page.locator('.page-section-panel.is-open .page-section-item').filter({
      has: page.getByText('地图', { exact: true }),
    }).click();
  } else {
    await page.locator('#social-tab-map').click();
  }
  await button(page, '分享此刻位置').click();
  await visible(page.getByText('你正在分享位置', { exact: true }));
  await button(page, '加载地图').click();
  await visible(page.locator('.contact-map-pin'));
  await button(page, '停止分享').click();
  await visible(page.getByText('位置分享已关闭', { exact: true }));

  result.stage = 'reset';
  assert.deepEqual(await page.evaluate(() => [
    window.fullDemoNativeSession.getItem('astral.account'),
    window.fullDemoNativeLocal.getItem('astral.demo.sentinel'),
    JSON.parse(sessionStorage.getItem('astral.account')).user.username,
    typeof window.indexedDB,
  ]), ['previous-session', 'preserved', 'astral-demo', 'undefined']);
  if (mobile) await button(page.getByRole('navigation', { name: '底部导航' }), /^更多/).click();
  await page.evaluate(() => window.saveDemoRequests(window.fullDemoRequests));
  await Promise.all([
    page.waitForNavigation(),
    button(page, '演示模式 · 重置仿真数据').click(),
  ]);
  await visible(pa.getByText('今天，从哪里开始？', { exact: true }));
  await button(pa, /整理演示项目文档/).click();
  await button(current, '停止任务').click();
  await visible(current.getByText('已停止', { exact: true }));
  result.stage = 'complete';
}

try {
  browser = await chromium.launch({ executablePath: chromePath, headless: true });
  for (const [device, width, height] of [['desktop', 1280, 800], ['mobile', 390, 844]]) {
    const result = { device, width, height, pages: [], errors: [], blocked: [], api: [], stage: 'startup' };
    results.push(result);
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: device === 'mobile', serviceWorkers: 'block' });
    const page = await context.newPage();
    page.setDefaultTimeout(7000);
    page.on('pageerror', (error) => result.errors.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error') result.errors.push(message.text()); });
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) {
        result.blocked.push(url.href);
        return route.abort();
      }
      return route.continue();
    });
    await page.addInitScript(() => {
      window.fullDemoNativeSession = sessionStorage;
      window.fullDemoNativeLocal = localStorage;
      window.fullDemoNativeSession.setItem('astral.account', 'previous-session');
      window.fullDemoNativeLocal.setItem('astral.demo.sentinel', 'preserved');
      window.fullDemoRequests = [];
      let active = window.fetch;
      Object.defineProperty(window, 'fetch', {
        configurable: true,
        get: () => active,
        set(next) {
          active = async (input, init) => {
            const response = await next(input, init);
            const path = new URL(input instanceof Request ? input.url : input, location.href).pathname;
            if (path.startsWith('/api/'))
              window.fullDemoRequests.push({ path, method: init?.method || input.method || 'GET', status: response.status });
            return response;
          };
        },
      });
    });
    await page.exposeFunction('saveDemoRequests', (requests) => result.api.push(...requests));
    try {
      await walk(page, result, device === 'mobile');
    } catch (error) {
      result.failure = error.message;
      await page.screenshot({ path: resolve(output, device + '-failure.png') }).catch(() => {});
      result.body = (await page.locator('body').innerText()).slice(0, 3500);
    } finally {
      result.api.push(...await page.evaluate(() => window.fullDemoRequests ?? []).catch(() => []));
      await context.close();
    }
  }
  if (!forced) {
    const normal = await browser.newPage({ serviceWorkers: 'block' });
    const requests = [];
    normal.on('request', (request) => requests.push(request.url()));
    await normal.route('**/api/**', (route) => route.fulfill({ json: { accounts: true } }));
    await normal.goto(origin + '/');
    await visible(normal.locator('.shell'));
    const data = await normal.evaluate(() => ({
      authenticated: sessionStorage.getItem('astral.account') !== null,
      network: performance.getEntriesByType('resource').map(({ name }) => name),
    }));
    normalEntry = {
      demoRequests: [...requests, ...data.network].filter((url) => url.includes('full-demo')),
      authenticated: data.authenticated,
      resetButton: await normal.getByRole('button', { name: '演示模式 · 重置仿真数据' }).count(),
    };
    assert.deepEqual(normalEntry, { demoRequests: [], authenticated: false, resetButton: 0 });
    await normal.close();
  }
  assert.deepEqual(apiNetwork, [], 'API reached the static host');
  for (const result of results) {
    assert.equal(result.failure, undefined, result.device + ' ' + result.stage);
    assert.deepEqual(result.errors, [], result.device + ' browser errors');
    assert.deepEqual(result.blocked, [], result.device + ' external network');
    assert.deepEqual(result.api.filter(({ status }) => status >= 400), [], result.device + ' simulated API failures');
    assert.equal(result.pages.length, 8, result.device);
  }
  console.log('8 pages × 2 viewports passed; zero API requests reached the static host.');
} finally {
  await writeFile(resolve(output, 'results.json'), JSON.stringify({ forced, apiNetwork, normalEntry, results }, null, 2) + '\n');
  await browser?.close();
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
}

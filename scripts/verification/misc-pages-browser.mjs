// 第四步五个界面的浏览器验收：插件管理、账号页、通知中心、关注雷达、用量面板。
// 进程内启动应用（临时数据目录 + 合成管理员），用无头 Chrome 按视口 × 主题矩阵打开真实页面，
// 实际点击卡片菜单、许愿与接入面板、通知铃铛、账号页按钮和用量面板，读取页面状态、截图并记录客观度量。
// 分三轮：normal（3 个自定义插件，完整矩阵与全部检查）、dense（12 个，只看布局）、empty（没有自定义插件，看虚线卡片的文案）。
// 另外用全新的浏览器上下文各检查一次服务器插件列表的同步过程：读取中显示状态文字，读取失败时提示并可以重新同步，
// 且连接状态不受影响（应用启动时就会读取一次，所以必须在页面第一次打开时检查）。
// 检查项：没有横向溢出、小于 12px 的文字和被裁切的内容；
//        插件：网格列数随宽度变化（宽于 1100px 三列，769–1100px 两列，不宽于 768px 一列），数量与卡片数一致；
//              卡片菜单里有许愿修改、上移、下移、移除，移除要先确认，取消或按 Esc 后焦点回到对应按钮；上移后顺序改变；
//              许愿面板与接入面板打开后焦点落在输入框，关闭后回到工具栏按钮；JSON 写错时在面板里提示；
//        通知：不宽于 480px 时列表是从上方滑下的面板，带遮罩，打开期间页面不滚动，点遮罩或关闭按钮后收起；
//        账号：生成邀请码期间只有它自己的按钮禁用；邀请码框的圆角使用全局圆角；
//        用量：数字等宽；不宽于 768px 时两张表格改为卡片，面板内不出现横向滚动；
//        关注雷达：主色使用全局主色。
// 用量报告在离线环境里全是 0，排版检查用一份带真实数量级的合成报告替换接口返回（只在验收脚本里，不写入应用数据）。
// 用法：node scripts/verification/misc-pages-browser.mjs [dist目录] [输出目录] [视口:主题,...]
// 环境变量：ASTRAL_PLAYWRIGHT_MODULE 指向 playwright-core 入口（工作树未安装该依赖）；ASTRAL_CHROME_PATH 可覆盖 Chrome 路径。
// 退出码：0 正常；1 存在不符合检查项或页面脚本异常；2 启动失败。
// 不读取 .env、不访问外网，应用与静态服务只监听 127.0.0.1；凭据全部为随机合成值，结束时清理临时数据目录。
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const distDir = resolve(process.argv[2] || resolve(repoRoot, 'dist'));
const outputDir = resolve(process.argv[3] || resolve(tmpdir(), 'astral-misc-pages'));
const chromium = await loadChromium();
const ALL = [[1360, 900], [1024, 768], [768, 1024], [375, 812], [320, 568]].flatMap((size) =>
  ['light', 'dark'].map((theme) => ({ size, theme })),
);
const pick = (list, arg) =>
  (arg || list.map((c) => `${c.size[0]}x${c.size[1]}:${c.theme}`).join(','))
    .split(',')
    .map((item) => {
      const [size, theme] = item.trim().split(':');
      const found = ALL.find((c) => `${c.size[0]}x${c.size[1]}` === size && c.theme === theme);
      if (!found) throw new Error('未知的组合：' + item);
      return found;
    });
const bySize = (size, theme) => ALL.find((c) => c.size[0] === size && c.theme === theme);
await mkdir(outputDir, { recursive: true });
const results = [];
const issues = [];
const PLUGINS = '载入或管理插件';
const RADAR = 'SuperAgent 动态视图';

const LAYOUT = `(() => {
  const label = (el) => el.tagName.toLowerCase() + '.' + String(el.className?.baseVal ?? el.className).split(' ').slice(0, 2).join('.');
  const scope = document.querySelector('main');
  let small = 0;
  const smallSamples = [];
  for (const el of scope.querySelectorAll('*')) {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) continue;
    if (parseFloat(cs.fontSize) >= 12) continue;
    if (![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    small++;
    if (smallSamples.length < 5) smallSamples.push(label(el) + ':' + cs.fontSize);
  }
  const clipped = [];
  for (const el of scope.querySelectorAll('*')) {
    if (el.scrollWidth <= el.clientWidth + 1) continue;
    const cs = getComputedStyle(el);
    if (cs.overflowX === 'auto' || cs.overflowX === 'scroll') continue;
    if (cs.overflowX !== 'visible' && cs.textOverflow !== 'ellipsis')
      clipped.push(label(el) + ' ' + el.scrollWidth + '>' + el.clientWidth);
  }
  return {
    overflow: document.documentElement.scrollWidth - innerWidth,
    small, smallSamples, clipped: clipped.slice(0, 5),
  };
})()`;

async function newContext(browser, app, combo) {
  const context = await browser.newContext({
    viewport: { width: combo.size[0], height: combo.size[1] },
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    colorScheme: combo.theme,
  });
  await signInContext(context, { server: app.server, owner: app.owner, theme: combo.theme, autoSync: true });
  const page = await context.newPage();
  const errors = [];
  // 这里只记录脚本异常；故意制造的失败请求会在控制台留下记录，不算页面异常。
  page.on('pageerror', (e) => errors.push(String(e.message).slice(0, 200)));
  return { context, page, errors };
}

async function loadApp(page, server) {
  await page.goto(server + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.workspace', { timeout: 20000 });
  await page.waitForTimeout(800);
}

async function freshPage(browser, app, combo) {
  const opened = await newContext(browser, app, combo);
  await loadApp(opened.page, app.server);
  return opened;
}

// 侧栏在宽屏上直接可点；手机上先打开「更多」抽屉再点。
async function fromSidebar(page, locator) {
  const sidebar = page.locator('aside.sidebar');
  const onScreen = await sidebar.evaluate(
    (el) => getComputedStyle(el).visibility !== 'hidden' && el.getBoundingClientRect().width > 0,
  );
  if (onScreen) {
    await locator(sidebar).click();
  } else {
    await page.locator('nav.mobile-bottom-nav').getByRole('button', { name: /^更多/ }).first().click();
    await page.locator('aside.sidebar.open').waitFor({ state: 'visible', timeout: 15000 });
    await locator(page.locator('aside.sidebar.open')).click();
    await page.waitForFunction(() => !document.querySelector('aside.sidebar')?.classList.contains('open'));
  }
}

async function openPlugins(page) {
  const previous = await page.evaluateHandle(() => document.querySelector('main'));
  const sidebar = page.locator('aside.sidebar');
  const onScreen = await sidebar.evaluate(
    (el) => getComputedStyle(el).visibility !== 'hidden' && el.getBoundingClientRect().width > 0,
  );
  const entry = sidebar.locator('button', { hasText: PLUGINS }).first();
  if (onScreen && (await entry.isVisible())) {
    await entry.click();
  } else if (onScreen) {
    // 769–1100px 时侧栏是图标栏，「载入或管理插件」不显示，从命令面板进入。
    await page.keyboard.press('Meta+K');
    await page.getByRole('combobox', { name: '搜索命令' }).fill('插件管理');
    await page.locator('.cmdk-item', { hasText: '插件管理' }).first().click();
  } else {
    await page.locator('nav.mobile-bottom-nav').getByRole('button', { name: /^更多/ }).first().click();
    await page.locator('aside.sidebar.open').waitFor({ state: 'visible', timeout: 15000 });
    await page.locator('aside.sidebar.open button', { hasText: PLUGINS }).first().click();
    await page.waitForFunction(() => !document.querySelector('aside.sidebar')?.classList.contains('open'));
  }
  await page.waitForFunction((prev) => document.querySelector('.plugin-grid') && document.querySelector('main') !== prev, previous);
  await page.evaluate('window.scrollTo(0, 0)');
  await page.waitForTimeout(400);
}

const mockReport = {
  admin: true,
  since: '2026-11-01T00:00:00.000Z',
  coverage: '本机直连和外部插件自带密钥的调用不计入。',
  total: { requests: 12874, unknownUsage: 3, unpriced: 12, input: 1834200, output: 912450, cacheHit: 6210330, cacheMiss: 410220, costCny: '38.2040' },
  accounts: [
    { id: 'a1', username: 'stepshot', displayName: '界面验收', requests: 9310, unknownUsage: 0, unpriced: 4, input: 1323020, output: 661010, cacheHit: 4487420, cacheMiss: 297920, costCny: '25.3100' },
    { id: 'a2', username: 'wanfeng', displayName: '林晚风', requests: 2411, unknownUsage: 0, unpriced: 0, input: 342362, output: 171181, cacheHit: 1162102, cacheMiss: 77152, costCny: '8.102' },
    { id: 'a3', username: 'chenyu', displayName: '一个名字特别长的显示名称用来检查折行', requests: 1153, unknownUsage: 3, unpriced: 8, input: 163826, output: 81863, cacheHit: 555746, cacheMiss: 36896, costCny: null },
    { id: 'a4', username: 'guest01', displayName: '访客', requests: 0, unknownUsage: 0, unpriced: 0, input: 0, output: 0, cacheHit: 0, cacheMiss: 0, costCny: '0.0000' },
  ],
  requests: [
    { id: 'r1', owner: 'a1', model: 'deepseek-chat', source: 'assistant', startedAt: '2026-12-06T03:21:00.000Z', tokens: { input: 182440, output: 12030 }, costCny: '0.4210', reason: null },
    { id: 'r2', owner: 'a1', model: 'deepseek-reasoner', source: 'tarot/interpret', startedAt: '2026-12-06T02:10:00.000Z', tokens: null, costCny: null, reason: 'usage_incomplete' },
  ],
  next: null,
  priceCard: {
    verifiedAt: '2026-12-01',
    source: 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing',
    models: {
      'deepseek-chat': { peak: { cacheHit: '0.5', cacheMiss: '2', output: '8' }, offPeak: { cacheHit: '0.1', cacheMiss: '0.4', output: '1.6' } },
      'deepseek-reasoner': { peak: { cacheHit: '0.5', cacheMiss: '2', output: '8' }, offPeak: { cacheHit: '0.1', cacheMiss: '0.4', output: '1.6' } },
    },
  },
};

async function seedPlugins(app, start, count) {
  const names = ['心绪手记', '梦境解读', '三步整理', '周报助手', '读书摘录', '旅行清单', '菜谱改写', '会议纪要', '邮件润色', '学习计划', '礼物灵感', '早安一句'];
  for (let index = start; index < start + count; index++) {
    const response = await fetch(app.server + '/api/plugins', {
      method: 'POST',
      headers: { Authorization: `Bearer ${app.owner.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'accept-' + String(index + 1).padStart(2, '0'),
        name: names[index],
        version: '1.0.0',
        description:
          index % 3 === 0
            ? '把零散的想法整理成清楚的下一步，语气温和，不下结论，适合在一天结束的时候使用。'
            : index % 3 === 1
              ? '整理成三条。'
              : '一个用来检查长名称与长描述在卡片里如何折行的合成插件描述，它会写得很长很长，用来确认卡片不会溢出。',
        icon: 'sparkles',
        capabilities: ['ai.text'],
        inputLabel: '想整理的内容',
        inputPlaceholder: '写点什么……',
        prompt: '你是一位温和的中文写作助手。根据用户的输入整理成三条可以执行的下一步，语言简洁。',
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(`写入合成插件失败 ${response.status}`);
  }
}

async function clearPlugins(app) {
  const list = await (await fetch(app.server + '/api/plugins', { headers: { Authorization: `Bearer ${app.owner.token}` } })).json();
  for (const plugin of list.plugins)
    await fetch(app.server + '/api/plugins/' + encodeURIComponent(plugin.id), {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${app.owner.token}` },
    });
}

const order = (page) =>
  page.evaluate(() => [...document.querySelectorAll('.plugin-item-draggable h2')].map((h) => h.textContent));
// 焦点所在元素的名字：优先读无障碍名称，图标按钮没有文字。
const focusText = (page) =>
  page.evaluate(() => {
    const el = document.activeElement;
    return (el?.getAttribute('aria-label') || el?.textContent || '').trim();
  });

async function runCombo(browser, app, combo, tag, count) {
  const { context, page, errors } = await freshPage(browser, app, combo);
  const record = { combo: `${combo.size[0]}x${combo.size[1]}:${combo.theme}`, round: tag, checks: 0 };
  const problems = [];
  const expect = (ok, message) => {
    record.checks++;
    if (!ok) problems.push(message);
  };
  const name = `${tag} ${record.combo}`;
  const shot = (id) => page.screenshot({ path: resolve(outputDir, `${id}-${tag}-${record.combo}.png`) });
  const width = combo.size[0];
  try {
    // ---------- 插件管理 ----------
    await openPlugins(page);
    const grid = await page.evaluate(() => ({
      columns: getComputedStyle(document.querySelector('.plugin-grid')).gridTemplateColumns.split(' ').length,
      cards: document.querySelectorAll('.plugin-item').length,
      custom: document.querySelectorAll('.plugin-item-draggable').length,
      count: document.querySelector('.plugins-count').textContent.replace(/\s+/g, ' ').trim(),
      dashed: document.querySelector('.plugin-add').textContent.replace(/\s+/g, ' ').trim(),
      mainKit: document.querySelector('main').classList.contains('page-kit'),
    }));
    record.plugins = grid;
    expect(grid.columns === (width > 1100 ? 3 : width > 768 ? 2 : 1), `${name} 插件网格 ${grid.columns} 列`);
    expect(grid.custom === count && grid.cards === count + 3, `${name} 插件卡片 ${grid.cards} 张，其中自定义 ${grid.custom} 张`);
    expect(grid.mainKit, `${name} 插件页没有使用通用页面组件`);
    if (count) expect(grid.count.startsWith(`${count + 3} 个插件`), `${name} 插件数量文字「${grid.count}」`);
    else expect(grid.dashed.startsWith('还没有自定义插件'), `${name} 没有自定义插件时虚线卡片写的是「${grid.dashed}」`);
    await shot('plugins');
    const layout = await page.evaluate(LAYOUT);
    record.layout = layout;
    if (layout.overflow > 1) problems.push(`${name} 插件页横向溢出 ${layout.overflow}px`);
    if (layout.small) problems.push(`${name} 插件页小于 12px 的文字 ${layout.small} 处 ${layout.smallSamples.join(' | ')}`);
    if (layout.clipped.length) problems.push(`${name} 插件页内容被裁切 ${layout.clipped.join(' | ')}`);

    if (count) {
      // 卡片菜单：四项操作，移除需要确认，取消与 Esc 之后焦点回到对应按钮。
      await page.locator('.plugin-more').first().click();
      await page.waitForSelector('.plugin-menu');
      const items = await page.evaluate(() => [...document.querySelectorAll('.plugin-menu > button')].map((b) => b.textContent.trim()));
      expect(items.join('/') === '许愿修改/上移/下移/移除', `${name} 卡片菜单 ${items.join('/')}`);
      await page.locator('.plugin-menu-danger').click();
      await page.waitForFunction(() => document.activeElement?.textContent.trim() === '取消');
      const confirm = await page.evaluate(() => document.querySelector('.plugin-menu-text')?.textContent.trim());
      expect(!!confirm?.includes('需要重新接入'), `${name} 移除确认文字「${confirm}」`);
      await page.locator('.plugin-menu button', { hasText: '取消' }).click();
      await page.waitForFunction(() => document.activeElement?.textContent.trim() === '移除');
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('.plugin-menu'));
      expect((await focusText(page)).includes('的更多操作'), `${name} 按 Esc 收起菜单后焦点在「${await focusText(page)}」`);
      // 上移：第二张自定义卡片上移后顺序改变，下移按钮在最后一张上禁用。
      const before = await order(page);
      await page.locator('.plugin-more').nth(1).click();
      await page.locator('.plugin-menu button', { hasText: '上移' }).click();
      await page.waitForFunction((prev) => JSON.stringify([...document.querySelectorAll('.plugin-item-draggable h2')].map((h) => h.textContent)) !== JSON.stringify(prev), before);
      const after = await order(page);
      record.reorder = [before[0], after[0]];
      expect(after[0] === before[1], `${name} 上移后第一张仍是「${after[0]}」`);
      await page.locator('.plugin-more').last().click();
      expect(await page.locator('.plugin-menu button', { hasText: '下移' }).isDisabled(), `${name} 最后一张卡片的「下移」没有禁用`);
      await page.keyboard.press('Escape');
      // 面板：打开后焦点落在输入框，关闭后回到工具栏按钮；JSON 写错时在面板里提示。
      await page.locator('.plugins-actions .secondary').click();
      await page.waitForSelector('#plugin-panel-wish');
      await page.waitForFunction(() => document.activeElement?.id === 'plugin-wish');
      expect(await page.locator('.plugins-actions .secondary').getAttribute('aria-expanded') === 'true', `${name} 许愿按钮没有标记为展开`);
      await shot('plugins-wish');
      await page.locator('#plugin-panel-wish .icon-btn').click();
      await page.waitForFunction(() => !document.querySelector('#plugin-panel-wish') && document.activeElement?.textContent.includes('许愿接入'));
      await page.locator('.plugins-actions .primary').click();
      await page.waitForSelector('#plugin-panel-editor');
      await page.waitForFunction(() => document.activeElement?.id === 'plugin-json');
      await page.locator('#plugin-json').fill('{');
      await page.locator('#plugin-panel-editor .primary').click();
      await page.waitForSelector('#plugin-panel-editor [role="alert"]');
      const editorError = await page.locator('#plugin-panel-editor [role="alert"]').textContent();
      expect(editorError.includes('JSON 格式有误'), `${name} JSON 写错时提示「${editorError}」`);
      await page.locator('#plugin-panel-editor .page-link').click();
      await page.waitForFunction(() => !document.querySelector('#plugin-panel-editor [role="alert"]'));
      await page.locator('#plugin-panel-editor .icon-btn').click();
      await page.waitForFunction(() => !document.querySelector('#plugin-panel-editor') && document.activeElement?.textContent.includes('接入自定义插件'));
      // 运行界面：从卡片打开插件，再关闭回到列表。
      await page.locator('.plugin-item-draggable .plugin-open').first().click();
      await page.waitForSelector('.plugin-run');
      const runTitle = await page.locator('.plugin-run h2').textContent();
      expect(runTitle.trim() === after[0], `${name} 运行界面的标题「${runTitle}」`);
      if (tag === 'normal' && (width === 1360 || width === 375)) {
        await shot('plugin-run');
      }
      await page.locator('.plugin-run .icon-btn').click();
      await page.waitForSelector('.plugin-grid');
    }

    // ---------- 通知中心 ----------
    await page.locator('details.notification-center > summary').click();
    await page.waitForSelector('details.notification-center[open] .notification-list');
    await page.waitForTimeout(450);
    const bell = await page.evaluate(() => {
      const scrim = document.querySelector('.notification-scrim');
      const list = document.querySelector('.notification-list');
      const rect = list.getBoundingClientRect();
      return {
        scrim: getComputedStyle(scrim).display,
        locked: document.body.style.overflow,
        animation: getComputedStyle(list).animationName,
        top: Math.round(rect.top),
        left: Math.round(rect.left),
        width: Math.round(rect.width),
        close: getComputedStyle(document.querySelector('.notification-close')).display,
      };
    });
    record.notification = bell;
    if (width <= 480) {
      expect(bell.scrim !== 'none' && bell.locked === 'hidden', `${name} 手机上通知面板没有遮罩或没有锁定滚动 ${JSON.stringify(bell)}`);
      expect(bell.animation === 'notification-panel-in' && bell.top <= 12 && bell.left <= 12, `${name} 手机上通知面板没有从屏幕上方滑下 ${JSON.stringify(bell)}`);
      expect(bell.close !== 'none', `${name} 手机上通知面板没有关闭按钮`);
      await shot('notification');
      await page.locator('.notification-close').click();
      await page.waitForFunction(() => !document.querySelector('details.notification-center').open && document.body.style.overflow !== 'hidden');
      // 铃铛按钮的文字只有未读数，读它的无障碍名称。
      const bellLabel = await page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? '');
      expect(bellLabel.includes('通知中心'), `${name} 关闭通知面板后焦点在「${bellLabel}」`);
      await page.locator('details.notification-center > summary').click();
      await page.waitForSelector('.notification-scrim');
      await page.locator('.notification-scrim').click({ position: { x: 20, y: combo.size[1] - 60 } });
      await page.waitForFunction(() => !document.querySelector('details.notification-center').open && document.body.style.overflow !== 'hidden');
    } else {
      expect(bell.scrim === 'none' && bell.locked !== 'hidden', `${name} 宽屏上通知列表仍是浮层 ${JSON.stringify(bell)}`);
      await page.locator('details.notification-center > summary').click();
      await page.waitForFunction(() => !document.querySelector('details.notification-center').open);
    }

    // ---------- 账号页：生成邀请码期间只有它自己的按钮禁用 ----------
    await fromSidebar(page, (scope) => scope.locator('button.profile').first());
    await page.waitForSelector('.account-grid');
    let release;
    const gate = new Promise((done) => (release = done));
    await page.route('**/api/auth/invitations', async (route) => {
      await gate;
      await route.continue().catch(() => {});
    });
    await page.getByRole('button', { name: '生成邀请码' }).click();
    await page.waitForTimeout(250);
    const busy = await page.evaluate(() =>
      Object.fromEntries(
        [...document.querySelectorAll('main button')]
          .filter((b) => b.textContent.trim())
          .map((b) => [b.textContent.trim(), b.disabled]),
      ),
    );
    record.accountBusy = busy;
    expect(busy['生成邀请码'] === true, `${name} 生成邀请码期间按钮没有禁用 ${JSON.stringify(busy)}`);
    expect(Object.entries(busy).filter(([text, disabled]) => text !== '生成邀请码' && disabled).length === 0, `${name} 生成邀请码期间其他按钮也被禁用 ${JSON.stringify(busy)}`);
    release();
    await page.waitForSelector('.invite-result code');
    await page.unroute('**/api/auth/invitations');
    const radius = await page.evaluate(() => {
      const token = getComputedStyle(document.documentElement).getPropertyValue('--radius-md').trim();
      return { token, box: getComputedStyle(document.querySelector('.invite-result')).borderTopLeftRadius };
    });
    record.inviteRadius = radius;
    expect(radius.token === radius.box, `${name} 邀请码框圆角 ${radius.box}，全局值 ${radius.token}`);
    if (tag === 'normal' && (width === 1360 || width === 375)) await shot('account');

    // ---------- 用量面板 ----------
    await page.route('**/api/usage*', (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(mockReport) })
        : route.continue(),
    );
    await fromSidebar(page, (scope) => scope.locator('button', { hasText: '连接与设置' }).first());
    await page.waitForSelector('.st-group');
    if (width <= 768) {
      await page.getByRole('button', { name: '打开设置分组' }).click();
      await page.locator('.page-section-panel.is-open .page-section-item', { hasText: '更新与用量' }).click();
    } else {
      await page.locator('.st-dir-item:visible, .st-tab:visible', { hasText: '更新与用量' }).first().click();
    }
    await page.waitForSelector('.usage-totals');
    const details = page.locator('.usage-panel details > summary');
    await details.nth(0).click();
    await details.nth(1).click();
    await page.locator('.usage-panel').scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    const usage = await page.evaluate(() => {
      const panel = document.querySelector('.usage-panel');
      return {
        numeric: getComputedStyle(document.querySelector('.usage-totals strong')).fontVariantNumeric,
        table: getComputedStyle(document.querySelector('.usage-table-scroll')).display,
        cards: getComputedStyle(document.querySelector('.usage-cards')).display,
        cardItems: document.querySelectorAll('.usage-cards > li').length,
        scroll: panel.scrollWidth - panel.clientWidth,
        // 第 4 个账户（访客）的「费用」。
        zero: document.querySelectorAll('.usage-cards')[0]?.children[3]?.querySelectorAll('dd')[4]?.textContent,
      };
    });
    record.usage = usage;
    expect(usage.numeric.includes('tabular-nums'), `${name} 用量数字没有等宽排列`);
    // 合成报告有 4 个账户、4 行单价，各显示一次。
    expect(usage.cardItems === 8, `${name} 用量卡片 ${usage.cardItems} 张`);
    if (width <= 768)
      expect(usage.table === 'none' && usage.cards !== 'none' && usage.scroll <= 1, `${name} 手机上用量表格没有改为卡片 ${JSON.stringify(usage)}`);
    else expect(usage.cards === 'none' && usage.table !== 'none', `${name} 宽屏上用量卡片没有隐藏 ${JSON.stringify(usage)}`);
    expect(usage.zero === '¥0', `${name} 零费用显示为「${usage.zero}」`);
    if (tag === 'normal' && (width === 1360 || width === 375)) await shot('usage');

    // ---------- 关注雷达 ----------
    await fromSidebar(page, (scope) => scope.locator('nav button', { hasText: RADAR }).first());
    await page.waitForSelector('.focus-radar');
    await page.waitForTimeout(400);
    const radar = await page.evaluate(() => ({
      accent: getComputedStyle(document.querySelector('.focus-radar')).getPropertyValue('--radar-accent').trim(),
      global: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
    }));
    record.radar = radar;
    expect(radar.accent === radar.global, `${name} 关注雷达主色 ${radar.accent}，全局 ${radar.global}`);
    if (tag === 'normal' && (width === 1360 || width === 375)) await shot('radar');

    expect(!errors.length, `${name} 出现脚本异常 ${errors.join(' | ')}`);
  } catch (error) {
    problems.push(`${name} 执行中断：${String(error?.message || error).split('\n')[0].slice(0, 300)}`);
  } finally {
    record.errors = errors;
    if (problems.length) record.failure = problems;
    issues.push(...problems);
    results.push(record);
    await context.close();
  }
}

// 服务器插件列表的读取过程。同步状态只在页面里显示，应用启动时就会读取一次，所以用全新的上下文并在打开页面前拦住请求。
async function syncProbe(browser, app, mode) {
  const out = {};
  const problems = [];
  const combo = { size: [1360, 900], theme: 'light' };
  const { context, page, errors } = await newContext(browser, app, combo);
  try {
    const pattern = '**/api/plugins';
    if (mode === 'slow') {
      let release;
      const gate = new Promise((done) => (release = done));
      await page.route(pattern, async (route) => {
        if (route.request().method() !== 'GET') return route.continue();
        await gate;
        await route.continue().catch(() => {});
      });
      await loadApp(page, app.server);
      await openPlugins(page);
      out.loading = await page.evaluate(() => ({
        status: document.querySelector('.plugins-count [role="status"]')?.textContent.trim() ?? '',
        cards: document.querySelectorAll('.plugin-item-draggable').length,
      }));
      await page.screenshot({ path: resolve(outputDir, 'plugins-syncing-normal-1360x900-light.png') });
      release();
      await page.waitForFunction(() => document.querySelectorAll('.plugin-item-draggable').length > 0, null, { timeout: 15000 });
      out.loaded = await page.evaluate(() => document.querySelector('.plugins-count').textContent.replace(/\s+/g, ' ').trim());
      if (out.loading.status !== '正在同步服务器上的插件…') problems.push(`同步中没有显示状态文字 ${JSON.stringify(out.loading)}`);
      if (!out.loaded.startsWith('15 个插件')) problems.push(`同步完成后数量文字「${out.loaded}」`);
    } else {
      await page.route(pattern, (route) =>
        route.request().method() !== 'GET'
          ? route.continue()
          : route.fulfill({ status: 503, contentType: 'application/json', body: '{}' }),
      );
      await loadApp(page, app.server);
      await openPlugins(page);
      await page.waitForSelector('.plugins-sync-error', { timeout: 15000 });
      await page.waitForTimeout(500);
      out.failed = await page.evaluate(() => ({
        text: document.querySelector('.plugins-sync-error').textContent.replace(/\s+/g, ' ').trim(),
        connected: !!document.querySelector('.connection-pill.connected'),
        builtin: document.querySelectorAll('.plugin-item[data-builtin="true"]').length,
        custom: document.querySelectorAll('.plugin-item-draggable').length,
      }));
      await page.screenshot({ path: resolve(outputDir, 'plugins-sync-error-normal-1360x900-light.png') });
      await page.unroute(pattern);
      await page.getByRole('button', { name: '重新同步' }).click();
      await page.waitForFunction(() => !document.querySelector('.plugins-sync-error') && document.querySelectorAll('.plugin-item-draggable').length > 0, null, { timeout: 15000 });
      out.recovered = true;
      if (!out.failed.connected) problems.push('插件列表读取失败时连接状态被清掉');
      if (!out.failed.text.includes('没有同步下来') || out.failed.builtin !== 3 || out.failed.custom !== 0)
        problems.push(`插件列表读取失败时的提示 ${JSON.stringify(out.failed)}`);
    }
    if (errors.length) problems.push(`插件同步过程出现脚本异常 ${errors.join(' | ')}`);
  } catch (error) {
    problems.push(`插件同步过程（${mode}）执行中断：${String(error?.message || error).split('\n')[0].slice(0, 300)}`);
  } finally {
    await context.close();
  }
  out.problems = problems;
  issues.push(...problems);
  return out;
}

let browser;
let app;
try {
  browser = await chromium.launch({ executablePath: chromePath, headless: true });
  app = await startOfflineApp({ repoRoot, distDir, tag: 'miscpages', pages: false });
  const sync = {};
  await seedPlugins(app, 0, 12);
  sync.slow = await syncProbe(browser, app, 'slow');
  sync.failed = await syncProbe(browser, app, 'failed');
  await clearPlugins(app);
  await seedPlugins(app, 0, 3);
  for (const combo of pick(ALL, process.argv[4])) await runCombo(browser, app, combo, 'normal', 3);
  await seedPlugins(app, 3, 9);
  for (const combo of [bySize(1360, 'light'), bySize(375, 'light'), bySize(320, 'dark')]) await runCombo(browser, app, combo, 'dense', 12);
  await clearPlugins(app);
  for (const combo of [bySize(1360, 'light'), bySize(375, 'light')]) await runCombo(browser, app, combo, 'empty', 0);
  results.push({ combo: 'plugin-sync', round: 'sync', slow: sync.slow, failed: sync.failed });
} catch (error) {
  console.error('启动或执行失败：', String(error?.message || error).slice(0, 400));
  process.exitCode = 2;
} finally {
  await app?.close().catch(() => {});
  await browser?.close().catch(() => {});
}
if (results.length) {
  await writeFile(
    resolve(outputDir, 'results.json'),
    JSON.stringify({ generatedAt: new Date().toISOString(), results, issues }, null, 1),
  );
  console.log(
    JSON.stringify(
      {
        records: results.length,
        issues,
        summary: results.map((r) => {
          const failed = r.failure?.length ?? (r.slow ? r.slow.problems.length + r.failed.problems.length : 0);
          return {
            record: `${r.round} ${r.combo}`,
            checks: r.checks ?? '-',
            plugins: r.plugins
              ? `${r.plugins.cards} 张卡片 ${r.plugins.columns} 列`
              : r.slow
                ? `同步 ${r.slow.loading?.status || '未捕获'} → ${r.slow.loaded}`
                : '',
            failure: failed || undefined,
          };
        }),
      },
      null,
      1,
    ),
  );
  if (issues.length) process.exitCode = 1;
}

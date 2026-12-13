// 内容页、应用导航和冷首屏的界面验收：进程内启动应用（临时数据目录 + 合成管理员 + 合成数据），
// 用无头 Chrome 按视口 × 主题矩阵打开真实页面，实际点击标签、对话、题目、抽牌流程、手记与图鉴，
// 读取页面里的状态、截图并记录客观度量。
// 分三轮：normal（常规数据，完整矩阵与全部检查）、dense（长列表与长文本，只看布局）、empty（没有数据，看空状态）。
// 检查项：没有横向溢出、小于 12px 的文字和被裁切的内容；联系人页与学习页第一次打开时显示加载骨架屏，读取失败时说明原因并可重试；
//        标签可以用方向键切换；
//        联系人：手机上从列表滑到聊天详情再返回，隐藏的一侧不可聚焦，未读数随之减少；回车发送消息；
//                添加联系人的表单能展开并提示错误；接受申请后联系人增加；地图默认不加载。
//        学习：打开课程后能看到题目；选择题可以提交并得到判题结果；错题可以展开重新练习；标签行滚动时吸顶。
//        塔罗：输入问题后才能开始抽牌，选满牌数后出现牌面与解读，保存后手记数增加；手记可以搜索、打开、返回和取消删除；
//              图鉴可以切换牌组、风格、搜索并打开牌面详情。
// 用法：node scripts/verification/pages-browser.mjs [dist目录] [输出目录] [视口:主题,...]
// 环境变量：ASTRAL_PLAYWRIGHT_MODULE 指向 playwright-core 入口（工作树未安装该依赖）；
//          ASTRAL_CHROME_PATH 可覆盖 Chrome 可执行文件路径；ASTRAL_PAGES_ROUNDS 只跑指定的几轮、ASTRAL_PAGES_RUNS 只跑指定的页面（调试用）。
// 退出码：0 正常；1 存在不符合检查项、页面脚本异常或外部请求；2 启动失败。
// 不读取 .env、不访问外网，应用与静态服务只监听 127.0.0.1；凭据全部为随机合成值，结束时清理临时数据目录。
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const distDir = resolve(process.argv[2] || resolve(repoRoot, 'dist'));
const outputDir = resolve(process.argv[3] || resolve(tmpdir(), 'astral-pages'));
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
const ROUNDS = [
  { data: 'normal', combos: pick(ALL, process.argv[4]), tag: 'normal' },
  {
    data: 'dense',
    combos: [bySize(1360, 'light'), bySize(375, 'light'), bySize(320, 'dark')],
    tag: 'dense',
  },
  { data: '', combos: [bySize(1360, 'light'), bySize(375, 'light')], tag: 'empty' },
];
// ASTRAL_PAGES_ROUNDS=normal,dense,empty 可以只跑其中几轮（调试用）。
const roundsFilter = (process.env.ASTRAL_PAGES_ROUNDS || '').trim();
const runsFilter = (process.env.ASTRAL_PAGES_RUNS || '').trim();
await mkdir(outputDir, { recursive: true });
const results = [];
const issues = [];
const ENTRIES = { social: /^联系人/, learning: /^打开插件 学习/, tarot: /^打开插件 塔罗/ };
// 这些容器本来就裁切装饰性的溢出内容（静心面板的月牙与地平线、图鉴里扇形摆放的牌面）。
const INTENTIONAL_CLIP = /^(tarot-moment|deck-intro)$/;

const LAYOUT = `(() => {
  const label = (el) => el.tagName.toLowerCase() + '.' + String(el.className?.baseVal ?? el.className).split(' ').slice(0, 2).join('.');
  const scope = document.querySelector('#tarot-panel')?.children[1] || document.querySelector('main');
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
    const names = String(el.className?.baseVal ?? el.className).split(' ');
    if (names.some((name) => ${INTENTIONAL_CLIP.toString()}.test(name))) continue;
    const cs = getComputedStyle(el);
    // The viewport must clip the closed, inert drawer translated fully offscreen.
    // Inspect open drawers and every other clipped element normally.
    if (cs.overflowX === 'clip' && el.classList.contains('page-section-viewport')) {
      const drawer = el.querySelector(':scope > .page-section-panel[aria-hidden="true"][inert]');
      if (drawer && drawer.getBoundingClientRect().left >= el.getBoundingClientRect().right - 1) continue;
    }
    // The phone chat clips its translated, inert list behind the visible detail pane.
    // Inspect overflow in the visible pane and the document independently.
    if (cs.overflowX === 'hidden' && el.matches('.social-chat[data-view="detail"]:not([data-anim])') &&
        el.querySelector(':scope > .social-list[inert][aria-hidden="true"]') && Math.abs(el.scrollLeft) <= 1) continue;
    if (cs.overflowX === 'auto' || cs.overflowX === 'scroll') continue;
    if (cs.overflowX !== 'visible' && cs.textOverflow !== 'ellipsis')
      clipped.push(label(el) + ' ' + el.scrollWidth + '>' + el.clientWidth);
  }
  return {
    overflow: document.documentElement.scrollWidth - innerWidth,
    height: document.documentElement.scrollHeight,
    small, smallSamples, clipped: clipped.slice(0, 5),
  };
})()`;

async function openPage(page, id) {
  const phone = await page.evaluate(() => matchMedia('(max-width: 768px)').matches);
  const previous = await page.evaluateHandle(() => document.querySelector('main'));
  await navTo(page, ENTRIES[id], phone);
  if (phone)
    await page.waitForFunction(() => !document.querySelector('aside.sidebar')?.classList.contains('open'));
  await page.waitForFunction((prev) => document.querySelector('main') && document.querySelector('main') !== prev, previous);
  const ready = { social: '.social-page', learning: '.learning-page', tarot: '#tarot-panel' };
  await page.locator(ready[id]).waitFor();
  await page.evaluate('window.scrollTo(0, 0)');
}

// 读取过程的三种状态：加载中显示骨架屏，读取失败时说明原因并提供重试，重试后恢复。
// 学习记录有 15 秒的读取缓存，第二次打开会直接显示数据，所以每项检查都用全新的浏览器上下文，保证页面是第一次打开。
// 只在常规数据那一轮开始前各检查一次。
const LOAD_PROBES = [
  {
    id: 'social',
    pattern: '**/api/social/overview',
    error: '.social-panel .page-error',
    retry: '重试',
    ready: '.social-conv',
    loading: `({ skeleton: !!document.querySelector('.social-skeleton[role="status"]'), ready: !!document.querySelector('.social-conv') })`,
    failed: `({ text: document.querySelector('.social-panel .page-error')?.textContent.trim() ?? '', rows: document.querySelectorAll('.social-conv').length })`,
    check: (state) => state.text.includes('联系人加载失败') && state.text.includes('重试') && state.rows === 0,
  },
  {
    id: 'learning',
    pattern: '**/api/learning/lessons*',
    error: '.learning-page .page-alert',
    retry: '重新加载',
    ready: '.learning-record-row',
    loading: `({ skeleton: !!document.querySelector('.learning-skeleton'), ready: !!document.querySelector('.learning-record-row') })`,
    failed: `({ text: document.querySelector('.learning-page .page-alert')?.textContent.trim() ?? '', noData: document.querySelector('main').textContent.includes('还没有学习记录'), failedState: document.querySelector('main').textContent.includes('学习记录没有加载出来'), records: document.querySelectorAll('.learning-record-row').length })`,
    check: (state) => state.text.length > 4 && state.text.includes('学习记录读取失败') &&
      !state.noData && state.failedState && state.records === 0,
  },
];
const EXPECT = (problems) => (ok, message) => !ok && problems.push(message);

async function freshPage(browser, app) {
  const context = await browser.newContext({
    viewport: { width: 1360, height: 900 },
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    colorScheme: 'light',
  });
  await signInContext(context, { server: app.server, owner: app.owner, theme: 'light', autoSync: true });
  await context.route('**/*', (route) => new URL(route.request().url()).origin === app.server
    ? route.continue() : route.abort());
  const page = await context.newPage();
  const errors = [];
  // 这里只记录脚本异常；故意制造的失败请求会在控制台留下记录，不算页面异常。
  page.on('pageerror', (e) => errors.push(String(e.message).slice(0, 200)));
  await page.goto(app.server + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.workspace', { timeout: 20000 });
  await page.waitForTimeout(800);
  return { context, page, errors };
}

async function loadProbe(browser, app, spec, problems) {
  const out = {};
  const expect = EXPECT(problems);
  // 先打开另一个页面，再第一次打开要检查的页面。
  const open = (page) => openPage(page, spec.id === 'tarot' ? 'learning' : 'tarot').then(() => openPage(page, spec.id));
  {
    const { context, page, errors } = await freshPage(browser, app);
    try {
      let release;
      const gate = new Promise((done) => (release = done));
      await page.route(spec.pattern, async (route) => {
        await gate;
        await route.continue().catch(() => {});
      });
      await open(page);
      out.loading = await page.evaluate(spec.loading);
      release();
      await page.unroute(spec.pattern);
      expect(out.loading.skeleton && !out.loading.ready, `${spec.id} 加载中 ${JSON.stringify(out.loading)}`);
      await page.waitForSelector(spec.ready, { timeout: 20000 });
    } finally {
      await context.close();
    }
    expect(!errors.length, `${spec.id} 加载过程出现脚本异常 ${errors.join(' | ')}`);
  }
  {
    const { context, page, errors } = await freshPage(browser, app);
    try {
      await page.route(spec.pattern, (route) =>
        route.fulfill({ status: 503, contentType: 'application/json', body: '{}' }),
      );
      await open(page);
      await page.waitForSelector(spec.error, { timeout: 15000 });
      await page.waitForTimeout(500);
      out.failed = await page.evaluate(spec.failed);
      await page.screenshot({ path: resolve(outputDir, `${spec.id}-error-normal-1360x900-light.png`) });
      await page.unroute(spec.pattern);
      expect(spec.check(out.failed), `${spec.id} 读取失败 ${JSON.stringify(out.failed)}`);
      await page.getByRole('button', { name: spec.retry, exact: true }).first().click();
      await page.waitForSelector(spec.ready, { timeout: 20000 });
      out.recovered = true;
    } finally {
      await context.close();
    }
    expect(!errors.length, `${spec.id} 读取失败时出现脚本异常 ${errors.join(' | ')}`);
  }
  return out;
}

async function scrollAwayFixed(page) {
  await page.evaluate('window.scrollTo(0, 0)');
  await page.addStyleTag({ content: '.mobile-bottom-nav{display:none!important}' });
  await page.waitForTimeout(250);
}

const PHONE_SECTIONS = {
  'social-tab-contacts': '联系人',
  'social-tab-map': '地图',
  'learning-tab-review': '今日复习',
  'learning-tab-learn': '知识卡片',
  'learning-tab-wrong': '错题本',
  'tarot-tab-gallery': '图鉴',
  'tarot-tab-history': '手记',
};
async function selectTab(page, id) {
  const tab = page.locator(`#${id}`);
  if (await tab.isVisible()) return tab.click();
  await page.locator('.page-section-trigger').click();
  const item = page.locator('.page-section-panel.is-open .page-section-item').filter({
    has: page.locator('b').getByText(PHONE_SECTIONS[id], { exact: true }),
  });
  await item.click();
  await page.locator('.page-section-panel').first().waitFor({ state: 'hidden' });
}
async function tabKeys(page, from, to) {
  const fromTab = page.locator(`#${from}`);
  const phone = !(await fromTab.isVisible());
  if (phone) await selectTab(page, to);
  else {
    await fromTab.focus();
    await page.keyboard.press('ArrowRight');
  }
  await page.waitForTimeout(900);
  return page.evaluate(
    ([a, b, phone]) => ({
      selected: document.getElementById(b)?.getAttribute('aria-selected'),
      focused: document.activeElement?.id === b,
      previous: document.getElementById(a)?.getAttribute('aria-selected'),
      phone,
    }),
    [from, to, phone],
  );
}

const text = (selector) => `document.querySelector(${JSON.stringify(selector)})?.textContent.trim() ?? null`;

// Sample the layout in the same frame in which the sliding pane and its scroll
// bounds have settled. Chromium counts the transformed pane in scrollWidth during the slide.
async function settledSocialDetail(page) {
  const measurement = await page.waitForFunction(`(() => {
    const chat = document.querySelector('.social-chat[data-view="detail"]:not([data-anim])');
    const detail = chat?.querySelector('.social-detail');
    if (!detail || detail.getAnimations().some((animation) => animation.pending || animation.playState === 'running')) return false;
    const pane = detail.getBoundingClientRect();
    const bounds = chat.getBoundingClientRect();
    if (!pane.width || pane.left < bounds.left - 1 || pane.right > bounds.right + 1 ||
        Math.abs(chat.scrollLeft) > 1) return false;
    return ${LAYOUT};
  })()`, null, { timeout: 5000 }).catch(async (error) => {
    const state = await page.locator('.social-chat').evaluate((chat) => {
      const pane = chat.querySelector('.social-detail');
      const bounds = chat.getBoundingClientRect();
      const detail = pane?.getBoundingClientRect();
      return {
        state: chat.dataset.view,
        animation: chat.dataset.anim,
        left: bounds.left,
        right: bounds.right,
        detailLeft: detail?.left,
        detailRight: detail?.right,
        scrollWidth: chat.scrollWidth,
        clientWidth: chat.clientWidth,
        scrollLeft: chat.scrollLeft,
      };
    });
    throw new Error(`${error.message} ${JSON.stringify(state)}`);
  });
  try {
    return await measurement.jsonValue();
  } finally {
    await measurement.dispose();
  }
}

// ---------- 联系人 ----------
async function social(page, ctx) {
  const out = ctx.out;
  await page.waitForSelector('.social-page', { timeout: 20000 });
  await page.waitForFunction(() => !document.querySelector('.social-skeleton'), null, { timeout: 20000 });
  await page.waitForTimeout(600);
  out.layout = await page.evaluate(LAYOUT);
  out.list = await page.evaluate(() => {
    const badge = document.querySelector('#social-tab-chat .page-badge');
    return {
      rows: document.querySelectorAll('.social-conv').length,
      unread: Number(/\d+/.exec(badge?.getAttribute('aria-label') || '')?.[0] || 0),
      view: document.querySelector('.social-chat')?.dataset.view ?? null,
      detailInert: document.querySelector('.social-detail')?.inert ?? null,
      detailHidden: document.querySelector('.social-detail')?.getAttribute('aria-hidden') ?? null,
    };
  });
  await page.screenshot({ path: resolve(outputDir, `social-list-${ctx.name}.png`) });
  if (ctx.mode === 'normal') {
    ctx.expect(out.list.rows >= 4, `对话数量 ${out.list.rows}`);
    if (ctx.phone)
      ctx.expect(
        out.list.view === 'list' && out.list.detailInert === true && out.list.detailHidden === 'true',
        `手机初始状态 ${JSON.stringify(out.list)}`,
      );
    else ctx.expect(out.list.view === 'list', `初始视图 ${out.list.view}`);
    if (ctx.mode === 'normal' && !ctx.phone) {
      await scrollAwayFixed(page);
      await page.screenshot({ path: resolve(outputDir, `social-full-${ctx.name}.png`), fullPage: true });
    }
  }
  if (ctx.mode === 'empty') {
    out.empty = await page.evaluate(() => ({
      chat: document.querySelector('.social-panel .page-empty')?.textContent.trim() ?? '',
      rows: document.querySelectorAll('.social-conv').length,
    }));
    ctx.expect(out.empty.rows === 0 && out.empty.chat.includes('还没有联系人'), `联系人空状态 ${out.empty.chat}`);
    await page.getByRole('button', { name: '添加朋友', exact: true }).first().click();
    await page.waitForSelector('#contact-username', { state: 'visible', timeout: 5000 });
    ctx.expect(await page.locator('#contact-username').isVisible(), '空状态下无法展开添加联系人');
    await page.screenshot({ path: resolve(outputDir, `social-empty-${ctx.name}.png`) });
    await page.getByRole('button', { name: '收起添加联系人' }).click();
    await selectTab(page, 'social-tab-contacts');
    await page.waitForTimeout(600);
    out.empty.contacts = await page.evaluate(() => document.querySelector('.social-panel .page-empty')?.textContent.trim() ?? '');
    ctx.expect(!!out.empty.contacts, '联系人分页没有空状态');
    await page.screenshot({ path: resolve(outputDir, `social-contacts-${ctx.name}.png`) });
    return out;
  }
  if (ctx.mode !== 'normal') {
    await page.locator('.social-conv').first().click();
    await page.waitForTimeout(900);
    await page.locator('.social-msgs').evaluate((el) => (el.scrollTop = el.scrollHeight));
    await page.waitForTimeout(300);
    await page.screenshot({ path: resolve(outputDir, `social-dense-detail-${ctx.name}.png`) });
    out.detail = await page.evaluate(() => ({
      messages: document.querySelectorAll('.social-msg').length,
      view: document.querySelector('.social-chat')?.dataset.view ?? null,
      listInert: document.querySelector('.social-list')?.inert ?? null,
      listHidden: document.querySelector('.social-list')?.getAttribute('aria-hidden') ?? null,
    }));
    ctx.expect(out.detail.view === 'detail', `打开对话后 ${out.detail.view}`);
    if (ctx.phone)
      ctx.expect(out.detail.listInert === true && out.detail.listHidden === 'true', '聊天详情打开时列表仍可操作');
    out.after = ctx.phone ? await settledSocialDetail(page) : await page.evaluate(LAYOUT);
    return out;
  }
  // 1. 打开第一段对话：出现消息，未读数减少；手机上详情滑入、列表隐藏，返回后焦点回到原来的对话。
  // 同一轮里前面的组合可能已经读完了未读消息：有未读的对话时检查未读数减少，否则只检查能否打开。
  const unreadRow = page.locator('.social-conv', { has: page.locator('.page-badge') }).first();
  const hasUnread = !!(await unreadRow.count());
  const first = hasUnread ? unreadRow : page.locator('.social-conv').first();
  await first.click();
  await page.waitForTimeout(900);
  out.detail = await page.evaluate(() => {
    const badge = document.querySelector('#social-tab-chat .page-badge');
    return {
      messages: document.querySelectorAll('.social-msg').length,
      unread: Number(/\d+/.exec(badge?.getAttribute('aria-label') || '')?.[0] || 0),
      title: document.querySelector('.social-detail-id h2')?.textContent ?? '',
      view: document.querySelector('.social-chat')?.dataset.view ?? null,
      listInert: document.querySelector('.social-list')?.inert ?? null,
      listHidden: document.querySelector('.social-list')?.getAttribute('aria-hidden') ?? null,
      anim: document.querySelector('.social-chat')?.dataset.anim ?? '',
    };
  });
  ctx.expect(out.detail.messages >= 1, `打开对话后消息数 ${out.detail.messages}`);
  out.unreadChecked = hasUnread;
  if (hasUnread)
    ctx.expect(out.detail.unread < out.list.unread, `未读数没有减少（${out.list.unread} → ${out.detail.unread}）`);
  await page.locator('.social-msgs').evaluate((el) => (el.scrollTop = el.scrollHeight));
  await page.waitForTimeout(300);
  await page.screenshot({ path: resolve(outputDir, `social-detail-${ctx.name}.png`) });
  if (ctx.phone) {
    ctx.expect(
      out.detail.view === 'detail' && out.detail.anim === '' && out.detail.listInert === true && out.detail.listHidden === 'true',
      `聊天详情 ${JSON.stringify(out.detail)}`,
    );
    out.backFocus = await page.evaluate(() => document.activeElement?.getAttribute('aria-label'));
    ctx.expect(out.backFocus === '返回联系人列表', `打开详情后焦点在 ${out.backFocus}`);
    out.during = await settledSocialDetail(page);
    ctx.expect(out.during.overflow <= 1, `聊天详情横向溢出 ${out.during.overflow}px`);
  }
  // 2. 回车发送，Shift+回车换行。
  const body = `验收消息 ${Date.now()}`;
  await page.locator('.social-composer textarea').fill(body);
  await page.locator('.social-composer textarea').press('Shift+Enter');
  out.shiftEnter = await page.locator('.social-composer textarea').inputValue();
  ctx.expect(out.shiftEnter.includes('\n'), 'Shift+回车没有换行');
  await page.locator('.social-composer textarea').press('Enter');
  await page.waitForTimeout(900);
  out.sent = await page.evaluate(
    (value) => ({
      count: [...document.querySelectorAll('.social-msg.is-mine .social-bubble')].filter((el) => el.textContent.includes(value)).length,
      draft: document.querySelector('.social-composer textarea')?.value,
    }),
    body,
  );
  ctx.expect(out.sent.count === 1 && out.sent.draft === '', `发送结果 ${JSON.stringify(out.sent)}`);
  if (ctx.phone) {
    await page.getByRole('button', { name: '返回联系人列表' }).click();
    await page.waitForTimeout(900);
    out.closed = await page.evaluate(() => ({
      view: document.querySelector('.social-chat')?.dataset.view ?? null,
      anim: document.querySelector('.social-chat')?.dataset.anim ?? '',
      detailInert: document.querySelector('.social-detail')?.inert ?? null,
      focused: document.activeElement?.id.startsWith('social-conv-'),
    }));
    ctx.expect(
      out.closed.view === 'list' && out.closed.anim === '' && out.closed.detailInert === true && out.closed.focused,
      `返回列表 ${JSON.stringify(out.closed)}`,
    );
  }
  // 3. 方向键切换标签。
  out.keys = await tabKeys(page, 'social-tab-chat', 'social-tab-contacts');
  ctx.expect(out.keys.selected === 'true' && (out.keys.phone || out.keys.focused) && out.keys.previous === 'false', `方向键切换 ${JSON.stringify(out.keys)}`);
  await page.waitForTimeout(500);
  out.contacts = await page.evaluate(() => ({
    tab: document.querySelector('.social-panel')?.dataset.tab,
    cards: document.querySelectorAll('.social-contact').length,
    requests: document.querySelectorAll('.social-rows .social-row').length,
  }));
  ctx.expect(out.contacts.tab === 'contacts' && out.contacts.cards >= 1 && out.contacts.requests >= 1, `联系人页 ${JSON.stringify(out.contacts)}`);
  await page.screenshot({ path: resolve(outputDir, `social-contacts-${ctx.name}.png`) });
  // 4. 添加联系人：空用户名提示错误。
  await page.getByRole('button', { name: '添加朋友', exact: true }).first().click();
  await page.waitForSelector('#contact-username', { state: 'visible', timeout: 5000 });
  await page.locator('.social-add').getByRole('button', { name: '发送申请' }).click();
  await page.waitForTimeout(400);
  // 表单使用浏览器自带的必填校验：空用户名不会被提交。
  out.addError = await page.evaluate(() => {
    const input = document.getElementById('contact-username');
    return { missing: input?.validity.valueMissing ?? false, submitted: !!document.querySelector('.social-add .page-field-error') };
  });
  ctx.expect(out.addError.missing, '空用户名时表单没有拦住提交');
  await page.getByRole('button', { name: '收起添加联系人' }).click();
  // 5. 接受一份申请：申请减少一位，联系人增加一位。
  // 待处理的申请只有几份，同一轮里前面的组合接受过之后就不再重复检查。
  const accept = page.getByRole('button', { name: /^接受 / }).first();
  out.accepted = 'skipped';
  if (await accept.count()) {
    await accept.click();
    await page.waitForTimeout(900);
    out.accepted = await page.evaluate(() => ({
      cards: document.querySelectorAll('.social-contact').length,
      requests: document.querySelectorAll('.social-rows .social-row').length,
    }));
    ctx.expect(
      out.accepted.cards === out.contacts.cards + 1 && out.accepted.requests === out.contacts.requests - 1,
      `接受申请 ${JSON.stringify(out.accepted)}`,
    );
  }
  // 6. 地图：默认不加载地图（不产生外部请求）。
  await selectTab(page, 'social-tab-map');
  await page.waitForTimeout(700);
  out.map = await page.evaluate(() => ({
    tab: document.querySelector('.social-panel')?.dataset.tab,
    placeholder: !!document.querySelector('.social-map-placeholder'),
    tiles: document.querySelectorAll('.social-map .leaflet-tile').length,
  }));
  ctx.expect(out.map.tab === 'map' && out.map.placeholder && out.map.tiles === 0, `地图 ${JSON.stringify(out.map)}`);
  await page.screenshot({ path: resolve(outputDir, `social-map-${ctx.name}.png`) });
  return out;
}

// ---------- 学习 ----------
async function learning(page, ctx) {
  const out = ctx.out;
  await page.waitForSelector('.learning-page', { timeout: 20000 });
  await page.waitForFunction(() => !document.querySelector('.learning-skeleton'), null, { timeout: 20000 });
  await page.waitForTimeout(600);
  out.layout = await page.evaluate(LAYOUT);
  out.top = await page.evaluate(() => ({
    records: document.querySelectorAll('.learning-record-row').length,
    tab: document.querySelector('.learning-panel')?.id,
    selected: document.getElementById('learning-tab-learn')?.getAttribute('aria-selected'),
  }));
  await page.screenshot({ path: resolve(outputDir, `learning-top-${ctx.name}.png`) });
  ctx.expect(await page.locator('.learning-tab').allTextContents().then((tabs) =>
    tabs.length === 3 && tabs[0] === '今日复习' && tabs[1] === '知识卡片' && tabs[2].startsWith('错题本')),
    '学习栏目或顺序不正确');
  if (ctx.mode === 'empty') {
    await selectTab(page, 'learning-tab-review');
    await page.getByText('当前没有待复习的题目').waitFor();
    await selectTab(page, 'learning-tab-learn');
    out.empty = await page.evaluate(() => ({
      records: document.querySelector('.learning-records .learning-empty')?.textContent.trim() ?? '',
      title: document.querySelector('.learning-head h1')?.textContent,
    }));
    ctx.expect(out.empty.records.includes('还没有学习记录'), `学习记录空状态 ${out.empty.records}`);
    await selectTab(page, 'learning-tab-wrong');
    await page.waitForTimeout(600);
    out.empty.wrong = await page.evaluate(() => document.querySelector('.learning-panel .learning-empty')?.textContent.trim() ?? '');
    ctx.expect(out.empty.wrong.includes('错题本是空的'), `错题本空状态 ${out.empty.wrong}`);
    await page.screenshot({ path: resolve(outputDir, `learning-wrong-${ctx.name}.png`) });
    return out;
  }
  if (ctx.mode === 'dense') {
    await page.evaluate(() => {
      const el = document.querySelector('.learning-records');
      window.scrollTo(0, el.getBoundingClientRect().top + scrollY - 80);
    });
    await page.waitForTimeout(400);
    out.records = await page.evaluate(LAYOUT);
    await page.screenshot({ path: resolve(outputDir, `learning-dense-records-${ctx.name}.png`) });
    return out;
  }
  ctx.expect(out.top.records >= 3, `学习记录 ${out.top.records} 条`);
  const filters = page.getByRole('button', { name: '筛选学习内容' });
  await filters.click();
  await page.getByLabel('只看来自探索').check();
  ctx.expect(await page.locator('.learning-record-row').count() === 1 &&
    await page.locator('.learning-source').innerText() === '来自探索', '探索来源筛选错误');
  await page.getByRole('button', { name: '清除筛选' }).click();
  ctx.expect(await page.locator('.learning-record-row').count() === out.top.records, '清空筛选未恢复课程');
  await selectTab(page, 'learning-tab-review');
  await page.locator('.learning-wrong-item').first().waitFor();
  const review = page.locator('.learning-wrong-item');
  ctx.expect(await review.count() <= 5 && await page.locator('.learning-wrong-item[data-resolved="true"]').count() === 0,
    '今日复习只应展示最多五道待复习题');
  await page.locator('.learning-panel').evaluate((panel) => Promise.all(panel.getAnimations().map((a) => a.finished)));
  await page.screenshot({ path: resolve(outputDir, `review-${ctx.name}.png`) });
  await selectTab(page, 'learning-tab-learn');
  // 1. 空主题不能生成。
  await page.getByRole('button', { name: '生成新的讲解' }).click();
  out.formDisabled = await page
    .locator('.learning-form')
    .getByRole('button', { name: '生成讲解与练习' })
    .isDisabled();
  ctx.expect(out.formDisabled, '没有填写主题时也可以生成');
  await page.getByRole('button', { name: '收起表单' }).click();
  // 2. 打开课程，作答一道还没答过的选择题。
  await page.locator('.learning-record-row').first().click();
  await page.waitForTimeout(1200);
  out.lesson = await page.evaluate(() => ({
    states: [...document.querySelectorAll('.learning-q')].map((q) => q.dataset.state + ':' + q.querySelectorAll('.learning-option').length).join(' '),
    title: document.getElementById('learning-lesson-title')?.textContent.trim() ?? '',
    questions: document.querySelectorAll('.learning-q').length,
    open: document.querySelectorAll('.learning-record-row[aria-current="true"]').length,
  }));
  ctx.expect(!!out.lesson.title && out.lesson.questions >= 2 && out.lesson.open === 1, `课程 ${JSON.stringify(out.lesson)}`);
  await page.evaluate(() => {
    const q = document.querySelector('.learning-q[data-state="none"] .learning-option');
    q?.scrollIntoView({ block: 'center', behavior: 'instant' });
  });
  await page.waitForTimeout(300);
  const pending = () =>
    page.locator('.learning-q[data-state="none"]').filter({ has: page.locator('.learning-option') }).first();
  // 同一轮里前面的组合已经答过这些题时，先点「重新作答」再作答。
  if (!(await pending().count())) {
    await page.locator('.learning-q .learning-feedback .page-link').first().click();
    await page.waitForTimeout(500);
  }
  const unanswered = pending();
  // 先记住这道题的元素：提交后它不再是「未作答」，按状态查找会失效。
  const question = await unanswered.elementHandle();
  await unanswered.locator('.learning-option').first().click();
  await unanswered.locator('.learning-q-actions .primary').click();
  await page.waitForTimeout(1200);
  out.answer = await question.evaluate((q) => ({
    state: q.dataset.state,
    feedback: q.querySelector('.learning-feedback')?.textContent.trim() ?? '',
    submit: q.querySelectorAll('.learning-q-actions .primary').length,
    disabledOptions: q.querySelectorAll('.learning-option input:disabled').length,
  }));
  ctx.expect(
    ['correct', 'wrong'].includes(out.answer.state) && /100 \/ 100|0 \/ 100/.test(out.answer.feedback) && out.answer.submit === 0,
    `判题结果 ${JSON.stringify(out.answer)}`,
  );
  await page.screenshot({ path: resolve(outputDir, `learning-lesson-${ctx.name}.png`) });
  await page.locator('.learning-q .learning-feedback .page-link').first().click();
  await page.waitForTimeout(400);
  out.retry = await page.evaluate(() => {
    const q = document.querySelector('.learning-q');
    return { state: q?.dataset.state, submit: q?.querySelectorAll('.learning-q-actions .primary').length };
  });
  ctx.expect(out.retry.state === 'none' && out.retry.submit === 1, `重新作答 ${JSON.stringify(out.retry)}`);
  // 3. 标签行吸顶，方向键切到错题本，展开重新练习。
  await page.evaluate(() => window.scrollBy({ top: 700, behavior: 'instant' }));
  await page.waitForTimeout(400);
  out.sticky = await page.evaluate(() => Math.round(document.querySelector('.learning-tabbar')?.getBoundingClientRect().top ?? -1));
  if (!ctx.phone) ctx.expect(out.sticky === 0, `标签行吸顶位置 ${out.sticky}`);
  out.keys = await tabKeys(page, 'learning-tab-learn', 'learning-tab-wrong');
  ctx.expect(out.keys.selected === 'true' && (out.keys.phone || out.keys.focused), `方向键切换 ${JSON.stringify(out.keys)}`);
  await page.waitForTimeout(600);
  out.wrong = await page.evaluate(() => ({
    items: document.querySelectorAll('.learning-wrong-list > li').length,
    practice: document.querySelectorAll('.learning-wrong-practice').length,
  }));
  ctx.expect(out.wrong.items >= 1 && out.wrong.practice === 0, `错题本 ${JSON.stringify(out.wrong)}`);
  await page.getByRole('button', { name: '重新练习' }).first().click();
  await page.waitForTimeout(600);
  out.practice = await page.locator('.learning-wrong-practice').count();
  ctx.expect(out.practice === 1, `重新练习展开了 ${out.practice} 处`);
  await page.screenshot({ path: resolve(outputDir, `learning-wrong-${ctx.name}.png`) });
  return out;
}

// ---------- 塔罗 ----------
async function tarot(page, ctx) {
  const out = ctx.out;
  await page.waitForSelector('.tarot-head', { state: 'attached', timeout: 20000 });
  await page.waitForTimeout(700);
  out.draw = await page.evaluate(() => ({
    title: document.querySelector('.tarot-title')?.textContent.trim() ?? '',
    tabs: [...document.querySelectorAll('.tarot-tab')].map((t) => t.textContent.trim()).join(' '),
    selected: document.querySelector('.tarot-tab[aria-selected="true"]')?.id,
    panel: document.getElementById('tarot-panel')?.getAttribute('aria-labelledby'),
    startDisabled: document.querySelector('.tarot-card-foot .primary')?.disabled ?? null,
  }));
  out.layout = await page.evaluate(LAYOUT);
  await page.screenshot({ path: resolve(outputDir, `tarot-draw-${ctx.name}.png`) });
  ctx.expect(
    out.draw.title.length > 4 && /抽牌/.test(out.draw.tabs) && /图鉴\s*78/.test(out.draw.tabs) && out.draw.selected === 'tarot-tab-tarot' && out.draw.panel === 'tarot-tab-tarot',
    `抽牌页 ${JSON.stringify(out.draw)}`,
  );
  if (ctx.mode === 'empty') {
    ctx.expect(/手记\s*0/.test(out.draw.tabs), `没有数据时的手记数 ${out.draw.tabs}`);
    await selectTab(page, 'tarot-tab-history');
    await page.waitForSelector('.tarot-history', { timeout: 10000 });
    await page.waitForTimeout(500);
    out.emptyHistory = await page.evaluate(() => document.querySelector('.tarot-history .page-empty')?.textContent.trim() ?? '');
    ctx.expect(out.emptyHistory.includes('你的故事，从第一张牌开始'), `手记空状态 ${out.emptyHistory}`);
    await page.screenshot({ path: resolve(outputDir, `tarot-history-${ctx.name}.png`) });
    await page.getByRole('button', { name: '开始一次抽牌' }).click();
    await page.waitForTimeout(900);
    out.emptyStart = await page.evaluate(() => document.querySelector('.tarot-tab[aria-selected="true"]')?.id);
    ctx.expect(out.emptyStart === 'tarot-tab-tarot', `空状态的开始抽牌去了 ${out.emptyStart}`);
    return out;
  }
  if (ctx.mode === 'dense') {
    await selectTab(page, 'tarot-tab-history');
    await page.waitForSelector('.tarot-notes', { timeout: 10000 });
    await page.waitForTimeout(600);
    out.history = await page.evaluate(() => document.querySelectorAll('.tarot-note').length);
    ctx.expect(out.history >= 20, `手记数量 ${out.history}`);
    out.dense = await page.evaluate(LAYOUT);
    await scrollAwayFixed(page);
    await page.screenshot({ path: resolve(outputDir, `tarot-dense-history-${ctx.name}.png`), fullPage: true });
    return out;
  }
  // 1. 抽牌流程：输入问题 → 开始 → 选满三张 → 牌面与解读 → 保存到手记。
  ctx.expect(out.draw.startDisabled === true, '没有问题时也可以开始抽牌');
  const before = Number(/手记\s*(\d+)/.exec(out.draw.tabs)?.[1] || 0);
  await page.locator('#question').fill('验收用的问题：接下来先做哪一件事？');
  await page.locator('.tarot-card-foot .primary').click();
  await page.waitForTimeout(600);
  out.drawing = await page.evaluate(() => ({
    phase: document.querySelector('.tarot-draw-page')?.dataset.phase,
    enabled: document.querySelectorAll('.fan-card:not(:disabled)').length,
  }));
  ctx.expect(out.drawing.phase === 'drawing' && out.drawing.enabled === 7, `抽牌 ${JSON.stringify(out.drawing)}`);
  await page.evaluate(() => document.querySelector('.card-fan')?.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await page.screenshot({ path: resolve(outputDir, `tarot-drawing-${ctx.name}.png`) });
  // 宽屏下牌堆里的牌相互叠放，手机上排成互不遮挡的网格：网格里用真实的点击，叠放时直接触发该牌的点击。
  for (const n of [1, 4, 6]) {
    if (ctx.phone) await page.locator(`.fan-card:nth-child(${n})`).click();
    else await page.locator(`.fan-card:nth-child(${n})`).evaluate((el) => el.click());
    await page.waitForTimeout(250);
  }
  await page.waitForTimeout(1100);
  out.revealed = await page.evaluate(() => ({
    phase: document.querySelector('.tarot-draw-page')?.dataset.phase,
    cards: document.querySelectorAll('.tarot-result .face-wrap').length,
    reading: document.querySelector('.tarot-reading')?.getAttribute('aria-label') ?? '',
    quote: document.querySelector('.tarot-quote')?.textContent ?? '',
    momentHidden: getComputedStyle(document.querySelector('.tarot-moment')).display === 'none',
  }));
  ctx.expect(
    out.revealed.phase === 'revealed' && out.revealed.cards === 3 && !!out.revealed.reading && out.revealed.quote.includes('验收用的问题'),
    `翻牌 ${JSON.stringify(out.revealed)}`,
  );
  ctx.expect(out.revealed.momentHidden, '翻牌后右侧的装饰面板仍然占着位置');
  await page.locator('.tarot-actions .secondary').click();
  await page.waitForTimeout(1600);
  out.saved = await page.evaluate(() => ({
    phase: document.querySelector('.tarot-draw-page')?.dataset.phase,
    saved: document.querySelector('.tarot-actions .page-pill')?.textContent.trim() ?? '',
    tabs: document.querySelector('#tarot-tab-history')?.textContent.trim() ?? '',
    head: document.querySelector('.tarot-draw-body')?.closest('.tarot-card')?.scrollLeft,
  }));
  ctx.expect(out.saved.phase === 'result' && out.saved.saved === '已存入手记' && out.saved.tabs.includes(String(before + 1)), `保存 ${JSON.stringify(out.saved)}`);
  ctx.expect(out.saved.head === 0, `结果区的卡片被横向滚动到 ${out.saved.head}px`);
  out.result = await page.evaluate(LAYOUT);
  await page.evaluate(() => {
    const el = document.querySelector('.tarot-draw-body');
    window.scrollTo({ top: el.getBoundingClientRect().top + scrollY - 70, behavior: 'instant' });
  });
  await page.waitForTimeout(500);
  await page.screenshot({ path: resolve(outputDir, `tarot-result-${ctx.name}.png`) });
  await page.getByRole('button', { name: '新的一次抽牌' }).click();
  await page.waitForTimeout(600);
  out.reset = await page.evaluate(() => document.querySelector('.tarot-draw-page')?.dataset.phase);
  ctx.expect(out.reset === 'idle', `重新抽牌后 ${out.reset}`);
  // 2. 方向键切到图鉴：切换牌组、搜索、打开牌面详情。
  out.keys = await tabKeys(page, 'tarot-tab-tarot', 'tarot-tab-gallery');
  ctx.expect(out.keys.selected === 'true' && (out.keys.phone || out.keys.focused), `方向键切换 ${JSON.stringify(out.keys)}`);
  await page.waitForTimeout(1200);
  out.gallery = await page.evaluate(() => ({
    cards: document.querySelectorAll('.gallery-card').length,
    themes: document.querySelectorAll('.deck-theme-picker button').length,
  }));
  ctx.expect(out.gallery.cards === 22 && out.gallery.themes === 2, `图鉴 ${JSON.stringify(out.gallery)}`);
  await page.locator('.gallery-tabs button', { hasText: '权杖' }).click();
  await page.waitForTimeout(500);
  out.suit = await page.locator('.gallery-card').count();
  ctx.expect(out.suit === 14, `权杖 ${out.suit} 张`);
  await page.getByLabel('搜索牌面').fill('愚者');
  await page.waitForTimeout(500);
  out.search = await page.locator('.gallery-card').count();
  ctx.expect(out.search === 1, `搜索「愚者」得到 ${out.search} 张`);
  await page.getByLabel('搜索牌面').fill('不存在的牌名zz');
  await page.waitForTimeout(500);
  out.noCard = await page.evaluate(() => document.querySelector('.tarot-gallery .page-empty')?.textContent.trim() ?? '');
  ctx.expect(out.noCard.includes('没有找到这张牌'), `图鉴空状态 ${out.noCard}`);
  await page.getByRole('button', { name: '清除搜索' }).click();
  await page.waitForTimeout(500);
  out.cleared = await page.locator('.gallery-card').count();
  ctx.expect(out.cleared === 14, `清除搜索后 ${out.cleared} 张`);
  await page.locator('.deck-theme-picker button', { hasText: '星屿原创' }).click();
  await page.waitForTimeout(1200);
  out.theme = await page.evaluate(() => ({
    pressed: document.querySelector('.deck-theme-picker button[aria-pressed="true"]')?.textContent.trim() ?? '',
    svg: document.querySelectorAll('.gallery-card img[src$=".svg"]').length,
    eyebrow: document.querySelector('.tarot-head .eyebrow')?.textContent.trim() ?? '',
  }));
  ctx.expect(out.theme.pressed.startsWith('星屿原创') && out.theme.svg === 14 && /ORIGINAL/.test(out.theme.eyebrow), `切换牌面风格 ${JSON.stringify(out.theme)}`);
  await page.locator('.deck-theme-picker button', { hasText: '经典韦特' }).click();
  await page.waitForTimeout(1200);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: resolve(outputDir, `tarot-gallery-${ctx.name}.png`) });
  await page.evaluate(() => document.querySelector('.gallery-toolbar')?.scrollIntoView({ block: 'center', behavior: 'instant' }));
  const card = page.locator('.gallery-card').first();
  await card.click();
  await page.waitForSelector('[role="dialog"]', { state: 'visible', timeout: 5000 });
  await page.waitForTimeout(500);
  await page.screenshot({ path: resolve(outputDir, `tarot-card-${ctx.name}.png`) });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);
  out.modal = await page.evaluate(() => ({
    open: !!document.querySelector('[role="dialog"]'),
    focused: document.activeElement?.classList.contains('gallery-card'),
  }));
  ctx.expect(!out.modal.open && out.modal.focused, `关闭牌面详情 ${JSON.stringify(out.modal)}`);
  // 3. 手记：搜索、打开、返回、取消删除。
  await selectTab(page, 'tarot-tab-history');
  await page.waitForSelector('.tarot-notes', { timeout: 10000 });
  await page.waitForTimeout(700);
  out.history = await page.evaluate(() => ({
    notes: document.querySelectorAll('.tarot-note').length,
    first: document.querySelector('.tarot-note-title')?.textContent.trim() ?? '',
  }));
  ctx.expect(out.history.notes === before + 1, `手记数量 ${out.history.notes}`);
  await page.screenshot({ path: resolve(outputDir, `tarot-history-${ctx.name}.png`) });
  await page.getByLabel('搜索占卜手记').fill(out.history.first.slice(0, 4));
  await page.waitForTimeout(500);
  out.filtered = await page.evaluate(() => ({
    notes: document.querySelectorAll('.tarot-note').length,
    first: document.querySelector('.tarot-note-title')?.textContent.trim() ?? '',
  }));
  ctx.expect(out.filtered.notes >= 1 && out.filtered.notes < out.history.notes && out.filtered.first === out.history.first, `搜索手记 ${JSON.stringify(out.filtered)}`);
  await page.getByLabel('搜索占卜手记').fill('不存在的词zzz');
  await page.waitForTimeout(500);
  out.noNote = await page.evaluate(() => document.querySelector('.tarot-history .page-empty')?.textContent.trim() ?? '');
  ctx.expect(out.noNote.includes('没有找到这篇手记'), `手记搜索空状态 ${out.noNote}`);
  await page.getByRole('button', { name: '清除搜索' }).click();
  await page.waitForTimeout(500);
  ctx.expect((await page.locator('.tarot-note').count()) === out.history.notes, '清除搜索后手记数量不对');
  await page.locator('.tarot-note-open').first().click();
  await page.waitForTimeout(800);
  out.note = await page.evaluate(() => ({
    title: document.querySelector('.tarot-note-detail-title')?.textContent.trim() ?? '',
    backFocused: document.activeElement?.textContent.trim(),
    cards: document.querySelectorAll('.tarot-result .face-wrap').length,
    quote: document.querySelectorAll('.tarot-quote').length,
  }));
  ctx.expect(out.note.title === out.history.first && out.note.cards >= 1 && out.note.quote === 0, `手记详情 ${JSON.stringify(out.note)}`);
  ctx.expect(out.note.backFocused === '返回占卜手记', `打开手记后焦点在 ${out.note.backFocused}`);
  await page.screenshot({ path: resolve(outputDir, `tarot-note-${ctx.name}.png`) });
  await page.getByRole('button', { name: '返回占卜手记' }).click();
  await page.waitForTimeout(700);
  out.back = await page.evaluate(() => ({
    notes: document.querySelectorAll('.tarot-note').length,
    focused: document.activeElement?.classList.contains('tarot-note-open'),
  }));
  ctx.expect(out.back.notes === out.history.notes && out.back.focused, `返回手记列表 ${JSON.stringify(out.back)}`);
  await page.locator('.tarot-note-foot .icon-btn').first().click();
  await page.waitForTimeout(400);
  out.confirm = await page.locator('.tarot-delete').count();
  ctx.expect(out.confirm === 1, `删除确认 ${out.confirm} 处`);
  await page.getByRole('button', { name: '取消删除' }).click();
  await page.waitForTimeout(300);
  ctx.expect((await page.locator('.tarot-note').count()) === out.history.notes, '取消删除后手记数量变了');
  return out;
}

const PET_DOM = '.pet-overlay, .pet-page, [aria-label*="桌宠"]';
const PET_API = /^\/api\/(?:pets?|yushe\/pet)(?:\/|$)/i;
const LAZY_ASSET = /\/(?:TarotViews|PluginsPage|Gallery|PiPage|PiMarkdown|MailPage|MailSchedulePage|InvestmentPage|SocialPage|LearningPage|YushePage|ExplorePage|SuperAgentCaretaker|investment-demo|mail-workspace|mail-schedule|investment|social|superagent-caretaker|xterm)-/;
const LAZY_MARKERS = [
  'tarot-draw-page', 'plugins-toolbar', 'pi-message-area', 'mail-detail-panel', 'mail-schedule-page', 'investment-overview-hero',
  'social-conv', 'learning-record-row', 'yushe-hero', 'pet-overlay-sprite', 'pet-page',
];
const assetContents = new Map();

async function coldAssets(requested) {
  // The old build put these pages in index.js rather than separately named chunks.
  const assets = await Promise.all([...requested].map(async (path) => {
    if (!assetContents.has(path))
      assetContents.set(path, readFile(resolve(distDir, '.' + path), 'utf8'));
    const contents = await assetContents.get(path);
    return { path, bytes: Buffer.byteLength(contents), markers: LAZY_MARKERS.filter((text) => (path.endsWith('.js') || text.startsWith('pet-')) && contents.includes(text)) };
  }));
  return {
    assets: assets.map(({ path, bytes }) => ({ path, bytes })),
    unexpected: assets.filter(({ path, markers }) => LAZY_ASSET.test(path) || markers.length)
      .map(({ path, markers }) => ({ path, markers })),
  };
}

async function navTo(page, label, phone, pinned = false) {
  const bottom = page.getByRole('navigation', { name: '底部导航' });
  const sidebar = page.locator('aside.sidebar');
  if (phone && pinned) {
    await bottom.getByRole('button', { name: label }).click();
  } else {
    if (phone && !(await sidebar.evaluate((el) => el.classList.contains('open'))))
      await bottom.getByRole('button', { name: /^更多/ }).click();
    await sidebar.getByRole('button', { name: label }).click();
  }
}

async function navGeometry(page) {
  return page.locator('.mobile-bottom-nav').evaluate((nav) => {
    const buttons = [...nav.querySelectorAll('button.tab')];
    const current = nav.querySelector('[data-active]');
    const pill = nav.querySelector('.tab-pill').getBoundingClientRect();
    return {
      labels: buttons.map((button) => button.querySelector('.tab-label').textContent),
      columns: getComputedStyle(nav).gridTemplateColumns.split(' ').length,
      pressed: nav.querySelectorAll('[aria-current="page"]').length,
      aligned: !!current && Math.abs(pill.left - current.getBoundingClientRect().left) <= 1 &&
        Math.abs(pill.width - current.getBoundingClientRect().width) <= 1,
    };
  });
}

async function expectBottomNav(page, expect) {
  await page.waitForFunction(() => {
    const nav = document.querySelector('.mobile-bottom-nav');
    const pill = nav?.querySelector('.tab-pill').getBoundingClientRect();
    const current = nav?.querySelector('[data-active]')?.getBoundingClientRect();
    return current && Math.abs(pill.left - current.left) <= 1;
  });
  const geometry = await navGeometry(page);
  expect(geometry.labels.join(',') === '星屿,助手,探索,工作台,更多' &&
    geometry.columns === 5 && geometry.pressed === 1 && geometry.aligned,
  `底栏轨道 ${JSON.stringify(geometry)}`);
  return geometry;
}

async function mockMail(page, mode) {
  const date = '2026-10-12T08:00:00Z';
  const address = 'reader@example.invalid';
  const rows = Array.from({ length: mode === 'empty' ? 0 : mode === 'dense' ? 38 : 4 }, (_, i) => ({
    uid: i + 1, fromAddress: 'team@example.invalid', from: ['项目组', '读书会', '课程助教', '图书馆'][i % 4], to: address,
    subject: ['本周阅读安排', '周五讨论提纲', '课程资料整理', '借阅提醒'][i % 4].repeat(mode === 'dense' ? 10 : 1),
    seen: i % 2 === 0, size: 1536, flagged: false, date,
  }));
  let fail = mode === 'dense';
  await page.route('**/api/mail/**', (route) => {
    const url = new URL(route.request().url());
    const reply = (json) => route.fulfill({ json });
    switch (url.pathname.slice('/api/mail/'.length)) {
      case 'account':
        return reply({ account: { address, provider: 'qq', providerLabel: 'QQ', createdAt: date, updatedAt: date } });
      case 'cache':
        return reply({ settings: { cacheMB: 128, retentionDays: 365, pageSize: 50 }, usage: { entries: 0, bytes: 0 } });
      case 'mailboxes':
        return reply({ mailboxes: [
          { path: 'INBOX', name: '收件箱', unread: rows.length / 2 },
          { path: 'Archive', name: '归档', unread: 0 },
          { path: '海边读书会/资料', name: '资料', unread: 0 },
          { path: '森林观察小组/资料', name: '资料', unread: 0 },
        ] });
      case 'messages': {
        if (fail && url.searchParams.get('limit') === '50') {
          fail = false;
          return route.fulfill({ status: 503, json: { error: '合成邮箱暂时不可用' } });
        }
        const messages = url.searchParams.get('mailbox') === 'Archive' ? []
          : url.searchParams.get('unread') === '1' ? rows.filter((row) => !row.seen) : rows;
        return reply({ messages, total: messages.length, hasMore: false, uidValidity: '1' });
      }
      case 'messages/1':
        return reply({ ...rows[0], text: '周五下午三点讨论阅读笔记。'.repeat(18), attachments: [], hasHtml: false });
      case 'messages/1/summarize':
        return reply({ summary: '周五下午三点讨论阅读笔记。' });
      default:
        return route.fallback();
    }
  });
}

async function checkMail(page, ctx) {
  const { expect, name, mode } = ctx;
  const toolbar = page.locator('.mail-toolbar');
  await toolbar.waitFor();
  const button = (label) => toolbar.getByRole('button', { name: label, exact: true });
  const shot = (part) => page.screenshot({ path: resolve(outputDir, `mail-${part}-${name}.png`) });
  const inside = async (loc) => loc.evaluate((el) => {
    const box = el.getBoundingClientRect();
    return box.left >= 0 && box.right <= innerWidth + 1 && box.top >= 0 && box.bottom <= innerHeight &&
      el.scrollWidth <= el.clientWidth + 1;
  });
  if (mode === 'dense') {
    await page.locator('.mail-page [role="alert"]').waitFor();
    expect(await page.locator('.mail-empty-list').count() === 0, '读取失败时误报空邮箱');
    await shot('error');
    await button('邮件同步').click();
    await button('刷新邮件').click();
  }
  await page.locator(mode === 'empty' ? '.mail-empty-list' : '.mail-row').first().waitFor();
  expect(await inside(page.locator('.mail-heading')) && await toolbar.evaluate((el) =>
    new Set([...el.querySelectorAll(':scope > button')].map((b) => Math.round(b.getBoundingClientRect().top))).size === 1
  ), '邮件工具栏换行或超出屏幕');
  await shot('list');
  const folder = page.getByLabel('选择邮件文件夹');
  if (mode === 'normal') {
    const names = await folder.locator('option').allTextContents();
    for (const path of ['海边读书会/资料', '森林观察小组/资料'])
      expect(names.some(text => text.includes(path)), '切换文件夹缺少完整路径 ' + path);
  }
  if (mode === 'normal' && await folder.isVisible()) {
    await folder.selectOption('Archive');
    await page.locator('.mail-empty-list').waitFor();
    await folder.selectOption('INBOX');
    await page.locator('.mail-row').first().waitFor();
  }
  await button('邮件账号').click();
  const popup = toolbar.getByRole('dialog');
  expect(await inside(popup) && (await popup.innerText()).includes('reader@example.invalid'), '账号弹层不可达');
  await page.keyboard.press('Escape');
  expect(await button('邮件账号').evaluate((el) => document.activeElement === el), '关闭弹层后焦点丢失');
  await button('筛选邮件').click();
  expect(await inside(popup), '筛选弹层不可达');
  await page.getByLabel('邮件开始日期').fill('2026-10-12');
  await page.getByLabel('邮件结束日期').fill('2026-10-11');
  expect(await button('应用筛选').isDisabled(), '倒置日期仍允许提交');
  await shot('filter');
  await page.getByLabel('邮件结束日期').fill('2026-10-13');
  await page.getByLabel('只看未读').check();
  const filter = page.waitForRequest((req) => {
    const url = new URL(req.url());
    return url.pathname === '/api/mail/messages' && url.searchParams.get('unread') === '1' &&
      url.searchParams.get('since') === '2026-10-12' && url.searchParams.get('before') === '2026-10-13';
  });
  await button('应用筛选').click();
  await filter;
  if (mode === 'empty') {
    await page.getByText('没有符合条件的邮件。').waitFor();
    return;
  }
  await page.waitForFunction(() => document.querySelectorAll('.mail-row').length > 0 && !document.querySelector('.mail-row:not(.unread)'));
  await button('筛选邮件').click();
  await button('清除筛选').click();
  // Select a batch destination, then open a different message without moving anything.
  const batch = page.locator('.mail-list-panel');
  const other = batch.locator('[data-mail-uid="2"] input[type=checkbox]');
  await other.check();
  const batchTarget = batch.getByLabel('移动到文件夹', { exact: true });
  await batchTarget.selectOption('Archive');
  await page.locator('[data-mail-uid="1"]').click();
  const body = page.locator('.mail-detail-panel .mail-body');
  await body.waitFor();
  const detail = page.locator('.mail-detail-panel');
  const target = detail.getByLabel('移动到文件夹', { exact: true });
  expect(await target.inputValue() === '', '单封邮件沿用了批量移动的目标');
  const preview = detail.getByLabel('预览移动邮件');
  expect(await preview.isDisabled(), '没有为这封邮件选择目标就允许移动');
  const moves = [];
  let confirmed = false;
  await page.route('**/api/mail/actions/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/confirm')) {
      confirmed = true;
      return route.fulfill({ status: 409, json: { error: '仿真仅预览' } });
    }
    if (!path.endsWith('/prepare')) return route.fallback();
    const body = route.request().postDataJSON();
    if (body.action !== 'move') return route.fallback();
    moves.push(body);
    return route.fulfill({ json: {
      id: '11111111-1111-4111-a111-111111111111', action: 'move', title: '移动邮件', mailbox: body.mailbox,
      destination: moves.length === 1 ? '海边读书会/资料' : body.destination,
      state: 'prepared', expiresAt: new Date(Date.now() + 60000).toISOString(),
      messages: body.uids.map((uid) => ({ uid, subject: '阅读安排', from: '资料组' })),
    } });
  });
  await detail.getByRole('button', { name: '查找目标文件夹' }).click();
  const chooser = page.getByRole('dialog', { name: '查找目标文件夹' });
  const search = chooser.getByRole('searchbox');
  await search.fill('资料');
  expect(await chooser.locator('.choice-list button').count() === 2, '同名目录未能通过完整路径区分');
  await chooser.evaluate(el => Promise.allSettled(el.getAnimations().map(a => a.finished)));
  await shot('folders');
  await search.fill('森林 资料');
  await search.press('Enter');
  expect(await target.inputValue() === '森林观察小组/资料', '没有选中查找命中的完整路径');
  expect(await batchTarget.inputValue() === 'Archive', '单封移动覆盖批量选择');
  expect(moves.length === 0, '选择目标即创建移动预览');
  await preview.scrollIntoViewIfNeeded();
  expect(await inside(preview), '移动预览按钮不可达');
  await shot('move');
  await preview.click();
  await page.getByText(/预览与选中的邮件或目录不一致/).first().waitFor();
  expect(!await page.locator('.mail-action-dialog').count(), '收到错误目标也可确认');
  await preview.click();
  const confirmation = page.getByRole('dialog', { name: '确认移动邮件' });
  await confirmation.getByText('森林观察小组/资料', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await confirmation.waitFor({ state: 'hidden' });
  expect(moves.length === 2 && moves.every(m => m.mailbox === 'INBOX' &&
    m.destination === '森林观察小组/资料' && m.uids.join() === '1') && !confirmed, '预览范围不一致或发生真实确认');
  await target.selectOption('');
  await page.getByRole('button', { name: 'AI 速览' }).click();
  await page.locator('#mail-message-summary').waitFor();
  await shot('summary');
  expect(await body.evaluate((el) => {
    const measure = document.createElement('span');
    measure.style.cssText = 'position:absolute;visibility:hidden;width:72ch';
    el.append(measure);
    const limit = measure.getBoundingClientRect().width;
    measure.remove();
    return el.scrollWidth <= el.clientWidth + 1 && el.clientWidth <= limit + 1 &&
      (innerWidth <= 768 || el.clientWidth >= 300);
  }), '邮件正文横向溢出、过窄或超过 72ch');
  await page.getByRole('button', { name: '收起摘要' }).click();
  if (ctx.phone) {
    await page.getByRole('button', { name: '返回邮件列表' }).click();
    await page.locator('[data-mail-uid="1"]').waitFor();
  }
}

async function mockPageData(page, mode) {
  // Simulate the optional source field without touching the server's fixture or schema.
  await page.route('**/api/learning/lessons', async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    if (data.lessons?.length) data.lessons[0].source = 'explore';
    return route.fulfill({ response, json: data });
  });
  await mockMail(page, mode);
  const connection = {
    configured: true, mode: 'bridge', state: 'connected', enabled: true, label: '合成鱼社',
    capabilities: ['memory', 'pet', 'chat', 'qq'],
  };
  let firstRead = true;
  const mutations = [];
  await page.route('**/api/yushe', (route) => {
    if (route.request().method() === 'DELETE') {
      mutations.push({ method: 'DELETE' });
      connection.configured = false;
      return route.fulfill({ status: 200, json: { ok: true } });
    }
    if (mode === 'dense' && firstRead) {
      firstRead = false;
      return route.fulfill({ status: 503, json: { error: '合成桥接暂不可用' } });
    }
    const view = mode === 'empty'
      ? { configured: false, enabled: false, state: 'unconfigured', mode: null, capabilities: [] }
      : connection;
    return route.fulfill({ json: { connection: view } });
  });
  await page.route('**/api/yushe/sync', (route) => {
    const body = route.request().postDataJSON();
    mutations.push({ method: route.request().method(), body });
    connection.enabled = body.action === 'resume';
    return route.fulfill({ json: { ok: true } });
  });
  await page.route('**/api/investment/dashboard?*', (route) => route.fulfill({
    json: {
      generated_at: '2026-12-07T08:00:00.000Z',
      source: 'fixture',
      data_sources: [], data_missing: [], market: {}, international: { market: {} },
      funds: { count: 0, rankings: [] }, stocks: { count: 0, rankings: [] }, portfolio: {},
    },
  }));
  await page.route('**/api/investment/holdings', (route) => route.fulfill({ json: { holdings: [] } }));
  return mutations;
}

async function checkYushe(page, ctx, mutations) {
  const yushe = page.locator('.yushe-page');
  if (ctx.mode === 'dense') {
    await yushe.getByRole('alert').getByText('合成桥接暂不可用').waitFor();
    await yushe.getByRole('button', { name: '重新读取' }).click();
  }
  if (ctx.mode === 'empty') {
    await yushe.getByText('保存接入后，这里会显示鱼社能力。').waitFor();
    ctx.expect(await yushe.getByRole('button', { name: '恢复互通' }).isDisabled(), '空状态允许恢复未接入账号');
    return;
  }
  const pause = yushe.getByRole('button', { name: '暂停互通', exact: true });
  const resume = yushe.getByRole('button', { name: '恢复互通', exact: true });
  const clear = yushe.getByRole('button', { name: '清除当前账号配置', exact: true });
  const modal = yushe.getByRole('dialog');
  const cancel = modal.getByRole('button', { name: '取消', exact: true });
  const focused = (locator) => locator.evaluate((el) => document.activeElement === el);
  await pause.click();
  await modal.waitFor();
  ctx.expect(await focused(cancel), '确认框打开时焦点未到取消');
  // Only the modal's controls can receive document focus.
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press('Tab');
    ctx.expect(await page.evaluate(() => document.activeElement === document.body ||
      !!document.activeElement?.closest('dialog:modal')), 'Tab 焦点落到背景控件');
  }
  await page.screenshot({ path: resolve(outputDir, `yushe-confirm-${ctx.name}.png`) });
  await page.keyboard.press('Escape');
  await modal.waitFor({ state: 'hidden' });
  ctx.expect(await focused(pause), 'Esc 后焦点未回到暂停按钮');
  ctx.expect(mutations.length === 0, 'Esc 取消时发出写请求');
  await pause.click();
  await modal.getByRole('button', { name: '暂停互通', exact: true }).click();
  await resume.waitFor();
  ctx.expect(await focused(resume), '暂停后焦点未留在互通按钮');

  await resume.click();
  await modal.getByRole('button', { name: '恢复互通', exact: true }).click();
  await pause.waitFor();
  await clear.click();
  await cancel.click();
  await modal.waitFor({ state: 'hidden' });
  ctx.expect(await focused(clear), '取消清除后焦点未回到清除按钮');
  ctx.expect(mutations.length === 2, '取消清除时发出写请求');

  await clear.click();
  await modal.getByRole('button', { name: '清除配置', exact: true }).click();
  await yushe.getByText('当前账号的鱼社配置已清除。').waitFor();
  ctx.expect(await focused(yushe.getByRole('button', { name: '保存接入' })), '清除后焦点未回到保存接入');
  ctx.expect(JSON.stringify(mutations) === JSON.stringify([
    { method: 'POST', body: { action: 'pause', confirm: true } },
    { method: 'POST', body: { action: 'resume', confirm: true } },
    { method: 'DELETE' },
  ]), `鱼社写请求与预期不一致 ${JSON.stringify(mutations)}`);
}

async function checkExploreTheme(page, theme) {
  const card = page.locator('.explore-card[data-role="active"]');
  const expected = (appearance) => appearance === 'light' ? '浅色主题' : '深色主题';
  const opposite = theme === 'light' ? 'dark' : 'light';
  const original = await card.evaluate((el) => getComputedStyle(el).backgroundColor);
  await page.getByRole('button', { name: '切换为' + expected(opposite) }).click();
  await page.waitForFunction(({ opposite, original }) => {
    const active = document.querySelector('.explore-card[data-role="active"]');
    return active && document.documentElement.dataset.theme === opposite &&
      getComputedStyle(active).backgroundColor !== original;
  }, { opposite, original });
  await page.getByRole('button', { name: '切换为' + expected(theme) }).click();
  await page.waitForFunction(({ theme, original }) => {
    const active = document.querySelector('.explore-card[data-role="active"]');
    return active && document.documentElement.dataset.theme === theme &&
      getComputedStyle(active).backgroundColor === original;
  }, { theme, original });
}

async function checkExploreQuote(page, ctx) {
  const quote = '选中的研究记录要保留完整的推导、标点与适用范围。'.repeat(20) + '\n第二行仍属于原文。';
  await page.getByRole('button', { name: '导入文献' }).first().click();
  const dialog = page.getByRole('dialog', { name: '导入文献' });
  await dialog.getByRole('textbox', { name: '文献标题' }).fill(`划词验收 ${ctx.name}`);
  await dialog.getByRole('textbox', { name: '文献原文' }).fill(quote);
  await dialog.getByRole('button', { name: '导入', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  await page.locator('.explore-card[data-role="active"] [data-explore-source]').evaluate((source) => {
    const range = document.createRange();
    range.selectNodeContents(source);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  });
  const toolbar = page.getByRole('form', { name: '划词提问' });
  const preview = toolbar.locator('.explore-selection-quote');
  await preview.waitFor();
  const layout = await preview.evaluate((el) => ({
    text: el.textContent,
    lines: getComputedStyle(el).webkitLineClamp,
    clipped: el.scrollHeight > el.clientHeight,
  }));
  ctx.expect(layout.text === quote && layout.lines === '3' && layout.clipped, '划词预览未保留完整原文或未省略到三行');
  await page.screenshot({ path: resolve(outputDir, `explore-quote-${ctx.name}.png`) });
  const [submission] = await Promise.all([
    page.waitForRequest((request) =>
      new URL(request.url()).pathname === '/api/explore/highlights' && request.method() === 'POST'),
    toolbar.getByRole('button', { name: '待消化' }).click(),
  ]);
  ctx.expect(submission.postDataJSON().quote === quote, '待消化请求未包含完整引文');
  await toolbar.waitFor({ state: 'hidden' });
}

async function checkLegacyEntry(browser, app) {
  const evidence = [];
  for (const [startup, homeReady] of [['pet', '.pa-composer'], ['workspace', '.mail-schedule-page']]) {
    const context = await browser.newContext({ viewport: { width: 375, height: 812 } });
    try {
      await signInContext(context, app);
      await context.addInitScript(({ server, startup }) => {
        if (location.origin !== server) return;
        const scope = encodeURIComponent(server) + ':legacy';
        localStorage.setItem('astral.startup-page:' + scope, startup);
        localStorage.setItem('astral.plugin-layout:' + scope, JSON.stringify({ order: ['pet', 'mail'], hidden: ['pet'] }));
        window.CapacitorCustomPlatform = { name: 'android' };
        const eventMethods = [
          { name: 'addListener', rtype: 'callback' },
          { name: 'removeListener', rtype: 'callback' },
        ];
        window.Capacitor = {
          PluginHeaders: [
            { name: 'AstralEntry', methods: eventMethods },
            { name: 'LocalNotifications', methods: [
              ...eventMethods, { name: 'checkPermissions', rtype: 'promise' },
            ] },
            { name: 'AppAppearance', methods: [{ name: 'setTheme', rtype: 'promise' }] },
          ],
          nativeCallback(plugin, method, _options, callback) {
            if (plugin === 'AstralEntry' && method === 'addListener') window.deliverLegacyLink = callback;
            return Promise.resolve('fixture-listener');
          },
          async nativePromise() { return { display: 'denied' }; },
        };
      }, { server: app.server, startup });
      await context.route('**/*', (route) => {
        if (new URL(route.request().url()).origin === app.server) return route.continue();
        return route.abort();
      });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('request', (request) => {
        const path = new URL(request.url()).pathname;
        if (PET_API.test(path)) errors.push(path);
      });
      await page.goto(app.server);
      await page.locator(homeReady).waitFor();
      await navTo(page, /^探索$/, true, true);
      await page.locator('.explore-page').waitFor();
      await page.evaluate(() => window.deliverLegacyLink({ url: 'astralhub://page?page=pet' }));
      await page.locator(homeReady).waitFor();
      if (await page.locator(PET_DOM).count() || errors.length)
        throw new Error(`旧入口启动页 ${startup} 出现桌宠或脚本异常 ${errors.join(' | ')}`);
      evidence.push({ startup, home: homeReady });
    } finally {
      await context.close();
    }
  }

  const context = await browser.newContext({ viewport: { width: 375, height: 812 } });
  try {
    const requests = [];
    const page = await context.newPage();
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin === app.server && !url.pathname.startsWith('/api/')) return route.continue();
      requests.push(url.pathname);
      return route.abort();
    });
    await page.goto(app.server + '/?demo=investment&device=mobile');
    await page.locator('.investment-preview-mobile .investment-content').waitFor();
    if (requests.length || await page.locator(PET_DOM).count())
      throw new Error(`独立投研演示出现意外请求或桌宠 ${requests.join(' | ')}`);
    evidence.push({ demo: 'investment', requests });
  } finally {
    await context.close();
  }
  return evidence;
}

async function shellPages(page, ctx, cold) {
  const expect = ctx.expect;
  const noPet = async (id) => {
    const count = await page.locator(PET_DOM).count();
    expect(count === 0, `${id} 桌宠 DOM ${count}`);
  };
  ctx.out.cold = await coldAssets(cold);
  expect(ctx.out.cold.unexpected.length === 0, `PA 冷首屏包含重页面资源 ${JSON.stringify(ctx.out.cold.unexpected)}`);

  const samples = [
    ['explore', /^探索$/, '.explore-page', true],
    ['pi', ctx.phone ? /^助手$/ : /^智能助手$/, '.assistant-workspace-heading', true],
    ['workspace', /^工作台$/, '.mail-schedule-page', true],
    ['mail', /^打开插件 邮件/, '.mail-main :is(.mail-page, .mail-setup)', false],
    ['investment', /^打开插件 投资研究/, '.investment-content', false],
    ['yushe', /^打开插件 鱼社/, '.yushe-page', false],
  ];
  await noPet('PA');
  if (ctx.phone) ctx.out.nav = await expectBottomNav(page, expect);
  for (const [id, label, ready, pinned] of samples) {
    await navTo(page, label, ctx.phone, pinned);
    await page.locator(ready).waitFor();
    await noPet(id);
    if (ctx.phone) await expectBottomNav(page, expect);
    if (id === 'explore') {
      const color = await page.locator('.explore-page').evaluate((el) =>
        getComputedStyle(el).getPropertyValue('--explore-rel-divergent').trim());
      expect(color === (ctx.theme === 'light' ? '#0e7490' : '#22d3ee'), `探索主题颜色 ${color}`);
      if (ctx.mode === 'normal' && ['normal-1360x900-light', 'normal-375x812-light'].includes(ctx.name)) {
        await checkExploreTheme(page, ctx.theme);
        await checkExploreQuote(page, ctx);
      }
    }
    if (id === 'mail') await checkMail(page, ctx);
    if (id === 'yushe') await checkYushe(page, ctx, ctx.mutations);
  }
  await navTo(page, '载入插件', ctx.phone);
  await page.locator('.plugins-main .plugins-toolbar').waitFor();
  expect(!(await page.locator('main').innerText()).includes('桌宠'), '插件管理仍显示桌宠');
  await noPet('插件管理');
  if (ctx.phone) await page.getByRole('navigation', { name: '底部导航' }).getByRole('button', { name: /^更多/ }).click();
  const sidebar = page.locator('aside.sidebar');
  expect(!(await sidebar.innerText()).includes('桌宠'), '导航仍显示桌宠');
  await sidebar.locator('button.profile').click();
  await page.locator('.crumb b').getByText('我的账号', { exact: true }).waitFor();
  await noPet('账号');
  await page.keyboard.press('Control+k');
  const palette = page.getByRole('dialog', { name: '命令面板' });
  await palette.getByRole('combobox').fill('桌宠');
  await palette.locator('.cmdk-empty').waitFor();
  expect(await palette.getByRole('option').count() === 0, '命令面板仍找到桌宠');
  await noPet('命令面板');
  await page.keyboard.press('Escape');
  await palette.waitFor({ state: 'hidden' });
  ctx.out.pages = ['pa', ...samples.map(([id]) => id), 'plugins', 'account', 'palette'];
}

const RUNS = { social, learning, tarot };
let browser;
try {
  browser = await chromium.launch({ executablePath: chromePath, headless: true });
  for (const round of ROUNDS) {
    if (roundsFilter && !roundsFilter.split(',').includes(round.tag)) continue;
    const app = await startOfflineApp({ repoRoot, distDir, displayName: '内容页验收', tag: 'pages' + round.tag, pages: round.data });
    try {
      if (round.data === 'normal') {
        const problems = [];
        const record = { combo: 'normal-load' };
        for (const spec of LOAD_PROBES) {
          try {
            record[spec.id] = await loadProbe(browser, app, spec, problems);
          } catch (error) {
            record[spec.id] = { failure: String(error?.message || error).slice(0, 400) };
          }
        }
        for (const problem of problems) issues.push(`normal-load: ${problem}`);
        if (record.social?.failure) issues.push(`normal-load social: ${record.social.failure}`);
        if (record.learning?.failure) issues.push(`normal-load learning: ${record.learning.failure}`);
        results.push(record);
        if (!runsFilter || runsFilter.split(',').includes('shell')) {
          try {
            results.push({ combo: 'normal-legacy-entry-and-investment-demo', checks: await checkLegacyEntry(browser, app) });
          } catch (error) {
            issues.push(`旧入口或独立演示：${String(error?.message || error).slice(0, 400)}`);
          }
        }
      }
      for (const { size: [width, height], theme } of round.combos) {
        const name = `${round.tag}-${width}x${height}-${theme}`;
        const context = await browser.newContext({
          viewport: { width, height },
          locale: 'zh-CN',
          timezoneId: 'Asia/Shanghai',
          colorScheme: theme,
        });
        await signInContext(context, { server: app.server, owner: app.owner, theme, autoSync: true });
        await context.route('**/*', (route) => {
          if (new URL(route.request().url()).origin === app.server) return route.continue();
          return route.abort();
        });
        const page = await context.newPage();
        page.setDefaultTimeout(12000);
        const errors = [];
        const cold = new Set();
        const petRequests = [];
        const nativeDialogs = [];
        const mutations = await mockPageData(page, round.tag);
        page.on('pageerror', (e) => errors.push(String(e.message).slice(0, 200)));
        page.on('console', (m) => {
          const expected = round.tag === 'dense' && (m.location().url === app.server + '/api/yushe' ||
            m.location().url === app.server + '/api/mail/messages?mailbox=INBOX&limit=50') &&
            m.text().includes('503');
          if (m.type() === 'error' && !expected) errors.push(m.text().slice(0, 200));
        });
        page.on('dialog', async (dialog) => {
          nativeDialogs.push(dialog.type());
          await dialog.dismiss();
        });
        let coldStart = true;
        page.on('request', (r) => {
          const url = new URL(r.url());
          if (url.origin === app.server) {
            if (coldStart && /^\/assets\/.*\.(js|css)$/.test(url.pathname)) cold.add(url.pathname);
            if (PET_API.test(url.pathname)) petRequests.push(url.pathname);
          } else if (!['data:', 'blob:'].includes(url.protocol)) {
            errors.push('外部请求 ' + r.url().slice(0, 120));
          }
        });
        await page.goto(app.server + '/', { waitUntil: 'domcontentloaded' });
        await page.locator('.pa-composer').waitFor({ timeout: 20000 });
        await page.waitForTimeout(350);
        coldStart = false;
        const record = { combo: name };
        if (!runsFilter || runsFilter.split(',').includes('shell')) {
          const problems = [];
          record.shell = { problems };
          try {
            await shellPages(page, {
              mode: round.tag, theme, name, phone: width <= 768, mutations,
              out: record.shell, expect: EXPECT(problems),
            }, cold);
          } catch (error) {
            problems.push(String(error?.message || error).slice(0, 400));
          }
          for (const problem of problems) issues.push(`${name} shell: ${problem}`);
        }
        for (const [id, run] of Object.entries(RUNS)) {
          if (runsFilter && !runsFilter.split(',').includes(id)) continue;
          if (round.data === 'dense' && id === 'learning' && width !== 1360) continue;
          const ctx = {
            name,
            mode: round.tag,
            phone: width <= 768,
            problems: [],
            errors,
            expect(ok, message) {
              if (!ok) this.problems.push(message);
            },
          };
          record[id] = { problems: ctx.problems };
          ctx.out = record[id];
          try {
            await openPage(page, id);
            Object.assign(record[id], await run(page, ctx));
            ctx.expect(await page.locator(PET_DOM).count() === 0, '检测到桌宠 DOM');
          } catch (error) {
            record[id].failure = String(error?.message || error).slice(0, 400);
          }
          for (const problem of ctx.problems) issues.push(`${name} ${id}: ${problem}`);
          if (record[id].failure) issues.push(`${name} ${id}: ${record[id].failure}`);
          for (const key of ['layout', 'after', 'during', 'result', 'records', 'dense']) {
            const layout = record[id]?.[key];
            if (!layout) continue;
            if (layout.overflow > 1) issues.push(`${name} ${id}: ${key} 横向溢出 ${layout.overflow}px`);
            if (layout.small) issues.push(`${name} ${id}: ${key} 小于 12px 的文字 ${layout.small} 处 ${layout.smallSamples.join(' | ')}`);
            if (layout.clipped?.length) issues.push(`${name} ${id}: ${key} 内容被裁切 ${layout.clipped.join(' | ')}`);
          }
        }
        if (petRequests.length) issues.push(`${name}: 桌宠请求 ${petRequests.join(', ')}`);
        if (nativeDialogs.length) issues.push(`${name}: 原生弹窗 ${nativeDialogs.join(', ')}`);
        record.petRequests = petRequests;
        record.nativeDialogs = nativeDialogs;
        if (errors.length) issues.push(`${name}: ${errors.join(' | ')}`);
        record.errors = errors;
        results.push(record);
        await context.close();
      }
    } finally {
      await app.close();
    }
  }
} catch (error) {
  console.error('启动或执行失败：', String(error?.message || error).slice(0, 400));
  process.exitCode = 2;
} finally {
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
        combos: results.length,
        issues,
        summary: results.map((r) => ({
          combo: r.combo,
          shell: r.shell?.pages?.length ?? r.shell?.problems[0],
          social: r.social?.failure || `${r.social?.list?.rows ?? 0} 对话，未读 ${r.social?.list?.unread}→${r.social?.detail?.unread}`,
          learning: r.learning?.failure || `${r.learning?.top?.records ?? 0} 条记录，判题 ${r.learning?.answer?.state || '未作答'}`,
          tarot: r.tarot?.failure || `手记 ${r.tarot?.history?.notes ?? r.tarot?.draw?.tabs}`,
        })),
      },
      null,
      1,
    ),
  );
  if (issues.length) process.exitCode = 1;
}

// 联系人、学习、塔罗三个内容页的界面验收：进程内启动应用（临时数据目录 + 合成管理员 + 合成数据），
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
import { mkdir, writeFile } from 'node:fs/promises';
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
const ENTRIES = { social: '消息与好友申请', learning: '讲解、练习与错题本', tarot: '抽牌、图鉴与手记' };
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
  const sidebar = page.locator('aside.sidebar');
  const onScreen = await sidebar.evaluate(
    (el) => getComputedStyle(el).visibility !== 'hidden' && el.getBoundingClientRect().width > 0,
  );
  const previous = await page.evaluateHandle(() => document.querySelector('main'));
  if (onScreen) {
    await sidebar.locator('nav button', { hasText: ENTRIES[id] }).first().click();
  } else {
    await page.locator('nav.mobile-bottom-nav').getByRole('button', { name: /^更多/ }).first().click();
    await page.locator('aside.sidebar.open').waitFor({ state: 'visible', timeout: 15000 });
    await sidebar.locator('nav button', { hasText: ENTRIES[id] }).first().click();
    await page.waitForFunction(() => !document.querySelector('aside.sidebar')?.classList.contains('open'));
  }
  await page.waitForFunction((prev) => document.querySelector('main') && document.querySelector('main') !== prev, previous);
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
    check: (state) => state.text.length > 4 && !state.noData && state.failedState && state.records === 0,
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
  await page.addStyleTag({ content: '.mobile-bottom-nav,.pet-overlay{display:none!important}' });
  await page.waitForTimeout(250);
}

const PHONE_SECTIONS = {
  'social-tab-contacts': '联系人',
  'social-tab-map': '地图',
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
        Math.abs(chat.scrollLeft) > 1 || chat.scrollWidth > chat.clientWidth + 1) return false;
    return ${LAYOUT};
  })()`, null, { timeout: 5000 });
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
  if (ctx.mode === 'empty') {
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
  // 1. 空主题不能生成。
  out.formDisabled = await page
    .locator('.learning-form')
    .getByRole('button', { name: '生成讲解与练习' })
    .isDisabled();
  ctx.expect(out.formDisabled, '没有填写主题时也可以生成');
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
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', (e) => errors.push(String(e.message).slice(0, 200)));
        page.on('console', (m) => m.type() === 'error' && errors.push(m.text().slice(0, 200)));
        page.on('request', (r) => {
          const url = r.url();
          if (!url.startsWith(app.server) && !url.startsWith('data:') && !url.startsWith('blob:'))
            errors.push('外部请求 ' + url.slice(0, 120));
        });
        await page.goto(app.server + '/', { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('.workspace', { timeout: 20000 });
        await page.waitForTimeout(800);
        const record = { combo: name };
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

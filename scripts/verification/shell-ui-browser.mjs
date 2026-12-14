// 壳层界面验收：进程内启动应用（临时数据目录 + 合成管理员 + 合成 Pi 响应），
// 用无头 Chrome 按视口 × 主题矩阵逐页真实点击导航，截图并记录客观度量。
// 导航：桌面点侧栏；窄屏（侧栏不可见）优先用可见的底部导航（PA/助手/工作台直达标签，
//      其余页面经「更多」打开侧栏抽屉），没有底部导航时回退到顶栏汉堡按钮——是否窄屏按可见性判断。
// 用法：node scripts/verification/shell-ui-browser.mjs [dist目录] [输出目录]
// 环境变量：ASTRAL_PLAYWRIGHT_MODULE 指向 playwright-core 入口（工作树未安装该依赖）；
//          ASTRAL_CHROME_PATH 可覆盖 Chrome 可执行文件路径；
//          ASTRAL_SHELL_MATRIX=1360x900:light,375x812:dark 可只跑部分组合（默认完整矩阵）；
//          ASTRAL_SHELL_SEED=1 用合成业务数据（日程、目标、计划、邮件、持仓、管家任务、联系人对话、学习记录、塔罗手记）
//          代替空数据，塔罗页停在「手记」标签；ASTRAL_SHELL_SEED=dense 进一步加长各列表（持仓 60 行等）。
//          数据由 workbench-fixture.mjs 与 pages-fixture.mjs 经真实接口写入。
// 退出码：0 正常；1 页面验收失败、脚本异常或外部网络请求；2 启动失败。
// 不读取 .env、不访问外网，应用与静态服务只监听 127.0.0.1；凭据全部为随机合成值。
import { emptyRemote } from './lib/empty-remote.mjs';
import { createHash, randomBytes } from 'node:crypto';
import { createServer as createHttpServer, request as httpRequest } from 'node:http';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const distDir = resolve(process.argv[2] || resolve(repoRoot, 'dist'));
const outputDir = resolve(process.argv[3] || resolve(tmpdir(), 'astral-shell-ui'));
const chromePath =
  process.env.ASTRAL_CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const VIEWPORTS = [
  [1360, 900],
  [1024, 768],
  [768, 1024],
  [375, 812],
  [320, 568],
];
const THEMES = ['light', 'dark'];
// 十一个页面。label 是全局顶栏面包屑显示的页面名，用来确认目标页面已切换完成。
const PAGES = [
  { id: 'pi', label: '智能助手' },
  { id: 'personal-agent', label: '星屿' },
  { id: 'workspace', label: '工作台', crumb: true },
  { id: 'social', label: '联系人', crumb: true },
  { id: 'mail', label: '邮件', crumb: true },
  { id: 'settings', label: '连接与设置', crumb: true },
  { id: 'account', label: '我的账号', crumb: true },
  { id: 'plugins', label: '插件管理', crumb: true },
  { id: 'investment', label: '投资研究', crumb: true },
  { id: 'learning', label: '学习', crumb: true },
  { id: 'tarot', label: '塔罗', crumb: true },
];
const STARTUP_PAGE = PAGES.find((spec) => spec.id === 'personal-agent');
// 窄屏底部导航的直达标签（其余页面经「更多」打开侧栏抽屉）。
const DIRECT_TABS = {
  'personal-agent': /^星屿(?:，|$)/,
  pi: /^助手$/,
  workspace: /^工作台$/,
};
const EVENT_KEYS = ['pageErrors', 'consoleErrors', 'httpErrors', 'externalRequests', 'requestFailures'];
const FULL_MATRIX = VIEWPORTS.flatMap(([width, height]) => THEMES.map((theme) => ({ width, height, theme })));
// ASTRAL_SHELL_MATRIX=1360x900:light,375x812:dark 可只跑部分组合，便于快速迭代；默认跑完整矩阵。
const matrixOverride = (process.env.ASTRAL_SHELL_MATRIX || '').trim();
const combos = matrixOverride
  ? matrixOverride.split(',').map((item) => {
      const [size, theme] = item.trim().split(':');
      const found = FULL_MATRIX.find((c) => `${c.width}x${c.height}` === size && c.theme === theme);
      if (!found)
        setupFailure(
          'ASTRAL_SHELL_MATRIX 里的组合不在矩阵内：' + item + '\n可选：' + FULL_MATRIX.map((c) => `${c.width}x${c.height}:${c.theme}`).join('，'),
        );
      return found;
    })
  : FULL_MATRIX;
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript',
  '.mjs': 'application/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.map': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
};

const firstLine = (error) => String(error?.message || error).split('\n')[0].slice(0, 300);
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const navMissing = (message) => Object.assign(new Error(message), { code: 'NAV_MISSING' });
const freshBucket = () => ({
  pageErrors: [],
  consoleErrors: [],
  httpErrors: [],
  externalRequests: [],
  requestFailures: [],
  abortedRequests: 0,
  apiRequests: 0,
});
const emptyRecord = (extra) => ({
  status: 'error',
  nav: null,
  screenshot: null,
  ...Object.fromEntries(EVENT_KEYS.map((key) => [key, []])),
  abortedRequests: 0,
  apiRequests: 0,
  ...extra,
});

let chromium;
const driverEntry = process.env.ASTRAL_PLAYWRIGHT_MODULE || 'playwright-core';
try {
  ({ chromium } = await import(driverEntry));
} catch (error) {
  setupFailure(
    '无法加载浏览器驱动 "' +
      driverEntry +
      '"（' +
      (error.code || error.message) +
      '）。\n' +
      '工作树没有安装 playwright-core，请用 ASTRAL_PLAYWRIGHT_MODULE 指向本机可用的入口文件，例如：\n' +
      '  ASTRAL_PLAYWRIGHT_MODULE=/path/to/node_modules/playwright-core/index.mjs \\\n' +
      '    node scripts/verification/shell-ui-browser.mjs dist out',
  );
}
if (!(await stat(resolve(distDir, 'index.html')).catch(() => null)))
  setupFailure(
    '构建产物目录里没有 index.html：' + distDir + '\n请先执行 npm run build，或把第一个参数指向有效的 dist 目录。',
  );
if (!(await stat(chromePath).catch(() => null)))
  setupFailure('找不到 Chrome 可执行文件：' + chromePath + '\n可用 ASTRAL_CHROME_PATH 指定路径。');
const { createApp } = await import('../../server/index.mjs');

function setupFailure(message) {
  console.error('\n[壳层验收] 无法运行：\n' + message + '\n');
  process.exit(2);
}

// 判断目标页面是否已经渲染。序列化后在页面内执行，不能引用外部变量。
function pageLanded(spec) {
  const crumb = document.querySelector('header.topbar .crumb b')?.textContent;
  if (spec.crumb) return crumb === spec.label;
  if (spec.id === 'personal-agent') return !!document.querySelector('section.pa-page')?.getClientRects().length;
  return !!document.querySelector('main.assistant-main .assistant-layout')?.getClientRects().length;
}

// 读取壳层几何与页面状态，数值保留一位小数，便于两次运行比对。
function measureShell(theme) {
  const round = (n) => Math.round(n * 10) / 10;
  const describe = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const cssVisible =
      cs.visibility !== 'hidden' &&
      cs.display !== 'none' &&
      Number(cs.opacity) > 0.01 &&
      r.width > 0 &&
      r.height > 0;
    const onScreen = r.right > 0 && r.left < innerWidth && r.bottom > 0 && r.top < innerHeight;
    return {
      x: round(r.left),
      y: round(r.top),
      right: round(r.right),
      bottom: round(r.bottom),
      width: round(r.width),
      height: round(r.height),
      centerY: round(r.top + r.height / 2),
      cssVisible,
      onScreen,
      visible: cssVisible && onScreen,
    };
  };
  const pick = (selector) => {
    const views = [...document.querySelectorAll(selector)].map(describe);
    return { count: views.length, visibleCount: views.filter((v) => v.visible).length, view: views.find((v) => v.visible) || null };
  };
  const html = document.documentElement;
  const main = document.querySelector('main');
  const sidebarEl = document.querySelector('aside.sidebar');
  const sidebarView = describe(sidebarEl);
  let header = null;
  for (const selector of ['header.topbar', 'header.assistant-workspace-heading']) {
    const found = pick(selector);
    if (found.count) {
      header = { selector, count: found.count, visibleCount: found.visibleCount, ...(found.view || { visible: false }) };
      break;
    }
  }
  const headers = [...document.querySelectorAll('header')]
    .map((el) => ({ el, view: describe(el) }))
    .filter(({ view }) => view.visible)
    .map(({ el, view }) => ({ className: el.className, y: view.y, height: view.height, right: view.right }));
  const actions = pick('.topbar-actions');
  const pill = pick('.connection-pill');
  const info = document.querySelector('.assistant-workspace-heading .pi-heading-info');
  const headingTitle = info?.querySelector('h1');
  const model = info?.querySelector('.pi-model-status');
  const modelName = model?.querySelector('.pi-model-name') ?? model;
  const assistantHeading = info && headingTitle && model && describe(info).visible ? {
    width: info.clientWidth,
    titleWidth: headingTitle.scrollWidth,
    statusWidth: model.scrollWidth,
    shortTitleClipped: ['新对话', '智能助手'].includes(headingTitle.textContent.trim()) &&
      headingTitle.scrollWidth > headingTitle.clientWidth + 1,
    shortStatusClipped: /^(DeepSeek|DPH)/.test(modelName.textContent.trim()) &&
      (model.scrollWidth > model.clientWidth + 1 || modelName.scrollWidth > modelName.clientWidth + 1),
    directory: pick('.assistant-workspace-heading button[aria-label="项目与对话"]').visibleCount,
    conversationMenu: pick('.assistant-workspace-heading button[aria-label^="对话信息与更多操作"]').visibleCount,
  } : null;
  const bottomNav = document.querySelector('[class*="mobile-bottom-nav"]');
  const pet = document.querySelector('.pet-overlay');
  const sprite = document.querySelector('.pet-overlay-sprite');
  const petView = describe(pet);
  const spriteView = describe(sprite);
  // 桌宠真正可交互的区域，是精灵矩形按 clip-path 裁掉透明边距后的部分；隐藏时没有热区。
  let petHit = petView?.visible ? (spriteView?.cssVisible ? spriteView : petView) : null;
  if (sprite && petHit) {
    // 计算值可能是 inset(top right bottom left) 的 CSS 简写（1–4 个值，px）。
    const raw = /inset\(([^)]*)\)/.exec(getComputedStyle(sprite).clipPath || '');
    if (raw) {
      const values = raw[1]
        .split(/\s+round\s+/)[0]
        .trim()
        .split(/\s+/)
        .filter(Boolean);
      if (values.every((v) => /^-?[\d.]+px$/.test(v))) {
        const px = values.map(parseFloat);
        const [top, right, bottom, left] =
          px.length === 1
            ? [px[0], px[0], px[0], px[0]]
            : px.length === 2
              ? [px[0], px[1], px[0], px[1]]
              : px.length === 3
                ? [px[0], px[1], px[2], px[1]]
                : px;
        petHit = {
          ...petHit,
          x: petHit.x + left,
          y: petHit.y + top,
          right: petHit.right - right,
          bottom: petHit.bottom - bottom,
          width: petHit.width - left - right,
          height: petHit.height - top - bottom,
        };
      }
    }
  }
  // 桌宠压住可点击控件？用真实可交互矩形与视口内的可见控件求交叠。
  // 让行中的桌宠已变淡并把点击放行给下方的控件，不计入遮挡。
  let petIntersections = null;
  if (petView?.visible && pet?.dataset.yielding !== 'true') {
    const hit = petHit;
    const left = Math.max(hit.x, 0);
    const right = Math.min(hit.right, innerWidth);
    const top = Math.max(hit.y, 0);
    const bottom = Math.min(hit.bottom, innerHeight);
    const found = [];
    // 页面内执行，选择器必须内联（不能引用模块级常量）。
    const clickable = document.querySelectorAll(
      'button, a[href], input, select, textarea, summary, [role="button"], [role="tab"], [role="link"], [role="switch"], [role="menuitem"], [contenteditable="true"]',
    );
    for (const el of clickable) {
      if (pet.contains(el)) continue;
      const view = describe(el);
      if (!view?.visible) continue;
      const width = Math.min(view.right, right) - Math.max(view.x, left);
      const height = Math.min(view.bottom, bottom) - Math.max(view.y, top);
      if (width <= 0.5 || height <= 0.5) continue;
      const className = typeof el.className === 'string' ? el.className : '';
      found.push({
        tag: el.tagName.toLowerCase(),
        className: className.slice(0, 80),
        label: (el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.textContent || '')
          .trim()
          .replace(/\s+/g, ' ')
          .slice(0, 40),
        width: round(width),
        height: round(height),
        area: round(width * height),
      });
    }
    found.sort((a, b) => b.area - a.area);
    petIntersections = { count: found.length, elements: found.slice(0, 12) };
  }
  return {
    viewport: { innerWidth, innerHeight, scrollWidth: html.scrollWidth, scrollHeight: html.scrollHeight },
    bodyScrollWidth: document.body.scrollWidth,
    overflowX: html.scrollWidth > innerWidth,
    theme: { expected: theme, actual: html.dataset.theme ?? null },
    crumb: document.querySelector('header.topbar .crumb b')?.textContent ?? null,
    inbox: pick('button[aria-label="待整理"]').visibleCount,
    hasTopbar: !!document.querySelector('header.topbar'),
    content: {
      mainTextLength: main?.innerText.length ?? 0,
      h1: main?.querySelector('h1')?.textContent?.trim() ?? null,
    },
    sidebar: sidebarView && {
      width: sidebarView.width,
      visible: sidebarView.visible,
      open: sidebarEl.classList.contains('open'),
      rect: sidebarView,
    },
    header,
    headers,
    assistantHeading,
    topbarActions: { count: actions.count, visibleCount: actions.visibleCount, rect: actions.view },
    connectionPill: {
      count: pill.count,
      visibleCount: pill.visibleCount,
      text: document.querySelector('.connection-pill')?.textContent?.trim() ?? null,
      rect: pill.view,
    },
    bottomNav: bottomNav
      ? {
          className: bottomNav.className,
          rect: describe(bottomNav),
          labels: [...bottomNav.querySelectorAll('button')].map((button) => ({
            label: (button.getAttribute('aria-label') || button.textContent || '').trim().replace(/\s+/g, ' '),
            current: button.getAttribute('aria-current') === 'page',
            // 管家未读只显示红点；「更多」显示数字角标。
            dot: !!button.querySelector('.tab-dot'),
            badge: button.querySelector('.tab-badge')?.textContent?.trim() ?? null,
          })),
        }
      : null,
    pet: pet
      ? {
          className: pet.className,
          rect: petView,
          spriteRect: spriteView,
          hitRect: petHit,
          clipPath: sprite ? getComputedStyle(sprite).clipPath : null,
          zIndex: getComputedStyle(pet).zIndex,
          position: getComputedStyle(pet).position,
          intersectsClickable: petIntersections,
        }
      : null,
    htmlData: Object.fromEntries(
      [...html.attributes]
        .filter((a) => a.name.startsWith('data-'))
        .map((a) => [a.name, a.value]),
    ),
    // 页面里可见、且字号小于 12px 的文字；只读屏用的 .sr-only 不计。
    text: (() => {
      const root = document.querySelector('.workspace') || document.body;
      const small = [];
      for (const el of root.querySelectorAll('*')) {
        const ownText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
        const placeholder = (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') && el.getAttribute('placeholder');
        if ((!ownText && !placeholder) || el.closest('.sr-only')) continue;
        // 关闭的 <details> 里的内容不会绘制，但计算样式仍然报告可见，需要单独排除。
        const details = el.closest('details');
        if (details && !details.open && !details.querySelector(':scope > summary')?.contains(el)) continue;
        const cs = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) < 0.01 || r.width === 0 || r.height === 0) continue;
        const size = parseFloat(cs.fontSize);
        if (size < 12)
          small.push({
            size,
            text: (el.textContent || el.getAttribute('placeholder') || '').trim().replace(/\s+/g, ' ').slice(0, 24),
            className: String(el.className).slice(0, 48) || el.tagName.toLowerCase(),
          });
      }
      return { smallFontCount: small.length, smallFonts: small.slice(0, 8) };
    })(),
    // 自身裁切横向溢出的元素：文档级 scrollWidth 看不到它们，需要单独列出。
    // 单行省略号截断、读屏专用元素和宽度为 1px 的隐藏输入属于预期，不计。
    clipped: [...document.querySelectorAll('.workspace *')]
      .filter((el) => {
        // 关闭的 <details> 里的内容不会绘制，不计。
        const details = el.closest('details');
        if (details && !details.open && !details.querySelector(':scope > summary')?.contains(el)) return false;
        const cs = getComputedStyle(el);
        return (
          /(hidden|clip|auto|scroll)/.test(cs.overflowX) &&
          el.scrollWidth > el.clientWidth + 1 &&
          el.clientWidth > 1 &&
          cs.textOverflow !== 'ellipsis' &&
          !el.closest('.sr-only')
        );
      })
      .slice(0, 6)
      .map((el) => ({ tag: el.tagName.toLowerCase(), className: String(el.className).slice(0, 48), scrollWidth: el.scrollWidth, clientWidth: el.clientWidth })),
  };
}

// 只取稳定的壳层几何参与摘要，页面文字长度等易变字段不计入。
function geometryOf(metrics) {
  if (!metrics) return null;
  const { sidebar, header, headers, topbarActions, connectionPill, bottomNav, pet, htmlData, overflowX, viewport } = metrics;
  return {
    sidebar,
    header,
    headers,
    topbarActions,
    connectionPill,
    bottomNav,
    pet,
    htmlData,
    overflowX,
    innerWidth: viewport.innerWidth,
    innerHeight: viewport.innerHeight,
    scrollWidth: viewport.scrollWidth,
  };
}

// 返回定位器里可见的第一个；完全没有可见项时返回 null。
async function visibleFirst(locator) {
  const shown = locator.and(locator.page().locator(':visible'));
  return (await shown.count()) ? shown.first() : null;
}

// 侧栏里通向各页面的真实入口。
function navLocator(sidebar, spec) {
  const nav = sidebar.getByRole('navigation', { name: '主导航' });
  switch (spec.id) {
    case 'pi':
      return nav.getByRole('button', { name: /^智能助手/ });
    case 'workspace':
      return nav.getByRole('button', { name: /^工作台/ });
    case 'social':
      return nav.getByRole('button', { name: /^联系人/ });
    case 'personal-agent':
      return nav.getByRole('button', { name: '星屿', exact: true });
    case 'mail':
      return nav.getByRole('button', { name: '打开插件 邮件', exact: true });
    case 'plugins':
      return nav.getByRole('button', { name: /^载入(或管理)?插件$/ });
    case 'investment':
      return nav.getByRole('button', { name: '打开插件 投资研究', exact: true });
    // 学习与塔罗的入口在侧栏的插件区，名称与邮件、投资研究相同。
    case 'learning':
      return nav.getByRole('button', { name: '打开插件 学习', exact: true });
    case 'tarot':
      return nav.getByRole('button', { name: '打开插件 塔罗', exact: true });
    case 'settings':
      return sidebar.locator('.sidebar-bottom').getByRole('button', { name: '连接与设置', exact: true });
    default:
      return sidebar.locator('.sidebar-bottom button.profile');
  }
}

// 窄屏可见的底部导航条；不存在或未显示时返回 null。
async function bottomNavBar(page) {
  const bar = page.locator('nav.mobile-bottom-nav');
  if (!(await bar.count())) return null;
  const visible = await bar.first().evaluate((el) => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight;
  });
  return visible ? bar.first() : null;
}

// 桌面端直接点侧栏；窄屏下优先用底部导航（直达标签 → 「更多」打开抽屉），
// 没有底部导航（改造前）时回退到顶栏汉堡按钮。是否窄屏由侧栏可见性判断，不写死宽度。
async function navigateTo(page, spec) {
  if (await page.evaluate(pageLanded, spec)) return { path: 'landing' };
  const sidebar = page.locator('aside.sidebar');
  const onScreen = await sidebar.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return getComputedStyle(el).visibility !== 'hidden' && r.width > 0 && r.right > 0 && r.left >= 0;
  });
  const previous = await page.evaluateHandle(() => document.querySelector('main'));
  let via = null;
  let drawer = false;
  let directDone = false;
  if (!onScreen) {
    const bar = await bottomNavBar(page);
    // 底部导航自带的直达标签：PA / 助手 / 工作台。
    if (bar && DIRECT_TABS[spec.id]) {
      const tab = await visibleFirst(bar.getByRole('button', { name: DIRECT_TABS[spec.id], exact: true }));
      if (tab) {
        await tab.click();
        via = 'bottom-nav';
        directDone = true;
      }
    }
    if (!directDone) {
      let opened = false;
      // 改造后用底部导航的「更多」打开侧栏抽屉。
      if (bar) {
        const more = await visibleFirst(bar.getByRole('button', { name: /^更多/ }));
        if (more) {
          await more.click();
          via = 'more';
          opened = true;
        }
      }
      // 改造前的兜底：顶栏汉堡按钮。
      if (!opened) {
        const hamburger = await visibleFirst(page.getByRole('button', { name: '打开导航', exact: true }));
        if (!hamburger)
          throw navMissing('没有可见的底部导航「更多」，也没有可见的「打开导航」按钮');
        await hamburger.click();
        via = 'hamburger';
        opened = true;
      }
      drawer = true;
      await page.locator('aside.sidebar.open').waitFor({ state: 'visible', timeout: 15000 });
    }
  }
  if (!directDone) {
    const candidates = navLocator(sidebar, spec);
    const entry = await visibleFirst(candidates);
    if (!entry)
      throw navMissing(
        '侧栏里没有可见的「' + spec.label + '」入口（匹配 ' + (await candidates.count()) + ' 个，均不可见）',
      );
    await entry.click();
  }
  if (drawer)
    await page.waitForFunction(() => !document.querySelector('aside.sidebar')?.classList.contains('open'));
  // main 以页面为 key 重建，重建完成且面包屑/地标匹配才算切换完成。
  await page.waitForFunction(
    (prev) => {
      const current = document.querySelector('main');
      return !!current && current !== prev;
    },
    previous,
  );
  await page.waitForFunction(pageLanded, spec, { timeout: 15000 });
  return { path: onScreen ? 'sidebar' : directDone ? 'bottom-nav' : 'drawer', via };
}

// 等页面首批请求全部返回、有限时长的过渡动画结束。常驻的长轮询/流式请求在 1.2 秒后不再等待，
// 持续轮询的页面由总上限兜底。
async function settle(page, tracker) {
  const started = Date.now();
  let quietSince = 0;
  await page.waitForTimeout(150);
  while (Date.now() - started < 2500) {
    if (tracker.recentPending() > 0) quietSince = 0;
    else {
      quietSince ||= Date.now();
      if (Date.now() - quietSince >= 350) break;
    }
    await page.waitForTimeout(50);
  }
  await page
    .waitForFunction(
      () =>
        document.getAnimations().every((a) => a.playState !== 'running' || a.effect?.getTiming().iterations === Infinity),
      null,
      { timeout: 1500 },
    )
    .catch(() => {});
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
}

// 一个视口 × 主题组合：新建页面后依次访问全部页面。tracker.page 决定事件记到哪个页面。
async function runCombination(page, base, tracker) {
  page.setDefaultTimeout(15000);
  page.setDefaultNavigationTimeout(30000);
  page.on('pageerror', (e) => tracker.current().pageErrors.push({ message: e.message }));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    tracker.current().consoleErrors.push({ text, resource: /^Failed to load resource/.test(text) });
  });
  await page.goto(base.server + '/', { waitUntil: 'domcontentloaded' });
  // 新账号不预设启动页。先等真实默认页，之后仍从导航进入助手和 PA。
  try {
    await page.waitForFunction(pageLanded, STARTUP_PAGE, { timeout: 10000 });
  } catch (error) {
    throw new Error('默认启动页未就绪（应进入 Personal Agent）：' + firstLine(error), { cause: error });
  }
  const records = [];
  for (const spec of PAGES) {
    tracker.page = spec.id;
    const record = { ...base, page: spec.id, label: spec.label };
    const started = Date.now();
    const laps = [];
    const lap = (name) => laps.push([name, Date.now() - started]);
    try {
      record.nav = await navigateTo(page, spec);
      lap('navigate');
      // 抽牌页本身没有列表；有合成数据时切到「手记」标签，才能看到手记的数量与排版。
      if (seedMode && spec.id === 'tarot') await page.getByRole('tab', { name: /^手记/ }).click();
      await settle(page, tracker);
      lap('settle');
      record.inflightAtCapture = tracker.inflightPaths();
      record.metrics = await page.evaluate(measureShell, record.theme);
      record.status = 'ok';
    } catch (error) {
      record.status =
        error.code === 'NAV_MISSING' ? 'nav-missing' : error.name === 'TimeoutError' ? 'timeout' : 'error';
      record.error = firstLine(error);
    }
    record.screenshot = `${spec.id}-${record.width}x${record.height}-${record.theme}.png`;
    // 失败的组合也留下现场截图，便于判断是白屏还是布局问题。
    await page
      .screenshot({ path: resolve(outputDir, record.screenshot), fullPage: true, animations: 'disabled' })
      .catch((error) => {
        record.screenshot = null;
        if (record.status === 'ok') {
          record.status = 'error';
          record.error = '截图失败：' + firstLine(error);
        }
      });
    lap('screenshot');
    record.timing = Object.fromEntries(laps.map(([name, at], i) => [name, at - (laps[i - 1]?.[1] || 0)]));
    Object.assign(record, tracker.snapshot(spec.id));
    record.digest = sha256(JSON.stringify([record.status, geometryOf(record.metrics), record.error ?? null]));
    records.push(record);
  }
  return records;
}

function writeGallery(results) {
  const esc = (s) =>
    String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const byKey = new Map(results.runs.map((r) => [`${r.width}x${r.height}:${r.theme}:${r.page}`, r]));
  let html =
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>壳层验收截图</title><style>' +
    'body{margin:24px;font:14px/1.5 -apple-system,system-ui,sans-serif;color:#1f2933;background:#f7f8fa}' +
    'h1{font-size:22px}h2{margin-top:40px}h3{margin:16px 0 8px}' +
    '.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:12px}' +
    'figure{margin:0;background:#fff;border:1px solid #d9dee5;border-radius:8px;padding:8px}' +
    'img{display:block;max-width:100%;max-height:420px;margin:auto;border:1px solid #e5e8ec}' +
    'figcaption{margin-top:6px;word-break:break-all}.bad{color:#b42318}.ok{color:#067647}' +
    'table{border-collapse:collapse}td,th{border:1px solid #d9dee5;padding:4px 8px;text-align:left}' +
    '</style></head><body><h1>壳层验收截图</h1>' +
    `<p>dist：${esc(results.dist)}<br>index.html SHA-256：${esc(results.distIndexSha256)}<br>生成时间：${esc(results.generatedAt)}</p>` +
    `<p>${esc(results.notes.breakpoint)}</p>` +
    '<p><a href="results.json">results.json</a></p>';
  const sizes = [...new Map(results.combos.map((c) => [`${c.width}x${c.height}`, c])).values()];
  for (const { width, height } of sizes) {
    html += `<h2>${width}×${height}</h2>`;
    for (const theme of THEMES) {
      if (!results.combos.some((c) => c.width === width && c.height === height && c.theme === theme)) continue;
      html += `<h3>${theme === 'light' ? '浅色' : '深色'}</h3><div class="grid">`;
      for (const spec of PAGES) {
        const r = byKey.get(`${width}x${height}:${theme}:${spec.id}`);
        const issues = [];
        if (!r) issues.push('未运行');
        else {
          if (r.status !== 'ok') issues.push(r.status + (r.error ? '：' + r.error : ''));
          if (r.metrics?.overflowX) issues.push('横向溢出');
          if (r.metrics?.text?.smallFontCount) issues.push(`小于 12px 文字 ${r.metrics.text.smallFontCount}`);
          if (r.pageErrors.length) issues.push(`脚本异常 ${r.pageErrors.length}`);
          const consoleErrors = r.consoleErrors.filter((c) => !c.resource).length;
          if (consoleErrors) issues.push(`控制台错误 ${consoleErrors}`);
          if (r.externalRequests.length) issues.push(`外部请求 ${r.externalRequests.length}`);
          if (r.httpErrors.length) issues.push('HTTP ' + [...new Set(r.httpErrors.map((h) => h.status))].join('/'));
          if (r.metrics?.pet?.intersectsClickable?.count)
            issues.push('桌宠遮挡控件 ' + r.metrics.pet.intersectsClickable.count);
        }
        const image = r?.screenshot
          ? `<a href="${esc(r.screenshot)}"><img src="${esc(r.screenshot)}" loading="lazy" alt="${esc(spec.label)}"></a>`
          : '<div style="height:120px;color:#98a2b3">无截图</div>';
        html +=
          `<figure>${image}<figcaption>${esc(spec.label)}（${spec.id}）<br>` +
          `${issues.length ? `<span class="bad">${esc(issues.join(' · '))}</span>` : '<span class="ok">正常</span>'}</figcaption></figure>`;
      }
      html += '</div>';
    }
  }
  html +=
    '<h2>壳层几何</h2><table><tr><th>视口</th><th>主题</th><th>页面</th><th>侧栏宽</th><th>头部高</th><th>topbar-actions 右边缘 / 垂直中心 / 高</th><th>连接胶囊右边缘</th></tr>';
  for (const r of results.runs) {
    const a = r.metrics?.topbarActions?.rect;
    const p = r.metrics?.connectionPill?.rect;
    html +=
      `<tr><td>${r.width}×${r.height}</td><td>${r.theme}</td><td>${esc(r.label)}</td><td>${r.metrics?.sidebar?.width ?? '-'}</td>` +
      `<td>${r.metrics?.header?.height ?? '-'}</td><td>${a ? `${a.right} / ${a.centerY} / ${a.height}` : '-'}</td><td>${p ? p.right : '-'}</td></tr>`;
  }
  html += '</table></body></html>';
  return writeFile(resolve(outputDir, 'gallery.html'), html);
}

function summarize(results) {
  const runs = results.runs;
  const count = (key, filter = () => true) => runs.reduce((n, r) => n + r[key].filter(filter).length, 0);
  const groups = new Map();
  for (const r of runs)
    for (const h of r.httpErrors) {
      const key = h.status + ' ' + h.method + ' ' + h.path;
      groups.set(key, (groups.get(key) || 0) + 1);
    }
  const shell = [];
  for (const { width, height, theme } of results.combos) {
    const row = {
      width,
      height,
      theme,
      sidebarWidth: null,
      sidebarVisible: null,
      headerHeight: {},
      topbarActionsRight: {},
      overflowX: [],
      bottomNavVisible: false,
      petZIndex: null,
      petIntersections: {},
    };
    for (const r of runs.filter((x) => x.width === width && x.height === height && x.theme === theme)) {
      if (!r.metrics) continue;
      row.sidebarWidth ??= r.metrics.sidebar?.width ?? null;
      row.sidebarVisible ??= r.metrics.sidebar?.visible ?? null;
      row.headerHeight[r.page] = r.metrics.header?.height ?? null;
      row.topbarActionsRight[r.page] = r.metrics.topbarActions?.rect?.right ?? null;
      if (r.metrics.overflowX) row.overflowX.push(r.page);
      if (r.metrics.bottomNav?.rect?.visible) row.bottomNavVisible = true;
      row.petZIndex ??= r.metrics.pet?.zIndex ?? null;
      const hits = r.metrics.pet?.intersectsClickable?.count || 0;
      if (hits) row.petIntersections[r.page] = hits;
    }
    shell.push(row);
  }
  const pageErrors = count('pageErrors');
  const consoleErrors = count('consoleErrors', (c) => !c.resource);
  const externalRequests = count('externalRequests');
  const timing = {};
  for (const stage of ['navigate', 'settle', 'screenshot'])
    timing[stage] = Math.round(
      runs.reduce((n, r) => n + (r.timing?.[stage] || 0), 0) / Math.max(1, runs.filter((r) => r.timing?.[stage] !== undefined).length),
    );
  const petIntersections = [];
  for (const r of runs)
    if (r.metrics?.pet?.intersectsClickable?.count)
      petIntersections.push({
        width: r.width,
        height: r.height,
        theme: r.theme,
        page: r.page,
        count: r.metrics.pet.intersectsClickable.count,
        elements: r.metrics.pet.intersectsClickable.elements.map((e) => e.label || e.className || e.tag),
      });
  return {
    combos: results.combos.length,
    pagesPerCombo: PAGES.length,
    screenshots: runs.filter((r) => r.screenshot).length,
    ok: runs.filter((r) => r.status === 'ok').length,
    navMissing: runs.filter((r) => r.status === 'nav-missing').map((r) => `${r.width}x${r.height}/${r.theme}/${r.page}`),
    timeouts: runs.filter((r) => r.status === 'timeout').map((r) => `${r.width}x${r.height}/${r.theme}/${r.page}`),
    errors: runs.filter((r) => r.status === 'error').map((r) => `${r.width}x${r.height}/${r.theme}/${r.page}: ${r.error}`),
    scriptErrors: pageErrors + consoleErrors,
    pageErrors,
    consoleErrors,
    resourceLoadErrors: count('consoleErrors', (c) => c.resource),
    externalRequests,
    httpErrors: count('httpErrors'),
    httpErrorGroups: [...groups].sort().map(([key, n]) => ({ key, count: n })),
    requestFailures: count('requestFailures'),
    layoutFailures: runs
      .filter((r) => {
        if (!r.metrics) return false;
        const info = r.metrics.assistantHeading;
        const compact = r.page === 'pi' && r.width <= 375;
        return r.metrics.overflowX || r.metrics.theme.actual !== r.theme ||
          (r.page === 'personal-agent' && r.width <= 375 && r.metrics.inbox !== 1) ||
          (compact && (!info || info.directory !== 1 || info.conversationMenu !== 1 || info.width < 60 ||
            info.shortTitleClipped || info.shortStatusClipped));
      })
      .map((r) => `${r.width}x${r.height}/${r.theme}/${r.page}`),
    abortedRequests: runs.reduce((n, r) => n + r.abortedRequests, 0),
    averageMsPerPage: timing,
    bottomNav: runs.some((r) => r.metrics?.bottomNav?.rect?.visible),
    petIntersections,
    smallFonts: runs.reduce((n, r) => n + (r.metrics?.text?.smallFontCount || 0), 0),
    smallFontPages: runs
      .filter((r) => r.metrics?.text?.smallFontCount)
      .map((r) => `${r.width}x${r.height}/${r.theme}/${r.page}:${r.metrics.text.smallFontCount}`),
    clipped: runs
      .filter((r) => r.metrics?.clipped?.length)
      .map(
        (r) =>
          `${r.width}x${r.height}/${r.theme}/${r.page}: ` +
          r.metrics.clipped.map((c) => `${c.tag}${c.className ? '.' + c.className : '?'}(${c.scrollWidth}>${c.clientWidth})`).join('，'),
      ),
    shell,
    digest: sha256(JSON.stringify(runs.map((r) => [r.width, r.height, r.theme, r.page, r.digest]))),
  };
}

await mkdir(outputDir, { recursive: true });
const dataDir = await mkdtemp(resolve(tmpdir(), 'astral-shell-ui-'));
const adminToken = 'synthetic-shell-ui-admin-' + randomBytes(24).toString('hex');
const password = 'Synthetic-' + randomBytes(16).toString('hex');
const username = 'shellui' + randomBytes(4).toString('hex');
const distIndexSha256 = sha256(await readFile(resolve(distDir, 'index.html')));
let app, browser, front, appPort, fatal = null;
let piFixtureCalls = 0;
let securityHeaders = { 'X-Content-Type-Options': 'nosniff' };
const runs = [];
// ASTRAL_SHELL_SEED=1|dense：用合成业务数据代替空数据，夹具与启动选项来自 workbench-fixture.mjs。
const seedMode = (process.env.ASTRAL_SHELL_SEED || '').trim();
const fixture = seedMode ? await import('./workbench-fixture.mjs') : null;
let seedSummary = null;
try {
  app = await createApp({
    token: adminToken,
    dataDir,
    startBriefings: false,
    startInvestmentScheduler: false,
    startFocusRadar: false,
    startPersonalSchedules: false,
    startSuperagentDph: false,
    aiConfig: { apiKey: '', model: 'synthetic-fixture-model' },
    notifications: { start: false },
    ...(fixture ? fixture.workbenchAppOptions({ dense: seedMode === 'dense' }) : {}),
    dshRemote: emptyRemote(),
    piConfig: {
      url: 'http://shell-ui-fixture-pi',
      token: 'synthetic-fixture',
      // 合成 Pi：不联网，只返回确定性内容。
      fetch: async (url) => {
        const path = new URL(url).pathname;
        piFixtureCalls++;
        if (path === '/schedules/pending') return Response.json({ runs: [] });
        if (path === '/projects')
          return Response.json({ projects: [{ id: 'shell-ui', name: '壳层验收项目', readOnly: false }] });
        if (path === '/sessions/context')
          return Response.json({ model: 'synthetic-fixture-model', contextWindow: 128000 });
        if (path === '/cancel') return Response.json({ ok: true });
        return Response.json({ ok: true });
      },
    },
  });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  appPort = app.server.address().port;
  const proxy = (req, res) => {
    const upstream = httpRequest(
      { host: '127.0.0.1', port: appPort, method: req.method, path: req.url, headers: req.headers },
      (up) => {
        res.writeHead(up.statusCode || 502, up.headers);
        up.pipe(res);
      },
    );
    upstream.on('error', () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    req.pipe(upstream);
  };
  // 应用固定从 <仓库>/dist 提供静态页面，这里前置一个本地静态服务来提供指定构建目录，
  // 其余请求原样转给应用；静态响应沿用应用自己的安全头。
  const probe = await fetch('http://127.0.0.1:' + appPort + '/', { method: 'HEAD' });
  for (const name of ['x-content-type-options', 'referrer-policy', 'content-security-policy'])
    if (probe.headers.get(name))
      securityHeaders[name.replace(/(^|-)([a-z])/g, (m, dash, char) => char.toUpperCase())] = probe.headers.get(name);
  const distRoot = resolve(distDir);
  front = createHttpServer(async (req, res) => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || req.url.startsWith('/api/')) return proxy(req, res);
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    } catch {
      res.writeHead(400);
      return res.end();
    }
    let file = resolve(distRoot, '.' + pathname);
    if (file !== distRoot && !file.startsWith(distRoot + sep)) {
      res.writeHead(403);
      return res.end();
    }
    try {
      if ((await stat(file)).isDirectory()) file = resolve(file, 'index.html');
    } catch {
      if (extname(file)) {
        res.writeHead(404);
        return res.end();
      }
      file = resolve(distRoot, 'index.html');
    }
    try {
      const bytes = await readFile(file);
      res.writeHead(200, {
        ...securityHeaders,
        'Content-Type': MIME[extname(file).toLowerCase()] || 'application/octet-stream',
        'Cache-Control': 'no-store',
      });
      res.end(req.method === 'HEAD' ? undefined : bytes);
    } catch {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((r) => front.listen(0, '127.0.0.1', r));
  const server = 'http://127.0.0.1:' + front.address().port;
  const bootstrap = await fetch(server + '/api/auth/bootstrap', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + adminToken },
    body: JSON.stringify({ username, displayName: '壳层验收', password, adminToken }),
  });
  const owner = await bootstrap.json();
  if (!bootstrap.ok) throw new Error('创建合成管理员失败：' + JSON.stringify(owner));
  if (fixture) {
    seedSummary = await fixture.seedWorkbench({ app, server, account: owner, dense: seedMode === 'dense' });
    // 工作台夹具不含联系人、学习和塔罗三页，再由 pages-fixture.mjs 写入对话、学习记录与手记。
    const pagesFixture = await import('./pages-fixture.mjs');
    await pagesFixture.seedPages({ app, server, account: owner, dense: seedMode === 'dense' });
    seedSummary.pages = '联系人对话、学习记录、塔罗手记';
  }

  browser = await chromium.launch({ executablePath: chromePath, headless: true });
  for (const { width, height, theme } of combos) {
    const base = { width, height, theme, server };
    let pageRef = null;
    const context = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: 1,
      locale: 'zh-CN',
      timezoneId: 'Asia/Shanghai',
      colorScheme: theme,
      serviceWorkers: 'block',
    });
    // 每个页面一个事件桶；tracker.page 决定新事件记到哪个页面，inflight 记录在途的本机请求。
    const buckets = Object.fromEntries(PAGES.map((p) => [p.id, freshBucket()]));
    const inflight = new Map();
    const tracker = {
      page: STARTUP_PAGE.id,
      // 发起不足 1.2 秒且尚未完成的请求；常驻的长轮询请求超过 1.2 秒后不再阻止稳定判定。
      recentPending: () => [...inflight.values()].filter((t) => Date.now() - t < 1200).length,
      inflightPaths: () => [...inflight.keys()].map((url) => new URL(url).pathname),
      current: () => buckets[tracker.page],
      // 取走某个页面到目前为止的事件副本。
      snapshot: (id) => ({
        ...buckets[id],
        ...Object.fromEntries(EVENT_KEYS.map((key) => [key, [...buckets[id][key]]])),
      }),
    };
    try {
      await context.addInitScript(
        ({ account, theme, autoSync }) => {
          if (location.origin !== account.server) return;
          sessionStorage.setItem('astral.account', JSON.stringify(account));
          localStorage.setItem('astral.appearance', theme);
          localStorage.setItem('astral.appearanceMode', theme);
          // 写到服务器的塔罗手记，要打开同步才会出现在页面里。
          if (autoSync) localStorage.setItem('astral.settings', JSON.stringify({ autoSync: true }));
        },
        { account: { ...owner, server }, theme, autoSync: !!seedMode },
      );
      await context.route(/^https?:/, (route) =>
        new URL(route.request().url()).origin === server ? route.continue() : route.abort(),
      );
      context.on('request', (r) => {
        const raw = r.url();
        if (!/^https?:/.test(raw)) return;
        const url = new URL(raw);
        if (url.origin !== server) {
          tracker.current().externalRequests.push({ url: raw, type: r.resourceType() });
          return;
        }
        inflight.set(raw, Date.now());
        if (url.pathname.startsWith('/api/')) tracker.current().apiRequests++;
      });
      const done = (r) => inflight.delete(r.url());
      context.on('requestfinished', done);
      context.on('requestfailed', (r) => {
        done(r);
        const error = r.failure()?.errorText || 'unknown';
        // 页面卸载时被应用主动中止的请求属于正常现象，只计数。
        if (error === 'net::ERR_ABORTED') tracker.current().abortedRequests++;
        else tracker.current().requestFailures.push({ path: new URL(r.url()).pathname, error });
      });
      context.on('response', (r) => {
        if (r.status() >= 400)
          tracker.current().httpErrors.push({ status: r.status(), method: r.request().method(), path: new URL(r.url()).pathname });
      });
      const page = await context.newPage();
      pageRef = page;
      runs.push(...(await runCombination(page, base, tracker)));
    } catch (error) {
      // 首屏失败时整组无法验收，浏览器事件只归到发生异常的页面。
      // 首屏现场也要留一张截图，便于判断是白屏还是应用没启动。
      let landingShot = null;
      if (pageRef) {
        landingShot = `landing-${base.width}x${base.height}-${base.theme}.png`;
        await pageRef
          .screenshot({ path: resolve(outputDir, landingShot), fullPage: true, animations: 'disabled' })
          .catch(() => {
            landingShot = null;
          });
      }
      const failed = tracker.page;
      runs.push(
        ...PAGES.map((spec) =>
          emptyRecord({
            ...base,
            page: spec.id,
            label: spec.label,
            error: firstLine(error),
            ...(spec.id === failed ? tracker.snapshot(failed) : {}),
            ...(spec.id === STARTUP_PAGE.id && landingShot ? { screenshot: landingShot, note: '首屏未渲染，截图为失败现场' } : {}),
            digest: sha256(JSON.stringify(['error', null, firstLine(error)])),
          }),
        ),
      );
    } finally {
      await context.close().catch(() => {});
    }
  }
} catch (error) {
  fatal = firstLine(error);
} finally {
  await browser?.close().catch(() => {});
  for (const server of [front, app?.server])
    if (server) {
      server.closeAllConnections?.();
      await new Promise((r) => server.close(r)).catch(() => {});
    }
  await rm(dataDir, { recursive: true, force: true });
}
if (fatal) setupFailure('运行阶段失败：' + fatal);

const results = {
  schema: 1,
  generatedAt: new Date().toISOString(),
  execution: '进程内 createApp + 合成管理员与合成 Pi；无头 Chrome 真实点击导航，非真机',
  dist: distDir,
  distIndexSha256,
  piFixtureCalls,
  combos,
  viewports: VIEWPORTS,
  themes: THEMES,
  pages: PAGES,
  notes: {
    breakpoint:
      '宽于 1100px 是完整侧栏，769–1100px 是图标栏，两种布局都直接点侧栏导航；不宽于 768px 时侧栏是抽屉，PA、助手、工作台走底部导航的直达标签，其余页面经「更多」打开侧栏。',
    fixture:
      '进程内 createApp + 合成管理员 + 合成 Pi（/projects、/sessions/context 等确定性响应）；' +
      (seedSummary
        ? '业务数据为合成数据，经真实接口写入：' + JSON.stringify(seedSummary) + '。'
        : '业务数据为空，各页显示空状态。'),
  },
  runs,
};
results.summary = summarize(results);
const { ok, scriptErrors, externalRequests, layoutFailures } = results.summary;
const exitCode = ok !== combos.length * PAGES.length || scriptErrors || externalRequests || layoutFailures.length ? 1 : 0;
results.exitCode = exitCode;
await writeFile(resolve(outputDir, 'results.json'), JSON.stringify(results, null, 2) + '\n');
await writeGallery(results);
console.log('壳层验收完成：' + results.summary.screenshots + ' 张截图，' + results.summary.ok + '/' + runs.length + ' 个页面组合正常');
for (const row of results.summary.shell) {
  const join = (map) => Object.entries(map).map(([page, value]) => page + '=' + (value ?? '无')).join(' ');
  console.log(
    `  ${row.width}x${row.height} ${row.theme}: 侧栏宽 ${row.sidebarWidth ?? '无'}${row.sidebarVisible ? '' : '（不可见）'}；头部高 ${join(row.headerHeight)}；topbar-actions 右边缘 ${join(row.topbarActionsRight)}；底部导航 ${row.bottomNavVisible ? '有' : '无'}；桌宠 z=${row.petZIndex ?? '无'}${Object.keys(row.petIntersections).length ? '，遮挡 ' + join(row.petIntersections) : '，无遮挡'}${row.overflowX.length ? '；横向溢出 ' + row.overflowX.join(',') : ''}`,
  );
}
console.log(
  `  脚本异常 ${results.summary.scriptErrors}（pageerror ${results.summary.pageErrors}，console.error ${results.summary.consoleErrors}）；外部请求 ${results.summary.externalRequests}；HTTP 4xx/5xx ${results.summary.httpErrors}`,
);
console.log(
  `  平均每页耗时：导航 ${results.summary.averageMsPerPage.navigate}ms，等待稳定 ${results.summary.averageMsPerPage.settle}ms，截图 ${results.summary.averageMsPerPage.screenshot}ms`,
);
if (layoutFailures.length) console.log('  布局断言失败（横向溢出、主题或窄屏助手顶栏）：' + layoutFailures.join('，'));
if (results.summary.navMissing.length) console.log('  未找到入口：' + results.summary.navMissing.join('，'));
if (results.summary.timeouts.length) console.log('  超时：' + results.summary.timeouts.join('，'));
if (results.summary.errors.length) console.log('  其他错误：' + results.summary.errors.join('；'));
for (const g of results.summary.httpErrorGroups) console.log('  HTTP ' + g.key + ' ×' + g.count);
for (const hit of results.summary.petIntersections)
  console.log(
    `  桌宠遮挡 ${hit.width}x${hit.height} ${hit.theme} ${hit.page}: ${hit.count} 个控件（${hit.elements.join(' / ')}）`,
  );
console.log(`  可见文字小于 12px：${results.summary.smallFonts} 处`);
if (results.summary.smallFontPages.length)
  console.log(
    '  分布：' +
      [...new Set(results.summary.smallFontPages.map((item) => item.split('/').pop()))]
        .map((key) => key + '（每种视口 × 主题）')
        .join('，'),
  );
if (results.summary.clipped.length) console.log('  自身裁切横向溢出：' + results.summary.clipped.slice(0, 8).join('；'));
console.log('结果：' + resolve(outputDir, 'results.json') + '，' + resolve(outputDir, 'gallery.html'));
// 等 stdout 写完再退出，避免管道输出被截断。
await new Promise((resolve) => process.stdout.write('', resolve));
process.exit(exitCode);

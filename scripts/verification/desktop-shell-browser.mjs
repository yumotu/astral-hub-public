// 桌面壳验收：用 Electron 启动真实的桌面外壳（desktop/ 里的主进程与预加载脚本，不改动产品代码），
// 窗口里加载与构建产物相同的网页；应用是进程内启动的离线实例（临时数据目录 + 合成管理员 + 合成数据）。
// 做法：把 desktop/ 里的脚本和 package.json 复制到临时目录，构建产物复制为其中的 web/，等同于 npm run desktop:dev
//      的准备步骤，只是不往仓库目录里写文件。Electron 的用户数据目录也是临时目录，不使用本机已安装应用的资料。
// 窗口大小：1360×900 和 1024×768 两种，各看浅色和深色；另外用 760×800 的窄窗口看侧栏抽屉。
// 检查项：没有横向溢出、小于 12px 的文字、页面脚本异常和外部请求；顶栏高度随宽度变化，操作区不越出窗口；
//        命令面板可以用快捷键和顶栏按钮打开，打开后焦点在搜索框，按 Esc 关闭；
//        投资研究的详情抽屉从右侧滑出、不越出窗口，可以关闭；窄窗口下侧栏是从左侧滑出的抽屉，可以关闭；
//        macOS 全屏时顶栏出现窗口控制条，不压住顶栏上的其他控件，最小化和退出全屏可用（整个运行只检查一次）。
// 用法：node scripts/verification/desktop-shell-browser.mjs [dist目录] [输出目录]
// 环境变量：ASTRAL_PLAYWRIGHT_MODULE 指向 playwright-core 入口（工作树未安装该依赖）；
//          ASTRAL_ELECTRON_PATH 指向 Electron 可执行文件（默认取 desktop/node_modules 里安装的 electron）；
//          ASTRAL_DESKTOP_MATRIX=1360x900:light 可只跑部分组合（默认完整矩阵）。
// 退出码：0 正常；1 存在不符合检查项、页面脚本异常或外部请求；2 启动失败。
// 运行期间屏幕上会出现桌面窗口，并进入一次全屏。不读取 .env、不访问外网，应用与静态服务只监听 127.0.0.1；
// 凭据全部为随机合成值，结束时关闭应用并删除临时目录。
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { startOfflineApp } from './offline-app.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const distDir = resolve(process.argv[2] || resolve(repoRoot, 'dist'));
const outputDir = resolve(process.argv[3] || resolve(tmpdir(), 'astral-desktop-shell'));
const run = promisify(execFile);
// macOS 以外的系统没有全屏窗口控制条，只做窗口、命令面板和抽屉的检查。
const darwin = process.platform === 'darwin';
const SHORTCUT = darwin ? 'Meta' : 'Control';
const WINDOWS = [
  { size: [1360, 900], drawer: 'investment' },
  { size: [1024, 768], drawer: 'investment' },
  { size: [760, 800], drawer: 'sidebar' },
];
const THEMES = ['light', 'dark'];
const ALL = WINDOWS.flatMap((window) => THEMES.map((theme) => ({ ...window, theme })));
const pick = (arg) =>
  (arg || ALL.map((c) => `${c.size[0]}x${c.size[1]}:${c.theme}`).join(','))
    .split(',')
    .map((item) => {
      const [size, theme] = item.trim().split(':');
      const found = ALL.find((c) => `${c.size[0]}x${c.size[1]}` === size && c.theme === theme);
      if (!found) throw new Error('未知的组合：' + item);
      return found;
    });

async function loadDriver() {
  try {
    return (await import(process.env.ASTRAL_PLAYWRIGHT_MODULE || 'playwright-core'))._electron;
  } catch (error) {
    if (error?.code !== 'ERR_MODULE_NOT_FOUND') throw error;
    console.error(
      [
        '无法加载浏览器驱动 "playwright-core"（ERR_MODULE_NOT_FOUND）。',
        '请用 ASTRAL_PLAYWRIGHT_MODULE 指向本机可用的入口文件，例如：',
        '  ASTRAL_PLAYWRIGHT_MODULE=/path/to/node_modules/playwright-core/index.mjs node <脚本>',
      ].join('\n'),
    );
    process.exit(2);
  }
}

/** Electron 可执行文件：环境变量优先，否则用 desktop 里安装的 electron。 */
function electronBinary() {
  if (process.env.ASTRAL_ELECTRON_PATH) return process.env.ASTRAL_ELECTRON_PATH;
  try {
    return createRequire(import.meta.url)(resolve(repoRoot, 'desktop/node_modules/electron'));
  } catch (error) {
    console.error(
      [
        '[桌面壳验收] 找不到 Electron。',
        '请在 desktop 目录安装项目固定的版本（npm ci --prefix desktop），或用 ASTRAL_ELECTRON_PATH 指向 Electron 可执行文件。',
        String(error?.message || error).split('\n')[0],
      ].join('\n'),
    );
    process.exit(2);
  }
}

/** 与 npm run desktop:dev 的准备步骤相同：desktop 里的脚本加上构建产物，放在临时目录里。 */
async function prepareShell(tempDir) {
  const source = resolve(repoRoot, 'desktop');
  const target = join(tempDir, 'app');
  await mkdir(target, { recursive: true });
  for (const name of await readdir(source))
    if (/\.(?:cjs|json)$/.test(name)) await cp(join(source, name), join(target, name));
  await cp(distDir, join(target, 'web'), { recursive: true });
  return target;
}

// 序列化后在窗口里执行，不能引用外部变量。数值保留一位小数。
function measurePage() {
  const round = (n) => Math.round(n * 10) / 10;
  const rect = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: round(r.left), y: round(r.top), right: round(r.right), bottom: round(r.bottom), width: round(r.width), height: round(r.height) };
  };
  const shown = (el) => {
    if (!el) return false;
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.01 && r.width > 0 && r.height > 0;
  };
  const html = document.documentElement;
  const label = (el) =>
    el.tagName.toLowerCase() +
    (typeof el.className === 'string' && el.className ? '.' + el.className.split(' ')[0] : '');
  let small = 0;
  const smallSamples = [];
  for (const el of (document.querySelector('.workspace') || document.body).querySelectorAll('*')) {
    const ownText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    if (!ownText || el.closest('.sr-only')) continue;
    const details = el.closest('details');
    if (details && !details.open && !details.querySelector(':scope > summary')?.contains(el)) continue;
    if (!shown(el)) continue;
    const size = parseFloat(getComputedStyle(el).fontSize);
    if (size < 12) {
      small++;
      if (smallSamples.length < 5) smallSamples.push(label(el) + ':' + size);
    }
  }
  const sidebar = document.querySelector('aside.sidebar');
  const sidebarNav = sidebar?.querySelector('nav[aria-label="主导航"]');
  const nav = document.querySelector('nav.mobile-bottom-nav');
  return {
    viewport: { width: innerWidth, height: innerHeight, scrollWidth: html.scrollWidth },
    overflowX: html.scrollWidth > innerWidth,
    theme: html.dataset.theme ?? null,
    smallFonts: small,
    smallSamples,
    topbar: rect(document.querySelector('header.topbar')),
    crumb: document.querySelector('header.topbar .crumb b')?.textContent ?? null,
    actions: rect(document.querySelector('.topbar-actions')),
    sidebar: {
      rect: rect(sidebar),
      shown: shown(sidebar),
      open: sidebar?.classList.contains('open') ?? false,
      overflowX: !!sidebarNav && sidebarNav.scrollWidth > sidebarNav.clientWidth,
      pluginTitles: sidebarNav?.querySelectorAll('.sidebar-plugin-shelf button[title]').length ?? 0,
    },
    bottomNav: { rect: rect(nav), shown: shown(nav) },
    bridge: !!window.astralDesktop,
    palette: rect(document.querySelector('[role="dialog"][aria-label="命令面板"]')),
    paletteInputFocused: document.activeElement?.getAttribute('aria-label') === '搜索命令',
    results: document.querySelectorAll('[role="listbox"][aria-label="结果"] [role="option"]').length,
    bodyLocked: document.body.style.overflow === 'hidden',
  };
}

// 两个矩形是否有超过 0.5px 的交叠。
const overlaps = (a, b) =>
  !!a &&
  !!b &&
  Math.min(a.right, b.right) - Math.max(a.x, b.x) > 0.5 &&
  Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y) > 0.5;
const inside = (rect, viewport) =>
  !!rect && rect.x >= -0.5 && rect.y >= -0.5 && rect.right <= viewport.width + 0.5 && rect.bottom <= viewport.height + 0.5;

const issues = [];
const records = [];
let app = null;
let desktop = null;
let tempDir = null;
try {
  if (!(await stat(resolve(distDir, 'index.html')).catch(() => null)))
    throw new Error('找不到构建产物，请先运行 npm run build：' + distDir);
  const combos = pick(process.env.ASTRAL_DESKTOP_MATRIX);
  await mkdir(outputDir, { recursive: true });
  tempDir = await mkdtemp(resolve(tmpdir(), 'astral-desktop-shell-'));
  const appDir = await prepareShell(tempDir);
  const profile = join(tempDir, 'profile');
  app = await startOfflineApp({ repoRoot, distDir, displayName: '桌面壳验收', tag: 'desktopshell', pages: 'normal' });
  const electron = await loadDriver();
  desktop = await electron.launch({
    executablePath: electronBinary(),
    // 用户数据目录必须是临时目录：本机已安装应用的资料里有真实的服务器地址和登录态。
    args: [`--user-data-dir=${profile}`, appDir],
    timeout: 60_000,
  });
  const page = await desktop.firstWindow();
  page.setDefaultTimeout(15000);
  const events = { pageErrors: [], consoleErrors: [], httpErrors: [], externalRequests: [] };
  page.on('pageerror', (e) => events.pageErrors.push(String(e.message).slice(0, 200)));
  // 内嵌字体的地址很长，只保留开头，便于看清是哪条策略拦截的。
  page.on('console', (m) =>
    m.type() === 'error' && events.consoleErrors.push(m.text().replace(/base64,[^']+/, 'base64,…').slice(0, 420)),
  );
  page.on('response', (r) => {
    if (r.status() >= 400) events.httpErrors.push(`${r.status()} ${new URL(r.url()).pathname}`);
  });
  page.on('request', (r) => {
    const url = r.url();
    if (/^https?:/.test(url) && new URL(url).origin !== new URL(app.server).origin)
      events.externalRequests.push(url.slice(0, 160));
  });
  await page.waitForSelector('.workspace', { timeout: 30000 });
  const runtime = await desktop.evaluate(({ app }) => ({
    userData: app.getPath('userData'),
    name: app.getName(),
    electron: process.versions.electron,
    packaged: app.isPackaged,
  }));
  // 资料目录必须是刚才指定的临时目录，否则说明隔离没有生效，立即停止。
  const isolated = (await realpath(runtime.userData)) === (await realpath(profile));
  if (!isolated) issues.push(`Electron 使用的资料目录不是临时目录：${runtime.userData}`);

  const account = { ...app.owner, server: app.server };
  const signIn = async (theme) => {
    await page.evaluate(
      ({ account, theme }) => {
        // 桌面应用的页面地址是 astral://app/，服务器地址要像真实使用时一样写在设置里。
        localStorage.setItem('astral.settings', JSON.stringify({ url: account.server }));
        sessionStorage.setItem('astral.account', JSON.stringify(account));
        localStorage.setItem('astral.appearance', theme);
        localStorage.setItem('astral.appearanceMode', theme);
      },
      { account, theme },
    );
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.workspace', { timeout: 20000 });
    await page.waitForFunction((value) => document.documentElement.dataset.theme === value, theme, {
      timeout: 10000,
    });
    await page.waitForTimeout(800);
  };
  const setWindow = (size) =>
    desktop.evaluate(({ BrowserWindow }, [width, height]) => {
      const win = BrowserWindow.getAllWindows()[0];
      win.setFullScreen(false);
      win.setBounds({ width, height });
      return { bounds: win.getBounds(), content: win.getContentSize() };
    }, size);
  const shot = (name) => page.screenshot({ path: resolve(outputDir, `${name}.png`), animations: 'disabled' });
  const openWorkspace = async (narrow) => {
    if (narrow) await page.locator('nav.mobile-bottom-nav').getByRole('button', { name: /^工作台/ }).first().click();
    else await page.locator('aside.sidebar nav[aria-label="主导航"] button[aria-label="工作台"]').first().click();
    await page.waitForFunction(() => document.querySelector('header.topbar .crumb b')?.textContent === '工作台');
    await page.waitForTimeout(600);
  };
  // 等打开、关闭等过渡动画结束再取位置。
  const settle = async () => {
    await page
      .waitForFunction(
        () => document.getAnimations().every((a) => a.playState !== 'running' || a.effect?.getTiming().iterations === Infinity),
        null,
        { timeout: 3000 },
      )
      .catch(() => {});
    await page.waitForTimeout(250);
  };
  const closePalette = async () => {
    await page.keyboard.press('Escape');
    await page.locator('[role="dialog"][aria-label="命令面板"]').waitFor({ state: 'hidden', timeout: 5000 });
  };

  for (const [index, combo] of combos.entries()) {
    const name = `${combo.size[0]}x${combo.size[1]}-${combo.theme}`;
    const record = { combo: name, drawer: combo.drawer };
    const expect = (ok, message) => {
      if (ok) return;
      record.error ??= message;
      issues.push(`${name}: ${message}`);
    };
    const narrow = combo.size[0] <= 768;
    try {
      record.window = await setWindow(combo.size);
      await signIn(combo.theme);
      await openWorkspace(narrow);
      const view = await page.evaluate(measurePage);
      record.view = view;
      await shot(`workspace-${name}`);

      expect(view.bridge, '窗口里没有桌面桥接（预加载脚本没有生效）');
      expect(!view.overflowX, '页面出现横向溢出');
      expect(view.sidebar.pluginTitles === 0, '插件入口显示原生悬浮提示');
      expect(view.smallFonts === 0, `可见文字小于 12px：${view.smallSamples.join('，')}`);
      // 顶栏从侧栏右缘铺到内容区右缘；桌面端为桌宠留出的右侧区域不算在内。
      expect(
        view.topbar &&
          view.topbar.x === (view.sidebar.shown ? view.sidebar.rect.right : 0) &&
          view.topbar.right <= view.viewport.width &&
          inside(view.topbar, view.viewport) &&
          view.actions &&
          view.actions.x >= view.topbar.x &&
          view.actions.right <= view.topbar.right &&
          view.actions.y >= view.topbar.y &&
          view.actions.bottom <= view.topbar.bottom,
        '顶栏没有铺满侧栏以外的宽度，或操作区越出顶栏',
      );
      // 顶栏在宽于 768px 时高 52px，其余宽度高 48px。
      const topbarHeight = view.viewport.width > 768 ? 52 : 48;
      expect(view.topbar?.height === topbarHeight, `顶栏高度 ${view.topbar?.height}，应为 ${topbarHeight}`);
      expect(view.crumb === '工作台', `面包屑是「${view.crumb}」`);
      expect(inside(view.actions, view.viewport), '顶栏操作区越出窗口');
      if (narrow) {
        expect(!view.sidebar.shown, '窄窗口下侧栏不应该直接显示');
        expect(view.bottomNav.shown, '窄窗口下没有底部导航');
      } else {
        expect(view.sidebar.shown, '侧栏没有显示');
        expect(!view.sidebar.overflowX, '侧栏内部出现横向溢出');
        expect(!view.bottomNav.shown, '宽窗口下不应该出现底部导航');
        // 侧栏占去的位置从顶栏里扣除，操作区不与侧栏重叠。
        expect(view.actions?.x >= view.sidebar.rect.right, '顶栏操作区与侧栏重叠');
      }

      // ---------- 命令面板：快捷键与顶栏按钮都能打开，焦点在搜索框，Esc 关闭 ----------
      await page.keyboard.press(`${SHORTCUT}+k`);
      await page.locator('[role="dialog"][aria-label="命令面板"]').waitFor({ state: 'visible', timeout: 5000 });
      await settle();
      let palette = await page.evaluate(measurePage);
      record.palette = palette.palette;
      await shot(`palette-${name}`);
      expect(inside(palette.palette, palette.viewport), '命令面板越出窗口');
      expect(palette.paletteInputFocused, '命令面板打开后焦点不在搜索框');
      expect(palette.bodyLocked, '命令面板打开期间页面没有锁定滚动');
      await page.keyboard.type('设置');
      await page.waitForTimeout(400);
      const results = await page.evaluate(
        () => document.querySelectorAll('[role="listbox"][aria-label="结果"] [role="option"]').length,
      );
      record.paletteResults = results;
      expect(results > 0, '输入「设置」后命令面板没有结果');
      await closePalette();
      expect(
        (await page.locator('button.cmdk-trigger').getAttribute('aria-expanded')) === 'false',
        '关闭后顶栏按钮仍报告展开状态',
      );
      // 不宽于 768px 的窗口里顶栏不显示搜索按钮，命令面板只能用快捷键打开。
      record.paletteTrigger = (await page.locator('button.cmdk-trigger').first().isVisible()) ? 'button' : 'shortcut-only';
      if (record.paletteTrigger === 'button') {
        await page.locator('button.cmdk-trigger').click();
        await page.locator('[role="dialog"][aria-label="命令面板"]').waitFor({ state: 'visible', timeout: 5000 });
        await closePalette();
      }
      record.paletteClosed = !(await page.locator('[role="dialog"][aria-label="命令面板"]').isVisible());

      // ---------- 抽屉 ----------
      if (combo.drawer === 'investment') {
        await page.locator('aside.sidebar nav[aria-label="主导航"] button[aria-label="打开插件 投资研究"]').first().click();
        await page
          .locator('main [role="button"][aria-label^="查看 "]')
          .first()
          .click();
        const drawer = page.locator('aside.investment-detail-drawer[role="dialog"]');
        await drawer.waitFor({ state: 'visible', timeout: 8000 });
        await settle();
        record.drawer = await drawer.evaluate((el) => {
          const r = el.getBoundingClientRect();
          const round = (n) => Math.round(n * 10) / 10;
          return {
            x: round(r.left),
            right: round(r.right),
            y: round(r.top),
            bottom: round(r.bottom),
            width: round(r.width),
            height: round(r.height),
            viewport: { width: innerWidth, height: innerHeight },
            // 页面出现滚动条时，布局宽度比窗口宽度小。
            layoutWidth: document.documentElement.clientWidth,
            backdrop: !!document.querySelector('.investment-detail-backdrop'),
          };
        });
        await shot(`drawer-investment-${name}`);
        expect(record.drawer.right === record.drawer.layoutWidth, '详情抽屉没有贴住窗口右缘');
        expect(record.drawer.width <= 460, `详情抽屉宽 ${record.drawer.width}，超过 460px`);
        expect(record.drawer.y >= -0.5 && record.drawer.bottom <= record.drawer.viewport.height + 0.5, '详情抽屉越出窗口高度');
        expect(record.drawer.backdrop, '详情抽屉背后没有遮罩');
        await page.getByRole('button', { name: '关闭资产详情' }).click();
        await drawer.waitFor({ state: 'hidden', timeout: 5000 });
        record.drawerClosed = true;
      } else {
        await page.locator('nav.mobile-bottom-nav').getByRole('button', { name: /^更多/ }).first().click();
        const sidebar = page.locator('aside.sidebar.open');
        await sidebar.waitFor({ state: 'visible', timeout: 8000 });
        await settle();
        record.drawer = await sidebar.evaluate((el) => {
          const r = el.getBoundingClientRect();
          const nav = document.querySelector('nav.mobile-bottom-nav')?.getBoundingClientRect();
          const round = (n) => Math.round(n * 10) / 10;
          return {
            x: round(r.left),
            right: round(r.right),
            y: round(r.top),
            bottom: round(r.bottom),
            width: round(r.width),
            viewport: { width: innerWidth, height: innerHeight },
            navTop: nav ? round(nav.top) : null,
            scrim: !!document.querySelector('.nav-scrim.is-open'),
          };
        });
        await shot(`drawer-sidebar-${name}`);
        expect(record.drawer.x >= -0.5 && record.drawer.right <= record.drawer.viewport.width + 0.5, '侧栏抽屉越出窗口宽度');
        expect(record.drawer.bottom <= (record.drawer.navTop ?? record.drawer.viewport.height) + 0.5, '侧栏抽屉压住底部导航');
        expect(record.drawer.scrim, '侧栏抽屉背后没有遮罩');
        // 遮罩铺满窗口，点抽屉右侧、页面中部的那一块。
        await page.locator('.nav-scrim.is-open').click({ position: { x: record.drawer.width + 120, y: 200 } });
        await sidebar.waitFor({ state: 'hidden', timeout: 5000 });
        record.drawerClosed = true;
      }

      // ---------- 窗口控制条：只在 macOS 全屏时出现，整个运行检查一次 ----------
      // 全屏下点「最小化窗口」会先退出全屏再最小化，所以先检查「退出全屏」，再进入一次全屏检查最小化。
      if (darwin && index === 0) {
        const bar = page.locator('.desktop-window-bar');
        const enterFullScreen = async () => {
          await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setFullScreen(true));
          await bar.waitFor({ state: 'visible', timeout: 15000 });
          await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
          await page.waitForTimeout(800);
        };
        const fullscreen = () =>
          desktop.evaluate(({ BrowserWindow }) => {
            const win = BrowserWindow.getAllWindows()[0];
            return { fullScreen: win.isFullScreen(), minimized: win.isMinimized() };
          });
        // 等窗口状态满足条件；超时后返回当时的状态，由调用方判断。
        const waitState = async (ready) => {
          for (let attempt = 0; attempt < 80 && !ready(await fullscreen()); attempt++) await page.waitForTimeout(100);
          return fullscreen();
        };
        await enterFullScreen();
        const controls = await page.evaluate(() => {
          const rect = (el) => {
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return { x: r.left, y: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
          };
          const barEl = document.querySelector('.desktop-window-bar');
          return {
            bar: rect(barEl),
            topbar: rect(document.querySelector('header.topbar')),
            actions: [...document.querySelectorAll('header.topbar .topbar-actions > *')].map((el) => ({
              label: el.getAttribute('aria-label') || el.textContent.trim().slice(0, 12),
              rect: rect(el),
            })),
            crumb: rect(document.querySelector('header.topbar .crumb')),
            buttons: [...barEl.querySelectorAll('button')].map((el) => ({
              label: el.getAttribute('aria-label'),
              rect: rect(el),
              disabled: el.disabled,
            })),
            marked: 'desktopFullscreen' in document.documentElement.dataset,
            status: null,
          };
        });
        controls.status = await page.evaluate(() => window.astralDesktop.windowControls.status());
        record.fullscreen = { ...(await fullscreen()), ...controls };
        await shot(`fullscreen-light`);
        expect(record.fullscreen.fullScreen, '窗口没有进入全屏');
        expect(controls.marked, '全屏时页面没有标记 desktopFullscreen');
        expect(controls.status?.platform === 'darwin' && controls.status.fullScreen === true, '窗口控制状态不正确');
        // 控制条是窗口顶部单独的一条，应用整体在它下方。
        expect(controls.bar?.y === 0 && controls.bar?.bottom <= (controls.topbar?.y ?? 0) + 0.5, '窗口控制条压住了顶栏');
        expect(
          [...controls.actions.map((item) => item.rect), controls.crumb].every((rect) => !overlaps(rect, controls.bar)),
          '窗口控制条压住了顶栏上的其他控件',
        );
        expect(
          controls.buttons.map((b) => b.label).join(',') === '关闭窗口,最小化窗口,退出全屏',
          '窗口控制条的按钮不齐',
        );
        expect(controls.buttons.every((b) => !b.disabled && b.rect.width >= 20 && b.rect.height >= 20), '窗口控制条的按钮过小或不可用');
        // 切到深色再看一次：控制条跟随主题，仍然可用。
        await page.locator('header.topbar .topbar-actions button', { hasText: '深色' }).first().click();
        await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark', null, { timeout: 5000 });
        await page.waitForTimeout(500);
        expect(await bar.isVisible(), '深色主题下窗口控制条消失了');
        await shot(`fullscreen-dark`);
        await page.getByRole('button', { name: '退出全屏' }).click();
        record.fullscreen.afterExit = await waitState((state) => !state.fullScreen && !state.minimized);
        expect(record.fullscreen.afterExit.fullScreen === false, '点「退出全屏」后窗口仍是全屏');
        await bar.waitFor({ state: 'hidden', timeout: 5000 });
        await enterFullScreen();
        await page.getByRole('button', { name: '最小化窗口' }).click();
        record.fullscreen.afterMinimize = await waitState((state) => state.minimized);
        expect(record.fullscreen.afterMinimize.minimized, '点「最小化窗口」后窗口没有最小化');
        await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].restore());
        record.fullscreen.afterRestore = await waitState((state) => !state.minimized);
        expect(!record.fullscreen.afterRestore.minimized, '恢复后窗口仍处于最小化');
        await bar.waitFor({ state: 'hidden', timeout: 5000 });
        record.fullscreen.restored = record.fullscreen.afterMinimize.minimized && !record.fullscreen.afterRestore.minimized;
      }
      record.status = record.error ? 'error' : 'ok';
    } catch (error) {
      record.status = 'error';
      record.error = String(error?.message || error).split('\n')[0].slice(0, 300);
      issues.push(`${name}: ${record.error}`);
      await shot(`failed-${name}`).catch(() => {});
    }
    records.push(record);
  }

  const summary = {
    combos: records.length,
    ok: records.filter((record) => record.status === 'ok').length,
    issues: issues.length,
    pageErrors: events.pageErrors.length,
    consoleErrors: events.consoleErrors.length,
    httpErrors: events.httpErrors.length,
    externalRequests: events.externalRequests.length,
  };
  for (const key of ['pageErrors', 'consoleErrors', 'httpErrors', 'externalRequests'])
    if (events[key].length) issues.push(...events[key].slice(0, 5).map((item) => `${key}：${item}`));
  const result = {
    schema: 1,
    generatedAt: new Date().toISOString(),
    execution: 'Electron 启动真实的 desktop/ 外壳（临时目录里的副本，代码与构建产物未改动）+ 进程内离线应用；非打包后的安装包',
    dist: distDir,
    runtime,
    electronPath: process.env.ASTRAL_ELECTRON_PATH ? 'ASTRAL_ELECTRON_PATH' : 'desktop/node_modules/electron',
    isolatedProfile: isolated,
    summary,
    issues,
    records,
  };
  await writeFile(resolve(outputDir, 'results.json'), JSON.stringify(result, null, 2) + '\n');
  console.log(
    `桌面壳验收完成：Electron ${runtime.electron}，${summary.ok}/${summary.combos} 个窗口组合正常；问题 ${issues.length} 个`,
  );
  console.log(
    `  页面脚本异常 ${summary.pageErrors}（console.error ${summary.consoleErrors}）；外部请求 ${summary.externalRequests}；HTTP 4xx/5xx ${summary.httpErrors}`,
  );
  for (const record of records)
    console.log(
      `  ${record.combo}: 视口 ${record.view?.viewport.width}x${record.view?.viewport.height}，顶栏高 ${record.view?.topbar?.height}，侧栏宽 ${record.view?.sidebar.rect?.width}，命令面板结果 ${record.paletteResults ?? '无'}，抽屉 ${record.drawer ? Math.round(record.drawer.width) + 'px' : '无'}${record.status === 'ok' ? '' : '，出错：' + record.error}`,
    );
  if (records.some((record) => record.fullscreen?.restored))
    console.log('  全屏窗口控制条：进入全屏后出现，退出全屏和最小化后恢复都正常');
  for (const issue of issues) console.log('  问题：' + issue);
  console.log('结果：' + resolve(outputDir, 'results.json'));
  process.exitCode = issues.length ? 1 : 0;
} catch (error) {
  console.error('\n[桌面壳验收] 无法运行：\n' + String(error?.message || error).split('\n')[0].slice(0, 400) + '\n');
  process.exitCode = 2;
} finally {
  await desktop?.close().catch(() => {});
  await app?.close().catch(() => {});
  if (tempDir) await rm(tempDir, { recursive: true, force: true });
}

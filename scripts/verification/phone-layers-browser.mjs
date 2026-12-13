// 手机层级收纳验收：进程内启动应用（临时数据目录 + 合成管理员 + 合成数据），
// 用手机视口和真实触摸事件检查栏目面板、全屏滑动、浮层保护和工作台概览的分栏，并截图。
// 用法：node scripts/verification/phone-layers-browser.mjs [dist目录] [输出目录]
// 环境变量：ASTRAL_PLAYWRIGHT_MODULE 指向 playwright-core 入口（工作树未安装该依赖）；
//          ASTRAL_CHROME_PATH 可覆盖 Chrome 可执行文件路径；
//          ASTRAL_LAYERS_MATRIX=375x812:light,320x568:light 可只跑部分组合（默认 375 浅色、320 浅色、375 深色、600 浅色）。
// 退出码：0 全部检查通过；1 有检查未通过、页面脚本异常或横向溢出；2 启动失败。
// 不读取 .env、不访问外网，应用与静态服务只监听 127.0.0.1；凭据全部为随机合成值。
import { openPaSettings } from './pa-controls.mjs';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const distDir = resolve(process.argv[2] || resolve(repoRoot, 'dist'));
const outputDir = resolve(process.argv[3] || resolve(tmpdir(), 'astral-phone-layers'));
const DEFAULT_MATRIX = [
  [375, 812, 'light'],
  [320, 568, 'light'],
  [375, 812, 'dark'],
  [600, 900, 'light'],
];
const matrix = process.env.ASTRAL_LAYERS_MATRIX
  ? process.env.ASTRAL_LAYERS_MATRIX.split(',').map((item) => {
      const [width, height, theme] = item.split(/[:x]/);
      return [Number(width), Number(height), theme];
    })
  : DEFAULT_MATRIX;
await mkdir(outputDir, { recursive: true });
const { chromium } = await import(process.env.ASTRAL_PLAYWRIGHT_MODULE);
const { chromePath, signInContext, startOfflineApp } = await import(
  pathToFileURL(join(repoRoot, 'scripts/verification/offline-app.mjs')).href
);

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const checks = [];
const results = [];
const check = (tag, name, ok, detail = '') => checks.push({ tag, name, ok: !!ok, detail });

let exitCode = 0;
let browser;
let app;
try {
  app = await startOfflineApp({
    repoRoot,
    distDir,
    displayName: '层级验收',
    tag: 'phone-layers',
    pages: true,
  });
  browser = await chromium.launch({ executablePath: chromePath, headless: true });
} catch (error) {
  console.error('启动失败：' + (error?.stack || error));
  process.exit(2);
}
try {
  for (const [width, height, theme] of matrix) {
    const tag = `${width}x${height}-${theme}`;
    const context = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: 2,
      locale: 'zh-CN',
      timezoneId: 'Asia/Shanghai',
      colorScheme: theme,
      hasTouch: true,
      isMobile: true,
    });
    await signInContext(context, { server: app.server, owner: app.owner, theme, autoSync: true });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.setDefaultTimeout(15000);
    await page.goto(app.server + '/', { waitUntil: 'domcontentloaded' });
    const client = await context.newCDPSession(page);
    const shot = (name) => page.screenshot({ path: join(outputDir, `${name}-${tag}.png`) });

    // 一次真实触摸滑动：按下、连续移动、松开。页面把超过 650ms 的滑动当作慢速拖动而不处理，
    // 所以移动之间不额外等待，并在最后核对每次滑动实际用了多久。
    let slowestSwipe = 0;
    let slowSwipes = 0;
    let stuckSwipes = 0;
    // 页面忙着渲染时，发出去的触摸事件会被拖慢。滑动前先等页面空下来；
    // 如果这一次仍然太慢（页面不处理它，状态没有变化），等一下再滑一次。
    const dispatch = async (x0, y0, dx, dy) => {
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => setTimeout(done, 0))));
      const point = (x, y) => [{ x: Math.round(x), y: Math.round(y), id: 1 }];
      const startedAt = Date.now();
      await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(x0, y0) });
      for (let step = 1; step <= 6; step++) {
        await client.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: point(x0 + (dx * step) / 6, y0 + (dy * step) / 6),
        });
      }
      await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      const duration = Date.now() - startedAt;
      return duration;
    };
    const swipe = async (x0, y0, dx, dy = 0) => {
      for (let attempt = 1; ; attempt++) {
        const before = (await state()).shell;
        const duration = await dispatch(x0, y0, dx, dy);
        await sleep(650);
        // 只有滑动太慢、而且面板状态确实没有变化时才重发：
        // 600–650ms 之间的滑动页面仍然会处理，再滑一次就会把面板重新打开。
        if (duration < 600 || (await state()).shell !== before) {
          slowestSwipe = Math.max(slowestSwipe, duration);
          return;
        }
        if (attempt >= 4) {
          slowestSwipe = Math.max(slowestSwipe, duration);
          stuckSwipes += 1;
          return;
        }
        slowSwipes += 1;
      }
    };
    // 向左滑打开右侧面板。起点避开顶栏、底部导航和输入区。
    let lastStart = '';
    const leftSwipe = async () => {
      lastStart = await under(width * 0.82, height * 0.46);
      await swipe(width * 0.82, height * 0.46, -width * 0.68);
    };
    const state = () =>
      page.evaluate(() => {
        const panel = document.querySelector('.page-section-panel');
        return {
          shell: document.querySelector('.shell')?.dataset.mobilePanel ?? null,
          sections: panel ? panel.classList.contains('is-open') : null,
          trigger: document.querySelector('.page-section-trigger')?.textContent.replace(/\s+/g, ' ').trim() ?? null,
          overflow: document.documentElement.scrollWidth - innerWidth,
        };
      });
    const hidden = (selector) =>
      page.evaluate((item) => {
        const node = document.querySelector(item);
        return node ? getComputedStyle(node).display === 'none' : null;
      }, selector);
    const nav = page.locator('nav.mobile-bottom-nav');
    const trigger = page.locator('.page-section-trigger');
    // 切到某个页面后等它的栏目按钮出现，再留一点时间给首屏渲染。
    const openPage = async (name) => {
      await nav.getByRole('button', { name }).first().click();
      await trigger.waitFor({ state: 'attached' });
      await page.waitForTimeout(700);
    };
    // 每一段检查单独执行：一段出错只记为未通过，先收起面板和下拉，再继续下一段。
    const section = async (name, run) => {
      await page.evaluate(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        document.querySelectorAll('details[open]').forEach((node) => {
          node.open = false;
        });
      });
      await page.waitForTimeout(500);
      try {
        await run();
      } catch (error) {
        // 带上出错的步骤和它等待的元素，偶发失败时才查得下去。
        const lines = String(error?.message || error)
          .split('\n')
          .map((line) => line.trim())
          .filter((line) => /^(locator\.|waiting for|<|.*intercepts)/.test(line));
        check(tag, name, false, lines.slice(0, 4).join(' | ').slice(0, 420) || String(error));
      }
    };
    // 滑动起点上的元素，以及它是否落在可以横向滚动的区域里（那里左右滑动留给内容自己）。
    const under = (x, y) =>
      page.evaluate(
        ([px, py]) => {
          const node = document.elementFromPoint(px, py);
          if (!node) return 'nothing';
          const describe = (item) => item.tagName.toLowerCase() + '.' + String(item.className).split(' ').slice(0, 2).join('.');
          let sideways = '';
          for (let item = node; item && item !== document.body; item = item.parentElement) {
            if (item.scrollWidth <= item.clientWidth + 1) continue;
            const { overflowX } = getComputedStyle(item);
            if (overflowX === 'auto' || overflowX === 'scroll') {
              sideways = ' in sideways ' + describe(item);
              break;
            }
          }
          return describe(node) + ' < ' + describe(node.parentElement) + sideways;
        },
        [Math.round(x), Math.round(y)],
      );

    // ── 个人助理 ──
    await section('个人助理：整段检查没能执行', async () => {
    await nav.getByRole('button', { name: /^星屿(?:，|$)/ }).click();
    const pa = page.locator('.pa-conversation');
    await openPaSettings(pa);
    await pa.getByRole('button', { name: '周期计划与简报', exact: true }).tap();
    await page.locator('.superagent-caretaker.is-page').waitFor({ state: 'visible' });
    await trigger.waitFor({ state: 'attached' });
    const caretakerHeader = await hidden('.superagent-caretaker.is-page .superagent-chat-header');
    const caretakerTrigger = (await state()).trigger;
    await shot('caretaker-closed');
    await leftSwipe();
    const caretakerOpen = await state();
    const personalTabs = await page.locator('.page-section-panel [role="tab"]').count();
    await shot('caretaker-panel');
    const agenda = page.locator('.page-section-panel').getByRole('tab', { name: '日程', exact: true });
    await agenda.tap();
    await page.locator('.page-section-panel').getByRole('tab', { name: '日程', exact: true, selected: true }).waitFor();
    const agendaSelected = await agenda.getAttribute('aria-selected');
    await swipe(width * 0.4, height * 0.2, width * 0.57);
    const caretakerClosed = await state();
    await trigger.tap();
    await page.waitForTimeout(450);
    const reopened = (await state()).sections;
    await page.touchscreen.tap(8, height * 0.5);
    await page.waitForTimeout(450);
    const scrimClosed = (await state()).sections;
    check(tag, '个人助理：应用内的对话页头不再显示', caretakerHeader === true, `display none = ${caretakerHeader}`);
    check(tag, '个人助理：顶栏显示栏目按钮', !!caretakerTrigger?.includes('个人助理'), caretakerTrigger ?? '无');
    check(tag, '个人助理：左滑打开栏目面板', caretakerOpen.sections === true, `${JSON.stringify(caretakerOpen)}；起点 ${lastStart}`);
    check(tag, '个人助理：面板里是个人助理的栏目', personalTabs > 0, `${personalTabs} 个`);
    check(tag, '个人助理：点栏目可以切换', agendaSelected === 'true', `aria-selected = ${agendaSelected}`);
    check(tag, '个人助理：右滑收起面板', caretakerClosed.sections === false, JSON.stringify(caretakerClosed));
    check(tag, '个人助理：点顶栏按钮也能打开，点遮罩关闭', reopened === true && scrimClosed === false, `${reopened} → ${scrimClosed}`);
    });

    // ── 工作台 ──
    let layout = null;
    let workspaceOverflow = 0;
    await section('工作台：整段检查没能执行', async () => {
    await openPage(/^工作台/);
    const measured = await page.evaluate(() => {
      const box = (node) => {
        const rect = node.getBoundingClientRect();
        return { top: Math.round(rect.top), left: Math.round(rect.left), width: Math.round(rect.width), bottom: Math.round(rect.bottom) };
      };
      const cards = [...document.querySelectorAll('.workbench-metrics article')].map(box);
      const first = [...document.querySelectorAll('.workbench-screen-grid > .mail-schedule-panel')].map(box);
      const panels = [...document.querySelectorAll('main.mail-schedule-main .mail-schedule-panel')].map(box);
      const main = document.querySelector('main.mail-schedule-main');
      const smallFonts = [...main.querySelectorAll('*')].filter((node) =>
        [...node.childNodes].some((child) => child.nodeType === 3 && child.textContent.trim()) && parseFloat(getComputedStyle(node).fontSize) < 12
      ).length;
      return {
        topbarBottom: Math.round(document.querySelector('.topbar').getBoundingClientRect().bottom),
        metrics: box(document.querySelector('.workbench-metrics')),
        cardsPerRow: cards.filter((card) => card.top === cards[0].top).length,
        cardHeight: cards[0]?.bottom - cards[0]?.top,
        first,
        overview: [...document.querySelectorAll('.workbench-overview-grid > .mail-schedule-panel')].map(box),
        panelSpan: panels.length ? panels.at(-1).bottom - panels[0].top : 0,
        smallFonts,
      };
    });
    layout = measured;
    const headingHidden = await page.evaluate(() =>
      ['.mail-schedule-heading-copy', '.mail-schedule-live-banner', '.mail-schedule-tabs'].map((selector) => {
        const node = document.querySelector(selector);
        return node ? getComputedStyle(node).display === 'none' : null;
      })
    );
    const workspaceTrigger = (await state()).trigger;
    workspaceOverflow = (await state()).overflow;
    await shot('workspace-closed');
    const twoColumns = layout.first.length === 3 && layout.first[0].top === layout.first[1].top && layout.first[0].left !== layout.first[1].left;
    const threeColumns = layout.first.length === 3 && layout.first[2].top === layout.first[0].top;
    const expectedColumns = width >= 506 ? 3 : width >= 344 ? 2 : 1;
    const columnsOk =
      expectedColumns === 3
        ? threeColumns
        : expectedColumns === 2
          ? twoColumns && layout.first[2].left === layout.first[0].left && layout.first[2].width > layout.first[0].width * 1.9
          : layout.first.every((panel) => panel.left === layout.first[0].left && panel.width === layout.first[0].width);
    check(tag, '工作台：页头说明、数据来源条和栏目行不再占位', headingHidden.every(Boolean), JSON.stringify(headingHidden));
    check(tag, '工作台：顶栏显示当前栏目', !!workspaceTrigger?.includes('今日概览'), workspaceTrigger ?? '无');
    check(tag, '工作台：统计卡片紧接在顶栏下面', layout.metrics.top - layout.topbarBottom <= 70, `${layout.metrics.top - layout.topbarBottom}px`);
    check(tag, `工作台：统计卡片一行${width >= 344 ? '三' : '两'}张`, layout.cardsPerRow === (width >= 344 ? 3 : 2), `${layout.cardsPerRow} 张，卡片高 ${layout.cardHeight}px`);
    check(tag, `工作台：概览面板排成${expectedColumns}栏`, columnsOk, JSON.stringify(layout.first));
    check(tag, '工作台：没有小于 12px 的文字', layout.smallFonts === 0, `${layout.smallFonts} 处`);
    await leftSwipe();
    const workspaceOpen = await state();
    const sectionItems = await page.locator('.page-section-panel .page-section-item').count();
    await shot('workspace-panel');
    await page.locator('.page-section-panel .page-section-item').filter({ hasText: '长期任务' }).first().tap();
    await page.waitForTimeout(650);
    const longView = await state();
    const stepsVisible = await page.evaluate(() => {
      const steps = document.querySelector('.workbench-long-steps');
      return steps ? getComputedStyle(steps).display !== 'none' && steps.getBoundingClientRect().height > 0 : false;
    });
    await shot('workspace-long');
    await trigger.tap();
    await page.waitForTimeout(450);
    await page.locator('.page-section-panel .page-section-item').filter({ hasText: '邮件' }).first().tap();
    await page.waitForTimeout(650);
    const inboxFull = await page.evaluate(() => {
      const row = document.querySelector('.mail-schedule-mail-list.expanded .mail-schedule-mail-row');
      if (!row) return null;
      const visible = (selector) => {
        const node = row.querySelector(selector);
        return !!node && getComputedStyle(node).display !== 'none' && node.getBoundingClientRect().width > 0;
      };
      // 收件箱栏目里时间和发件人写在同一行文字里，按内容检查。
      return { icon: visible('.mail-schedule-mail-icon'), time: /\d{1,2}\/\d{1,2} \d{2}:\d{2}/.test(row.textContent || '') };
    });
    await trigger.tap();
    await page.waitForTimeout(450);
    await page.locator('.page-section-panel .page-section-item').filter({ hasText: '资产提醒' }).first().tap();
    const unpriced = page.locator('.workbench-finance-holdings button').filter({ hasText: '易方达蓝筹精选混合' });
    await unpriced.waitFor({ state: 'visible' });
    const unpricedValue = await unpriced.locator('small').innerText();
    const unpricedGain = await unpriced.locator('b').innerText();
    check(tag, '工作台：缺失行情的持仓不白屏、不显示为零', unpricedValue.includes('待补价格') && unpricedGain === '—', `${unpricedValue} / ${unpricedGain}`);
    await trigger.tap();
    await page.waitForTimeout(450);
    await page.locator('.page-section-panel .page-section-item').filter({ hasText: '今日概览' }).first().tap();
    await page.waitForTimeout(650);
    const backToOverview = await page.locator('.workbench-metrics').isVisible();
    check(tag, '工作台：左滑打开栏目面板', workspaceOpen.sections === true, `${JSON.stringify(workspaceOpen)}；起点 ${lastStart}`);
    check(tag, '工作台：栏目面板列出七个栏目', sectionItems === 7, `${sectionItems} 个`);
    check(tag, '工作台：点栏目后切换并收起面板', longView.sections === false && !!longView.trigger?.includes('长期任务'), JSON.stringify(longView));
    check(tag, '工作台：「长期任务」栏目仍显示完整步骤', stepsVisible === true, String(stepsVisible));
    check(tag, '工作台：「邮件」栏目仍显示图标和时间', inboxFull?.icon === true && inboxFull?.time === true, JSON.stringify(inboxFull));
    check(tag, '工作台：可以切回今日概览', backToOverview === true);
    });

    // ── 关注雷达：带着个人助理面板打开的管家页 ──
    await section('关注雷达：整段检查没能执行', async () => {
      await nav.getByRole('button', { name: /^更多/ }).first().click();
      await page.locator('aside.sidebar.open').waitFor({ state: 'visible', timeout: 15000 });
      await page
        .locator('aside.sidebar.open nav button')
        .filter({ hasText: '关注雷达' })
        .first()
        .click();
      await page.locator('.focus-radar').waitFor({ state: 'visible', timeout: 15000 });
      const radar = await state();
      await shot('focus-radar');
      check(tag, '关注雷达：进入时个人助理面板打开并显示雷达', radar.sections === true && radar.shell === 'sections', JSON.stringify(radar));
    });

    // ── 浮层打开时不触发滑动 ──
    await section('浮层保护：整段检查没能执行', async () => {
    const drawer = page.locator('.page-section-panel.is-open');
    if (await drawer.isVisible()) {
      await drawer.getByRole('button', { name: '收起栏目面板' }).tap();
    }
    await drawer.waitFor({ state: 'detached' });
    const bell = page.locator('details.notification-center > summary:visible').first();
    await bell.tap();
    await page.waitForTimeout(450);
    const menuOpen = await page.evaluate(() => document.querySelector('details.notification-center')?.open === true);
    await leftSwipe();
    const guardedByMenu = await state();
    // 480px 以下通知是从上方滑下的面板，点遮罩关闭；更宽时是下拉气泡，再点一次铃铛收起。
    const bellScrim = page.locator('.notification-scrim');
    if (await page.locator('details.notification-center[open]').count()) {
      if (await bellScrim.isVisible()) await bellScrim.tap({ position: { x: 8, y: 8 } });
      else await bell.tap();
    }
    await page.waitForTimeout(450);
    await page.evaluate(() => {
      const backdrop = document.createElement('div');
      backdrop.className = 'probe-backdrop';
      backdrop.style.cssText = 'position:fixed;inset:0;z-index:2147483000';
      backdrop.id = 'probe-backdrop';
      document.body.append(backdrop);
    });
    await leftSwipe();
    const guardedByBackdrop = await state();
    await page.evaluate(() => document.querySelector('#probe-backdrop')?.remove());
    await page.evaluate(() => {
      const dialog = document.createElement('div');
      dialog.setAttribute('role', 'dialog');
      dialog.setAttribute('aria-modal', 'true');
      dialog.style.cssText = 'position:fixed;left:0;top:0;width:120px;height:80px;z-index:2147483000;background:#888';
      dialog.id = 'probe-dialog';
      document.body.append(dialog);
    });
    await leftSwipe();
    const guardedByDialog = await state();
    await page.evaluate(() => document.querySelector('#probe-dialog')?.remove());
    await leftSwipe();
    const afterGuards = await state();
    await swipe(width * 0.4, height * 0.2, width * 0.57);
    const afterGuardsClosed = await state();
    check(tag, '浮层保护：通知下拉打开时，左滑不打开面板', menuOpen && guardedByMenu.sections === false && guardedByMenu.shell === null, JSON.stringify(guardedByMenu));
    check(tag, '浮层保护：在弹窗遮罩上滑动不打开面板', guardedByBackdrop.sections === false && guardedByBackdrop.shell === null, JSON.stringify(guardedByBackdrop));
    check(tag, '浮层保护：弹窗打开时，在弹窗外的页面上滑动不打开面板', guardedByDialog.sections === false && guardedByDialog.shell === null, JSON.stringify(guardedByDialog));
    check(tag, '浮层保护：浮层关闭后滑动恢复', afterGuards.sections === true && afterGuardsClosed.sections === false, JSON.stringify(afterGuards));
    });

    // ── 智能助手 ──
    await section('智能助手：整段检查没能执行', async () => {
    await nav.getByRole('button', { name: /^助手/ }).first().click();
    await page.waitForTimeout(1000);
    await swipe(width * 0.16, height * 0.46, width * 0.7);
    const assistantNav = await state();
    await shot('assistant-nav');
    await swipe(width * 0.6, height * 0.6, -width * 0.56);
    const assistantClosed = await state();
    check(tag, '智能助手：右滑打开星屿导航', assistantNav.shell === 'workspace', JSON.stringify(assistantNav));
    check(tag, '智能助手：左滑收起导航', assistantClosed.shell === null, JSON.stringify(assistantClosed));
    });

    check(tag, '页面没有横向溢出', workspaceOverflow <= 0 && (await state()).overflow <= 0, `${workspaceOverflow}px`);
    check(tag, '没有页面脚本异常', errors.length === 0, errors.slice(0, 3).join('；'));
    // 页面把超过 650ms 的滑动当作慢速拖动而不处理。脚本重发四次仍然太慢时，
    // 上面关于滑动的检查说明不了问题，单独记为未通过。
    check(tag, '脚本发出的滑动足够快（重发四次以内）', stuckSwipes === 0, `有 ${stuckSwipes} 次滑动重发后仍然太慢，最慢一次 ${slowestSwipe}ms`);
    results.push({ tag, layout, slowestSwipe, slowSwipes, checks: checks.filter((item) => item.tag === tag) });
    await context.close();
  }
} finally {
  await browser.close();
  await app.close();
}

await writeFile(join(outputDir, 'results.json'), JSON.stringify({ matrix, checks, results }, null, 1));
let failed = 0;
for (const { tag, layout, slowSwipes } of results)
  if (!layout) console.log(`${tag}：工作台概览没有量到尺寸`);
  else console.log(
    `${tag}：面板从顶栏下 ${layout.metrics.top - layout.topbarBottom}px 处的统计卡片开始，概览面板总高 ${layout.panelSpan}px；` +
      `统计卡片每行 ${layout.cardsPerRow} 张、高 ${layout.cardHeight}px；因页面繁忙重发的滑动 ${slowSwipes} 次`
  );
for (const item of checks) {
  if (item.ok) continue;
  failed += 1;
  console.log(`未通过 ${item.tag}：${item.name}${item.detail ? `（${item.detail}）` : ''}`);
}
console.log(`检查 ${checks.length} 项，通过 ${checks.length - failed} 项，未通过 ${failed} 项。截图与结果：${outputDir}`);
// 等 stdout 写完再退出，避免管道输出被截断。
await new Promise((done) => process.stdout.write('', done));
process.exit(failed ? 1 : 0);

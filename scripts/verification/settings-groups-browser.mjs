// 设置页分组与分区导航的界面验收：进程内启动应用（临时数据目录 + 合成管理员 + 合成数据），
// 用无头 Chrome 按视口 × 主题矩阵打开真实的设置页，实际点击目录、标签、保存按钮和顶栏的连接状态，
// 读取页面里的状态、截图并记录客观度量。
// 检查项：没有横向溢出、小于 12px 的文字和被裁切的内容；宽屏显示目录、窄屏显示吸顶标签行，
//        标签行留白与内容区内边距一致；从顶栏连接状态进入时停在「连接与服务」；点击入口跳转到位；
//        滚动时高亮随分组变化且导航吸顶；保存提示出现在触发的卡片内；已在设置页时能再次定位。
// 用法：node scripts/verification/settings-groups-browser.mjs [dist目录] [输出目录] [视口:主题,...]
// 环境变量：ASTRAL_PLAYWRIGHT_MODULE 指向 playwright-core 入口（工作树未安装该依赖）；
//          ASTRAL_CHROME_PATH 可覆盖 Chrome 可执行文件路径；
//          ASTRAL_SETTINGS_REDUCED=1 模拟系统开启「减弱动态效果」，并要求跳转立即到位。
// 退出码：0 正常；1 存在不符合检查项、页面脚本异常或外部请求；2 启动失败。
// 不读取 .env、不访问外网，应用与静态服务只监听 127.0.0.1；凭据全部为随机合成值，结束时清理临时数据目录。
import { mkdir, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const distDir = resolve(process.argv[2] || resolve(repoRoot, 'dist'));
const outputDir = resolve(process.argv[3] || resolve(tmpdir(), 'astral-settings-groups'));
const chromium = await loadChromium();
const reduced = process.env.ASTRAL_SETTINGS_REDUCED === '1';
const ALL = [[1360, 900], [1024, 768], [768, 1024], [375, 812], [320, 568]].flatMap((size) =>
  ['light', 'dark'].map((theme) => ({ size, theme })),
);
const matrixArg = (process.argv[4] || '').trim();
const MATRIX = matrixArg
  ? matrixArg.split(',').map((item) => {
      const [size, theme] = item.trim().split(':');
      const found = ALL.find((c) => `${c.size[0]}x${c.size[1]}` === size && c.theme === theme);
      if (!found) throw new Error('未知的组合：' + item);
      return found;
    })
  : ALL;
await mkdir(outputDir, { recursive: true });
let app;
let browser;
const results = [];
const issues = [];

const ACTIVE = `document.querySelector('.st-tabs .st-tab[aria-current]')?.dataset.group || null`;
const visibleNav = (id) =>
  `(() => [...document.querySelectorAll('.page-settings [data-group="${id}"]')].find((el) => el.offsetParent !== null) || null)()`;
// 分组顶部与落点之间的距离：窄屏落在吸顶标签行下方 12px，宽屏落在视口顶部下方 16px。
const offset = (id) => `(() => {
  const tabs = document.querySelector('.st-tabs');
  const inset = tabs && tabs.offsetParent ? tabs.offsetHeight + 12 : 16;
  const group = document.getElementById('st-group-${id}');
  return Math.round(group.getBoundingClientRect().top - inset);
})()`;
const measure = `(() => {
  const label = (el) => el.tagName.toLowerCase() + '.' + String(el.className?.baseVal ?? el.className).split(' ').slice(0, 2).join('.');
  let small = 0; const smallSamples = [];
  for (const el of document.querySelectorAll('.page-settings *')) {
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
  for (const el of document.querySelectorAll('.page-settings *')) {
    if (el.scrollWidth > el.clientWidth + 1) {
      const cs = getComputedStyle(el);
      // This fixed full-screen drawer viewport intentionally clips its oversized child panel;
      // the document root overflow assertion below still catches any page-level horizontal bleed.
      if (el.matches('.page-section-viewport') && cs.overflowX === 'clip') continue;
      if (cs.overflowX === 'auto' || cs.overflowX === 'scroll') continue;
      if (cs.overflowX !== 'visible' && cs.textOverflow !== 'ellipsis')
        clipped.push(label(el) + ' ' + el.scrollWidth + '>' + el.clientWidth);
    }
  }
  const tabs = document.querySelector('.st-tabs');
  const dir = document.querySelector('.st-dir');
  return {
    overflow: document.documentElement.scrollWidth - innerWidth,
    pageHeight: document.documentElement.scrollHeight,
    small, smallSamples, clipped: clipped.slice(0, 5),
    dirVisible: dir ? dir.offsetParent !== null : false,
    tabsVisible: tabs ? tabs.offsetParent !== null : false,
    bleed: getComputedStyle(document.querySelector('.page-settings')).getPropertyValue('--st-bleed').trim(),
    mainPadding: getComputedStyle(document.querySelector('main')).paddingLeft,
    groups: [...document.querySelectorAll('.page-settings .st-group')].map((g) => g.id.replace('st-group-', '') + ':' + g.querySelectorAll('.st-group-cards > .surface').length).join(' '),
    tabsScrolls: tabs ? tabs.scrollWidth > tabs.clientWidth + 1 : null,
    tabsStickyTop: tabs && tabs.offsetParent ? Math.round(tabs.getBoundingClientRect().top) : null,
    dirStickyTop: dir && dir.offsetParent ? Math.round(dir.getBoundingClientRect().top) : null,
  };
})()`;

try {
  app = await startOfflineApp({ repoRoot, distDir, displayName: '设置页验收', tag: 'settingsgroups' });
  browser = await chromium.launch({ executablePath: chromePath, headless: true });

  for (const { size: [width, height], theme } of MATRIX) {
    const name = `${width}x${height}-${theme}${reduced ? '-reduced' : ''}`;
    const context = await browser.newContext({
      viewport: { width, height },
      locale: 'zh-CN',
      timezoneId: 'Asia/Shanghai',
      colorScheme: theme,
      ...(reduced ? { reducedMotion: 'reduce' } : {}),
    });
    await signInContext(context, { server: app.server, owner: app.owner, theme });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e.message).slice(0, 200)));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text().slice(0, 200)));
    page.on('request', (r) => {
      const url = r.url();
      if (!url.startsWith(app.server) && !url.startsWith('data:') && !url.startsWith('blob:'))
        errors.push('外部请求 ' + url.slice(0, 120));
    });
    const record = { combo: name };
    const evaluate = (expression) => page.evaluate(expression);
    const openConnectionSettings = async () => {
      const pill = page.locator('.connection-pill:visible').first();
      if (await pill.count()) {
        await pill.click();
        return;
      }
      await page.keyboard.press('Control+k');
      await page.getByRole('combobox', { name: '搜索命令' }).fill('打开连接与设置');
      await page.locator('.cmdk-item').filter({
        has: page.locator('.cmdk-label').getByText('打开连接与设置', { exact: true }),
      }).click();
    };
    const navClick = async (id) => {
      if (width <= 768) {
        const labels = { appearance: '外观与操作', assistant: '助手与记忆', connection: '连接与服务', notifications: '通知', account: '账号与管理', usage: '更新与用量' };
        await page.locator('.page-section-trigger').click();
        await page.locator('.page-section-panel.is-open .page-section-item').filter({ has: page.locator('b').getByText(labels[id], { exact: true }) }).click();
      } else {
        const element = (await page.evaluateHandle(visibleNav(id))).asElement();
        if (!element) throw new Error('找不到可见的分组入口 ' + id);
        await element.click();
      }
      if (reduced)
        record.instant = await evaluate(`({ offset: ${offset(id)}, motion: matchMedia('(prefers-reduced-motion: reduce)').matches })`);
      await page.waitForTimeout(1600);
    };
    try {
      await page.goto(app.server + '/', { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('.workspace', { timeout: 20000 });
      await page.waitForTimeout(800);
      // 1. 从顶栏的连接状态进入设置页：应当直接停在「连接与服务」。
      await openConnectionSettings();
      await page.waitForSelector('.page-settings', { timeout: 10000 });
      await page.waitForTimeout(1800);
      record.deepLink = await evaluate(`({ page: !!document.querySelector('.page-settings'), active: ${ACTIVE}, offset: ${offset('connection')} })`);
      await page.screenshot({ path: resolve(outputDir, `deep-link-${name}.png`) });

      // 2. 回到页面顶部，读取布局。
      await evaluate('window.scrollTo(0, 0)');
      await page.waitForTimeout(400);
      record.layout = await evaluate(measure);
      record.activeAtTop = await evaluate(ACTIVE);
      await page.screenshot({ path: resolve(outputDir, `settings-${name}--view.png`) });

      // 3. 点击「更新与用量」的入口：高亮切换，分组滚动到目录或标签行下方。
      await navClick('usage');
      record.jump = await evaluate(`({ active: ${ACTIVE}, offset: ${offset('usage')}, tabsScrollLeft: document.querySelector('.st-tabs').scrollLeft })`);
      record.afterJump = await evaluate(measure);
      await page.screenshot({ path: resolve(outputDir, `jump-usage-${name}.png`) });

      // 4. 滚动高亮：停在「通知」分组上方时高亮「连接与服务」，进入通知后高亮「通知」。
      record.spy = await evaluate(`(async () => {
        const wait = () => new Promise((r) => setTimeout(r, 350));
        const place = (id, delta) => {
          const el = document.getElementById('st-group-' + id);
          const tabs = document.querySelector('.st-tabs');
          const inset = tabs && tabs.offsetParent ? tabs.offsetHeight : 0;
          window.scrollTo(0, el.getBoundingClientRect().top + scrollY - inset + delta);
        };
        place('notifications', -60); await wait();
        const before = ${ACTIVE};
        const layout = ${measure};
        place('notifications', 40); await wait();
        return { before, after: ${ACTIVE}, tabsStickyTop: layout.tabsStickyTop, dirStickyTop: layout.dirStickyTop, scrollY: Math.round(scrollY) };
      })()`);

      // 5. 保存反馈：在「个人服务器」卡片里点「保存设置」，提示出现在同一张卡片内。
      await evaluate(`(() => {
        const card = document.getElementById('st-c-server').closest('.surface');
        window.scrollTo(0, card.getBoundingClientRect().top + scrollY - 140);
      })()`);
      await page.waitForTimeout(300);
      await page.locator('#st-c-server').evaluate((heading) => {
        const card = heading.closest('.surface');
        [...card.querySelectorAll('button')].find((b) => b.textContent.trim() === '保存设置').click();
      });
      await page.waitForTimeout(500);
      record.feedback = await evaluate(`(() => {
        const card = document.getElementById('st-c-server').closest('.surface');
        const list = [...card.querySelectorAll('.st-feedback')].filter((f) => f.textContent.trim());
        return {
          insideCard: list.length,
          text: list.map((f) => f.textContent.trim()).join(' | '),
          role: list[0]?.getAttribute('role'),
          pageLevel: document.querySelectorAll('.page-settings > .success, .page-settings > .error').length,
        };
      })()`);
      await page.screenshot({ path: resolve(outputDir, `feedback-${name}.png`) });

      // 6. 已在设置页时再点顶栏的连接状态：重新定位到「连接与服务」。
      await openConnectionSettings();
      await page.waitForTimeout(1800);
      record.retarget = await evaluate(`({ active: ${ACTIVE}, offset: ${offset('connection')} })`);

      // Exercise the real option picker without saving the changed draft or
      // making any model requests. The isolated profile starts on the server.
      const callMode = page.locator('#ai-mode');
      await callMode.evaluate(el => el.scrollIntoView({ block:'center', behavior:'instant' }));
      const supports = await page.evaluate(() =>
        CSS.supports('appearance:base-select') && CSS.supports('selector(::picker(select))') &&
        matchMedia('(min-width:769px) and (pointer:fine) and (forced-colors:none)').matches);
      const appearance = () => callMode.evaluate(el => getComputedStyle(el).appearance);
      record.picker = await appearance();
      assert.equal(record.picker === 'base-select', supports);
      if (supports) {
        const initial = await callMode.inputValue();
        await callMode.click();
        assert.ok(await callMode.evaluate(el => el.matches(':open')));
        await page.screenshot({path:resolve(outputDir,'picker-'+name+'.png')});
        await page.keyboard.press('Escape');
        assert.equal(await callMode.inputValue(),initial);
        assert.ok(await callMode.evaluate(el => !el.matches(':open') && document.activeElement===el));
        await callMode.click();
        await page.keyboard.press(initial === 'server' ? 'ArrowDown' : 'ArrowUp');
        await page.keyboard.press('Enter');
        assert.equal(await callMode.inputValue(),initial === 'server' ? 'local' : 'server');
        await callMode.selectOption(initial);
      }
      await page.emulateMedia({forcedColors:'active'});
      assert.equal(await appearance(),'auto');
      await page.emulateMedia({forcedColors:'none'});

      // 7. 整页截图。固定定位的底部导航和桌宠只属于第一屏，整页图里隐藏。
      await evaluate('window.scrollTo(0, 0)');
      await page.addStyleTag({ content: '.mobile-bottom-nav,.pet-overlay{display:none!important}' });
      await page.waitForTimeout(200);
      await page.screenshot({ path: resolve(outputDir, `settings-${name}.png`), fullPage: true });
    } catch (error) {
      record.failure = String(error?.message || error).slice(0, 400);
    }
    record.errors = errors;
    if (record.failure) issues.push(`${name}: ${record.failure}`);
    if (errors.length) issues.push(`${name}: ${errors.join(' | ')}`);
    const layout = record.layout || {};
    const expectDir = width >= 1101;
    if (layout.overflow > 1) issues.push(`${name}: 横向溢出 ${layout.overflow}px`);
    if (layout.small)
      issues.push(`${name}: 小于 12px 的文字 ${layout.small} 处 ${layout.smallSamples.join(' | ')}`);
    if (layout.clipped?.length) issues.push(`${name}: 内容被裁切 ${layout.clipped.join(' | ')}`);
    if (width <= 768 ? layout.dirVisible || layout.tabsVisible : layout.dirVisible !== expectDir || layout.tabsVisible === expectDir)
      issues.push(`${name}: 导航形态不符（目录 ${layout.dirVisible}，标签 ${layout.tabsVisible}）`);
    if (layout.tabsVisible && layout.bleed !== layout.mainPadding)
      issues.push(`${name}: 标签行留白 ${layout.bleed} 与内容区内边距 ${layout.mainPadding} 不一致`);
    const landed = (value) => value && Math.abs(value.offset) < 8;
    if (record.deepLink && !(record.deepLink.page && record.deepLink.active === 'connection' && landed(record.deepLink)))
      issues.push(`${name}: 顶栏连接状态未定位到连接与服务 ${JSON.stringify(record.deepLink)}`);
    if (record.instant && !(landed(record.instant) && record.instant.motion))
      issues.push(`${name}: 减弱动态效果时跳转没有立即到位 ${JSON.stringify(record.instant)}`);
    if (record.jump && !(record.jump.active === 'usage' && landed(record.jump)))
      issues.push(`${name}: 跳转到更新与用量不到位 ${JSON.stringify(record.jump)}`);
    if (record.spy && !(record.spy.before === 'connection' && record.spy.after === 'notifications'))
      issues.push(`${name}: 滚动高亮不符 ${JSON.stringify(record.spy)}`);
    if (
      record.spy &&
      record.spy.scrollY > 400 &&
      ((layout.tabsVisible && record.spy.tabsStickyTop !== 0) || (layout.dirVisible && record.spy.dirStickyTop !== 12))
    )
      issues.push(`${name}: 导航没有吸顶 ${JSON.stringify(record.spy)}`);
    if (
      record.feedback &&
      !(record.feedback.insideCard === 1 && /已保存/.test(record.feedback.text) && record.feedback.role === 'status' && record.feedback.pageLevel === 0)
    )
      issues.push(`${name}: 保存提示不在触发的卡片内 ${JSON.stringify(record.feedback)}`);
    if (record.retarget && !(record.retarget.active === 'connection' && landed(record.retarget)))
      issues.push(`${name}: 再次定位失败 ${JSON.stringify(record.retarget)}`);
    results.push(record);
    await context.close();
  }
} catch (error) {
  console.error('启动或执行失败：', String(error?.message || error).slice(0, 400));
  process.exitCode = 2;
} finally {
  await app?.close();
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
          groups: r.layout?.groups,
          height: r.layout?.pageHeight,
          deepLink: r.deepLink?.offset,
          jump: r.jump?.offset,
          feedback: r.feedback?.text,
        })),
      },
      null,
      1,
    ),
  );
  if (issues.length) process.exitCode = 1;
}

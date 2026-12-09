// 桌宠的界面验收：进程内启动应用（临时数据目录 + 合成管理员 + 合成数据），
// 用无头 Chrome 在手机与桌面宽度下查看真实的桌宠，并实际点击、拖动。
// 检查项：
//   手机（不大于 768px）：暂不显示桌宠。对话页、工作台、邮件、设置四个页面上都没有桌宠元素，
//                        页面根元素上也没有桌宠标记；之前在手机上选择过悬浮的账号刷新后同样不显示。
//   桌面：默认悬浮；拖到右缘停靠，点拉签召回；压住控件时让行。
// 用法：node scripts/verification/pet-avoidance-browser.mjs [dist目录] [输出目录] [视口:主题,...]
// 环境变量：ASTRAL_PLAYWRIGHT_MODULE 指向 playwright-core 入口（工作树未安装该依赖）；
//          ASTRAL_CHROME_PATH 可覆盖 Chrome 可执行文件路径。
// 退出码：0 正常；1 存在不符合检查项、页面脚本异常或外部请求；2 启动失败。
// 不读取 .env、不访问外网，应用与静态服务只监听 127.0.0.1；凭据全部为随机合成值，结束时清理临时数据目录。
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const distDir = resolve(process.argv[2] || resolve(repoRoot, 'dist'));
const outputDir = resolve(process.argv[3] || resolve(tmpdir(), 'astral-pet-avoidance'));
const chromium = await loadChromium();
const ALL = [[768, 1024], [375, 812], [320, 568]].flatMap((size) =>
  ['light', 'dark'].map((theme) => ({ size, theme, phone: true })),
);
ALL.push({ size: [1360, 900], theme: 'light', phone: false });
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

// 桌宠的当前形态，以及它的可点区域压住了哪些控件（算法与 shell-ui-browser.mjs 相同）。
const PET_STATE = `(() => {
  const root = document.documentElement;
  const overlay = document.querySelector('.pet-overlay');
  const sprite = document.querySelector('.pet-overlay-sprite');
  if (!overlay || !sprite) return { present: false };
  const rect = sprite.getBoundingClientRect();
  const cs = getComputedStyle(sprite);
  let hit = { x: rect.left, y: rect.top, right: rect.right, bottom: rect.bottom };
  // 计算值可能是 inset(top right bottom left) 的简写（1–4 个值，px）。
  const raw = /inset\\(([^)]*)\\)/.exec(cs.clipPath || '');
  if (raw) {
    const values = raw[1].split(/\\s+round\\s+/)[0].trim().split(/\\s+/).filter(Boolean);
    if (values.every((v) => /^-?[\\d.]+px$/.test(v))) {
      const px = values.map(parseFloat);
      const [top, right, bottom, left] = px.length === 1 ? [px[0], px[0], px[0], px[0]] : px.length === 2 ? [px[0], px[1], px[0], px[1]] : px.length === 3 ? [px[0], px[1], px[2], px[1]] : px;
      hit = { x: hit.x + left, y: hit.y + top, right: hit.right - right, bottom: hit.bottom - bottom };
    }
  }
  // 压住控件：桌宠的可点区域与可点击、且当前可以接收点击的元素相交。
  // 铺满整行的列表项在最右侧会被停靠的拉签盖住不到 12px，单独计为 edgeOverlap；
  // 被盖住的面积超过控件自身的四分之一才算压住。
  const covered = [];
  let edgeOverlap = 0;
  {
    for (const el of document.querySelectorAll('button, a[href], input, select, textarea, summary, label, [role="button"], [role="tab"], [role="link"], [role="switch"], [role="menuitem"], [contenteditable="true"]')) {
      if (overlay.contains(el)) continue;
      const style = getComputedStyle(el);
      if (style.pointerEvents === 'none' || style.visibility === 'hidden' || style.display === 'none' || parseFloat(style.opacity) === 0 || !el.getClientRects().length) continue;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const width = Math.min(r.right, hit.right, innerWidth) - Math.max(r.left, hit.x, 0);
      const height = Math.min(r.bottom, hit.bottom, innerHeight) - Math.max(r.top, hit.y, 0);
      if (width <= 0.5 || height <= 0.5) continue;
      edgeOverlap += 1;
      if ((width * height) / (r.width * r.height) > 0.25)
        covered.push(el.tagName.toLowerCase() + '.' + String(el.className?.baseVal ?? el.className).split(' ')[0]);
    }
  }
  const grip = document.querySelector('.pet-grip');
  const gripRect = grip?.getBoundingClientRect();
  const key = Object.keys(localStorage).find((name) => name.startsWith('astral.pet-overlay:'));
  return {
    present: true,
    mode: root.dataset.pet,
    docked: overlay.classList.contains('is-docked'),
    yielding: overlay.dataset.yielding === 'true',
    whale: !!sprite.querySelector('.pet-whale-sprite'),
    handle: getComputedStyle(sprite).cursor === 'pointer' && !sprite.querySelector('.pet-whale-sprite'),
    opacity: cs.opacity,
    pointerEvents: cs.pointerEvents,
    touchAction: cs.touchAction,
    rect: { x: Math.round(rect.left), y: Math.round(rect.top), right: Math.round(rect.right), bottom: Math.round(rect.bottom), width: Math.round(rect.width), height: Math.round(rect.height) },
    covered,
    edgeOverlap,
    grip: gripRect && gripRect.width ? { label: grip.getAttribute('aria-label'), x: Math.round(gripRect.left + gripRect.width / 2), y: Math.round(gripRect.top + gripRect.height / 2), topmost: document.elementFromPoint(gripRect.left + gripRect.width / 2, gripRect.top + gripRect.height / 2)?.closest('.pet-grip') === grip } : null,
    topmostAtCentre: (() => { const el = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2); return el ? (el.closest('.pet-overlay') ? 'pet' : el.tagName.toLowerCase() + '.' + String(el.className?.baseVal ?? el.className).split(' ')[0]) : null; })(),
    navTop: document.querySelector('nav.mobile-bottom-nav')?.getBoundingClientRect().top ?? null,
    inline: { right: overlay.style.right, bottom: overlay.style.bottom },
    stored: key ? localStorage.getItem(key) : null,
  };
})()`;

async function openPage(page, id) {
  const sidebar = page.locator('aside.sidebar');
  const onScreen = await sidebar.evaluate(
    (el) => getComputedStyle(el).visibility !== 'hidden' && el.getBoundingClientRect().width > 0,
  );
  const previous = await page.evaluateHandle(() => document.querySelector('main'));
  const nav = sidebar.locator('nav');
  const entries = {
    workspace: () => nav.getByRole('button', { name: /^工作台/ }).first(),
    mail: () => nav.getByRole('button', { name: '打开插件 邮件', exact: true }),
    settings: () => sidebar.locator('.sidebar-bottom').getByRole('button', { name: '连接与设置', exact: true }),
  };
  if (onScreen) {
    await entries[id]().click();
  } else {
    const bar = page.locator('nav.mobile-bottom-nav');
    const tab = id === 'workspace' ? bar.getByRole('button', { name: /^工作台/ }) : null;
    if (tab && (await tab.count())) {
      await tab.first().click();
    } else {
      await bar.getByRole('button', { name: /^更多/ }).first().click();
      await page.locator('aside.sidebar.open').waitFor({ state: 'visible', timeout: 15000 });
      await entries[id]().click();
      await page.waitForFunction(() => !document.querySelector('aside.sidebar')?.classList.contains('open'));
    }
  }
  await page.waitForFunction((prev) => document.querySelector('main') && document.querySelector('main') !== prev, previous);
  await page.evaluate('window.scrollTo(0, 0)');
  await page.waitForTimeout(1500);
}

async function drag(page, from, to) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 8, from.y + 8, { steps: 4 });
  await page.mouse.move(to.x, to.y, { steps: 14 });
  await page.mouse.up();
  await page.waitForTimeout(600);
}

try {
  app = await startOfflineApp({ repoRoot, distDir, displayName: '桌宠验收', tag: 'petavoidance' });
  browser = await chromium.launch({ executablePath: chromePath, headless: true });
  for (const { size: [width, height], theme, phone } of MATRIX) {
    const name = `${width}x${height}-${theme}`;
    const context = await browser.newContext({
      viewport: { width, height },
      locale: 'zh-CN',
      timezoneId: 'Asia/Shanghai',
      colorScheme: theme,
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
    const record = { combo: name, steps: [] };
    const state = () => page.evaluate(PET_STATE);
    const step = async (label, check, detail) => {
      const ok = !!check;
      record.steps.push({ label, ok, detail });
      if (!ok) issues.push(`${name}: ${label} → ${JSON.stringify(detail)}`);
    };
    try {
      await page.goto(app.server + '/', { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('.workspace', { timeout: 20000 });
      // 手机上不渲染桌宠，只有桌面等待它出现。
      if (!phone) await page.waitForSelector('.pet-overlay', { state: 'attached', timeout: 20000 });
      await page.waitForTimeout(1200);

      if (phone) {
        // 手机端暂不显示桌宠：页面上没有桌宠元素，页面根元素上也没有 data-pet 标记。
        const absent = () =>
          page.evaluate(() => ({
            overlay: !!document.querySelector('.pet-overlay'),
            mode: document.documentElement.dataset.pet ?? null,
          }));
        const first = await absent();
        await step('对话页上没有桌宠', !first.overlay && first.mode === null, first);
        for (const id of ['workspace', 'mail', 'settings']) {
          await openPage(page, id);
          const current = await absent();
          await step(`${id} 页面上没有桌宠`, !current.overlay && current.mode === null, current);
        }
        await page.screenshot({ path: resolve(outputDir, `no-pet-${name}.png`) });
        // 之前在手机上把桌宠拉出来过的账号：刷新后同样不显示。
        await page.evaluate(() => {
          const key = Object.keys(localStorage).find((name) => name.startsWith('astral.pet-overlay:'));
          if (key)
            localStorage.setItem(key, JSON.stringify({ right: 12, bottom: 12, docked: false, phoneDocked: false }));
        });
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForSelector('.workspace', { timeout: 20000 });
        await page.waitForTimeout(1200);
        await openPage(page, 'settings');
        const reloaded = await absent();
        await step('刷新后仍然没有桌宠', !reloaded.overlay && reloaded.mode === null, reloaded);
      } else {
        const floating = await state();
        await step('桌面默认悬浮', !floating.docked && floating.whale && floating.mode === 'floating', { mode: floating.mode, whale: floating.whale });
        await step('桌面布局为桌宠留出右侧空间', (await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('.deepseek-shell')).paddingRight))) >= 96, null);
        const centre = { x: floating.rect.x + floating.rect.width / 2, y: floating.rect.y + floating.rect.height / 2 };
        // 拖到设置页的一个下拉框上：压住控件时让行，点小图钉停靠。
        await openPage(page, 'settings');
        const target = await page.evaluate(() => {
          const r = document.querySelector('.page-settings select').getBoundingClientRect();
          return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
        });
        await drag(page, centre, target);
        const moved = await state();
        await step('桌面悬浮的桌宠压住控件时让行', moved.yielding && !moved.docked && !!moved.grip, { yielding: moved.yielding, grip: moved.grip, rect: moved.rect });
        if (moved.grip) {
          await page.mouse.click(moved.grip.x, moved.grip.y);
          // 等桌宠滑到右缘（220ms 的过渡）再读取位置。
          await page
            .waitForFunction(
              () =>
                Math.abs(
                  document.querySelector('.pet-overlay-sprite').getBoundingClientRect().right - (innerWidth + 54),
                ) <= 2,
              null,
              { timeout: 5000 },
            )
            .catch(() => {});
          const pinned = await state();
          await step('桌面点小图钉后停靠在右缘', pinned.docked && Math.abs(pinned.rect.right - width - 54) <= 2, { docked: pinned.docked, rect: pinned.rect, innerWidth: width });
          // 桌面停靠时角色探出视口 54px，左侧的拉签（24x40，距精灵左缘 16px、上缘 76px）留在屏幕内。
          const tab = pinned.rect;
          await page.mouse.click(tab.x + 28, tab.y + 96);
          await page.waitForTimeout(700);
          const recalled = await state();
          await step('桌面点拉签后召回桌宠', !recalled.docked && recalled.whale, { docked: recalled.docked, whale: recalled.whale });
        }
      }
    } catch (error) {
      record.failure = String(error?.message || error).slice(0, 400);
      issues.push(`${name}: ${record.failure}`);
    }
    record.errors = errors;
    if (errors.length) issues.push(`${name}: ${errors.join(' | ')}`);
    results.push(record);
    await context.close();
  }
} catch (error) {
  console.error('启动或执行失败：', String(error?.message || error).slice(0, 400));
  process.exitCode = 2;
} finally {
  await browser?.close().catch(() => {});
  await app?.close();
}
if (results.length) {
  await writeFile(
    resolve(outputDir, 'results.json'),
    JSON.stringify({ generatedAt: new Date().toISOString(), results, issues }, null, 1),
  );
  for (const record of results)
    for (const item of record.steps)
      console.log(`${item.ok ? '通过' : '未通过'}  ${record.combo}  ${item.label}`);
  console.log(
    JSON.stringify({
      combos: results.length,
      checks: results.reduce((sum, record) => sum + record.steps.length, 0),
      failed: results.reduce((sum, record) => sum + record.steps.filter((item) => !item.ok).length, 0),
      issues,
    }),
  );
  if (issues.length) process.exitCode = 1;
}

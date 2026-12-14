import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { signInContext } from '../offline-app.mjs';
import { assertNoHorizontalOverflow, builtPaths, checkoutDist, openBrowserRun, openSignedInContext, selectViewportMatrix, startScenarioApp } from '../lib/browser-fixture.mjs';
import { tmpdir } from 'node:os';

// Exercise lost Vite split assets in the real build, using a disposable local account.
async function lazyPage(args) {
  const { distDir, output } = builtPaths(args, '/tmp/astral-split-assets', checkoutDist);
  await using runBrowser = await openBrowserRun(output);
  await using app = await startScenarioApp({ distDir, tag: 'splittest' });
  const browser = await runBrowser.launch();
  const results = [], failures = [];
  async function check(width, asset, extension) {
    const context = await browser.newContext({ viewport: { width, height: width < 600 ? 710 : 800 } });
    const errors = [];
    const name = width + '-' + asset + '-' + extension;
    try {
      await signInContext(context, app);
      let blocked = true, denied = 0, loaded = 0, navigations = 0;
      const page = await context.newPage();
      page.setDefaultTimeout(4500);
      page.on('pageerror', e => errors.push(e.message));
      page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigations++; });
      await context.route('**/*', route => {
        const { origin, pathname } = new URL(route.request().url());
        if (origin !== app.server) return route.abort();
        if (pathname.startsWith('/assets/' + asset + '-') && pathname.endsWith('.' + extension)) {
          if (blocked) {
            denied++;
            return route.abort('failed');
          }
          loaded++;
        }
        return route.continue();
      });
      await page.goto(app.server);
      const retry = page.getByRole('button', { name: '重新加载此页', exact: true });
      await retry.waitFor();
      assert.ok(denied > 0);
      await context.setOffline(true);
      await page.waitForFunction(() => !navigator.onLine);
      await page.getByText(/已离线，联网后可重试/).waitFor();
      assert.ok(await retry.isDisabled());
      assert.ok(await page.getByRole('navigation').first().isVisible() ||
        await page.locator('.mobile-bottom-nav').isVisible());
      await assertNoHorizontalOverflow(page);
      await page.screenshot({path: join(output, name + '-offline.png')});
      await context.setOffline(false);
      await retry.click();
      await page.getByText(/暂未加载成功/).waitFor().catch(async error => {
        console.error('Retry state', { denied, loaded, errors,
          visible: (await page.locator('body').innerText()).slice(0, 60),
          css: await page.evaluate(() => [...document.querySelectorAll('link[rel=stylesheet]')]
            .map(link => [new URL(link.href).pathname, !!link.sheet])) });
        throw error;
      });
      await retry.waitFor();
      blocked = false;
      await retry.click();
      await page.locator('.pa-conversation').waitFor();
      assert.ok(loaded > 0);
      assert.equal(navigations, 1);
      assert.deepEqual(errors, []);
      assert.ok(await page.evaluate(() => [...document.querySelectorAll('link[rel=stylesheet]')]
        .every(link => !!link.sheet)));
      await page.screenshot({path: join(output, name + '-recovered.png')});
      results.push({ width, asset, extension, denied, loaded, navigations, errors });
    } finally {
      await context.close();
    }
  }
  {
    for (const args of [[320, 'pa-client', 'css'], [390, 'PersonalAgentPage', 'css'], [1280, 'pa-client', 'js']]) {
      try { await check(...args); }
      catch (e) { failures.push({args, error:String(e)}); console.error(args, e); }
    }
    await writeFile(join(output,'results.json'), JSON.stringify({results,failures}, null, 2) + '\n');
    assert.deepEqual(failures, []);
    console.log(JSON.stringify(results));
  }
}

// 设置页分组与分区导航的界面验收：进程内启动应用（临时数据目录 + 合成管理员 + 合成数据），
// 用无头 Chrome 按视口 × 主题矩阵打开真实的设置页，实际点击目录、标签、保存按钮和顶栏的连接状态，
// 读取页面里的状态、截图并记录客观度量。
// 检查项：没有横向溢出、小于 12px 的文字和被裁切的内容；宽屏显示目录、窄屏显示吸顶标签行，
//        标签行留白与内容区内边距一致；从顶栏连接状态进入时停在「连接与服务」；点击入口跳转到位；
//        滚动时高亮随分组变化且导航吸顶；保存提示出现在触发的卡片内；已在设置页时能再次定位。
// 环境变量：ASTRAL_PLAYWRIGHT_MODULE 指向 playwright-core 入口（工作树未安装该依赖）；
//          ASTRAL_CHROME_PATH 可覆盖 Chrome 可执行文件路径；
//          ASTRAL_SETTINGS_REDUCED=1 模拟系统开启「减弱动态效果」，并要求跳转立即到位。
// 退出码：0 正常；1 存在不符合检查项、页面脚本异常或外部请求；2 启动失败。
// 不读取 .env、不访问外网，应用与静态服务只监听 127.0.0.1；凭据全部为随机合成值，结束时清理临时数据目录。
async function settingsGroups(args) {
  const { distDir, output: outputDir } = builtPaths(args, resolve(tmpdir(), 'astral-settings-groups'), checkoutDist);
  await using runBrowser = await openBrowserRun(outputDir);
  const reduced = process.env.ASTRAL_SETTINGS_REDUCED === '1';
  const ALL = [[1360, 900], [1024, 768], [768, 1024], [375, 812], [320, 568]].flatMap((size) =>
    ['light', 'dark'].map((theme) => ({ size, theme })),
  );
  const MATRIX = selectViewportMatrix(args[2], ALL);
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
    app = await startScenarioApp({ distDir, displayName: '设置页验收', tag: 'settingsgroups' });
    browser = await runBrowser.launch({ headless: true });

    for (const { size: [width, height], theme } of MATRIX) {
      const name = `${width}x${height}-${theme}${reduced ? '-reduced' : ''}`;
      const context = await openSignedInContext(browser, {
        viewport: { width, height },
        locale: 'zh-CN',
        timezoneId: 'Asia/Shanghai',
        colorScheme: theme,
        ...(reduced ? { reducedMotion: 'reduce' } : {}),
      }, { server: app.server, owner: app.owner, theme });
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
}

// 当前构建验证所有视口都暂停桌宠。--legacy 使用启用桌宠的旧构建保留桌面交互验收。
// 环境变量：ASTRAL_PLAYWRIGHT_MODULE 指向 playwright-core 入口（工作树未安装该依赖）；
//          ASTRAL_CHROME_PATH 可覆盖 Chrome 可执行文件路径。
// 退出码：0 正常；1 存在不符合检查项、页面脚本异常或外部请求；2 启动失败。
// 不读取 .env、不访问外网，应用与静态服务只监听 127.0.0.1；凭据全部为随机合成值，结束时清理临时数据目录。
async function petAvoidance(args) {
  const legacy = args.includes('--legacy');
  const positionals = args.filter((arg) => arg !== '--legacy');
  if (legacy && !positionals[0])
    throw new Error('--legacy 需要指定暂停桌宠前的 dist 目录。');
  const { distDir, output: outputDir } = builtPaths(
    positionals,
    resolve(tmpdir(), 'astral-pet-avoidance'),
    checkoutDist,
  );
  await using runBrowser = await openBrowserRun(outputDir);
  const ALL = [[768, 1024], [375, 812], [320, 568]].flatMap((size) =>
    ['light', 'dark'].map((theme) => ({ size, theme, phone: true })),
  );
  ALL.push({ size: [1360, 900], theme: 'light', phone: false });
  const MATRIX = selectViewportMatrix(positionals[2], ALL);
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
    const browser = await runBrowser.launch({ headless: true });
    for (const { size: [width, height], theme, phone } of MATRIX) {
      // 每个视口有自己的账号和应用，页面导航不会共享每分钟的接口请求额度。
      await using app = await startScenarioApp({ distDir, displayName: '桌宠验收', tag: 'petavoidance' });
      const name = `${width}x${height}-${theme}`;
      const context = await openSignedInContext(browser, {
        viewport: { width, height },
        locale: 'zh-CN',
        timezoneId: 'Asia/Shanghai',
        colorScheme: theme,
      }, { server: app.server, owner: app.owner, theme });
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
        if (legacy && !phone)
          await page.waitForSelector('.pet-overlay', { state: 'attached', timeout: 20000 });
        await page.waitForTimeout(1200);

        if (phone || !legacy) {
          async function checkAbsent(label) {
            const detail = await page.evaluate(() => ({
              overlay: !!document.querySelector('.pet-overlay'),
              mode: document.documentElement.dataset.pet ?? null,
              page: !!document.querySelector('.pet-page'),
              entry: [...document.querySelectorAll('button, a, [role="menuitem"]')].some((el) =>
                [el.getAttribute('aria-label'), el.getAttribute('title'), el.textContent].some(
                  (value) => /^(?:打开|智能)?桌宠$/.test(value?.trim() || ''),
                ),
              ),
            }));
            await step(
              label,
              !detail.overlay && detail.mode === null && !detail.page && (legacy || !detail.entry),
              detail,
            );
          }
          await checkAbsent('对话页上没有桌宠');
          for (const id of ['workspace', 'mail', 'settings']) {
            await openPage(page, id);
            await checkAbsent(`${id} 页面上没有桌宠`);
          }
          await page.screenshot({ path: resolve(outputDir, `no-pet-${name}.png`) });
          // 给实际合成管理员写入暂停前的悬浮位置和旧启动页，再刷新真实页面。
          await page.evaluate((legacyMode) => {
            const scope = encodeURIComponent(location.origin) + ':legacy';
            const placement = JSON.stringify({ right: 12, bottom: 12, docked: false, phoneDocked: false });
            localStorage.setItem('astral.pet-overlay:' + scope, placement);
            if (!legacyMode) {
              localStorage.setItem('astral.pet-overlay', placement);
              localStorage.setItem('astral.startup-page:' + scope, 'pet');
            }
          }, legacy);
          await page.reload({ waitUntil: 'domcontentloaded' });
          await page.waitForSelector('.workspace', { timeout: 20000 });
          await page.waitForTimeout(1200);
          if (!legacy) await checkAbsent('恢复旧设置后仍然没有桌宠入口');
          await openPage(page, 'settings');
          await checkAbsent('刷新后仍然没有桌宠');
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
  }
  if (results.length) {
    await writeFile(
      resolve(outputDir, 'results.json'),
      JSON.stringify({ generatedAt: new Date().toISOString(), mode: legacy ? 'legacy' : 'paused', results, issues }, null, 1),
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
}

export const scenarios = {
  'lazy-page': lazyPage,
  'settings-groups': settingsGroups,
  'pet-avoidance': petAvoidance,
};

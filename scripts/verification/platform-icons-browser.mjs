// Run against the built React app and its isolated local API:
// node scripts/verification/platform-icons-browser.mjs <dist> <output-dir>
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const [dist, output] = process.argv.slice(2);
if (!dist || !output) throw new Error('Usage: platform-icons-browser.mjs <dist> <output-dir>');
await mkdir(output, { recursive: true });

const chromium = await loadChromium();
const app = await startOfflineApp({
  repoRoot,
  distDir: resolve(dist),
  tag: 'platform-icons',
  pages: true,
});
const runs = [];
let browser;

async function checkIcons(locator, minimum) {
  const icons = await locator.evaluateAll((elements) => elements
    .filter((element) => element.getBoundingClientRect().width > 0)
    .map((element) => {
      const style = getComputedStyle(element);
      return {
        icon: element.getAttribute('class'),
        stroke: style.stroke,
        color: style.color,
        width: parseFloat(style.strokeWidth),
        fill: style.fill,
      };
    }));
  assert.ok(icons.length >= minimum, 'Too few rendered Lucide icons');
  for (const icon of icons) {
    assert.equal(icon.stroke, icon.color, icon.icon);
    assert.equal(icon.width, 1.75, icon.icon);
    assert.equal(icon.fill, 'none', icon.icon);
  }
  return icons.length;
}

try {
  browser = await chromium.launch({ executablePath: chromePath });
  const scenarios = [[1360, 900], [1024, 768], [375, 812], [320, 568]]
    .flatMap(([width, height]) => ['light', 'dark'].map((theme) => ({ width, height, theme })));
  scenarios.push({ width: 320, height: 568, theme: 'dark', emptyMap: true });
  for (const { width, height, theme, emptyMap } of scenarios) {
    const tag = `${width}x${height}-${theme}${emptyMap ? '-empty-map' : ''}`;
    const mobile = width <= 375;
    const run = { tag, checks: {}, errors: [], blockedExternal: [], stubbedTiles: 0, failedTiles: 0 };
    runs.push(run);
    const context = await browser.newContext({
      viewport: { width, height },
      colorScheme: theme,
      reducedMotion: 'reduce',
      isMobile: mobile,
      hasTouch: mobile,
    });
    try {
      await signInContext(context, { ...app, theme });
      await context.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (url.origin === app.server) {
          if (emptyMap && url.pathname === '/api/social/overview') {
            const response = await route.fetch();
            return route.fulfill({ response, json: { ...(await response.json()), locations: [] } });
          }
          return route.continue();
        }
        if (url.hostname === 'tile.openstreetmap.org' && route.request().resourceType() === 'image') {
          if (emptyMap) {
            run.failedTiles++;
            return route.abort();
          }
          run.stubbedTiles++;
          return route.fulfill({
            contentType: 'image/png',
            body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X1p0AAAAASUVORK5CYII=', 'base64'),
          });
        }
        run.blockedExternal.push(url.origin);
        return route.abort();
      });
      const page = await context.newPage();
      page.setDefaultTimeout(6000);
      page.on('pageerror', (error) => run.errors.push(error.message));
      await page.goto(app.server);
      const nav = page.getByRole('navigation', { name: '主导航' });
      const sidebar = page.locator('aside.sidebar');
      const social = page.locator('aside.sidebar button.nav-item').filter({
        has: page.getByText('联系人', { exact: true }),
      });
      const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth === innerWidth);
      const shot = (name) => page.screenshot({ path: resolve(output, `${tag}-${name}.png`) });
      if (mobile) {
        const bottom = page.locator('nav.mobile-bottom-nav');
        const more = bottom.getByRole('button', { name: /^更多/ });
        await more.waitFor();
        run.checks.bottomIcons = await checkIcons(bottom.locator('svg.lucide'), 4);
        await shot('bottom-nav');
        await more.click();
        const close = sidebar.getByRole('button', { name: '收起星屿导航' });
        await close.waitFor();
        run.checks.drawerCloseIcon = await checkIcons(close.locator('svg.lucide-x'), 1);
        await close.focus();
        assert.equal(await close.evaluate((el) => el === document.activeElement), true);
        await close.press('Enter');
        await close.waitFor({ state: 'hidden' });
        await more.click();
      }
      await social.waitFor();
      run.checks.navigationIcons = await checkIcons(nav.locator('button.nav-item > svg.lucide'), 4);
      const sidebarBox = await sidebar.boundingBox();
      if (width === 1024) assert.equal(sidebarBox.width, 64);
      assert.equal(await noOverflow(), true);
      run.checks.sidebarWidth = sidebarBox.width;
      await shot('navigation');
      await social.focus();
      assert.equal(await social.evaluate((el) => el === document.activeElement), true);
      await social.press('Enter');
      await social.and(page.locator('[aria-current="page"]')).waitFor({ state: 'attached' });
      if (mobile) {
        await page.locator('.page-section-trigger').click();
        const drawer = page.getByRole('complementary', { name: '联系人栏目' });
        const mapAction = drawer.getByRole('button', { name: /^地图/ });
        await mapAction.waitFor();
        run.checks.contactTabIcons = await checkIcons(drawer.locator('.page-section-item svg.lucide'), 3);
        await shot('contact-sections');
        await mapAction.click();
        await drawer.waitFor({ state: 'hidden' });
      } else {
        const mapTab = page.getByRole('tab', { name: '地图' });
        await mapTab.waitFor();
        run.checks.contactTabIcons = await checkIcons(page.getByRole('tablist').locator('svg.lucide'), 3);
        await mapTab.click();
        assert.equal(await mapTab.getAttribute('aria-selected'), 'true');
      }
      const placeholder = page.locator('.social-map-placeholder');
      run.checks.mapPlaceholderIcon = await checkIcons(placeholder.locator('svg.lucide'), 1);
      await page.getByRole('button', { name: '加载地图' }).click();
      const map = page.locator('.contact-map');
      await map.waitFor();
      run.checks.mapControls = await checkIcons(map.locator('.leaflet-control-zoom svg.lucide'), 2);
      const shareCard = page.locator('.social-share');
      run.checks.locationCardIcons = await checkIcons(shareCard.locator('svg.lucide'), 2);
      if (emptyMap) {
        await page.getByText('现在还没有人分享位置。', { exact: false }).waitFor();
        await page.getByText('底图暂未能加载。', { exact: false }).waitFor();
        assert.equal(await map.locator('.contact-map-pin').count(), 0);
        assert.ok(run.failedTiles > 0);
        await shot('contact-map');
      } else {
        const markerIcons = page.locator('.contact-map-pin > svg.lucide-map-pin');
        await markerIcons.first().waitFor();
        run.checks.mapIcons = await checkIcons(markerIcons, 2);
        const zoomOut = map.getByRole('button', { name: '缩小地图' });
        const zoomIn = map.getByRole('button', { name: '放大地图' });
        const marker = map.getByRole('button', { name: /^查看.+的位置$/ }).first();
        const initialPosition = await marker.evaluate((el) => el.style.transform);
        await zoomOut.press('Enter');
        await page.waitForFunction(
          (from) => document.querySelector('.contact-map-pin')?.style.transform !== from,
          initialPosition,
        );
        await zoomIn.click();
        await page.waitForFunction(
          (initial) => document.querySelector('.contact-map-pin')?.style.transform === initial,
          initialPosition,
        );
        await marker.click();
        const detail = map.locator('.leaflet-popup-content p');
        await detail.waitFor();
        assert.match(await detail.textContent(), /约 \d+ 米范围/);
        const popupClose = map.getByRole('button', { name: '关闭位置详情' });
        run.checks.popupCloseIcon = await checkIcons(popupClose.locator('svg.lucide-x'), 1);
        await shot('contact-map');
        await popupClose.press('Enter');
        await popupClose.waitFor({ state: 'hidden' });
        assert.ok(run.stubbedTiles > 0);
      }
      assert.equal(await noOverflow(), true);
      assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
      assert.deepEqual(run.errors, []);
      assert.deepEqual(run.blockedExternal, []);
    } catch (error) {
      run.failure = error.stack;
      console.error(tag, error.message);
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  await app.close();
  await writeFile(resolve(output, 'results.json'), JSON.stringify(runs, null, 2));
}
const passed = runs.filter((run) => !run.failure).length;
console.log(`Platform icon matrix: ${passed}/${runs.length} passed`);
if (passed !== runs.length) process.exitCode = 1;

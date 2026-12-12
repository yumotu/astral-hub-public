// Exercise lost Vite split assets in the real build, using a disposable local account.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const distDir = resolve(process.argv[2] || join(repoRoot, 'dist'));
const output = resolve(process.argv[3] || '/tmp/astral-split-assets');
await mkdir(output, { recursive: true });
const chromium = await loadChromium();
const app = await startOfflineApp({ repoRoot, distDir, tag: 'splittest' });
const browser = await chromium.launch({ executablePath: chromePath });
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
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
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
try {
  for (const args of [[320, 'pa-client', 'css'], [390, 'PersonalAgentPage', 'css'], [1280, 'pa-client', 'js']]) {
    try { await check(...args); }
    catch (e) { failures.push({args, error:String(e)}); console.error(args, e); }
  }
  await writeFile(join(output,'results.json'), JSON.stringify({results,failures}, null, 2) + '\n');
  assert.deepEqual(failures, []);
  console.log(JSON.stringify(results));
} finally {
  await browser.close();
  await app.close();
}

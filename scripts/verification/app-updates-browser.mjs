import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import appPackage from '../../package.json' with { type: 'json' };
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const output = resolve(process.argv[2] || '/tmp/astral-app-updates-ui');
const installedVersion = appPackage.version;
const [major, minor, patch] = installedVersion.split('.').map(Number);
const updateVersion = `${major}.${minor}.${patch + 1}`;
const androidVersion = `${major}.${minor}.${patch + 2}`;
const releaseTag = `v${updateVersion}`;
const githubOrigin = 'https://api.github.com';
const githubPath = '/repos/yumotu/astral-hub-public/releases/latest';
const ticketPath = '/api/updates/download/' + 'c'.repeat(64);
const body = '仅用于验收的安装包字节';
const sha256 = createHash('sha256').update(body).digest('hex');
const manifest = (version, platform = 'mac-x64') => ({
  version,
  commit: 'a'.repeat(40),
  generatedAt: '2026-12-10T00:00:00.000Z',
  assets: [
    {
      platform,
      name: `Astral-Hub-${version}-${platform === 'android' ? 'android-debug.apk' : platform + '.dmg'}`,
      bytes: Buffer.byteLength(body),
      sha256,
    },
  ],
});
const mixedManifest = (androidVersion, macVersion) => {
  const android = manifest(androidVersion, 'android');
  return {
    ...android,
    assets: [
      android.assets[0],
      { ...manifest(macVersion).assets[0], version: macVersion, commit: 'b'.repeat(40) },
    ],
  };
};
await mkdir(output, { recursive: true });
const app = await startOfflineApp({
  repoRoot: process.cwd(),
  distDir: resolve(process.argv[3] || 'dist'),
  tag: 'updatecheck',
});
let browser;
try {
  const chromium = await loadChromium();
  browser = await chromium.launch({ executablePath: chromePath, headless: true });
  const context = await browser.newContext({
    viewport: { width: 780, height: 940 },
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
  });
  await signInContext(context, { server: app.server, owner: app.owner, theme: 'light' });
  await context.addInitScript(() => {
    window.__releaseActions = [];
    const query = new URLSearchParams(location.search);
    if (query.has('fixture-android')) {
      let progress;
      window.androidBridge = {};
      window.Capacitor = {
        PluginHeaders: [
          ['AppUpdates', ['status', 'download', 'install']],
          ['AstralEntry', []],
          ['LocalNotifications', ['checkPermissions', 'getPending']],
        ].map(([name, methods]) => ({
          name,
          methods: [...methods, 'addListener', 'removeListener'].map((method) => ({
            name: method,
            rtype: method === 'addListener' ? 'callback' : 'promise',
          })),
        })),
        nativeCallback: (plugin, method, _options, callback) => {
          if (plugin === 'AppUpdates' && method === 'addListener') progress = callback;
          return Promise.resolve('update-listener');
        },
        nativePromise: async (plugin, method, request) => {
          if (plugin === 'LocalNotifications')
            return method === 'checkPermissions' ? { display: 'prompt' } : { notifications: [] };
          if (method === 'status') return { state: 'idle', received: 0, total: 0 };
          if (method === 'install') {
            window.__releaseActions.push(method);
            return { opened: true };
          }
          if (method === 'download') {
            window.__releaseActions.push(request);
            const response = await fetch(request.url);
            const received = (await response.arrayBuffer()).byteLength;
            progress({ state: 'ready', received, total: request.asset.bytes });
            return { ready: true };
          }
        },
      };
      return;
    }
    window.astralDesktop = {
      notifications: {
        supported: async () => false,
        onClick: () => () => {},
      },
      updates: {
        platform: async () => (query.has('fixture-unknown-platform') ? null : 'mac-x64'),
        openReleases: async (...args) => window.__releaseActions.push(args),
      },
    };
  });

  let channel = mixedManifest(androidVersion, installedVersion);
  let githubReadable = true;
  let badTicket = false;
  let serverReadable = true;
  const calls = { github: 0, tickets: [], downloads: [] };
  const errors = [],
    outside = [];
  await context.route(/^https?:/, async (route) => {
    const url = new URL(route.request().url());
    if (url.origin === githubOrigin && url.pathname === githubPath) {
      calls.github++;
      assert.equal(route.request().headers().authorization, undefined);
      assert.equal(route.request().headers().cookie, undefined);
      assert.equal(route.request().headers().referer, undefined);
      return route.fulfill(
        githubReadable
          ? {
              json: { tag_name: releaseTag },
              headers: { 'access-control-allow-origin': '*' },
            }
          : { status: 503, headers: { 'access-control-allow-origin': '*' } },
      );
    }
    if (url.origin !== app.server) {
      outside.push(url.origin);
      return route.abort();
    }
    if (url.pathname === '/api/health') {
      return route.fulfill(
        serverReadable
          ? { json: { ok: true, service: 'astral-hub', version: updateVersion } }
          : { status: 503, json: { error: 'synthetic health unavailable' } },
      );
    }
    if (url.pathname === '/api/updates') {
      assert.equal(url.searchParams.get('platform'), 'all');
      return route.fulfill(
        channel === 'unreadable'
          ? { status: 503, json: { error: 'synthetic channel unavailable' } }
          : { json: { release: channel } },
      );
    }
    if (url.pathname === '/api/updates/ticket') {
      calls.tickets.push(route.request().postDataJSON());
      const current = channel.assets.find(
        (asset) => asset.platform === route.request().postDataJSON().platform,
      );
      return route.fulfill({
        json: {
          path: ticketPath,
          asset: badTicket ? { ...current, sha256: 'b'.repeat(64) } : current,
        },
      });
    }
    if (url.pathname === ticketPath) {
      calls.downloads.push({ path: url.pathname, referer: route.request().headers().referer });
      return route.fulfill({ body, contentType: 'application/octet-stream' });
    }
    return route.continue();
  });

  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  async function openSettings() {
    await page.locator('.workspace').first().waitFor();
    const pill = page.locator('.connection-pill:visible').first();
    if (await pill.count()) return pill.click();
    // The conversation-first home has a compact header. Use the same command as Settings.
    await page.keyboard.press('Control+k');
    await page.getByRole('combobox', { name: '搜索命令' }).fill('打开连接与设置');
    await page.locator('.cmdk-item').filter({
      has: page.locator('.cmdk-label').getByText('打开连接与设置', { exact: true }),
    }).click();
  }
  await page.goto(app.server + '/');
  await openSettings();
  const card = page.getByRole('region', { name: '软件更新' });
  const check = card.getByRole('button', { name: '检查更新', exact: true });
  const download = card.getByRole('button', { name: /^下载更新/ });
  const releases = card.getByRole('button', { name: '打开 GitHub 官方发布页' });
  const install = card.getByRole('button', { name: '打开安装包' });
  const fact = (name) =>
    card
      .locator('.app-update-facts > div')
      .filter({
        has: page.getByText(name, { exact: true }),
      })
      .locator('dd');
  const checked = async () => {
    await check.click();
    await page.waitForFunction(() =>
      [...document.querySelectorAll('.app-updates .update-actions button')].some(
        (button) => button.textContent.trim() === '检查更新' && !button.disabled,
      ),
    );
  };

  await check.waitFor();
  assert.equal(await fact('本机安装版本').textContent(), installedVersion);
  assert.equal(await fact('GitHub 正式发布标签').textContent(), '未核验');
  assert.equal(calls.github, 0);
  await checked();
  assert.equal(await fact('应用内渠道 · Mac · Intel 芯片').textContent(), installedVersion);
  assert.equal(await fact('服务器运行版').textContent(), updateVersion);
  assert.equal(await fact('GitHub 正式发布标签').textContent(), releaseTag);
  await card.getByText('当前渠道暂无更新', { exact: true }).waitFor();
  assert.equal(await download.count(), 0);
  assert.equal(await releases.count(), 0);
  assert.deepEqual(calls.tickets, []);
  await card.screenshot({ path: join(output, 'channel-no-update.png') });

  channel = mixedManifest(androidVersion, updateVersion);
  await checked();
  await releases.waitFor();
  assert.equal(await fact('应用内渠道 · Mac · Intel 芯片').textContent(), updateVersion);
  await card.getByText(`发现新版本 ${updateVersion}`, { exact: true }).waitFor();
  assert.equal(await download.count(), 0);
  assert.equal(await install.count(), 0);
  assert.deepEqual(await page.evaluate(() => window.__releaseActions), []);
  await card.screenshot({ path: join(output, 'channel-update-available.png') });
  await releases.click();
  assert.deepEqual(await page.evaluate(() => window.__releaseActions), [[]]);
  assert.deepEqual(calls.tickets, []);
  assert.deepEqual(calls.downloads, []);

  // Other source failures do not erase a verified current-channel candidate.
  githubReadable = false;
  serverReadable = false;
  await checked();
  assert.equal(await fact('服务器运行版').textContent(), '不可读');
  assert.equal(await fact('GitHub 正式发布标签').textContent(), '不可读');
  await releases.waitFor();
  channel = manifest(updateVersion, 'mac-arm64');
  await checked();
  assert.equal(await download.count(), 0);
  assert.equal(await releases.count(), 0);
  await card.getByText('当前渠道没有此平台的安装包。').waitFor();
  channel = 'unreadable';
  await checked();
  assert.equal(await fact('应用内渠道 · Mac · Intel 芯片').textContent(), '不可读');
  assert.equal(await download.count(), 0);
  assert.equal(await releases.count(), 0);
  assert.equal(await card.getByRole('button', { name: '打开安装包' }).count(), 0);
  channel = null;
  await checked();
  assert.equal(await fact('应用内渠道 · Mac · Intel 芯片').textContent(), '暂无安装包');
  assert.equal(await download.count(), 0);
  assert.equal(await releases.count(), 0);

  channel = manifest(updateVersion);
  await page.setViewportSize({ width: 320, height: 760 });
  await page.goto(app.server + '/?fixture-unknown-platform=1');
  await openSettings();
  await checked();
  await card.getByText('当前平台未核验。', { exact: true }).waitFor();
  assert.equal(await download.count(), 0);
  assert.equal(await releases.count(), 0);
  assert.equal(calls.tickets.length, 0);
  assert.equal(await card.evaluate((node) => node.scrollWidth > node.clientWidth), false);
  channel = mixedManifest(androidVersion, installedVersion);
  await page.goto(app.server + '/?fixture-android=1');
  await openSettings();
  await checked();
  assert.equal(await fact('应用内渠道 · Android').textContent(), androidVersion);
  assert.equal(await releases.count(), 0);
  const apk = card.getByRole('button', { name: `下载更新 ${androidVersion}` });
  badTicket = true;
  await apk.click();
  await card
    .getByRole('alert')
    .getByText('下载凭据与当前渠道安装包不一致', { exact: false })
    .waitFor();
  assert.deepEqual(await page.evaluate(() => window.__releaseActions), []);
  assert.equal(calls.downloads.length, 0);
  badTicket = false;
  await apk.click();
  await install.click();
  await card.getByText('已打开系统安装确认。').waitFor();
  assert.deepEqual(calls.tickets, Array(2).fill({ version: androidVersion, platform: 'android' }));
  assert.deepEqual(await page.evaluate(() => window.__releaseActions), [
    { url: app.server + ticketPath, asset: channel.assets[0] },
    'install',
  ]);
  assert.equal(calls.downloads.length, 1);
  assert.deepEqual(errors, []);
  assert.deepEqual(outside, []);

  await writeFile(
    join(output, 'results.json'),
    JSON.stringify(
      {
        local: installedVersion,
        upstreamWhenReadable: { runtime: updateVersion, githubTag: releaseTag },
        checks: [
          `混版清单中 Android ${androidVersion}、Intel Mac ${installedVersion}，无下载按钮`,
          `混版清单中 Android ${androidVersion}、Intel Mac ${updateVersion}，仅显示手动发布页入口，零票据与原生安装`,
          'Android 拒绝不符票据，正确票据仍走应用内下载和系统确认',
          '服务器和 GitHub 不可读、错平台、渠道不可读、空渠道独立显示',
          '未核验的平台没有下载按钮，320px 更新卡片无横向溢出',
          'GitHub 完全拦截，零记名凭据、零外部网络请求',
        ],
        screenshots: ['channel-no-update.png', 'channel-update-available.png'],
      },
      null,
      2,
    ),
  );
  console.log('真实设置页的检查更新与下载回归通过。');
} finally {
  await browser?.close();
  await app.close();
}

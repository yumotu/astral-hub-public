// 离线启动应用，供界面验收脚本使用：临时数据目录 + 合成管理员 + 合成业务数据，
// 前面加一层只提供构建产物、并把接口请求转给应用的静态服务。
// 用法：const app = await startOfflineApp({ repoRoot, distDir });
//       const context = await browser.newContext(...); await signInContext(context, app);
//       … await app.close();
// 不读取 .env、不访问外网，应用与静态服务只监听 127.0.0.1；凭据全部为随机合成值，
// close() 关闭两个服务并删除临时数据目录。
import { emptyRemote } from './lib/empty-remote.mjs';
import { randomBytes } from 'node:crypto';
import { createServer as createHttpServer, request as httpRequest } from 'node:http';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript',
  '.mjs': 'application/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg',
};

export const chromePath =
  process.env.ASTRAL_CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

/** 加载浏览器驱动；工作树没有安装 playwright-core 时说明如何指定入口文件。 */
export async function loadChromium() {
  try {
    return (await import(process.env.ASTRAL_PLAYWRIGHT_MODULE || 'playwright-core')).chromium;
  } catch (error) {
    if (error?.code !== 'ERR_MODULE_NOT_FOUND') throw error;
    console.error(
      [
        '无法加载浏览器驱动 "playwright-core"（ERR_MODULE_NOT_FOUND）。',
        '工作树没有安装 playwright-core，请用 ASTRAL_PLAYWRIGHT_MODULE 指向本机可用的入口文件，例如：',
        '  ASTRAL_PLAYWRIGHT_MODULE=/path/to/node_modules/playwright-core/index.mjs node <脚本>',
      ].join('\n'),
    );
    process.exit(2);
  }
}

export async function startOfflineApp({
  repoRoot,
  distDir,
  displayName = '界面验收',
  tag = 'ui',
  pages = false,
  syntheticCompletion,
  now,
  seed,
}) {
  const { createApp } = await import(pathToFileURL(resolve(repoRoot, 'server', 'index.mjs')).href);
  const fixture = await import(
    pathToFileURL(resolve(repoRoot, 'scripts/verification/workbench-fixture.mjs')).href
  );
  const dataDir = await mkdtemp(resolve(tmpdir(), `astral-${tag}-`));
  const adminToken = `synthetic-${tag}-` + randomBytes(24).toString('hex');
  const password = 'Synthetic-' + randomBytes(16).toString('hex');
  const username = tag.replace(/[^a-z]/g, '') + randomBytes(4).toString('hex');
  let app;
  let front;
  const close = async () => {
    for (const server of [front, app?.server])
      if (server) {
        server.closeAllConnections?.();
        await new Promise((done) => server.close(done)).catch(() => {});
      }
    await rm(dataDir, { recursive: true, force: true });
  };

  try {
    app = await createApp({
      token: adminToken,
      dataDir,
      startBriefings: false,
      startInvestmentScheduler: false,
      notifications: { start: false },
      ...fixture.workbenchAppOptions({ dense: false }),
      ...(pages !== false && { dshRemote: emptyRemote() }),
      ...(now && { now }),
      ...(syntheticCompletion && {
        aiConfig: {
          apiKey: 'local-synthetic-only', model: 'fixture-chat',
          fetch: (_url, init) => syntheticCompletion(JSON.parse(init.body), init.signal),
        },
      }),
    });
    await new Promise((done) => app.server.listen(0, '127.0.0.1', done));
    const appPort = app.server.address().port;
    const probe = await fetch(`http://127.0.0.1:${appPort}/`, { method: 'HEAD' });
    const securityHeaders = {};
    for (const name of ['x-content-type-options', 'referrer-policy', 'content-security-policy'])
      if (probe.headers.get(name))
        securityHeaders[name.replace(/(^|-)([a-z])/g, (match, dash, char) => char.toUpperCase())] =
          probe.headers.get(name);
    front = createHttpServer(async (req, res) => {
      if ((req.method !== 'GET' && req.method !== 'HEAD') || req.url.startsWith('/api/')) {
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
        return;
      }
      let pathname;
      try {
        pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
      } catch {
        res.writeHead(400);
        return res.end();
      }
      let file = resolve(distDir, '.' + pathname);
      if (file !== resolve(distDir) && !file.startsWith(resolve(distDir) + sep)) {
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
        file = resolve(distDir, 'index.html');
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
    await new Promise((done) => front.listen(0, '127.0.0.1', done));
    const server = 'http://127.0.0.1:' + front.address().port;
    const bootstrap = await fetch(server + '/api/auth/bootstrap', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + adminToken },
      body: JSON.stringify({ username, displayName, password, adminToken }),
    });
    const owner = await bootstrap.json();
    if (!bootstrap.ok) throw new Error('创建合成管理员失败：' + JSON.stringify(owner));
    await fixture.seedWorkbench({ app, server, account: owner, dense: false });
    // pages 为 'normal' 或 'dense' 时再写入联系人、学习和塔罗三页的合成数据。
    if (pages) {
      const pagesFixture = await import(
        pathToFileURL(resolve(repoRoot, 'scripts/verification/pages-fixture.mjs')).href
      );
      await pagesFixture.seedPages({ app, server, account: owner, dense: pages === 'dense' });
    }
    if (seed) await seed({ db: app.store.db, ownerId: owner.user.id });
    return { server, owner, close };
  } catch (error) {
    await close();
    throw error;
  }
}

/** 让浏览器上下文每次打开应用时都以给定账号登录，并使用给定的明暗主题。 */
// autoSync 为 true 时打开手记与个人服务器的同步，验收前写入服务器的塔罗手记才会出现在页面里。
export async function signInContext(context, { server, owner, theme = 'light', autoSync = false }) {
  await context.addInitScript(
    ({ account, theme, autoSync }) => {
      if (location.origin !== account.server) return;
      sessionStorage.setItem('astral.account', JSON.stringify(account));
      localStorage.setItem('astral.appearance', theme);
      localStorage.setItem('astral.appearanceMode', theme);
      if (autoSync) localStorage.setItem('astral.settings', JSON.stringify({ autoSync: true }));
    },
    { account: { ...owner, server }, theme, autoSync },
  );
}

import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fail } from './accounts.mjs';
import { checkPluginEntryPath } from '../shared/plugin-package.mjs';
import { readPluginTree, treeHash } from './plugin-package-files.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const prefix = '/api/plugin-packages';
const sessionMs = 5 * 60000;
// A plugin file name cannot start with "$", so this path never hides one.
const bridge = '$bridge.js';
const limits = { sessions: 500, requests: 400 };
const types = {
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  cjs: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  ico: 'image/x-icon',
  woff: 'font/woff',
  woff2: 'font/woff2',
};
// Nothing leaves a plugin page: no requests of any kind, and no files other
// than the plugin's own. The app shows the page from another origin on desktop,
// so the policy does not name its ancestors.
export const pluginPagePolicy =
  "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'; frame-src 'none'; " +
  "object-src 'none'; base-uri 'none'; form-action 'none'";
const files = /^\/api\/plugin-packages\/([a-z][a-z0-9-]{2,39})\/ui\/s\/([A-Za-z0-9_-]{16,64})\/(.+)$/;

// The bridge tag carries the session nonce. The host accepts a message only
// with the nonce of the page it opened, so a document the plugin page
// navigates to cannot ask the host to run anything.
export function injectPluginBridge(html, base, nonce) {
  const tag = `<script src="${base}${bridge}" data-astral="${nonce}"></script>`;
  for (const pattern of [/<head(?:\s[^>]*)?>/i, /<html(?:\s[^>]*)?>/i, /^<!doctype[^>]*>/i]) {
    const found = pattern.exec(html);
    if (!found) continue;
    const at = found.index + found[0].length;
    return html.slice(0, at) + tag + html.slice(at);
  }
  return tag + html;
}
const inject = injectPluginBridge;

// Plugin pages are shown in a frame that cannot send the login token, so the
// app first opens a short-lived session here. A session only ever serves the
// page files of one enabled plugin package.
export function createPluginUI({ packages, now = Date.now }) {
  const sessions = new Map();
  const listings = new Map();
  let source = null;

  const current = (session) =>
    packages.records().some((pkg) => pkg.dir === session.dir && pkg.integrity === session.integrity);

  async function listing(session) {
    let listed = listings.get(session.dir);
    if (!listed) {
      listed = readPluginTree(session.dir).then((files) => {
        if (treeHash(files) !== session.integrity)
          throw fail(410, '插件文件与导入时不一致，请重新导入这个插件。');
        return new Set(files.map((file) => file.path));
      });
      listings.set(session.dir, listed);
    }
    try {
      return await listed;
    } catch (error) {
      listings.delete(session.dir);
      throw error;
    }
  }

  const bridgeSource = () =>
    (source ??= readFile(join(here, 'plugin-ui', 'bridge.js'), 'utf8'));

  async function open(actor, id) {
    const pkg = packages.records().find((item) => item.id === id);
    if (!pkg?.manifest.ui) throw fail(404, '这个插件不存在、没有启用，或者没有自带界面。');
    const time = now();
    for (const [token, session] of sessions) if (session.expires <= time) sessions.delete(token);
    if (sessions.size >= limits.sessions) sessions.delete(sessions.keys().next().value);
    const token = randomBytes(24).toString('base64url');
    const nonce = randomBytes(12).toString('base64url');
    const expires = time + sessionMs;
    sessions.set(token, {
      plugin: id,
      nonce,
      dir: pkg.dir,
      integrity: pkg.integrity,
      owner: actor.id,
      expires,
      requests: 0,
    });
    return {
      path: `${prefix}/${id}/ui/s/${token}/`,
      entry: pkg.manifest.ui.entry,
      title: pkg.manifest.ui.title ?? pkg.manifest.name,
      expiresAt: expires,
      nonce,
    };
  }

  async function serve(req, url, res) {
    const match = files.exec(url.pathname);
    if (!match) return false;
    const [, id, token, name] = match;
    const reply = (status, headers, data) => {
      res.writeHead(status, {
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': pluginPagePolicy,
        ...headers,
        ...(status === 200 ? {} : { 'Content-Type': 'application/json; charset=utf-8' }),
      });
      res.end(status === 200 ? data : JSON.stringify({ error: data }));
    };
    try {
      if (req.method !== 'GET') throw fail(405, '插件界面文件只接受 GET。');
      const session = sessions.get(token);
      if (!session || session.plugin !== id || session.expires <= now() || !current(session))
        throw fail(410, '这次插件界面的访问已经失效，请重新打开插件页面。');
      if (++session.requests > limits.requests)
        throw fail(410, '这次插件界面的访问次数过多，请重新打开插件页面。');
      if (name === bridge) {
        reply(200, { 'Content-Type': types.js }, await bridgeSource());
        return true;
      }
      // Everything below ui/ belongs to the page, scripts included; only the
      // manifest entry ever runs on the server.
      checkPluginEntryPath(name);
      if (!name.startsWith('ui/')) throw fail(404, '插件包里没有这个界面文件。');
      if (!(await listing(session)).has(name)) throw fail(404, '插件包里没有这个界面文件。');
      const data = await readFile(join(session.dir, name));
      const html = name.toLowerCase().endsWith('.html');
      reply(
        200,
        { 'Content-Type': types[extname(name).slice(1).toLowerCase()] ?? 'application/octet-stream' },
        html
          ? inject(data.toString('utf8'), `${prefix}/${id}/ui/s/${token}/`, session.nonce)
          : data,
      );
    } catch (error) {
      reply(
        Number.isInteger(error.status) ? error.status : 500,
        {},
        Number.isInteger(error.status) ? error.message : '读取插件界面文件失败。',
      );
    }
    return true;
  }

  return {
    open,
    serve,
    close() {
      sessions.clear();
    },
  };
}

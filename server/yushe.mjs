import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from 'node:crypto';
import { z } from 'zod';
import { fail } from './accounts.mjs';

const modeSchema = z.enum(['bridge', 'demo']);
const configSchema = z
  .object({
    mode: modeSchema.default('bridge'),
    endpoint: z.string().trim().url().max(512).optional().default(''),
    bridgeToken: z.string().trim().max(4096).optional().default(''),
    label: z.string().trim().min(1).max(80).default('鱼社'),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.mode === 'bridge' && !value.endpoint)
      ctx.addIssue({ code: 'custom', path: ['endpoint'], message: '请填写鱼社桥接地址。' });
    if (!value.endpoint) return;
    const url = new URL(value.endpoint);
    if (url.username || url.password || url.search || url.hash)
      ctx.addIssue({ code: 'custom', path: ['endpoint'], message: '桥接地址不能包含账号、密码或查询参数。' });
    if (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
      ctx.addIssue({ code: 'custom', path: ['endpoint'], message: '公网鱼社桥接必须使用 HTTPS，本机可使用 localhost。' });
  });

const actionSchema = z.object({ action: z.enum(['pause', 'resume']), confirm: z.boolean() }).strict();
const sendSchema = z.object({ text: z.string().trim().min(1).max(2000), confirm: z.literal(true) }).strict();
const chatSchema = z.object({ text: z.string().trim().min(1).max(4000), confirm: z.boolean().default(false) }).strict();

const demo = {
  health: {
    ok: true,
    mode: 'demo',
    relay: { ok: true, relayEnabled: true, queueBusy: false, channel: 'demo' },
    imageAdapter: { ok: true, status: 200 },
    actionNotifier: { ok: true, status: 200 },
    yushe: { ok: true, status: 200, port: null },
    pet: { ok: true, status: 200, petIds: ['whale-girl'], counter: 12 },
    memory: { ok: true, modifiedAt: new Date(0).toISOString() },
  },
  memory: {
    items: ['## 主人\n当前账号已接入 Astral Hub。', '## 约定\n阿鲨负责对外回复，大肥鱼负责陪伴。', '## 最近\n桌宠、QQ 和鱼社共用脱敏摘要。'],
    source: 'demo',
  },
  diagnostics: {
    relay: { enabled: true, configured: true },
    bridge: { ok: true, status: 200 },
    state: { version: 1, requests: { total: 3, statuses: { completed: 3 } }, mirrors: { total: 2, statuses: { delivered: 2 } }, pendingUserKeys: 0, imageQuota: { day: 'demo', count: 2, limit: 10, remaining: 8 } },
    source: 'demo',
  },
  pet: { digest: { present: true, modifiedAt: new Date(0).toISOString() }, api: { ok: true, status: 200 }, counter: 12, petIds: ['whale-girl'], sectionNames: ['main'] },
};

const BRIDGE_MAX_RESPONSE_BYTES = 1024 * 1024;
const BRIDGE_TIMEOUT_MS = 15_000;
const BRIDGE_PER_ACCOUNT = 4;
const BRIDGE_PER_PROCESS = 16;
const bridgeRequestsByOwner = new Map();
let bridgeRequests = 0;
const bridgeBusy = Symbol('yushe bridge busy');

function publicError(error) {
  if (error?.status) return error;
  return fail(502, '鱼社桥接暂时不可用，请检查桥接服务和网络。');
}

async function readBridgeJson(response, signal) {
  const reader = response.body?.getReader();
  if (!reader) {
    signal.throwIfAborted();
    return {};
  }

  // Cancellation must unblock a pending read, even if transport cleanup is still running.
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  let finished = false;
  try {
    signal.throwIfAborted();
    let bytes = Buffer.alloc(0);
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) {
        finished = true;
        break;
      }
      // Fetch exposes decoded body bytes. Content-Length can describe a different size.
      const nextSize = size + value.byteLength;
      if (nextSize > BRIDGE_MAX_RESPONSE_BYTES) throw fail(502, '鱼社桥接响应过大。');
      if (nextSize > bytes.length) {
        const expanded = Buffer.allocUnsafe(Math.min(BRIDGE_MAX_RESPONSE_BYTES, Math.max(nextSize, bytes.length * 2, 4096)));
        bytes.copy(expanded, 0, 0, size);
        bytes = expanded;
      }
      bytes.set(value, size);
      size = nextSize;
    }
    try {
      return JSON.parse(new TextDecoder().decode(bytes.subarray(0, size)));
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      return {};
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    if (!finished) cancel();
    reader.releaseLock();
  }
}

export function createYushe(db, { token, fetch: request = fetch, now = Date.now } = {}) {
  if (!token) throw new Error('yushe requires the app token');
  const key = scryptSync(process.env.YUSHE_SECRET || token, 'astral-yushe-v1', 32);
  db.exec(`
    CREATE TABLE IF NOT EXISTS yushe_connections(
      owner TEXT PRIMARY KEY,
      mode TEXT NOT NULL DEFAULT 'bridge',
      endpoint TEXT NOT NULL DEFAULT '',
      secret TEXT NOT NULL DEFAULT '',
      label TEXT NOT NULL DEFAULT '鱼社',
      enabled INTEGER NOT NULL DEFAULT 1,
      state TEXT NOT NULL DEFAULT 'unconfigured',
      last_error TEXT,
      last_checked INTEGER,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
  const seal = (owner, value) => {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from('yushe:' + owner));
    const data = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
    return [iv, cipher.getAuthTag(), data].map((part) => part.toString('base64url')).join('.');
  };
  const open = (owner, value) => {
    try {
      const [iv, tag, data] = String(value || '').split('.').map((part) => Buffer.from(part, 'base64url'));
      const cipher = createDecipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(Buffer.from('yushe:' + owner));
      cipher.setAuthTag(tag);
      return JSON.parse(Buffer.concat([cipher.update(data), cipher.final()]).toString());
    } catch {
      throw fail(500, '鱼社配置无法读取，请重新连接。');
    }
  };
  const row = (owner) => db.prepare('SELECT * FROM yushe_connections WHERE owner=?').get(owner);
  const view = (item) => {
    if (!item)
      return { configured: false, mode: null, state: 'unconfigured', enabled: false, label: '鱼社', capabilities: [] };
    return {
      configured: true,
      mode: item.mode,
      state: item.state,
      enabled: Boolean(item.enabled),
      label: item.label,
      endpoint: item.endpoint,
      lastError: item.last_error || null,
      lastCheckedAt: item.last_checked ? new Date(item.last_checked).toISOString() : null,
      capabilities: item.mode === 'demo' ? ['memory', 'pet', 'chat', 'qq-preview', 'bili-preview', 'image-preview'] : ['memory', 'pet', 'chat', 'qq', 'bili', 'image'],
    };
  };
  function config(owner) {
    const item = row(owner);
    if (!item) return null;
    return { row: item, secret: item.secret ? open(owner, item.secret) : {} };
  }
  function save(owner, value) {
    const parsed = configSchema.parse(value);
    const current = row(owner);
    const currentSecret = current?.secret ? open(owner, current.secret) : {};
    const time = new Date(now()).toISOString();
    db.prepare(`INSERT INTO yushe_connections(owner,mode,endpoint,secret,label,enabled,state,last_error,last_checked,created_at,updated_at)
      VALUES(?,?,?,?,?,1,'unconfigured',NULL,NULL,?,?)
      ON CONFLICT(owner) DO UPDATE SET mode=excluded.mode,endpoint=excluded.endpoint,secret=excluded.secret,label=excluded.label,enabled=1,state='unconfigured',last_error=NULL,last_checked=NULL,updated_at=excluded.updated_at`).run(
      owner,
      parsed.mode,
      parsed.endpoint.replace(/\/$/u, ''),
      seal(owner, { bridgeToken: parsed.bridgeToken || currentSecret.bridgeToken || '' }),
      parsed.label,
      time,
      time,
    );
    return view(row(owner));
  }
  function requireConfig(owner) {
    const item = config(owner);
    if (!item || !item.row.enabled) throw fail(409, '请先在鱼社设置中连接账号。');
    return item;
  }
  async function remote(owner, path, { method = 'GET', body: payload } = {}) {
    const { row: item, secret } = requireConfig(owner);
    if (item.mode === 'demo') {
      if (path === '/health') return demo.health;
      if (path === '/control/memory') return demo.memory;
      if (path === '/control/diagnostics') return demo.diagnostics;
      if (path === '/control/pet') return demo.pet;
      if (path === '/control/sync') return { enabled: payload?.action === 'resume', mode: 'demo' };
      if (path === '/control/chat') return { ok: true, reply: '大肥鱼收到啦，这是鱼社演示回复。', mode: 'demo' };
      if (path === '/control/qq/send') return { ok: true, delivery: 'demo', mode: 'demo' };
      throw fail(404, '演示模式暂不支持此操作。');
    }
    const activeForOwner = bridgeRequestsByOwner.get(owner) ?? 0;
    if (activeForOwner >= BRIDGE_PER_ACCOUNT || bridgeRequests >= BRIDGE_PER_PROCESS)
      throw Object.assign(fail(429, '鱼社桥接请求过多，请稍后重试。'), { code: bridgeBusy });

    bridgeRequests += 1;
    bridgeRequestsByOwner.set(owner, activeForOwner + 1);
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(() => controller.abort(), BRIDGE_TIMEOUT_MS);
    try {
      const headers = { accept: 'application/json', 'content-type': 'application/json' };
      if (secret.bridgeToken) headers.authorization = `Bearer ${secret.bridgeToken}`;
      const response = await request(item.endpoint + path, {
        method,
        headers,
        ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
        signal,
        redirect: 'error',
      });
      const value = await readBridgeJson(response, signal);
      if (!response.ok) throw fail(response.status >= 500 ? 502 : response.status, String(value?.error || '鱼社桥接返回错误。').slice(0, 300));
      return value;
    } catch (error) {
      if (signal.aborted) throw fail(504, '鱼社桥接请求超时，请稍后重试。');
      throw publicError(error);
    } finally {
      clearTimeout(timer);
      bridgeRequests -= 1;
      const remaining = bridgeRequestsByOwner.get(owner) - 1;
      if (remaining) bridgeRequestsByOwner.set(owner, remaining);
      else bridgeRequestsByOwner.delete(owner);
    }
  }
  async function probe(owner) {
    requireConfig(owner);
    try {
      const health = await remote(owner, '/health');
      db.prepare('UPDATE yushe_connections SET state=?,last_error=NULL,last_checked=?,updated_at=? WHERE owner=?').run('connected', now(), new Date(now()).toISOString(), owner);
      return { connection: view(row(owner)), health };
    } catch (error) {
      if (error.code === bridgeBusy) throw error;
      db.prepare('UPDATE yushe_connections SET state=?,last_error=?,last_checked=?,updated_at=? WHERE owner=?').run('error', String(error.message).slice(0, 300), now(), new Date(now()).toISOString(), owner);
      throw error;
    }
  }
  async function readMemory(owner, query = '') {
    const value = await remote(owner, '/control/memory' + (query ? `?query=${encodeURIComponent(query)}` : ''));
    return value;
  }
  async function chat(owner, text, confirm = false) {
    return remote(owner, '/control/chat', { method: 'POST', body: { text, confirm, account: owner } });
  }
  async function sync(owner, action) {
    return remote(owner, '/control/sync', { method: 'POST', body: { action } });
  }
  async function sendQq(owner, text) {
    return remote(owner, '/control/qq/send', { method: 'POST', body: { text, confirm: true, account: owner } });
  }
  function prepareSend(owner, text) {
    const item = requireConfig(owner);
    return {
      preview: { title: '通过鱼社发送 QQ 消息', text, channel: '主人私聊', mode: item.row.mode, warning: '仅会发送给当前鱼社账号配置的主人，确认后才发送。' },
      private: { text, fingerprint: createHash('sha256').update(text).digest('hex'), mode: item.row.mode },
    };
  }
  async function handle(req, url, json, actor, readBody) {
    if (url.pathname !== '/api/yushe' && !url.pathname.startsWith('/api/yushe/')) return false;
    if (!actor?.id) throw fail(403, '请登录独立账号后配置鱼社。');
    const owner = actor.id;
    if (url.pathname === '/api/yushe' && req.method === 'GET') {
      json(200, { connection: view(row(owner)) });
      return true;
    }
    if (url.pathname === '/api/yushe' && req.method === 'PUT') {
      json(200, { connection: save(owner, await readBody()) });
      return true;
    }
    if (url.pathname === '/api/yushe' && req.method === 'DELETE') {
      db.prepare('DELETE FROM yushe_connections WHERE owner=?').run(owner);
      json(200, { connection: view(null), cleared: true });
      return true;
    }
    if (url.pathname === '/api/yushe/health' && req.method === 'POST') {
      json(200, await probe(owner));
      return true;
    }
    if (url.pathname === '/api/yushe/memory' && req.method === 'GET') {
      json(200, await readMemory(owner, url.searchParams.get('query') || ''));
      return true;
    }
    if (url.pathname === '/api/yushe/diagnostics' && req.method === 'GET') {
      json(200, await remote(owner, '/control/diagnostics'));
      return true;
    }
    if (url.pathname === '/api/yushe/pet' && req.method === 'GET') {
      json(200, await remote(owner, '/control/pet'));
      return true;
    }
    if (url.pathname === '/api/yushe/chat' && req.method === 'POST') {
      const value = chatSchema.parse(await readBody());
      json(200, await chat(owner, value.text, value.confirm));
      return true;
    }
    if (url.pathname === '/api/yushe/sync' && req.method === 'POST') {
      const value = actionSchema.parse(await readBody());
      if (!value.confirm) throw fail(409, '暂停或恢复鱼社互通需要确认。');
      json(200, await sync(owner, value.action));
      return true;
    }
    if (url.pathname === '/api/yushe/qq/send' && req.method === 'POST') {
      const value = sendSchema.parse(await readBody());
      json(200, await sendQq(owner, value.text));
      return true;
    }
    throw fail(404, '鱼社接口不存在。');
  }
  return {
    handle,
    view: (owner) => view(row(owner)),
    health: probe,
    memory: readMemory,
    diagnostics: (owner) => remote(owner, '/control/diagnostics'),
    pet: (owner) => remote(owner, '/control/pet'),
    chat,
    sync,
    prepareSend,
    sendQq,
    close() {},
  };
}

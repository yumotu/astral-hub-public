import { createDemoPaChat } from './full-demo-pa-chat.ts';
import { createCaptureInbox } from '../../shared/capture-inbox.mjs';
import { captureDemoEntry } from './capture-inbox-fixture.ts';
import { createDemoExplore } from './full-demo-explore.ts';
import { createDemoModules } from './full-demo-modules.ts';
import { createDemoPi, type DemoMaterials } from './full-demo-pi.ts';
import { createDemoPersonal, demoBriefingId } from './full-demo-personal.ts';

export type DemoBody = Record<string, unknown>;
export const DEMO_USER = {
  id: '41cf9f23-2540-45ae-b8fd-07b91a899141',
  username: 'astral-demo',
  displayName: '演示访客',
  role: 'member',
  avatar: '',
  bio: '此账号的数据仅用于演示。',
  createdAt: '2026-01-01T00:00:00.000Z',
} as const;
const DEMO_TOKEN = 'astral-full-demo-in-memory-session-only';

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() { return values.size; },
    clear: () => values.clear(),
    getItem: (key) => values.get(String(key)) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => { values.delete(String(key)); },
    setItem: (key, value) => { values.set(String(key), String(value)); },
  };
}

function demoSession(origin: string) {
  return {
    server: origin,
    token: DEMO_TOKEN,
    user: DEMO_USER,
    remember: false,
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  };
}

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

function delay(ms: number, signal?: AbortSignal | null): Promise<void> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    }, ms);
    function abort() {
      clearTimeout(timer);
      reject(signal?.reason);
    }
    signal?.addEventListener('abort', abort, { once: true });
  });
}

export function createFullDemoRouter(origin = 'http://localhost', demoDelivery?: string | null, materials?: DemoMaterials) {
  // A single synthetic interruption per document. Never modify normal app
  // requests, background task reads, mail drafts or later retries.
  let firstDelivery = demoDelivery;
  const explore = createDemoExplore();
  const pi = createDemoPi(materials);
  const paChat = createDemoPaChat(demoDelivery);
  const modules = createDemoModules(DEMO_USER, pi.draftMail);
  const personal = createDemoPersonal(modules);
  const notices = [{
    id: 'ba1a79fd-c666-47b6-b4f7-6ae08ebfa686',
    target: { type: 'superagent-briefing', runId: demoBriefingId },
    title: '项目简报已就绪',
    body: '可以在 Personal Agent 查看今天的演示简报。',
    seq: 1,
    kind: 'assistant',
    createdAt: new Date().toISOString(),
    readAt: null as string | null,
  }];
  const notificationCursor = notices[0].seq;
  const inbox = () => ({
    notifications: notices, cursor: notificationCursor, unread: notices.filter(n => !n.readAt).length,
  });
  const homeStatus = {
    syncReady: true,
    aiRequests: 'server',
    aiConfigured: true,
    model: 'astral-demo',
    chatSync: true,
    accounts: true,
    piConfigured: true,
    version: '0.11.1',
  };

  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const { pathname: path } = url;
    const method = request.method;
    const signal = request.signal;
    signal.throwIfAborted();
    let body: DemoBody = {};
    if (!['GET', 'HEAD'].includes(method) && request.headers.get('Content-Type')?.includes('json')) {
      try {
        const parsed: unknown = await request.json();
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) body = parsed as DemoBody;
      } catch {
        return json({ error: '演示请求格式不正确。' }, 400);
      }
    }
    if (path === '/api/status') return json(homeStatus);
    if (path === '/api/health') return json({ ok: true, service: 'astral-hub', version: homeStatus.version });
    if (path === '/api/auth/me' || path === '/api/account/me') return json({ user: DEMO_USER });
    if (path === '/api/auth/login' || path === '/api/auth/register' || path === '/api/auth/bootstrap')
      return json(demoSession(origin), path === '/api/auth/login' ? 200 : 201);
    if (path === '/api/auth/logout') return json({ ok: true });
    if (path === '/api/sync') return json({ entries: Array.isArray(body.entries) ? body.entries : [] });
    if (path === '/api/app-functions/requests' && method === 'GET') return json({ requests: [] });
    if (path === '/api/plugins') return json({ plugins: [] });
    if (path === '/api/plugin-packages') return json({ packages: [] });
    if (path === '/api/notifications/status') return json({ scope: 'demo', publicKey: '', webPush: false, androidRemotePush: false, devices: [] });
    if (path === '/api/notifications') return json(inbox());
    if (path === '/api/notifications/updates') {
      await delay(1200, signal);
      return json({ notifications: notices.filter((notice) => notice.seq > Number(url.searchParams.get('after') ?? 0)), cursor: notificationCursor });
    }
    if (method === 'POST' && path === '/api/notifications/read-all') {
      const { through } = body;
      if (typeof through !== 'number' || !Number.isSafeInteger(through) || through < 0)
        return json({ error: '通知范围无效。' }, 400);
      let read = 0;
      for (const item of notices) {
        if (item.seq > through || item.readAt) continue;
        item.readAt = new Date().toISOString();
        read++;
      }
      return json({ read, ...inbox() });
    }
    const notice = path.match(/^\/api\/notifications\/([^/]+)(\/read)?$/);
    if (notice && method === (notice[2] ? 'POST' : 'GET')) {
      const notification = notices.find(n => n.id === notice[1]);
      if (!notification) return json({ error: '通知不存在。' }, 404);
      if (!notice[2]) return json({ notification });
      notification.readAt ??= new Date().toISOString();
      return json({ ok: true });
    }
    if (path === '/api/pi/submissions' && method === 'POST' &&
        typeof body.input === 'string' && body.input.trim() &&
        (firstDelivery === 'interrupted' || firstDelivery === 'lost-receipt')) {
      const scenario = firstDelivery;
      firstDelivery = null;
      if (scenario === 'interrupted')
        return json({ error: '演示模拟了首次投递中断。可以核对结果或按原编号重试。' }, 503);
      const receipt = await pi(path, method, body, url, signal);
      if (receipt && receipt.status !== 202) return receipt;
      return json({ error: '演示模拟了回执丢失。请等待对话同步。' }, 503);
    }
    const response = paChat(request, url, body)
      ?? explore(path, method, body, url, request.headers.get('Idempotency-Key'))
      ?? personal(path, method, body, url)
      ?? pi(path, method, body, url, signal)
      ?? modules(path, method, body, url);
    return response ?? json({ error: '此操作暂无演示数据。' }, 501);
  };
}

let installed = false;

export async function installFullDemoRuntime(): Promise<void> {
  if (installed) return;
  installed = true;
  // Keep the real site's session, credentials, appearance and cached preferences untouched.
  // Each demo document starts with new in-memory Storage instances.
  Object.defineProperties(window, {
    localStorage: { configurable: true, value: memoryStorage() },
    sessionStorage: { configurable: true, value: memoryStorage() },
    // The optional mail archive shares an IndexedDB database with normal sessions.
    indexedDB: { configurable: true, value: undefined },
  });
  sessionStorage.setItem('astral.account', JSON.stringify(demoSession(location.origin)));
  await createCaptureInbox(localStorage, location.origin, DEMO_USER.id).save(captureDemoEntry);
  const params = new URLSearchParams(location.search);
  const materials = params.get('preview') === 'materials'
    ? {room:crypto.randomUUID(), bookmark:crypto.randomUUID()} : undefined;
  if (materials) {
    const scope = encodeURIComponent(location.origin) + ':' + DEMO_USER.id;
    const owner = JSON.stringify([scope, DEMO_USER.id]);
    localStorage.setItem('astral.pa.conversation:' + scope, materials.room);
    localStorage.setItem('astral.pa.pins.v1:' + JSON.stringify([owner, materials.room]), JSON.stringify([materials.bookmark]));
  }
  const route = createFullDemoRouter(location.origin, params.get('demoDelivery'), materials);
  const fetchAsset = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const request = new Request(typeof input === 'string' ? new URL(input, location.href) : input, init);
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) return route(request);
    if (url.origin !== location.origin && !['blob:', 'data:'].includes(url.protocol))
      return json({ error: '静态演示不连接外部服务。' }, 403);
    return fetchAsset(request);
  };
}

export function resetFullDemo(): void {
  // Reloading the demo document also cancels the app's pending streams and long polls.
  window.location.reload();
}

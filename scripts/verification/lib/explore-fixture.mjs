import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'vite';
import { createApp } from '../../../server/index.mjs';

async function startVite(resources, { cacheDir, files, proxy, plugins }) {
  const vite = await createServer({
    root: 'web',
    configFile: false,
    envFile: false,
    cacheDir,
    server: { host: '127.0.0.1', port: 0, hmr: false, fs: { allow: [resolve(), files] }, proxy },
    plugins,
  });
  resources.defer(() => vite.close());
  await vite.listen();
  return new URL(vite.resolvedUrls.local[0]).origin;
}

export async function startExploreReader(resources, { tag, username, demo, aiConfig }) {
  const dataDir = await mkdtemp(join(tmpdir(), 'explore-' + tag + '-db-'));
  resources.defer(() => rm(dataDir, { recursive: true, force: true }));
  const adminToken = randomUUID();
  const app = await createApp({
    token: adminToken,
    dataDir,
    startBriefings: false,
    startFocusRadar: false,
    startInvestmentScheduler: false,
    notifications: { start: false },
    ...(aiConfig && { aiConfig }),
  });
  app.server.listen(0, '127.0.0.1');
  resources.defer(async () => {
    if (!app.server.listening) return;
    app.server.closeAllConnections();
    await new Promise((done) => app.server.close(done));
  });
  await once(app.server, 'listening');
  const local = 'http://127.0.0.1:' + app.server.address().port;
  const server = demo
    ? await startVite(resources, {
        files: dataDir,
        cacheDir: join(dataDir, 'vite-cache'),
        proxy: { '/api': local },
      })
    : local;
  async function api(path, body, token = owner.token) {
    const res = await fetch(local + '/api/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify(body),
    });
    assert.ok(res.ok, path + ' ' + res.status);
    return res.json();
  }
  const owner = await api(
    'auth/bootstrap',
    { username, password: randomUUID(), displayName: '合成读者甲', adminToken },
    adminToken,
  );
  return { api, owner, adminToken, local, server };
}

export async function startExploreHarness(resources, { target, source }) {
  const cacheDir = await mkdtemp(join(tmpdir(), 'explore-' + target + '-vite-'));
  resources.defer(() => rm(cacheDir, { recursive: true, force: true }));
  const script = '/src/' + target + '-harness.tsx';
  const entry = resolve('web' + script);
  const origin = await startVite(resources, {
    cacheDir,
    files: cacheDir,
    plugins: [{
      name: 'synthetic-explore-entry',
      resolveId(id) {
        if (id === script) return entry;
      },
      load(id) {
        if (id === entry) return source;
      },
    }],
  });
  const document = '<!doctype html><html lang="zh" data-theme="light"><meta name="viewport" content="width=device-width, initial-scale=1"><body><main></main><script type="module" src="' + script + '"></script></body></html>';
  return { origin, document };
}

export function exploreHarnessCards() {
  return ['潮汐笔记', '第二张卡片'].map((title, index) => ({
    id: randomUUID(),
    title,
    relation: 'root',
    parentId: null,
    sourceConversationId: null,
    sourceMessageId: null,
    anchor: null,
    importText: '合成观测材料 ' + (index + 1),
    messages: [],
    createdAt: '2026-12-01',
    updatedAt: '2026-12-01',
  }));
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../server/index.mjs';

const adminToken = 'yushe-account-test-admin-token-12345678901234567890';
const password = 'Yushe-Test-Password-7731!';

test('yushe configuration and data are isolated per account and secrets stay encrypted', async (t) => {
  const dir = await mkdtemp(join('/tmp', 'astral-yushe-'));
  const app = await createApp({ token: adminToken, dataDir: dir, notifications: { start: false } });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}/api`;
  async function request(path, token, method = 'GET', payload) {
    const response = await fetch(base + path, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(payload ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(payload ? { body: JSON.stringify(payload) } : {}),
    });
    return { status: response.status, body: await response.json() };
  }
  t.after(async () => {
    await new Promise((resolve) => app.server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });
  const owner = await request('/auth/bootstrap', adminToken, 'POST', {
    username: 'yushe-owner',
    displayName: '鱼社主人',
    password,
    adminToken,
  });
  assert.equal(owner.status, 201);
  const invite = await request('/auth/invitations', owner.body.token, 'POST', {});
  const member = await request('/auth/register', '', 'POST', {
    username: 'yushe-member',
    displayName: '鱼社成员',
    password,
    invite: invite.body.code,
  });
  assert.equal(member.status, 201);
  assert.equal((await request('/yushe', member.body.token)).body.connection.configured, false);
  const saved = await request('/yushe', owner.body.token, 'PUT', {
    mode: 'demo',
    label: '大肥鱼演示',
    bridgeToken: 'must-not-leak',
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.connection.mode, 'demo');
  assert.equal('bridgeToken' in saved.body.connection, false);
  assert.equal('secret' in saved.body.connection, false);
  assert.equal((await request('/yushe', member.body.token)).body.connection.configured, false);
  const health = await request('/yushe/health', owner.body.token, 'POST', {});
  assert.equal(health.status, 200);
  assert.equal(health.body.connection.state, 'connected');
  assert.equal((await request('/yushe/memory', owner.body.token)).body.source, 'demo');
  assert.equal((await request('/yushe/diagnostics', owner.body.token)).body.source, 'demo');
  assert.equal((await request('/yushe/pet', owner.body.token)).body.petIds[0], 'whale-girl');
  assert.equal((await request('/yushe/qq/send', owner.body.token, 'POST', { text: '未确认' })).status, 400);
  assert.equal((await request('/yushe/qq/send', owner.body.token, 'POST', { text: '已确认', confirm: true })).status, 200);
  const stored = app.store.db.prepare('SELECT secret FROM yushe_connections WHERE owner=?').get(owner.body.user.id);
  assert.ok(stored.secret);
  assert.equal(stored.secret.includes('must-not-leak'), false);
  assert.equal((await request('/yushe', owner.body.token, 'DELETE')).body.cleared, true);
  assert.equal((await request('/yushe', owner.body.token)).body.connection.configured, false);
});

test('yushe bridge health authenticates, decodes streamed JSON, and recovers after a body error', async (t) => {
  const dir = await mkdtemp(join('/tmp', 'astral-yushe-fetch-'));
  const calls = [];
  const app = await createApp({
    token: adminToken,
    dataDir: dir,
    notifications: { start: false },
    yushe: {
      fetch: async (url, init) => {
        calls.push({ url: String(url), authorization: init.headers.authorization });
        const bytes = new TextEncoder().encode('{"label":"鱼社","ok":true,"relay":{"relayEnabled":true}}');
        return new Response(new ReadableStream({
          start(controller) { controller.enqueue(bytes.subarray(0, 11)); },
          pull(controller) {
            if (calls.length === 2) controller.error(new Error('synthetic bridge body failure'));
            else {
              controller.enqueue(bytes.subarray(11));
              controller.close();
            }
          },
        }));
      },
    },
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}/api`;
  async function request(path, token, method = 'GET', payload) {
    const response = await fetch(base + path, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(payload ? { 'Content-Type': 'application/json' } : {}) },
      ...(payload ? { body: JSON.stringify(payload) } : {}),
    });
    return { status: response.status, body: await response.json() };
  }
  t.after(async () => {
    await new Promise((resolve) => app.server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });
  const owner = await request('/auth/bootstrap', adminToken, 'POST', {
    username: 'yushe-fetch-owner', displayName: 'Bridge Owner', password, adminToken,
  });
  await request('/yushe', owner.body.token, 'PUT', {
    mode: 'bridge', endpoint: 'http://127.0.0.1:7790', bridgeToken: 'account-token', label: '本地鱼社',
  });
  const result = await request('/yushe/health', owner.body.token, 'POST', {});
  assert.equal(result.status, 200);
  assert.equal(result.body.connection.state, 'connected');
  assert.deepEqual(result.body.health, { label: '鱼社', ok: true, relay: { relayEnabled: true } });
  assert.equal(calls[0].url, 'http://127.0.0.1:7790/health');
  assert.equal(calls[0].authorization, 'Bearer account-token');

  const failed = await request('/yushe/health', owner.body.token, 'POST', {});
  assert.equal(failed.status, 502);
  assert.equal(failed.body.error, '鱼社桥接暂时不可用，请检查桥接服务和网络。');
  assert.equal((await request('/yushe', owner.body.token)).body.connection.state, 'error');

  const recovered = await request('/yushe/health', owner.body.token, 'POST', {});
  assert.equal(recovered.status, 200);
  assert.equal(recovered.body.connection.state, 'connected');
  assert.deepEqual(recovered.body.health, result.body.health);
});

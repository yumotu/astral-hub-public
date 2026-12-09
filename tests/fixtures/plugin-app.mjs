import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../../server/index.mjs';
import { makeZip } from './plugin-zip.mjs';

export const token = 'test-device-token-123456789012345678901234567890';
export const pluginPrefix = '/plugin-packages';
export const password = 'Only-Test-Password-7731!';

// A real app on a temporary data directory with an administrator (owner) and a
// member account. The clock only moves when a test advances it.
export async function pluginApp(t, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'astral-plugin-app-'));
  let clock = 1_700_000_000_000;
  let app;
  const apps = [];
  async function open() {
    app = await createApp({ token, dataDir: dir, now: () => clock, ...options });
    apps.push(app);
    await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  }
  await open();
  t.after(async () => {
    for (const item of apps) await new Promise((resolve) => item.server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });
  const base = () => `http://127.0.0.1:${app.server.address().port}`;
  async function raw(pathname, { method = 'GET', headers = {}, body } = {}) {
    const response = await fetch(base() + pathname, {
      method,
      headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, headers: response.headers, text: await response.text() };
  }
  async function request(path, data, authorization = `Bearer ${token}`, method = data ? 'POST' : 'GET') {
    const response = await raw('/api' + path, {
      method,
      headers: authorization ? { Authorization: authorization } : {},
      ...(data === undefined ? {} : { body: data }),
    });
    return { status: response.status, body: JSON.parse(response.text) };
  }
  const owner = (
    await request('/auth/bootstrap', {
      username: 'owner',
      displayName: '管理员',
      password,
      adminToken: token,
    })
  ).body;
  const invite = (await request('/auth/invitations', {}, owner.token)).body;
  const member = (
    await request('/auth/register', {
      username: 'member',
      displayName: '成员',
      password,
      invite: invite.code,
    })
  ).body;
  return {
    request,
    raw,
    base,
    owner,
    member,
    dir,
    get store() {
      return app.store;
    },
    advance: (ms) => {
      clock += ms;
    },
    reopen: async () => {
      await new Promise((resolve) => app.server.close(resolve));
      apps.pop();
      await open();
    },
    upload: (files, authorization = owner.token) =>
      request(
        `${pluginPrefix}/imports`,
        { name: 'plugin.astral-plugin', data: Buffer.from(makeZip(files)).toString('base64') },
        authorization,
      ),
    confirm: (id, authorization = owner.token) =>
      request(`${pluginPrefix}/imports/${id}/confirm`, {}, authorization),
    change: (id, data, authorization = owner.token, method = 'PATCH') =>
      request(`${pluginPrefix}/${id}`, data, authorization, method),
    list: (authorization = owner.token) => request(pluginPrefix, undefined, authorization),
  };
}

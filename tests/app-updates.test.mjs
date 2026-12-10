import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm, mkdir, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { Agent, request } from 'node:http';
import { duplexPair } from 'node:stream';
import { updateManifestSchema, newerVersion } from '../shared/app-updates.mjs';
import { downloadableRelease } from '../shared/app-downloads.mjs';
import { createApp } from '../server/index.mjs';
import { publishUpdates } from '../scripts/publish-updates.mjs';
test('version comparison and update manifests reject mismatched versions, platforms and filenames', () => {
  assert.equal(newerVersion('0.7.27', '0.7.9'), true);
  assert.equal(newerVersion('0.7.27', '0.7.27'), false);
  assert.equal(newerVersion('bad', '0.7.27'), false);
  const data = {
    version: '1.0.0',
    commit: 'a'.repeat(40),
    generatedAt: new Date().toISOString(),
    assets: [
      {
        platform: 'win-x64',
        name: 'Astral-Hub-1.0.0-win-x64.exe',
        bytes: 4,
        sha256: 'f'.repeat(64),
      },
    ],
  };
  assert.deepEqual(updateManifestSchema.parse(data), { ...data, notes: '' });
  assert.equal(updateManifestSchema.safeParse({ ...data, version: '2.0.0' }).success, false);
  assert.equal(
    updateManifestSchema.safeParse({ ...data, assets: [data.assets[0], data.assets[0]] }).success,
    false,
  );
  const override = {
    ...data.assets[0],
    version: '1.1.0',
    commit: 'b'.repeat(40),
    name: 'Astral-Hub-1.1.0-win-x64.exe',
  };
  assert.equal(updateManifestSchema.safeParse({ ...data, assets: [override] }).success, true);
  for (const invalid of [
    { version: '1.1.0-beta' },
    { name: data.assets[0].name },
    { commit: 'B'.repeat(40) },
    { platform: 'android' },
  ])
    assert.equal(
      updateManifestSchema.safeParse({ ...data, assets: [{ ...override, ...invalid }] }).success,
      false,
    );
});
test('private update service requires login, issues limited download tickets and verifies content and ranges', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'astral-updates-api-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const from = join(dir, 'publish'),
    root = join(dir, 'updates');
  await mkdir(from);
  let lines = '';
  for (const suffix of ['mac-arm64.dmg', 'mac-x64.dmg', 'win-x64.exe', 'android-debug.apk']) {
    const name = 'Astral-Hub-1.0.0-' + suffix,
      bytes = Buffer.from('fixture ' + suffix);
    await writeFile(join(from, name), bytes);
    lines += createHash('sha256').update(bytes).digest('hex') + '  ' + name + '\n';
  }
  await writeFile(join(from, 'SHA256SUMS.txt'), lines);
  await writeFile(
    join(from, 'build-info.json'),
    JSON.stringify({
      version: '1.0.0',
      commit: 'a'.repeat(40),
      verifiedJobs: ['web-and-tests', 'desktop-macOS', 'desktop-Windows', 'android'],
    }),
  );
  await assert.rejects(publishUpdates(from, root), /全部原生 CI/);
  const verified = JSON.parse(await readFile(join(from, 'build-info.json'), 'utf8'));
  verified.releaseName = '1.0.0.r1';
  verified.verifiedJobs.push('pi-runtime');
  await writeFile(join(from, 'build-info.json'), JSON.stringify(verified));
  await assert.rejects(publishUpdates(from, root), /全部原生 CI/);
  verified.verifiedJobs.push(
    'computer-runtime-linux',
    'computer-runtime-macOS',
    'computer-runtime-Windows',
  );
  await writeFile(join(from, 'build-info.json'), JSON.stringify(verified));
  await assert.rejects(publishUpdates(from, root), /全部原生 CI/);
  verified.verifiedJobs.push('source-audit', 'android-sign');
  await writeFile(join(from, 'build-info.json'), JSON.stringify(verified));
  await assert.rejects(publishUpdates(from, root), /Android release signature provenance/);
  verified.androidVerification = {
    version: verified.version,
    commit: verified.commit,
    integrity: true,
    certificateSha256: 'b'.repeat(64),
    schemes: ['v2', 'v3'],
    apkSha256: createHash('sha256')
      .update(await readFile(join(from, 'Astral-Hub-1.0.0-android-debug.apk')))
      .digest('hex'),
  };
  await writeFile(join(from, 'build-info.json'), JSON.stringify(verified));
  await publishUpdates(from, root);
  const published = updateManifestSchema.parse(
    JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8')),
  );
  assert.equal(published.version, '1.0.0');
  assert.match(published.notes, /^1\.0\.0\.r1（安装版本 1\.0\.0）。/);
  const app = await createApp({
    dataDir: join(dir, 'data'),
    updatesDir: root,
    token: 'update-test-token-12345678901234567890',
  });
  // Run real HTTP parsing, routing and streaming without opening a listening socket.
  const agent = new Agent();
  agent.createConnection = () => {
    const [client, peer] = duplexPair();
    peer.remoteAddress = '127.0.0.1';
    app.server.emit('connection', peer);
    return client;
  };
  t.after(async () => {
    agent.destroy();
    await new Promise((r) => app.server.close(r));
  });
  function fetch(url, { method = 'GET', headers, body } = {}) {
    return new Promise((resolve, reject) => {
      const req = request(url, { agent, method, headers }, async (response) => {
        try {
          const chunks = [];
          for await (const chunk of response) chunks.push(chunk);
          resolve(
            new Response(Buffer.concat(chunks), {
              status: response.statusCode,
              headers: response.headers,
            }),
          );
        } catch (error) {
          reject(error);
        }
      });
      req.on('error', reject);
      req.end(body);
    });
  }
  const base = 'http://127.0.0.1/api';
  assert.equal((await fetch(base + '/updates')).status, 401);
  const login = await fetch(base + '/auth/bootstrap', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: 'update-owner',
      displayName: 'Update test',
      password: 'only-for-update-tests!',
      adminToken: 'update-test-token-12345678901234567890',
    }),
  });
  const token = (await login.json()).token;
  assert.ok(token);
  const auth = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
  const getRelease = async (query = '', userAgent) => {
    const response = await fetch(base + '/updates' + query, {
      headers: { ...auth, ...(userAgent ? { 'User-Agent': userAgent } : {}) },
    });
    assert.equal(response.status, 200);
    return (await response.json()).release;
  };
  const requestTicket = (version, platform) =>
    fetch(base + '/updates/ticket', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ version, platform }),
    });
  assert.deepEqual(await getRelease(), published);
  const [mac] = published.assets;
  assert.deepEqual(await getRelease('?platform=mac-arm64'), { ...published, assets: [mac] });
  for (const query of ['?platform=linux', '?platform=', '?platform=all&platform=mac-arm64'])
    assert.equal((await fetch(base + '/updates' + query, { headers: auth })).status, 400);
  const ticket = await requestTicket('1.0.0', 'mac-arm64');
  assert.equal(ticket.status, 200);
  const value = await ticket.json();
  assert.ok(!JSON.stringify(value).includes(token));
  const response = await fetch(base.replace(/\/api$/, '') + value.path, {
    headers: { Range: 'bytes=2-6' },
  });
  assert.equal(response.status, 206);
  assert.equal(await response.text(), 'xture');
  const android = {
    platform: 'android',
    version: '1.1.0',
    commit: 'b'.repeat(40),
    name: 'Astral-Hub-1.1.0-android-debug.apk',
    bytes: 15,
    sha256: createHash('sha256').update('updated android').digest('hex'),
  };
  const mixed = {
    ...published,
    version: android.version,
    commit: android.commit,
    notes: 'Android only',
    assets: [
      ...published.assets.slice(0, 3).map((item) => ({
        ...item,
        version: published.version,
        commit: published.commit,
      })),
      android,
    ],
  };
  const manifestPath = join(root, 'manifest.json');
  const apk = join(root, android.version, android.name);
  await mkdir(join(root, android.version));
  await writeFile(apk, 'updated android');
  await writeFile(manifestPath, JSON.stringify(mixed));
  assert.deepEqual(await getRelease('?platform=all'), mixed);
  const legacyAndroid = {
    version: android.version,
    commit: android.commit,
    generatedAt: mixed.generatedAt,
    notes: mixed.notes,
    assets: [
      {
        platform: android.platform,
        name: android.name,
        bytes: android.bytes,
        sha256: android.sha256,
      },
    ],
  };
  assert.deepEqual(await getRelease('', 'Mozilla/5.0 (Linux; Android 16; wv)'), legacyAndroid);
  assert.deepEqual(await getRelease(), legacyAndroid);
  const retainedLegacy = {
    version: published.version,
    commit: published.commit,
    generatedAt: mixed.generatedAt,
    notes: '',
  };
  assert.deepEqual(await getRelease('', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'), {
    ...retainedLegacy,
    assets: published.assets.slice(0, 2),
  });
  assert.deepEqual(await getRelease('', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'), {
    ...retainedLegacy,
    assets: [published.assets[2]],
  });
  assert.deepEqual(await getRelease('?platform=android'), {
    ...mixed,
    version: android.version,
    commit: android.commit,
    assets: [android],
  });
  assert.deepEqual(await getRelease('?platform=mac-arm64'), {
    ...mixed,
    version: published.version,
    commit: published.commit,
    assets: [mixed.assets[0]],
  });
  assert.equal((await requestTicket('1.0.0', 'android')).status, 404);
  assert.equal((await requestTicket('1.1.0', 'mac-arm64')).status, 404);
  assert.equal((await requestTicket('bad', 'android')).status, 400);
  assert.equal((await requestTicket('1.1.0', 'linux')).status, 400);
  assert.equal((await requestTicket('1.0.0', 'mac-arm64')).status, 200);
  const androidTicket = await requestTicket(android.version, 'android');
  assert.equal(androidTicket.status, 200);
  const { path, asset } = await androidTicket.json();
  assert.deepEqual(asset, android);
  const url = base.replace(/\/api$/, '') + path;
  const range = await fetch(url, { headers: { Range: 'bytes=8-14' } });
  assert.equal(range.status, 206);
  assert.equal(range.headers.get('Content-Range'), 'bytes 8-14/15');
  assert.equal(await range.text(), 'android');
  const complete = await fetch(url);
  assert.equal(complete.status, 200);
  assert.equal(
    createHash('sha256')
      .update(Buffer.from(await complete.arrayBuffer()))
      .digest('hex'),
    android.sha256,
  );
  await writeFile(apk, Buffer.alloc(android.bytes));
  await utimes(apk, 0, 0);
  assert.equal((await requestTicket(android.version, 'android')).status, 409);
  assert.equal((await fetch(url)).status, 409);
  await writeFile(join(root, '1.0.0', value.asset.name), 'corrupt');
  assert.equal((await requestTicket('1.0.0', 'mac-arm64')).status, 409);
  const appleSilicon = {
    ...mixed.assets[0],
    version: android.version,
    commit: android.commit,
    name: 'Astral-Hub-1.1.0-mac-arm64.dmg',
  };
  await writeFile(
    manifestPath,
    JSON.stringify({ ...mixed, assets: [appleSilicon, ...mixed.assets.slice(1)] }),
  );
  assert.equal(await getRelease('', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'), null);
  assert.equal((await getRelease('?platform=mac-arm64')).version, '1.1.0');
  assert.equal((await getRelease('?platform=mac-x64')).version, '1.0.0');
  await writeFile(manifestPath, JSON.stringify({ ...mixed, assets: [android] }));
  assert.equal(await getRelease('?platform=mac-x64'), null);
  assert.equal((await requestTicket('1.0.0', 'mac-x64')).status, 404);
});

test('web can download the current client release while installed clients offer only newer updates', () => {
  assert.equal(downloadableRelease(null, '0.8.9', false), false);
  assert.equal(downloadableRelease({ version: '0.8.9' }, '0.8.9', false), true);
  assert.equal(downloadableRelease({ version: '0.8.8' }, '0.8.9', false), true);
  assert.equal(downloadableRelease({ version: '0.8.9' }, '0.8.9', true), false);
  assert.equal(downloadableRelease({ version: '0.8.8' }, '0.8.9', true), false);
  assert.equal(downloadableRelease({ version: '0.8.10' }, '0.8.9', true), true);
  const mixed = {
    version: '0.11.0',
    assets: [{ platform: 'android' }, { platform: 'mac-x64', version: '0.10.0' }],
  };
  assert.equal(downloadableRelease(mixed, '0.10.0', true, 'android'), true);
  assert.equal(downloadableRelease(mixed, '0.10.0', true, 'mac-x64'), false);
  assert.equal(downloadableRelease(mixed, '0.10.0', false, 'mac-x64'), true);
  assert.equal(downloadableRelease(mixed, '0.10.0', false, 'win-x64'), false);
});

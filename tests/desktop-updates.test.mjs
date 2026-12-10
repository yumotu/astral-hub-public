import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import updates from '../desktop/updates.cjs';

const official = 'https://github.com/yumotu/astral-hub-public/releases';

function fixture(platform = 'darwin', arch = 'arm64') {
  const handlers = new Map();
  const opened = [];
  const trustedEvent = {};
  updates.registerDesktopUpdates(
    { handle: (channel, fn) => handlers.set(channel, fn) },
    {
      trusted: (event) => event === trustedEvent,
      openExternal: async (url) => opened.push(url),
      platform,
      arch,
    },
  );
  return { handlers, opened, trustedEvent };
}

test('native IPC offers only platform and the fixed official release page', async () => {
  const { handlers, opened, trustedEvent } = fixture();
  assert.deepEqual([...handlers.keys()].sort(), [
    'astral:updates:platform',
    'astral:updates:releases',
  ]);
  assert.deepEqual(opened, []);
  const releases = handlers.get('astral:updates:releases');
  await assert.rejects(releases({}));
  await assert.rejects(releases(trustedEvent, { name: 'synthetic', sha256: 'a'.repeat(64) }));
  assert.deepEqual(opened, []);
  await releases(trustedEvent);
  assert.deepEqual(opened, [official]);
});

test('desktop reports only supported native platform and architecture pairs', () => {
  for (const [platform, arch, expected] of [
    ['darwin', 'arm64', 'mac-arm64'],
    ['darwin', 'x64', 'mac-x64'],
    ['win32', 'x64', 'win-x64'],
    ['win32', 'arm64', null],
    ['linux', 'x64', null],
  ]) {
    const { handlers, trustedEvent } = fixture(platform, arch);
    const read = handlers.get('astral:updates:platform');
    assert.equal(read(trustedEvent), expected);
    assert.equal(read({}), null);
  }
});

test('the actual preload exposes no update payload or installer controls', async () => {
  let bridge;
  const calls = [];
  const electron = {
    contextBridge: {
      exposeInMainWorld: (_name, value) => {
        bridge = value;
      },
    },
    ipcRenderer: { invoke: async (...args) => calls.push(args) },
  };
  runInNewContext(readFileSync(new URL('../desktop/preload.cjs', import.meta.url), 'utf8'), {
    require: (name) => {
      assert.equal(name, 'electron');
      return electron;
    },
  });
  assert.deepEqual(Object.keys(bridge.updates).sort(), ['openReleases', 'platform']);
  await bridge.updates.openReleases('ignored fixture value');
  assert.deepEqual(calls, [['astral:updates:releases']]);
});

test('main startup registers no legacy update IPC handlers', async () => {
  const handlers = new Map();
  const electron = {
    ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
    app: { on() {}, setAppUserModelId() {}, whenReady: () => new Promise(() => {}) },
    protocol: { registerSchemesAsPrivileged() {} },
  };
  const mainFile = new URL('../desktop/main.cjs', import.meta.url);
  const load = createRequire(mainFile);
  runInNewContext(readFileSync(mainFile, 'utf8'), {
    require: (name) => (name === 'electron' ? electron : load(name)),
    process: { platform: 'win32', arch: 'x64' },
  });
  assert.deepEqual([...handlers.keys()].filter((key) => key.startsWith('astral:updates:')).sort(), [
    'astral:updates:platform',
    'astral:updates:releases',
  ]);
  await assert.rejects(handlers.get('astral:updates:releases')({ sender: {}, senderFrame: {} }));
});

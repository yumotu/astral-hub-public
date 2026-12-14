import nodeTest from 'node:test';
import assert from 'node:assert/strict';
import { ChildProcess, execFile as execFileAsync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { z } from 'zod';
import appPackage from '../package.json' with { type: 'json' };
import { createAppFunctions } from '../server/app-functions.mjs';
import { preparePluginPackage, writePluginTree } from '../server/plugin-package-files.mjs';
import { createPluginRunner } from '../server/plugin-runner.mjs';
import { createPluginRuntime } from '../server/plugin-runtime.mjs';
import { makeZip } from './fixtures/plugin-zip.mjs';

// Each test bounds its own waiting. The timeout turns an assumption that does
// not hold on a loaded machine into a failure instead of an endless wait.
const test = (name, run) => nodeTest(name, { timeout: 60000 }, run);

const execFile = promisify(execFileAsync);
const object = (properties, required) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});
const text = { type: 'string', minLength: 1, maxLength: 20 };
const fn = (id, extra = {}) => ({
  id,
  description: '功能 ' + id,
  expose: ['assistant'],
  input: object({}),
  ...extra,
});
const manifestOf = (functions, permissions) => ({
  manifestVersion: 1,
  id: 'runner-test',
  name: '运行测试',
  version: '1.0.0',
  description: '用于运行器测试的插件。',
  author: { name: 'Tester' },
  entry: 'index.mjs',
  permissions,
  functions,
});
const probeCode = (canary) => `
import { readFile } from 'node:fs/promises';
const attempt = async (out, name, run) => {
  try {
    await run();
    out[name] = 'allowed';
  } catch (error) {
    out[name] = error.cause?.code ?? error.code ?? error.name;
  }
};
export async function activate(ctx) {
  ctx.log.info('activated');
}
export const functions = {
  probe: {
    async execute(input, ctx) {
      const out = {
        environment: Object.keys(process.env).sort(),
        token: process.env.APP_TOKEN ?? null,
      };
      await attempt(out, 'readOutside', () => readFile(${JSON.stringify(canary)}, 'utf8'));
      await attempt(out, 'childProcess', () =>
        import('node:child_process').then((m) => m.execFileSync(process.execPath, ['--version'])),
      );
      await attempt(out, 'workerThreads', () =>
        import('node:worker_threads').then((m) => new m.Worker('1', { eval: true })),
      );
      await attempt(out, 'networkDenied', () => fetch('https://evil.example/'));
      await attempt(out, 'networkAllowed', () => fetch('https://api.allowed.example/'));
      await attempt(out, 'networkLocal', () =>
        import('node:net').then(
          (net) =>
            new Promise((resolve, reject) => {
              const socket = net.connect({ host: '127.0.0.1', port: 8787 });
              socket.on('error', reject);
              socket.on('connect', resolve);
            }),
        ),
      );
      out.host = await ctx.functions.invoke('example.read', {});
      out.ai = await ctx.ai.complete({ prompt: '总结', input: '资料' });
      await ctx.storage.set('note', { text: 'hi' });
      out.stored = await ctx.storage.get('note');
      ctx.log.warn('probe finished');
      return out;
    },
  },
};
`;
const echoCode = `
export const functions = {
  echo: {
    async execute(input, ctx) {
      return { text: input.text, account: ctx.account.id, origin: ctx.call.origin, callId: ctx.call.id };
    },
  },
  wait: {
    async execute(input, ctx) {
      await new Promise((resolve) => ctx.signal.addEventListener('abort', () => resolve(), { once: true }));
      return { cancelled: true };
    },
  },
  crash: {
    async execute() {
      process.exit(7);
    },
  },
  huge: {
    async execute() {
      return { text: 'x'.repeat(300000) };
    },
  },
  send: {
    async prepare(input) {
      return { title: '发送：' + input.text, text: '将发送 ' + input.text, private: { text: input.text } };
    },
    async commit(data) {
      return { sent: data.text };
    },
  },
};
`;
const allFunctions = [
  fn('echo', { expose: ['assistant', 'page'], input: object({ text }, ['text']) }),
  fn('wait', { timeoutSeconds: 30 }),
  fn('crash'),
  fn('huge'),
  fn('send', { confirmation: 'required', input: object({ text }, ['text']) }),
];
const context = (owner, origin = 'pi') => ({
  owner,
  origin,
  task: 'task',
  conversation: 'chat',
  isActive: () => true,
});

async function fixture(t, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'astral-plugin-runner-'));
  const canary = join(dir, 'canary.txt');
  await writeFile(canary, 'secret');
  const db = new DatabaseSync(':memory:');
  const engine = createAppFunctions(db, {
    token: 'test-plugin-runner-key-'.repeat(2),
    profile: (id) => ({ id, space: 'space-' + id }),
    isActive: () => true,
    now: Date.now,
    body: async (req) => req.input,
  });
  engine.register({
    name: 'example.read',
    description: 'Read the calling account',
    schema: z.object({}).strict(),
    execute: async (ctx) => ({ owner: ctx.owner }),
  });
  engine.register({
    name: 'example.confirm',
    description: 'Send with confirmation',
    schema: z.object({}).strict(),
    prepare: async () => ({ preview: { title: '发送' }, private: {} }),
    commit: async () => ({ sent: true }),
  });
  const aiCalls = [];
  const runner = createPluginRunner({
    db,
    engine,
    canary,
    idleMs: 400,
    ai: async (args) => {
      aiCalls.push(args);
      return { output: '模型输出', model: 'test-model' };
    },
    ...options,
  });
  t.after(async () => {
    runner.close();
    db.close();
    await rm(dir, { recursive: true, force: true });
  });
  async function install(functions, permissions, source, patch = {}) {
    const manifest = manifestOf(functions, permissions);
    const prepared = preparePluginPackage(
      makeZip([
        { name: 'manifest.json', data: JSON.stringify({ ...manifest, ...patch }) },
        { name: 'index.mjs', data: source },
      ]),
      { hostVersion: '0.10.0' },
    );
    const pkg = {
      id: prepared.manifest.id,
      version: prepared.manifest.version,
      dir: join(dir, prepared.manifest.id + '-' + randomUUID()),
      manifest: prepared.manifest,
      integrity: prepared.integrity,
    };
    await writePluginTree(pkg.dir, prepared.files);
    return pkg;
  }
  const fnOf = (pkg, id) => pkg.manifest.functions.find((item) => item.id === id);
  return { runner, engine, db, aiCalls, install, fnOf, canary, dir };
}

const waitFor = async (check) => {
  for (let i = 0; i < 250 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 20));
};

test('plugin code runs in a restricted child process and reaches the service only through the host API', async (t) => {
  const f = await fixture(t);
  const pkg = await f.install(
    [fn('probe')],
    { ai: { calls: 2 }, functions: ['example.read'], storage: true, network: ['api.allowed.example'] },
    probeCode(f.canary),
  );
  const out = await f.runner.invoke(pkg, f.fnOf(pkg, 'probe'), 'execute', {}, context('alice'), randomUUID());
  assert.equal(out.token, null);
  assert.equal(out.environment.includes('APP_TOKEN'), false);
  assert.equal(out.environment.includes('ASTRAL_PLUGIN_NETWORK'), true);
  assert.equal(out.readOutside, 'ERR_ACCESS_DENIED');
  assert.equal(out.childProcess, 'ERR_ACCESS_DENIED');
  assert.equal(out.workerThreads, 'ERR_ACCESS_DENIED');
  assert.equal(out.networkDenied, 'ERR_PLUGIN_NETWORK');
  assert.equal(out.networkLocal, 'ERR_PLUGIN_NETWORK');
  assert.notEqual(out.networkAllowed, 'ERR_PLUGIN_NETWORK');
  assert.deepEqual(out.host, { owner: 'alice' });
  assert.deepEqual(out.ai, { output: '模型输出', model: 'test-model' });
  assert.deepEqual(out.stored, { text: 'hi' });
  assert.equal(f.aiCalls[0].owner, 'alice');
  assert.equal(f.aiCalls[0].source, 'plugin:runner-test');
  const status = f.runner.status(pkg.id);
  assert.equal(status.state, 'ready');
  assert.equal(typeof status.pid, 'number');
  assert.equal(status.error, null);
  assert.equal(status.log.some((line) => line.message === 'probe finished'), true);
});

test('every host API call is checked against the manifest permissions and bounded', async (t) => {
  const f = await fixture(t);
  const source = `
  const attempt = async (out, name, run) => {
    try {
      await run();
      out[name] = 'allowed';
    } catch (error) {
      out[name] = error.status ?? error.message;
    }
  };
  export const functions = {
    probe: {
      async execute(input, ctx) {
        const out = {};
        await attempt(out, 'undeclaredFunction', () => ctx.functions.invoke('example.send', {}));
        await attempt(out, 'confirmFunction', () => ctx.functions.invoke('example.confirm', {}));
        const ai = ctx.ai;
        await attempt(out, 'firstModelCall', () => ai.complete({ prompt: '第一次' }));
        await attempt(out, 'secondModelCall', () => ai.complete({ prompt: '第二次' }));
        await attempt(out, 'thirdModelCall', () => ai.complete({ prompt: '第三次' }));
        await attempt(out, 'badKey', () => ctx.storage.set('bad key!', 1));
        await attempt(out, 'badPrompt', () => ctx.ai.complete({ prompt: '' }));
        return out;
      },
    },
  };
  `;
  const pkg = await f.install(
    [fn('probe')],
    { ai: { calls: 2 }, functions: ['example.read', 'example.confirm'], storage: true },
    source,
  );
  const out = await f.runner.invoke(pkg, f.fnOf(pkg, 'probe'), 'execute', {}, context('alice'));
  assert.deepEqual(out, {
    undeclaredFunction: 403,
    confirmFunction: 409,
    firstModelCall: 'allowed',
    secondModelCall: 'allowed',
    thirdModelCall: 429,
    badKey: 400,
    badPrompt: 400,
  });
  assert.deepEqual(
    f.db
      .prepare("SELECT state FROM app_function_calls WHERE name='example.confirm'")
      .all()
      .map((row) => row.state),
    ['denied'],
  );
  const denied = await f.install(
    [fn('probe')],
    { functions: ['example.read'] },
    `export const functions = { probe: { async execute(input, ctx) { const api = ctx.ai; await api.complete({ prompt: 'x' }); return {}; } } };`,
  );
  await assert.rejects(
    f.runner.invoke(denied, f.fnOf(denied, 'probe'), 'execute', {}, context('alice')),
    (error) => error.status === 403 && /没有声明调用模型的权限/.test(error.message),
  );
  await assert.rejects(
    f.runner.invoke(pkg, f.fnOf(pkg, 'probe'), 'execute', { big: 'x'.repeat(70000) }, context('alice')),
    (error) => error.status === 413,
  );
});

test('plugin storage is isolated by plugin and account and bounded', async (t) => {
  const f = await fixture(t);
  const source = `
  export const functions = {
    probe: {
      async execute(input, ctx) {
        await ctx.storage.set('k', ctx.account.id);
        if (input.other) await ctx.storage.set('other', 1);
        const out = { mine: await ctx.storage.get('k'), other: await ctx.storage.get('other'), keys: await ctx.storage.list() };
        if (input.fill) {
          let status = 'filled';
          try {
            for (let i = 0; i < 25; i++) await ctx.storage.set('fill-' + input.round + '-' + i, 'x'.repeat(60000));
          } catch (error) {
            status = error.status;
          }
          out.fill = status;
        }
        return out;
      },
    },
  };
  `;
  const pkg = await f.install(
    [
      fn('probe', {
        input: object(
          { other: { type: 'boolean' }, fill: { type: 'boolean' }, round: { type: 'integer', minimum: 0, maximum: 9 } },
          [],
        ),
      }),
    ],
    { storage: true },
    source,
  );
  const probe = f.fnOf(pkg, 'probe');
  assert.deepEqual(await f.runner.invoke(pkg, probe, 'execute', { other: true }, context('alice')), {
    mine: 'alice',
    other: 1,
    keys: ['k', 'other'],
  });
  assert.deepEqual(await f.runner.invoke(pkg, probe, 'execute', {}, context('bob')), {
    mine: 'bob',
    other: null,
    keys: ['k'],
  });
  const fills = [];
  for (let round = 0; round < 5; round++)
    fills.push((await f.runner.invoke(pkg, probe, 'execute', { fill: true, round }, context('bob'))).fill);
  assert.deepEqual(fills, ['filled', 'filled', 'filled', 413, 413]);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM plugin_storage WHERE owner=?').get('alice').n, 2);
  const bob = f.db.prepare('SELECT count(*) AS n FROM plugin_storage WHERE owner=?').get('bob').n;
  assert.equal(bob, 88);
  f.runner.forget(pkg.id);
  f.runner.forget(pkg.id);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM plugin_storage').get().n, 0);
});

test('a function that exceeds its timeout is stopped without running plugin hooks, and the next call starts a fresh process', async (t) => {
  const f = await fixture(t);
  const pkg = await f.install(
    [fn('slow', { timeoutSeconds: 1 })],
    {},
    `export const functions = { slow: { async execute() { for (;;) await new Promise((resolve) => setTimeout(resolve, 1000)); } } };
export async function deactivate(ctx) { ctx.log.info('deactivated'); }`,
  );
  await assert.rejects(
    f.runner.invoke(pkg, f.fnOf(pkg, 'slow'), 'execute', {}, context('alice')),
    (error) => error.status === 504 && /1 秒/.test(error.message),
  );
  await waitFor(() => f.runner.status(pkg.id).state === 'stopped');
  assert.equal(f.runner.status(pkg.id).state, 'stopped');
  assert.match(f.runner.status(pkg.id).error, /超过 1 秒/);
  assert.equal(f.runner.status(pkg.id).log.some((line) => line.message === 'deactivated'), false);
});

test('host requests started by a plugin call are cancelled when the plugin is stopped', async (t) => {
  let started;
  const began = new Promise((resolve) => {
    started = resolve;
  });
  const f = await fixture(t, {
    ai: (args) =>
      new Promise((resolve, reject) => {
        started(args.signal);
        args.signal.addEventListener('abort', () => reject(args.signal.reason), { once: true });
      }),
  });
  const pkg = await f.install(
    [fn('slow', { timeoutSeconds: 30 })],
    { ai: { calls: 1 } },
    `export const functions = { slow: { async execute(input, ctx) { return ctx.ai.complete({ prompt: '慢慢来' }); } } };`,
  );
  const pending = f.runner.invoke(pkg, f.fnOf(pkg, 'slow'), 'execute', {}, context('alice'));
  // The plugin is stopped once the model request is running. A call that ends
  // before the request starts fails here instead of waiting for it forever.
  const signal = await Promise.race([
    began,
    pending.then(
      () => {
        throw new Error('插件调用在请求模型之前就结束了。');
      },
      (error) => {
        throw error;
      },
    ),
  ]);
  f.runner.stop(pkg.id);
  assert.equal(signal.aborted, true);
  await assert.rejects(
    pending,
    (error) => error.status === 409 && /已经停止/.test(error.message),
  );
});

test('an IPC error during plugin shutdown cannot start a second shutdown', async (t) => {
  const f = await fixture(t);
  const pkg = await f.install([fn('echo', { input: object({ text }, ['text']) })], {}, echoCode);
  const spawn = ChildProcess.prototype.spawn;
  let stops = 0;
  t.mock.method(ChildProcess.prototype, 'spawn', function (...args) {
    const result = spawn.apply(this, args);
    if (this.connected) {
      const send = this.send.bind(this);
      this.send = (message, ...rest) => {
        if (message.t !== 'stop') return send(message, ...rest);
        // An asynchronous write error can arrive before the IPC channel closes.
        // Bound the simulation even if the host retries every failed stop.
        if (++stops <= 3) process.nextTick(() => this.emit('error', new Error('write EPIPE')));
        return stops === 1 ? send(message, ...rest) : false;
      };
    }
    return result;
  });
  await f.runner.invoke(pkg, f.fnOf(pkg, 'echo'), 'execute', { text: 'hi' }, context('alice'));
  f.runner.stop(pkg.id);
  await waitFor(() => f.runner.status(pkg.id).state === 'stopped');
  assert.equal(stops, 1);
  assert.equal(f.runner.status(pkg.id).error, null);
});

const hogCode = `
const held = [];
export const functions = {
  hog: {
    async execute(input) {
      for (;;) {
        // Use a dense array for V8 heap pressure: repeated strings may share backing storage.
        // Hold 224 MiB above the 192 MiB RSS threshold until the host samples it.
        // A busy runner must not allocate without bound between samples.
        if (!input.heap && held.length === 14) {
          // Idle pages may leave the resident set before the first RSS sample.
          // Keep this fixed-size working set active without allocating more.
          for (const chunk of held) {
            for (let offset = 0; offset < chunk.length; offset += 4096) chunk[offset]++;
          }
          await new Promise((resolve) => setTimeout(resolve, 25));
          continue;
        }
        held.push(input.heap ? new Array(2 ** 21).fill(1) : Buffer.alloc(16 << 20).fill(1));
        await new Promise((resolve) => setImmediate(resolve));
      }
    },
  },
};
export async function deactivate(ctx) {
  ctx.log.info('deactivated');
}
`;
const hog = { input: object({ heap: { type: 'boolean' } }, []) };

test('a plugin whose process grows past the memory limit is stopped without running plugin hooks', async (t) => {
  const f = await fixture(t, { memoryLimitBytes: 192 * 1024 * 1024 });
  const pkg = await f.install([fn('hog', hog)], {}, hogCode);
  await assert.rejects(
    f.runner.invoke(pkg, f.fnOf(pkg, 'hog'), 'execute', {}, context('alice')),
    (error) => error.status === 502 && /内存超出上限/.test(error.message),
  );
  await waitFor(() => f.runner.status(pkg.id).state === 'stopped');
  assert.equal(f.runner.status(pkg.id).state, 'stopped');
  assert.equal(f.runner.status(pkg.id).log.some((line) => line.message === 'deactivated'), false);
});

test('a plugin that exhausts its heap crashes its own process, which the host reports as an unknown result', async (t) => {
  const f = await fixture(t);
  const pkg = await f.install([fn('hog', hog)], {}, hogCode);
  await assert.rejects(
    f.runner.invoke(pkg, f.fnOf(pkg, 'hog'), 'execute', { heap: true }, context('alice')),
    (error) => error.status === 502 && /意外退出/.test(error.message),
  );
  await waitFor(() => f.runner.status(pkg.id).state === 'stopped');
  assert.equal(f.runner.status(pkg.id).state, 'stopped');
  assert.equal(f.runner.status(pkg.id).log.some((line) => line.message === 'deactivated'), false);
});

test('a crashing plugin reports an unknown result and is paused when it keeps crashing', async (t) => {
  const idleMs = 400;
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const f = await fixture(t, {
    idleMs,
    ai: async () => {
      started.resolve();
      return release.promise;
    },
  });
  const pkg = await f.install(
    [fn('crash', { input: object({ pause: { type: 'boolean' } }, []) })],
    { ai: { calls: 1 } },
    `export const functions = {
      crash: {
        async execute(input, ctx) {
          if (input.pause) await ctx.ai.complete({ prompt: '等待测试放行' });
          process.exit(7);
        },
      },
    };`,
  );
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const invoke = (input) =>
    f.runner.invoke(pkg, f.fnOf(pkg, 'crash'), 'execute', input, context('alice'));
  const unexpectedExit = (error) => error.status === 502 && /意外退出/.test(error.message);
  await assert.rejects(invoke({}), unexpectedExit);
  const pending = invoke({ pause: true });
  await Promise.race([
    started.promise,
    pending.then(() => assert.fail('The second call exited before reaching the host.')),
  ]);
  // Advance past the previous process's idle deadline while its replacement is busy.
  t.mock.timers.tick(idleMs);
  release.resolve({ output: 'fixture' });
  await assert.rejects(pending, unexpectedExit);
  await assert.rejects(invoke({}), unexpectedExit);
  await assert.rejects(
    invoke({}),
    (error) => error.status === 503 && /反复崩溃/.test(error.message),
  );
});

test('plugin code is never loaded when the isolation check fails or the runtime cannot restrict it', async (t) => {
  const f = await fixture(t);
  const pkg = await f.install(
    [fn('probe')],
    { ai: { calls: 2 }, functions: ['example.read'], storage: true },
    probeCode(f.canary),
  );
  // A canary inside the readable package directory stands for a broken restriction.
  const unsafe = createPluginRunner({
    db: f.db,
    engine: f.engine,
    canary: join(await realpath(pkg.dir), 'manifest.json'),
    ai: async () => ({}),
  });
  t.after(() => unsafe.close());
  await assert.rejects(
    unsafe.invoke(pkg, f.fnOf(pkg, 'probe'), 'execute', {}, context('alice')),
    (error) => error.status === 503 && /不能隔离插件代码/.test(error.message),
  );
  await waitFor(() => unsafe.status(pkg.id).state === 'stopped');
  assert.equal(unsafe.status(pkg.id).state, 'stopped');
  assert.equal(unsafe.status(pkg.id).log.some((line) => line.message === 'activated'), false);
  const limited = createPluginRunner({
    db: f.db,
    engine: f.engine,
    canary: f.canary,
    supported: () => false,
    ai: async () => ({}),
  });
  t.after(() => limited.close());
  await assert.rejects(
    limited.invoke(pkg, f.fnOf(pkg, 'probe'), 'execute', {}, context('alice')),
    (error) => error.status === 503 && /不支持插件隔离/.test(error.message),
  );
  assert.equal(limited.status(pkg.id).state, 'stopped');
});

test('calls are bounded per plugin and oversized results are refused', async (t) => {
  const f = await fixture(t);
  const pkg = await f.install([fn('wait', { timeoutSeconds: 30 }), fn('huge')], {}, echoCode);
  const controller = new AbortController();
  const pending = Array.from({ length: 4 }, () =>
    f.runner.invoke(pkg, f.fnOf(pkg, 'wait'), 'execute', {}, context('alice'), null, controller.signal),
  );
  await waitFor(() => f.runner.status(pkg.id).activeCalls === 4);
  assert.equal(f.runner.status(pkg.id).activeCalls, 4);
  await assert.rejects(
    f.runner.invoke(pkg, f.fnOf(pkg, 'wait'), 'execute', {}, context('alice')),
    (error) => error.status === 429,
  );
  controller.abort();
  assert.deepEqual(await Promise.all(pending), Array.from({ length: 4 }, () => ({ cancelled: true })));
  await assert.rejects(
    f.runner.invoke(pkg, f.fnOf(pkg, 'huge'), 'execute', {}, context('alice')),
    (error) => error.status === 413,
  );
});

test('an idle plugin process exits after its deactivate hook, and tampered packages are not run', async (t) => {
  const f = await fixture(t, { idleMs: 300 });
  const startInterval = globalThis.setInterval;
  const clearInterval = globalThis.clearInterval;
  let memoryWatch;
  const cleared = new Set();
  t.mock.method(globalThis, 'setInterval', (callback, delay, ...args) => {
    const timer = startInterval(callback, delay, ...args);
    if (delay === 1000) memoryWatch = timer;
    return timer;
  });
  t.mock.method(globalThis, 'clearInterval', (timer) => {
    cleared.add(timer);
    clearInterval(timer);
  });
  const pkg = await f.install(
    [fn('echo', { input: object({ text }, ['text']) })],
    {},
    echoCode +
      '\nexport async function activate(ctx) { ctx.log.info("activated"); }\nexport async function deactivate(ctx) { ctx.log.info("deactivated"); }\n',
  );
  await f.runner.invoke(pkg, f.fnOf(pkg, 'echo'), 'execute', { text: 'hi' }, context('alice'));
  assert.equal(memoryWatch?.hasRef(), false);
  assert.equal(f.runner.status(pkg.id).log.some((line) => line.message === 'activated'), true);
  await waitFor(() => f.runner.status(pkg.id).state === 'stopped');
  assert.equal(cleared.has(memoryWatch), true);
  const stopped = f.runner.status(pkg.id);
  // An idle exit is a normal stop, so the plugin is not shown as having failed.
  assert.equal(stopped.error, null);
  assert.equal(stopped.log.some((line) => line.message === '插件进程已停止。'), true);
  assert.equal(stopped.log.some((line) => line.message === 'deactivated'), true);
  await writeFile(join(pkg.dir, 'index.mjs'), 'export const functions = {};');
  await assert.rejects(
    f.runner.invoke(pkg, f.fnOf(pkg, 'echo'), 'execute', { text: 'hi' }, context('alice')),
    (error) => error.status === 409 && /不一致/.test(error.message),
  );
});

test('the example plugin packs, validates and runs end to end', async (t) => {
  const f = await fixture(t);
  f.engine.register({
    name: 'agenda.list',
    description: 'List the agenda',
    schema: z.object({}).strict(),
    execute: async (ctx) => [{ title: '评审', owner: ctx.owner }],
  });
  f.engine.register({
    name: 'briefing.read',
    description: 'Read the briefing',
    schema: z.object({}).strict(),
    execute: async (ctx) => ({ schedule: 'daily', owner: ctx.owner }),
  });
  const root = new URL('..', import.meta.url).pathname;
  const output = join(f.dir, 'daily-brief.astral-plugin');
  const packed = await execFile(process.execPath, [
    'scripts/pack-plugin.mjs',
    'examples/plugins/daily-brief',
    output,
  ], { cwd: root });
  assert.match(packed.stdout, /已生成 .*daily-brief\.astral-plugin/);
  const prepared = preparePluginPackage(new Uint8Array(await readFile(output)), {
    hostVersion: appPackage.version,
    describeFunction: (name) => f.engine.describe(name),
  });
  assert.deepEqual(
    prepared.permissions.map((permission) => permission.key).sort(),
    ['ai', 'functions'],
  );
  assert.deepEqual(
    prepared.permissions.find((permission) => permission.key === 'functions').functions,
    [
      { name: 'agenda.list', known: true, description: 'List the agenda', confirmation: false },
      { name: 'briefing.read', known: true, description: 'Read the briefing', confirmation: false },
    ],
  );
  const pkg = {
    id: prepared.manifest.id,
    version: prepared.manifest.version,
    dir: join(f.dir, 'daily-brief'),
    manifest: prepared.manifest,
    integrity: prepared.integrity,
  };
  await writePluginTree(pkg.dir, prepared.files);
  const out = await f.runner.invoke(
    pkg,
    prepared.manifest.functions[0],
    'execute',
    { focus: '评审' },
    context('alice'),
  );
  assert.deepEqual(out, { text: '模型输出' });
  assert.equal(f.aiCalls[0].source, 'plugin:daily-brief');
  assert.deepEqual(JSON.parse(f.aiCalls[0].input), {
    agenda: [{ title: '评审', owner: 'alice' }],
    brief: { schedule: 'daily', owner: 'alice' },
    focus: '评审',
  });
});

test('plugin functions join the app_functions catalog, run as the calling account and support confirmation', async (t) => {
  const f = await fixture(t);
  const pkg = await f.install(allFunctions, {}, echoCode);
  const packages = { records: () => [pkg] };
  const runtime = createPluginRuntime(f.engine, { packages, runner: f.runner });
  runtime.sync();
  const catalog = await f.engine.execute(context('alice'), { action: 'catalog' });
  const listed = catalog.functions.find((item) => item.name === 'plugin.runner-test.echo');
  assert.equal(listed.confirmation, false);
  assert.deepEqual(listed.parameters.required, ['text']);
  assert.equal(
    catalog.functions.find((item) => item.name === 'plugin.runner-test.send').confirmation,
    true,
  );
  const run = await f.engine.execute(context('alice'), {
    action: 'invoke',
    name: 'plugin.runner-test.echo',
    input: { text: 'hi' },
    callId: 'call-1',
  });
  assert.equal(run.state, 'done');
  assert.deepEqual(run.result, { text: 'hi', account: 'alice', origin: 'pi', callId: run.id });
  await assert.rejects(
    f.engine.execute(context('alice'), {
      action: 'invoke',
      name: 'plugin.runner-test.echo',
      input: { text: 'x', extra: 1 },
      callId: 'call-2',
    }),
    z.ZodError,
  );
  const prepared = await f.engine.execute(context('alice'), {
    action: 'invoke',
    name: 'plugin.runner-test.send',
    input: { text: 'hello' },
    callId: 'call-3',
  });
  assert.equal(prepared.state, 'prepared');
  assert.deepEqual(prepared.preview, { title: '发送：hello', text: '将发送 hello' });
  const done = await f.engine.respond('alice', prepared.id, true);
  assert.equal(done.state, 'done');
  assert.deepEqual(done.result, { sent: 'hello' });

  const page = await runtime.runPage({ id: 'alice' }, 'runner-test', 'echo', { text: 'page' });
  assert.deepEqual(page.result, { text: 'page', account: 'alice', origin: 'page', callId: null });
  await assert.rejects(
    runtime.runPage({ id: 'alice' }, 'runner-test', 'send', { text: 'x' }),
    (error) => error.status === 404,
  );

  packages.records = () => [];
  runtime.sync();
  const updated = await f.engine.execute(context('alice'), { action: 'catalog' });
  assert.equal(updated.functions.some((item) => item.name.startsWith('plugin.')), false);
  assert.equal(f.engine.describe('plugin.runner-test.echo'), null);
  await assert.rejects(
    f.engine.execute(context('alice'), {
      action: 'invoke',
      name: 'plugin.runner-test.echo',
      input: { text: 'hi' },
      callId: 'call-4',
    }),
    (error) => error.status === 404,
  );
});

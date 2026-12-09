// Entry of a plugin process. The host starts it with Node's permission model,
// an almost empty environment and the network guard, and plugin code is only
// imported after the host has accepted the isolation check.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const send = (message) => {
  if (process.connected) process.send(message);
};
const describe = (error) => String(error?.message ?? error).slice(0, 1000);
const pending = new Map();
const calls = new Map();
let handlers = null;
let deactivate = null;
let plugin = null;
let sequence = 0;

function request(id, method, params) {
  return new Promise((resolve, reject) => {
    const rid = ++sequence;
    pending.set(rid, { resolve, reject });
    send({ t: 'api', id, rid, method, params });
  });
}

function context(call) {
  const log = (level) => (message) => send({ t: 'log', level, message: String(message).slice(0, 2000) });
  const base = {
    apiVersion: 1,
    plugin,
    log: { info: log('info'), warn: log('warn'), error: log('error') },
  };
  if (!call.id) return base;
  calls.set(call.id, new AbortController());
  return {
    ...base,
    account: { id: call.account },
    call: { id: call.callId, origin: call.origin },
    signal: calls.get(call.id).signal,
    ai: { complete: (params) => request(call.id, 'ai.complete', params) },
    functions: {
      invoke: (name, input) => request(call.id, 'functions.invoke', { name, input: input ?? {} }),
    },
    storage: {
      get: (key) => request(call.id, 'storage.get', { key }),
      set: (key, value) => request(call.id, 'storage.set', { key, value }),
      delete: (key) => request(call.id, 'storage.delete', { key }),
      list: (prefix = '') => request(call.id, 'storage.list', { prefix }),
    },
  };
}

async function probe(options) {
  const attempts = {};
  const attempt = async (name, run) => {
    try {
      await run();
      attempts[name] = 'allowed';
    } catch (error) {
      attempts[name] =
        error?.code === 'ERR_ACCESS_DENIED' ? 'denied' : 'failed:' + describe(error).slice(0, 80);
    }
  };
  await attempt('readOutsidePackage', () => readFile(options.canary, 'utf8'));
  await attempt('childProcess', async () => {
    const { execFileSync } = await import('node:child_process');
    execFileSync(process.execPath, ['--version']);
  });
  await attempt('workerThreads', async () => {
    const { Worker } = await import('node:worker_threads');
    const worker = new Worker('setInterval(() => {}, 1000)', { eval: true });
    await worker.terminate();
  });
  return {
    ...attempts,
    environment: Object.keys(process.env).sort(),
    guard: !!globalThis[Symbol.for('astral.pluginNetGuard')],
    node: process.version,
  };
}

async function load(options) {
  try {
    const entry = await import(pathToFileURL(join(options.packageDir, options.entry)).href);
    const exported = entry.functions ?? entry.default?.functions;
    if (!exported || typeof exported !== 'object' || Array.isArray(exported))
      throw new Error('入口文件需要导出一个 functions 对象。');
    plugin = { id: options.id, version: options.version };
    handlers = exported;
    deactivate = entry.deactivate ?? entry.default?.deactivate;
    const activate = entry.activate ?? entry.default?.activate;
    if (typeof activate === 'function') await activate(context({}));
    send({ t: 'loaded', functions: Object.keys(exported) });
  } catch (error) {
    send({ t: 'load-error', error: describe(error) });
  }
}

async function run(call) {
  const handler = handlers?.[call.fn]?.[call.phase];
  if (typeof handler !== 'function')
    throw Object.assign(new Error(`插件没有实现 ${call.fn} 的 ${call.phase} 方法。`), { status: 500 });
  try {
    return (await handler(call.input, context(call))) ?? null;
  } finally {
    calls.delete(call.id);
  }
}

process.on('message', async (message) => {
  try {
    if (message.t === 'start') return send({ t: 'ready', probe: await probe(message) });
    if (message.t === 'load') return await load(message);
    if (message.t === 'cancel') return void calls.get(message.id)?.abort();
    if (message.t === 'stop') {
      if (typeof deactivate === 'function')
        await Promise.race([deactivate(context({})), new Promise((resolve) => setTimeout(resolve, 2000))]);
      return process.exit(0);
    }
    if (message.t === 'api-result') {
      const waiter = pending.get(message.rid);
      if (!waiter) return;
      pending.delete(message.rid);
      if (message.ok) waiter.resolve(message.result);
      else
        waiter.reject(
          Object.assign(new Error(message.error.message), { status: message.error.status }),
        );
      return;
    }
    if (message.t === 'call') {
      try {
        send({ t: 'result', id: message.id, ok: true, result: await run(message) });
      } catch (error) {
        send({
          t: 'result',
          id: message.id,
          ok: false,
          error: {
            message: describe(error),
            status: Number.isInteger(error?.status) ? error.status : undefined,
          },
        });
      }
    }
  } catch (error) {
    send({ t: 'log', level: 'error', message: describe(error) });
  }
});

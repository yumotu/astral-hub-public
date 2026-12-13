import { execFile as execFileAsync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { z } from 'zod';
import { fail } from './accounts.mjs';
import { readPluginTree, treeHash } from './plugin-package-files.mjs';

const execFile = promisify(execFileAsync);
const here = dirname(fileURLToPath(import.meta.url));
const workerFile = join(here, 'plugin-runner', 'worker.mjs');
const guardFile = join(here, 'plugin-runner', 'net-guard.mjs');
const limits = {
  calls: 4,
  apiCalls: 30,
  inputBytes: 64 * 1024,
  argumentBytes: 32 * 1024,
  resultBytes: 256 * 1024,
  privateBytes: 64 * 1024,
  storageBytes: 5 * 1024 * 1024,
  valueBytes: 64 * 1024,
  keys: 1000,
  logLines: 200,
};
const storageKey = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/);
const apiSchemas = {
  'ai.complete': z
    .object({
      prompt: z.string().min(1).max(8000),
      input: z.string().max(32000).optional(),
      json: z.boolean().optional(),
      maxTokens: z.number().int().min(64).max(8192).optional(),
    })
    .strict(),
  'functions.invoke': z
    .object({
      name: z.string().regex(/^[a-z][a-z0-9_.-]{1,80}$/),
      input: z.record(z.string(), z.unknown()).optional(),
    })
    .strict(),
  'storage.get': z.object({ key: storageKey }).strict(),
  'storage.set': z.object({ key: storageKey, value: z.unknown() }).strict(),
  'storage.delete': z.object({ key: storageKey }).strict(),
  'storage.list': z
    .object({ prefix: z.string().max(128).regex(/^[A-Za-z0-9._:-]*$/).optional() })
    .strict(),
};
const previewSchema = z
  .object({
    title: z.string().trim().min(1).max(80),
    text: z.string().max(4000).optional(),
    private: z.unknown(),
  })
  .strict();

const size = (value) => Buffer.byteLength(JSON.stringify(value) ?? '');
const bounded = (value, max, message) => {
  if (size(value) > max) throw fail(413, message);
  return value;
};

function isolationProblem(probe) {
  const denied = (name) => probe?.[name] === 'denied';
  if (!denied('readOutsidePackage')) return '插件进程能够读取包目录之外的文件。';
  if (!denied('childProcess')) return '插件进程能够启动子进程。';
  if (!denied('workerThreads')) return '插件进程能够启动工作线程。';
  if (!probe.guard) return '联网拦截代码没有加载。';
  if (probe.environment.some((key) => /TOKEN|SECRET|PASSWORD|CREDENTIAL|KEY/.test(key)))
    return '插件进程继承了服务器的敏感环境变量。';
  return null;
}

// Resident memory of a plugin process, read by the host because plugin code
// must not be trusted to report it. Linux has a counter file and other Unix
// systems are asked through ps; where neither answers only the heap limit holds.
async function residentBytes(pid) {
  try {
    const used = /^VmRSS:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/status`, 'utf8'));
    if (used) return Number(used[1]) * 1024;
  } catch {}
  try {
    return Number((await execFile('ps', ['-o', 'rss=', '-p', String(pid)])).stdout) * 1024;
  } catch {}
  return null;
}

// One restricted child process per plugin, started on demand. Plugin code
// never runs in the service process and reaches account data only through the
// host API below, which re-checks the manifest permissions on every call.
export function createPluginRunner({
  db,
  engine,
  ai,
  now = Date.now,
  canary = join(here, '..', 'package.json'),
  idleMs = 5 * 60000,
  startTimeoutMs = 15000,
  memoryLimitBytes = 512 * 1024 * 1024,
  supported = () => process.allowedNodeEnvironmentFlags.has('--permission'),
}) {
  db.exec(`CREATE TABLE IF NOT EXISTS plugin_storage(
    plugin TEXT NOT NULL,owner TEXT NOT NULL,key TEXT NOT NULL,value TEXT NOT NULL,updated_at INTEGER NOT NULL,
    PRIMARY KEY(plugin,owner,key));
    CREATE INDEX IF NOT EXISTS plugin_storage_owner ON plugin_storage(owner)`);
  const processes = new Map();
  const crashes = new Map();
  const logs = new Map();
  const errors = new Map();
  let closed = false;

  function log(entry, level, text) {
    const lines = logs.get(entry.id) ?? [];
    for (const line of String(text).split('\n'))
      if (line.trim()) lines.push({ at: now(), level, message: line.slice(0, 500) });
    while (lines.length > limits.logLines) lines.shift();
    logs.set(entry.id, lines);
  }

  function armIdle(entry) {
    clearTimeout(entry.idle);
    if (entry.state !== 'ready' || processes.get(entry.id) !== entry || entry.calls.size) return;
    entry.idle = setTimeout(() => {
      // The plugin ID can already belong to a replacement process.
      if (processes.get(entry.id) === entry && entry.state === 'ready' && !entry.calls.size)
        stop(entry.id);
    }, idleMs);
  }

  function kill(entry, graceful) {
    const child = entry.child;
    if (!child || child.exitCode !== null || child.signalCode) return;
    // A planned stop lets the plugin run its deactivate hook; a plugin that
    // timed out or used too much memory is terminated without a chance to run.
    if (graceful && entry.loaded && child.connected) child.send({ t: 'stop' });
    else child.kill('SIGTERM');
    entry.force = setTimeout(() => child.kill('SIGKILL'), 5000);
  }

  function stopWith(entry, error, graceful = true, planned = false) {
    // A failed stop write can emit another child error before disconnect.
    // Keep the first outcome and a single forced-exit deadline.
    if (entry.stopping) return;
    if (entry.state === 'ready') entry.state = 'stopping';
    entry.stopping = true;
    entry.error = error;
    // A stop the service asked for (idle, disabled, upgraded, closing) is not a
    // fault of the plugin, so it is not kept as the plugin's error.
    if (planned) errors.delete(entry.id);
    else errors.set(entry.id, error.message);
    log(entry, !planned && entry.calls.size ? 'error' : 'info', error.message);
    for (const call of entry.calls.values()) {
      call.guard.abort();
      call.reject(error);
    }
    entry.calls.clear();
    kill(entry, graceful);
  }

  function finish(entry, error) {
    clearTimeout(entry.timer);
    if (entry.stopping) return;
    if (error) {
      entry.state = 'error';
      entry.rejectReady(error);
      return stopWith(entry, error);
    }
    entry.state = 'ready';
    entry.loaded = true;
    errors.delete(entry.id);
    log(entry, 'info', `插件进程已就绪（${entry.probe?.node}）。`);
    armIdle(entry);
    entry.resolveReady(entry);
  }

  function exited(entry, code, signal) {
    for (const timer of [entry.timer, entry.idle, entry.force]) clearTimeout(timer);
    clearInterval(entry.watch);
    if (processes.get(entry.id) !== entry) return;
    processes.delete(entry.id);
    if (!entry.stopping) {
      const recent = (crashes.get(entry.id) ?? []).filter((time) => time > now() - 5 * 60000);
      crashes.set(entry.id, [...recent, now()]);
      stopWith(entry, fail(502, `插件进程意外退出（${signal ?? code}），结果未知。`));
    }
    entry.rejectReady(entry.error ?? fail(503, '插件进程没有启动。'));
  }

  async function receive(entry, message) {
    if (message.t === 'log') return log(entry, message.level, message.message);
    if (entry.stopping) return;
    if (message.t === 'ready') {
      entry.probe = message.probe;
      const problem = isolationProblem(message.probe);
      if (problem)
        return finish(
          entry,
          Object.assign(fail(503, '当前运行环境不能隔离插件代码，已拒绝运行：' + problem), {
            isolation: true,
          }),
        );
      entry.child.send({ t: 'load', ...entry.options });
      return;
    }
    if (message.t === 'loaded') return finish(entry, null);
    if (message.t === 'load-error')
      return finish(entry, fail(502, '插件入口加载失败：' + message.error));
    if (message.t === 'api') return respond(entry, message);
    if (message.t !== 'result') return;
    const call = entry.calls.get(message.id);
    if (!call) return;
    entry.calls.delete(message.id);
    if (!message.ok)
      return call.reject(
        Object.assign(new Error(message.error.message), { status: message.error.status }),
      );
    try {
      if (call.phase !== 'prepare') call.resolve(bounded(message.result, limits.resultBytes, '插件返回的内容过大。'));
      else {
        const prepared = previewSchema.parse(message.result);
        bounded(prepared.private, limits.privateBytes, '插件保存的提交材料过大。');
        call.resolve(prepared);
      }
    } catch (error) {
      call.reject(
        error.status ? error : fail(502, '插件返回的确认预览不符合要求：需要 title，可选 text 和 private。'),
      );
    }
  }

  async function dispatch(entry, call, method, raw) {
    const { manifest } = entry.pkg;
    if (method === 'ai.complete') {
      const p = apiSchemas[method].parse(raw);
      if (!manifest.permissions?.ai) throw fail(403, '插件没有声明调用模型的权限。');
      if (!call.ctx.owner) throw fail(403, '这次调用没有对应的账号。');
      if (++call.ai > manifest.permissions.ai.calls)
        throw fail(429, `这次功能调用调用模型的次数超过了清单声明的 ${manifest.permissions.ai.calls} 次。`);
      return ai({ ...p, owner: call.ctx.owner, source: 'plugin:' + manifest.id, signal: call.signal });
    }
    if (method === 'functions.invoke') {
      const p = apiSchemas[method].parse(raw);
      if (!(manifest.permissions?.functions ?? []).includes(p.name))
        throw fail(403, `插件没有声明调用 ${p.name} 的权限。`);
      if (typeof call.ctx.isActive !== 'function')
        throw fail(403, '只有助手对话里的调用才能使用星屿功能。');
      bounded(p.input, limits.argumentBytes, '传给星屿功能的参数过大。');
      const outcome = await engine.execute(call.ctx, {
        action: 'invoke',
        name: p.name,
        input: p.input ?? {},
        callId: `${call.id}:${call.api}`,
      });
      // A plugin call cannot wait for the user, so a function that asks for
      // confirmation is withdrawn at once instead of leaving a pending card.
      if (outcome.state === 'done') return outcome.result;
      if (outcome.state === 'prepared') await engine.respond(call.ctx.owner, outcome.id, false);
      throw fail(
        outcome.state === 'prepared' ? 409 : 502,
        outcome.state === 'prepared'
          ? `星屿功能 ${p.name} 需要用户确认，插件不能直接调用。`
          : `星屿功能 ${p.name} 没有完成：${outcome.error ?? '结果未知'}`,
      );
    }
    if (!['storage.get', 'storage.set', 'storage.delete', 'storage.list'].includes(method))
      throw fail(400, '未知的宿主接口。');
    if (!manifest.permissions?.storage) throw fail(403, '插件没有声明保存数据的权限。');
    if (!call.ctx.owner) throw fail(403, '这次调用没有对应的账号。');
    const owner = call.ctx.owner;
    const plugin = manifest.id;
    const p = apiSchemas[method].parse(raw);
    if (method === 'storage.get') {
      const row = db
        .prepare('SELECT value FROM plugin_storage WHERE plugin=? AND owner=? AND key=?')
        .get(plugin, owner, p.key);
      return row ? JSON.parse(row.value) : null;
    }
    if (method === 'storage.set') {
      const text = JSON.stringify(p.value ?? null);
      if (text.length > limits.valueBytes) throw fail(413, '保存的内容过大，单个值最多 64 KiB。');
      const previous = db
        .prepare('SELECT length(value) AS n FROM plugin_storage WHERE plugin=? AND owner=? AND key=?')
        .get(plugin, owner, p.key);
      const used = db
        .prepare('SELECT total(length(value)) AS n FROM plugin_storage WHERE plugin=? AND owner=?')
        .get(plugin, owner).n;
      if (used - (previous?.n ?? 0) + text.length > limits.storageBytes)
        throw fail(413, '插件的存储空间已满，每个账号最多 5 MiB。');
      db.prepare(
        `INSERT INTO plugin_storage VALUES(?,?,?,?,?) ON CONFLICT(plugin,owner,key)
        DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`,
      ).run(plugin, owner, p.key, text, now());
      return { ok: true };
    }
    if (method === 'storage.delete')
      return {
        ok: !!db
          .prepare('DELETE FROM plugin_storage WHERE plugin=? AND owner=? AND key=?')
          .run(plugin, owner, p.key).changes,
      };
    return db
      .prepare('SELECT key FROM plugin_storage WHERE plugin=? AND owner=? AND key LIKE ? ORDER BY key LIMIT ?')
      .all(plugin, owner, (p.prefix ?? '') + '%', limits.keys)
      .map((row) => row.key);
  }

  async function respond(entry, message) {
    const call = entry.calls.get(message.id);
    const reply = (ok, value) => {
      if (!entry.stopping && entry.child?.connected)
        entry.child.send({ t: 'api-result', rid: message.rid, ok, ...(ok ? { result: value } : { error: value }) });
    };
    if (!call) return reply(false, { message: '这次功能调用已经结束。', status: 409 });
    try {
      if (++call.api > limits.apiCalls)
        throw fail(429, '这次功能调用使用宿主接口的次数过多。');
      reply(true, await dispatch(entry, call, message.method, message.params));
    } catch (error) {
      const invalid = error instanceof z.ZodError;
      reply(false, {
        message: invalid ? '传给宿主接口的参数不正确。' : String(error.message).slice(0, 500),
        status: invalid ? 400 : Number.isInteger(error.status) ? error.status : undefined,
      });
    }
  }

  async function start(pkg) {
    const entry = {
      id: pkg.id,
      pkg,
      state: 'starting',
      calls: new Map(),
      child: null,
      error: null,
      probe: null,
      stopping: false,
    };
    entry.ready = new Promise((resolve, reject) => {
      entry.resolveReady = resolve;
      entry.rejectReady = reject;
    });
    entry.ready.catch(() => {});
    processes.set(pkg.id, entry);
    try {
      const directory = await realpath(pkg.dir);
      if (treeHash(await readPluginTree(directory)) !== pkg.integrity)
        throw fail(409, '包文件与导入时不一致，不能运行。请重新导入这个插件。');
      const args = [
        '--permission',
        `--allow-fs-read=${directory}`,
        `--allow-fs-read=${await realpath(workerFile)}`,
        `--allow-fs-read=${await realpath(guardFile)}`,
        '--max-old-space-size=256',
      ];
      if (pkg.manifest.permissions?.network?.length && process.allowedNodeEnvironmentFlags.has('--allow-net'))
        args.push('--allow-net');
      args.push(`--import=${await realpath(guardFile)}`, await realpath(workerFile));
      const child = spawn(process.execPath, args, {
        cwd: directory,
        env: {
          NODE_ENV: process.env.NODE_ENV ?? 'production',
          ...(process.env.LANG ? { LANG: process.env.LANG } : {}),
          ...(process.env.TZ ? { TZ: process.env.TZ } : {}),
          ASTRAL_PLUGIN_NETWORK: JSON.stringify(pkg.manifest.permissions?.network ?? []),
        },
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      });
      entry.child = child;
      child.stdout.on('data', (chunk) => log(entry, 'log', chunk));
      child.stderr.on('data', (chunk) => log(entry, 'error', chunk));
      child.on('error', (error) => finish(entry, fail(503, '无法启动插件进程：' + error.message)));
      child.on('exit', (code, signal) => exited(entry, code, signal));
      child.on('message', (message) => void receive(entry, message));
      entry.timer = setTimeout(
        () => finish(entry, fail(503, '插件进程启动超时。')),
        startTimeoutMs,
      );
      let checking = false;
      entry.watch = setInterval(() => {
        if (checking) return;
        checking = true;
        residentBytes(child.pid).then((rss) => {
          checking = false;
          if (processes.get(entry.id) === entry && rss >= memoryLimitBytes)
            stopWith(entry, fail(502, '插件内存超出上限，已停止它的进程，结果未知。'), false);
        });
      }, 1000);
      entry.watch.unref();
      const options = {
        canary,
        packageDir: directory,
        entry: pkg.manifest.entry,
        id: pkg.id,
        version: pkg.version,
      };
      entry.options = options;
      child.send({ t: 'start', ...options });
      return entry;
    } catch (error) {
      finish(entry, error);
      throw error;
    }
  }

  async function ensure(pkg) {
    if (closed) throw fail(503, '服务正在关闭。');
    if (!supported()) throw fail(503, '当前的 Node 版本不支持插件隔离，无法运行插件代码。');
    let current = processes.get(pkg.id);
    if (current && (current.pkg.dir !== pkg.dir || current.pkg.integrity !== pkg.integrity)) {
      stopWith(current, fail(409, '插件包已经更新，结果未知。'), true, true);
      current = null;
    }
    if (current?.state === 'ready') return current;
    if (current?.state === 'starting') {
      await current.ready;
      return current;
    }
    if (current) throw current.error ?? fail(503, '插件进程没有就绪。');
    const recent = (crashes.get(pkg.id) ?? []).filter((time) => time > now() - 5 * 60000);
    crashes.set(pkg.id, recent);
    if (recent.length >= 3 && now() - recent.at(-1) < 60000)
      throw fail(503, '插件进程反复崩溃，已暂停一分钟。');
    const entry = await start(pkg);
    await entry.ready;
    return entry;
  }

  async function invoke(pkg, fn, phase, input, ctx = {}, callId = null, signal) {
    bounded(input, limits.inputBytes, '传给插件的内容过大。');
    const entry = await ensure(pkg);
    if (entry.calls.size >= limits.calls) throw fail(429, '插件正在处理其他请求，请稍后再试。');
    const key = randomUUID();
    const call = { id: key, fn, phase, ctx, api: 0, ai: 0 };
    // Host work started by this call stops with it, whether the caller gave up,
    // the call returned or the plugin process was stopped.
    call.guard = new AbortController();
    call.signal = signal ? AbortSignal.any([signal, call.guard.signal]) : call.guard.signal;
    const result = new Promise((resolve, reject) => Object.assign(call, { resolve, reject }));
    entry.calls.set(key, call);
    clearTimeout(entry.idle);
    call.timer = setTimeout(
      () =>
        stopWith(
          entry,
          fail(504, `插件运行超过 ${fn.timeoutSeconds} 秒，已停止它的进程，结果未知。`),
          false,
        ),
      fn.timeoutSeconds * 1000,
    );
    call.abort = () => {
      if (!entry.stopping && entry.child?.connected) entry.child.send({ t: 'cancel', id: key });
    };
    signal?.addEventListener('abort', call.abort, { once: true });
    if (signal?.aborted) call.abort();
    entry.child.send({
      t: 'call',
      id: key,
      fn: fn.id,
      phase,
      input: input ?? null,
      account: ctx.owner ?? null,
      origin: ctx.origin ?? null,
      callId,
    });
    return result.finally(() => {
      call.guard.abort();
      clearTimeout(call.timer);
      signal?.removeEventListener('abort', call.abort);
      if (!entry.calls.size) armIdle(entry);
    });
  }

  function stop(id) {
    const entry = processes.get(id);
    if (entry)
      stopWith(
        entry,
        fail(409, entry.calls.size ? '插件已经停止，结果未知。' : '插件进程已停止。'),
        true,
        true,
      );
  }

  return {
    invoke,
    stop,
    forget(id) {
      errors.delete(id);
      crashes.delete(id);
      logs.delete(id);
      db.prepare('DELETE FROM plugin_storage WHERE plugin=?').run(id);
    },
    status(id) {
      const entry = processes.get(id);
      return {
        state: entry?.state ?? 'stopped',
        pid: entry?.child?.pid ?? null,
        activeCalls: entry?.calls.size ?? 0,
        error: errors.get(id) ?? null,
        log: (logs.get(id) ?? []).slice(-50),
      };
    },
    close() {
      closed = true;
      for (const id of [...processes.keys()]) stop(id);
    },
  };
}

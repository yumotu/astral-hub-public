import { randomUUID } from 'node:crypto';
import { lstat, mkdir, rm, rename } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { z } from 'zod';
import { fail } from './accounts.mjs';
import {
  compareVersions,
  pluginFunctionName,
  pluginPackageLimits,
} from '../shared/plugin-package.mjs';
import { preparePluginPackage, readPluginTree, treeHash, writePluginTree } from './plugin-package-files.mjs';

const uuid = z.string().uuid();
const packageId = z.string().regex(/^[a-z][a-z0-9-]{2,39}$/);
const uploadSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    data: z
      .string()
      .regex(
        /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/,
        '插件包内容不是有效的 Base64。',
      ),
  })
  .strict();
const stateSchema = z
  .object({ enabled: z.boolean(), revision: z.number().int().positive() })
  .strict();
const removalSchema = z.object({ revision: z.number().int().positive() }).strict();
const runSchema = z.object({ input: z.record(z.string(), z.unknown()) }).strict();
const emptySchema = z.object({}).strict();
const prefix = '/api/plugin-packages';
const stageMs = 5 * 60000;
const maxStaged = 8;
const rateLimits = { read: 120, import: 10, manage: 30, run: 30, ui: 30 };

export async function createPluginPackages(
  db,
  { root, hostVersion, describeFunction, now = Date.now, hooks = {} },
) {
  const workspace = resolve(root);
  db.exec(`CREATE TABLE IF NOT EXISTS plugin_packages(
    id TEXT PRIMARY KEY,version TEXT NOT NULL,manifest TEXT NOT NULL,enabled INTEGER NOT NULL,
    integrity TEXT NOT NULL,sha256 TEXT NOT NULL,imported_by TEXT NOT NULL,imported_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,revision INTEGER NOT NULL,error TEXT)`);
  const staged = new Map();
  const rates = new Map();
  const all = () => db.prepare('SELECT * FROM plugin_packages ORDER BY id').all();
  const rowFor = (id) => db.prepare('SELECT * FROM plugin_packages WHERE id=?').get(id);
  const versionDir = (row) =>
    join(workspace, row.id, `v${row.version}-${row.integrity.slice(0, 12)}`);

  function view(row, admin) {
    const manifest = JSON.parse(row.manifest);
    return {
      id: row.id,
      name: manifest.name,
      version: row.version,
      description: manifest.description,
      author: manifest.author,
      license: manifest.license,
      engines: manifest.engines,
      enabled: !!row.enabled,
      state: row.error ? 'integrity' : 'ok',
      ...(row.error ? { error: row.error } : {}),
      revision: row.revision,
      importedAt: row.imported_at,
      updatedAt: row.updated_at,
      ui: manifest.ui ?? null,
      permissions: manifest.permissions ?? {},
      functions: manifest.functions.map((fn) => ({
        id: fn.id,
        name: pluginFunctionName(row.id, fn.id),
        description: fn.description,
        expose: fn.expose,
        confirmation: fn.confirmation,
        timeoutSeconds: fn.timeoutSeconds,
        input: fn.input,
      })),
      ...(admin
        ? {
            sha256: row.sha256,
            importedBy: row.imported_by,
            runtime: hooks.status ? hooks.status(row.id) : undefined,
          }
        : {}),
    };
  }

  async function intact(row) {
    try {
      return treeHash(await readPluginTree(versionDir(row))) === row.integrity;
    } catch {
      return false;
    }
  }

  async function refreshIntegrity() {
    for (const row of all()) {
      const error = (await intact(row)) ? null : '包文件与导入时不一致，已停止使用。请重新导入这个插件。';
      if (error === row.error) continue;
      db.prepare('UPDATE plugin_packages SET error=? WHERE id=?').run(error, row.id);
      hooks.changed?.(row.id);
    }
  }

  function limited(owner, kind) {
    const time = now();
    const key = owner + ':' + kind;
    let entry = rates.get(key);
    if (!entry || entry.until <= time) {
      entry = { count: 0, until: time + 60000 };
      rates.set(key, entry);
    }
    if (++entry.count > rateLimits[kind]) throw fail(429, '插件包操作过于频繁，请稍后再试。');
    if (rates.size > 2000) for (const [k, v] of rates) if (v.until <= time) rates.delete(k);
  }

  function requireAdmin(actor) {
    if (actor.role !== 'owner') throw fail(403, '只有管理员可以管理插件包。');
  }

  function stagedFor(actor, id) {
    const item = staged.get(uuid.parse(id));
    if (!item || item.actor !== actor.id || item.session !== actor.sessionHash)
      throw fail(404, '这次导入不存在，请重新上传插件包。');
    if (item.expires <= now()) {
      staged.delete(id);
      throw fail(409, '导入预览已过期，请重新上传插件包。');
    }
    return item;
  }

  function requireUpgrade(manifest) {
    const previous = rowFor(manifest.id);
    if (previous && compareVersions(manifest.version, previous.version) <= 0)
      throw fail(409, `插件 ${previous.id} 已经登记了 ${previous.version}，请提供更高的版本号，或者先卸载。`);
    if (!previous && all().length >= pluginPackageLimits.packages)
      throw fail(409, `插件包不能超过 ${pluginPackageLimits.packages} 个。`);
    return previous;
  }

  function summaryFor(id, expires, prepared, size, previous) {
    const { manifest, files } = prepared;
    const before = previous ? JSON.parse(previous.manifest).permissions ?? {} : {};
    const after = manifest.permissions ?? {};
    const added = [];
    for (const key of ['ai', 'storage'])
      if (after[key] && !before[key]) added.push(key === 'ai' ? '调用模型' : '保存数据');
    for (const name of after.functions ?? [])
      if (!(before.functions ?? []).includes(name)) added.push('调用星屿功能 ' + name);
    for (const host of after.network ?? [])
      if (!(before.network ?? []).includes(host)) added.push('访问 ' + host);
    return {
      importId: id,
      expiresAt: expires,
      upgrade: previous ? { from: previous.version, enabled: !!previous.enabled } : null,
      package: {
        id: manifest.id,
        name: manifest.name,
        version: manifest.version,
        description: manifest.description,
        author: manifest.author,
        license: manifest.license,
        engines: manifest.engines,
      },
      sha256: prepared.sha256,
      size,
      files: files
        .map((file) => ({ path: file.path, size: file.data.byteLength }))
        .sort((a, b) => (a.path < b.path ? -1 : 1)),
      permissions: prepared.permissions,
      functions: manifest.functions.map((fn) => ({
        id: fn.id,
        name: pluginFunctionName(manifest.id, fn.id),
        description: fn.description,
        expose: fn.expose,
        confirmation: fn.confirmation,
        timeoutSeconds: fn.timeoutSeconds,
        input: fn.input,
      })),
      ui: manifest.ui ?? null,
      warnings: previous
        ? added.length
          ? ['与已登记的版本相比，新增了这些权限：' + added.join('、') + '。']
          : ['权限与已登记的版本相同。']
        : [],
    };
  }

  function stage(actor, bytes) {
    requireAdmin(actor);
    limited(actor.id, 'import');
    for (const [id, item] of staged) if (item.expires <= now()) staged.delete(id);
    if (staged.size >= maxStaged) throw fail(429, '等待确认的导入过多，请先处理或者稍后再试。');
    const prepared = preparePluginPackage(bytes, { hostVersion, describeFunction });
    const previous = requireUpgrade(prepared.manifest);
    const id = randomUUID();
    const expires = now() + stageMs;
    staged.set(id, {
      actor: actor.id,
      session: actor.sessionHash,
      expires,
      prepared,
      summary: summaryFor(id, expires, prepared, bytes.byteLength, previous),
    });
    return staged.get(id).summary;
  }

  async function confirm(actor, id) {
    requireAdmin(actor);
    limited(actor.id, 'import');
    const item = stagedFor(actor, id);
    staged.delete(id);
    const { manifest, files, integrity, sha256 } = item.prepared;
    const previous = requireUpgrade(manifest);
    const pluginDir = join(workspace, manifest.id);
    const temp = join(pluginDir, 'tmp-' + randomUUID());
    const target = join(pluginDir, `v${manifest.version}-${integrity.slice(0, 12)}`);
    try {
      await mkdir(pluginDir, { recursive: true, mode: 0o700 });
      await writePluginTree(temp, files);
      if (treeHash(await readPluginTree(temp)) !== integrity)
        throw fail(500, '插件包写入后校验不一致，没有登记。');
      await rename(temp, target);
      const current = rowFor(manifest.id);
      if (previous ? current?.version !== previous.version : current)
        throw fail(409, '插件包在确认期间发生了变化，请重新上传。');
      const time = now();
      if (previous)
        db.prepare(
          `UPDATE plugin_packages SET version=?,manifest=?,integrity=?,sha256=?,imported_by=?,
          imported_at=?,updated_at=?,revision=revision+1,error=NULL WHERE id=?`,
        ).run(manifest.version, JSON.stringify(manifest), integrity, sha256, actor.id, time, time, manifest.id);
      else
        db.prepare(
          `INSERT INTO plugin_packages(id,version,manifest,enabled,integrity,sha256,imported_by,
          imported_at,updated_at,revision) VALUES(?,?,?,1,?,?,?,?,?,1)`,
        ).run(manifest.id, manifest.version, JSON.stringify(manifest), integrity, sha256, actor.id, time, time);
    } catch (error) {
      await rm(temp, { recursive: true, force: true });
      if (!previous) await rm(target, { recursive: true, force: true });
      throw error;
    }
    if (previous) await rm(versionDir(previous), { recursive: true, force: true });
    hooks.changed?.(manifest.id);
    return view(rowFor(manifest.id), true);
  }

  function setEnabled(actor, id, input) {
    requireAdmin(actor);
    limited(actor.id, 'manage');
    const p = stateSchema.parse(input);
    const row = rowFor(packageId.parse(id));
    if (!row) throw fail(404, '插件包不存在。');
    if (row.revision !== p.revision) throw fail(409, '插件包已经被修改，请刷新后重试。');
    if (p.enabled && row.error) throw fail(409, '包文件校验没有通过，不能启用。请重新导入这个插件。');
    db.prepare('UPDATE plugin_packages SET enabled=?,updated_at=?,revision=revision+1 WHERE id=?').run(
      p.enabled ? 1 : 0,
      now(),
      row.id,
    );
    hooks.changed?.(row.id);
    return view(rowFor(row.id), true);
  }

  async function uninstall(actor, id, input) {
    requireAdmin(actor);
    limited(actor.id, 'manage');
    const p = removalSchema.parse(input);
    const row = rowFor(packageId.parse(id));
    if (!row) throw fail(404, '插件包不存在。');
    if (row.revision !== p.revision) throw fail(409, '插件包已经被修改，请刷新后重试。');
    const dir = join(workspace, row.id);
    const info = await lstat(dir).catch((error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (info && (info.isSymbolicLink() || !info.isDirectory()))
      throw fail(500, '插件包目录不正确，没有卸载。');
    db.prepare('DELETE FROM plugin_packages WHERE id=?').run(row.id);
    for (const [key, item] of staged) if (item.prepared.manifest.id === row.id) staged.delete(key);
    hooks.changed?.(row.id);
    hooks.removed?.(row.id);
    if (info) await rm(dir, { recursive: true, force: true });
    return { ok: true };
  }

  return {
    async refreshIntegrity() {
      await mkdir(workspace, { recursive: true, mode: 0o700 });
      const info = await lstat(workspace);
      if (info.isSymbolicLink() || !info.isDirectory()) throw fail(500, '插件包目录不正确。');
      await refreshIntegrity();
    },
    records() {
      return all()
        .filter((row) => row.enabled && !row.error)
        .map((row) => ({
          id: row.id,
          version: row.version,
          manifest: JSON.parse(row.manifest),
          dir: versionDir(row),
          integrity: row.integrity,
        }));
    },
    async handle(req, url, json, actor, body) {
      if (!url.pathname.startsWith(prefix)) return false;
      if (!actor?.id) throw fail(403, '请登录独立账号后使用插件包。');
      const path = url.pathname.slice(prefix.length);
      const method = req.method;
      const unsupported = (allowed) => fail(405, `这个插件包接口只接受 ${allowed}。`);
      if (path === '' || path === '/') {
        if (method !== 'GET') throw unsupported('GET');
        limited(actor.id, 'read');
        json(200, { packages: all().map((row) => view(row, actor.role === 'owner')) });
        return true;
      }
      if (path === '/imports') {
        if (method !== 'POST') throw unsupported('POST');
        requireAdmin(actor);
        const p = uploadSchema.parse(
          await body(req, { maxBytes: 2 * 1024 * 1024, tooLargeMessage: '上传内容过大。' }),
        );
        json(200, stage(actor, Buffer.from(p.data, 'base64')));
        return true;
      }
      const imports = path.match(/^\/imports\/([0-9a-f-]{36})$/);
      if (imports) {
        const item = stagedFor(actor, imports[1]);
        if (method === 'GET') {
          limited(actor.id, 'read');
          json(200, item.summary);
        } else if (method === 'DELETE') {
          requireAdmin(actor);
          limited(actor.id, 'manage');
          emptySchema.parse(await body(req));
          staged.delete(imports[1]);
          json(200, { ok: true });
        } else throw unsupported('GET 或 DELETE');
        return true;
      }
      const confirmation = path.match(/^\/imports\/([0-9a-f-]{36})\/confirm$/);
      if (confirmation) {
        if (method !== 'POST') throw unsupported('POST');
        emptySchema.parse(await body(req));
        json(200, { package: await confirm(actor, confirmation[1]) });
        return true;
      }
      const session = path.match(/^\/([a-z][a-z0-9-]{2,39})\/ui\/session$/);
      if (session) {
        if (method !== 'POST') throw unsupported('POST');
        emptySchema.parse(await body(req, { maxBytes: 4096, tooLargeMessage: '请求内容过大。' }));
        limited(actor.id, 'ui');
        if (!hooks.openUI) throw fail(503, '插件界面没有启用。');
        json(200, await hooks.openUI(actor, session[1]));
        return true;
      }
      const run = path.match(/^\/([a-z][a-z0-9-]{2,39})\/functions\/([a-z][a-z0-9-]{1,39})\/run$/);
      if (run) {
        if (method !== 'POST') throw unsupported('POST');
        const p = runSchema.parse(
          await body(req, { maxBytes: 128 * 1024, tooLargeMessage: '运行内容过大。' }),
        );
        limited(actor.id, 'run');
        if (!hooks.runPage) throw fail(503, '插件运行器没有启用。');
        json(200, await hooks.runPage(actor, run[1], run[2], p.input));
        return true;
      }
      const plugin = path.match(/^\/([a-z][a-z0-9-]{2,39})$/);
      if (plugin) {
        if (method === 'PATCH') json(200, { package: setEnabled(actor, plugin[1], await body(req)) });
        else if (method === 'DELETE') json(200, await uninstall(actor, plugin[1], await body(req)));
        else throw unsupported('PATCH 或 DELETE');
        return true;
      }
      throw fail(404, '插件包接口不存在。');
    },
    close() {
      staged.clear();
      rates.clear();
    },
  };
}

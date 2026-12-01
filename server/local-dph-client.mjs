import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
const execute = promisify(execFile);
const absolutePath = z.string().refine(isAbsolute);
export const localDphConfigSchema = z.strictObject({
  ownerId: z.string().uuid(),
  connectionId: z.string().uuid(),
  workspaceId: z.string().uuid(),
  workspacePath: absolutePath,
  cliPath: absolutePath,
  dshHome: absolutePath,
  projectName: z.string().min(1).max(80).default('星屿 · 专用工作区'),
  locationName: z.string().min(1).max(80).default('本机 DPH'),
  location: z.enum(['computer', 'server']).default('computer'),
});
export async function readLocalDphConfig(path) {
  if (!path) return undefined;
  const info = await lstat(path);
  if (
    !info.isFile() ||
    info.uid !== process.getuid?.() ||
    (info.mode & 0o777) !== 0o600 ||
    info.size > 8192
  )
    throw Error('DPH 运维配置须为当前用户拥有的0600普通文件。');
  return localDphConfigSchema.parse(JSON.parse(await readFile(path, 'utf8')));
}
// Local and co-located managed hosts share the same operator-only IPC client.
// This constructor is never exposed as an HTTP input schema.
export function createLocalDphClient(input, { exec = execute } = {}) {
  const config = localDphConfigSchema.parse(input);
  const metadataPath = join(config.dshHome, 'run', 'ui-cli.json');
  const target = {
    connectionId: config.connectionId,
    projectId: config.workspaceId,
    projectName: config.projectName,
    locationName: config.locationName,
    origin: 'remote',
    location: config.location,
    online: true,
  };
  async function cli(args) {
    const [metadata, program, home] = await Promise.all([
      lstat(metadataPath),
      lstat(config.cliPath),
      lstat(config.dshHome),
    ]);
    const uid = process.getuid?.();
    if (!metadata.isFile() || metadata.uid !== uid || (metadata.mode & 0o777) !== 0o600)
      throw Error('DPH ui-cli.json须为当前用户拥有的0600普通文件。');
    if (
      !program.isFile() ||
      program.uid !== uid ||
      program.mode & 0o022 ||
      !home.isDirectory() ||
      home.uid !== uid ||
      home.mode & 0o022
    )
      throw Error('DPH CLI与目录必须属于当前用户且不可被其他用户修改。');
    const { stdout } = await exec(
      process.execPath,
      [config.cliPath, ...args, '--home', config.dshHome, '--timeout', '22000', '--json'],
      { timeout: 25000, maxBuffer: 8 * 1024 * 1024, env: { LANG: 'en_US.UTF-8' } },
    );
    return JSON.parse(stdout);
  }
  const host = (service, method, payload) =>
    cli(['host', 'call', service, method, JSON.stringify(payload)]);
  const history = (id, limit = 100) =>
    cli(['sessions', 'history', '--session', id, '--limit', String(limit)]);
  async function workspace() {
    const path = await realpath(config.workspacePath);
    const dir = await lstat(path);
    if (
      path !== config.workspacePath ||
      !dir.isDirectory() ||
      dir.uid !== process.getuid?.() ||
      dir.mode & 0o022
    )
      throw Error('DPH专用工作区目录不可用。');
    const current = await cli(['workspaces', 'get', config.workspaceId]);
    if (
      current.id !== config.workspaceId ||
      current.path !== path ||
      !Array.isArray(current.sessionIds)
    )
      throw Error('DPH专用工作区绑定不匹配。');
    return current;
  }
  async function preset(definition, guardPath, prefix = 'astral-personal') {
    const id =
      prefix +
      '-' +
      createHash('sha256')
        .update(JSON.stringify(definition))
        .update(await readFile(guardPath))
        .digest('hex')
        .slice(0, 16);
    let current = await host('agentPresets', 'resolve', [id]).catch(() => null);
    if (!current) {
      await host('agentPresets', 'register', [{ ...definition, id }]).catch(() => {});
      current = await host('agentPresets', 'resolve', [id]);
    }
    const document = await host('agentPresets', 'readDocument', [id]);
    if (
      current.id !== id ||
      current.broken ||
      document.agentPreset !== id ||
      !document.content?.includes(guardPath)
    )
      throw Error(
        'DPH专用只读预设未通过核验：' +
          JSON.stringify({
            id,
            resolvedId: current.id,
            broken: current.broken,
            documentId: document.agentPreset,
            hasGuard: document.content?.includes(guardPath),
          }),
      );
    return id;
  }
  return { config, ownerId: config.ownerId, target, cli, host, history, workspace, preset };
}

import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  checkPluginEntryPath,
  hostVersionSatisfies,
  parsePluginManifest,
  permissionSummary,
  pluginEntryKind,
  pluginPackageLimits,
  scanPluginPermissions,
} from '../shared/plugin-package.mjs';
import { readPluginZip } from './plugin-zip.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const byPath = (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

export function treeHash(files) {
  return sha256(
    [...files]
      .sort(byPath)
      .map((file) => `${file.path}\0${sha256(file.data)}`)
      .join('\n'),
  );
}

export function preparePluginPackage(bytes, { hostVersion, describeFunction } = {}) {
  if (bytes.byteLength > pluginPackageLimits.compressedBytes)
    throw fail(413, '插件包压缩后不能超过 1 MiB。');
  const files = readPluginZip(bytes);
  const manifestFile = files.find((file) => file.path === 'manifest.json');
  if (manifestFile.data.byteLength > pluginPackageLimits.manifestBytes)
    throw fail(400, 'manifest.json 不能超过 64 KiB。');
  let raw;
  try {
    raw = JSON.parse(manifestFile.data.toString('utf8').replace(/^﻿/, ''));
  } catch {
    throw fail(400, 'manifest.json 不是有效的 JSON。');
  }
  const manifest = parsePluginManifest(raw);
  if (manifest.engines && hostVersion && !hostVersionSatisfies(manifest.engines.astral, hostVersion))
    throw fail(400, `插件要求星屿版本不低于 ${manifest.engines.astral.slice(2)}，当前是 ${hostVersion}。`);
  const paths = new Set(files.map((file) => file.path));
  if (!paths.has(manifest.entry)) throw fail(400, `清单指定的入口文件不存在：${manifest.entry}`);
  if (manifest.ui && !paths.has(manifest.ui.entry))
    throw fail(400, `清单指定的界面入口不存在：${manifest.ui.entry}`);
  if (describeFunction) {
    const unknown = (manifest.permissions?.functions ?? []).filter((name) => !describeFunction(name));
    if (unknown.length) throw fail(400, `清单引用了星屿里不存在的功能：${unknown.join('、')}`);
  }
  const sources = files
    .filter((file) => pluginEntryKind(file.path) === 'code' && !file.path.startsWith('node_modules/'))
    .map((file) => file.data.toString('utf8'));
  const missing = scanPluginPermissions(sources, manifest.permissions);
  if (missing.length)
    throw fail(400, `代码里用到了没有在 permissions 中声明的权限：${missing.map((item) => item.label).join('、')}`);
  return {
    manifest,
    files,
    sha256: sha256(bytes),
    integrity: treeHash(files),
    permissions: permissionSummary(manifest, describeFunction),
  };
}

export async function writePluginTree(root, files) {
  await mkdir(root, { recursive: true, mode: 0o700 });
  for (const file of files) {
    const target = join(root, checkPluginEntryPath(file.path));
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    await writeFile(target, file.data, { mode: 0o600, flag: 'wx' });
  }
}

export async function readPluginTree(root) {
  const files = [];
  async function walk(dir, prefix) {
    for (const item of await readdir(dir, { withFileTypes: true })) {
      const path = prefix + item.name;
      if (item.isDirectory()) await walk(join(dir, item.name), path + '/');
      else if (item.isFile()) files.push({ path, data: await readFile(join(dir, item.name)) });
      else throw fail(409, `插件包目录里有链接或特殊文件：${path}`);
    }
  }
  await walk(root, '');
  return files;
}

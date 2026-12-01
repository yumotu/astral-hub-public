import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import { resolve, relative, sep } from 'node:path';
export const personalDphTools = Object.freeze([
  'personal_workspace',
  'web_search',
  'web_fetch',
  'app_functions',
  'ask_user',
]);
export async function readPersonalDphWorkspace(root, { path = '', mode = 'list' } = {}) {
  if (
    typeof path !== 'string' ||
    path.length > 300 ||
    path
      .split(/[\\/]/)
      .some(
        (p) =>
          p === '..' ||
          p.startsWith('.') ||
          /^(?:credentials|secrets?|tokens?|passwords?)(?:[._-]|$)/i.test(p),
      )
  )
    throw Error('只允许读取专用工作区的普通公开文件。');
  const canonical = await realpath(root);
  const target = resolve(canonical, path);
  const rel = relative(canonical, target);
  if (rel.startsWith('..' + sep) || rel === '..' || (await realpath(target)) !== target)
    throw Error('不允许工作区外路径或符号链接。');
  const info = await lstat(target);
  if (mode === 'list') {
    if (!info.isDirectory()) throw Error('请选择目录。');
    const entries = await readdir(target, { withFileTypes: true });
    const files = [];
    for (const entry of entries
      .filter((e) => !e.name.startsWith('.') && !e.isSymbolicLink())
      .slice(0, 40)) {
      const stat = await lstat(resolve(target, entry.name));
      files.push({
        name: entry.name,
        kind: entry.isDirectory() ? 'directory' : 'file',
        bytes: stat.size,
        updatedAt: stat.mtime.toISOString(),
      });
    }
    return { path, files, readOnly: true };
  }
  if (!info.isFile() || info.nlink !== 1 || info.size > 65536)
    throw Error('只读取64KiB以内的普通单链接文本文件。');
  return {
    path,
    text: await readFile(target, 'utf8'),
    bytes: info.size,
    updatedAt: info.mtime.toISOString(),
    readOnly: true,
  };
}

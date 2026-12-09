import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { zipSync } from 'fflate';
import { preparePluginPackage } from '../server/plugin-package-files.mjs';

const [source, output] = process.argv.slice(2);
if (!source) {
  console.error('用法：node scripts/pack-plugin.mjs <插件目录> [输出文件.astral-plugin]');
  process.exit(1);
}

async function collect(dir, prefix = '') {
  const files = {};
  for (const item of await readdir(dir, { withFileTypes: true })) {
    if (item.name.startsWith('.') || item.isSymbolicLink()) continue;
    const path = prefix + item.name;
    if (item.isDirectory()) Object.assign(files, await collect(join(dir, item.name), path + '/'));
    else if (item.isFile()) files[path] = new Uint8Array(await readFile(join(dir, item.name)));
  }
  return files;
}

let prepared;
try {
  const bytes = zipSync(await collect(resolve(source)), {
    level: 9,
    mtime: new Date(2020, 0, 1),
    os: 3,
    attrs: 0o100644 << 16,
  });
  prepared = preparePluginPackage(bytes);
  const target = resolve(output ?? `${prepared.manifest.id}-${prepared.manifest.version}.astral-plugin`);
  await writeFile(target, bytes, { flag: 'wx' });
  console.log(`已生成 ${target}（${prepared.files.length} 个文件，${bytes.byteLength} 字节）`);
  for (const permission of prepared.permissions) console.log(`权限：${permission.label}`);
  for (const fn of prepared.manifest.functions) console.log(`功能：plugin.${prepared.manifest.id}.${fn.id}`);
} catch (error) {
  console.error(error.status ? error.message : '打包失败：' + error.message);
  process.exit(1);
}

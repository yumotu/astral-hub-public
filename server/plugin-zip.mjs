import { unzipSync } from 'fflate';
import { validatePluginEntries } from '../shared/plugin-package.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
const names = new TextDecoder('utf-8', { fatal: true });

// The central directory is read before anything is decompressed, so entry
// names, sizes and attributes are checked against untrusted declarations only.
export function listZipEntries(source) {
  // Buffers may share a pooled backing store that DataView rejects.
  const bytes = new Uint8Array(source);
  const view = new DataView(bytes.buffer);
  const length = bytes.byteLength;
  const invalid = () => fail(400, '文件不是有效的插件包（zip 格式）。');
  if (length < 22 || view.getUint32(0, true) !== 0x04034b50) throw invalid();
  let end = -1;
  for (let at = length - 22; at >= Math.max(0, length - 22 - 65535); at--)
    if (view.getUint32(at, true) === 0x06054b50 && at + 22 + view.getUint16(at + 20, true) === length) {
      end = at;
      break;
    }
  if (end < 0) throw invalid();
  const count = view.getUint16(end + 10, true);
  const size = view.getUint32(end + 12, true);
  const start = view.getUint32(end + 16, true);
  if (
    view.getUint16(end + 4, true) !== 0 ||
    view.getUint16(end + 6, true) !== 0 ||
    [count, size, start].includes(0xffff) ||
    [size, start].includes(0xffffffff) ||
    start + size > end
  )
    throw invalid();
  const entries = [];
  let at = start;
  for (let index = 0; index < count; index++) {
    if (at + 46 > start + size || view.getUint32(at, true) !== 0x02014b50) throw invalid();
    const nameLength = view.getUint16(at + 28, true);
    const next = at + 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    if (next > start + size) throw invalid();
    let name;
    try {
      name = names.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    } catch {
      throw fail(400, '插件包里有无法识别的文件名。');
    }
    entries.push({
      name,
      flags: view.getUint16(at + 8, true),
      method: view.getUint16(at + 10, true),
      compressedSize: view.getUint32(at + 20, true),
      size: view.getUint32(at + 24, true),
      attrs: view.getUint32(at + 38, true),
    });
    at = next;
  }
  return entries;
}

export function readPluginZip(bytes) {
  const entries = validatePluginEntries(listZipEntries(bytes));
  const allowed = new Set(entries.map((entry) => entry.name));
  let unzipped;
  try {
    unzipped = unzipSync(bytes, { filter: (file) => allowed.has(file.name) });
  } catch {
    throw fail(400, '插件包解压失败，文件可能已经损坏。');
  }
  return entries.map((entry) => {
    const data = unzipped[entry.name];
    if (!data || data.byteLength !== entry.size)
      throw fail(400, `插件包里的文件与目录记录不一致：${entry.name}`);
    return { path: entry.name, data: Buffer.from(data) };
  });
}

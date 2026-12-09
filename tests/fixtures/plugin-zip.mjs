// Writes minimal zip archives with full control over entry names, sizes and attributes.
const crcTable = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
const crc32 = (data) => {
  let c = -1;
  for (const byte of data) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
};

export function makeZip(entries) {
  const encoder = new TextEncoder();
  const local = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    const data = typeof entry.data === 'string' ? encoder.encode(entry.data) : (entry.data ?? new Uint8Array());
    const flags = entry.flags ?? 0;
    const method = entry.method ?? 0;
    const size = entry.size ?? data.length;
    const crc = crc32(data);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(flags, 6);
    header.writeUInt16LE(method, 8);
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(size, 18);
    header.writeUInt32LE(size, 22);
    header.writeUInt16LE(name.length, 26);
    local.push(header, Buffer.from(name), Buffer.from(data));
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50, 0);
    record.writeUInt16LE(20, 4);
    record.writeUInt16LE(20, 6);
    record.writeUInt16LE(flags, 8);
    record.writeUInt16LE(method, 10);
    record.writeUInt32LE(crc, 16);
    record.writeUInt32LE(entry.compressedSize ?? data.length, 20);
    record.writeUInt32LE(size, 24);
    record.writeUInt16LE(name.length, 28);
    record.writeUInt32LE(entry.attrs ?? (0o100644 << 16) >>> 0, 38);
    record.writeUInt32LE(offset, 42);
    central.push(record, Buffer.from(name));
    offset += header.length + name.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...local, directory, end]));
}

export const pluginManifest = {
  manifestVersion: 1,
  id: 'test-plugin',
  name: '测试插件',
  version: '1.0.0',
  description: '用于自动化测试的插件。',
  author: { name: 'Tester' },
  entry: 'index.mjs',
  permissions: { functions: ['agenda.list'] },
  functions: [
    {
      id: 'echo',
      description: '原样返回输入。',
      expose: ['assistant'],
      input: {
        type: 'object',
        properties: { text: { type: 'string', minLength: 1, maxLength: 20 } },
        required: ['text'],
        additionalProperties: false,
      },
    },
  ],
};

export const pluginCode = `export const functions = {
  echo: {
    async execute(input, ctx) {
      await ctx.functions.invoke('agenda.list', {});
      return input;
    },
  },
};
`;

export const pluginFiles = ({ manifest = pluginManifest, code = pluginCode, extra = [] } = {}) => [
  { name: 'manifest.json', data: JSON.stringify(manifest) },
  { name: 'index.mjs', data: code },
  ...extra,
];

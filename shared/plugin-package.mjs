import { z } from 'zod';

export const pluginPackageLimits = Object.freeze({
  compressedBytes: 1024 * 1024,
  unpackedBytes: 4 * 1024 * 1024,
  manifestBytes: 64 * 1024,
  fileBytes: 1024 * 1024,
  entries: 200,
  uiEntries: 100,
  uiBytes: 2 * 1024 * 1024,
  packages: 30,
});

const reject = (message) => {
  throw Object.assign(new Error(message), { status: 400 });
};

const reservedIds = new Set(['tarot', 'learning']);
const packageId = z.string().regex(/^[a-z][a-z0-9-]{2,39}$/, '插件 id 应为 3 到 40 位小写字母、数字或短横线，并以字母开头');
const functionId = z.string().regex(/^[a-z][a-z0-9-]{1,39}$/, '功能 id 应为 2 到 40 位小写字母、数字或短横线，并以字母开头');
const hostFunction = z.string().regex(/^[a-z][a-z0-9_.-]{1,80}$/, '星屿功能名不正确');
const unsafeKeys = new Set(['constructor', 'prototype', '__proto__']);
const propertyKeyPattern = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const versionPattern = /^\d+\.\d+\.\d+$/;
const versionSchema = z.string().regex(versionPattern, '版本号应为主版本.次版本.修订号，例如 1.0.0');
const hostVersionPattern = /^>=\d+\.\d+\.\d+$/;

const description = z.string().max(500).optional();
const length = {
  minLength: z.number().int().min(0).max(20000).optional(),
  maxLength: z.number().int().min(1).max(20000).optional(),
};
const range = {
  minimum: z.number().finite().optional(),
  maximum: z.number().finite().optional(),
};
const choice = z.array(z.string().min(1).max(200)).min(1).max(50);

const stringSchema = z
  .object({ type: z.literal('string'), ...length, enum: choice.optional(), description })
  .strict();
const numberSchema = z.object({ type: z.literal('number'), ...range, description }).strict();
const integerSchema = z.object({ type: z.literal('integer'), ...range, description }).strict();
const booleanSchema = z.object({ type: z.literal('boolean'), description }).strict();
const arraySchema = z
  .object({
    type: z.literal('array'),
    items: z.union([
      z.object({ type: z.literal('string'), enum: choice, description }).strict(),
      numberSchema,
      integerSchema,
      booleanSchema,
    ]),
    maxItems: z.number().int().min(1).max(50).optional(),
    description,
  })
  .strict();
export const pluginObjectSchema = z
  .object({
    type: z.literal('object'),
    properties: z.record(z.string(), z.lazy(() => pluginValueSchema)).optional(),
    required: z.array(z.string()).max(30).optional(),
    additionalProperties: z.literal(false),
    description,
  })
  .strict();
const pluginValueSchema = z.union([
  stringSchema,
  numberSchema,
  integerSchema,
  booleanSchema,
  arraySchema,
  pluginObjectSchema,
]);

const networkHost = z
  .string()
  .max(253)
  .regex(
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/,
    '联网权限只能填写完整的域名，不能是地址、端口或通配符',
  );
const httpsUrl = z.string().max(2048).refine((value) => {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.hash;
  } catch {
    return false;
  }
}, '地址必须是 https 链接');

export const pluginFunctionSchema = z
  .object({
    id: functionId,
    description: z.string().trim().min(1).max(500),
    expose: z
      .array(z.enum(['assistant', 'page']))
      .min(1)
      .max(2, 'expose 只能包含 assistant 和 page'),
    confirmation: z.enum(['none', 'required']).default('none'),
    timeoutSeconds: z.number().int().min(1).max(300).default(60),
    input: pluginObjectSchema,
  })
  .strict()
  .superRefine((fn, ctx) => {
    const fail = (message) => ctx.addIssue({ code: 'custom', message: `功能 ${fn.id} ${message}` });
    if (new Set(fn.expose).size !== fn.expose.length) fail('的 expose 不能重复。');
    if (fn.expose.includes('page') && fn.confirmation === 'required')
      fail('需要用户确认，不能同时放到插件页运行。');
    const issue = inputIssue(fn.input);
    if (issue) fail(`的输入定义${issue}。`);
  });

export const pluginManifestSchema = z
  .object({
    manifestVersion: z.literal(1),
    id: packageId,
    name: z.string().trim().min(1).max(40),
    version: versionSchema,
    description: z.string().trim().min(1).max(300),
    author: z
      .object({ name: z.string().trim().min(1).max(80), url: httpsUrl.optional() })
      .strict(),
    license: z.string().trim().min(1).max(40).optional(),
    engines: z
      .object({ astral: z.string().regex(hostVersionPattern, '宿主版本应写成 >=主版本.次版本.修订号') })
      .strict()
      .optional(),
    entry: z
      .string()
      .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*\.(?:mjs|cjs|js)$/, '入口文件必须是包根目录下的 .mjs、.cjs 或 .js 文件'),
    ui: z
      .object({
        entry: z
          .string()
          .max(200)
          .regex(/^ui\/[A-Za-z0-9][A-Za-z0-9._/-]*\.html$/, '界面入口必须是 ui/ 目录下的 .html 文件')
          .refine((path) => path.split('/').every((part) => !part.includes('..'))),
        title: z.string().trim().min(1).max(40),
      })
      .strict()
      .optional(),
    permissions: z
      .object({
        ai: z.object({ calls: z.number().int().min(1).max(10) }).strict().optional(),
        functions: z.array(hostFunction).min(1).max(30).optional(),
        storage: z.literal(true).optional(),
        network: z.array(networkHost).min(1).max(20).optional(),
      })
      .strict(),
    functions: z.array(pluginFunctionSchema).min(1).max(20, '每个插件最多声明 20 个功能'),
  })
  .strict()
  .superRefine((manifest, ctx) => {
    const fail = (message) => ctx.addIssue({ code: 'custom', message });
    if (reservedIds.has(manifest.id) || manifest.id.startsWith('astral'))
      fail('插件 id 使用了星屿保留的名称。');
    const ids = manifest.functions.map((fn) => fn.id);
    if (new Set(ids).size !== ids.length) fail('插件里的功能 id 不能重复。');
    for (const fn of manifest.functions)
      if (!hostFunction.safeParse(pluginFunctionName(manifest.id, fn.id)).success)
        fail(`功能 ${fn.id} 的完整名称过长或不正确。`);
    const names = manifest.permissions?.functions ?? [];
    if (new Set(names).size !== names.length) fail('permissions.functions 不能重复。');
    if (names.some((name) => name.startsWith('plugin.')))
      fail('插件不能调用其他插件的功能。');
  });

const typeNames = {
  string: '字符串',
  number: '数字',
  int: '整数',
  integer: '整数',
  boolean: '布尔值',
  object: '对象',
  array: '数组',
  null: '空值',
};

// The schema library words its own findings in English; an administrator reads
// these messages when an import is refused, so they are worded in Chinese.
function describeIssue(issue) {
  // A finding written in this file already says what is wrong.
  if (/[一-鿿]/.test(issue.message ?? '')) return issue.message;
  const field = issue.path.length ? '「' + issue.path.join('.') + '」' : '清单';
  if (issue.code === 'invalid_type')
    return `${field}应该是${typeNames[issue.expected] ?? '正确的类型'}`;
  if (issue.code === 'invalid_value') {
    const values = issue.values ?? [];
    if (!values.length) return `${field}不正确`;
    const options = values.map((value) => '「' + String(value) + '」').join('');
    return values.length > 1 ? `${field}只能是${options}之一` : `${field}必须是${options}`;
  }
  if (issue.code === 'unrecognized_keys')
    return `${field}里有不允许的字段：${issue.keys.join('、')}`;
  if (issue.code === 'invalid_format' || issue.code === 'invalid_string')
    return `${field}的格式不正确`;
  // A definition is one of several shapes. When none fits, the finding of the
  // last shape (an object) says what the author most likely got wrong.
  if (issue.code === 'invalid_union') {
    const inner = (issue.errors ?? []).flat().at(-1);
    return inner ? describeIssue({ ...inner, path: [...issue.path, ...inner.path] }) : `${field}不正确`;
  }
  const [smaller, larger, unit] =
    issue.origin === 'string'
      ? ['长度不能少于', '长度不能超过', '个字符']
      : issue.origin === 'array' || issue.origin === 'set'
        ? ['至少要有', '最多只能有', '项']
        : ['不能小于', '不能大于', ''];
  if (issue.code === 'too_small')
    return `${field}${smaller} ${issue.minimum}${unit ? ' ' + unit : ''}`;
  if (issue.code === 'too_big')
    return `${field}${larger} ${issue.maximum}${unit ? ' ' + unit : ''}`;
  return `${field}不正确`;
}

export function parsePluginManifest(value) {
  // The schema library neither validates record keys nor keeps an own
  // "__proto__" key, so unsafe names are refused on the raw manifest.
  if (hasUnsafeKey(value)) reject('插件包清单不能使用保留的字段名：constructor、prototype、__proto__。');
  const parsed = pluginManifestSchema.safeParse(value);
  if (parsed.success) return parsed.data;
  reject('插件包清单不正确：' + parsed.error.issues.map(describeIssue).slice(0, 5).join('；'));
}

function hasUnsafeKey(value) {
  return (
    !!value &&
    typeof value === 'object' &&
    Object.keys(value).some((key) => unsafeKeys.has(key) || hasUnsafeKey(value[key]))
  );
}

function inputIssue(schema, depth = 1) {
  const properties = schema.properties ?? {};
  if (depth > 3) return '嵌套不能超过三层';
  if (Object.keys(properties).length > 30) return '的字段不能超过 30 个';
  const required = schema.required ?? [];
  if (new Set(required).size !== required.length) return '的 required 不能重复';
  if (required.some((key) => !Object.hasOwn(properties, key))) return '的 required 引用了不存在的字段';
  if (!Object.keys(properties).length && required.length) return '没有字段，不能声明 required';
  for (const [key, property] of Object.entries(properties)) {
    if (!propertyKeyPattern.test(key)) return `的字段名 ${key} 不正确`;
    const issue = valueIssue(property, depth);
    if (issue) return `的字段 ${key} ${issue}`;
  }
  return null;
}

function valueIssue(schema, depth) {
  if (schema.type === 'string' && schema.minLength !== undefined && schema.maxLength !== undefined && schema.minLength > schema.maxLength)
    return '的 minLength 不能大于 maxLength';
  if ((schema.type === 'number' || schema.type === 'integer') && schema.minimum !== undefined && schema.maximum !== undefined && schema.minimum > schema.maximum)
    return '的 minimum 不能大于 maximum';
  if (schema.type === 'array' && schema.items.type === 'string' && new Set(schema.items.enum).size !== schema.items.enum.length)
    return '的候选项不能重复';
  return schema.type === 'object' ? inputIssue(schema, depth + 1) : null;
}

export function pluginFunctionName(pluginId, id) {
  return `plugin.${pluginId}.${id}`;
}

export function jsonSchemaToZod(schema) {
  if (schema.type === 'string') {
    if (schema.enum) return z.enum(schema.enum);
    let string = z.string();
    if (schema.minLength !== undefined) string = string.min(schema.minLength);
    if (schema.maxLength !== undefined) string = string.max(schema.maxLength);
    return string;
  }
  if (schema.type === 'number' || schema.type === 'integer') {
    let number = schema.type === 'integer' ? z.number().int() : z.number();
    if (schema.minimum !== undefined) number = number.min(schema.minimum);
    if (schema.maximum !== undefined) number = number.max(schema.maximum);
    return number;
  }
  if (schema.type === 'boolean') return z.boolean();
  if (schema.type === 'array') {
    const items = schema.items.type === 'string' ? z.enum(schema.items.enum) : jsonSchemaToZod(schema.items);
    const array = z.array(items);
    return schema.maxItems === undefined ? array : array.max(schema.maxItems);
  }
  const required = new Set(schema.required ?? []);
  return z
    .object(
      Object.fromEntries(
        Object.entries(schema.properties ?? {}).map(([key, property]) => [
          key,
          required.has(key) ? jsonSchemaToZod(property) : jsonSchemaToZod(property).optional(),
        ]),
      ),
    )
    .strict();
}

const versionTuple = (version) => version.split('.').map(Number);
export function compareVersions(a, b) {
  const left = versionTuple(a);
  const right = versionTuple(b);
  for (let i = 0; i < 3; i++) if (left[i] !== right[i]) return left[i] < right[i] ? -1 : 1;
  return 0;
}
export const hostVersionSatisfies = (required, current) =>
  compareVersions(current, required.slice(2)) >= 0;

const permissionUsage = [
  ['ai', /\bctx\s*\.\s*ai\s*\.\s*complete\s*\(/, '调用模型（ctx.ai.complete）'],
  ['functions', /\bctx\s*\.\s*functions\s*\.\s*invoke\s*\(/, '调用星屿功能（ctx.functions.invoke）'],
  ['storage', /\bctx\s*\.\s*storage\s*\.\s*(?:get|set|delete|list)\s*\(/, '保存数据（ctx.storage）'],
];

// A textual check that catches forgotten declarations; the runtime checks every
// host call again, so dynamic access cannot bypass a missing permission.
export function scanPluginPermissions(sources, declared = {}) {
  return permissionUsage
    .filter(([key, pattern]) => !declared[key] && sources.some((text) => pattern.test(text)))
    .map(([key, , label]) => ({ key, label }));
}

export function permissionSummary(manifest, describe = () => null) {
  const permissions = manifest.permissions ?? {};
  const items = [];
  if (permissions.ai)
    items.push({
      key: 'ai',
      label: '调用星屿的模型',
      risk: 'medium',
      detail: `每次功能调用最多 ${permissions.ai.calls} 次，用量记在发起调用的账号上。`,
    });
  if (permissions.functions) {
    const functions = permissions.functions.map((name) => {
      const spec = describe(name);
      return {
        name,
        known: !!spec,
        description: spec?.description ?? '星屿里没有这个功能',
        confirmation: !!spec?.confirmation,
      };
    });
    items.push({
      key: 'functions',
      label: '调用星屿功能',
      risk: 'medium',
      detail: '只能调用下面列出的功能，并且以发起调用的账号身份执行。',
      functions,
    });
  }
  if (permissions.storage)
    items.push({
      key: 'storage',
      label: '保存插件数据',
      risk: 'low',
      detail: '按插件和账号隔离，每个账号最多 5 MiB。',
    });
  if (permissions.network)
    items.push({
      key: 'network',
      label: '访问网络',
      risk: 'high',
      detail: '可以访问下面列出的主机。这项限制只能尽力拦截，不能保证挡住蓄意编写的代码。',
      hosts: permissions.network,
    });
  return items;
}

export function checkPluginEntryPath(name) {
  if (name.length > 200) reject('插件包里的文件路径过长。');
  if (name.split('/').some((part) => !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(part) || part.endsWith('.')))
    reject(`插件包里有不允许的文件路径：${name}`);
  return name;
}

const codeExtensions = new Set(['js', 'mjs', 'cjs']);
const dataExtensions = new Set(['json', 'md', 'txt']);
const uiExtensions = new Set(['html', 'css', 'png', 'jpg', 'jpeg', 'webp', 'ico', 'woff', 'woff2']);

export function pluginEntryKind(name) {
  const extension = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  if (codeExtensions.has(extension)) return 'code';
  if (dataExtensions.has(extension)) return 'data';
  if (name.startsWith('ui/') && uiExtensions.has(extension)) return 'ui';
  return null;
}

export function validatePluginEntries(entries) {
  if (entries.length > pluginPackageLimits.entries) reject(`插件包的文件不能超过 ${pluginPackageLimits.entries} 个。`);
  const seen = new Set();
  let total = 0;
  let uiFiles = 0;
  let uiBytes = 0;
  const files = [];
  for (const entry of entries) {
    const { name } = entry;
    if (entry.flags & 1) reject(`插件包不能包含加密文件：${name}`);
    if (entry.method !== 0 && entry.method !== 8) reject(`插件包使用了不支持的压缩方式：${name}`);
    if (name.endsWith('/')) continue;
    checkPluginEntryPath(name);
    if (!pluginEntryKind(name)) reject(`插件包里有不允许的文件类型：${name}`);
    const mode = entry.attrs >>> 16;
    if ((mode & 0o170000) !== 0 && (mode & 0o170000) !== 0o100000)
      reject(`插件包不能包含链接或特殊文件：${name}`);
    if (mode & 0o111) reject(`插件包不能包含可执行文件：${name}`);
    if (seen.has(name)) reject(`插件包里有重复的文件：${name}`);
    seen.add(name);
    if (entry.size > pluginPackageLimits.fileBytes) reject(`插件包里的文件过大：${name}`);
    if (entry.size > 65536 && entry.size > Math.max(1, entry.compressedSize) * 100)
      reject(`插件包里的文件压缩比过高：${name}`);
    total += entry.size;
    if (name.startsWith('ui/')) {
      uiFiles++;
      uiBytes += entry.size;
    }
    files.push(entry);
  }
  if (total > pluginPackageLimits.unpackedBytes) reject('插件包解压后不能超过 4 MiB。');
  if (uiFiles > pluginPackageLimits.uiEntries) reject(`界面文件不能超过 ${pluginPackageLimits.uiEntries} 个。`);
  if (uiBytes > pluginPackageLimits.uiBytes) reject('界面文件合计不能超过 2 MiB。');
  if (!seen.has('manifest.json')) reject('插件包缺少 manifest.json。');
  return files;
}

// 找出样式表里写了、应用源码里却找不到的类名（失效样式）。
// 用法：node scripts/verification/unused-css-classes.mjs [仓库根目录]
// 判定：类名出现在 web/src 的样式文件里，却不在任何应用源码文件中出现，不是运行时拼接出来的，
//      也不在允许名单里，就算失效。
//      运行时拼接指两种写法：源码里有以「前缀-」结尾的字面量（例如 'kind-'、`pet-body-${mood}`），
//      或者有以「-后缀」开头的字面量（例如 '-positive'）。
// 允许名单 unused-css-classes.json 记录由第三方库或样式自身生成的类名，每一条都写明原因。
// 退出码：0 没有失效类名；1 有失效类名；2 读取失败。只读本地文件，不访问网络，不读取 .env。
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCss, stripComments } from './ui-style-metrics.mjs';

const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  'build',
  'release',
  '.git',
  'coverage',
  '.gradle',
  'out',
  'data',
  '.vite',
  'assets',
]);
const SOURCE_EXT = /\.(?:[cm]?[jt]sx?|html?|svg|vue|svelte)$/;
// 应用源码所在的目录。tests 与 scripts 不是运行中的应用，里面的类名不算用到样式。
const SOURCE_ROOTS = ['web/src', 'web/public', 'server', 'shared', 'deploy', 'desktop', 'android'];

async function walk(dir, out, repoRoot) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) await walk(path, out, repoRoot);
    } else if (SOURCE_EXT.test(entry.name) && !entry.name.endsWith('.d.ts')) out.push(path);
  }
}

/** 源码里出现的全部词，以及可以拼接出类名的前缀与后缀。 */
export async function loadSource(repoRoot) {
  const files = [];
  for (const root of SOURCE_ROOTS) await walk(join(repoRoot, root), files, repoRoot);
  const index = join(repoRoot, 'web', 'index.html');
  files.push(index);
  const tokens = new Set();
  const prefixes = new Set();
  const suffixes = new Set();
  for (const file of files) {
    const text = await readFile(file, 'utf8').catch(() => '');
    for (const token of text.split(/[^A-Za-z0-9_-]+/)) {
      if (!token) continue;
      tokens.add(token);
      if (token.length > 1 && token.endsWith('-')) prefixes.add(token);
      if (token.length > 1 && token.startsWith('-')) suffixes.add(token);
    }
  }
  return { files: files.map((file) => relative(repoRoot, file)), tokens, prefixes, suffixes };
}

/** 选择器里的类名；属性选择器与引号里的内容不算。 */
export function classesIn(selector) {
  const plain = selector.replace(/\[[^\]]*\]/g, '[]').replace(/"[^"]*"|'[^']*'/g, '""');
  return [...plain.matchAll(/(?<!\\)\.(-?[A-Za-z_][A-Za-z0-9_-]*)/g)].map((match) => match[1]);
}

function splitSelectors(selector) {
  const parts = [];
  let depth = 0;
  let quote = null;
  let start = 0;
  for (let k = 0; k < selector.length; k++) {
    const c = selector[k];
    if (quote) {
      if (c === '\\') k++;
      else if (c === quote) quote = null;
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === ',' && depth === 0) {
      parts.push(selector.slice(start, k));
      start = k + 1;
    }
  }
  parts.push(selector.slice(start));
  return parts.map((part) => part.trim()).filter(Boolean);
}

async function allowList() {
  const here = dirname(fileURLToPath(import.meta.url));
  return JSON.parse(await readFile(join(here, 'unused-css-classes.json'), 'utf8'));
}

/**
 * 返回 { classes, rules }。
 * classes：失效的类名，各带出现的文件与行号；rules：整条规则的选择器都引用了失效类名的规则，可以直接删除。
 */
export async function findUnusedCssClasses(repoRoot) {
  const source = await loadSource(repoRoot);
  const allowed = await allowList();
  const verdict = (name) => {
    if (source.tokens.has(name)) return 'used';
    if (allowed.names.some((entry) => entry.name === name)) return 'allowed';
    if (allowed.prefixes.some((entry) => name.startsWith(entry.prefix))) return 'allowed';
    if ([...source.prefixes].some((prefix) => prefix !== name && name.startsWith(prefix))) return 'built';
    if ([...source.suffixes].some((suffix) => name.endsWith(suffix))) return 'built';
    return 'unused';
  };
  const cssDir = join(repoRoot, 'web', 'src');
  const files = (await readdir(cssDir)).filter((name) => name.endsWith('.css')).sort();
  const classes = new Map();
  const rules = [];
  for (const name of files) {
    const raw = stripComments(await readFile(join(cssDir, name), 'utf8'));
    const lineAt = (offset) => raw.slice(0, offset).split('\n').length;
    for (const rule of parseCss(raw).rules) {
      const selectors = splitSelectors(rule.selector);
      const dead = [];
      for (const selector of selectors) {
        const unused = classesIn(selector).filter((clazz) => verdict(clazz) === 'unused');
        for (const clazz of unused) {
          if (!classes.has(clazz)) classes.set(clazz, []);
          const places = classes.get(clazz);
          const place = `${name}:${lineAt(rule.start - 1)}`;
          if (!places.includes(place)) places.push(place);
        }
        if (unused.length) dead.push(selector.replace(/\s+/g, ' '));
      }
      if (selectors.length && dead.length === selectors.length)
        rules.push({ file: name, line: lineAt(rule.start - 1), endLine: lineAt(rule.end), selectors: dead });
    }
  }
  return {
    files: files.length,
    classes: [...classes].map(([name, places]) => ({ name, places })).sort((a, b) => a.name.localeCompare(b.name)),
    rules,
  };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const repoRoot = resolve(process.argv[2] || join(dirname(fileURLToPath(import.meta.url)), '../..'));
  try {
    const report = await findUnusedCssClasses(repoRoot);
    console.log(`样式文件 ${report.files} 个；失效类名 ${report.classes.length} 个；整条可删的规则 ${report.rules.length} 条`);
    for (const entry of report.classes) console.log(`  ${entry.name}  ${entry.places.slice(0, 4).join(' ')}${entry.places.length > 4 ? ' …' : ''}`);
    process.exitCode = report.classes.length ? 1 : 0;
  } catch (error) {
    console.error('读取失败：', String(error?.message || error).slice(0, 300));
    process.exitCode = 2;
  }
}

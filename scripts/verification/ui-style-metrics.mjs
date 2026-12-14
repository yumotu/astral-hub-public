// 样式债务度量：统计 web/src/*.css 的 !important、<12px 字号、布局属性过渡/动画、tabular-nums、
// 写死的圆角（border-radius 里的 px 值）与颜色回退值（var(--x, 颜色)，且该变量已在根元素上定义）。
// 用法：node scripts/verification/ui-style-metrics.mjs [仓库根目录] [--json] [--inventory=输出.json]
//   --json        只输出一行 JSON，便于前后对比
//   --inventory   另存逐条清单（文件、行号、选择器、声明），用于定位剩余项
// 口径：<12px 含 font-size 与 font 简写里的 px/rem（rem 按 16px）；只统计源码声明，不等于页面上可见的文字
//      （可见文字由 shell-ui-browser.mjs 的「可见文字小于 12px」读数给出）；
//      布局属性过渡指 transition / @keyframes 里出现宽高、内外边距与定位属性；不访问网络，不读取 .env。
//      颜色回退值只统计 :root、html、body 上已有定义的变量；只在深色主题里定义的变量，其回退值是浅色主题下的取值，不计。
import { realpathSync } from 'node:fs';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const LAYOUT_PROPS = new Set([
  'width',
  'height',
  'min-height',
  'max-height',
  'min-width',
  'max-width',
  'top',
  'left',
  'right',
  'bottom',
  'inset',
  'margin',
  'margin-top',
  'margin-right',
  'margin-bottom',
  'margin-left',
  'padding',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'font-size',
  'border-width',
]);

export function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '));
}

function matchBrace(css, open) {
  let depth = 0;
  let quote = null;
  for (let k = open; k < css.length; k++) {
    const c = css[k];
    if (quote) {
      if (c === '\\') k++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") quote = c;
    else if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) return k;
    }
  }
  return css.length - 1;
}

function splitDeclarations(css, from, to) {
  const parts = [];
  let start = from;
  let quote = null;
  let parens = 0;
  for (let k = from; k <= to; k++) {
    const c = css[k];
    if (quote) {
      if (c === '\\') k++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") quote = c;
    else if (c === '(') parens++;
    else if (c === ')') parens--;
    else if ((c === ';' || k === to) && parens === 0) {
      parts.push([start, c === ';' ? k : k + 1]);
      start = k + 1;
    }
  }
  return parts;
}

/** 返回 style 规则（含 at-rule 上下文）与 keyframes 块，均带字符偏移。 */
export function parseCss(css) {
  const rules = [];
  const keyframes = [];
  function parse(from, to, context) {
    let i = from;
    while (i < to) {
      while (i < to && /\s/.test(css[i])) i++;
      if (i >= to || css[i] === '}') return;
      let j = i;
      let quote = null;
      let parens = 0;
      let statement = false;
      while (j < to) {
        const c = css[j];
        if (quote) {
          if (c === '\\') j++;
          else if (c === quote) quote = null;
        } else if (c === '"' || c === "'") quote = c;
        else if (c === '(') parens++;
        else if (c === ')') parens--;
        else if (c === '{' || c === '}') break;
        else if (c === ';' && parens === 0) {
          statement = true;
          break;
        }
        j++;
      }
      const prelude = css.slice(i, j).trim();
      if (css[j] === '}') return;
      if (j >= to) return;
      i = j + 1;
      if (statement) continue;
      const end = matchBrace(css, j);
      if (/^@(-webkit-)?keyframes\b/.test(prelude)) {
        keyframes.push({ name: prelude.replace(/^@(-webkit-)?keyframes\s+/, ''), start: i, end, context });
      } else if (prelude.startsWith('@')) parse(i, end, [...context, prelude.replace(/\s+/g, ' ').slice(0, 80)]);
      else rules.push({ selector: prelude, start: i, end, context });
      i = end + 1;
    }
  }
  parse(0, css.length, []);
  return { rules, keyframes };
}

function fontDeclaration(declarations) {
  const found = [];
  for (const { prop, value, offset } of declarations) {
    const match =
      prop === 'font-size'
        ? value.trim().match(/^(\d*\.?\d+)(px|rem|pt)\b/)
        : prop === 'font'
          ? value
              .split(/[\s/]+/)
              .map((token) => token.match(/^(\d*\.?\d+)(px|rem|pt)$/))
              .find(Boolean)
          : null;
    if (!match) continue;
    const px = Number(match[1]) * (match[2] === 'rem' ? 16 : match[2] === 'pt' ? 4 / 3 : 1);
    if (px < 12) found.push({ px, prop, value: value.trim(), offset });
  }
  return found;
}

function topLevel(value, separator) {
  const parts = [];
  let start = 0;
  let quote = null;
  let parens = 0;
  for (let k = 0; k < value.length; k++) {
    const c = value[k];
    if (quote) {
      if (c === '\\') k++;
      else if (c === quote) quote = null;
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '(') parens++;
    else if (c === ')') parens--;
    else if (c === separator && parens === 0) {
      parts.push(value.slice(start, k));
      start = k + 1;
    }
  }
  parts.push(value.slice(start));
  return parts;
}

function transitionProps(value) {
  return topLevel(value, ',')
    .map((part) => part.trim().split(/\s+/)[0])
    .map((first) => (/^(all|none)$/.test(first) ? first : /^\d|\./.test(first) ? 'all' : first));
}

export async function stylesheets(dir) {
  const paths = await readdir(dir, { recursive: true });
  return paths.filter((name) => name.endsWith('.css')).map((name) => name.replaceAll('\\', '/')).sort();
}

export async function measure(repoRoot) {
  const dir = join(repoRoot, 'web', 'src');
  const files = await stylesheets(dir);
  const totals = {
    important: 0,
    smallFont: 0,
    transitionAll: 0,
    transitionImplicitAll: 0,
    layoutTransition: 0,
    layoutKeyframes: 0,
    tabularNums: 0,
    radiusPx: 0,
    colourFallback: 0,
    lines: 0,
  };
  const perFile = {};
  const inventory = { important: [], smallFont: [], transitionAll: [], transitionImplicitAll: [], layoutTransition: [], layoutKeyframes: [], radiusPx: [], colourFallback: [] };
  const sources = await Promise.all(files.map((name) => readFile(join(dir, name), 'utf8')));
  // 不随主题变化的根元素块里定义的变量。
  const baseVars = new Set();
  for (const raw of sources)
    for (const block of stripComments(raw).matchAll(/(?:^|[}\s])(?::root|html|body)\s*\{([^{}]*)\}/g))
      for (const variable of block[1].matchAll(/(--[a-z0-9-]+)\s*:/gi)) baseVars.add(variable[1]);
  for (const [index, name] of files.entries()) {
    const raw = sources[index];
    const css = stripComments(raw);
    const line = (offset) => css.slice(0, offset).split('\n').length;
    const file = { important: 0, smallFont: 0, radiusPx: 0, colourFallback: 0, lines: raw.split('\n').length };
    totals.lines += file.lines;
    for (const match of css.matchAll(/var\(\s*(--[a-z0-9-]+)\s*,\s*(?:#[0-9a-f]{3,8}|rgba?\([\d\s.,%\/]+\)|hsla?\([\d\s.,%\/]+\))\s*\)/gi)) {
      if (!baseVars.has(match[1])) continue;
      totals.colourFallback++;
      file.colourFallback++;
      inventory.colourFallback.push({ file: name, line: line(match.index), variable: match[1], value: match[0] });
    }
    for (const match of css.matchAll(/!\s*important/g)) {
      totals.important++;
      file.important++;
      inventory.important.push({ file: name, line: line(match.index) });
    }
    for (const match of css.matchAll(/tabular-nums/g)) totals.tabularNums++;
    const { rules, keyframes } = parseCss(css);
    for (const rule of rules) {
      for (const [from, to] of splitDeclarations(css, rule.start, rule.end)) {
        const text = css.slice(from, to);
        const colon = text.indexOf(':');
        if (colon < 0) continue;
        const prop = text.slice(0, colon).trim().toLowerCase();
        const value = text.slice(colon + 1).trim();
        const offset = from;
        for (const small of fontDeclaration([{ prop, value, offset: 0 }])) {
          totals.smallFont++;
          file.smallFont++;
          inventory.smallFont.push({ file: name, line: line(offset), selector: rule.selector, prop, value: small.value, px: small.px });
        }
        if (/^border(?:-(?:top|bottom)-(?:left|right))?-radius$/.test(prop)) {
          for (const px of value.matchAll(/\d+(?:\.\d+)?px/g)) {
            totals.radiusPx++;
            file.radiusPx++;
            inventory.radiusPx.push({ file: name, line: line(offset), selector: rule.selector, value });
          }
        }
        if (prop === 'transition' || prop === 'transition-property') {
          for (const item of transitionProps(value)) {
            if (item === 'all') {
              totals.transitionAll++;
              inventory.transitionAll.push({ file: name, line: line(offset), selector: rule.selector, value });
            } else if (item === 'none') continue;
            else if (LAYOUT_PROPS.has(item)) {
              totals.layoutTransition++;
              inventory.layoutTransition.push({ file: name, line: line(offset), selector: rule.selector, prop: item });
            }
          }
          if (prop === 'transition' && /^\s*(?:\d|\.)/.test(value)) {
            totals.transitionImplicitAll++;
            inventory.transitionImplicitAll.push({ file: name, line: line(offset), selector: rule.selector, value });
          }
        }
      }
    }
    for (const frame of keyframes) {
      const body = css.slice(frame.start, frame.end);
      for (const match of body.matchAll(/(^|[{;\s])([a-z-]+)\s*:/g)) {
        const prop = match[2];
        if (!LAYOUT_PROPS.has(prop) || /^(top|left|right|bottom|inset)$/.test(prop)) continue;
        if (LAYOUT_PROPS.has(prop)) {
          totals.layoutKeyframes++;
          inventory.layoutKeyframes.push({ file: name, line: line(frame.start + match.index), keyframes: frame.name, prop });
        }
      }
    }
    if (file.important || file.smallFont || file.radiusPx || file.colourFallback) perFile[name] = file;
  }
  return { totals, perFile, inventory };
}

const invokedDirectly = (() => {
  try {
    return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
})();
if (invokedDirectly) {
  const args = process.argv.slice(2);
  const rootArg = args.find((a) => !a.startsWith('--'));
  const repoRoot = resolve(rootArg || join(dirname(fileURLToPath(import.meta.url)), '..', '..'));
  const { totals, perFile, inventory } = await measure(repoRoot);
  const inventoryPath = args.find((a) => a.startsWith('--inventory='))?.slice(12);
  if (inventoryPath) await writeFile(inventoryPath, JSON.stringify(inventory, null, 2));
  if (!args.includes('--json')) {
    console.log(`CSS 行数 ${totals.lines}`);
    console.log(`!important ${totals.important}（显式必需项需逐条判断）`);
    console.log(`<12px 字号 ${totals.smallFont}`);
    console.log(`transition: all ${totals.transitionAll}，省略属性名的隐式 all ${totals.transitionImplicitAll}`);
    console.log(`布局属性过渡 ${totals.layoutTransition}，@keyframes 布局属性 ${totals.layoutKeyframes}`);
    console.log(`tabular-nums ${totals.tabularNums}`);
    console.log(`写死的圆角 ${totals.radiusPx}，颜色回退值 ${totals.colourFallback}`);
    for (const [name, file] of Object.entries(perFile).sort((a, b) => b[1].important - a[1].important || b[1].smallFont - a[1].smallFont))
      console.log(`  ${name.padEnd(34)} !important ${String(file.important).padStart(4)}   <12px ${String(file.smallFont).padStart(4)}   行 ${file.lines}`);
  }
  console.log(JSON.stringify({ important: totals.important, smallFont: totals.smallFont, transitionAll: totals.transitionAll, layoutTransition: totals.layoutTransition, layoutKeyframes: totals.layoutKeyframes, tabularNums: totals.tabularNums, radiusPx: totals.radiusPx, colourFallback: totals.colourFallback }));
}

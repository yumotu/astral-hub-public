import { createHash, randomUUID } from 'node:crypto';
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { unzipSync, zipSync } from 'fflate';

const siteFiles = new Set([
  'index.html',
  'manifest.webmanifest',
  'notifications-sw.js',
  'brand-icon-LICENSE.txt',
  'apple-touch-icon.png',
  'icon-192.png',
  'icon-512.png',
  'icon-maskable-512.png',
  'icon.svg',
  'notification-badge.png',
]);
const staticFiles = [
  /^cards\/(?:[\w-]+\.svg|deck\.json|classic\/(?:[\w-]+\.jpg|sources\.json))$/,
  /^licenses\/(?:astral-hub-LICENSE\.txt|dependencies\.(?:json|txt))$/,
  /^pdfjs\/(?:(?:iccs|cmaps|standard_fonts|wasm)\/)?(?:LICENSE[\w-]*|[\w.-]+\.(?:icc|bcmap|pfb|ttf|js|wasm))$/,
];

// Only the modern static demo targets WOFF2 exclusively. Keep the whole family,
// including all math sizes, and leave unrelated CSS and PDF.js resources alone.
// Let Vite resolve and hash assets after this transformation.
export function demoMathFonts(css, id) {
  if (!id.replaceAll('\\', '/').endsWith('/katex/dist/katex.min.css')) return null;
  const code = css.replace(
    /(url\(fonts\/(KaTeX_[\w-]+)\.woff2\) format\("woff2"\)),url\(fonts\/\2\.woff\) format\("woff"\),url\(fonts\/\2\.ttf\) format\("truetype"\)/g,
    '$1',
  );
  return code === css ? null : { code, map: null };
}

// Bundle only emitted application files and supported static resources. Ignore
// retired pets, obsolete agent downloads, local overrides and build metadata.
export function demoArchive(root, version, emitted) {
  const dist = join(root, 'dist-demo');
  const agent = 'downloads/Astral-Remote-Pi-Agent-' + version + '.zip';
  const files = Object.create(null);
  if (
    !emitted.has('index.html') ||
    ![...emitted].some((file) => /^assets\/full-demo-runtime-[\w-]+\.js$/.test(file))
  )
    throw new Error('缺少演示入口或运行模块。');
  function visit(folder) {
    const dir = join(dist, folder);
    if (!lstatSync(dir).isDirectory()) throw new Error('演示输出目录无效。');
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    )) {
      const file = folder + entry.name;
      if (entry.name.startsWith('.')) continue;
      if (entry.isSymbolicLink()) throw new Error('演示输出含符号链接。');
      if (entry.isDirectory()) {
        if (file !== 'pet') visit(file + '/');
        continue;
      }
      const asset =
        emitted.has(file) &&
        /^assets\/[\w.-]+\.(?:js|css|woff2?|ttf|svg|png|webp|wasm)$/.test(file);
      if (
        !entry.isFile() ||
        !(asset || siteFiles.has(file) || file === agent || staticFiles.some((r) => r.test(file)))
      )
        continue;
      files[file] = readFileSync(join(dist, file));
    }
  }
  visit('');
  for (const file of [
    ...emitted,
    agent,
    'cards/deck.json',
    'licenses/astral-hub-LICENSE.txt',
    'licenses/dependencies.txt',
  ]) {
    if (!file.endsWith('.map') && !files[file]) throw new Error('演示包缺少资源 ' + file);
  }
  const bytes = zipSync(files, { level: 9, mtime: new Date(2020, 0, 1) });
  const entries = unzipSync(bytes);
  if (
    Object.keys(entries).length !== Object.keys(files).length ||
    Object.keys(files).some((file) => !files[file].equals(entries[file]))
  )
    throw new Error('演示包逐文件复核失败。');
  return {
    bytes,
    count: Object.keys(entries).length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  // Set before Vite loads the project. Never package a previously built login-enabled dist.
  process.env.VITE_FORCE_FULL_DEMO = '1';
  const { build } = await import('vite');
  const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
  const built = await build({
    plugins: [{ name: 'demo-math-fonts', enforce: 'pre', transform: demoMathFonts }],
    build: { outDir: '../dist-demo' },
  });
  const emitted = new Set(
    [built].flat().flatMap((bundle) => bundle.output.map((file) => file.fileName)),
  );
  const { bytes, count, sha256 } = demoArchive(process.cwd(), version, emitted);
  const dir = join('release', 'demo');
  mkdirSync(dir, { recursive: true });
  const archive = join(dir, 'Astral-Hub-' + version + '-demo.zip');
  const temporary = archive + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temporary, bytes, { flag: 'wx' });
    renameSync(temporary, archive);
  } finally {
    rmSync(temporary, { force: true });
  }
  console.log(JSON.stringify({ archive, files: count, bytes: bytes.length, sha256 }));
}

import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { unzipSync } from 'fflate';
import { demoArchive, demoMathFonts } from '../scripts/package-demo.mjs';

test('demo keeps every KaTeX WOFF2 face with its original styling and paths', () => {
  const url = import.meta.resolve('katex/dist/katex.min.css');
  const css = readFileSync(new URL(url), 'utf8');
  const transformed = demoMathFonts(css, url);
  assert.ok(transformed);
  const faces = (text) => text.match(/url\(fonts\/KaTeX_[\w-]+\.woff2\)/g);
  assert.equal(faces(css).length, 20);
  assert.deepEqual(faces(transformed.code), faces(css));
  assert.doesNotMatch(transformed.code, /\.(woff|ttf)\)/);
  assert.equal(transformed.code, css.replace(/,url\([^()]+\.(?:ttf|woff)\) format\("[^"]+"\)/g, ''));
  assert.equal(demoMathFonts(transformed.code, url), null);
  assert.deepEqual(demoMathFonts(css, url.replaceAll('/', '\\')), transformed);
});

test('demo leaves other sheets, unmatched fallbacks and PDF fonts intact', () => {
  const url = import.meta.resolve('katex/dist/katex.min.css');
  const css = readFileSync(new URL(url), 'utf8');
  assert.equal(demoMathFonts(css, '/app/pdfjs/fonts.css'), null);
  const face = css.slice(0, css.indexOf('}') + 1);
  assert.equal(demoMathFonts(face.replace('Regular.woff)', 'Different.woff)'), url), null);
  assert.equal(demoMathFonts(face.replace('Regular.woff2', 'Regular.ttf'), url), null);
});

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'astral demo package '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const emitted = new Set([
    'index.html',
    'assets/index-abc.js',
    'assets/full-demo-runtime-xyz.js',
    'assets/chunk-x.css',
  ]);
  const expected = [
    ...emitted,
    'cards/deck.json',
    'cards/classic/cups-1.jpg',
    'cards/cups-1.svg',
    'licenses/astral-hub-LICENSE.txt',
    'licenses/dependencies.txt',
    'pdfjs/cmaps/example.bcmap',
    'pdfjs/wasm/LICENSE_OPENJPEG',
    'downloads/Astral-Remote-Pi-Agent-1.2.3.zip',
  ];
  const write = (name) => {
    const target = join(root, 'dist-demo', name);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, '合成内容 ' + name);
  };
  for (const name of expected) write(name);
  return { root, write, emitted, expected };
}

test('static site at archive root is byte-stable and includes current chunks, cards, fonts and notices only', (t) => {
  const { root, write, emitted, expected } = fixture(t);
  const first = demoArchive(root, '1.2.3', emitted);
  for (const name of [
    '.DS_Store',
    'local.json',
    'assets/previous.js',
    'assets/vendor.js.map',
    'pet/image.webp',
    'downloads/Astral-Remote-Pi-Agent-0.0.1.zip',
    'cards/notes.txt',
  ])
    write(name);
  const next = demoArchive(root, '1.2.3', emitted);
  assert.equal(first.sha256, next.sha256);
  assert.equal(first.count, expected.length);
  const files = unzipSync(next.bytes);
  assert.deepEqual(Object.keys(files).sort(), expected.sort());
  for (const name of expected)
    assert.equal(Buffer.from(files[name]).toString(), '合成内容 ' + name);
});

test('missing runtime, entry assets and current agent bundle cannot silently make an incomplete archive', (t) => {
  const { root, emitted } = fixture(t);
  assert.throws(() => demoArchive(root, '1.2.3', new Set(['index.html'])), /演示入口/);
  assert.throws(() => demoArchive(root, '4.5.6', emitted), /缺少资源/);
  emitted.add('assets/missing.js');
  assert.throws(() => demoArchive(root, '1.2.3', emitted), /missing\.js/);
});

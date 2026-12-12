import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('plugin cards expose drag-and-drop ordering with keyboard fallback controls', async () => {
  const read = (name) => readFile(new URL(`../web/src/${name}`, import.meta.url), 'utf8');
  const source = await read('PluginsPage.tsx');
  const main = await read('main.tsx');
  const shelf = await read('shell/SidebarPluginShelf.tsx');
  const css = await readFile(new URL('../web/src/plugins.css', import.meta.url), 'utf8');
  const assistantCss = await readFile(new URL('../web/src/assistant-deepseek.css', import.meta.url), 'utf8');

  assert.match(source, /draggable=\{!editor && !wishOpen\}/);
  assert.match(source, /onDragOver=\{\(event\) =>/);
  assert.match(source, /onDrop=\{\(event\) =>/);
  assert.match(source, /将插件 \$\{p\.name\} 上移/);
  assert.match(source, /将插件 \$\{p\.name\} 下移/);
  assert.match(main, /SidebarPluginShelf/);
  assert.match(main, /loadPluginLayout/);
  assert.match(main, /persistPluginLayout/);
  assert.match(shelf, /载入插件/);
  assert.match(shelf, /隐藏插件 \$\{plugin\.name\}/);
  assert.match(shelf, /sidebar-plugin-hidden/);
  assert.match(css, /\.plugin-item-draggable\.is-drag-over/);
  assert.match(css, /\.plugin-drag-handle/);
  assert.match(assistantCss, /\.sidebar-plugin-shelf/);
  assert.match(assistantCss, /\.sidebar-plugin-entry\.is-drag-over/);
});

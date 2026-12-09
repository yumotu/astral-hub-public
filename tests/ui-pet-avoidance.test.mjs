import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = (name) => readFile(new URL(`../web/src/${name}`, import.meta.url), 'utf8');

test('the whale is switched off on phones and each layout still remembers its own choice', async () => {
  const page = await read('PetPage.tsx');
  // 手机布局下不渲染桌宠；停靠的实现保留在 WidePetOverlay 里，重新打开时去掉这一行判断。
  assert.match(page, /export function PetOverlay\(props: PetOverlayProps\) \{\s*const compactLayout = useMediaQuery\(COMPACT_LAYOUT\);[\s\S]*?if \(compactLayout\) return null;\s*return <WidePetOverlay \{\.\.\.props\} \/>;\s*\}/);
  // 旧记录没有 phoneDocked 字段，读取时按停靠处理。
  assert.match(page, /phoneDocked: value\.phoneDocked !== false/);
  assert.match(page, /const docked = compactLayout \? placement\.phoneDocked : placement\.docked;/);
  assert.match(page, /\[compactLayout \? 'phoneDocked' : 'docked'\]: value \}/);
  assert.match(page, /\[compactLayout \? 'phoneDocked' : 'docked'\]: dock,/);
});

test('a floating whale that covers a page control yields and offers a pin to dock', async () => {
  const page = await read('PetPage.tsx');
  const css = await read('pet.css');
  assert.match(page, /data-yielding=\{yielding \? 'true' : undefined\}/);
  assert.match(page, /aria-label="停靠大肥鱼桌宠"/);
  // 在精灵可见范围内取 3×3 个点，看下面是不是控件。
  assert.match(page, /for \(const fx of \[0\.3, 0\.5, 0\.7\]\)/);
  // 页面内容变化时也检测：与弹层检查共用同一个按帧合并的观察器。
  assert.match(page, /syncLayers\(\);\n\s+syncYieldRef\.current\(\);/);
  assert.match(
    css,
    /\.pet-overlay\[data-yielding='true'\] \.pet-overlay-sprite \{\s*opacity: 0\.35;\s*pointer-events: none;/,
  );
});

test('the floating whale can be dragged on phones while the docked tab keeps page scrolling', async () => {
  const css = await read('pet.css');
  const phone = css.slice(css.indexOf('/* 手机：悬浮于底部导航之上，可以拖动'));
  assert.match(phone, /\.pet-overlay-sprite \{[^}]*touch-action: none;/);
  assert.match(phone, /\.pet-overlay\.is-docked \.pet-overlay-sprite \{\s*touch-action: manipulation;/);
  // 手机上停靠的拉签贴住右缘：把悬浮锚点移去它到右缘的距离。
  assert.match(phone, /--pet-dock-x: var\(--pet-anchor-right, 12px\);/);
});

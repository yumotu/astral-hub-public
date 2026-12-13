import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';

const read = (name) => readFile(new URL(`../web/src/${name}`, import.meta.url), 'utf8');
const GROUPS = ['appearance', 'assistant', 'connection', 'notifications', 'account', 'usage'];

test('settings page keeps six groups in order with a directory and a tab row', async () => {
  const page = await read('SettingsPage.tsx');
  assert.deepEqual(
    [...page.matchAll(/^\s+id: '([a-z]+)',$/gm)].map((match) => match[1]),
    GROUPS,
  );
  for (const id of GROUPS) assert.ok(page.includes(`id="st-group-${id}"`), `缺少分组区块 ${id}`);
  // 目录与标签行都按分组清单生成，入口带有分组标识。
  assert.equal(page.match(/data-group=\{group\.id\}/g)?.length, 2);

  const css = await read('settings.css');
  // 宽屏显示左侧目录，不宽于 1100px 显示吸顶的标签行。
  assert.match(css, /@media \(min-width: 1101px\)\s*\{[\s\S]*?\.page-settings \.st-dir\s*\{\s*display: grid;/);
  assert.match(css, /@media \(max-width: 1100px\)\s*\{\s*\.page-settings \.st-tabs\s*\{\s*display: flex;/);
  assert.match(css, /\.page-settings \.st-tabs\s*\{[^}]*position: sticky;[^}]*top: 0;/);
  // 通用规则把 nav 里的按钮拉到整行宽，分组标签要恢复为按内容宽度。
  assert.match(css, /\.page-settings \.st-tab\s*\{[^}]*width: auto;/);
});

test('save feedback is announced inside the card that triggered it', async () => {
  const page = await read('SettingsPage.tsx');
  // 成功提示的容器始终存在，内容变化时读屏软件才会读出；出错提示出现时立即读出。
  assert.match(page, /className=\{`st-feedback\$\{success \? ' is-ok' : ''\}`\} role="status" aria-atomic="true"/);
  assert.match(page, /className="st-feedback is-error" role="alert"/);
  for (const card of ['ai', 'server']) assert.ok(page.includes(`<CardFeedback card="${card}"`));
  // 页面级提示不再出现。
  assert.doesNotMatch(page, /className="(success|error)"/);
});

test('connection entries open the connection group and page entries stay at the top', async () => {
  const main = await read('main.tsx');
  // 导航项与命令面板打开设置页顶部，含星屿设置在内的五处连接入口直达「连接与服务」。
  assert.equal(main.match(/navigate\('settings'\)/g)?.length, 2);
  assert.equal(main.match(/navigate\('settings', 'connection'\)/g)?.length, 5);
  assert.match(main, /onOpenConnection: \(\) => navigate\('settings', 'connection'\)/);
  assert.match(
    main,
    /aria-label=\{status \? '个人服务器已连接，打开连接设置' : '连接个人服务器'\}\s+onClick=\{\(\) => navigate\('settings', 'connection'\)\}/,
  );
  assert.doesNotMatch(main, /openSettings=\{\(\) => navigate\('settings'\)\}/);
  // 定位到分组时由设置页自己滚动，不再先滚回页面顶部。
  assert.match(main, /if \(p !== 'settings' \|\| !group\) window\.scrollTo\(\{ top: 0, behavior: 'smooth' \}\);/);
  assert.match(main, /groupRequest=\{settingsGroupRequest\}/);
});

test('the two-column settings layout and its styles are gone', async () => {
  const files = (await readdir(new URL('../web/src/', import.meta.url))).filter((name) => /\.(css|tsx)$/.test(name));
  for (const name of files) {
    assert.doesNotMatch(await read(name), /settings-layout|settings-main|connection-principle|sync-card/, `${name} 仍引用旧设置页类名`);
  }
  // 全局加载的设置样式在通用规则之后生效，鱼社专用样式随页面加载。
  const main = await read('main.tsx');
  assert.match(main, /import '\.\/page-kit\.css';[\s\S]*?import '\.\/settings\.css';/);
  assert.doesNotMatch(main, /import '\.\/yushe\.css';/);
  assert.match(await read('YushePage.tsx'), /import '\.\/yushe\.css';/);
});

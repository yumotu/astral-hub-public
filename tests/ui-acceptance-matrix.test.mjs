import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const script = (name) => readFile(new URL(`../scripts/verification/${name}`, import.meta.url), 'utf8');
const source = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('the shell acceptance visits eleven pages and fills the three content pages with seeded data', async () => {
  const shell = await script('shell-ui-browser.mjs');
  const pages = /const PAGES = \[([\s\S]*?)\n\];/.exec(shell)?.[1] ?? '';
  const ids = [...pages.matchAll(/\{ id: '([a-z-]+)'/g)].map((match) => match[1]);
  // 十一个页面 × 五种视口 × 浅深两套主题，共 110 个组合。
  assert.deepEqual(ids, [
    'pi',
    'personal-agent',
    'workspace',
    'social',
    'mail',
    'settings',
    'account',
    'plugins',
    'investment',
    'learning',
    'tarot',
  ]);
  assert.equal(ids.length * 5 * 2, 110);
  // 账号页走侧栏底部的账号按钮，其余页面在 navLocator 里各有一个分支。
  for (const id of ids.filter((id) => id !== 'account'))
    assert.ok(shell.includes(`case '${id}':`), `缺少 ${id} 的导航入口`);
  assert.match(shell, /return sidebar\.locator\('\.sidebar-bottom button\.profile'\);/);
  // 合成数据那一轮同时写入联系人对话、学习记录与塔罗手记；手记要打开同步才会出现在页面里。
  assert.match(shell, /pagesFixture\.seedPages\(\{ app, server, account: owner, dense: seedMode === 'dense' \}\);/);
  assert.match(shell, /if \(autoSync\) localStorage\.setItem\('astral\.settings', JSON\.stringify\(\{ autoSync: true \}\)\);/);
  assert.match(shell, /autoSync: !!seedMode/);
});

test('the desktop shell check starts its own isolated desktop app and never the installed profile', async () => {
  const desktop = await script('desktop-shell-browser.mjs');
  // 桌面外壳复制到临时目录再启动，仓库里的 desktop/ 不被改动。
  assert.match(desktop, /const appDir = await prepareShell\(tempDir\);/);
  assert.match(desktop, /await cp\(distDir, join\(target, 'web'\), \{ recursive: true \}\);/);
  // 用户数据目录是脚本自己建的临时目录，启动后再核对一次。
  assert.match(desktop, /args: \[`--user-data-dir=\$\{profile\}`, appDir\],/);
  assert.match(desktop, /const isolated = \(await realpath\(runtime\.userData\)\) === \(await realpath\(profile\)\);/);
  assert.match(desktop, /if \(!isolated\) issues\.push\(/);
  // 服务器地址只来自进程内启动的离线应用。
  assert.match(desktop, /app = await startOfflineApp\(\{ repoRoot, distDir, /);
  assert.match(desktop, /localStorage\.setItem\('astral\.settings', JSON\.stringify\(\{ url: account\.server \}\)\);/);
  const account = /const account = \{ \.\.\.app\.owner, server: app\.server \};/.exec(desktop)?.[0];
  assert.ok(account, '登录态必须使用离线应用的地址与账号');
});

test('the desktop content security policy allows the fonts the pages embed', async () => {
  const main = await source('desktop/main.cjs');
  // 公式排版库 KaTeX 把一个字体直接写在样式表里；策略要单独允许内嵌字体，其余来源保持不变。
  assert.match(main, /font-src 'self' data:;/);
  assert.match(main, /script-src 'self';/);
  assert.doesNotMatch(main, /font-src[^;]*https/);
});

test('on phones the mail page keeps its original equal side margins', async () => {
  const css = await source('web/src/mail-workspace.css');
  const phone = css.slice(css.indexOf('@media (max-width: 768px)'));
  // 手机端不再显示桌宠，邮件页不需要给拉签让位置，左右边距保持一致。
  assert.match(phone, /\.mail-page \{\s*padding: 8px;\s*\}/);
  assert.doesNotMatch(phone, /\.mail-page \{[^}]*24px/);
});

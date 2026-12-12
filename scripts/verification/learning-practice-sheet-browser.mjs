// Built UI on isolated loopback data. Clipboard writes are intercepted.
// node scripts/verification/learning-practice-sheet-browser.mjs dist /tmp/learning-sheet
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const distDir = resolve(process.argv[2] || 'dist');
const output = resolve(process.argv[3] || '/tmp/learning-sheet');
const button = (scope, name) => scope.getByRole('button', { name, exact: typeof name === 'string' });
const stamp = '2026-12-10T15:00:00Z';
const code = '比较 $x^2$ 与 $y^2$\n```js\nif (x < 2) return y;\n```\n<img src="https://invalid.example/a">\n[查看](https://invalid.example)';
const options = ['丙：1 < 2', '甲：````\n# 原文', '乙：![图片](https://invalid.example/img)'];
const long = '用自己的话说明潮汐的成因。' + '长中文混合内容'.repeat(30) + 'LongWord'.repeat(44);
const row = (id, prompt, choices, revision = 1, title = '潮汐入门') => ({
  lessonId: 'private-course-' + id, questionId: 'private-q1', title, updatedAt: stamp,
  question: { prompt, kind: choices ? 'choice' : 'short', revision, options: choices,
    hint: 'private-hint', referenceAnswer: 'private-reference', explanation: 'private-explanation', correctIndex: 2 },
  wrongCount: 9136, reviewCount: 4234, resolved: false,
  lastAttempt: { questionRevision: revision, id: 'private-attempt', answer: { text: 'private-text' },
    explanation: 'private-detail', feedback: 'private-feedback', score: 37 },
});
const first = row('choice', code, options);
const second = row('short', long);
const older = row('older', '较早的题干');
const replacement = row('choice', '新版题干', options, 2);
const stale = row('stale', '不应使用的旧题');
stale.question.revision = 2;
const mastered = { ...row('mastered', '已掌握记录'), resolved: true };
const other = row('other', '筛选范围之外', null, 1, '其他课程');
const fresh = row('choice', '另一账号的新题目', options);
const forbidden = /private-|9136|4234|不应使用的旧题|已掌握记录|筛选范围之外|提示|反馈|成绩|账号名/;
const report = [];
await mkdir(output, { recursive: true });
const app = await startOfflineApp({ repoRoot, distDir, tag: 'practicesheet' });
let browser;
try {
  browser = await (await loadChromium()).launch({ executablePath: chromePath });
  for (const [width, height] of [[320, 568], [390, 844], [1360, 900]]) {
    for (const mode of ['empty', 'error', 'normal']) await run(width, height, mode);
  }
  await writeFile(resolve(output, 'results.json'), JSON.stringify(report, null, 2));
} finally {
  await browser?.close();
  await app.close();
}

async function run(width, height, mode) {
  const phone = width < 600;
  const context = await browser.newContext({
    viewport: { width, height }, isMobile: phone, hasTouch: phone, reducedMotion: 'reduce',
    serviceWorkers: 'block', acceptDownloads: true,
  });
  await signInContext(context, { ...app, theme: width === 320 ? 'dark' : 'light' });
  await context.addInitScript(() => {
    window.copies = [];
    const createURL = URL.createObjectURL.bind(URL);
    URL.createObjectURL = blob => {
      if (window.rejectFile && blob.type.startsWith('text/markdown')) throw new Error('synthetic refusal');
      return createURL(blob);
    };
    Object.defineProperty(navigator, 'clipboard', { value: {
      async writeText(text) {
        if (window.rejectCopy) throw new DOMException('denied', 'NotAllowedError');
        if (window.deferCopy) await new Promise(resolve => { window.completeCopy = resolve; });
        window.copies.push(text);
      },
    } });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(6500);
  const user = { ...app.owner.user, id: randomUUID(), username: 'second', role: 'user' };
  const errors = [], reads = [], checks = [], files = [], downloads = [];
  let switched = false, failed = mode === 'error';
  page.on('pageerror', e => errors.push(e.message));
  page.on('download', file => downloads.push(file.suggestedFilename()));
  await context.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    const json = (json, status = 200) => route.fulfill({ json, status });
    if (url.origin !== app.server) {
      errors.push('external request');
      return route.abort();
    }
    if (path === '/api/auth/logout') return json({ ok: true });
    if (path === '/api/auth/login') {
      switched = req.postDataJSON().username === 'second';
      return json({ ...app.owner, user });
    }
    if (!path.startsWith('/api/learning/')) return route.continue();
    if (req.method() === 'GET') {
      reads.push(path + url.search);
      if (path === '/api/learning/settings') return json({ maxQuestions: 40 });
      if (path === '/api/learning/lessons') return json({ lessons: [] });
      if (path === '/api/learning/wrong') {
        if (failed) return json({ error: '合成网络失败' }, 503);
        if (mode === 'empty') return json({ items: [] });
        if (switched) return json({ items: [fresh] });
        const cursor = url.searchParams.get('before');
        const include = url.searchParams.get('resolved') === 'include';
        if (cursor && !include) errors.push('filter lost');
        if (mode === 'error' && include) {
          if (cursor) return json({ error: '合成翻页游标已失效' }, 404);
          const items = Array.from({ length: 200 }, (_, i) => ({
            ...row('dense' + i, '练习题 ' + i), resolved: i >= 100,
          }));
          return json({ items, next: 'expired' });
        }
        if (cursor === 'older+1') return json({ items: [second, older], next: 'older+2' });
        if (cursor === 'older+2') return json({ items: [replacement], next: null });
        return json({ items: [first, second, other, stale, ...(include ? [mastered] : [])], next: 'older+1' });
      }
    }
    errors.push(req.method() + ' ' + path);
    return route.abort();
  });
  const root = page.locator('.learning-page');
  const cards = root.locator('.learning-wrong-item');
  const sheet = root.getByRole('region', { name: '错题自测单' });
  const toggle = button(root, '生成自测单');
  const preview = sheet.getByRole('textbox', { name: 'Markdown 预览' });
  const boxes = sheet.getByRole('checkbox');
  const download = button(sheet, '下载 .md');
  const copy = button(sheet, '复制 Markdown');
  const filters = button(root, '筛选学习内容');
  const search = root.getByRole('searchbox', { name: '按题干或课程名查找' });
  const copies = () => page.evaluate(() => window.copies);
  async function enter() {
    await page.locator('.pa-conversation').waitFor();
    if (phone) await button(page.locator('.mobile-bottom-nav'), /^更多/).click();
    await button(page.locator('aside.sidebar'), /^打开插件 学习/).click();
    await root.waitFor();
    const tab = root.locator('#learning-tab-wrong');
    if (await tab.isVisible()) await tab.click();
    else {
      await page.locator('.page-section-trigger').click();
      await page.locator('.page-section-panel.is-open .page-section-item')
        .filter({ has: page.locator('b').getByText('错题本', { exact: true }) }).click();
      await page.locator('.page-section-panel').first().waitFor({ state: 'hidden' });
    }
  }
  async function shot(name) {
    const overflow = await page.evaluate(() => [document.documentElement, ...document.querySelectorAll(
      '.learning-sheet, .learning-wrong-toolbar, .learning-sheet-list, .learning-sheet-row, .learning-sheet-actions, #learning-sheet-preview',
    )].filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className));
    assert.deepEqual(overflow, []);
    await page.screenshot({ path: resolve(output, width + '-' + name + '.png'), animations: 'disabled' });
  }
  async function save(expected) {
    const [file] = await Promise.all([page.waitForEvent('download'), download.click()]);
    const filename = file.suggestedFilename();
    assert.equal(filename, '错题自测单.md');
    const path = resolve(output, width + '-' + files.length + '-' + filename);
    await file.saveAs(path);
    const bytes = await readFile(path);
    assert.deepEqual(bytes, Buffer.from(expected, 'utf8'));
    files.push({ bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
  }
  async function normal() {
    await cards.first().waitFor();
    assert.equal(await sheet.count(), 0);
    await filters.click();
    await page.getByLabel('包含已掌握的题目').check();
    await page.keyboard.press('Escape');
    await cards.filter({ hasText: '已掌握记录' }).waitFor();
    await button(root, '查找错题').click();
    await search.fill('潮汐');
    const editing = cards.filter({ hasText: '用自己的话说明' });
    await button(editing, '重新练习').click();
    const draft = editing.getByLabel('你的回答');
    await draft.fill('private-unsent');
    const before = reads.length;
    await toggle.press('Enter');
    await preview.waitFor();
    assert(await sheet.getByRole('heading').evaluate(el => el === document.activeElement));
    assert.equal(await boxes.count(), 2);
    await sheet.getByText(/不含未加载/).waitFor();
    assert.equal(await sheet.locator('a, img, script, iframe').count(), 0);
    const full = await preview.inputValue();
    assert.doesNotMatch(full, forbidden);
    assert(full.includes(code) && full.includes(long));
    assert(full.indexOf(code) < full.indexOf(long));
    assert(full.includes('A. ' + options[0] + '\nB. ' + options[1] + '\nC. ' + options[2]));
    assert.equal(full.match(/作答：＿/g).length, 2);
    assert.deepEqual(await copies(), []);
    assert.deepEqual(downloads, []);
    await shot('normal');
    await save(full);
    await button(sheet, '清空选择').click();
    assert.equal(await preview.count(), 0);
    assert.equal(await download.count(), 0);
    await boxes.nth(1).press('Space');
    await boxes.first().press('Space');
    assert.equal(await preview.inputValue(), full);
    await boxes.nth(1).uncheck();
    const one = await preview.inputValue();
    assert(one.includes(code) && !one.includes(long));
    await save(one);
    await page.evaluate(() => { window.rejectFile = true; });
    await download.click();
    await sheet.getByText('无法下载，请复制正文。').waitFor();
    await page.evaluate(() => { window.rejectFile = false; });
    assert.equal(downloads.length, 2);
    checks.push('loaded order, current filter, unresolved only, stale version excluded, literal code, two real UTF-8 downloads');

    await page.evaluate(() => { window.rejectCopy = true; });
    await copy.click();
    await sheet.getByText(/无法自动复制/).waitFor();
    assert(await preview.evaluate(el => el === document.activeElement &&
      el.selectionStart === 0 && el.selectionEnd === el.value.length));
    assert.deepEqual(await copies(), []);
    await shot('denied');
    await page.evaluate(() => { window.rejectCopy = false; });
    await copy.click();
    await sheet.getByText('已复制 Markdown').waitFor();
    assert.deepEqual(await copies(), [one]);
    assert.equal(reads.length, before);
    assert.equal(await draft.inputValue(), 'private-unsent');
    assert(!await page.evaluate(text => [sessionStorage, localStorage].some(s =>
      Object.values(s).some(v => v.includes(text) || v.includes('# 错题自测单'))), one));
    checks.push('no automatic copy, intercepted clipboard success/denial, manual selection, no learning requests');

    const more = button(root, '加载更早错题');
    await more.click();
    await sheet.getByText('已选 1 / 3 题').waitFor();
    assert.equal(await preview.inputValue(), one);
    await button(sheet, '全选题目').click();
    assert((await preview.inputValue()).includes('较早的题干'));
    await page.evaluate(() => { window.deferCopy = true; });
    await copy.click();
    await page.waitForFunction(() => !!window.completeCopy);
    await more.click();
    await sheet.getByText(/原选择已失效/).waitFor();
    assert.equal(await preview.count(), 0);
    assert.equal(await download.count(), 0);
    await sheet.scrollIntoViewIfNeeded();
    await shot('expired');
    await button(sheet, '重新选题').click();
    const changed = await preview.inputValue();
    assert(changed.includes('新版题干') && !changed.includes(code));
    await page.evaluate(() => window.completeCopy());
    await page.waitForFunction(() => window.copies.length === 2);
    assert.equal(await sheet.getByText('已复制 Markdown').count(), 0);
    assert.equal(await search.inputValue(), '潮汐');
    assert.equal(await draft.inputValue(), 'private-unsent');
    assert.equal(await more.count(), 0);
    assert.equal(reads.length, before + 2);
    checks.push('pagination without auto-selection, deduplication, revision invalidation, delayed clipboard response ignored');

    await filters.click();
    await page.getByRole('dialog', { name: '筛选学习内容' }).getByRole('combobox', { name: '题型' }).selectOption('choice');
    await page.keyboard.press('Escape');
    await button(sheet, '重新选题').click();
    assert.equal(await boxes.count(), 1);
    assert((await preview.inputValue()).includes('新版题干'));
    await preview.press('Escape');
    assert(await toggle.evaluate(el => {
      const r = el.getBoundingClientRect();
      return el === document.activeElement && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    }));
    await filters.click();
    await page.getByRole('dialog', { name: '筛选学习内容' }).getByRole('combobox', { name: '题型' }).selectOption('');
    await page.keyboard.press('Escape');
    assert.equal(await draft.inputValue(), 'private-unsent');
    await search.fill('不匹配的词');
    await toggle.click();
    await sheet.getByText('当前没有可选的未掌握题目。').waitFor();
    assert.equal(await copy.count(), 0);
    await button(sheet, '关闭自测单').click();
    await search.fill('潮汐');
    await toggle.click();
    await preview.waitFor();
    assert.equal(reads.length, before + 2);
    await page.reload();
    await enter();
    await cards.first().waitFor();
    assert.equal(await sheet.count(), 0);
    await toggle.click();
    await preview.waitFor();
    assert(!((await preview.inputValue()).includes('较早的题干')));
    if (phone) await button(page.locator('.mobile-bottom-nav'), /^更多/).click();
    await page.locator('aside.sidebar .profile').click();
    await button(page, '退出登录').click();
    await page.locator('#account-server').fill(app.server);
    await page.locator('#account-username').fill('second');
    await page.locator('#account-password').fill('Synthetic-Only-2026');
    await page.locator('#account-password').press('Enter');
    await enter();
    await cards.filter({ hasText: '另一账号的新题目' }).waitFor();
    assert.equal(await sheet.count(), 0);
    await toggle.click();
    const newText = await preview.inputValue();
    assert(newText.includes(fresh.question.prompt) && !newText.includes(code) && !newText.includes(long));
    assert.equal(downloads.length, 2);
    checks.push('type and empty filters, Escape focus, draft retained, reload and same-ID account isolation');
  }

  try {
    await page.goto(app.server);
    await enter();
    if (mode === 'normal') await normal();
    else if (mode === 'empty') {
      await root.getByText('错题本是空的').waitFor();
      assert.equal(await toggle.count(), 0);
      await shot(mode);
      checks.push('empty list without export');
    } else {
      await root.getByText('错题本没有加载出来').waitFor();
      assert.equal(await toggle.count(), 0);
      await shot(mode);
      failed = false;
      await button(root, '重新加载').click();
      await cards.first().waitFor();
      await filters.click();
      await page.getByLabel('包含已掌握的题目').check();
      await page.keyboard.press('Escape');
      await root.locator('.learning-wrong-summary').filter({ hasText: '已掌握 100' }).waitFor();
      const toolbar = root.locator('.learning-wrong-toolbar');
      await toolbar.scrollIntoViewIfNeeded();
      await shot('dense');
      assert((await toolbar.boundingBox()).height <= 42, 'toolbar should remain compact with 200 rows');
      await toggle.click();
      await preview.waitFor();
      assert.equal(await boxes.count(), 100);
      await button(root, '加载更早错题').click();
      await sheet.getByText(/错题列表待更新/).waitFor();
      assert.equal(await preview.count(), 0);
      assert.equal(await download.count(), 0);
      await button(root, '重新加载').click();
      await button(sheet, '重新选题').click();
      await preview.waitFor();
      assert.deepEqual(downloads, []);
      assert.deepEqual(await copies(), []);
      checks.push('failure, recovery, compact 200-row toolbar, cursor expiry invalidation and explicit reselection');
    }
    assert.deepEqual(errors, []);
    report.push({ width, mode, checks, reads, files, errors });
    console.log('PASS', width, mode, checks.length, 'checks; bytes', files.map(f => f.bytes));
  } catch (e) {
    console.error(width, mode, checks, reads, errors);
    await page.screenshot({ path: resolve(output, width + '-failure.png') }).catch(() => {});
    throw e;
  } finally {
    await context.close();
  }
}

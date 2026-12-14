import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { builtPaths, checkoutDist, exactButton, openBrowserRun, openSignedInContext, startScenarioApp } from '../lib/browser-fixture.mjs';

// Built UI on isolated loopback data. Clipboard writes are intercepted.
async function learningPracticeSheet(args) {
  const { distDir, output } = builtPaths(args, '/tmp/learning-sheet');
  await using runBrowser = await openBrowserRun(output);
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
  await using app = await startScenarioApp({ distDir, tag: 'practicesheet' });
  let browser;
  {
    browser = await runBrowser.launch();
    for (const [width, height] of [[320, 568], [390, 844], [1360, 900]]) {
      for (const mode of ['empty', 'error', 'normal']) await run(width, height, mode);
    }
    await writeFile(resolve(output, 'results.json'), JSON.stringify(report, null, 2));
  }

  async function run(width, height, mode) {
    const phone = width < 600;
    const context = await openSignedInContext(browser, {
      viewport: { width, height }, isMobile: phone, hasTouch: phone, reducedMotion: 'reduce',
      serviceWorkers: 'block', acceptDownloads: true,
    }, { ...app, theme: width === 320 ? 'dark' : 'light' });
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
}

// Real learning UI on the isolated loopback harness. All learning responses are synthetic.
async function learningWrongFind(args) {
  const { distDir, output } = builtPaths(args, '/tmp/learning-wrong-find');
  await using runBrowser = await openBrowserRun(output);
  const marker = '仅本地检索K097';
  const cursor = 'page+before/one=';
  const stamp = '2026-12-10T15:00:00Z';
  const button = (el, name) => el.getByRole('button', { name, exact: typeof name === 'string' });
  const row = (lessonId, kind, prompt, title = '星空 ＰＩ') => ({
    lessonId, questionId: 'q1', title, updatedAt: lessonId === 'one' ? '2026-11-01T15:00:00Z' : stamp,
    question: { id: 'q1', prompt, kind, revision: 1, ...(kind === 'choice' ? { options: ['选项细节', '第二项'] } : {}) },
    wrongCount: 1, reviewCount: 0, resolved: false,
    lastAttempt: { id: 'old', answer: { text: '历史作答' }, referenceAnswer: '参考答案标记',
      explanation: '解析标记', feedback: '反馈标记', question: { prompt: '旧题干' } },
  });
  const lessons = ['保留课程筛选', '另一课'].map((title, i) => ({
    title, id: 'library-' + i, topic: '主题', status: 'ready', level: 'beginner', createdAt: stamp,
  }));
  await using app = await startScenarioApp({ distDir, tag: 'wrong-find' });
  const results = [];
  let browser;
  {
    browser = await runBrowser.launch();
    for (const [width, height] of [[320, 568], [390, 844], [1360, 900]])
      for (const mode of ['expired', 'review-expired', 'empty', 'error', 'normal']) await run(width, height, mode);
    await writeFile(resolve(output, 'results.json'), JSON.stringify(results, null, 2));
  }

  async function run(width, height, mode) {
    const phone = width < 768;
    const context = await openSignedInContext(browser, {
      viewport: { width, height }, isMobile: phone, hasTouch: phone, reducedMotion: 'reduce', serviceWorkers: 'block',
    }, { ...app, theme: width === 320 ? 'dark' : 'light' });
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    const reads = [], errors = [], checks = [], posts = [];
    const first = row('one', 'short', '火星如何公转');
    const second = row('two', 'choice', '月球 C++ [a.*] 轨道');
    const mastered = { ...row('done', 'short', '已学过的彗星'), resolved: true };
    const older = row('older', 'choice', '太阳风与磁场', '较早课程');
    const other = row('fresh', 'short', '切换后的新题目', '新账号课程');
    const gate = Promise.withResolvers();
    let initialFailure = mode === 'error', failMore = true, switched = false, changed = false;
    const expiry = mode.endsWith('expired');
    let expired = false;
    const user = { ...app.owner.user, id: randomUUID(), username: 'second', role: 'user' };
    page.on('pageerror', error => errors.push(error.message));
    await context.route('**/*', async route => {
      const req = route.request(), url = new URL(req.url()), path = url.pathname;
      const json = (json, status = 200) => route.fulfill({ json, status });
      if (url.origin !== app.server || decodeURIComponent(url.href).includes(marker) || req.postData()?.includes(marker)) {
        errors.push('unexpected request or query leak');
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
        if (path === '/api/learning/lessons') return json({ lessons });
        if (path === '/api/learning/wrong') {
          if (initialFailure) return json({ error: '合成读取故障' }, 503);
          if (mode === 'empty') return json({ items: [] });
          if (switched) return json({ items: [other] });
          const include = url.searchParams.get('resolved') === 'include';
          if (url.searchParams.has('before')) {
            if (expiry) {
              assert.equal(url.searchParams.get('before'), expired ? 'after-refresh' : cursor);
              assert.equal(include, false);
              if (expired) return json({ items: [older], next: null });
              expired = true;
              return json({ error: '错题记录已变化，请刷新后继续。' }, 404);
            }
            if (url.searchParams.get('before') !== cursor || !include) errors.push('lost cursor or filter');
            if (failMore) {
              failMore = false;
              return json({ error: '合成翻页失败' }, 503);
            }
            return json({ items: [older], next: null });
          }
          const items = [first, second, mastered].filter(item => include || !item.resolved);
          return json({ items: expired ? [first] : items, next: changed ? null : expired ? 'after-refresh' : cursor });
        }
        const src = [first, second, older].find(item => path === '/api/learning/lessons/' + item.lessonId);
        if (src) return json({ lesson: { ...lessons[0], id: src.lessonId, questions: [src.question] } });
      }
      if (path === '/api/learning/attempts' && req.method() === 'POST') {
        const data = req.postDataJSON();
        posts.push(data);
        if (posts.length === 1) {
          await gate.promise;
          return json({ error: '合成回执未到' }, 503);
        }
        if (posts.length === 2) return json({ error: '继续核对回执' }, 503);
        if (data.lessonId !== 'two') errors.push('wrong question submitted');
        changed = true;
        first.question = { ...first.question, revision: 2, prompt: '火星换版题干' };
        second.resolved = true;
        return json({ attempt: { ...data, score: 100, passed: true, method: 'exact', correctIndex: 0,
          createdAt: stamp, explanation: '新解析标记', feedback: '合成答对回执', question: second.question } }, 201);
      }
      errors.push(path);
      return route.abort();
    });
    const root = page.locator('.learning-page');
    const cards = root.locator('.learning-wrong-list .learning-wrong-item');
    const input = root.getByRole('searchbox', { name: '按题干或课程名查找' });
    const toggle = button(root, '查找错题');
    const more = button(root, '加载更早错题');
    const filters = button(root, '筛选学习内容');
    const practice = root.locator('.learning-wrong-practice');
    const count = n => page.waitForFunction(n =>
      document.querySelectorAll('.learning-wrong-list .learning-wrong-item').length === n, n);
    async function openFind() {
      await toggle.press('Enter');
      await page.waitForFunction(() => document.activeElement?.type === 'search');
      assert.equal(await input.inputValue(), '');
    }
    async function plugin() {
      if (phone) await button(page.locator('.mobile-bottom-nav'), /^更多/).click();
      await button(page.locator('aside.sidebar'), /^打开插件 学习/).click();
      await root.waitFor();
    }
    async function tab(id, label) {
      const link = root.locator('#learning-tab-' + id);
      if (await link.isVisible()) await link.click();
      else {
        await page.locator('.page-section-trigger').click();
        await page.locator('.page-section-panel.is-open .page-section-item')
          .filter({ has: page.locator('b').getByText(label, { exact: true }) }).click();
        await page.locator('.page-section-panel').first().waitFor({ state: 'hidden' });
      }
    }
    async function shot(name) {
      const overflow = await page.evaluate(() => [document.documentElement, ...document.querySelectorAll(
        '.learning-wrong-toolbar, .learning-wrong-find, .learning-wrong-item, .learning-wrong-practice, .learning-empty',
      )].filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className));
      assert.deepEqual(overflow, []);
      await page.screenshot({ path: resolve(output, width + '-' + name + '.png'), animations: 'disabled' });
    }

    async function recoverExpired() {
      const fromReview = mode === 'review-expired';
      const review = root.locator('.learning-review-card');
      if (fromReview) {
        await tab('review', '今日复习');
        await review.locator('.learning-review-next').click();
      } else {
        await tab('wrong', '错题本');
        await openFind();
        await input.fill('公转');
        await count(1);
        await button(cards, '重新练习').click();
      }
      const answer = (fromReview ? review : practice).getByLabel('你的回答');
      await answer.fill('刷新后保留的练习');
      await more.click();
      await root.getByText(/错题记录已变化/).waitFor();
      const reload = button(root, '重新加载');
      await reload.waitFor();
      assert.equal(await more.count(), 0);
      await shot(mode);
      await reload.click();
      await more.waitFor();
      await more.click();
      await more.waitFor({ state: 'detached' });
      assert.equal(await answer.inputValue(), '刷新后保留的练习');
      if (!fromReview) assert.equal(await input.inputValue(), '公转');
      assert.equal(reads.filter(url => url.includes('before=')).length, 2);
      assert.equal(posts.length, 0);
      checks.push('expired cursor retired, first page reloaded, fresh cursor, draft and search preserved');
    }

    async function normal() {
      await button(root, '查找课程').click();
      const library = root.getByRole('searchbox', { name: '按课程标题或主题查找' });
      await library.fill('保留课程');
      await root.locator('.learning-record-row').getByText('保留课程筛选').waitFor();
      await tab('review', '今日复习');
      const review = root.locator('.learning-review-card');
      await review.locator('.learning-review-next').click();
      await review.getByLabel('你的回答').fill('本轮复习草稿');
      const progress = await review.locator('.learning-review-count').textContent();
      await tab('wrong', '错题本');
      await count(2);
      const before = reads.length;
      await openFind();
      await input.fill('星空　pi');
      await count(2);
      await input.fill('月球 Ｐｉ　ｃ＋＋ [a.*]');
      await count(1);
      assert.match(await cards.innerText(), /月球/);
      await shot('literal');
      for (const value of ['选项细节', '参考答案标记', '解析标记', '反馈标记', '旧题干', '历史作答', '<img src=x>', '本轮复习草稿']) {
        await input.fill(value);
        await count(0);
        assert(!((await root.innerText()).includes(value)));
      }
      await input.press('Escape');
      await count(2);
      const driver = await context.newCDPSession(page);
      await driver.send('Input.imeSetComposition', { text: 'yue', selectionStart: 3, selectionEnd: 3 });
      assert.equal(await input.inputValue(), 'yue');
      assert.equal(await cards.count(), 2);
      await driver.send('Input.insertText', { text: '月球' });
      await driver.detach();
      await count(1);
      await input.press('Escape');
      await input.press('Escape');
      assert(await toggle.evaluate(el => el === document.activeElement));
      await openFind();
      await input.fill('星空');
      await filters.click();
      await page.getByRole('dialog', { name: '筛选学习内容' }).getByRole('combobox', { name: '题型' }).selectOption('choice');
      await page.keyboard.press('Escape');
      await count(1);
      assert.match(await cards.innerText(), /月球/);
      await button(root, '清空关键词').click();
      assert(await input.evaluate(el => el === document.activeElement));
      await count(1);
      await input.fill('火星');
      await count(0);
      assert.equal(reads.length, before);
      assert.equal(posts.length, 0);
      checks.push('literal NFKC, Chinese IME, duplicates, keyboard, kind and no lookup in private content or requests');

      await tab('learn', '知识卡片');
      assert.equal(await library.inputValue(), '保留课程');
      assert.equal(await root.locator('.learning-record-row').count(), 1);
      await tab('review', '今日复习');
      assert.equal(await review.getByLabel('你的回答').inputValue(), '本轮复习草稿');
      assert.equal(await review.locator('.learning-review-count').textContent(), progress);
      await tab('wrong', '错题本');
      assert.equal(await input.inputValue(), '火星');
      await count(0);
      await button(root, '查看全部题型').press('Enter');
      await count(1);
      assert(await input.evaluate(el => el === document.activeElement));
      await filters.click();
      await page.getByRole('dialog', { name: '筛选学习内容' }).getByRole('button', { name: '清除筛选' }).click();
      await count(2);
      assert.equal(await input.inputValue(), '');
      assert.equal(reads.length, before);
      checks.push('independent lesson search and active review progress despite opposite question type');

      await input.fill('彗星');
      await count(0);
      await filters.click();
      await page.getByLabel('包含已掌握的题目').check();
      await page.keyboard.press('Escape');
      await count(1);
      assert.equal(await cards.getAttribute('data-resolved'), 'true');
      await input.fill('较早　磁场');
      await count(0);
      await root.getByText(/还有更早的错题/).waitFor();
      await root.locator('.learning-wrong-summary').filter({ hasText: '仅已加载' }).waitFor();
      await shot('partial');
      await more.click();
      await root.getByText('合成翻页失败').waitFor();
      assert.equal(await input.inputValue(), '较早　磁场');
      await shot('retry');
      await more.click();
      await count(1);
      assert.match(await cards.innerText(), /太阳风/);
      assert.equal(await input.inputValue(), '较早　磁场');
      assert.equal(await more.count(), 0);
      await input.press('Escape');
      await count(4);
      assert.equal(reads.filter(url => url.includes('before=')).length, 2);
      checks.push('include mastered, explicit page two, retry, query and cursor preserved');

      await input.fill('公转');
      await button(cards, '重新练习').click();
      const answer = practice.getByLabel('你的回答');
      const submit = button(practice, '提交答案');
      await answer.fill('未交文字');
      await input.fill('未交文字');
      await count(0);
      assert.equal(await root.locator('textarea').count(), 0);
      await input.fill('公转');
      assert.equal(await answer.inputValue(), '未交文字');
      await submit.click();
      await button(practice, '正在判题').waitFor();
      await input.fill('月球');
      await count(1);
      await input.fill('公转');
      assert(await button(practice, '正在判题').isDisabled());
      await input.fill('月球');
      const response = page.waitForResponse(r => r.url().endsWith('/learning/attempts'));
      gate.resolve();
      await response;
      await input.fill('公转');
      await root.getByText(/合成回执未到/).waitFor();
      assert.equal(await answer.inputValue(), '未交文字');
      await submit.click();
      await root.getByText(/继续核对回执/).waitFor();
      assert.equal(posts.length, 2);
      assert.deepEqual(posts[0], posts[1]);
      checks.push('hidden draft not rendered, pending grade stays locked, retry reuses attempt ID');

      await input.fill('月球');
      await button(cards, '重新练习').click();
      await practice.locator('input').first().press('Space');
      await submit.click();
      await practice.getByText('合成答对回执').waitFor();
      assert.equal(posts.length, 3);
      assert.equal(posts[2].lessonId, 'two');
      await input.fill('新解析标记');
      await count(0);
      assert.doesNotMatch(await root.innerText(), /合成答对回执|选项细节|新解析标记/);
      await input.fill('火星');
      await count(1);
      await practice.getByText('火星换版题干').waitFor();
      assert.equal(await answer.inputValue(), '');
      assert(await submit.isDisabled());
      assert(await page.evaluate(id => Object.values(sessionStorage).some(value => value.includes(id)), posts[0].id));
      await shot('revision');
      checks.push('typed query retained across grading, no stale feedback, new revision cannot use old draft');

      // A passed exercise can leave the pending list. Its receipt is still bound to
      // the submitted question, and must not resurface on answer or feedback terms.
      await filters.click();
      await page.getByLabel('包含已掌握的题目').uncheck();
      await page.keyboard.press('Escape');
      const receipt = root.getByRole('region', { name: '本次练习结果' });
      await count(1);
      assert.equal(await input.inputValue(), '火星');
      assert.equal(await receipt.count(), 0);
      await input.fill('星空 月球');
      await count(0);
      await receipt.getByText('合成答对回执').waitFor();
      await input.fill('新解析标记');
      assert.equal(await receipt.count(), 0);
      assert.doesNotMatch(await root.innerText(), /合成答对回执|新解析标记/);
      await input.press('Escape');
      await receipt.getByText('合成答对回执').waitFor();
      await count(1);
      checks.push('off-list receipt filtered by submitted prompt and title only, restored on clear');

      await input.fill(marker);
      await count(0);
      assert(!await page.evaluate(word => [localStorage, sessionStorage].some(storage =>
        JSON.stringify(storage).includes(word)), marker));
      if (phone) await button(page.locator('.mobile-bottom-nav'), /^更多/).click();
      await page.locator('aside.sidebar .profile').click();
      await button(page, '退出登录').click();
      await page.locator('#account-server').fill(app.server);
      await page.locator('#account-username').fill('second');
      await page.locator('#account-password').fill('Synthetic-Only-2026');
      await page.locator('#account-password').press('Enter');
      await page.locator('.pa-conversation').waitFor();
      await plugin();
      await tab('wrong', '错题本');
      await cards.getByText('切换后的新题目').waitFor();
      await openFind();
      assert.equal(await cards.count(), 1);
      checks.push('keyword not stored or transmitted and cleared after sign-out');
    }

    try {
      await page.goto(app.server);
      await page.locator('.pa-conversation').waitFor();
      await plugin();
      if (expiry) await recoverExpired();
      else if (mode === 'normal') await normal();
      else {
        await tab('wrong', '错题本');
        if (mode === 'empty') {
          await root.getByText('错题本是空的').waitFor();
          assert.equal(await toggle.count(), 0);
          await shot('empty');
          checks.push('empty without search');
        } else {
          await root.getByText('错题本没有加载出来').waitFor();
          await shot('error');
          initialFailure = false;
          await button(root, '重新加载').click();
          await count(2);
          await openFind();
          await input.fill('月球');
          await count(1);
          checks.push('initial failure and explicit retry');
        }
      }
      assert.deepEqual(errors, []);
      results.push({ width, height, mode, checks, reads, attempts: posts.length, errors });
      console.log('PASS', width, mode, checks.length);
    } catch (error) {
      console.error(width, mode, checks, errors);
      await shot('failure').catch(() => {});
      throw error;
    } finally {
      gate.resolve();
      await context.close();
    }
  }
}

// Synthetic list changes and delayed results. No external requests or model calls.
async function learningWrongReceipts(args) {
  const { distDir, output } = builtPaths(args, '/tmp/astral-wrong-edits', checkoutDist);
  await using runBrowser = await openBrowserRun(output);
  await using app = await startScenarioApp({ distDir, tag: 'wrong-edits' });
  const browser = await runBrowser.launch();
  const results = [],
    failures = [];
  const button = (scope, name) => scope.getByRole('button', { name, exact: true });
  const question = (kind, revision, prompt) => ({
    id: 'q1',
    kind,
    revision,
    prompt,
    ...(kind === 'choice'
      ? {
          options:
            revision === 1 ? ['恒星', '行星', '彗星', '卫星'] : ['行星', '恒星', '彗星', '卫星'],
        }
      : {}),
  });
  const row = (id, q) => ({
    lessonId: id,
    questionId: q.id,
    question: q,
    title: '练习 ' + id,
    wrongCount: 1,
    reviewCount: 0,
    resolved: false,
    updatedAt: '2026-12-01T12:00:00Z',
  });

  async function run(width, kind, mode) {
    const mobile = width < 600;
    const ctx = await openSignedInContext(browser, {
      viewport: { width, height: mobile ? 720 : 800 },
      isMobile: mobile,
      hasTouch: mobile,
      reducedMotion: 'reduce',
    }, { ...app, theme: mobile ? 'dark' : 'light' });
    const page = await ctx.newPage();
    page.setDefaultTimeout(5000);
    const errors = [],
      posts = [],
      graded = [];
    const target = row('L', question(kind, 1, '初版问题'));
    const changing = row('M', question('choice', 1, '第二道题'));
    const mismatch = {
      'other-question': { questionId: 'q2' },
      'other-revision': { questionRevision: 2 },
    }[mode];
    const single = mode === 'last' || !!mismatch;
    let rows = single ? [target] : [target, changing];
    page.on('pageerror', (e) => errors.push(e.message));
    await ctx.route(/^https?:/, (route) => {
      const req = route.request(),
        url = new URL(req.url()),
        path = url.pathname;
      const json = (json, status = 200) => route.fulfill({ json, status });
      if (url.origin !== app.server) {
        errors.push('external request');
        return route.abort();
      }
      if (!path.startsWith('/api/learning/')) return route.continue();
      if (req.method() === 'GET') {
        if (path === '/api/learning/lessons') return json({ lessons: [] });
        if (path === '/api/learning/wrong') return json({ items: rows });
        if (path === '/api/learning/settings') return json({ maxQuestions: 40 });
        const record = [target, changing].find((r) => path === '/api/learning/lessons/' + r.lessonId);
        if (record)
          return json({
            lesson: {
              id: record.lessonId,
              title: record.title,
              status: 'ready',
              questions: [record.question],
              attempts: graded.filter((g) => g.lessonId === record.lessonId),
            },
          });
      }
      if (req.method() === 'POST' && path === '/api/learning/attempts') {
        const p = req.postDataJSON();
        posts.push(p);
        if (mode === 'lost' && posts.length === 1) return json({ error: '首版回执未到' }, 503);
        const record = p.lessonId === 'L' ? target : changing;
        const q = record.question;
        if (p.questionRevision !== q.revision) return json({ error: '题目已更新' }, 409);
        const attempt = {
          ...p,
          passed: true,
          score: 100,
          question: q,
          feedback: '已答对 ' + record.lessonId,
          explanation: '恒星自身发光，这是 ' + record.lessonId + ' 的解析。',
          createdAt: new Date().toISOString(),
          ...(q.kind === 'short'
            ? { method: 'ai', referenceAnswer: '太阳', rubric: ['恒星'] }
            : { method: 'exact', correctIndex: q.revision === 1 ? 0 : 1 }),
        };
        if (mismatch && posts.length === 1) return json({ attempt: { ...attempt, ...mismatch } });
        graded.push(attempt);
        if (record === changing) target.question = question(kind, 2, '第二版问题');
        rows = rows.filter((r) => r !== record);
        return json({ attempt }, 201);
      }
      errors.push(req.method() + ' ' + path);
      return route.abort();
    });
    const name = [width, kind, mode].join('-');
    try {
      await page.goto(app.server);
      await page.locator('.pa-conversation').waitFor();
      if (mobile)
        await page.locator('.mobile-bottom-nav').getByRole('button', { name: /^更多/ }).click();
      await page
        .locator('aside.sidebar')
        .getByRole('button', { name: /^打开插件 学习/ })
        .click();
      const root = page.locator('.learning-page');
      await root.waitFor();
      if (await root.locator('#learning-tab-wrong').isVisible())
        await root.locator('#learning-tab-wrong').click();
      else {
        await page.locator('.page-section-trigger').click();
        await page
          .locator('.page-section-panel.is-open .page-section-item')
          .filter({ has: page.locator('b').getByText('错题本', { exact: true }) })
          .click();
      }
      const card = (id) => root.locator('.learning-wrong-item').filter({ hasText: '练习 ' + id });
      const l = card('L'),
        m = card('M');
      const submit = (scope) => button(scope, '提交答案');
      async function answer(index, text) {
        if (kind === 'short') await l.getByLabel('你的回答').fill(text);
        else await l.locator('.learning-option input').nth(index).press('Space');
      }
      await button(l, '重新练习').click();
      if (!single) {
        await answer(1, '首版草稿');
        if (mode === 'lost') {
          await submit(l).click();
          await l.getByText(/首版回执未到/).waitFor();
        }
        await button(m, '重新练习').click();
        await m.locator('.learning-option input').first().press('Space');
        await submit(m).click();
        await l
          .locator('.learning-wrong-practice')
          .getByText('第二版问题', { exact: true })
          .waitFor();
        assert.ok(await submit(l).isDisabled(), 'old submission enabled a different revision');
        if (kind === 'short') assert.equal(await l.getByLabel('你的回答').inputValue(), '');
        else assert.equal(await l.locator('input:checked').count(), 0);
        assert.equal(await l.getByText(/待核对/).count(), 0);
        if (mode === 'lost')
          assert.ok(
            await page.evaluate(
              (id) => Object.values(sessionStorage).some((v) => v.includes(id)),
              posts[0].id,
            ),
            'old pending answer lost',
          );
        await answer(1, '太阳');
      } else await answer(0, '太阳');
      await submit(l).click();
      if (mismatch) {
        await l.getByText(/答题回执不匹配/).waitFor();
        assert.equal(await root.getByRole('region', { name: '本次练习结果' }).count(), 0);
        await submit(l).click();
      }
      await root.getByText('错题本是空的', { exact: true }).waitFor();
      const receipt = root
        .getByRole('region', { name: '本次练习结果' })
        .filter({ hasText: '已答对 L' });
      await receipt.getByText(/100 \/ 100/).waitFor();
      assert.equal(await root.locator('.learning-wrong-item').count(), 0);
      await button(receipt, '查看解析').click();
      await receipt.getByText(/这是 L 的解析/).waitFor();
      assert.ok(
        await receipt.evaluate(
          (el) =>
            el.scrollWidth <= el.clientWidth && document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await page.screenshot({ path: join(output, name + '.png'), animations: 'disabled' });
      assert.equal(posts.length, mode === 'lost' ? 3 : mode === 'last' ? 1 : 2);
      if (mismatch) assert.deepEqual(posts[0], posts[1]);
      else assert.equal(new Set(posts.map((p) => p.id)).size, posts.length);
      assert.equal(posts.at(-1).questionRevision, single ? 1 : 2);
      await button(receipt, '关闭结果').click();
      assert.equal(await receipt.count(), 0);
      if (!single) assert.equal(await root.getByRole('region', { name: '本次练习结果' }).count(), 1);
      assert.deepEqual(errors, []);
      results.push({
        width,
        kind,
        mode,
        attempts: posts.length,
        distinctIds: new Set(posts.map((p) => p.id)).size,
        details: true,
      });
    } finally {
      await ctx.close();
    }
  }
  {
    for (const args of [
      [320, 'choice', 'draft'],
      [390, 'short', 'lost'],
      [1280, 'choice', 'lost'],
      [1280, 'short', 'draft'],
      [390, 'choice', 'last'],
      [390, 'choice', 'other-question'],
      [1280, 'short', 'other-revision'],
    ]) {
      try {
        await run(...args);
      } catch (error) {
        failures.push({ args, error: String(error) });
        console.error(...args, String(error).slice(0, 310));
      }
    }
    await writeFile(
      join(output, 'results.json'),
      JSON.stringify({ results, failures }, null, 2) + '\n',
    );
    assert.deepEqual(failures, []);
    console.log(JSON.stringify(results));
  }
}

// Real built UI and isolated loopback responses only.
async function learningWrongSource(args) {
  const { distDir, output } = builtPaths(args, '/tmp/learning-wrong-source');
  await using runBrowser = await openBrowserRun(output);
  const button = (scope, name) => scope.getByRole('button', { name, exact: typeof name === 'string' });
  const stamp = '2026-12-10T15:00:00Z';
  const row = (lessonId, prompt, questionId = 'q1', revision = 1) => ({
    lessonId, questionId, title: '同名课程', updatedAt: stamp,
    // Like /wrong, these questions have no nested id.
    question: { prompt, kind: 'short', revision, referenceAnswer: '标准答案标记', explanation: '题目解析标记' },
    lastAttempt: { lessonId, questionId, questionRevision: revision, id: 'old',
      answer: { text: '旧作答标记' }, explanation: '上次解析标记', feedback: '反馈标记' },
    wrongCount: 1, reviewCount: 0, resolved: false,
  });
  const first = row('one', '潮汐的成因');
  const old = row('old', '已改版的题', 'q1', 2);
  old.lastAttempt.questionRevision = 1;
  const earlier = row('older', '较早的潮汐记录', 'q2', 2);
  const racing = row('race', '延迟读取的题');
  const initial = [first, old, racing, row('empty', '没有讲解的题'), row('missing', '来源丢失的题'),
    row('wrong-lesson', '课程不一致'), row('wrong-question', '题号不一致'),
    row('revision', '来源版本不一致'), row('denied', '已撤权的题')];
  const sourceText = '## 观察潮汐\n\n**引力与潮汐**之间的关系。\n\n' +
    'LongWord'.repeat(27) + '\n\n~~~js\n' + 'sourceExample'.repeat(15) + '\n~~~\n\n' +
    '|项目|资料一|资料二|资料三|资料四|资料五|资料六|\n|---|---|---|---|---|---|---|\n|示例|一|二|三|四|五|六|\n\n' +
    '![示意图](https://invalid.example/blocked.png)\n\n' + '课堂观察与记录。\n\n'.repeat(24);
  const hidden = /标准答案标记|题目解析标记|旧作答标记|上次解析标记|反馈标记|失配内容|异常正文|已关闭的讲解|切号前的讲解/;
  const results = [];
  await using app = await startScenarioApp({ distDir, tag: 'wrongsource' });
  let browser;
  {
    browser = await runBrowser.launch();
    for (const [width, height] of [[320, 568], [390, 844], [1360, 900]]) await run(width, height);
    await writeFile(resolve(output, 'results.json'), JSON.stringify(results, null, 2));
  }

  async function run(width, height) {
    const phone = width < 600;
    const context = await openSignedInContext(browser, {
      viewport: { width, height }, isMobile: phone, hasTouch: phone, reducedMotion: 'reduce', serviceWorkers: 'block',
    }, { ...app, theme: width === 320 ? 'dark' : 'light' });
    // Deliver late results even if the transport ignores abort. The UI must discard them.
    await context.addInitScript(() => {
      const fetch = window.fetch;
      window.sourceAborts = 0;
      window.fetch = (input, init) => {
        if (String(input).endsWith('/api/learning/lessons/race')) {
          init.signal.addEventListener('abort', () => window.sourceAborts++, { once: true });
          return fetch(input, { ...init, signal: undefined });
        }
        return fetch(input, init);
      };
    });
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    const errors = [], reads = [], details = [], checks = [], writes = [];
    const closeGate = Promise.withResolvers(), switchGate = Promise.withResolvers();
    const user = { ...app.owner.user, id: randomUUID(), username: 'second', role: 'user' };
    let switched = false, retries = 0, races = 0;
    page.on('pageerror', e => errors.push(e.message));
    await context.route('**/*', async route => {
      const req = route.request(), url = new URL(req.url()), path = url.pathname;
      const json = (json, status = 200) => route.fulfill({ json, status });
      if (url.origin !== app.server) {
        errors.push('unexpected external request');
        return route.abort();
      }
      if (path === '/api/auth/logout') return json({ ok: true });
      if (path === '/api/auth/login') {
        switched = req.postDataJSON().username === 'second';
        return json({ ...app.owner, user });
      }
      if (!path.startsWith('/api/learning/')) return route.continue();
      if (req.method() !== 'GET') {
        writes.push(path);
        return route.abort();
      }
      reads.push(path + url.search);
      if (path === '/api/learning/settings') return json({ maxQuestions: 40 });
      if (path === '/api/learning/lessons') return json({ lessons: [] });
      if (path === '/api/learning/wrong') {
        if (switched) return json({ items: [racing] });
        if (url.searchParams.get('before') === 'cursor+1') return json({ items: [earlier], next: 'cursor+2' });
        if (url.searchParams.get('before') === 'cursor+2') return json({ items: [row('last', '最早的题')], next: null });
        return json({ items: initial, next: 'cursor+1' });
      }
      const item = [...initial, earlier].find(i => path === '/api/learning/lessons/' + i.lessonId);
      if (!item || url.search) {
        errors.push(path);
        return route.abort();
      }
      const id = item.lessonId;
      details.push(id);
      const question = { ...item.question, id: item.questionId };
      const show = (explanation, props = {}) => json({ lesson: {
        id, title: item.title, status: 'ready', questions: [question],
        attempts: [item.lastAttempt], explanation, ...props,
      } });
      switch (id) {
        case 'one': return show('第一课的基础概念');
        case 'older':
          if (++retries === 1) return json({ error: '异常正文' }, 503);
          return show(sourceText, { questions: [{ ...question, id: 'q1' }, question] });
        case 'empty': return show('   ');
        case 'missing': return json({ error: '异常正文' }, 404);
        case 'denied': return json({ error: '异常正文' }, 403);
        case 'wrong-lesson': return show('失配内容', { id: first.lessonId });
        case 'wrong-question': return show('失配内容', { questions: [{ ...question, id: 'q2' }] });
        case 'revision': return show('失配内容', { questions: [{ ...question, revision: 2 }] });
        case 'race':
          if (switched) return show('新账号的课堂笔记');
          if (++races === 1) {
            await closeGate.promise;
            return show('已关闭的讲解');
          }
          if (races === 2) return show('重新打开的讲解');
          await switchGate.promise;
          return show('切号前的讲解');
        default: errors.push('unnecessary detail read'); return route.abort();
      }
    });
    const root = page.locator('.learning-page');
    const cards = root.locator('.learning-wrong-item');
    const card = item => cards.filter({ has: page.locator('h2').filter({ hasText: item.question.prompt }) });
    const panel = item => card(item).getByRole('region', { name: '来源讲解' });
    const open = item => button(card(item), '查看讲解');
    const close = item => button(card(item), '收起讲解');
    const search = root.getByRole('searchbox', { name: '按题干或课程名查找' });
    const filters = button(root, '筛选学习内容');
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
      await cards.first().waitFor();
    }
    async function shot(name) {
      const overflow = await page.evaluate(() => [document.documentElement, ...document.querySelectorAll(
        '.learning-wrong-item, .learning-wrong-tools, .learning-wrong-actions, .learning-wrong-source, .learning-wrong-practice',
      )].filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className));
      assert.deepEqual(overflow, []);
      assert.doesNotMatch(await root.textContent(), hidden);
      await page.screenshot({ path: resolve(output, width + '-' + name + '.png'), animations: 'disabled' });
    }
    try {
      await page.goto(app.server);
      await enter();
      assert.deepEqual(details, []);
      await open(first).press('Enter');
      await panel(first).getByText('第一课的基础概念').waitFor();
      assert.deepEqual(details, ['one']);
      await open(initial[3]).click();
      await panel(initial[3]).getByText('这张知识卡片暂无讲解。').waitFor();
      assert(await panel(first).isVisible());
      await shot('empty');
      await close(initial[3]).click();
      await close(first).click();
      for (const [id, message] of [
        ['old', '题目版本已变化'], ['missing', '找不到对应的课程或题目'],
        ['wrong-lesson', '找不到对应的课程或题目'], ['wrong-question', '找不到对应的课程或题目'],
        ['revision', '题目版本已变化'], ['denied', '当前账号无法查看'],
      ]) {
        const item = initial.find(i => i.lessonId === id);
        await open(item).click();
        await panel(item).getByText(new RegExp(message)).waitFor();
        assert.doesNotMatch(await root.textContent(), hidden);
        if (id === 'revision') await shot('outdated');
        await close(item).click();
      }
      assert.deepEqual(details, ['one', 'empty', 'missing', 'wrong-lesson', 'wrong-question', 'revision', 'denied']);
      checks.push('no preload, independent cards, empty, lost access, missing IDs, both revision mismatches, no answer fields');

      await filters.click();
      const kind = page.getByRole('dialog', { name: '筛选学习内容' }).getByRole('combobox', { name: '题型' });
      await kind.selectOption('short');
      await page.keyboard.press('Escape');
      await button(root, '查找错题').click();
      await search.fill('较早 潮汐');
      await button(root, '加载更早错题').click();
      await open(earlier).waitFor();
      assert.equal(await cards.count(), 1);
      await button(card(earlier), '重新练习').click();
      const draft = card(earlier).getByLabel('你的回答');
      await draft.fill('尚未提交的个人草稿');
      const before = reads.length;
      await open(earlier).press('Space');
      const retry = button(panel(earlier), '重试读取讲解');
      await retry.waitFor();
      assert(await retry.evaluate(el => {
        const box = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
      }), 'retry must be reachable above fixed navigation immediately after opening');
      await shot('retry');
      await retry.press('Enter');
      await panel(earlier).locator('strong').filter({ hasText: '引力与潮汐' }).waitFor();
      assert(await close(earlier).evaluate(el => el === document.activeElement));
      await page.keyboard.press('Tab');
      assert(await panel(earlier).evaluate(el => el === document.activeElement && el.scrollHeight > el.clientHeight));
      await shot('normal');
      await page.keyboard.press('Escape');
      assert(await open(earlier).evaluate(el => el === document.activeElement));
      assert.equal(await panel(earlier).count(), 0);
      assert.equal(await draft.inputValue(), '尚未提交的个人草稿');
      assert.equal(await search.inputValue(), '较早 潮汐');
      assert(await button(root, '加载更早错题').isVisible());
      await filters.click();
      assert.equal(await kind.inputValue(), 'short');
      await page.keyboard.press('Escape');
      assert.deepEqual(reads.slice(before), Array(2).fill('/api/learning/lessons/older'));
      assert.equal(await page.evaluate(() => [sessionStorage, localStorage].some(s =>
        JSON.stringify(s).includes('引力与潮汐'))), false);
      const thirdPage = page.waitForResponse(r => new URL(r.url()).searchParams.get('before') === 'cursor+2');
      await button(root, '加载更早错题').click();
      await thirdPage;
      await root.locator('.learning-wrong-summary').filter({ hasText: '仅已加载' }).waitFor({ state: 'detached' });
      assert.equal(new URL(reads.at(-1), app.server).searchParams.get('before'), 'cursor+2');
      assert.equal(await draft.inputValue(), '尚未提交的个人草稿');
      checks.push('503 and explicit source retry only, second page and cursor, Markdown, keyboard, filters and unsent practice draft');

      await search.fill('延迟读取');
      const path = app.server + '/api/learning/lessons/race';
      const start = page.waitForRequest(path);
      await open(racing).click();
      await start;
      await panel(racing).getByText(/正在读取/).waitFor();
      await shot('loading');
      await close(racing).click();
      assert.equal(await panel(racing).count(), 0);
      await open(racing).click();
      await panel(racing).getByText('重新打开的讲解').waitFor();
      await button(card(racing), '重新练习').click();
      const editing = card(racing).getByLabel('你的回答');
      await editing.fill('继续作答中');
      const late = page.waitForResponse(path);
      closeGate.resolve();
      await (await late).finished();
      await page.waitForFunction(() => window.sourceAborts === 1);
      assert(await editing.evaluate(el => el === document.activeElement && el.value === '继续作答中'));
      await panel(racing).getByText('重新打开的讲解').waitFor();
      await search.fill('较早 潮汐');
      assert.equal(await draft.inputValue(), '尚未提交的个人草稿');
      await search.fill('延迟读取');
      await open(racing).waitFor();
      assert.equal(races, 2);
      checks.push('close cancels work, late response ignored after reopening, no read on filter change');

      const startSwitch = page.waitForRequest(path);
      await open(racing).click();
      await startSwitch;
      if (phone) await button(page.locator('.mobile-bottom-nav'), /^更多/).click();
      await page.locator('aside.sidebar .profile').click();
      await button(page, '退出登录').click();
      await page.locator('#account-server').fill(app.server);
      await page.locator('#account-username').fill('second');
      await page.locator('#account-password').fill('Synthetic-Only-2026');
      await page.locator('#account-password').press('Enter');
      await enter();
      assert.equal(await panel(racing).count(), 0);
      await open(racing).click();
      await panel(racing).getByText('新账号的课堂笔记').waitFor();
      const oldResponse = page.waitForResponse(path);
      switchGate.resolve();
      await (await oldResponse).finished();
      await page.waitForFunction(() => window.sourceAborts === 2);
      await panel(racing).getByText('新账号的课堂笔记').waitFor();
      await shot('account');
      checks.push('same lesson and question IDs after account switch, old request aborted and ignored');
      assert.deepEqual(errors, []);
      assert.deepEqual(writes, []);
      assert.equal(retries, 2);
      assert.equal(races, 3);
      results.push({ width, height, checks, reads, details, writes, errors });
      console.log('PASS', width, checks.length, 'groups, detail GETs', details.length, 'learning writes', writes.length);
    } catch (error) {
      console.error(width, checks, details, errors);
      await page.screenshot({ path: resolve(output, width + '-failure.png') }).catch(() => {});
      throw error;
    } finally {
      closeGate.resolve();
      switchGate.resolve();
      await context.close();
    }
  }
}

export const scenarios = {
  'learning-practice-sheet': learningPracticeSheet,
  'learning-wrong-find': learningWrongFind,
  'learning-wrong-receipts': learningWrongReceipts,
  'learning-wrong-source': learningWrongSource,
};

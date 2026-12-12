// Real learning UI on the isolated loopback harness. All learning responses are synthetic.
// node scripts/verification/learning-wrong-find-browser.mjs dist /tmp/learning-wrong-find
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const distDir = resolve(process.argv[2] || 'dist');
const output = resolve(process.argv[3] || '/tmp/learning-wrong-find');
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
await mkdir(output, { recursive: true });
const app = await startOfflineApp({ repoRoot, distDir, tag: 'wrong-find' });
const results = [];
let browser;
try {
  browser = await (await loadChromium()).launch({ executablePath: chromePath });
  for (const [width, height] of [[320, 568], [390, 844], [1360, 900]])
    for (const mode of ['expired', 'review-expired', 'empty', 'error', 'normal']) await run(width, height, mode);
  await writeFile(resolve(output, 'results.json'), JSON.stringify(results, null, 2));
} finally {
  await browser?.close();
  await app.close();
}

async function run(width, height, mode) {
  const phone = width < 768;
  const context = await browser.newContext({
    viewport: { width, height }, isMobile: phone, hasTouch: phone, reducedMotion: 'reduce', serviceWorkers: 'block',
  });
  await signInContext(context, { ...app, theme: width === 320 ? 'dark' : 'light' });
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

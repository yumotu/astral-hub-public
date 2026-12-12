// Real signed-in shell and learning components. All lesson data is synthetic and read-only.
// node scripts/verification/learning-library-find-browser.mjs dist /tmp/learning-library
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const distDir = resolve(process.argv[2] || 'dist');
const output = resolve(process.argv[3] || '/tmp/learning-library');
const marker = '本地查找Q739';
const topic = 'C++ [a.*] <img src=x> & 月球';
const course = (id, title, topic, extra) => ({
  id, title, topic, status: 'ready', level: 'beginner', createdAt: '2026-12-10T15:00:00Z', ...extra,
});
const lessons = [
  course('one', '轨道与速度', '火星的引力'),
  course('two', '轨道与速度', topic, { source: 'explore', level: 'advanced' }),
  course('plan', '尚在生成', '太阳风', { status: 'generating' }),
  course('broken', '异常示例', 'https://example.invalid/' + 'A'.repeat(1700), { status: 'error' }),
];
const old = course('old', '早期课程', '量子隧穿', { source: 'explore' });
const pageOne = Array.from({ length: 100 }, (_, i) => course('page-' + i, '合成课程 ' + i, '力学'));
const astronomy = course('astro', '天文学', '夜空里的恒星');
const cursor = 'page+before/one=';
const question = { id: 'q1', kind: 'short', revision: 1, prompt: '请写下你的想法。' };
const wrong = {
  lessonId: 'wrong', title: '保留这轮复习', questionId: 'q1', question, wrongCount: 1,
  reviewCount: 0, resolved: false, updatedAt: lessons[0].createdAt,
};
const button = (el, name) => el.getByRole('button', { name, exact: typeof name === 'string' });

await mkdir(output, { recursive: true });
const chromium = await loadChromium();
const app = await startOfflineApp({ repoRoot, distDir, tag: 'learninglibrary' });
const results = [];
let browser;
try {
  browser = await chromium.launch({ executablePath: chromePath });
  for (const [width, height] of [[320, 568], [390, 844], [1360, 900]]) {
    for (const mode of ['empty', 'error', 'normal', 'grade', 'wrong-down', 'lessons-down'])
      await verify(width, height, mode);
  }
  await writeFile(resolve(output, 'results.json'), JSON.stringify(results, null, 2));
} finally {
  await browser?.close();
  await app.close();
}

async function verify(width, height, mode) {
  const phone = width < 768;
  const context = await browser.newContext({
    viewport: { width, height }, locale: 'zh-CN', isMobile: phone, hasTouch: phone,
    reducedMotion: 'reduce', serviceWorkers: 'block',
  });
  await signInContext(context, { ...app, theme: width === 320 ? 'dark' : 'light' });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const reads = [], errors = [], checks = [];
  let firstFailure = mode === 'error', olderFailure = true, detailFailure = true;
  let outage = mode.endsWith('-down');
  const grades = [];
  let second = false;
  const user = { ...app.owner.user, id: randomUUID(), username: 'second', role: 'user' };
  page.on('pageerror', error => errors.push(error.message));
  await context.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    const json = (json, status = 200) => route.fulfill({ json, status });
    if (url.origin !== app.server || decodeURIComponent(url.href).includes(marker) ||
        req.postData()?.includes(marker)) {
      errors.push('unexpected request or query leak');
      return route.abort();
    }
    if (path === '/api/auth/logout') return json({ ok: true });
    if (path === '/api/auth/login') {
      second = req.postDataJSON().username === 'second';
      return json({ ...app.owner, user: second ? user : app.owner.user });
    }
    if (!path.startsWith('/api/learning/')) return route.continue();
    reads.push(path + url.search);
    if (mode === 'grade' || mode.endsWith('-down')) {
      if (req.method() === 'GET' && path === '/api/learning/wrong')
        return outage && mode === 'wrong-down' ? json({error: '错题暂不可用'}, 503) : json({items: [wrong]});
      if (req.method() === 'GET' && path === '/api/learning/lessons') {
        if (outage && mode === 'lessons-down') return json({error: '课程暂不可用'}, 503);
        if (!url.search) return json({ lessons: pageOne, next: cursor });
        assert.equal(url.searchParams.get('before'), cursor);
        return json({ lessons: [astronomy], next: null });
      }
      if (req.method() === 'GET' && path === '/api/learning/lessons/astro')
        return json({ lesson: { ...astronomy, explanation: '恒星的光', questions: [question], attempts: grades } });
      if (req.method() === 'POST' && path === '/api/learning/attempts') {
        const answer = req.postDataJSON();
        assert.equal(answer.lessonId, 'astro');
        const attempt = { ...answer, score: 100, passed: true, feedback: '恒星答对了',
          method: 'ai', createdAt: new Date().toISOString(), explanation: '太阳能自行发光。',
          referenceAnswer: '太阳', rubric: ['恒星自身发光'] };
        grades.push(attempt);
        return json({ attempt }, 201);
      }
    }
    if (req.method() === 'GET') {
      if (path === '/api/learning/settings') return json({ maxQuestions: 40 });
      if (path === '/api/learning/wrong') return json({ items: mode === 'normal' ? [wrong] : [] });
      if (path === '/api/learning/lessons') {
        if (url.searchParams.has('before')) {
          if (url.searchParams.get('before') !== cursor || url.searchParams.size !== 1)
            errors.push('unexpected pagination parameters');
          if (olderFailure) {
            olderFailure = false;
            return json({ error: '更早记录读取中断' }, 503);
          }
          return json({ lessons: [old], next: null });
        }
        if (firstFailure) return json({ error: '记录读取中断' }, 503);
        if (mode === 'empty') return json({ lessons: [] });
        if (second) return json({ lessons: [course('other', '另一个账号', '另一个主题')] });
        return json({ lessons, next: cursor });
      }
      const row = [...lessons, old].find(l => path === '/api/learning/lessons/' + l.id);
      if (row) {
        if (row.id === 'two' && detailFailure) {
          detailFailure = false;
          return json({ error: '详情读取中断' }, 503);
        }
        return json({ lesson: { ...row, explanation: '合成讲解 ' + row.id, questions: [question], attempts: [] } });
      }
    }
    errors.push(req.method() + ' ' + path);
    return route.abort();
  });

  const root = page.locator('.learning-page');
  const list = root.locator('.learning-records');
  const rows = list.locator('.learning-record-row');
  const input = list.getByRole('searchbox', { name: '按课程标题或主题查找' });
  const toggle = button(list, '查找课程');
  const explore = button(list, '来自探索');
  const earlier = button(list, '加载更早学习记录');
  const title = root.locator('#learning-lesson-title');
  const reply = root.locator('.learning-lesson').getByLabel('你的回答');
  const filters = button(root, '筛选学习内容');
  const count = async n => {
    await page.waitForFunction(n => document.querySelectorAll('.learning-record-row').length === n, n);
  };
  async function plugin() {
    if (phone) await button(page.locator('.mobile-bottom-nav'), /^更多/).click();
    await button(page.locator('aside.sidebar'), /^打开插件 学习/).click();
    await list.waitFor();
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
    await list.evaluate(node => node.scrollIntoView({ block: 'start' }));
    await page.evaluate(() => window.scrollBy(0, -66));
    const overflow = await page.evaluate(() => [document.documentElement, ...document.querySelectorAll(
      '.learning-records, .learning-record-row, .learning-library-head, .learning-library-find, .learning-empty',
    )].filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className));
    assert.deepEqual(overflow, []);
    await page.screenshot({ path: resolve(output, width + '-' + name + '.png'), animations: 'disabled' });
  }
  async function search() {
    await toggle.press('Enter');
    await page.waitForFunction(() => document.activeElement?.type === 'search');
    assert.equal(await input.inputValue(), '');
  }
  async function normal() {
    await count(4);
    const before = reads.length;
    await search();
    await input.fill('轨道');
    await count(2);
    assert.equal(await rows.nth(0).locator('b').innerText(), await rows.nth(1).locator('b').innerText());
    await input.fill('速度 c++ [a.*] <img');
    await count(1);
    assert.equal(await rows.locator('.learning-library-topic').textContent(), topic);
    assert.equal(await list.locator('img').count(), 0);
    await input.press('Enter');
    await shot('literal');
    await input.fill('https');
    await shot('long');
    await input.press('Escape');
    await count(4);
    const driver = await context.newCDPSession(page);
    await driver.send('Input.imeSetComposition', { text: 'yue', selectionStart: 3, selectionEnd: 3 });
    assert.equal(await input.inputValue(), 'yue');
    assert.equal(await rows.count(), 4);
    await driver.send('Input.insertText', { text: '月球' });
    await driver.detach();
    await count(1);
    await input.press('Escape');
    await input.press('Escape');
    assert(await toggle.evaluate(el => el === document.activeElement));
    await search();
    await explore.click();
    await count(1);
    await button(list, '清除条件').click();
    await count(4);
    await explore.click();
    await filters.click();
    assert(await page.getByLabel('只看来自探索').isChecked());
    await page.getByLabel('课程难度').selectOption('beginner');
    await page.keyboard.press('Escape');
    await count(0);
    await earlier.waitFor();
    await shot('combined');
    await button(list, '查看全部卡片').click();
    assert(await input.evaluate(node => node === document.activeElement));
    await count(4);
    assert.equal(reads.length, before, 'typing, composing and clearing must stay local');
    checks.push('literal text, duplicated titles, IME, keyboard, combined filters, no requests');
    await input.fill('轨道');
    await rows.first().click();
    await root.getByText('合成讲解 one').waitFor();
    await reply.fill('未提交的作答');
    const withDetail = reads.length;
    await input.fill('火星之外');
    await count(0);
    await list.getByText(/还有更早的记录/).waitFor();
    await earlier.waitFor();
    await shot('partial');
    assert.equal(await reply.inputValue(), '未提交的作答');
    assert.equal(await title.innerText(), '轨道与速度');
    await input.fill('量子');
    assert.equal(reads.length, withDetail);
    await earlier.click();
    await root.getByText('更早记录读取中断').waitFor();
    assert.equal(await input.inputValue(), '量子');
    await earlier.click();
    await rows.getByText('早期课程').waitFor();
    assert.equal(await earlier.count(), 0);
    assert.equal(await reply.inputValue(), '未提交的作答');
    assert.equal(reads.length, withDetail + 2);
    await input.fill('火星之外');
    await list.getByText('没有匹配的课程', { exact: true }).waitFor();
    await shot('none');
    await button(list, '查看全部卡片').click();
    await count(5);
    checks.push('only explicit pagination, retry, filter applied to new page, original answer retained');
    await input.fill('轨道');
    await rows.nth(1).click();
    await root.getByText('详情读取中断').waitFor();
    await input.fill('隐藏当前');
    await button(root, '重新读取课程').click();
    await root.getByText('合成讲解 two').waitFor();
    assert(await title.evaluate(el => el === document.activeElement));
    assert.equal(await rows.count(), 0);
    assert.deepEqual(reads.filter(path => path.includes('/lessons/')).map(path => path.split('/').at(-1)), ['one', 'two', 'two']);
    checks.push('real ID selection, failed detail retry, focus while filtered out');
    await tab('review', '今日复习');
    const review = root.locator('.learning-review-card');
    await review.locator('.learning-review-next').click();
    await review.getByLabel('你的回答').fill('复习中的答案');
    await tab('learn', '知识卡片');
    await input.fill('太阳风');
    await count(1);
    await tab('review', '今日复习');
    assert.equal(await review.getByLabel('你的回答').inputValue(), '复习中的答案');
    await button(root, '查看探索卡片').click();
    await count(2);
    assert.equal(await list.locator('.learning-source').count(), 2);
    await filters.click();
    await button(page, '清除筛选').click();
    await count(5);
    checks.push('review draft and view-explore shortcut');
    await search();
    await input.fill(marker);
    await count(0);
    assert.equal(await page.evaluate(text => [sessionStorage, localStorage].some(store =>
      JSON.stringify(store).includes(text)), marker), false);
    if (phone) await button(page.locator('.mobile-bottom-nav'), /^更多/).click();
    await page.locator('aside.sidebar .profile').click();
    await button(page, '退出登录').click();
    await page.locator('#account-server').fill(app.server);
    await page.locator('#account-username').fill('second');
    await page.locator('#account-password').fill('Synthetic-Only-2026');
    await page.locator('#account-password').press('Enter');
    await page.locator('.pa-conversation').waitFor();
    await plugin();
    await rows.getByText('另一个账号').waitFor();
    await search();
    assert.equal(await explore.getAttribute('aria-pressed'), 'false');
    checks.push('query never stored or sent, signed-out account cannot affect new session');
  }

  try {
    await page.goto(app.server);
    await page.locator('.pa-conversation').waitFor();
    await plugin();
    if (mode === 'empty') {
      await list.getByText('还没有学习记录').waitFor();
      assert.equal(await toggle.count(), 0);
      await shot('empty');
      checks.push('empty library');
    } else if (mode === 'error') {
      await list.getByText('学习记录没有加载出来').waitFor();
      await shot('failure');
      firstFailure = false;
      await button(list, '重新加载').click();
      await count(4);
      await search();
      await input.fill('火星');
      await count(1);
      checks.push('initial failure and explicit reload');
    } else if (mode === 'lessons-down') {
      await list.getByText('学习记录没有加载出来').waitFor();
      await tab('wrong', '错题本');
      await root.locator('.learning-wrong-list').getByText('保留这轮复习').waitFor();
      await tab('learn', '知识卡片');
      outage = false;
      await button(list, '重新加载').click();
      await count(100);
      assert.equal(reads.filter(x => x === '/api/learning/wrong').length, 1);
      checks.push('lesson failure does not lose or reload healthy wrong answers');
    } else if (mode === 'grade' || mode === 'wrong-down') {
      await count(100);
      await search();
      await input.fill('天文');
      await count(0);
      await earlier.click();
      await count(1);
      await rows.getByText('天文学').waitFor();
      if (mode === 'grade') {
        await rows.first().click();
        await reply.fill('太阳');
        await button(root.locator('.learning-lesson'), '提交答案').click();
        await root.getByText('恒星答对了').first().waitFor();
        assert.equal(grades.length, 1);
        checks.push('grading the 101st lesson preserves search and the loaded second page');
      } else {
        await tab('wrong', '错题本');
        await root.getByText('错题本没有加载出来').waitFor();
        outage = false;
        await button(root.locator('.page-empty'), '重新加载').click();
        await root.locator('.learning-wrong-list').getByText('保留这轮复习').waitFor();
        await tab('learn', '知识卡片');
        checks.push('wrong-list failure and retry retain search and cursor');
      }
      assert.equal(await input.inputValue(), '天文');
      assert.equal(await rows.count(), 1);
      assert.equal(await earlier.count(), 0);
      assert.equal(reads.filter(x => x === '/api/learning/lessons').length, 1);
      await shot(mode);
    } else await normal();
    assert.deepEqual(errors, []);
    results.push({ width, height, mode, reads, checks, errors });
    console.log('PASS', width, mode, checks.length);
  } catch (error) {
    console.error(width, mode, checks, reads, errors);
    await page.screenshot({ path: resolve(output, width + '-failed-' + mode + '.png') }).catch(() => {});
    throw error;
  } finally {
    await context.unrouteAll({ behavior: 'wait' });
    await context.close();
  }
}

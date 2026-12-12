// node scripts/verification/learning-review-browser.mjs dist /tmp/learning-review
// Synthetic account, local server. Only "local" sends a choice answer to the local exact grader.
// All other learning requests are simulated; no AI calls.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const distDir = resolve(process.argv[2] || 'dist');
const output = resolve(process.argv[3] || resolve(tmpdir(), 'learning-review'));
const date = (day) => '2026-11-' + String(day).padStart(2, '0') + 'T08:00:00Z';
const question = (id, prompt) => ({
  id, prompt, revision: 1, kind: 'choice', options: ['太阳', '月亮', '火星', '木星'],
});
const course = (id, title, status = 'ready') => ({
  id, status, title, topic: title, level: 'beginner', source: 'explore',
  createdAt: date(16), choiceCount: 2, shortCount: 0,
});
const mistake = (lessonId, day, title) => ({
  lessonId, title, questionId: 'q1', updatedAt: date(day), wrongCount: day, reviewCount: 0,
  question: question('q1', '哪一个是恒星？'), resolved: false,
});

function fixture(mode) {
  const ready = course('orbit', '从探索保存的太阳系');
  const pending = course('sky', '观星入门', 'generating');
  const failed = course('cloud', '云的形成', 'error');
  const normal = mode === 'normal';
  const lessons = normal ? [ready, pending, failed]
    : mode === 'mastered' ? [ready]
    : mode === 'pending' ? [pending, failed] : [];
  const mistakes = normal ? [mistake('recent', 12, '近期错题'), mistake('old', 1, '较早的错题')]
    : mode === 'revision' ? [mistake('old', 1, '题目版本')]
    : mode === 'short' ? [{ ...mistake('essay', 1, '简答练习'), question: {
      kind: 'short', revision: 1, prompt: '请解释恒星为什么会发光。',
    } }]
    : mode === 'rounds' ? Array.from({ length: 6 }, (_, i) => mistake('item' + i, i + 1, '第 ' + (i + 1) + ' 项'))
    : [];
  const state = {
    failList: mode === 'error', failDetail: normal, failSubmit: normal,
    posts: [], reads: [], unexpected: [], results: [],
  };
  async function respond(route) {
    const req = route.request();
    const path = new URL(req.url()).pathname.slice('/api/learning/'.length);
    const reject = (error) => route.fulfill({ status: 503, json: { error } });
    if (mode === 'local') {
      if (req.method() === 'GET') return route.continue();
      if (path === 'attempts' && req.method() === 'POST' && req.postDataJSON().answer.choiceIndex === 1) {
        state.posts.push(req.postDataJSON());
        return route.continue();
      }
      state.unexpected.push(req.method() + ' ' + path);
      return route.abort();
    }
    if (req.method() === 'GET') {
      state.reads.push(path);
      if (path === 'settings') return route.fulfill({ json: { maxQuestions: 40 } });
      if (path === 'lessons') {
        if (state.failList) return reject('复习记录暂时不可用');
        return route.fulfill({ json: { lessons } });
      }
      if (path === 'wrong') return route.fulfill({ json: { items: mistakes.filter((m) => !m.resolved) } });
      if (path.startsWith('lessons/')) {
        const id = path.split('/')[1];
        const row = mistakes.find((m) => m.lessonId === id);
        const lesson = lessons.find((l) => l.id === id) || { ...course(id, row?.title), source: undefined };
        if (id === ready.id && state.failDetail) {
          state.failDetail = false;
          return reject('探索练习读取失败');
        }
        const questions = row ? [row.question] : [
          question('q1', '已经掌握的题目'), question('q2', '探索练习中哪一个是恒星？'),
        ];
        if (mode === 'mastered') questions.pop();
        const attempts = state.results.filter((r) => r.lessonId === id);
        if (!row) attempts.unshift({
          id: 'mastered', lessonId: id, questionId: 'q1', questionRevision: 1, answer: { choiceIndex: 0 },
          passed: true, method: 'exact', score: 100, feedback: '已掌握', createdAt: date(18), explanation: '恒星',
        });
        return route.fulfill({ json: { lesson: { ...lesson, questions, attempts, explanation: '合成讲解' } } });
      }
    }
    if (req.method() === 'POST' && path === 'attempts') {
      const body = req.postDataJSON();
      state.posts.push(body);
      if (mode === 'revision' && body.questionRevision === 1) {
        mistakes[0].question = { ...mistakes[0].question, revision: 2, prompt: '新版问题' };
        return route.fulfill({ status: 409, json: { error: '题目已更新' } });
      }
      if (state.failSubmit) {
        state.failSubmit = false;
        return reject('判题暂时不可用');
      }
      const passed = body.answer.choiceIndex === 0;
      const attempt = {
        ...body, passed, method: 'exact', correctIndex: 0, score: passed ? 100 : 0,
        createdAt: date(24), explanation: '太阳是一颗恒星。', feedback: passed ? '判断正确' : '再想想发光的原因',
      };
      state.results.push(attempt);
      const mistake = mistakes.find((m) => m.lessonId === body.lessonId);
      if (mistake) Object.assign(mistake, { resolved: passed, lastAttempt: attempt, updatedAt: date(24) });
      return route.fulfill({ json: { attempt } });
    }
    state.unexpected.push(req.method() + ' ' + path);
    return route.abort();
  }
  return { state, respond };
}

async function reviewTab(page) {
  const learn = page.locator('#learning-tab-learn');
  if (await learn.isVisible()) {
    await learn.press('ArrowLeft');
  } else {
    await page.locator('.page-section-trigger').click();
    await page.locator('.page-section-panel.is-open .page-section-item').filter({
      has: page.locator('b').getByText('今日复习', { exact: true }),
    }).click();
    await page.locator('.page-section-panel').first().waitFor({ state: 'hidden' });
  }
  await page.locator('.learning-review').waitFor();
}

async function verify(browser, app, width, height, mode) {
  const context = await browser.newContext({
    viewport: { width, height }, locale: 'zh-CN', reducedMotion: 'reduce', serviceWorkers: 'block',
  });
  const { state, respond } = fixture(mode);
  const name = mode + '-' + width;
  await signInContext(context, { ...app, theme: width === 320 ? 'dark' : 'light' });
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin === app.server) return route.continue();
    state.unexpected.push('external ' + url.origin);
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(6500);
  page.on('pageerror', (err) => state.unexpected.push(err.message));
  await page.route('**/api/learning/**', respond);
  const region = page.getByRole('region', { name: '继续复习' });
  const card = region.locator('.learning-review-card');
  const button = (name) => card.getByRole('button', { name, exact: true });
  const save = async (stage) => {
    const overflow = await page.evaluate(() => {
      const elements = [document.documentElement, ...document.querySelectorAll('.learning-review, .learning-review-card, .learning-q, .learning-review-feedback')];
      return elements.filter((e) => e.clientWidth && e.scrollWidth > e.clientWidth + 1).map((e) => e.className);
    });
    assert.deepEqual(overflow, [], stage + ' overflow');
    await page.screenshot({ path: resolve(output, name + '-' + stage + '.png') });
  };
  async function answer(index) {
    const input = card.locator('.learning-option input').nth(index);
    await input.press('Space');
    assert(await input.isChecked());
  }
  try {
    await page.goto(app.server);
    if (width <= 768) await page.getByRole('navigation', { name: '底部导航' }).getByRole('button', { name: /^更多/ }).click();
    await page.locator('aside.sidebar').getByRole('button', { name: /^打开插件 学习/ }).click();
    await page.locator('.learning-page').waitFor();
    await reviewTab(page);
    if (mode === 'normal') {
      await card.getByText('较早的错题').waitFor();
      assert.match(await card.innerText(), /上次练习.*答错 1 次/);
      assert.equal(state.reads.filter((p) => p.startsWith('lessons/')).length, 0);
      await save('start');
      await button('继续复习').press('Enter');
      await card.locator('.learning-q').waitFor();
      assert(await card.locator('h2').evaluate((node) => document.activeElement === node));
      await answer(0);
      await context.setOffline(true);
      await region.getByText(/网络已断开/).waitFor();
      assert(await button('提交答案').isDisabled());
      await save('offline');
      await context.setOffline(false);
      await region.getByText(/网络已断开/).waitFor({ state: 'hidden' });
      assert.equal(state.posts.length, 0);
      await button('提交答案').press('Enter');
      await card.getByText(/判题暂时不可用/).waitFor();
      await card.getByText(/本轮已答 0 \/ 3/).waitFor();
      assert.equal(state.posts.length, 1);
      await button('提交答案').press('Enter');
      await card.getByText('判断正确').waitFor();
      assert.equal(state.posts.length, 2);
      assert.deepEqual(state.posts[0], state.posts[1], 'retry must reuse attempt id');
      assert.equal(state.posts[0].questionRevision, 1);
      assert.equal(state.posts[0].answer.choiceIndex, 0);
      await card.getByText(/本轮已答 1 \/ 3/).waitFor();
      await button('下一题').press('Enter');
      await card.getByText('近期错题').waitFor();
      await answer(1);
      await button('提交答案').press('Enter');
      await card.getByText('再想想发光的原因').waitFor();
      await card.getByText(/本轮已答 2 \/ 3/).waitFor();
      await button('下一题').press('Enter');
      await card.getByText('探索练习读取失败').waitFor();
      await button('重试读取').click();
      await card.getByText('探索练习中哪一个是恒星？').waitFor();
      assert.match(await card.innerText(), /来自探索.*没练过/);
      await answer(0);
      await button('提交答案').click();
      await card.getByText('本轮完成').waitFor();
      await card.getByText(/本轮已答 3 \/ 3/).waitFor();
      assert.equal(await card.locator('.learning-review-next').count(), 0);
      assert.deepEqual(state.results.map((r) => [r.lessonId, r.questionId]), [
        ['old', 'q1'], ['recent', 'q1'], ['orbit', 'q2'],
      ]);
      await save('complete');
      const explore = page.getByRole('region', { name: '探索复习队列' });
      await explore.getByRole('button', { name: /从探索保存的太阳系/ }).click();
      await page.locator('#learning-lesson-title').filter({ hasText: '从探索保存的太阳系' }).waitFor();
      assert.match(await page.locator('.learning-lesson-meta').innerText(), /来自探索/);
      await reviewTab(page);
      const history = region.locator('details').filter({ hasText: '近期错题' });
      await history.locator('summary').press('Enter');
      await history.getByText(/你的回答 · B. 月亮/).waitFor();
      await history.getByRole('button', { name: '查看解析' }).press('Enter');
      await history.getByText('太阳是一颗恒星。').waitFor();
      await save('history');
      assert.equal(state.posts.length, 4, 'viewing feedback must never grade again');
    } else if (mode === 'local') {
      await card.getByText(/Python 装饰器/).waitFor();
      await button('继续复习').click();
      await card.getByText(/函数定义完成时执行一次/).waitFor();
      assert.equal(state.posts.length, 0);
      await answer(1);
      const grade = page.waitForResponse('**/api/learning/attempts');
      const refresh = page.waitForResponse('**/api/learning/wrong');
      await button('提交答案').click();
      const response = await grade;
      assert.equal(response.status(), 201);
      const { attempt } = await response.json();
      assert.equal(attempt.method, 'exact');
      assert.equal(attempt.passed, true);
      assert.equal((await (await refresh).json()).items.length, 0);
      await card.getByText('本轮完成').waitFor();
      await card.getByText(/100 \/ 100 · 已掌握/).waitFor();
      await button('查看解析').click();
      await card.getByText(/正确答案/).waitFor();
      assert.equal(state.posts.length, 1);
      await save('graded');
    } else if (mode === 'revision') {
      await button('继续复习').click();
      await answer(0);
      await button('提交答案').click();
      await card.getByText(/题目已更新/).waitFor();
      await button('重新读取题目').click();
      await card.getByText('新版问题').waitFor();
      await button('继续复习').click();
      assert(await button('提交答案').isDisabled());
      await answer(0);
      await button('提交答案').click();
      await card.getByText('本轮完成').waitFor();
      assert.deepEqual(state.posts.map((a) => a.questionRevision), [1, 2]);
      assert.notEqual(state.posts[0].id, state.posts[1].id);
    } else if (mode === 'mastered') {
      await button('继续复习').click();
      await region.getByText(/已略过/).waitFor();
      assert.equal(await card.count(), 0);
      assert.equal(state.posts.length, 0);
    } else if (mode === 'short') {
      await button('继续复习').press('Enter');
      await card.getByText(/提交问答题后会使用 AI 判题/).waitFor();
      await card.getByRole('textbox').fill('合成草稿');
      assert(await button('提交答案').isEnabled());
      const changeFilter = async () => {
        await page.getByRole('button', { name: '筛选学习内容' }).click();
        await page.getByRole('dialog', { name: '筛选学习内容' }).getByRole('combobox', { name: '题型' }).selectOption('choice');
        await region.getByText('没有符合筛选条件的题目').waitFor();
        await page.getByRole('button', { name: '清除筛选' }).click();
        await button('继续复习').press('Enter');
      };
      await changeFilter();
      assert.equal(await card.getByRole('textbox').inputValue(), '合成草稿');
      await card.getByRole('textbox').fill('');
      await changeFilter();
      assert.equal(await card.getByRole('textbox').inputValue(), '');
      assert(await button('提交答案').isDisabled());
      assert.equal(state.posts.length, 0);
    } else if (mode === 'rounds') {
      await button('继续复习').click();
      for (let i = 1; i <= 6; i++) {
        await card.getByText('第 ' + i + ' 项').waitFor();
        await answer(1);
        await button('提交答案').click();
        await card.getByText('再想想发光的原因').waitFor();
        const count = i === 6 ? '1 / 1' : i + ' / 5';
        await card.getByText('本轮已答 ' + count + ' 项').waitFor();
        if (i < 6) await button(i === 5 ? '开始下一轮' : '下一题').press('Enter');
      }
      assert.equal(await region.locator('details').count(), 6);
      assert.equal(new Set(state.posts.map((item) => item.lessonId)).size, 6);
      await save('second');
    } else {
      if (mode === 'error') {
        assert.equal(await page.locator('.learning-page').getByRole('button', { name: '重新加载' }).count(), 1);
        await region.getByText('复习记录没有加载出来').waitFor();
        await save('failed');
        state.failList = false;
        await region.getByRole('button', { name: '重新加载' }).click();
      }
      if (mode === 'pending') {
        await region.getByText('探索练习正在生成').waitFor();
        await page.getByText('生成中 · 查看进度').waitFor();
        await page.getByText('生成失败 · 查看说明').waitFor();
      } else await region.getByText('当前没有待复习的题目').waitFor();
      assert.equal(await card.count(), 0);
      assert.equal(state.posts.length, 0);
      await save('rest');
    }
    assert.deepEqual(state.unexpected, []);
    console.log('PASS', name, 'submissions', state.posts.length);
  } catch (error) {
    await page.screenshot({ path: resolve(output, name + '-failure.png') }).catch(() => {});
    console.error(name, await page.locator('.learning-page').allInnerTexts(), state.unexpected);
    throw error;
  } finally {
    await context.close();
  }
}

await mkdir(output, { recursive: true });
const chromium = await loadChromium();
const app = await startOfflineApp({ repoRoot, distDir, tag: 'learningreview', pages: 'normal' });
try {
  const browser = await chromium.launch({ executablePath: chromePath, headless: true });
  try {
    await verify(browser, app, 1360, 900, 'local');
    for (const [width, height] of [[320, 568], [390, 844], [1360, 900]]) {
      for (const mode of ['normal', 'empty', 'error', 'pending', 'rounds', 'mastered', 'short', 'revision'])
        await verify(browser, app, width, height, mode);
    }
  } finally {
    await browser.close();
  }
} finally {
  await app.close();
}

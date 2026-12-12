// Built learning UI, isolated Chrome, loopback and synthetic data only.
// node scripts/verification/learning-next-question-browser.mjs dist /tmp/learning-next
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const distDir = resolve(process.argv[2] || 'dist');
const output = resolve(process.argv[3] || '/tmp/learning-next');
await mkdir(output, { recursive: true });
const app = await startOfflineApp({ repoRoot, distDir, tag: 'nextquiz' });
const results = [];
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const stamp = '2026-12-01T12:00:00Z';
const choice = { kind: 'choice', options: ['光年', '分钟', '小时', '秒'] };
const questions = ['哪一个是距离单位？', '哪个单位等于六十秒？', '写出一种计时方式。', '举一个长度单位。']
  .map((prompt, i) => ({ id: 'q' + (i + 1), prompt, revision: 1, ...(i < 2 ? choice : { kind: 'short' }) }));
const summary = (id, title) => ({ id, title, topic: title, level: 'beginner', status: 'ready', createdAt: stamp });
const courses = [
  summary('lesson', '时间与距离'), summary('complete', '已经作答'), summary('empty', '无练习课程'),
  summary('failed', '读取异常课程'), summary('poll', '等待生成课程'),
];
const attempt = (lessonId, n, passed = true) => ({
  lessonId, id: lessonId + '-' + n, questionId: 'q' + n, questionRevision: 1, score: passed ? 100 : 0,
  passed, createdAt: stamp, feedback: passed ? '已确认作答' : '已确认但答错', explanation: '合成解析',
  ...(n < 3 ? { method: 'exact', correctIndex: n - 1, answer: { choiceIndex: passed ? n - 1 : 3 } }
    : { method: 'ai', answer: { text: '合成答案' }, referenceAnswer: '合成参考' }),
});
let browser;
try {
  browser = await (await loadChromium()).launch({ executablePath: chromePath });
  for (const [width, height] of [[320, 568], [390, 844], [1360, 900]]) await run(width, height);
  await writeFile(resolve(output, 'results.json'), JSON.stringify(results, null, 2));
} finally {
  await browser?.close();
  await app.close();
}

async function run(width, height) {
  const phone = width < 600;
  const context = await browser.newContext({
    viewport: { width, height }, isMobile: phone, hasTouch: phone, serviceWorkers: 'block',
    reducedMotion: width === 390 ? 'no-preference' : 'reduce',
  });
  await signInContext(context, { ...app, theme: width === 320 ? 'dark' : 'light' });
  const page = await context.newPage();
  page.setDefaultTimeout(7000);
  const reads = [], posts = [], writes = [], errors = [], jumps = [], checks = [];
  const delayedGrade = Promise.withResolvers(), delayedDetail = Promise.withResolvers();
  let pollCount = 0, failDetail = true, newGrade;
  page.on('pageerror', e => errors.push(e.message));
  await context.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    const json = (json, status = 200) => route.fulfill({ json, status });
    if (url.origin !== app.server) {
      errors.push('external request');
      return route.abort();
    }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method())) writes.push(req.method() + ' ' + path);
    if (!path.startsWith('/api/learning/')) return route.continue();
    if (req.method() === 'GET') {
      reads.push(path);
      if (path === '/api/learning/settings') return json({ maxQuestions: 40 });
      if (path === '/api/learning/wrong') return json({ items: [] });
      if (path === '/api/learning/lessons') return json({ lessons: courses });
      const course = courses.find(c => path === '/api/learning/lessons/' + c.id);
      if (course) {
        const show = fields => json({ lesson: { ...course, explanation: '用不同单位来描述时间与距离。', ...fields } });
        if (course.id === 'empty') return show({ questions: [] });
        if (course.id === 'complete') return show({ questions, attempts: questions.map((_, i) => attempt(course.id, i + 1, i !== 1)) });
        if (course.id === 'failed') {
          if (failDetail) return json({ error: '合成读取失败' }, 503);
          return show({ questions: questions.slice(2) });
        }
        if (course.id === 'poll') {
          if (++pollCount === 1) return show({ status: 'generating' });
          return show({ questions: [questions[2]] });
        }
        const attempts = [attempt(course.id, 1, false), attempt(course.id, 4)];
        if (!newGrade) return show({ questions, attempts });
        await delayedDetail.promise;
        return show({
          questions: questions.map(q => q.id === 'q2' ? { ...q, revision: 2, prompt: '第二版的单位问题' } : q),
          attempts: [...attempts, newGrade, attempt(course.id, 2)],
        });
      }
    }
    if (path === '/api/learning/attempts' && req.method() === 'POST') {
      const body = req.postDataJSON();
      posts.push(body);
      if (body.questionId === 'q2' && posts.length === 1) {
        await delayedGrade.promise;
        return json({ error: '合成回执待核对' }, 503);
      }
      if (body.questionId === 'q3' && posts.length === 2) {
        newGrade = { ...attempt('lesson', 3), ...body };
        return json({ attempt: newGrade }, 201);
      }
    }
    errors.push(req.method() + ' ' + path);
    return route.abort();
  });

  const root = page.locator('.learning-page');
  const card = root.locator('.learning-lesson');
  const title = card.locator('#learning-lesson-title');
  const next = card.locator('.learning-quiz-next');
  const progress = card.locator('.learning-quiz-progress');
  const row = n => card.locator('.learning-questions > .learning-q').nth(n - 1);
  const open = async id => {
    const name = courses.find(c => c.id === id).title;
    await root.locator('.learning-record-row').filter({ hasText: name }).click();
    if (id === 'failed' && failDetail) return;
    await title.filter({ hasText: name }).waitFor();
    assert(await title.evaluate(el => el === document.activeElement), 'existing lesson heading must retain focus');
  };
  async function shot(label) {
    const overflow = await page.evaluate(() => [document.documentElement,
      ...document.querySelectorAll('.learning-quiz-head, .learning-quiz-resume, .learning-quiz-next, .learning-q'),
    ].filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className));
    assert.deepEqual(overflow, []);
    await page.screenshot({ path: resolve(output, width + '-' + label + '.png'), animations: 'disabled' });
  }
  async function jump(n, action) {
    const control = button(card, '继续答题 · 第 ' + n + ' 题');
    await control.waitFor();
    const beforeWrites = writes.length, requests = reads.length;
    const snapshot = () => page.evaluate(() => JSON.stringify(Object.entries(sessionStorage)
      .filter(([key]) => key.startsWith('astral.learning.view:')).sort()));
    const before = await snapshot();
    if (action === 'click') await control.click();
    else await control.press(action);
    const info = await page.evaluate(() => {
      const current = document.activeElement;
      const bounds = current.getBoundingClientRect();
      const sticky = document.querySelector('.learning-tabbar').getBoundingClientRect();
      const prompt = current.querySelector('.learning-q-prompt');
      return {
        number: Number(current.querySelector('.learning-q-no')?.textContent),
        label: current.getAttribute('aria-label'), top: bounds.top, header: sticky.bottom,
        promptVisible: !!prompt && prompt.getBoundingClientRect().bottom < innerHeight - 56,
      };
    });
    assert.equal(info.number, n);
    assert.match(info.label, new RegExp('^第 ' + n + ' 题'));
    assert(info.top >= info.header - 1 && info.promptVisible, JSON.stringify(info));
    assert.equal(await snapshot(), before);
    assert.equal(reads.length, requests);
    assert.equal(writes.length, beforeWrites);
    jumps.push({ action, focused: info.number, top: info.top, header: info.header, writes: writes.length - beforeWrites });
  }
  try {
    await page.goto(app.server);
    await page.locator('.pa-conversation').waitFor();
    if (phone) await page.locator('.mobile-bottom-nav').getByRole('button', { name: /^更多/ }).click();
    await page.locator('aside.sidebar').getByRole('button', { name: /^打开插件 学习/ }).click();
    await open('lesson');
    await progress.filter({ hasText: '已作答 2 / 4' }).waitFor();
    await shot('normal');
    const picked = row(2).getByRole('radio').nth(1);
    const answer = row(3).getByRole('textbox');
    await jump(2, 'click');
    assert.equal(await row(2).locator('input:checked').count(), 0);
    await picked.check();
    await answer.fill('保留我的简答草稿');
    await jump(2, 'Enter');
    await shot('choice');
    await page.keyboard.press('Tab');
    assert(await picked.evaluate(el => el.checked && el === document.activeElement));
    assert.equal(await answer.inputValue(), '保留我的简答草稿');
    assert.equal(posts.length, 0);
    checks.push('answered including incorrect skipped, choice draft retained, Tab moves to saved answer');

    await button(row(2), '提交答案').click();
    await progress.filter({ hasText: '1 题判题中' }).waitFor();
    await jump(3, 'click');
    await page.keyboard.press('Tab');
    assert(await answer.evaluate(el => el === document.activeElement));
    delayedGrade.resolve();
    await row(2).getByText(/合成回执待核对/).waitFor();
    await progress.filter({ hasText: '1 题待核对' }).waitFor();
    assert(await answer.evaluate(el => el === document.activeElement));
    assert.equal(posts.length, 1);
    assert.deepEqual(posts[0].answer, { choiceIndex: 1 });
    await jump(3, 'Space');
    assert.equal(await answer.inputValue(), '保留我的简答草稿');
    await shot('short');
    checks.push('grading and unknown result skipped, no forced focus on lost receipt');

    await open('complete');
    await progress.filter({ hasText: '已作答 4 / 4' }).waitFor();
    assert.equal(await next.count(), 0);
    await shot('complete');
    await open('empty');
    assert.equal(await next.count(), 0);
    assert.equal(await progress.count(), 0);
    await shot('empty');
    await open('failed');
    await root.getByText('合成读取失败').waitFor();
    assert.equal(await root.locator('.learning-quiz-next').count(), 0);
    await shot('failed');
    failDetail = false;
    await button(root, '重新读取课程').click();
    await title.filter({ hasText: '读取异常课程' }).waitFor();
    assert(await title.evaluate(el => el === document.activeElement));
    await jump(1, 'Enter');
    checks.push('complete, empty and failed hidden, explicit retry and switching courses');

    await open('poll');
    assert.equal(await next.count(), 0);
    const back = button(card, '返回学习记录');
    await back.focus();
    await next.waitFor();
    assert.equal(pollCount, 2);
    assert(await back.evaluate(el => el === document.activeElement));
    checks.push('generating has no target and polling never steals focus');

    await open('lesson');
    await progress.filter({ hasText: '1 题待核对' }).waitFor();
    await row(2).getByText(/上次判题结果待核对/).waitFor();
    assert(await picked.isChecked());
    assert.equal(await answer.inputValue(), '保留我的简答草稿');
    await shot('pending');
    await jump(3, 'Enter');
    assert.equal(posts.length, 1);
    await button(row(3), '提交答案').click();
    await row(3).getByText('已确认作答').waitFor();
    await progress.filter({ hasText: '已作答 3 / 4' }).waitFor();
    assert.equal(await next.count(), 0);
    assert.equal(posts.length, 2);
    assert.deepEqual(posts[1].answer, { text: '保留我的简答草稿' });
    assert.deepEqual(posts.map(p => [p.lessonId, p.questionId, p.questionRevision]),
      [['lesson', 'q2', 1], ['lesson', 'q3', 1]]);
    await shot('all-submitted');
    await back.focus();
    delayedDetail.resolve();
    await row(2).getByText('第二版的单位问题').waitFor();
    assert(await back.evaluate(el => el === document.activeElement));
    assert.equal(await row(2).locator('input:checked').count(), 0);
    assert(!((await progress.innerText()).includes('待核对')));
    assert(await page.evaluate(id => Object.values(sessionStorage).some(s => s.includes(id)), posts[0].id));
    await jump(2, 'click');
    await shot('revision');
    checks.push('restored uncertain attempt, delayed detail, no action until fresh revision, previous attempt ID preserved');
    assert.equal(posts.length, 2);
    assert.deepEqual(errors, []);
    assert.deepEqual(writes.filter(x => x.includes('/api/learning/')), Array(2).fill('POST /api/learning/attempts'));
    const result = { width, height, checks, jumps, writes, manualSubmits: posts.length, errors };
    results.push(result);
    console.log('PASS', width, 'focus', jumps.map(j => j.focused).join(','), 'jump writes', jumps.reduce((n,j) => n+j.writes, 0),
      'manual synthetic submissions', posts.length);
  } catch (error) {
    console.error(width, checks, jumps, errors);
    await shot('failure').catch(() => {});
    throw error;
  } finally {
    delayedGrade.resolve();
    delayedDetail.resolve();
    await context.close();
  }
}

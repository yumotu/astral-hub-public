// Synthetic grading and deliberately lost acknowledgements. No calls to a model.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const distDir = resolve(process.argv[2] || join(repoRoot, 'dist'));
const output = resolve(process.argv[3] || '/tmp/astral-learning-attempts');
await mkdir(output, { recursive: true });
const chromium = await loadChromium();
const app = await startOfflineApp({ repoRoot, distDir, tag: 'practice' });
const report = [];
let browser;
const button = (el, name) => el.getByRole('button', { name, exact: true });
const topic = '行星与恒星';
async function walk(width, height, kind) {
  const mobile = width < 600;
  const context = await browser.newContext({
    viewport: { width, height },
    isMobile: mobile,
    hasTouch: mobile,
    reducedMotion: 'reduce',
  });
  await signInContext(context, { ...app, theme: mobile ? 'dark' : 'light' });
  const page = await context.newPage();
  page.setDefaultTimeout(6500);
  const requests = [],
    generations = [],
    results = [],
    errors = [],
    unexpected = [];
  const question = {
    id: 'q1',
    revision: 1,
    kind,
    prompt: '哪一个是恒星？',
    ...(kind === 'choice' ? { options: ['月亮', '太阳', '火星', '地球'] } : {}),
  };
  const course = {
    id: 'course',
    topic,
    title: topic,
    level: 'beginner',
    status: 'ready',
    createdAt: new Date().toISOString(),
  };
  const attempt = (body, ok) => ({
    ...body,
    score: ok ? 100 : 0,
    feedback: ok ? '回答正确' : '请再想想',
    passed: ok,
    method: kind === 'short' ? 'ai' : 'exact',
    explanation: '太阳是一颗恒星。',
    ...(kind === 'choice'
      ? { correctIndex: 1 }
      : { referenceAnswer: '太阳', rubric: ['恒星自身发光'] }),
    createdAt: new Date().toISOString(),
  });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route(/^https?:/, (route) => {
    const req = route.request(),
      url = new URL(req.url()),
      path = url.pathname;
    const respond = (json, status = 200) => route.fulfill({ json, status });
    if (url.origin !== app.server) {
      unexpected.push(url.origin);
      return route.abort();
    }
    if (!path.startsWith('/api/learning/')) return route.continue();
    if (path === '/api/learning/settings') return respond({ maxQuestions: 40 });
    if (req.method() === 'GET') {
      if (path === '/api/learning/lessons') return respond({ lessons: [course] });
      if (path === '/api/learning/lessons/course')
        return respond({
          lesson: { ...course, questions: [question], attempts: results, explanation: '合成讲解' },
        });
      if (path === '/api/learning/wrong') {
        const last = results.at(-1);
        return respond({
          items:
            !last || last.passed
              ? []
              : [
                  {
                    lessonId: course.id,
                    questionId: 'q1',
                    title: topic,
                    question,
                    lastAttempt: last,
                    wrongCount: results.length,
                    reviewCount: results.length - 1,
                    resolved: false,
                    updatedAt: last.createdAt,
                  },
                ],
        });
      }
      const failed = generations[0];
      if (failed && path === '/api/learning/lessons/' + failed.id)
        return respond({
          lesson: { ...course, ...failed, status: 'error', error: '本次生成失败' },
        });
    }
    if (req.method() === 'POST' && path === '/api/learning/attempts') {
      const body = req.postDataJSON();
      requests.push(body);
      const existing = results.find((row) => row.id === body.id);
      if (existing) return respond({ attempt: existing });
      if (requests.length === 5) return respond({ error: '合成判题待核对' }, 503);
      const result = attempt(body, body.answer.choiceIndex === 1 || body.answer.text === '太阳');
      results.push(result);
      if (requests.length === 1) return respond({ error: '合成判题回执丢失' }, 503);
      return respond({ attempt: result }, 201);
    }
    if (req.method() === 'POST' && path === '/api/learning/lessons') {
      const body = req.postDataJSON();
      generations.push(body);
      if (generations.length === 1) return respond({ error: '合成生成回执丢失' }, 503);
      if (body.id === generations[0].id)
        return respond({ error: '上次生成未完成，请明确新建重试。' }, 409);
      const replay = generations.slice(0, -1).some(g => g.id === body.id);
      return respond(
        { lesson: { ...course, ...body, status: replay ? 'ready' : 'generating', questions: [], attempts: [] } },
        replay ? 200 : 202,
      );
    }
    const generated = generations.slice(2).find(g => path === '/api/learning/lessons/' + g.id);
    if (generated)
      return respond({
        lesson: {
          ...course,
          ...generated,
          title: generated.id === generations[2].id ? '重新生成的讲解' : '同主题的新讲解',
          questions: [],
          attempts: [],
        },
      });
    unexpected.push(path);
    return route.abort();
  });
  const section = page.locator('.learning-page');
  const card = section.locator('.learning-lesson');
  async function tab(id, label) {
    if (await section.locator('#learning-tab-' + id).isVisible())
      await section.locator('#learning-tab-' + id).click();
    else {
      await page.locator('.page-section-trigger').click();
      await page
        .locator('.page-section-panel.is-open .page-section-item')
        .filter({
          has: page.locator('b').getByText(label, { exact: true }),
        })
        .click();
      await page.locator('.page-section-panel').first().waitFor({ state: 'hidden' });
    }
  }
  async function answer(scope, correct) {
    if (kind === 'choice')
      await scope
        .locator('.learning-option input')
        .nth(correct ? 1 : 0)
        .press('Space');
    else await scope.getByLabel('你的回答').fill(correct ? '太阳' : '月亮');
    await button(scope, '提交答案').click();
  }
  try {
    await page.goto(app.server);
    await page.locator('.pa-conversation').waitFor();
    if (mobile)
      await page.locator('.mobile-bottom-nav').getByRole('button', { name: /^更多/ }).click();
    await page
      .locator('aside.sidebar')
      .getByRole('button', { name: /^打开插件 学习/ })
      .click();
    await section.locator('.learning-record-row').first().click();
    await answer(card, false);
    await card.getByText(/合成判题回执丢失/).waitFor();
    await button(card, '提交答案').click();
    await card.getByText('请再想想').first().waitFor();
    assert.deepEqual(requests[0], requests[1]);
    await tab('wrong', '错题本');
    await button(section, '重新练习').click();
    const wrong = section.locator('.learning-wrong-practice');
    await answer(wrong, false);
    await wrong.getByText('请再想想').first().waitFor();
    assert.notEqual(requests[2].id, requests[0].id, 'explicit practice reused a confirmed answer');
    await tab('review', '今日复习');
    const review = section.locator('.learning-review-card');
    await review.locator('.learning-review-next').click();
    await answer(review, true);
    await review.getByText('回答正确').first().waitFor();
    await tab('learn', '知识卡片');
    await card.getByText('回答正确').first().waitFor();
    if (kind === 'choice')
      assert.ok(await card.locator('.learning-option input').nth(1).isChecked());
    else assert.equal(await card.getByLabel('你的回答').inputValue(), '太阳');
    assert.equal(results.length, 3);
    assert.equal(requests.length, 4);
    await page.screenshot({ path: join(output, width + '-' + kind + '.png') });
    await button(card, '重新作答').click();
    await answer(card, false);
    await card.getByText(/合成判题待核对/).waitFor();
    await tab('review', '今日复习');
    await tab('learn', '知识卡片');
    await card.getByText(/上次判题结果待核对/).waitFor();
    assert.equal(await card.locator('.learning-feedback').count(), 0);
    if (kind === 'choice')
      assert.ok(await card.locator('.learning-option input').first().isChecked());
    else assert.equal(await card.getByLabel('你的回答').inputValue(), '月亮');
    await page.screenshot({ path: join(output, width + '-' + kind + '-pending.png') });
    await button(card, '提交答案').click();
    await card.getByText('请再想想').first().waitFor();
    assert.deepEqual(requests[5], requests[4], 'retry after tab switch must reuse the original submission');
    assert.notEqual(requests[4].id, requests[3].id);
    assert.equal(results.length, 4);
    assert.equal(requests.length, 6);
    await button(section, '生成新的讲解').click();
    await section.getByLabel('想学习的知识点').fill('合成生成验收');
    const submit = button(section, '生成讲解与练习');
    await submit.click();
    await section.getByText('合成生成回执丢失').waitFor();
    await submit.click();
    await section
      .locator('[role="alert"]')
      .getByText(/上次生成/)
      .waitFor();
    assert.deepEqual(generations[0], generations[1]);
    await submit.click();
    await section.getByText('重新生成的讲解').first().waitFor();
    assert.notEqual(generations[0].id, generations[2].id);
    assert.equal(generations.length, 3);
    await button(section, '生成新的讲解').click();
    const created = page.waitForResponse(response =>
      response.url().endsWith('/api/learning/lessons') && response.request().method() === 'POST');
    await submit.click();
    await created;
    assert.equal(generations.length, 4);
    assert.notEqual(generations[3].id, generations[2].id, 'ready lesson must not consume another explicit generation');
    assert.deepEqual({ ...generations[3], id: generations[2].id }, generations[2]);
    await card.getByText('同主题的新讲解').first().waitFor();
    assert.deepEqual(unexpected, []);
    assert.deepEqual(errors, []);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    report.push({
      width,
      kind,
      attempts: requests.length,
      distinct: results.length,
      generations: generations.length,
      errors,
      unexpected,
    });
  } catch (e) {
    await page.screenshot({ path: join(output, 'failed-' + width + '-' + kind + '.png') });
    console.error({
      width,
      kind,
      requests: requests.length,
      generations: generations.length,
      errors,
      unexpected,
    });
    throw e;
  } finally {
    await context.close();
  }
}
try {
  browser = await chromium.launch({ executablePath: chromePath, headless: true });
  for (const [width, height] of [
    [1280, 800],
    [390, 844],
  ])
    for (const kind of ['choice', 'short']) await walk(width, height, kind);
} finally {
  await browser?.close();
  await app.close();
  await writeFile(join(output, 'results.json'), JSON.stringify(report, null, 2));
}
console.log(JSON.stringify(report));

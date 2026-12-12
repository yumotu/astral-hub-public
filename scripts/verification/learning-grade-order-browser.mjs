// Real lesson route, including the UUID-keyed resource cache. No external grader.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const output = resolve(process.argv[3] || '/tmp/astral-grade-order');
await mkdir(output, { recursive: true });
const app = await startOfflineApp({ repoRoot, distDir: resolve(process.argv[2] || 'dist'), tag: 'gradeorder' });
const results = [];
const button = (root, name) => root.getByRole('button', { name, exact: true });
let browser;
try {
  browser = await (await loadChromium()).launch({ executablePath: chromePath });
  for (const width of [390, 1280])
    for (const mode of ['late-wrong', 'late-right', 'lost-first', 'lost-retry']) await verify(width, mode);
} finally {
  await browser?.close();
  await app.close();
  await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2));
}

async function verify(width, mode) {
  const phone = width < 600;
  const context = await browser.newContext({
    viewport: { width, height: 844 }, isMobile: phone, hasTouch: phone,
    serviceWorkers: 'block', reducedMotion: 'reduce',
  });
  await signInContext(context, { ...app, theme: phone ? 'dark' : 'light' });
  const page = await context.newPage();
  page.setDefaultTimeout(7000);
  const errors = [], attempts = [], reads = [];
  const release = Promise.withResolvers();
  const late = mode.startsWith('late');
  const course = { id: randomUUID(), title: '星光与光年', topic: '星光', level: 'beginner',
    status: 'ready', createdAt: new Date().toISOString() };
  const question = { id: 'q1', prompt: '光年衡量什么？', revision: 1, kind: 'choice', options: ['时间', '距离'] };
  const path = '/api/learning/lessons/' + course.id;
  let failed = false;
  page.on('pageerror', e => errors.push(e.message));
  await context.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== app.server) {
      errors.push('external request');
      return route.abort();
    }
    const json = (json, status = 200) => route.fulfill({ json, status });
    if (!url.pathname.startsWith('/api/learning/')) return route.continue();
    if (req.method() === 'GET') {
      if (url.pathname === '/api/learning/settings') return json({ maxQuestions: 40 });
      if (url.pathname === '/api/learning/lessons') return json({ lessons: [course] });
      if (url.pathname === '/api/learning/wrong') return json({ items: [] });
      if (url.pathname === path) {
        const count = attempts.length;
        reads.push(count);
        const lesson = { ...course, explanation: '光年是距离单位。', questions: [question], attempts: attempts.slice() };
        if (late && count === 1) await release.promise;
        if (!late && !failed && count === (mode === 'lost-first' ? 1 : 2)) {
          failed = true;
          return json({ error: '合成详情中断' }, 503);
        }
        return json({ lesson });
      }
    }
    if (req.method() === 'POST' && url.pathname === '/api/learning/attempts') {
      const submitted = req.postDataJSON(), passed = submitted.answer.choiceIndex === 1;
      const attempt = { ...submitted, passed, method: 'exact', correctIndex: 1, score: passed ? 100 : 0,
        explanation: '光年表示距离。', feedback: passed ? '准确无误' : '请区分长度和时间',
        submittedAt: new Date().toISOString(), createdAt: new Date().toISOString() };
      attempts.push(attempt);
      return json({ attempt }, 201);
    }
    errors.push(req.method() + ' ' + url.pathname);
    return route.abort();
  });
  const root = page.locator('.learning-page'), card = root.locator('.learning-lesson');
  const choice = card.locator('.learning-option input');
  const tab = async (id, title) => {
    const el = root.locator('#learning-tab-' + id);
    if (await el.isVisible()) return el.click();
    await page.locator('.page-section-trigger').click();
    await page.locator('.page-section-panel.is-open .page-section-item')
      .filter({ has: page.locator('b').getByText(title, { exact: true }) }).click();
  };
  const submit = async n => {
    await choice.nth(n).press('Space');
    await button(card, '提交答案').click();
    await button(card, '重新作答').waitFor();
  };
  const verifyGrade = async n => {
    assert.equal(await card.locator('.learning-option input:checked').count(), 1);
    assert.ok(await choice.nth(n).isChecked(), 'older detail replaced the confirmed choice');
    assert.equal(await card.getByLabel('共 1 题，其中 ' + n + ' 题已掌握').count(), 1);
    assert.equal(await card.locator('.learning-quiz-next').count(), 0);
    await card.getByText(n ? '准确无误' : '请区分长度和时间', { exact: false }).first().waitFor();
  };
  try {
    await page.goto(app.server);
    await page.locator('.pa-conversation').waitFor();
    if (phone) await page.locator('.mobile-bottom-nav').getByRole('button', { name: /^更多/ }).click();
    await page.locator('aside.sidebar').getByRole('button', { name: /^打开插件 学习/ }).click();
    await root.locator('.learning-record-row').first().click();
    const n = mode === 'late-right' ? 0 : 1;
    await choice.first().waitFor();
    const firstRefresh = page.waitForRequest(app.server + path);
    await submit(mode === 'lost-first' ? n : 1 - n);
    await firstRefresh;
    if (mode !== 'lost-first') {
      await button(card, '重新作答').click();
      const second = page.waitForResponse(res => res.url() === app.server + path);
      await submit(n);
      await second;
    }
    if (late) {
      const stale = page.waitForResponse(res => res.url() === app.server + path);
      release.resolve();
      await stale;
      await page.waitForTimeout(200);
    } else await root.getByText(/合成详情中断/).first().waitFor();
    await verifyGrade(n);
    await tab('wrong', '错题本');
    await tab('learn', '知识卡片');
    await choice.first().waitFor();
    await verifyGrade(n);
    if (!late) {
      const recover = page.waitForResponse(res => res.url() === app.server + path && res.ok());
      await button(root, '重新读取课程').click();
      await recover;
      await root.getByText(/合成详情中断/).waitFor({ state: 'hidden' });
      await verifyGrade(n);
    }
    assert.equal(attempts.length, mode === 'lost-first' ? 1 : 2);
    assert.deepEqual(errors, []);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.screenshot({ path: join(output, width + '-' + mode + '.png') });
    results.push({ width, mode, reads, scores: attempts.map(a => a.score), errors });
    console.log('PASS', width, mode, reads, attempts.length);
  } catch (e) {
    console.error({ width, mode, reads, scores: attempts.map(a => a.score), errors });
    await page.screenshot({ path: join(output, width + '-' + mode + '-failed.png') });
    throw e;
  } finally {
    release.resolve();
    await context.close();
  }
}

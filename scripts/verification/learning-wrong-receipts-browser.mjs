// Synthetic list changes and delayed results. No external requests or model calls.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const distDir = resolve(process.argv[2] || join(repoRoot, 'dist'));
const output = resolve(process.argv[3] || '/tmp/astral-wrong-edits');
await mkdir(output, { recursive: true });
const app = await startOfflineApp({ repoRoot, distDir, tag: 'wrong-edits' });
const browser = await (await loadChromium()).launch({ executablePath: chromePath });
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
  const ctx = await browser.newContext({
    viewport: { width, height: mobile ? 720 : 800 },
    isMobile: mobile,
    hasTouch: mobile,
    reducedMotion: 'reduce',
  });
  await signInContext(ctx, { ...app, theme: mobile ? 'dark' : 'light' });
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
try {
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
} finally {
  await browser.close();
  await app.close();
}

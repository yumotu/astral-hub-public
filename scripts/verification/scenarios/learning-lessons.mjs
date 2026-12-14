import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { signInContext } from '../offline-app.mjs';
import { assertNoHorizontalOverflow, builtPaths, checkoutDist, exactButton, openBrowserRun, openSignedInContext, startScenarioApp, writeResults } from '../lib/browser-fixture.mjs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';

// Synthetic grading and deliberately lost acknowledgements. No calls to a model.
async function learningAttempt(args) {
  const { distDir, output } = builtPaths(args, '/tmp/astral-learning-attempts', checkoutDist);
  await using runBrowser = await openBrowserRun(output);
  await using app = await startScenarioApp({ distDir, tag: 'practice' });
  const report = [];
  let browser;
  const topic = '行星与恒星';
  async function walk(width, height, kind) {
    const mobile = width < 600;
    const context = await openSignedInContext(browser, {
      viewport: { width, height },
      isMobile: mobile,
      hasTouch: mobile,
      reducedMotion: 'reduce',
    }, { ...app, theme: mobile ? 'dark' : 'light' });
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
      await exactButton(scope, '提交答案').click();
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
      await exactButton(card, '提交答案').click();
      await card.getByText('请再想想').first().waitFor();
      assert.deepEqual(requests[0], requests[1]);
      await tab('wrong', '错题本');
      await exactButton(section, '重新练习').click();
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
      await exactButton(card, '重新作答').click();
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
      await exactButton(card, '提交答案').click();
      await card.getByText('请再想想').first().waitFor();
      assert.deepEqual(requests[5], requests[4], 'retry after tab switch must reuse the original submission');
      assert.notEqual(requests[4].id, requests[3].id);
      assert.equal(results.length, 4);
      assert.equal(requests.length, 6);
      await exactButton(section, '生成新的讲解').click();
      await section.getByLabel('想学习的知识点').fill('合成生成验收');
      const submit = exactButton(section, '生成讲解与练习');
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
      await exactButton(section, '生成新的讲解').click();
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
      await assertNoHorizontalOverflow(page);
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
    browser = await runBrowser.launch({ headless: true });
    for (const [width, height] of [
      [1280, 800],
      [390, 844],
    ])
      for (const kind of ['choice', 'short']) await walk(width, height, kind);
  } finally {


    await writeResults(output, report);
  }
  console.log(JSON.stringify(report));
}

// Real lesson route, including the UUID-keyed resource cache. No external grader.
async function learningGradeOrder(args) {
  const { distDir, output } = builtPaths(args, '/tmp/astral-grade-order');
  await using runBrowser = await openBrowserRun(output);
  await using app = await startScenarioApp({ distDir, tag: 'gradeorder' });
  const results = [];
  let browser;
  try {
    browser = await runBrowser.launch();
    for (const width of [390, 1280])
      for (const mode of ['late-wrong', 'late-right', 'lost-first', 'lost-retry']) await verify(width, mode);
  } finally {


    await writeResults(output, results);
  }

  async function verify(width, mode) {
    const phone = width < 600;
    const context = await openSignedInContext(browser, {
      viewport: { width, height: 844 }, isMobile: phone, hasTouch: phone,
      serviceWorkers: 'block', reducedMotion: 'reduce',
    }, { ...app, theme: phone ? 'dark' : 'light' });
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
      await exactButton(card, '提交答案').click();
      await exactButton(card, '重新作答').waitFor();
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
        await exactButton(card, '重新作答').click();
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
        await exactButton(root, '重新读取课程').click();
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
}

// Real signed-in shell and learning components. All lesson data is synthetic and read-only.
async function learningLibraryFind(args) {
  const { distDir, output } = builtPaths(args, '/tmp/learning-library');
  await using runBrowser = await openBrowserRun(output);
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

  await using app = await startScenarioApp({ distDir, tag: 'learninglibrary' });
  const results = [];
  let browser;
  {
    browser = await runBrowser.launch();
    for (const [width, height] of [[320, 568], [390, 844], [1360, 900]]) {
      for (const mode of ['empty', 'error', 'normal', 'grade', 'wrong-down', 'lessons-down'])
        await verify(width, height, mode);
    }
    await writeFile(resolve(output, 'results.json'), JSON.stringify(results, null, 2));
  }

  async function verify(width, height, mode) {
    const phone = width < 768;
    const context = await openSignedInContext(browser, {
      viewport: { width, height }, locale: 'zh-CN', isMobile: phone, hasTouch: phone,
      reducedMotion: 'reduce', serviceWorkers: 'block',
    }, { ...app, theme: width === 320 ? 'dark' : 'light' });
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
}

// Built learning UI, isolated Chrome, loopback and synthetic data only.
async function learningNextQuestion(args) {
  const { distDir, output } = builtPaths(args, '/tmp/learning-next');
  await using runBrowser = await openBrowserRun(output);
  await using app = await startScenarioApp({ distDir, tag: 'nextquiz' });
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
  {
    browser = await runBrowser.launch();
    for (const [width, height] of [[320, 568], [390, 844], [1360, 900]]) await run(width, height);
    await writeFile(resolve(output, 'results.json'), JSON.stringify(results, null, 2));
  }

  async function run(width, height) {
    const phone = width < 600;
    const context = await openSignedInContext(browser, {
      viewport: { width, height }, isMobile: phone, hasTouch: phone, serviceWorkers: 'block',
      reducedMotion: width === 390 ? 'no-preference' : 'reduce',
    }, { ...app, theme: width === 320 ? 'dark' : 'light' });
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
}

// Synthetic account, local server. Only "local" sends a choice answer to the local exact grader.
// All other learning requests are simulated; no AI calls.
async function learningReview(args) {
  const { distDir, output } = builtPaths(args, resolve(tmpdir(), 'learning-review'));
  await using runBrowser = await openBrowserRun(output);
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

  await using app = await startScenarioApp({ distDir, tag: 'learningreview', pages: 'normal' });
  {
    const browser = await runBrowser.launch({ headless: true });
    {
      await verify(browser, app, 1360, 900, 'local');
      for (const [width, height] of [[320, 568], [390, 844], [1360, 900]]) {
        for (const mode of ['normal', 'empty', 'error', 'pending', 'rounds', 'mastered', 'short', 'revision'])
          await verify(browser, app, width, height, mode);
      }
    }
  }
}

export const scenarios = {
  'learning-attempt': learningAttempt,
  'learning-grade-order': learningGradeOrder,
  'learning-library-find': learningLibraryFind,
  'learning-next-question': learningNextQuestion,
  'learning-review': learningReview,
};

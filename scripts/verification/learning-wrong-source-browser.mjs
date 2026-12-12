// Real built UI and isolated loopback responses only.
// node scripts/verification/learning-wrong-source-browser.mjs dist /tmp/learning-wrong-source
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const distDir = resolve(process.argv[2] || 'dist');
const output = resolve(process.argv[3] || '/tmp/learning-wrong-source');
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
await mkdir(output, { recursive: true });
const app = await startOfflineApp({ repoRoot, distDir, tag: 'wrongsource' });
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
    viewport: { width, height }, isMobile: phone, hasTouch: phone, reducedMotion: 'reduce', serviceWorkers: 'block',
  });
  await signInContext(context, { ...app, theme: width === 320 ? 'dark' : 'light' });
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

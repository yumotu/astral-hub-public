import { openPaTool } from './pa-controls.mjs';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { chromePath, loadChromium } from './offline-app.mjs';

const dist = resolve(process.argv[2] || 'dist-demo');
const output = resolve(process.argv[3] || 'out/full-demo');
const forced = process.argv.includes('--forced');
const start = forced ? '/' : '/?demo=full';
const types = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2',
  '.wasm': 'application/wasm', '.ico': 'image/x-icon',
};
const apiNetwork = [];
const server = createServer(async (request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname;
  if (path.startsWith('/api/')) {
    apiNetwork.push(path);
    return response.writeHead(404).end();
  }
  try {
    const file = resolve(dist, '.' + (path === '/' ? '/index.html' : decodeURIComponent(path)));
    if (!file.startsWith(dist + sep)) return response.writeHead(404).end();
    const body = await readFile(file);
    response.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream' }).end(body);
  } catch {
    response.writeHead(404).end();
  }
});

await mkdir(output, { recursive: true });
await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
const origin = 'http://127.0.0.1:' + server.address().port;
const chromium = await loadChromium();
let browser;
const results = [];
let normalEntry;
const button = (scope, name) => scope.getByRole('button', { name }).first();
const visible = (locator) => locator.filter({ visible: true }).first().waitFor({ state: 'visible' });

async function open(page, mobile, label, pinned = false) {
  const sidebar = page.locator('aside.sidebar');
  if (mobile) {
    const bottom = page.getByRole('navigation', { name: '底部导航' });
    if (pinned) return button(bottom, label).click();
    await button(bottom, /^更多/).click();
  }
  await button(sidebar, label).click();
}

async function screenshot(page, result, name) {
  const geometry = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    width: document.documentElement.scrollWidth,
    petControls: document.querySelectorAll('.pet-overlay, .pet-page, [aria-label*="桌宠"]').length,
  }));
  assert.ok(geometry.width <= geometry.viewport, JSON.stringify({ name, ...geometry }));
  assert.equal(geometry.petControls, 0, name + ' mounted a pet control');
  await page.screenshot({ path: resolve(output, result.device + '-' + name + '.png'), animations: 'disabled' });
  result.pages.push(name);
}

// Keep intentional delivery failures separate from the eight-page smoke test,
// which still requires zero failed requests. Each visit has a new demo store.
async function deliveryRehearsal(context, result, scenario) {
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => result.errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') result.errors.push(message.text()); });
  await page.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    result.blocked.push(route.request().url());
    return route.abort();
  });
  try {
    const url = new URL(start, origin);
    url.searchParams.set('demoDelivery', scenario);
    await page.goto(url.href);
    const panel = page.locator('.pa-conversation');
    const field = panel.getByRole('textbox', { name: '给 Personal Agent 写消息' });
    const delivery = panel.locator('.pa-pending-turn');
    await visible(field);
    await page.evaluate(() => {
      const demoFetch = window.fetch;
      window.demoSubmissions = [];
      window.fetch = async (input, init) => {
        const request = new Request(input instanceof Request ? input : new URL(input, location.href), init);
        if (new URL(request.url).pathname !== '/api/personal-agent/messages' || request.method !== 'POST')
          return demoFetch(input, init);
        const { id, conversationId } = await request.clone().json();
        const response = await demoFetch(request);
        window.demoSubmissions.push({ id, conversationId, status: response.status });
        return response;
      };
    });
    const prompt = '请整理离线投递演练。';
    const draft = '暂缓发送的下一条。';
    await field.fill(prompt);
    await button(panel, '发送消息').click();
    if (scenario === 'interrupted') {
      await button(delivery, '核对发送结果').click();
      await visible(delivery.getByText(/服务器暂无此请求的确认/));
      await field.fill(draft);
      await button(panel, '发送消息').click();
      await visible(delivery.getByText('等待前一条消息核对送达'));
      await page.screenshot({ path: resolve(output, result.device + '-delivery-waiting.png') });
      await button(delivery, '取回到输入框').click();
      await button(delivery, '原编号重试').click();
    } else {
      await button(delivery, '核对发送结果').click();
    }
    await visible(panel.getByText(/如果需要深入比较/));
    await delivery.waitFor({ state: 'detached' });
    assert.equal(await field.inputValue(), scenario === 'interrupted' ? draft : '');
    const snapshot = await page.evaluate(async () => {
      const posts = window.demoSubmissions;
      const first = posts[0];
      const history = await (await fetch('/api/personal-agent/conversations/' + first.conversationId)).json();
      return {
        statuses: posts.map(p => p.status),
        sameId: posts.every(p => p.id === first.id && p.conversationId === first.conversationId),
        turns: history.tasks.filter(t => t.id === first.id).length,
        overflow: document.documentElement.scrollWidth > innerWidth,
      };
    });
    assert.deepEqual(snapshot, {
      statuses: scenario === 'interrupted' ? [503, 202] : [503],
      sameId: true, turns: 1, overflow: false,
    });
    await page.screenshot({ path: resolve(output, result.device + '-delivery-' + scenario + '.png') });
    return snapshot;
  } catch (error) {
    await page.screenshot({ path: resolve(output, result.device + '-delivery-failure.png') }).catch(() => {});
    throw error;
  } finally {
    await page.close();
  }
}

async function walk(page, result, mobile) {
  await page.goto(origin + start);
  const pa = page.locator('.pa-page');
  result.stage = 'PA';
  await visible(pa.locator('.pa-stream'));
  assert.equal(await pa.locator('.pa-care').count(), 0);
  assert.equal(await pa.getByRole('heading', { name: '今天，从哪里开始？', exact: true }).count(), 0);
  assert.equal(await pa.getByRole('combobox', { name: /发送方式|执行器/ }).count(), 0);
  assert.equal(await pa.getByRole('button', { name: '原管家与计划' }).count(), 0);

  if (mobile) {
    assert.equal(await page.locator('.mobile-bottom-nav .tab-label').first().innerText(), '星屿');
    await visible(page.locator('.mobile-bottom-nav').getByRole('button', {name:/^星屿(?:，|$)/}));
  }
  result.stage = '简报通知';
  const bell = page.locator('.notification-center summary');
  await visible(page.getByLabel('通知中心，1 条未读', {exact:true}));
  await bell.click();
  await page.locator('.notification-center').getByText('项目简报已就绪', {exact:true}).click();
  const noticeReport = page.getByRole('dialog', {name:'简报',exact:true});
  await visible(noticeReport.getByText('今天先核对项目材料，再参加同步会，并为三处引用补充证据。',{exact:true}));
  const briefingForm = noticeReport.getByRole('form', {name:'设置周期简报'});
  assert.equal(await briefingForm.evaluate(form => getComputedStyle(form).display), 'grid');
  assert.equal(await noticeReport.evaluate(dialog => dialog.scrollWidth > dialog.clientWidth + 1), false);
  await page.getByLabel('通知中心，0 条未读', {exact:true}).waitFor({state:'attached'});
  await page.screenshot({path:resolve(output,result.device+'-notice-briefing.png'),animations:'disabled'});
  await briefingForm.locator('input[type="time"]').fill('09:41');
  await button(briefingForm, '保存计划').click();
  await visible(noticeReport.getByText('已保存周期计划。', {exact:true}));
  assert.equal(await briefingForm.locator('input[type="time"]').inputValue(), '09:41');
  assert.equal(await noticeReport.locator('.sa-briefing-history details').count(), 1);
  await button(briefingForm, '立即生成').click();
  await visible(noticeReport.getByText('已生成简报。', {exact:true}));
  const manualReport = noticeReport.locator('.sa-briefing-history details').filter({hasText:'手动'});
  assert.equal(await manualReport.count(), 1);
  if (!(await manualReport.evaluate(el => el.open))) await manualReport.locator('summary').click();
  await visible(manualReport.locator('p'));
  assert.equal(await noticeReport.locator('.sa-briefing-history details').count(), 2);
  await page.screenshot({path:resolve(output,result.device+'-manual-briefing.png'),animations:'disabled'});
  result.manualBriefing = true;
  await page.keyboard.press('Escape');
  await noticeReport.waitFor({state:'hidden'});
  await visible(pa.locator('.pa-stream'));
  result.noticeBriefing = true;
  result.stage = 'PA';
  await openPaTool(pa,'今日简报');
  const hub = pa.locator('.pa-stream [aria-label="今日简报"]');
  await button(hub, '展开今日简报').click();
  await visible(hub.getByText('项目周报等待确认', { exact: true }));
  await button(hub, '帮我拟回复').click();
  await visible(hub.getByText('回复草稿 · 未发送'));
  await page.waitForFunction(() => {
    const stream = document.querySelector('.pa-stream')?.getBoundingClientRect();
    const bubble = document.querySelector('.pa-hub-draft')?.getBoundingClientRect();
    return stream && bubble && bubble.top >= stream.top - 1 && bubble.bottom <= stream.bottom + 1;
  });
  await page.screenshot({ path: resolve(output, result.device + '-draft.png') });
  await button(hub, '归档').click();
  await button(hub, '取消').click();
  await button(hub, '标记已读').click();
  await button(hub, '确认已读').click();
  await visible(hub.getByText(/已标记为已读/));
  await button(hub, '刷新速览').click();
  await visible(hub.getByText('Re: 模型评测消融实验进度', { exact: true }));
  await button(hub, '归档').click();
  await button(hub, '确认归档').click();
  await visible(hub.getByText(/已归档到 Archive/));
  assert.doesNotMatch(await hub.locator(':scope > p').first().innerText(),/未读邮件|邮件值得先看/);
  await page.screenshot({ path: resolve(output, result.device + '-inline-mail.png') });
  await button(hub, '收起今日简报').click();
  const hubWrites = await page.evaluate(() => window.fullDemoRequests.filter(
    r => r.method === 'POST' && r.path.startsWith('/api/mail/')).map(r => r.path));
  assert.equal(hubWrites.filter(path => path.endsWith('/confirm')).length, 2);
  assert.equal(hubWrites.filter(path => path.endsWith('/deny')).length, 1);
  assert.equal(hubWrites.filter(path => path.endsWith('/draft')).length, 1);
  assert.ok(!hubWrites.some(path => path.includes('/send')));
  result.inlineMail = 'draft, deny, read, archive';

  const assistantMessages = pa.locator('.pa-message[data-role="assistant"]');
  await button(assistantMessages, '打开原记录：整理演示项目文档').click();
  const current = pa.locator('#pa-current-task');
  await button(current, '授权 30 分钟').click();
  await visible(current.getByText('已完成', { exact: true }));

  const draft = pa.getByRole('textbox', { name: '给 Personal Agent 写消息' });
  for (const [query, kind] of [['梳理今天的安排','agenda'],['看看未读邮件','mail'],['查看学习进度','learning'],['回顾最近的记录','memory'],['查看探索记录','explore']]) {
    await draft.fill(query);
    await button(pa, '发送消息').click();
    const card = pa.locator('.pa-stream [data-query="' + kind + '"]');
    await visible(kind === 'mail' ? card.getByText('收件箱暂无未读邮件。', {exact:false}) : card.locator('.pa-inline'));
    assert.equal(await card.getByText('重试查询').count(), 0);
  }
  assert.equal(await pa.locator('.pa-stream [data-query]').count(), 5);
  assert.equal(await pa.locator('.pa-inline:not(.pa-stream *)').count(), 0);
  await page.screenshot({ path: resolve(output, result.device + '-inline-lookups.png') });
  await draft.fill('确认对话优先模式能够连续回复。');
  await button(pa, '发送消息').click();
  await visible(pa.locator('.pa-stream').getByText(/如果需要深入比较/));
  await screenshot(page, result, 'personal-agent');

  await button(pa, '打开对话资料').click();
  const materials = pa.getByRole('dialog', {name:'对话资料'});
  await materials.locator('summary').filter({hasText:'对话纪要'}).click();
  await button(materials, /记为重点备忘 确认对话优先模式/).click();
  await materials.locator('summary').filter({hasText:'对话纪要'}).click();
  await materials.locator('summary').filter({hasText:'重点备忘'}).click();
  await visible(button(materials, /移出重点备忘 确认对话优先模式/));
  await page.screenshot({path:resolve(output,result.device+'-pinned.png')});
  await page.keyboard.press('Escape');
  await openPaTool(pa, '日程');
  const agenda = page.getByRole('dialog', { name: '日程与待办' });
  await button(agenda, /^待办$/).click();
  await button(agenda, '编辑 核对项目材料').click();
  const editor = agenda.getByRole('form', { name: '编辑事项' });
  const fields = await editor.evaluate((node) => {
    const name = node.querySelector('input:not([type])').getBoundingClientRect();
    const date = node.querySelector('input[type=date]').getBoundingClientRect();
    const notes = node.querySelector('textarea').getBoundingClientRect();
    return {
      display: getComputedStyle(node).display,
      stacked: name.top < date.top && date.top < notes.top,
      fits: node.scrollWidth === node.clientWidth && date.width >= 120,
    };
  });
  assert.deepEqual(fields, { display: 'grid', stacked: true, fits: true });
  const savedDate = await editor.getByLabel('日期').inputValue();
  assert.match(savedDate, /^\d{4}-\d{2}-\d{2}$/);
  await editor.getByLabel('备注').fill('核对了会议纪要与演示回归结果。');
  await button(editor, /^保存$/).click();
  await visible(agenda.getByText('核对了会议纪要与演示回归结果。', { exact: true }));
  await button(agenda, /^下个月$/).click();
  await button(agenda, /^编辑 核对项目材料$/).waitFor({ state: 'hidden' });
  await button(agenda, /^跨月查找$/).click();
  const finder = page.getByRole('dialog', { name: '跨月查找' });
  await finder.getByRole('textbox').fill('项目材料 演示回归');
  await visible(finder.getByText('1 条', { exact: true }));
  await page.screenshot({ path: resolve(output, result.device + '-agenda-find.png') });
  await button(finder, /核对项目材料/).click();
  assert.equal(await editor.getByLabel('日期').inputValue(), savedDate);
  assert.equal(await editor.getByLabel('备注').inputValue(), '核对了会议纪要与演示回归结果。');
  await button(editor, /^取消$/).click();
  await page.keyboard.press('Escape');
  await agenda.waitFor({ state: 'hidden' });
  await openPaTool(pa,'回忆');
  const recall = page.getByRole('dialog', { name: '回忆', exact: true });
  await visible(recall.getByText('项目回顾偏好', { exact: true }));
  await page.keyboard.press('Escape');
  await recall.waitFor({ state: 'hidden' });

  result.stage = 'cycle plans';
  await page.keyboard.press('Control+k');
  await page.getByRole('combobox', { name: '搜索命令' }).fill('打开个人周期面板');
  await page.getByRole('option', { name: /打开个人周期面板/ }).click();
  const cycles = page.getByRole('region', { name: '周期计划管理' });
  await visible(cycles.locator('.sa-cycle').filter({ hasText: '每日工作区变更清单' }));
  await button(cycles, /^新建计划$/).click();
  const schedule = cycles.locator('.sa-cycle-form');
  await schedule.getByLabel('名称', { exact: true }).fill('静态版每日回顾');
  await schedule.getByLabel('本期要完成什么').fill('整理演示材料，不调用真实设备。');
  await button(schedule, /^保存计划$/).click();
  const created = cycles.locator('.sa-cycle').filter({ hasText: '静态版每日回顾' });
  await button(created, /^暂停$/).click();
  await visible(created.getByText('已暂停', { exact: true }));
  await button(created, /^编辑$/).click();
  await schedule.getByLabel('名称', { exact: true }).fill('演示计划复盘');
  await button(schedule, /^保存计划$/).click();
  const revised = cycles.locator('.sa-cycle').filter({ hasText: '演示计划复盘' });
  await button(revised, /^立即运行$/).click();
  const report = cycles.locator('.sa-cycle-report').filter({ hasText: '演示计划复盘' });
  await report.locator('summary').click();
  await visible(report.getByText(/本期已完成/));
  assert.match(await report.innerText(), /本地演示.*核对项目材料/);
  assert.doesNotMatch(await report.innerText(), /tokens/);
  assert.equal(await report.count(), 1);
  assert.equal(await revised.getByText('已暂停', { exact: true }).count(), 1);
  assert.ok(await cycles.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth));
  await page.screenshot({ path: resolve(output, result.device + '-cycle-report.png'), animations: 'disabled' });
  await button(revised, /^恢复$/).click();
  await visible(revised.getByText('已启用', { exact: true }));
  await button(revised, /^删除$/).click();
  await button(revised, /^确认删除$/).click();
  await revised.waitFor({ state: 'detached' });
  await visible(report.getByText(/本期已完成/));
  result.cycles = 'create, pause, rename, run, resume, archive, retain report';
  await page.keyboard.press('Escape');
  await cycles.waitFor({ state: 'hidden' });

  result.stage = 'DPH';
  await open(page, mobile, mobile ? /^助手$/ : /^智能助手$/, true);
  const create = page.getByRole('button', { name: '新建 DPH 对话', exact: true }).first();
  const chooseTarget = page.getByRole('dialog').filter({ has: page.getByRole('button', { name: '建立对话', exact: true }) });
  await create.click();
  await chooseTarget.getByRole('radio').check();
  await button(chooseTarget, '建立对话').click();
  const composer = page.getByRole('textbox', { name: '发送给DSH的消息', exact: true });
  const attachmentOnly = page.getByRole('button', { name: '添加附件', exact: true });
  await visible(attachmentOnly);
  await visible(page.getByRole('button', { name: '语音输入', exact: true }));
  assert.equal(await page.locator('.dsh-workspace .run-summary').count(), 0);
  assert.equal(await page.locator('.assistant-composer .thinking-picker').count(), 0);
  assert.equal(await page.getByRole('button', { name: '添加与工具', exact: true }).count(), 0);
  await composer.fill('请保留我的输入');
  const fileSelection = page.waitForEvent('filechooser');
  await attachmentOnly.click();
  await (await fileSelection).setFiles([]);
  assert.equal(await page.getByRole('button', { name: '语音输入', exact: true }).count(), 0);
  await page.keyboard.press('Control+k');
  const commands = page.getByRole('dialog', { name: '命令面板' });
  await visible(commands);
  await page.keyboard.press('Escape');
  await commands.waitFor({ state: 'hidden' });
  assert.equal(await composer.inputValue(), '请保留我的输入');
  const fileInput = page.locator('input[aria-label="选择DSH附件"]');
  await fileInput.setInputFiles({
    name: '不要发送.txt', mimeType: 'text/plain', buffer: Buffer.from('待移除的合成内容'),
  });
  const removeAttachment = page.getByRole('button', { name: '移除 不要发送.txt' });
  await removeAttachment.click();
  await removeAttachment.waitFor({ state: 'detached' });
  assert.equal(await composer.inputValue(), '请保留我的输入');
  await fileInput.setInputFiles({
    name: '合成附件.txt', mimeType: 'text/plain', buffer: Buffer.from('仅供离线演示'),
  });
  await visible(page.getByRole('button', { name: '预览 合成附件.txt' }));
  await composer.fill('请用一句话概括验收计划。');
  await button(page, '发送给DSH').click();
  await visible(page.getByText(/如果需要深入比较/));
  await visible(page.getByText(/已附上 1 份材料/));
  assert.equal(await page.getByText(/不要发送\.txt/).count(), 0);
  assert.equal(await page.evaluate(() => window.fullDemoRequests.filter(
    r => r.method === 'DELETE' && r.path.includes('/files/') && r.status === 200,
  ).length), 1);
  await visible(page.locator('.dsh-workspace .run-summary').filter({hasText:'DPH · 已完成'}));
  await page.waitForFunction(() => [...document.fonts].some(font => font.family.includes('KaTeX_')));
  result.mathFonts = await page.evaluate(async () => {
    const faces = [...document.fonts].filter(font => font.family.includes('KaTeX_'));
    await Promise.all(faces.map(font => font.load()));
    return faces.map(font => [font.family, font.style, font.weight, font.status]);
  });
  assert.equal(new Set(result.mathFonts.map(face => JSON.stringify(face))).size, 20);
  assert.ok(result.mathFonts.every(face => face[3] === 'loaded'));
  await screenshot(page, result, 'dph');
  result.stage = 'DPH handoff';
  await page.keyboard.press('Control+k');
  const palette = page.getByRole('dialog', { name: '命令面板' });
  await palette.getByRole('combobox').fill('星屿演示项目回顾');
  await palette.getByRole('option', { name: /星屿演示项目回顾/ }).click();
  await visible(page.getByText('用三句话介绍这个演示工作区。', { exact: true }));
  assert.equal(await composer.count(), 0);
  await button(page, '带到 DPH 新对话').click();
  const handoff = page.getByRole('dialog', { name: '带到 DPH 新对话' });
  await handoff.getByRole('radio').check();
  await button(handoff, '建立并带入').click();
  await visible(composer);
  assert.equal(await composer.inputValue(), '');
  const writes = await page.evaluate(() => window.fullDemoRequests.filter(r => r.method === 'POST'));
  assert.equal(writes.filter(r => r.path.endsWith('/switch')).length, 1);
  assert.equal(writes.filter(r => r.path.endsWith('/prompt')).length, 1);
  assert.equal(writes.filter(r => r.path.startsWith('/api/pi/')).length, 0);
  result.dphHandoff = 'verified';
  await page.screenshot({ path: resolve(output, result.device + '-dph-handoff.png') });
  await composer.fill('新对话里待续写的内容');
  await open(page, mobile, /^工作台$/, true);
  await visible(page.getByRole('region', { name: '项目进度' }));
  await open(page, mobile, mobile ? /^助手$/ : /^智能助手$/, true);
  await visible(composer);
  assert.equal(await composer.inputValue(), '新对话里待续写的内容');
  result.newDphDraft = 'verified';

  result.stage = 'Explore';
  await open(page, mobile, /^探索$/, true);
  const explore = page.locator('.explore-page');
  const active = explore.locator('.explore-card[data-role="active"]');
  await visible(active.getByRole('heading', { name: '弯曲时空' }));
  await visible(explore.locator('.explore-card[data-role="parent"]'));
  const passage = active.getByText(/把空间想象成一张绷紧的弹性薄膜/).first();
  await passage.scrollIntoViewIfNeeded();
  const exactQuote = await passage.evaluate((node, mobile) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
    node.dispatchEvent(new Event(mobile ? 'touchend' : 'pointerup', { bubbles: true }));
    return selection.toString();
  }, mobile);
  const selection = explore.getByRole('form', { name: '划词提问' });
  const beforeAsk = await page.evaluate(() => window.fullDemoRequests.filter(({ method, path }) => method === 'POST' && path === '/api/explore/chat').length);
  const prompt = '这个锚点怎样影响光的传播？';
  await selection.getByRole('textbox', { name: '选区问题' }).fill(prompt);
  assert.equal(await page.evaluate(() => window.fullDemoRequests.filter(({ method, path }) => method === 'POST' && path === '/api/explore/chat').length), beforeAsk);
  await button(selection, '开卡提问').click();
  await visible(active.getByText(/针对「这个锚点怎样影响光的传播？/));
  assert.equal(await active.locator('.explore-anchor blockquote').textContent(), exactQuote);
  assert.equal(await explore.getByRole('button', { name: /^(思维宇宙|打开思维宇宙|费曼复述|用自己的话复述)$/ }).count(), 0);
  const expandTree = explore.getByRole('button', { name: /打开知识树/ }).filter({ visible: true }).first();
  if (await expandTree.isVisible()) await expandTree.click();
  const rail = explore.getByRole('complementary', { name: '探索导航' });
  await visible(rail.getByRole('list', { name: '知识树卡片' }));
  assert.equal((await page.evaluate(() => window.fullDemoRequests)).some(({ path }) => path.endsWith('/feynman-verify')), false);
  const pausedChunks = await page.evaluate(() => performance.getEntriesByType('resource')
    .map(({ name }) => name).filter((name) => /MindUniverseCanvas|FeynmanModal/.test(name)));
  assert.deepEqual(pausedChunks, []);
  await screenshot(page, result, 'explore');
  const closeTree = rail.getByRole('button', { name: '收起探索导航' });
  if (await closeTree.isVisible()) await closeTree.click();

  result.stage = 'Explore outputs';
  const insight = '相同的光速在弯曲时空中仍可产生不同的传播路径。';
  await button(explore, /^整理与沉淀$/).click();
  const collection = page.getByRole('dialog', { name: '整理与沉淀' });
  await collection.getByLabel('核心洞见').fill(insight);
  await collection.getByLabel('同步到账号记忆').check();
  await collection.getByLabel('加入学习复习队列').check();
  await button(collection, /^确认同步$/).click();
  await visible(collection.getByText('记忆已保存'));
  await visible(collection.getByText(/学习已入队/));
  await page.screenshot({path:resolve(output, result.device+'-explore-saved.png')});
  await page.keyboard.press('Escape');
  await collection.waitFor({state:'hidden'});
  await button(explore, /^整理与沉淀$/).click();
  const lessonWrites = () => page.evaluate(() => window.fullDemoRequests.filter(
    ({ method, path }) => method === 'POST' && ['/api/learning/lessons', '/api/memory'].includes(path),
  ).length);
  const beforeView = await lessonWrites();
  await button(collection, '查看学习卡').click();
  await collection.waitFor({ state: 'hidden' });
  const directLesson = page.locator('#learning-lesson-title');
  await visible(directLesson);
  assert.equal(await directLesson.innerText(), insight);
  await visible(page.locator('.learning-lesson').getByText('来自探索', { exact: true }));
  assert.equal(await lessonWrites(), beforeView);
  result.exploreDirectLesson = 'verified';
  await page.screenshot({path:resolve(output, result.device+'-direct-lesson.png')});
  await open(page, mobile, /^星屿(?:，|$)/, true);
  await draft.fill('回顾最近的记录');
  await button(pa, '发送消息').click();
  const insightMemory = pa.locator('[data-query="memory"] button').filter({hasText:insight});
  await insightMemory.click();
  const savedMemory = page.getByRole('dialog').getByRole('textbox',{name:'记忆内容'});
  await visible(savedMemory);
  assert.equal(await savedMemory.inputValue(), insight);
  await page.keyboard.press('Escape');
  await savedMemory.waitFor({state:'hidden'});
  result.exploreMemory = 'verified';

  result.stage = 'Explore direct memory';
  const linkedInsight = '引力透镜能让同一光源出现多个像。';
  await open(page, mobile, /^探索$/, true);
  await button(explore, /^整理与沉淀$/).click();
  await collection.getByLabel('核心洞见').fill(linkedInsight);
  await collection.getByLabel('同步到账号记忆').check();
  await button(collection, /^确认同步$/).click();
  await visible(collection.getByText('记忆已保存'));
  const beforeMemoryView = await lessonWrites();
  await button(collection, /^查看账号回忆$/).click();
  await visible(page.getByRole('dialog', {name: '探索回忆'}));
  await visible(savedMemory);
  assert.equal(await savedMemory.inputValue(), linkedInsight);
  assert.equal(await lessonWrites(), beforeMemoryView);
  await page.screenshot({path:resolve(output, result.device+'-direct-memory.png')});
  await page.keyboard.press('Escape');
  await savedMemory.waitFor({state:'hidden'});
  result.exploreDirectMemory = 'verified';

  result.stage = 'Workbench';
  await open(page, mobile, /^工作台$/, true);
  await visible(page.getByText('下一步', { exact: true }));
  await button(page, '待整理').click();
  const inbox = page.getByRole('dialog', { name: '待整理' });
  await button(inbox, '写入项目').click();
  await inbox.getByLabel('目标项目').selectOption({ label: '星屿发布演练' });
  await button(inbox, '确认写入项目').click();
  await visible(inbox.getByText('已写入项目。', { exact: true }));
  const originalCapture = await inbox.locator('article .capture-inbox-text').textContent();
  await button(inbox, '查看项目记录').click();
  await inbox.waitFor({ state: 'hidden' });
  const projectReceipt = page.getByRole('dialog', { name: '捕获记录' });
  const captureRecord = projectReceipt.getByRole('article', { name: '捕获正文' });
  await visible(captureRecord);
  assert.equal(await captureRecord.locator('p').textContent(), originalCapture);
  assert.ok((await captureRecord.innerText()).includes('星屿发布演练'));
  await page.screenshot({path:resolve(output, result.device+'-project-receipt.png')});
  await button(projectReceipt, '返回').click();
  await projectReceipt.waitFor({state:'hidden'});
  result.projectReceipt = 'verified';
  if (mobile) await button(page, '项目详情').click();
  await visible(page.getByRole('button', { name: '捕获内容（2）' }));
  if (mobile) await page.keyboard.press('Escape');
  await screenshot(page, result, 'workbench');
  await button(page, '待整理').click();
  await button(inbox, '查看项目记录').click();
  await button(captureRecord, '带到探索').click();
  const importPanel = page.getByRole('dialog', { name: '导入文献' });
  await visible(importPanel.getByText(/来自项目捕获/));
  assert.equal(await importPanel.getByLabel('文献原文').inputValue(), originalCapture.replace(/\r\n?/g, '\n'));
  const cardWrites = () => page.evaluate(() => window.fullDemoRequests.filter(
    r => r.method === 'POST' && r.path === '/api/explore/conversations',
  ).length);
  const priorImports = await cardWrites();
  await importPanel.getByLabel('文献标题').fill('项目捕获 · 演示导入');
  await button(importPanel, /^导入$/).click();
  await importPanel.waitFor({ state: 'hidden' });
  await visible(active.getByRole('heading', { name: '项目捕获 · 演示导入' }));
  assert.equal(await cardWrites(), priorImports + 1);
  result.projectExplore = 'verified';
  await page.screenshot({path:resolve(output, result.device+'-project-explore.png')});

  result.stage = 'Mail';
  await open(page, mobile, /打开插件 邮件|^邮件(?:，|$)/);
  await page.getByText('项目周报等待确认', { exact: true }).first().click();
  await visible(page.getByRole('heading', { name: '项目周报等待确认' }));
  await visible(page.getByText(/本周工作台走查已完成/));
  await screenshot(page, result, 'mail');
  result.stage = 'Mail writing assistant';
  await button(page, /^回复$/).click();
  const mailEditor = page.getByRole('dialog', { name: '撰写回复' });
  const mailBody = mailEditor.getByLabel('邮件正文');
  await mailBody.fill('请先核对手机端的处理顺序。');
  if (mobile) await page.locator('.mobile-bottom-nav').waitFor({state:'hidden'});
  await mailEditor.getByLabel('给邮件助手的要求').fill('请简短润色');
  await button(mailEditor, '让 Agent 协助').click();
  await button(mailEditor, '采用此正文').click();
  const suggestion = await mailBody.inputValue();
  assert.match(suggestion, /请先核对手机端的处理顺序/);
  assert.notEqual(suggestion, '请先核对手机端的处理顺序。');
  await button(mailEditor, '撤销替换').click();
  assert.equal(await mailBody.inputValue(), '请先核对手机端的处理顺序。');
  await button(mailEditor, '采用此正文').click();
  await button(mailEditor, '保存到邮箱草稿').click();
  await visible(mailEditor.getByText(/已保存到邮箱草稿/));
  await page.screenshot({ path: resolve(output, result.device + '-mail-assistant.png') });
  await page.keyboard.press('Escape');
  await mailEditor.waitFor({state: 'hidden'});
  if (mobile) await visible(page.locator('.mobile-bottom-nav'));
  const composeWrites = await page.evaluate(() => window.fullDemoRequests
    .filter(({ method, path }) => method === 'POST' && path.startsWith('/api/mail/compose/'))
    .map(({ path }) => path));
  assert.deepEqual(composeWrites, ['/api/mail/compose/assist', '/api/mail/compose/draft']);
  result.mailAssistant = 'verified';

  result.stage = 'Investment';
  await open(page, mobile, /投资研究/);
  const investment = page.locator('.investment-page');
  await visible(investment.getByText('我的资产', { exact: true }));
  await button(investment, /^刷新$/).click();
  await visible(investment.getByText('沪深300ETF', { exact: true }));
  await screenshot(page, result, 'investment');

  result.stage = 'Learning';
  await open(page, mobile, /打开插件 学习|^学习(?:，|$)/);
  const learning = page.locator('.learning-page');
  const synced = learning.locator('.learning-record-row').filter({hasText:insight});
  await visible(synced.getByText('来自探索',{exact:true}));
  if (await learning.locator('#learning-tab-review').isVisible()) {
    await learning.locator('#learning-tab-review').click();
  } else {
    await page.locator('.page-section-trigger').click();
    await page.locator('.page-section-panel.is-open .page-section-item').filter({
      has: page.locator('b').getByText('今日复习', {exact:true}),
    }).click();
  }
  const queue = learning.getByRole('region', {name:'探索复习队列'});
  await queue.getByRole('button').filter({hasText:insight}).click();
  const sourceLabel = learning.locator('.learning-lesson').getByText('来自探索',{exact:true});
  await visible(sourceLabel);
  assert.ok(await sourceLabel.evaluate(el => {
    const bounds = el.getBoundingClientRect();
    return el.getClientRects().length === 1 && bounds.left >= 0 && bounds.right <= innerWidth
      && bounds.height <= parseFloat(getComputedStyle(el).lineHeight) + 1;
  }), '学习来源应完整地显示在同一行');
  await learning.locator('.learning-panel').evaluate(panel => Promise.all(
    panel.getAnimations({subtree:true}).filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))
  ));
  result.exploreLearning = 'verified';
  await page.screenshot({path:resolve(output, result.device+'-learning-source.png')});
  await learning.locator('.learning-record-row').filter({hasText:'注意力机制的直觉'}).click();
  const question = learning.locator('.learning-q[data-state="none"]').filter({ has: page.locator('.learning-option') }).first();
  await question.locator('.learning-option').first().click();
  await question.locator('.learning-q-actions .primary').click();
  await visible(learning.locator('.learning-feedback'));
  await screenshot(page, result, 'learning');

  result.stage = 'Social';
  await open(page, mobile, /^联系人/);
  await page.locator('.social-conv').first().click();
  const message = '双端演示联调完成。';
  await page.getByRole('textbox', { name: '聊天消息' }).fill(message);
  await button(page, '发送消息').click();
  await visible(page.getByText(message, { exact: true }));
  await screenshot(page, result, 'social');
  result.stage = 'offline map';
  if (mobile) {
    await button(page, '返回联系人列表').click();
    await page.locator('.page-section-trigger').click();
    await page.locator('.page-section-panel.is-open .page-section-item').filter({
      has: page.getByText('地图', { exact: true }),
    }).click();
  } else {
    await page.locator('#social-tab-map').click();
  }
  await button(page, '分享此刻位置').click();
  await visible(page.getByText('你正在分享位置', { exact: true }));
  await button(page, '加载地图').click();
  await visible(page.locator('.contact-map-pin'));
  await button(page, '停止分享').click();
  await visible(page.getByText('位置分享已关闭', { exact: true }));

  result.stage = 'reset';
  assert.deepEqual(await page.evaluate(() => [
    window.fullDemoNativeSession.getItem('astral.account'),
    window.fullDemoNativeLocal.getItem('astral.demo.sentinel'),
    JSON.parse(sessionStorage.getItem('astral.account')).user.username,
    typeof window.indexedDB,
  ]), ['previous-session', 'preserved', 'astral-demo', 'undefined']);
  if (mobile) await button(page.getByRole('navigation', { name: '底部导航' }), /^更多/).click();
  await page.evaluate(() => window.saveDemoRequests(window.fullDemoRequests));
  await Promise.all([
    page.waitForNavigation(),
    button(page, '演示模式 · 重置仿真数据').click(),
  ]);
  await visible(pa.locator('.pa-stream'));
  await openPaTool(pa, '今日简报');
  await button(pa, '打开原记录：整理演示项目文档').click();
  await button(current, '停止任务').click();
  await visible(current.getByText('已停止', { exact: true }));
  result.stage = 'recall pagination';
  // Only seed the in-memory router after verifying that the isolated reset completed.
  await page.evaluate(async () => {
    if (window.sessionStorage === window.fullDemoNativeSession ||
        JSON.parse(sessionStorage.getItem('astral.account')).user.username !== 'astral-demo')
      throw new Error('Missing isolated demo session');
    for (let index = 0; index < 24; index++) {
      const response = await fetch('/api/memory', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: '合成阅读记录 ' + index, content: '静态站点分页验收' }),
      });
      if (response.status !== 201) throw new Error('Could not prepare demo timeline');
    }
  });
  await openPaTool(pa,'回忆');
  await button(recall, /^记忆$/).click();
  const rows = recall.locator('.pa-timeline li');
  await rows.nth(19).waitFor();
  assert.equal(await rows.count(), 20);
  await button(recall, '加载更多').click();
  await rows.nth(24).waitFor();
  const titles = await rows.locator('strong').allTextContents();
  assert.equal(titles.length, 25);
  assert.equal(new Set(titles).size, 25);
  assert.ok(titles.includes('项目回顾偏好'));
  assert.equal(await button(recall, '加载更多').count(), 0);
  assert.ok(await recall.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  result.timelineCount = titles.length;
  await rows.last().scrollIntoViewIfNeeded();
  await page.screenshot({ path: resolve(output, result.device + '-recall-page-two.png') });
  await page.keyboard.press('Escape');
  await recall.waitFor({ state: 'hidden' });
  result.stage = 'complete';
}

async function previewMaterials(page, result) {
  result.stage = 'materials';
  await page.goto(origin + '/?demo=full&preview=materials');
  const home = page.locator('.pa-conversation');
  await visible(home.getByText('我们从哪儿出发？',{ exact:true }));
  if (result.device === 'mobile') {
    const card = home.locator('button.pa-inline[data-kind="memory"]').first();
    await card.scrollIntoViewIfNeeded();
    const rect = await card.boundingBox();
    const cdp = await page.context().newCDPSession(page);
    for (let i=0; i<=6; i++) {
      await cdp.send('Input.dispatchTouchEvent', {
        type: i === 0 ? 'touchStart' : 'touchMove',
        touchPoints: [{ x: rect.x+rect.width-20-i*22, y: rect.y+rect.height/2, id:1 }],
      });
    }
    await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    await cdp.detach();
  } else await button(home,'打开对话资料').click();
  const dialog = home.getByRole('dialog', {name:'对话资料'});
  const group = (name) => dialog.locator('summary').filter({hasText:name});
  await visible(group('对话纪要'));
  assert.match(await group('文件').innerText(),/2/);
  assert.match(await group('重点备忘录').innerText(),/1/);
  assert.match(await group('对话纪要').innerText(),/8/);
  await page.screenshot({path:resolve(output, result.device + '-materials.png'),animations:'disabled'});
  await group('文件').click();
  const copies=dialog.getByRole('button',{name:/^预览 河岸观察笔记\.md/});
  assert.equal(await copies.count(),2);
  await page.screenshot({path:resolve(output, result.device + '-file-origins.png'),animations:'disabled'});
  await button(dialog,/预览 河岸观察笔记\.md，我上传的/).click();
  await visible(dialog.getByRole('dialog',{name:'河岸观察笔记.md'}).getByText(/出发前的草稿/));
  await page.keyboard.press('Escape');
  await button(dialog,/预览 河岸观察笔记\.md，星屿回复/).click();
  await visible(dialog.getByRole('dialog',{name:'河岸观察笔记.md'}).getByText(/如遇雨/));
  await page.keyboard.press('Escape');
  const source=button(dialog,/定位原消息，河岸观察笔记\.md，我上传的/);
  await source.click();
  await visible(home.locator('.pa-stream [data-turn]').filter({hasText:'我们从哪儿出发？'}).locator('.chat-file-preview:focus'));
  await button(home,'回到文件').click();
  await visible(source);
  assert.ok(await source.evaluate(el=>el===document.activeElement));
  await group('文件').click();
  await group('日程').click();
  await visible(dialog.getByText('账号近期安排'));
  await group('日程').click();
  await group('对话纪要').click();
  await dialog.getByRole('searchbox').fill('下雨');
  await visible(dialog.getByText('如果下雨呢？'));
  await group('对话纪要').click();
  await group('重点备忘录').click();
  await button(dialog,/定位原文 我怕错过集合/).click();
  await dialog.waitFor({state:'detached'});
  assert.equal(await page.evaluate(() => Object.keys(window.fullDemoNativeLocal).filter(k=>k.startsWith('astral.pa.')).length),0);
  result.materials = true;
  await page.evaluate(() => window.saveDemoRequests(window.fullDemoRequests));
}

try {
  browser = await chromium.launch({ executablePath: chromePath, headless: true });
  for (const [device, width, height] of [['desktop', 1280, 800], ['mobile', 390, 844]]) {
    const result = { device, width, height, pages: [], errors: [], blocked: [], api: [], stage: 'startup' };
    results.push(result);
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: device === 'mobile', serviceWorkers: 'block' });
    const page = await context.newPage();
    page.setDefaultTimeout(7000);
    page.on('pageerror', (error) => result.errors.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error') result.errors.push(message.text()); });
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) {
        result.blocked.push(url.href);
        return route.abort();
      }
      return route.continue();
    });
    await page.addInitScript(() => {
      window.fullDemoNativeSession = sessionStorage;
      window.fullDemoNativeLocal = localStorage;
      window.fullDemoNativeSession.setItem('astral.account', 'previous-session');
      window.fullDemoNativeLocal.setItem('astral.demo.sentinel', 'preserved');
      window.fullDemoRequests = [];
      let active = window.fetch;
      Object.defineProperty(window, 'fetch', {
        configurable: true,
        get: () => active,
        set(next) {
          active = async (input, init) => {
            const response = await next(input, init);
            const path = new URL(input instanceof Request ? input.url : input, location.href).pathname;
            if (path.startsWith('/api/'))
              window.fullDemoRequests.push({ path, method: init?.method || input.method || 'GET', status: response.status });
            return response;
          };
        },
      });
    });
    await page.exposeFunction('saveDemoRequests', (requests) => result.api.push(...requests));
    try {
      await previewMaterials(page,result);
      await walk(page, result, device === 'mobile');
      result.delivery = {};
      for (const mode of ['interrupted', 'lost-receipt']) {
        result.stage = mode;
        result.delivery[mode] = await deliveryRehearsal(context, result, mode);
      }
      result.stage = 'complete';
    } catch (error) {
      result.failure = error.message;
      await page.screenshot({ path: resolve(output, device + '-failure.png') }).catch(() => {});
      result.body = (await page.locator('body').innerText()).slice(0, 3500);
    } finally {
      result.api.push(...await page.evaluate(() => window.fullDemoRequests ?? []).catch(() => []));
      await context.close();
    }
  }
  if (!forced) {
    const normal = await browser.newPage({ serviceWorkers: 'block' });
    const requests = [];
    normal.on('request', (request) => requests.push(request.url()));
    await normal.route('**/api/**', (route) => route.fulfill({ json: { accounts: true } }));
    await normal.goto(origin + '/');
    await visible(normal.locator('.shell'));
    const data = await normal.evaluate(() => ({
      authenticated: sessionStorage.getItem('astral.account') !== null,
      network: performance.getEntriesByType('resource').map(({ name }) => name),
    }));
    normalEntry = {
      demoRequests: [...requests, ...data.network].filter((url) => url.includes('full-demo')),
      authenticated: data.authenticated,
      resetButton: await normal.getByRole('button', { name: '演示模式 · 重置仿真数据' }).count(),
    };
    assert.deepEqual(normalEntry, { demoRequests: [], authenticated: false, resetButton: 0 });
    await normal.close();
  }
  assert.deepEqual(apiNetwork, [], 'API reached the static host');
  for (const result of results) {
    assert.equal(result.failure, undefined, result.device + ' ' + result.stage);
    assert.deepEqual(result.errors, [], result.device + ' browser errors');
    assert.deepEqual(result.blocked, [], result.device + ' external network');
    assert.deepEqual(result.api.filter(({ status }) => status >= 400), [], result.device + ' simulated API failures');
    assert.deepEqual(result.api.filter(({ path }) => /(?:^|\/)pet(?:\/|$)/.test(path)), [], result.device + ' pet API requests');
    assert.equal(result.pages.length, 8, result.device);
  }
  console.log('8 pages × 2 viewports passed; zero API requests reached the static host.');
} finally {
  await writeFile(resolve(output, 'results.json'), JSON.stringify({ forced, apiNetwork, normalEntry, results }, null, 2) + '\n');
  await browser?.close();
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
}

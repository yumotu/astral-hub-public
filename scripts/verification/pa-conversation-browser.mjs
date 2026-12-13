import { openPaTool, openPaSettings, paProfile } from './pa-controls.mjs';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const distDir = resolve(process.argv[2] || join(repoRoot, 'dist'));
const output = resolve(process.argv[3] || '/tmp/astral-pa-conversation-browser');
await mkdir(output, { recursive: true });
const reply = '已按你的问题梳理出两项。\n\n这条是合成回复。';
const app = await startOfflineApp({
  repoRoot, distDir, tag: 'pa-companion',
  syntheticCompletion: () => Response.json({
    choices: [{ finish_reason: 'stop', message: { content: reply } }],
  }),
});
const chromium = await loadChromium();
const evidence = [];
let browser;

async function visibleInside(locator, limit) {
  await locator.waitFor();
  const box = await locator.boundingBox();
  assert.ok(box.x >= 0 && box.y >= 0, JSON.stringify(box));
  assert.ok(
    box.x + box.width <= limit.width && box.y + box.height <= limit.height,
    JSON.stringify({ box, limit }),
  );
}

try {
  browser = await chromium.launch({ executablePath: chromePath, headless: true });
  for (const [width, height, theme] of [
    [1024, 640, 'light'],
    [320, 568, 'dark'],
  ]) {
    const viewport = { width, height };
    const tag = width + 'x' + height;
    const context = await browser.newContext({
      viewport,
      isMobile: width < 600,
      hasTouch: width < 600,
      colorScheme: theme,
    });
    await signInContext(context, { ...app, theme });
    const errors = [];
    const requests = [];
    const tasks = [];
    let interrupted;
    const received = [];
    const uploads = [];
    const external = [];
    let interruptedList = true;
    let rejectSecondUpload = true;
    let unavailableHome = true;
    let delegated = null;
    const decisions = [];
    const computer = {
      deviceId: randomUUID(),
      projectId: randomUUID(),
      deviceName: '合成电脑',
      projectName: '合成项目',
      online: true,
    };
    const page = await context.newPage();
    page.setDefaultTimeout(9000);
    page.on('pageerror', (error) => errors.push(error.message));
    const memoryId = randomUUID();
    const now = new Date().toISOString();
    let saved = { id: memoryId, key: '合成记忆', content: '合成内容', kind: 'fact', revision: 1 };
    const firstSave = Promise.withResolvers();
    const releaseSave = Promise.withResolvers();
    const revisions = [];
    let mailReady = false;
    const mailCalls = [];
    const letters = [1, 2].map((uid) => ({
      uid,
      subject: '合成来信 ' + uid,
      from: 'test@example.invalid',
      date: now,
      seen: false,
    }));
    const receipt = {
      id: randomUUID(),
      action: 'move',
      mailbox: 'INBOX',
      destination: 'Archive',
      messages: [letters[0]],
      expiresAt: new Date(Date.now() + 600000).toISOString(),
    };
    const readReceipt = {
      ...receipt,
      id: randomUUID(),
      action: 'read',
      destination: null,
      messages: [letters[1]],
    };
    const readCalls = [];
    const memory = {
      id: 'fixture-memory',
      kind: 'memory',
      title: '合成记忆记录',
      reason: '来自当前账号的记忆',
      occurredAt: now,
      sourceRef: { type: 'memory', id: memoryId },
      action: { type: 'open-memory' },
    };
    await page.route(/^https?:/, async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== app.server) {
        external.push(url.origin);
        return route.abort();
      }
      const { pathname } = url;
      const json = (body, status = 200) => route.fulfill({ json: body, status });
      const method = req.method();
      if (method === 'POST' && (pathname.startsWith('/api/pi/') || pathname === '/api/assistant/conversations')) {
        errors.push('Unexpected legacy write ' + pathname);
        return route.abort();
      }
      if (pathname === '/api/personal-agent/conversations' && method === 'POST') {
        requests.push(req.postDataJSON());
        return route.continue();
      }
      if (
        pathname === '/api/personal-agent/conversations' &&
        method === 'GET' &&
        interruptedList &&
        requests.length > 0
      ) {
        interruptedList = false;
        return json({ error: '合成列表故障' }, 503);
      }
      if (pathname === '/api/superagent/tasks') {
        return json({
          tasks: delegated ? [delegated] : [],
          runtimes: ['Remote'],
          computers: [computer],
        });
      }
      if (pathname === '/api/superagent/computer/tasks' && method === 'POST') {
        const data = req.postDataJSON();
        assert.equal(data.deviceId, computer.deviceId);
        assert.equal(data.projectId, computer.projectId);
        delegated = {
          ...data,
          ...computer,
          runtime: 'Remote',
          origin: 'computer',
          status: 'waiting_user',
          createdAt: new Date().toISOString(),
          revision: 1,
          authorizationRequest: {
            ...computer,
            taskId: data.id,
            access: 'edit',
            execute: false,
            reason: '合成授权理由',
          },
        };
        return json({ task: delegated }, 201);
      }
      if (pathname === '/api/superagent/computer/authorize' && method === 'POST') {
        const data = req.postDataJSON();
        assert.equal(data.taskId, delegated.id);
        assert.equal(data.revision, delegated.revision);
        decisions.push(data.text);
        const grant = data.text === '授权30分钟';
        delegated = {
          ...delegated,
          status: 'waiting_user',
          revision: delegated.revision + 1,
          authorizationRequest: null,
          authorization: { grantId: delegated.id, active: grant, revoked: !grant },
        };
        return json({ task: delegated });
      }
      if (delegated && pathname === '/api/superagent/tasks/' + delegated.id) {
        if (method === 'DELETE') {
          assert.equal(req.postDataJSON().revision, delegated.revision);
          delegated = { ...delegated, status: 'stopped', revision: delegated.revision + 1 };
        }
        return json({ task: delegated });
      }
      if (pathname === '/api/mail/account')
        return json({
          account: mailReady ? { address: 'me@example.invalid', updatedAt: now } : null,
        });
      if (mailReady && pathname === '/api/mail/messages')
        return json({ messages: letters, uidValidity: '42' });
      if (mailReady && pathname === '/api/mail/mailboxes')
        return json({ mailboxes: [{ path: 'Archive', specialUse: '\\Archive' }] });
      if (pathname.startsWith('/api/mail/actions/')) {
        if (pathname.endsWith('/prepare') && req.postDataJSON().action === 'read') {
          readCalls.push('prepare');
          return json({ ...readReceipt, state: 'prepared' });
        }
        if (pathname.endsWith('/' + readReceipt.id + '/confirm')) {
          readCalls.push('confirm');
          return json({ ...readReceipt, state: 'done' });
        }
        mailCalls.push(method + ' ' + pathname.slice('/api/mail/actions/'.length));
        if (pathname.endsWith('/prepare')) return json({ ...receipt, state: 'prepared' });
        if (pathname.endsWith('/confirm')) return json({ error: '合成回执中断' }, 503);
        return json({ ...receipt, state: 'unknown' });
      }
      if (pathname === '/api/focus-radar')
        return json({ items: [{ id: 'test-radar', title: '合成雷达更新', readAt: null }] });
      if (pathname === '/api/personal-agent/home') {
        if (unavailableHome) {
          unavailableHome = false;
          return json({ error: '合成读取故障' }, 503);
        }
        return json({ asOf: now, cards: [], sources: {} });
      }
      if (pathname === '/api/personal-agent/timeline')
        return json({ asOf: now, items: [memory], next: null, sources: { memory: 'ok' } });
      if (pathname === '/api/memory/' + memoryId) {
        if (method === 'PATCH') {
          const body = req.postDataJSON();
          revisions.push(body.revision);
          if (revisions.length === 1) {
            firstSave.resolve();
            await releaseSave.promise;
          } else if (revisions.length === 2) {
            saved = { ...saved, content: '另一端的修改', revision: 3 };
            return json({ error: '记忆版本已变化' }, 409);
          }
          saved = { ...saved, content: body.content, revision: saved.revision + 1 };
        }
        return json({ memory: saved });
      }
      if (interrupted && method === 'GET' &&
          pathname === '/api/personal-agent/conversations/' + interrupted.conversationId) {
        const response = await route.fetch();
        const result = await response.json();
        assert.equal(result.conversation.count, 2);
        result.conversation.count++;
        result.tasks.push(interrupted);
        return json(result);
      }
      if (pathname.endsWith('/files') && pathname.startsWith('/api/personal-agent/conversations/')) {
        const name = url.searchParams.get('name');
        uploads.push(name);
        if (name === 'second.txt' && rejectSecondUpload) {
          rejectSecondUpload = false;
          return json({ error: '合成上传故障' }, 503);
        }
        const response = await route.fetch();
        received.push((await response.json()).file);
        return route.fulfill({ response });
      }
      if (pathname === '/api/personal-agent/messages' && method === 'POST') {
        const response = await route.fetch();
        tasks.push((await response.json()).task);
        return route.fulfill({ response });
      }
      return route.continue();
    });

    try {
      await page.goto(app.server);
      const root = page.locator('.pa-conversation');
      const input = root.getByRole('textbox', { name: '给 Personal Agent 写消息' });
      const send = root.getByRole('button', { name: '发送消息' });
      const preferences = paProfile(root);
      const stream = root.getByRole('region', { name: '对话' });
      await visibleInside(root.locator('.pa-composer'), viewport);
      assert.equal(await root.locator('.pa-preferences').count(), 0);
      assert.equal(await stream.locator('[aria-label="今日简报"]').count(),0);
      await openPaTool(root, '今日简报');
      await stream.getByText('合成读取故障').waitFor();
      await stream.getByRole('button', { name: '重试', exact: true }).click();
      await stream.getByText('合成读取故障').waitFor({ state: 'hidden' });
      await page.screenshot({ path: join(output, 'empty-' + tag + '.png') });
      assert.equal(await stream.getByRole('button', { name: '将回复保存到待整理' }).count(), 0);
      assert.equal(await stream.getByRole('button', { name: '复制星屿回复' }).count(), 0);
      if (width < 600)
        assert.equal(
          await page.locator('.mobile-bottom-nav .tab-label').first().innerText(),
          '星屿',
        );
      assert.equal(await root.locator('.pa-care, .pa-inline:not(.pa-stream *)').count(), 0);
      const brief = stream.locator('[aria-label="今日简报"]');
      assert.equal(await root.locator('[aria-label="快捷句"]').count(),0);
      await brief.getByRole('button', { name: '展开今日简报' }).click();
      await brief.getByText('合成雷达更新').waitFor();
      await brief.getByText(/尚未连接邮箱/).waitFor();
      mailReady = true;
      const mailButton = (scope, name) => scope.getByRole('button', { name, exact: true });
      await mailButton(brief, '刷新简报').click();
      await mailButton(brief, '归档').click();
      await input.fill('看看未读邮件');
      await send.click();
      const peek = stream.locator('[data-query="mail"]');
      await peek.getByText('合成来信 1').waitFor();
      assert.equal(await mailButton(peek, '归档').count(), 0);
      await mailButton(peek, '确认归档').click();
      await mailButton(brief, '核对回执').waitFor();
      await mailButton(brief, '下一封未读').click();
      await brief.getByText('合成来信 2').waitFor();
      await mailButton(brief, '下一封未读').click();
      await mailButton(brief, '收起今日简报').click();
      await mailButton(brief, '展开今日简报').click();
      await mailButton(brief, '核对回执').click();
      await brief.getByText(/请到邮箱核对/).waitFor();
      await brief.locator('button:enabled').filter({ hasText: '核对回执' }).waitFor();
      await page.screenshot({ path: join(output, 'mail-pending-' + tag + '.png') });
      assert.equal(await mailButton(brief, '确认归档').count(), 0);
      await brief.getByRole('button', { name: '收起今日简报' }).click();
      await input.fill('回顾最近的记录');
      await send.click();
      const inlineMemory = stream.locator('[data-query="memory"]');
      await inlineMemory.getByText('合成记忆记录').click();
      const record = page.getByRole('dialog', { name: '合成记忆记录' });
      const memoryInput = record.getByRole('textbox', { name: '记忆内容' });
      await memoryInput.waitFor();
      await memoryInput.fill('暂存的记忆修订');
      await page.keyboard.press('Escape');
      await record.waitFor({ state: 'hidden' });
      await inlineMemory.getByText('合成记忆记录').click();
      await memoryInput.waitFor();
      assert.equal(await memoryInput.inputValue(), '暂存的记忆修订');
      await record.getByRole('button', { name: '放弃草稿' }).click();
      assert.equal(await memoryInput.inputValue(), '合成内容');
      assert.equal(revisions.length, 0);
      await page.keyboard.press('Escape');
      await record.waitFor({ state: 'hidden' });
      assert.equal(requests.length, 0);
      assert.equal(tasks.length, 0);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.screenshot({ path: join(output, 'inline-' + tag + '.png') });
      await openPaSettings(root);
      const modes = root.getByRole('combobox', { name: '发送方式' });
      assert.equal(await modes.inputValue(), 'conversation');
      await root.getByRole('combobox', { name: '执行偏好' }).selectOption('high');
      const popoverBox = await root.getByRole('dialog',{name:'设置'}).boundingBox();
      assert.ok(popoverBox.y >= -1 && popoverBox.y + popoverBox.height <= viewport.height+1 && popoverBox.x>=-1 && popoverBox.x + popoverBox.width<=viewport.width+1);
      await page.screenshot({ path: join(output, 'preferences-' + tag + '.png') });
      await page.keyboard.press('Escape');
      await preferences.evaluate((el) => {
        if (document.activeElement !== el) throw new Error('焦点未恢复');
      });
      await input.fill('梳理今天的安排');
      assert.equal(await input.inputValue(), '梳理今天的安排');
      await input.fill('第一句合成消息');
      await input.evaluate((el) =>
        el.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Enter',
            bubbles: true,
            isComposing: true,
          }),
        ),
      );
      assert.equal(requests.length, 0);
      await input.press('Enter');
      await stream.getByText('这条是合成回复。', { exact: false }).waitFor();
      assert.equal(requests.length, 1);
      assert.equal(requests[0].id, tasks[0].conversationId);
      assert.equal(tasks[0].backend, 'pa');
      assert.equal(tasks[0].thinkingLevel, 'high');
      assert.equal(tasks[0].mode, 'queue');
      const native = tasks[0].conversationId;
      const saveReply = stream.getByRole('button', { name: '将回复保存到待整理' });
      const inbox = page.getByRole('dialog', { name: '待整理' });
      const editor = inbox.getByRole('textbox', { name: '星屿回复摘录' });
      const savedReplies = () => page.evaluate(() =>
        Object.keys(localStorage).filter(key => key.startsWith('astral.capture-inbox:'))
          .flatMap(key => JSON.parse(localStorage.getItem(key)).items).filter(item => item.piReply),
      );
      const writes = [];
      const watch = (req) => {
        if (req.method() !== 'GET' && new URL(req.url()).pathname.startsWith('/api/')) writes.push(req.method());
      };
      page.on('request', watch);
      await input.fill('保留尚未发送的内容');
      await page.evaluate(() => {
        const copied = [];
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
          async writeText(text) {
            copied.push(text);
            if (copied.length === 1) throw new DOMException('模拟未授权', 'NotAllowedError');
          },
        } });
        window.readFixtureCopies = () => copied;
      });
      const copy = stream.getByRole('button', {name: '复制星屿回复'});
      await copy.focus();
      await page.keyboard.press('Enter');
      const failed = stream.getByRole('button', {name: '复制失败，请重试'});
      await failed.waitFor();
      assert.ok(await failed.evaluate(el => document.activeElement === el));
      await page.keyboard.press('Enter');
      await stream.getByRole('button', {name: '已复制', exact: true}).waitFor();
      const clipboard = await page.evaluate(() => window.readFixtureCopies());
      assert.deepEqual(clipboard, [reply, reply]);
      assert.equal(await input.inputValue(), '保留尚未发送的内容');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      assert.deepEqual(writes, []);
      await page.screenshot({path:join(output,'reply-copy-'+tag+'.png')});
      await saveReply.click();
      assert.equal(await editor.inputValue(), reply);
      await page.screenshot({ path: join(output, 'reply-preview-' + tag + '.png') });
      await page.keyboard.press('Escape');
      await inbox.waitFor({ state: 'hidden' });
      assert.deepEqual(await savedReplies(), []);
      assert.ok(await saveReply.evaluate(el => document.activeElement === el));
      await saveReply.click();
      await inbox.getByRole('button', { name: '保存到待整理' }).click();
      await inbox.getByText('星屿回复 · 本机已保存', { exact: true }).waitFor();
      await page.keyboard.press('Escape');
      await inbox.waitFor({ state: 'hidden' });
      assert.equal(await input.inputValue(), '保留尚未发送的内容');
      assert.deepEqual((await savedReplies()).map(item => item.text), [reply]);
      assert.deepEqual(writes, []);
      page.off('request', watch);
      await input.fill('');

      await page.reload();
      await root.getByText(/星屿暂时不可用/).first().waitFor();
      await input.fill('恢复时保留草稿');
      assert.equal(await send.isDisabled(), true);
      await root.getByRole('button', { name: '重新检查', exact: true }).click();
      await stream.getByText('第一句合成消息', { exact: true }).waitFor();
      assert.equal(await input.inputValue(), '恢复时保留草稿');
      await root.locator('input[type=file]').setInputFiles([
        { name: 'first.txt', mimeType: 'text/plain', buffer: Buffer.from('合成 A') },
        { name: 'second.txt', mimeType: 'text/plain', buffer: Buffer.from('合成 B') },
      ]);
      await send.click();
      await root.getByText('合成上传故障').waitFor();
      assert.equal(await input.inputValue(), '恢复时保留草稿');
      assert.equal(await root.getByRole('button', { name: '移除 first.txt' }).count(), 1);
      await page.screenshot({ path: join(output, 'retry-' + tag + '.png') });
      await send.click();
      await stream.locator('[data-turn]').nth(1).getByRole('button', { name: '将回复保存到待整理' }).waitFor();
      assert.deepEqual(uploads, ['first.txt', 'second.txt', 'second.txt']);
      assert.equal(tasks[1].conversationId, native);
      assert.deepEqual(
        tasks[1].attachments,
        received.map((file) => file.id),
      );
      assert.equal(requests.length, 1);
      assert.equal(await send.count(),0);
      await visibleInside(root.getByRole('button',{name:'语音输入',exact:true}), viewport);
      await input.fill('检查发送位置');
      await visibleInside(send, viewport);
      await input.fill('');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      await page.screenshot({ path: join(output, 'chat-' + tag + '.png') });

      const recall = paProfile(root);
      await openPaTool(root,'回忆');
      const recallPanel = page.getByRole('dialog', { name: '回忆' });
      const memoryButton = recallPanel.getByRole('button', { name: '打开原记录：合成记忆记录' });
      await memoryButton.click();
      const memoryPanel = page.getByRole('dialog', { name: '合成记忆记录' });
      const memoryText = memoryPanel.getByRole('textbox', { name: '记忆内容' });
      await memoryText.waitFor();
      assert.equal(await memoryText.inputValue(), '合成内容');
      const save = memoryPanel.getByRole('button', { name: '保存修改' });
      await memoryText.fill('第一次保存');
      await save.click();
      await Promise.race([
        firstSave.promise,
        delay(3000).then(() => assert.fail('PATCH not received')),
      ]);
      await memoryText.fill('保存期间继续输入');
      releaseSave.resolve();
      await memoryPanel.locator('button:not(:disabled)').filter({ hasText: '保存修改' }).waitFor();
      assert.equal(await memoryText.inputValue(), '保存期间继续输入');
      await save.click();
      await memoryPanel.getByRole('button', { name: '重新读取' }).click();
      await memoryPanel.getByText('另一端的修改').waitFor();
      assert.equal(await memoryText.inputValue(), '保存期间继续输入');
      await page.screenshot({ path: join(output, 'memory-conflict-' + tag + '.png') });
      await page.keyboard.press('Escape');
      await memoryPanel.waitFor({ state: 'hidden' });
      await memoryButton.click();
      await memoryText.waitFor();
      await memoryPanel.getByText('另一端的修改').waitFor();
      assert.equal(await memoryText.inputValue(), '保存期间继续输入');
      assert.deepEqual(revisions, [1, 2]);
      await save.click();
      await memoryPanel.locator('button:disabled').filter({ hasText: '保存修改' }).waitFor();
      await memoryPanel.getByText('另一端的修改').waitFor({ state: 'hidden' });
      assert.equal(saved.content, '保存期间继续输入');
      assert.deepEqual(revisions, [1, 2, 3]);
      await page.keyboard.press('Escape');
      await memoryPanel.waitFor({ state: 'hidden' });
      await memoryButton.evaluate((el) => {
        if (document.activeElement !== el) throw new Error('焦点未恢复');
      });
      await page.keyboard.press('Escape');
      await recall.evaluate((el) => {
        if (document.activeElement !== el) throw new Error('焦点未恢复');
      });

      const agenda = paProfile(root);
      await openPaTool(root,'日程');
      const agendaPanel = page.getByRole('dialog', { name: '日程与待办' });
      await agendaPanel.getByRole('button', { name: '新增待办' }).click();
      const form = agendaPanel.getByRole('form', { name: '新增事项' });
      const name = '合成待办 ' + tag;
      await form.getByLabel('名称').fill(name);
      assert.match(await form.locator('input[type=date]').inputValue(), /^\d{4}-\d{2}-\d{2}$/);
      await form.locator('input[type=time]').fill('14:35');
      const formBounds = await form.boundingBox();
      for (const field of await form.locator('input, textarea').all()) {
        const bounds = await field.boundingBox();
        assert.ok(
          bounds.x >= formBounds.x && bounds.x + bounds.width <= formBounds.x + formBounds.width,
        );
      }
      await page.screenshot({ path: join(output, 'agenda-' + tag + '.png') });
      await form.getByRole('button', { name: '保存' }).click();
      await agendaPanel.getByRole('button', { name: '编辑 ' + name }).waitFor();
      await page.keyboard.press('Escape');
      await agenda.evaluate((el) => {
        if (document.activeElement !== el) throw new Error('焦点未恢复');
      });
      await openPaSettings(root);
      await modes.selectOption('delegate');
      const executor = root.getByRole('combobox', { name: '执行器' });
      assert.equal(await executor.inputValue(), 'Remote');
      await root
        .getByRole('combobox', { name: '电脑项目' })
        .selectOption(computer.deviceId + ':' + computer.projectId);
      await page.keyboard.press('Escape');
      await input.fill('整理合成项目材料');
      await send.click();
      const taskCard = stream.getByRole('article', { name: '委派任务' });
      await taskCard.getByText(/合成授权理由/).waitFor();
      const access = taskCard.locator('.pa-access-scope');
      const destination = access.locator('summary');
      assert.equal(await destination.innerText(), '合成电脑 · 合成项目');
      await destination.click();
      assert.ok((await access.innerText()).includes(computer.deviceId));
      assert.ok((await access.innerText()).includes(computer.projectId));
      await destination.click();
      assert.ok(!(await access.innerText()).includes(computer.deviceId));
      await page.screenshot({ path: join(output, 'authorization-' + tag + '.png') });
      await taskCard.getByRole('button', { name: '授权 30 分钟' }).click();
      await taskCard.getByRole('button', { name: '撤销授权' }).click();
      await taskCard.getByRole('button', { name: '撤销授权' }).waitFor({ state: 'hidden' });
      await taskCard.getByRole('button', { name: '停止任务' }).click();
      await taskCard.getByRole('button', { name: '停止任务' }).waitFor({ state: 'hidden' });
      assert.deepEqual(decisions, ['授权30分钟', '撤销授权']);
      assert.equal(delegated.status, 'stopped');
      const nav = page.locator(width < 600 ? '.mobile-bottom-nav' : 'aside.sidebar');
      await nav.getByRole('button', { name: width < 600 ? /^助手$/ : /^智能助手$/ }).click();
      await root.waitFor({ state: 'detached' });
      await nav.getByRole('button', { name: /^星屿(?:，|$)/ }).click();
      await openPaTool(root,'今日简报');
      await mailButton(brief, '展开今日简报').click();
      await mailButton(brief, '核对回执')
        .click()
        .catch(async (error) => {
          console.error(await brief.allTextContents(), mailCalls, errors);
          await page.screenshot({ path: join(output, 'mail-return-failed-' + tag + '.png') });
          throw error;
        });
      await brief.getByText(/请到邮箱核对/).waitFor();
      await brief.locator('button:enabled').filter({ hasText: '核对回执' }).waitFor();
      assert.deepEqual(mailCalls, [
        'POST prepare',
        'POST ' + receipt.id + '/confirm',
        ...Array(3).fill('GET ' + receipt.id),
      ]);
      await mailButton(brief, '下一封未读').click();
      await mailButton(brief, '标记已读').click();
      await mailButton(brief, '确认已读').click();
      await brief.getByText(/已标记为已读/).waitFor();
      await brief.getByText('正在核对结果…').waitFor({ state: 'hidden' });
      // Simulate the mail page setting this UID back to unread.
      await mailButton(brief, '刷新速览').click();
      await mailButton(brief, '核对回执').waitFor();
      await mailButton(brief, '下一封未读').click();
      await brief.getByText('合成来信 2').waitFor();
      await mailButton(brief, '标记已读').waitFor();
      assert.equal(await brief.getByText(/已标记为已读/).count(), 0);
      assert.deepEqual(readCalls, ['prepare', 'confirm']);
      // Native PA never opens Pi. Reload the real persisted history and append
      // an interrupted fixture to check the same reply and partial-reply rules.
      await openPaSettings(root);
      await modes.selectOption('conversation');
      await page.keyboard.press('Escape');
      interrupted = {
        ...tasks[0],
        id: randomUUID(),
        status: 'interrupted',
        seq: 3,
        createdAt: new Date().toISOString(),
        input: '这是合成的中断任务',
        output: '尚未确认完成的回复片段',
      };
      await page.reload();
      const incomplete = stream.locator(`[data-turn="${interrupted.id}"]`);
      await incomplete.getByText(interrupted.output, { exact: true }).waitFor();
      assert.equal(await incomplete.getByRole('button', { name: '将回复保存到待整理' }).count(), 0);
      assert.equal(await incomplete.getByRole('button', { name: '复制星屿回复' }).count(), 0);
      assert.equal(await root.getByRole('button', { name: '打开完整对话', exact: true }).count(), 0);
      const origin = stream.locator(`[data-turn="${tasks[0].id}"]`);
      const resave = origin.getByRole('button', { name: '将回复保存到待整理' });
      await resave.waitFor();
      page.on('request', watch);
      await resave.click();
      assert.equal(await editor.inputValue(), reply);
      await inbox.getByRole('button', { name: '保存到待整理' }).click();
      await inbox.getByText('这段回复已在待整理中。', { exact: true }).waitFor();
      await page.screenshot({ path: join(output, 'reply-existing-' + tag + '.png') });
      assert.deepEqual((await savedReplies()).map(item => item.text), [reply]);
      assert.deepEqual(writes, []);
      page.off('request', watch);
      assert.deepEqual(errors, []);
      assert.deepEqual(external, []);
      evidence.push({
        viewport,
        theme,
        savedReplies: (await savedReplies()).length,
        replyWrites: writes,
        conversationsCreated: requests.length,
        turns: tasks.length,
        blockedInterruptedReply: true,
        clipboardAttempts: clipboard.length,
        uploads,
        decisions,
        mailCalls,
        readCalls,
        revisions,
        errors,
        external,
      });
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  await app.close();
  await writeFile(join(output, 'results.json'), JSON.stringify(evidence, null, 2));
}
console.log(JSON.stringify(evidence, null, 2));

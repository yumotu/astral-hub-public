// Real application bundle with a synthetic, account-scoped DPH catalogue and transport.
import assert from 'node:assert/strict';
import { openPaSettings } from './pa-controls.mjs';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath, loadChromium, signInContext, startOfflineApp } from './offline-app.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const output = resolve(process.argv[3] || join(tmpdir(), 'astral-work-agentcore-browser'));
await mkdir(output, { recursive: true });
const app = await startOfflineApp({
  repoRoot,
  distDir: resolve(process.argv[2] || 'dist'),
  tag: 'work-core',
});
let browser;

async function verify(width, height, theme, transfer = false) {
  const mobile = width <= 768;
  const context = await browser.newContext({
    viewport: { width, height },
    isMobile: mobile,
    hasTouch: mobile,
    reducedMotion: 'reduce',
  });
  await signInContext(context, { ...app, theme });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const faults = [];
  const legacyWrites = [];
  const modelWrites = [];
  const settingsWrites = [];
  let releaseCreate;
  const creationGate = new Promise((resolve) => {
    releaseCreate = resolve;
  });
  let hostEffort = 'retired';
  let busyFixture = '';
  const stops = [];
  const now = new Date().toISOString();
  const ids = {
    legacy: randomUUID(),
    native: randomUUID(),
    display: randomUUID(),
    session: randomUUID(),
    remote: randomUUID(),
    workspace: randomUUID(),
    host: randomUUID(),
    fresh: randomUUID(),
    receipt: randomUUID(),
    file: randomUUID(),
  };
  const host = { deviceId: ids.host, name: '观察工作站'.repeat(7), location: 'computer' };
  const workspace = { id: ids.workspace, name: 'DPH 合成工作区'.repeat(5) };
  const target = {
    origin: 'remote',
    connectionId: ids.remote,
    projectId: ids.workspace,
    projectName: workspace.name,
    locationName: host.name,
    location: host.location,
    hostId: ids.host,
  };
  const legacy = {
    origin: 'server',
    nativeId: ids.legacy,
    runtime: { backend: 'pi', transport: 'server', location: 'server', projectId: null },
  };
  const remote = {
    origin: 'remote',
    nativeId: ids.native,
    runtime: {
      backend: 'dsh',
      transport: 'dsh-remote',
      location: 'computer',
      projectId: ids.workspace,
      connectionId: ids.remote,
      deviceId: ids.host,
      sessionKey: ids.session,
    },
  };
  const fresh = {
    ...remote,
    nativeId: ids.fresh,
    runtime: { ...remote.runtime, sessionKey: ids.fresh },
  };
  const idle = { state: 'complete', busy: false, label: '已完成' };
  const saved = {
    id: ids.display,
    title: '合成 Pi 旧记录',
    active: legacy,
    segments: [legacy],
    updatedAt: now,
    runState: idle,
  };
  const conversation = {
    id: ids.native,
    title: saved.title,
    updatedAt: now,
    sessionId: ids.session,
    projectId: ids.workspace,
    connectionId: ids.remote,
    state: 'ready',
    status: 'done',
    phase: '',
    error: '',
    stopPending: false,
    connection: 'connected',
    messages: [],
    tools: [],
    interactions: [],
    uiRequests: [],
    queue: [],
    hasMore: false,
    runState: idle,
    actions: [],
    appTools: { available: true, enabled: true, tasks: [] },
  };
  let directory = transfer ? 'ready' : 'empty';
  let checks = 0;
  const created = [];
  let switched = false;
  let freshDisplay;
  let remoteRevoked = false;
  let unknownPrompt = '';
  let historyReads = 0;
  const connections = () =>
    directory === 'ready' ? [{ id: ids.remote, name: host.name, state: 'ready', host }] : [];
  const nativeState = (id = ids.native) => ({
    ...conversation,
    id,
    ...(id === ids.fresh && busyFixture
      ? {
          status: 'running',
          runState: { state: 'executing', busy: true, label: '处理中' },
          messages: [
            {
              id: busyFixture,
              role: 'user',
              text: '合成任务',
              rpcId: busyFixture,
              time: Date.now(),
              thinking: '',
            },
          ],
        }
      : {}),
    connection: remoteRevoked ? 'reconnecting' : 'connected',
    ...(unknownPrompt
      ? { actions: [{ id: unknownPrompt, kind: 'prompt', state: 'unknown' }] }
      : {}),
  });
  const legacyTurns = Array.from({ length: 50 }, (_, index) => ({
    id: randomUUID(),
    seq: index + 2,
    input: '合成历史输入',
    createdAt: now,
    tools: [],
    output: index === 49 ? '合成历史回答' : '历史示例 ' + index,
  }));
  await context.addInitScript(
    ({ owner, server, nativeId, receipt, transfer, file }) => {
      sessionStorage.setItem(
        'astral.outbox:' + JSON.stringify([server, owner, 'server']),
        JSON.stringify([
          {
            status: transfer ? 'queued' : 'unknown',
            files: [],
            error: '',
            payload: {
              id: receipt,
              conversationId: nativeId,
              input: '旧未决消息',
            },
          },
          ...(transfer
            ? [
                {
                  status: 'queued',
                  retrying: false,
                  files: [{ id: file, name: '未传附件.txt', bytes: 7 }],
                  payload: {
                    id: crypto.randomUUID(),
                    conversationId: nativeId,
                    input: '只接续这段文字',
                    attachments: [file],
                  },
                },
              ]
            : []),
        ]),
      );
    },
    {
      owner: app.owner.user.id,
      server: app.server,
      nativeId: ids.legacy,
      receipt: ids.receipt,
      transfer,
      file: ids.file,
    },
  );
  page.on('pageerror', (error) => faults.push(error.message));
  await context.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    if (url.origin !== app.server) {
      faults.push('unexpected external request ' + url.origin);
      return route.abort();
    }
    const json = (body, status = 200) => route.fulfill({ json: body, status });
    if (path === '/api/assistant/conversations' && req.method() === 'GET')
      return json({
        conversations: [freshDisplay, saved].filter(Boolean),
        preferences: { defaultBackend: 'pi' },
      });
    if (path === '/api/assistant/conversations' && req.method() === 'POST') {
      created.push(req.postDataJSON());
      const { id, target: requested } = req.postDataJSON();
      assert.deepEqual(requested, {
        origin: 'remote',
        connectionId: ids.remote,
        projectId: ids.workspace,
      });
      await creationGate;
      freshDisplay = { ...saved, id, title: '新 DPH 对话', active: fresh, segments: [fresh] };
      return json({ conversation: freshDisplay }, 201);
    }
    if (path === '/api/assistant/targets')
      return directory === 'error'
        ? json({ error: '合成工作区访问被拒绝' }, 403)
        : json({ targets: directory === 'ready' ? [target] : [] });
    if (path === '/api/assistant/project-management') return json({ projects: [], computers: [] });
    if (path === '/api/assistant/conversations/' + ids.display + '/switch') {
      assert.equal(req.postDataJSON().target.origin, 'remote');
      switched = true;
      saved.active = remote;
      saved.segments = [legacy, remote];
      return json({ conversation: saved });
    }
    if (path === '/api/pi/conversations/' + ids.legacy && req.method() === 'GET') {
      if (!url.searchParams.has('before')) return json({ turns: legacyTurns });
      historyReads++;
      return json({
        turns: [
          {
            id: randomUUID(),
            seq: 1,
            input: '最早的查找关键词',
            output: '历史第一条回复',
            createdAt: now,
            tools: [],
          },
        ],
      });
    }
    if (path === '/api/pi/tasks/' + ids.receipt && req.method() === 'GET')
      return json({
        task: {
          id: ids.receipt,
          conversationId: ids.legacy,
          input: transfer && ++checks === 1 ? '同号异文' : '旧未决消息',
          status: transfer && checks === 1 ? 'done' : 'interrupted',
        },
      });
    if (path.startsWith('/api/pi/') && req.method() !== 'GET') {
      legacyWrites.push(path);
      return json({ error: '旧入口不应收到写入' }, 409);
    }
    if (path === '/api/agent/remote/status')
      return json({ enabled: true, chatAvailable: true, reason: '', allowedOrigins: [] });
    if (path === '/api/agent/remote/connections') return json({ connections: connections() });
    if (path === '/api/agent/remote/connections/' + ids.remote + '/catalogue')
      return json({ host, workspaces: [workspace], sessions: [] });
    const remoteBase = '/api/agent/remote/conversations';
    if (path === remoteBase)
      return json({
        conversations: [
          ...(freshDisplay ? [nativeState(ids.fresh)] : []),
          ...(switched ? [nativeState()] : []),
        ],
      });
    for (const id of [ids.native, ids.fresh]) {
      if (path === remoteBase + '/' + id) return json({ conversation: nativeState(id) });
      if (path === remoteBase + '/' + id + '/extensions/requests')
        return json({ pending: [], operations: [] });
      if (path === remoteBase + '/' + id + '/stop') {
        stops.push(req.postDataJSON());
        busyFixture = '';
        return json({ conversation: nativeState(id), operation: { state: 'done' } });
      }
      if (path === remoteBase + '/' + id + '/controls') {
        const active = id === ids.fresh;
        if (req.method() === 'POST') {
          const payload = req.postDataJSON();
          settingsWrites.push(payload);
          assert.equal(payload.kind, 'thinking');
          // A completed write can still return the previous observed setting.
          if (settingsWrites.length !== 2) hostEffort = payload.value;
          if (settingsWrites.length === 1) return json({ error: '设置回执暂不可用' }, 503);
        }
        return json({
          operation: { state: 'observed' },
          controls: {
            model: active
              ? { provider: 'demo', model: 'synth', reasoningEffort: hostEffort }
              : null,
            models: active
              ? {
                  groups: [
                    {
                      id: 'demo',
                      models: [
                        {
                          id: 'synth',
                          reasoning: {
                            efforts: [
                              { id: 'high', name: 'High' },
                              { id: 'other', name: '深入' },
                              { id: 'long', name: '超长中文主机档位'.repeat(15) },
                            ],
                            defaultEffort: 'high',
                          },
                        },
                      ],
                    },
                  ],
                }
              : null,
            permissions: null,
            permissionOptions: null,
            skills: active
              ? [{ name: 'sample', description: '合成技能', modelInvocable: true }]
              : null,
            terminal: active ? { maxCols: 120, maxRows: 50, maxInputBytes: 500 } : null,
          },
        });
      }
      if (path === remoteBase + '/' + id + '/files' && req.method() === 'POST') {
        assert.equal(id, ids.native);
        return json(
          {
            file: {
              id: ids.file,
              source: 'dsh',
              name: url.searchParams.get('name'),
              bytes: req.postDataBuffer().length,
            },
          },
          201,
        );
      }
      if (path === remoteBase + '/' + id + '/prompt') {
        assert.equal(id, ids.native);
        const submitted = req.postDataJSON();
        modelWrites.push(submitted);
        unknownPrompt = submitted.id;
        return json({ error: '合成回执丢失' }, 500);
      }
    }
    return route.continue();
  });
  const dialog = () =>
    page
      .getByRole('dialog')
      .filter({ has: page.getByRole('button', { name: '建立对话', exact: true }) });
  const checkFit = async (name) => {
    const size = await page.evaluate(() => ({
      width: innerWidth,
      content: document.documentElement.scrollWidth,
    }));
    assert.ok(size.content <= size.width + 1, name + ' ' + JSON.stringify(size));
    await page.screenshot({
      path: join(output, `${width}-${theme}-${name}.png`),
      animations: 'disabled',
    });
  };

  try {
    await page.goto(app.server);
    if (transfer) {
      const pa = page.locator('.pa-conversation');
      const key = 'astral.outbox:' + JSON.stringify([app.server, app.owner.user.id, 'server']);
      const read = () => page.evaluate((k) => sessionStorage.getItem(k), key);
      const original = await read();
      assert.ok(original);
      await openPaSettings(pa);
      await pa.getByRole('combobox', { name: '目标话题' }).selectOption(ids.display);
      await pa.getByRole('button', { name: '打开完整对话' }).click();
      await page.getByText('合成历史回答', { exact: true }).waitFor();
      const recovery = page.getByRole('region', { name: 'Pi 草稿与送达核对' });
      const unknown = recovery.locator('details').filter({ hasText: '旧未决消息' });
      await unknown.locator('summary').click();
      assert.equal(await unknown.getByRole('button', { name: '将文字草稿带入 DPH' }).count(), 0);
      const check = unknown.getByRole('button', { name: '查询旧回执' });
      await check.click();
      await unknown.getByText('未取得明确回执，请核对旧会话历史。').waitFor();
      await check.click();
      await unknown.getByText('原任务已中断，结果待核对。').waitFor();
      assert.equal(checks, 2);
      const pending = recovery.locator('details').filter({ hasText: '只接续这段文字' });
      await pending.locator('summary').click();
      await pending.getByText('未传附件.txt').first().waitFor();
      const bring = pending.getByRole('button', { name: '将文字草稿带入 DPH' });
      await bring.click();
      const destination = page.getByRole('dialog', { name: '将旧草稿带入 DPH' });
      await destination.getByText(/附件留在旧会话/).waitFor();
      await destination.getByRole('radio').check();
      await page.keyboard.press('Escape');
      await destination.waitFor({ state: 'hidden' });
      assert.equal(await bring.evaluate((b) => document.activeElement === b), true);
      assert.equal(created.length, 0);
      await bring.click();
      const create = destination.getByRole('button', { name: '建立对话', exact: true });
      assert.equal(await create.isDisabled(), true);
      await destination.getByRole('radio').check();
      await create.click();
      const field = page.locator('.assistant-composer textarea:visible');
      await field.waitFor();
      await page.waitForFunction(
        () => document.querySelector('.assistant-composer textarea')?.value === '只接续这段文字',
        undefined,
        { timeout: 5000 },
      );
      assert.equal(await field.inputValue(), '只接续这段文字');
      assert.equal(created.length, 1);
      assert.doesNotMatch(JSON.stringify(created), /只接续|旧未决|未传附件/);
      assert.equal(await page.getByRole('button', { name: /预览 未传附件/ }).count(), 0);
      assert.equal(await read(), original);
      assert.deepEqual(modelWrites, []);
      assert.deepEqual(legacyWrites, []);
      assert.deepEqual(faults, []);
      await checkFit('from-pa');
      console.log(width, 'PA → read-only archive → DPH draft, zero execution');
      return;
    }
    const nav = mobile
      ? page.locator('nav.mobile-bottom-nav')
      : page.locator('aside.sidebar nav[aria-label="主导航"]');
    await nav.getByRole('button', { name: mobile ? /^助手$/ : /^智能助手/ }).click();
    const create = page.getByRole('button', { name: '新建 DPH 对话', exact: true });
    await create.click();
    await dialog().getByText('暂无可用的 DPH 工作区。', { exact: false }).waitFor();
    assert.ok(await dialog().getByRole('button', { name: '建立对话', exact: true }).isDisabled());
    await checkFit('empty');
    directory = 'error';
    await dialog().getByRole('button', { name: '重新读取工作区', exact: true }).click();
    await dialog().getByRole('alert').waitFor();
    await checkFit('unavailable');
    await page.keyboard.press('Escape');
    await dialog().waitFor({ state: 'hidden' });
    assert.equal(await create.evaluate((element) => document.activeElement === element), true);
    directory = 'ready';
    await create.click();
    await dialog().getByRole('button', { name: '重新读取工作区', exact: true }).click();
    const choice = dialog().getByRole('radio');
    await choice.check();
    assert.ok((await choice.locator('..').boundingBox()).height >= 44);
    await checkFit('normal');
    const primary = dialog().getByRole('button', { name: '建立对话', exact: true });
    await primary.focus();
    await page.keyboard.press('Tab');
    assert.equal(
      await dialog()
        .getByRole('button', { name: '关闭新对话' })
        .evaluate((element) => document.activeElement === element),
      true,
    );
    const cancelBox = await dialog()
      .getByRole('button', { name: '取消', exact: true })
      .boundingBox();
    const primaryBox = await primary.boundingBox();
    assert.ok(cancelBox.x < primaryBox.x);
    await primary.click();
    const preparing = page.locator('.preparing-workspace .assistant-composer textarea');
    await preparing.fill('原本希望发送的内容');
    await page.getByRole('button', { name: '提交新对话消息' }).click();
    await preparing.fill('继续编辑的草稿');
    releaseCreate();
    await page.getByRole('textbox', { name: '发送给DSH的消息', exact: true }).waitFor();
    assert.ok(freshDisplay?.id);
    assert.equal(modelWrites.length, 0);

    const field = page.getByRole('textbox', { name: '发送给DSH的消息', exact: true });
    assert.equal(await field.inputValue(), '原本希望发送的内容\n\n继续编辑的草稿');
    const currentTitle = page.getByRole('button', { name: /^对话信息与更多操作/ });
    await currentTitle.click();
    await page
      .getByRole('region', { name: '对话信息' })
      .getByText('主机 · ' + host.name, { exact: true })
      .waitFor();
    await checkFit('identity');
    await page.keyboard.press('Escape');
    assert.ok(await currentTitle.evaluate((el) => el === document.activeElement));
    await page.keyboard.press('Control+f');
    const finder = page.getByRole('searchbox', { name: '查找消息正文' });
    await finder.fill('查找');
    await checkFit('search');
    await finder.press('Escape');
    await finder.waitFor({ state: 'detached' });
    await page
      .getByText(/原思考选项已失效/)
      .first()
      .waitFor();
    await field.fill('切换档位期间不能丢失');
    await field.press('Enter');
    const sendNew = page.getByRole('button', { name: '发送给DSH', exact: true });
    assert.equal(await sendNew.getAttribute('aria-disabled'), 'true');
    const add = page.getByRole('button', { name: '添加与工具', exact: true });
    await add.click();
    const menu = page.getByRole('dialog', { name: '添加与工具', exact: true });
    const efforts = menu.getByRole('combobox', { name: '思考强度' });
    await menu.getByRole('button', { name: '技能', exact: true }).waitFor();
    await menu.getByRole('button', { name: '终端', exact: true }).waitFor();
    assert.equal(await efforts.inputValue(), '');
    assert.deepEqual((await efforts.locator('option').allTextContents()).slice(0, 3), [
      '原选项不可用',
      '深入 · high',
      '深入 · other',
    ]);
    assert.ok(await menu.evaluate((d) => d.scrollWidth <= d.clientWidth + 1));
    await checkFit('efforts');
    await efforts.press('Escape');
    await menu.waitFor({ state: 'detached' });
    assert.ok(await add.evaluate((el) => el === document.activeElement));
    assert.equal(settingsWrites.length, 0);
    await add.click();
    await efforts.selectOption('other');
    await menu
      .getByRole('alert')
      .filter({ hasText: /刷新核对/ })
      .waitFor();
    assert.equal(await sendNew.getAttribute('aria-disabled'), 'true');
    await menu.getByRole('button', { name: '刷新核对' }).click();
    await page.waitForFunction(
      () => document.querySelector('dialog .dph-effort select:enabled')?.value === 'other',
    );
    await efforts.selectOption('high');
    await menu
      .getByRole('alert')
      .filter({ hasText: /档位与选择不一致/ })
      .waitFor();
    assert.equal(await sendNew.getAttribute('aria-disabled'), 'true');
    assert.equal(await field.inputValue(), '切换档位期间不能丢失');
    await menu.getByRole('button', { name: '刷新核对' }).click();
    await page.waitForFunction(
      () => document.querySelector('dialog .dph-effort select:enabled')?.value === 'other',
    );
    await efforts.selectOption('high');
    await page.waitForFunction(
      () => document.querySelector('dialog .dph-effort select:enabled')?.value === 'high',
    );
    await page.keyboard.press('Escape');
    assert.deepEqual(
      settingsWrites.map((x) => x.value),
      ['other', 'high', 'high'],
    );
    assert.equal(await field.inputValue(), '切换档位期间不能丢失');
    assert.equal(modelWrites.length, 0);
    await field.fill('');
    const prefs = page.getByRole('button', { name: '对话设置', exact: true });
    await prefs.click();
    const panel = page.getByRole('dialog', { name: '对话设置' });
    await panel.locator('.dph-effort select:enabled').waitFor();
    assert.equal(await panel.getByRole('combobox', { name: '思考强度' }).inputValue(), 'high');
    await checkFit('settings');
    await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'detached' });
    assert.ok(await prefs.evaluate((el) => el === document.activeElement));
    busyFixture = randomUUID();
    const stop = page.getByRole('button', { name: '停止当前任务', exact: true });
    await stop.click();
    const confirmStop = page.getByRole('dialog', { name: '停止当前任务' });
    await confirmStop.getByRole('button', { name: '确认停止' }).waitFor();
    busyFixture = randomUUID();
    await confirmStop.getByText(/任务状态已变化/).waitFor();
    assert.equal(stops.length, 0);
    await page.keyboard.press('Escape');
    await stop.click();
    await confirmStop.getByRole('button', { name: '确认停止' }).click();
    await stop.waitFor({ state: 'detached' });
    assert.equal(stops.length, 1);
    assert.equal(modelWrites.length, 0);

    await page.keyboard.press('Control+k');
    const palette = page.getByRole('dialog', { name: '命令面板' });
    await palette.getByRole('combobox').fill('合成 Pi 旧记录');
    await palette.getByRole('option', { name: /合成 Pi 旧记录/ }).click();
    await page.getByText('合成历史回答', { exact: true }).waitFor();
    assert.equal(await page.locator('textarea:visible').count(), 0);
    await page.getByRole('button', { name: '查找本对话消息', exact: true }).click();
    const find = page.getByRole('searchbox', { name: '查找消息正文' });
    await find.fill('最早的查找关键词');
    await page.getByRole('button', { name: '查找更早一页' }).click();
    await page.getByText('最早的查找关键词', { exact: true }).waitFor();
    await find.press('Enter');
    assert.equal(await page.locator('[data-find-hit="user"]').count(), 1);
    assert.ok(historyReads > 0);
    await find.press('Escape');
    await page.getByText('旧消息送达核对', { exact: true }).click();
    await page.getByRole('button', { name: '查询旧回执', exact: true }).click();
    await page.getByText('原任务已中断，结果待核对。').waitFor();
    assert.equal(await page.getByRole('button', { name: '原编号重试', exact: true }).count(), 0);
    await checkFit('history');
    await page.getByRole('button', { name: '带到 DPH 新对话', exact: true }).click();
    const handoff = page.getByRole('dialog', { name: '带到 DPH 新对话' });
    await handoff.getByRole('radio').check();
    await handoff.getByRole('button', { name: '建立并带入', exact: true }).click();
    await page.locator('.assistant-composer textarea').waitFor();
    assert.ok(switched);
    assert.equal(
      modelWrites.length,
      0,
      'migration opens a composer without sending a model request',
    );

    const input = page.locator('.assistant-composer textarea');
    await input.fill('保留在 DPH 的合成草稿');
    const [uploaded] = await Promise.all([
      page.waitForResponse((response) => response.url().includes('/files?name=')),
      page.locator('.dsh-workspace input[type=file]').setInputFiles({
        name: '合成附件.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('synthetic'),
      }),
    ]);
    assert.equal(uploaded.status(), 201);
    const stagedAttachment = page.getByRole('button', { name: '预览 合成附件.txt', exact: true });
    await stagedAttachment.waitFor();
    remoteRevoked = true;
    const send = page.getByRole('button', { name: '发送给DSH' });
    await page.waitForFunction(
      () =>
        document.querySelector('button[aria-label="发送给DSH"]')?.getAttribute('aria-disabled') ===
        'true',
    );
    await input.press('Enter');
    assert.equal(await input.inputValue(), '保留在 DPH 的合成草稿');
    assert.equal(await stagedAttachment.count(), 1);
    assert.equal(modelWrites.length, 0);
    await checkFit('disconnected');
    assert.ok(
      await input.evaluate((el) => {
        const form = el.closest('.assistant-composer');
        return (
          document.activeElement === el &&
          getComputedStyle(el).outlineStyle === 'none' &&
          (getComputedStyle(form).outlineStyle === 'solid' ||
            getComputedStyle(form).boxShadow !== 'none')
        );
      }),
      '断联编辑草稿时仅由整个输入框提供焦点反馈',
    );
    remoteRevoked = false;
    await page.waitForFunction(
      () =>
        document.querySelector('button[aria-label="发送给DSH"]')?.getAttribute('aria-disabled') !==
        'true',
    );
    await Promise.all([
      page.waitForResponse((response) => response.url().endsWith('/prompt')),
      send.click(),
    ]);
    assert.equal(modelWrites.length, 1);
    assert.equal(modelWrites[0].text, '保留在 DPH 的合成草稿');
    assert.deepEqual(modelWrites[0].attachments, [ids.file]);
    await page.getByText('结果待核对', { exact: false }).first().waitFor();
    await page.waitForResponse(
      (response) => response.url().endsWith(ids.native) && response.request().method() === 'GET',
    );
    assert.equal(modelWrites.length, 1, 'polling cannot replay an unknown DPH operation');
    assert.deepEqual(legacyWrites, []);
    assert.deepEqual(faults, []);
    console.log(
      `${width}×${height} ${theme}: empty, failure, keyboard, fresh DPH, paginated search, read-only receipts, handoff, attachment preservation, unknown DPH receipt`,
    );
  } catch (error) {
    await page.screenshot({ path: join(output, width + '-failure.png') }).catch(() => {});
    console.error('browser faults', faults);
    console.error(
      await page
        .locator('body')
        .innerText()
        .then((s) => s.slice(0, 400))
        .catch(() => ''),
    );
    throw error;
  } finally {
    await context.close();
  }
}

try {
  browser = await (await loadChromium()).launch({ executablePath: chromePath });
  await verify(1024, 640, 'light');
  await verify(320, 720, 'dark');
  await verify(1024, 640, 'light', true);
  await verify(320, 720, 'dark', true);
} finally {
  await browser?.close();
  await app.close();
}

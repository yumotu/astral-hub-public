// Checks that the assistant's own runtime (Pi) calls a plugin function when the
// model asks for it, and that the result reaches the reply.
//
// The image is built from this checkout first:
//   docker build -f deploy/pi/Dockerfile -t astral-pi-verify:<commit> deploy/pi
//
// Real model (two paid conversations, about eight model requests):
//   ASTRAL_PI_IMAGE=astral-pi-verify:<commit> DEEPSEEK_API_KEY=… \
//   node scripts/verification/plugin-pi-runtime.mjs [output directory]
//
// Fixed answers instead of the model (no key, no paid requests):
//   ASTRAL_PI_IMAGE=astral-pi-verify:<commit> \
//   node scripts/verification/plugin-pi-runtime.mjs --synthetic-model [output directory]
// Fixed answers also exercise a plugin function that requires user confirmation.
//
// A disposable container runs the image, and the app runs from this checkout on
// the host and connects to it. The container is removed when the script ends.
//
// --synthetic-model replaces the model with a local stand-in that gives fixed
// answers, so the whole path can be tried without a key. Only a run without it
// shows that a real model chooses to call the plugin. The key is read from the
// environment, handed to the container through the environment, and is never
// printed or written.
import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createApp } from '../../server/index.mjs';
import {
  confirmationFiles,
  confirmationFunction,
  exercisePluginDecision,
  pluginReceipts,
} from '../../tests/fixtures/plugin-confirmation.mjs';
import { makeZip } from '../../tests/fixtures/plugin-zip.mjs';

const exec = promisify(execFile);
const root = fileURLToPath(new URL('../..', import.meta.url));
const synthetic = process.argv.includes('--synthetic-model');
const output = resolve(
  process.argv.slice(2).find((value) => !value.startsWith('--')) ??
    join(tmpdir(), 'astral-plugin-pi'),
);
const image = process.env.ASTRAL_PI_IMAGE || '';
const key = process.env.DEEPSEEK_API_KEY || '';
const model = process.env.DEEPSEEK_MODEL || 'deepseek-flash';
const note = '周三评审新界面；周五前交季度小结；回复设计师关于图标的问题。';
const items = ['评审', '季度小结', '设计师'];
const tidyText = '评审新界面\n交季度小结\n回复设计师关于图标的问题';
const morningText = '今天没有安排日程，也没有新的简报。';
const confirmationPrompt = '请调用需要确认的验收功能，回执内容：';
const decisionCases = [
  { decision: 'deny', text: '拒绝后的请求', label: '用户拒绝插件调用', state: 'denied' },
  { decision: 'confirm', text: '确认后的请求', label: '用户确认插件调用', state: 'done' },
];
const confirmationCatalogs = new Map();
const roundMs = synthetic ? 90000 : 300000;
const report = {
  mode: synthetic ? 'synthetic model' : 'real model',
  model,
  image,
  appModelRequests: 0,
  checks: [],
};
const check = (name, ok, detail) =>
  report.checks.push({ name, ok: !!ok, ...(detail === undefined ? {} : { detail }) });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const text = (content) =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map((part) => (typeof part?.text === 'string' ? part.text : '')).join('')
      : '';
const redact = (value) =>
  key.length > 8 ? String(value).replaceAll(key, '<已隐去密钥>') : String(value);
const short = (value) => {
  const s = typeof value === 'string' ? value : JSON.stringify(value);
  return s.length > 600 ? s.slice(0, 600) + '…' : s;
};

if (!image) {
  console.error('需要环境变量 ASTRAL_PI_IMAGE，它应该指向用 deploy/pi/Dockerfile 构建的镜像。');
  process.exit(2);
}
if (!synthetic && !key) {
  console.error(
    '需要环境变量 DEEPSEEK_API_KEY；只想用固定应答检查这条路径请加 --synthetic-model。',
  );
  process.exit(2);
}

// The stand-in receives the requests Pi sends to the model and answers the way
// the assistant is expected to: read the catalog, call the plugin, then reply.
function reply(body) {
  const messages = body.messages ?? [];
  if (!body.tools?.length)
    return { text: text(messages[0]?.content).includes('日程和简报') ? morningText : tidyText };
  const asked = text(messages.filter((m) => m.role === 'user').at(-1)?.content);
  const morning = asked.includes('今日速览');
  const results = messages.filter((m) => m.role === 'tool');
  let last = null;
  try {
    last = results.length ? JSON.parse(results.at(-1).content) : null;
  } catch {}
  if (!results.length) return { call: { action: 'catalog' } };
  if (asked.startsWith(confirmationPrompt)) {
    if (Array.isArray(last?.functions)) {
      const value = asked.slice(confirmationPrompt.length);
      // Pi's persisted tool event truncates large catalogs. Inspect the catalog
      // forwarded to the model, where the last entries are still present.
      confirmationCatalogs.set(
        value,
        last.functions.some(
          (item) => item.name === confirmationFunction && item.confirmation === true,
        ),
      );
      return {
        call: {
          action: 'invoke',
          name: confirmationFunction,
          input: { text: value },
        },
      };
    }
    return {
      text:
        last?.state === 'denied' ? '用户已拒绝。' : `已记录：${last?.result?.text ?? '缺少回执'}`,
    };
  }
  if (Array.isArray(last?.functions))
    return {
      call: morning
        ? { action: 'invoke', name: 'plugin.daily-brief.morning', input: {} }
        : { action: 'invoke', name: 'plugin.daily-brief.tidy', input: { text: note } },
    };
  return { text: morning ? morningText : `整理结果：\n${tidyText}` };
}

const standIn = createServer(async (req, res) => {
  if (req.method !== 'POST' || !req.url?.endsWith('/chat/completions')) {
    res.writeHead(404).end();
    return;
  }
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw);
  const answer = reply(body);
  (report.piRequests ??= []).push({
    stream: body.stream === true,
    tools: body.tools?.length ?? 0,
    messages: body.messages?.length ?? 0,
    answer: answer.call ? 'call ' + answer.call.action : 'text',
  });
  const base = { id: 'chatcmpl-stand-in', created: 1, model: body.model };
  const usage = { prompt_tokens: 12, completion_tokens: 12, total_tokens: 24 };
  const toolCall = answer.call
    ? {
        id: 'call-stand-in-' + report.piRequests.length,
        type: 'function',
        function: { name: 'app_functions', arguments: JSON.stringify(answer.call) },
      }
    : undefined;
  if (!body.stream) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        ...base,
        choices: [
          {
            index: 0,
            finish_reason: toolCall ? 'tool_calls' : 'stop',
            message: {
              role: 'assistant',
              content: toolCall ? null : answer.text,
              ...(toolCall ? { tool_calls: [toolCall] } : {}),
            },
          },
        ],
        usage,
      }),
    );
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const send = (choices, extra = {}) =>
    res.write(
      'data: ' +
        JSON.stringify({ ...base, object: 'chat.completion.chunk', choices, ...extra }) +
        '\n\n',
    );
  if (toolCall) {
    send([
      {
        index: 0,
        delta: { role: 'assistant', tool_calls: [{ index: 0, ...toolCall }] },
        finish_reason: null,
      },
    ]);
    send([{ index: 0, delta: {}, finish_reason: 'tool_calls' }]);
  } else {
    send([{ index: 0, delta: { role: 'assistant', content: answer.text }, finish_reason: null }]);
    send([{ index: 0, delta: {}, finish_reason: 'stop' }]);
  }
  if (body.stream_options?.include_usage) send([], { usage });
  res.write('data: [DONE]\n\n');
  res.end();
});

const dir = await mkdtemp(join(tmpdir(), 'astral-plugin-pi-'));
const container = 'astral-pi-verify-' + randomBytes(5).toString('hex');
const bridgeToken = randomBytes(24).toString('hex');
const adminToken = randomBytes(24).toString('hex');
const password = 'Aa1!' + randomBytes(12).toString('hex');
// What the app hands to Pi for each task: the task-specific access to functions.
const handed = new Map();
let app;
let bridge;
let base;
let containerStarted = false;

async function docker(args, extra) {
  return exec('docker', args, {
    maxBuffer: 16 * 1024 * 1024,
    ...extra,
    env: {
      ...process.env,
      PI_BRIDGE_TOKEN: bridgeToken,
      DEEPSEEK_API_KEY: synthetic ? 'synthetic-model' : key,
      DEEPSEEK_MODEL: model,
      ...extra?.env,
    },
  });
}

const api = async (path, data, authorization, method) => {
  const response = await fetch(base + '/api' + path, {
    method: method ?? (data === undefined ? 'GET' : 'POST'),
    headers: {
      'Content-Type': 'application/json',
      ...(authorization ? { Authorization: authorization } : {}),
    },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    signal: AbortSignal.timeout(30000),
  });
  let body;
  try {
    body = await response.json();
  } catch {
    body = {};
  }
  return { status: response.status, body };
};

try {
  await mkdir(output, { recursive: true });
  if (synthetic) {
    // Pi reads its model settings from this file; the stand-in replaces the
    // model's address, everything else stays as in the repository.
    await new Promise((resolve) => standIn.listen(0, '127.0.0.1', resolve));
    const settings = JSON.parse(await readFile(resolve(root, 'deploy/pi/models.json'), 'utf8'));
    settings.providers['astral-deepseek'].baseUrl =
      `http://host.docker.internal:${standIn.address().port}/v1`;
    await writeFile(join(dir, 'models.json'), JSON.stringify(settings));
  }

  // 1. The real assistant runtime, from the image, in a container of its own.
  //    It runs with the limits production gives its Pi container (see the pi
  //    service in deploy/compose.*.yml); its two data directories are temporary.
  await docker([
    'run',
    '-d',
    '--pull=never',
    '--init',
    '--read-only',
    '--cap-drop',
    'ALL',
    '--security-opt',
    'no-new-privileges:true',
    '--security-opt',
    'seccomp=unconfined',
    '--security-opt',
    'apparmor=unconfined',
    '--memory',
    '1g',
    '--pids-limit',
    '512',
    '--cpus',
    '1.5',
    '--tmpfs',
    '/tmp:size=128m,mode=1777',
    '--tmpfs',
    '/home/node/.pi:mode=1777',
    '--tmpfs',
    '/workspace:mode=1777',
    '--name',
    container,
    '-p',
    '127.0.0.1::8790',
    '-e',
    'PI_MAX_CONCURRENT=5',
    '-e',
    'PI_BRIDGE_TOKEN',
    '-e',
    'DEEPSEEK_API_KEY',
    '-e',
    'DEEPSEEK_MODEL',
    ...(synthetic ? ['-v', `${join(dir, 'models.json')}:/bridge/models.json:ro`] : []),
    image,
  ]);
  containerStarted = true;
  const published = (await docker(['port', container, '8790/tcp'])).stdout.trim();
  bridge = `http://${published}`;
  let healthy = null;
  for (let i = 0; i < 240 && !healthy?.ready; i++) {
    await sleep(500);
    try {
      const response = await fetch(bridge + '/health', {
        headers: { Authorization: `Bearer ${bridgeToken}` },
        signal: AbortSignal.timeout(3000),
      });
      if (response.ok) healthy = await response.json();
    } catch {}
  }
  check('Pi 在一次性容器里启动并就绪', healthy?.ready === true, {
    version: healthy?.version,
    model: healthy?.model,
    diagnostic: healthy?.pluginActivation?.diagnostic?.details,
  });
  if (!healthy?.ready) throw new Error('Pi 没有就绪。');

  // 2. The app from this checkout, connected to that Pi.
  const reserved = createServer();
  await new Promise((resolve) => reserved.listen(0, '127.0.0.1', resolve));
  const port = reserved.address().port;
  await new Promise((resolve) => reserved.close(resolve));
  const appAccessUrl = `http://host.docker.internal:${port}/api/pi/app-access`;
  app = await createApp({
    token: adminToken,
    dataDir: join(dir, 'app'),
    notifications: { start: false },
    startFocusRadar: false,
    startBriefings: false,
    startSuperagentDph: false,
    startPersonalSchedules: false,
    startInvestmentScheduler: false,
    generateTitle: async () => '插件调用验证',
    piConfig: {
      url: bridge,
      token: bridgeToken,
      fetch: async (url, options) => {
        if (String(url).endsWith('/run/stream')) {
          const payload = JSON.parse(options.body);
          if (payload.appAccess) handed.set(payload.requestId, payload.appAccess);
        }
        return fetch(url, options);
      },
    },
    appAccessUrl,
    aiConfig: {
      apiKey: synthetic ? 'synthetic-model' : key,
      model,
      // Every model request the app itself makes here comes from a plugin function.
      fetch: (url, options) => {
        report.appModelRequests += 1;
        return synthetic
          ? fetch(`http://127.0.0.1:${standIn.address().port}/v1/chat/completions`, options)
          : fetch(url, options);
      },
    },
  });
  await new Promise((resolve) => app.server.listen(port, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${port}`;
  const db = app.store.db;
  // Every model request the app itself makes comes from a plugin function here.
  const usageBefore = () =>
    db.prepare('SELECT count(*) n FROM ai_usage WHERE source=?').get('plugin:daily-brief').n;

  const owner = (
    await api('/auth/bootstrap', {
      username: 'owner',
      displayName: '管理员',
      password,
      adminToken,
    })
  ).body;
  const status = await api('/pi/status', undefined, `Bearer ${owner.token}`);
  check(
    '应用连上了 Pi，并把它报告为可用',
    status.status === 200 && status.body.available === true && !!status.body.version,
    { version: status.body.version, model: status.body.model, error: status.body.error },
  );
  const anonymous = await api('/pi/app-access', { action: 'catalog' }, '');
  check('不带任务授权的请求不能调用星屿功能', anonymous.status === 403, anonymous.status);

  const packed = join(dir, 'daily-brief.astral-plugin');
  await exec(
    process.execPath,
    ['scripts/pack-plugin.mjs', 'examples/plugins/daily-brief', packed],
    {
      cwd: root,
    },
  );
  const upload = await api(
    '/plugin-packages/imports',
    {
      name: 'daily-brief.astral-plugin',
      data: (await readFile(packed)).toString('base64'),
    },
    `Bearer ${owner.token}`,
  );
  const imported = (
    await api(
      `/plugin-packages/imports/${upload.body.importId}/confirm`,
      {},
      `Bearer ${owner.token}`,
    )
  ).body;
  check(
    '管理员通过真实接口导入了示例插件',
    imported.package?.id === 'daily-brief' && imported.package.enabled === true,
    imported.error ?? imported.package?.state,
  );

  const eventsOf = (ownerId, id) =>
    db
      .prepare('SELECT event FROM pi_task_events WHERE owner=? AND task_id=? ORDER BY seq')
      .all(ownerId, id)
      .map((row) => JSON.parse(row.event));
  const callsOf = (events) => {
    const starts = events.filter((e) => e.type === 'tool_start' && e.name === 'app_functions');
    return starts.map((start) => {
      let args = {};
      try {
        args = JSON.parse(start.arguments);
      } catch {}
      const end = events.find((e) => e.type === 'tool_end' && e.id === start.id);
      let result = null;
      try {
        result = JSON.parse(end?.output);
      } catch {}
      return { args, end, result };
    });
  };
  const round = async (label, session, ownerId, input, handleRequest) => {
    const id = randomUUID();
    const usage = usageBefore();
    const accepted = await api(
      '/pi/tasks',
      { id, conversationId: randomUUID(), input },
      `Bearer ${session}`,
    );
    check(`${label}：应用接受了这条对话`, accepted.status === 202, accepted.body);
    if (accepted.status !== 202) return null;
    await handleRequest?.(id);
    let task = null;
    for (let i = 0; i < roundMs / 500 && !task; i++) {
      await sleep(500);
      task = (await api('/pi/tasks', undefined, `Bearer ${session}`)).body.tasks?.find(
        (t) => t.id === id && !['queued', 'running', 'stopping'].includes(t.status),
      );
    }
    if (!task) {
      await api(`/pi/tasks/${id}`, undefined, `Bearer ${session}`, 'DELETE');
      check(`${label}：对话在限定时间内结束`, false, `${roundMs / 1000} 秒内没有结束`);
      return null;
    }
    check(`${label}：对话正常结束`, task.status === 'done', {
      status: task.status,
      error: task.error,
    });
    const events = eventsOf(ownerId, id);
    const responses = events.filter((e) => e.type === 'response_start').length;
    report.piModelResponses = (report.piModelResponses ?? 0) + responses;
    await writeFile(
      join(output, `${label}.json`),
      JSON.stringify(
        {
          input,
          reply: task.output,
          responses,
          calls: callsOf(events).map((c) => ({
            args: c.args,
            error: c.end?.error,
            result: c.result,
          })),
        },
        null,
        2,
      ),
    );
    return { task, events, calls: callsOf(events), usage };
  };
  const revokeCheck = async (label, taskId) => {
    const token = handed.get(taskId)?.token;
    const again = await api(
      '/pi/app-access',
      { action: 'catalog' },
      token ? `Bearer ${token}` : '',
    );
    check(`${label}：任务专属的授权在对话结束后失效`, !!token && again.status === 403, {
      handed: !!token,
      status: again.status,
    });
  };
  const functionRow = (ownerId, taskId, name) =>
    db
      .prepare(
        'SELECT origin,task,conversation,name,state,result,error FROM app_function_calls WHERE owner=? AND task=? AND name=?',
      )
      .get(ownerId, taskId, name);

  // 3. An administrator asks for the plugin's tidy function.
  const first = await round(
    '管理员整理笔记',
    owner.token,
    owner.user.id,
    `请使用星屿的软件功能整理下面的笔记，不要自己整理：${note}`,
  );
  if (first) {
    const [catalog, invoke, ...rest] = first.calls;
    check('模型先查询了星屿的功能目录', catalog?.args.action === 'catalog', catalog?.args);
    check(
      '模型发起了对插件功能的调用',
      invoke?.args.action === 'invoke' &&
        invoke.args.name === 'plugin.daily-brief.tidy' &&
        invoke.args.input?.text === note,
      invoke?.args ?? first.calls.map((c) => c.args),
    );
    const call = functionRow(owner.user.id, first.task.id, 'plugin.daily-brief.tidy');
    check('这次调用由助手对话发起，并且已经完成', call?.origin === 'pi' && call?.state === 'done', {
      origin: call?.origin,
      state: call?.state,
      error: call?.error,
    });
    const result = invoke?.result?.result?.text ?? '';
    const lines = result.split('\n').filter((line) => line.trim());
    check('插件返回了不超过三条的要点', lines.length > 0 && lines.length <= 3, result);
    check('要点里有笔记的内容', items.filter((item) => result.includes(item)).length >= 2, result);
    check(
      '这次工具调用成功结束，没有再发起别的功能调用',
      invoke?.end?.error === false && !rest.length,
      {
        error: invoke?.end?.error,
        extra: rest.length,
      },
    );
    check(
      '插件的整理结果回到了模型的回答里',
      items.filter((item) => first.task.output.includes(item)).length >= 2,
      first.task.output,
    );
    check(
      '插件调用模型的用量记在发起对话的管理员账号上',
      usageBefore() === first.usage + 1 &&
        db
          .prepare('SELECT owner FROM ai_usage WHERE source=? ORDER BY rowid DESC LIMIT 1')
          .get('plugin:daily-brief').owner === owner.user.id,
    );
    await revokeCheck('管理员整理笔记', first.task.id);
  }

  // 4. A member asks for the morning briefing; the plugin then reads this
  //    member's own agenda and briefing through the app's functions.
  const invite = (await api('/auth/invitations', {}, `Bearer ${owner.token}`)).body;
  const member = (
    await api('/auth/register', {
      username: 'member',
      displayName: '成员',
      password,
      invite: invite.code,
    })
  ).body;
  const second = await round(
    '成员生成今日速览',
    member.token,
    member.user.id,
    '请使用星屿的软件功能为我生成今日速览，不要自己编写。',
  );
  if (second) {
    const invoke = second.calls.find((c) => c.args.action === 'invoke');
    check(
      '模型为这位成员发起了对插件功能的调用',
      invoke?.args.name === 'plugin.daily-brief.morning',
      second.calls.map((c) => c.args),
    );
    const call = functionRow(member.user.id, second.task.id, 'plugin.daily-brief.morning');
    check(
      '这次调用记在这位成员名下，由助手对话发起并已完成',
      call?.origin === 'pi' && call?.state === 'done',
      { origin: call?.origin, state: call?.state, error: call?.error },
    );
    check(
      '插件读到的是这位成员自己的日程和简报，并给出了速览',
      typeof invoke?.result?.result?.text === 'string' &&
        invoke.result.result.text.trim().length > 0 &&
        invoke.end?.error === false,
      invoke?.result?.result ?? invoke?.end,
    );
    check('速览回到了模型的回答里', second.task.output.trim().length > 0, second.task.output);
    check(
      '这次用量记在这位成员的账号上',
      usageBefore() === second.usage + 1 &&
        db
          .prepare('SELECT owner FROM ai_usage WHERE source=? ORDER BY rowid DESC LIMIT 1')
          .get('plugin:daily-brief').owner === member.user.id,
    );
    await revokeCheck('成员生成今日速览', second.task.id);
  }

  // 5. A separate test plugin records an isolated receipt only after confirmation.
  if (synthetic) {
    const auth = `Bearer ${owner.token}`;
    const staged = await api(
      '/plugin-packages/imports',
      {
        name: 'confirmation-test.astral-plugin',
        data: Buffer.from(makeZip(confirmationFiles)).toString('base64'),
      },
      auth,
    );
    if (staged.status !== 200 || !staged.body.importId)
      throw new Error(`确认验收插件无法导入：${staged.status}`);
    const installed = await api(
      `/plugin-packages/imports/${staged.body.importId}/confirm`,
      {},
      auth,
    );
    if (installed.status !== 200 || installed.body.package?.enabled !== true)
      throw new Error(`确认验收插件无法启用：${installed.status}`);

    for (const { decision, text: value, label, state } of decisionCases) {
      let proposal;
      const result = await round(
        label,
        owner.token,
        owner.user.id,
        confirmationPrompt + value,
        async (taskId) => {
          proposal = await exercisePluginDecision({
            request: api,
            db,
            owner,
            member,
            taskId,
            text: value,
            decision,
            signal: AbortSignal.timeout(roundMs),
          });
          check(`${label}：核对待确认预览、账号归属、决定重放和实际写入次数`, true);
        },
      );
      if (!result) continue;
      const [catalog, invoke, ...rest] = result.calls;
      check(
        `${label}：目录标明该功能需要确认`,
        catalog?.args.action === 'catalog' && confirmationCatalogs.get(value) === true,
      );
      check(
        `${label}：Pi 只调用一次并收到决定`,
        invoke?.args.name === confirmationFunction &&
          invoke.args.input?.text === value &&
          invoke.result?.id === proposal?.id &&
          invoke.result?.state === state &&
          invoke.end?.error === (decision === 'deny') &&
          rest.length === 0,
        {
          args: invoke?.args,
          state: invoke?.result?.state,
          error: invoke?.end?.error,
          extra: rest.length,
        },
      );
      check(
        `${label}：决定到达助手回复`,
        result.task.output.includes(decision === 'deny' ? '用户已拒绝。' : `已记录：${value}`),
        result.task.output,
      );
      await revokeCheck(label, result.task.id);
    }
    const receipts = pluginReceipts(db);
    check(
      '拒绝与确认两轮合计只写入一条已确认的回执',
      receipts.length === 1 &&
        receipts[0].owner === owner.user.id &&
        receipts[0].text === decisionCases[1].text,
      receipts,
    );
  }

  // 6. Each task received an access of its own.
  const tokens = [...handed.values()];
  check(
    '应用交给 Pi 的是每个任务各自的功能授权',
    tokens.length === 2 + (synthetic ? decisionCases.length : 0) &&
      tokens.every((t) => t.url === appAccessUrl && t.token?.length >= 32) &&
      new Set(tokens.map((t) => t.token)).size === tokens.length,
    tokens.map((t) => ({ url: t.url, token: typeof t.token === 'string' ? t.token.length : null })),
  );
  const running = (
    await api('/plugin-packages', undefined, `Bearer ${owner.token}`)
  ).body.packages.find((item) => item.id === 'daily-brief');
  check(
    '对话之后，管理员看到这个插件的进程正在运行',
    running?.runtime?.state === 'ready',
    running?.runtime,
  );
} catch (error) {
  check('验证过程没有意外中断', false, redact(error?.stack ?? error));
  try {
    const logs = await docker(['logs', '--tail', '60', container]);
    report.containerLog = redact(logs.stdout + logs.stderr)
      .split('\n')
      .slice(-60);
  } catch {}
} finally {
  if (app) {
    app.server.closeAllConnections?.();
    await new Promise((resolve) => app.server.close(resolve));
  }
  if (standIn.listening) await new Promise((resolve) => standIn.close(resolve));
  if (containerStarted) await docker(['rm', '-f', container]).catch(() => {});
  await rm(dir, { recursive: true, force: true });
}

const failed = report.checks.filter((item) => !item.ok);
await mkdir(output, { recursive: true });
await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2));
for (const item of report.checks)
  console.log(
    `${item.ok ? '通过' : '失败'}  ${item.name}${item.ok ? '' : '  ' + short(item.detail ?? '')}`,
  );
console.log(
  `${report.checks.length - failed.length} 项通过、${failed.length} 项失败；助手收到模型回复 ${report.piModelResponses ?? 0} 次，应用发出模型请求 ${report.appModelRequests} 次`,
);
for (const line of report.containerLog ?? []) console.log('容器日志  ' + line);
process.exit(failed.length ? 1 : 0);

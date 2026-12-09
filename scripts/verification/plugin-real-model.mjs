// Checks the plugin interface against the model configured for this machine.
//
//   DEEPSEEK_API_KEY=… node scripts/verification/plugin-real-model.mjs
//   node scripts/verification/plugin-real-model.mjs --self-check
//
// The key is read from the environment and is never printed or written. The
// self-check replaces the model with fixed answers and needs neither a key nor
// the network, so the script itself can be tried before spending paid calls.
//
// 1. The example plugin's page function calls the model through the real app.
// 2. The model, offered the same app_functions tool the assistant offers, calls
//    the plugin function itself. This drives the server code behind that tool
//    directly; it does not pass through the assistant's own runtime.
import { execFile as execFileAsync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import appPackage from '../../package.json' with { type: 'json' };
import { createApp } from '../../server/index.mjs';
import { createAppFunctions } from '../../server/app-functions.mjs';
import { preparePluginPackage, writePluginTree } from '../../server/plugin-package-files.mjs';
import { createPluginRunner } from '../../server/plugin-runner.mjs';
import { createPluginRuntime } from '../../server/plugin-runtime.mjs';
import { completion } from '../../shared/ai.mjs';

const execFile = promisify(execFileAsync);
const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const selfCheck = process.argv.includes('--self-check');
const note = '周三评审新界面；周五前交季度小结；回复设计师关于图标的问题。';
const items = ['评审', '季度小结', '设计师'];
const mentions = (text) => items.filter((item) => text.includes(item)).length;
const report = { mode: selfCheck ? 'self-check' : 'real model', modelRequests: 0, checks: [] };
const check = (name, ok, detail) =>
  report.checks.push({ name, ok: !!ok, ...(detail === undefined ? {} : { detail }) });

// The tool definition is the one the assistant runtime registers (deploy/pi/app-tools.mjs).
const tool = {
  type: 'function',
  function: {
    name: 'app_functions',
    description:
      '使用自然语言任务操作当前账号的软件功能。先catalog获取实时功能名和严格参数，invoke执行（input为参数对象）。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['catalog', 'invoke', 'status'] },
        name: { type: 'string', maxLength: 81 },
        input: { type: 'object', additionalProperties: {} },
        id: { type: 'string' },
        callId: { type: 'string', maxLength: 128 },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
};
const summary = `• 周三评审新界面\n• 周五前交季度小结\n• 回复设计师关于图标的问题`;
const fixedAnswer = async (url, options) => {
  report.modelRequests += 1;
  const body = JSON.parse(options.body);
  const answered = body.messages.some((message) => message.role === 'tool');
  const toolCalls =
    body.tools && !answered
      ? [
          {
            id: 'call-self-check',
            type: 'function',
            function: {
              name: 'app_functions',
              arguments: JSON.stringify({
                action: 'invoke',
                name: 'plugin.daily-brief.tidy',
                input: { text: note },
              }),
            },
          },
        ]
      : undefined;
  return Response.json({
    choices: [
      {
        finish_reason: toolCalls ? 'tool_calls' : 'stop',
        message: {
          role: 'assistant',
          content: toolCalls ? null : body.tools ? `整理结果：\n${summary}` : summary,
          ...(toolCalls ? { tool_calls: toolCalls } : {}),
        },
      },
    ],
    usage: { prompt_tokens: 12, completion_tokens: 12, total_tokens: 24 },
  });
};

const config = {
  apiKey: selfCheck ? 'self-check' : process.env.DEEPSEEK_API_KEY || '',
  model: process.env.DEEPSEEK_MODEL || 'deepseek-flash',
  baseUrl: 'https://api.deepseek.com',
  fetch: async (...args) => {
    report.modelRequests += 1;
    return fetch(...args);
  },
};
if (selfCheck) config.fetch = fixedAnswer;
if (!config.apiKey) {
  console.error('需要环境变量 DEEPSEEK_API_KEY；只想检查脚本本身请加 --self-check。');
  process.exit(2);
}

const dir = await mkdtemp(join(tmpdir(), 'astral-plugin-real-'));
const token = randomBytes(24).toString('hex');
const password = 'Aa1!' + randomBytes(12).toString('hex');
let app;
let db;
let runner;
try {
  // 1. The real app: an administrator imports the example plugin, a member uses its page.
  app = await createApp({
    token,
    dataDir: join(dir, 'app'),
    aiConfig: { apiKey: config.apiKey, model: config.model, fetch: config.fetch },
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const api = async (
    path,
    data,
    authorization = `Bearer ${token}`,
    method = data ? 'POST' : 'GET',
  ) => {
    const response = await fetch(`http://127.0.0.1:${app.server.address().port}/api${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(authorization ? { Authorization: authorization } : {}),
      },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    });
    const text = await response.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      body = { error: text.slice(0, 300) };
    }
    return { status: response.status, body };
  };
  const owner = (
    await api('/auth/bootstrap', {
      username: 'owner',
      displayName: '管理员',
      password,
      adminToken: token,
    })
  ).body;
  const invite = (await api('/auth/invitations', {}, owner.token)).body;
  const member = (
    await api('/auth/register', {
      username: 'member',
      displayName: '成员',
      password,
      invite: invite.code,
    })
  ).body;
  const output = join(dir, 'daily-brief.astral-plugin');
  await execFile(
    process.execPath,
    ['scripts/pack-plugin.mjs', 'examples/plugins/daily-brief', output],
    {
      cwd: root,
    },
  );
  const bytes = new Uint8Array(await readFile(output));
  const upload = await api(
    '/plugin-packages/imports',
    { name: 'daily-brief.astral-plugin', data: Buffer.from(bytes).toString('base64') },
    owner.token,
  );
  check(
    '上传接口接受了插件包并返回预览',
    upload.status === 200 && typeof upload.body.importId === 'string',
    upload.body.error ?? { package: upload.body.package?.id, files: upload.body.files?.length },
  );
  const imported = (
    await api(`/plugin-packages/imports/${upload.body.importId}/confirm`, {}, owner.token)
  ).body;
  check(
    '管理员通过真实接口导入了示例插件',
    imported.package?.id === 'daily-brief' && imported.package.enabled === true,
    imported.error ?? {
      id: imported.package?.id,
      enabled: imported.package?.enabled,
      state: imported.package?.state,
    },
  );

  const run = await api(
    '/plugin-packages/daily-brief/functions/tidy/run',
    { input: { text: note } },
    member.token,
  );
  const text = run.body?.result?.text ?? '';
  const lines = text.split('\n').filter((line) => line.trim());
  check('成员通过页面运行接口调用插件，接口返回成功', run.status === 200, run.status);
  check(
    '插件返回了模型的整理结果，不超过三条',
    typeof text === 'string' && lines.length > 0 && lines.length <= 3,
    text,
  );
  check('整理结果保留了笔记里的内容', mentions(text) >= 2, text);
  const usage = app.store.db
    .prepare('SELECT owner, source, model FROM ai_usage WHERE source=?')
    .all('plugin:daily-brief');
  check(
    '这次模型调用记在发起调用的成员账号上',
    usage.length === 1 && usage[0].owner === member.user?.id && usage[0].model === config.model,
    usage,
  );
  const running = (await api('/plugin-packages', undefined, owner.token)).body.packages.find(
    (item) => item.id === 'daily-brief',
  );
  check(
    '运行之后，管理员看到这个插件的进程正在运行',
    running?.runtime?.state === 'ready' && typeof running.runtime.pid === 'number',
    running?.runtime,
  );

  // 2. The model drives the app_functions tool; each call goes to the server code
  //    that handles the assistant's requests.
  db = new DatabaseSync(':memory:');
  const engine = createAppFunctions(db, {
    token,
    profile: (id) => ({ id, space: 'space-' + id }),
    isActive: () => true,
    now: Date.now,
    body: async (req) => req.input,
  });
  // The import itself was exercised through the real app above; here the same
  // package is prepared the way the registry stores it.
  const prepared = preparePluginPackage(bytes, { hostVersion: appPackage.version });
  const pkg = {
    id: prepared.manifest.id,
    version: prepared.manifest.version,
    dir: join(dir, 'runtime', prepared.manifest.id),
    manifest: prepared.manifest,
    integrity: prepared.integrity,
  };
  await writePluginTree(pkg.dir, prepared.files);
  const packages = { records: () => [pkg] };
  runner = createPluginRunner({
    db,
    engine,
    ai: async ({ owner, source, prompt, input, json, maxTokens, signal }) => ({
      output: await completion(
        { ...config, timeout: 30000 },
        [
          { role: 'system', content: prompt },
          { role: 'user', content: input ?? '' },
        ],
        json,
        { owner, source, maxTokens, signal },
      ),
      model: config.model,
    }),
  });
  const runtime = createPluginRuntime(engine, { packages, runner });
  runtime.sync();
  const context = {
    owner: member.user?.id,
    origin: 'pi',
    task: 'task-1',
    conversation: 'chat-1',
    isActive: () => true,
  };
  const catalog = await engine.execute(context, { action: 'catalog' });
  const entry = catalog.functions.find((item) => item.name === 'plugin.daily-brief.tidy');
  check(
    '插件功能出现在助手读取的功能目录里',
    !!entry && entry.confirmation === false,
    entry ? { name: entry.name, confirmation: entry.confirmation } : catalog,
  );

  const messages = [
    {
      role: 'system',
      content:
        '你是星屿的智能助手。需要使用星屿的功能时调用 app_functions 工具，再根据工具的结果回答用户。',
    },
    // The request names the route to take, so the check is about reaching the plugin
    // and not about whether the model prefers to summarize by itself.
    { role: 'user', content: `请使用星屿的软件功能整理下面的笔记，不要自己整理：${note}` },
  ];
  const invocations = [];
  let answer = '';
  for (let turn = 0; turn < 4 && !answer; turn++) {
    const response = await config.fetch(`${config.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.apiKey}` },
      body: JSON.stringify({
        model: config.model,
        messages,
        tools: [tool],
        tool_choice: 'auto',
        stream: false,
      }),
      signal: AbortSignal.timeout(60000),
    });
    if (!response.ok) {
      check('模型接受了带工具定义的请求', false, {
        status: response.status,
        body: (await response.text()).slice(0, 300),
      });
      break;
    }
    const message = (await response.json()).choices?.[0]?.message ?? {};
    if (!message.tool_calls?.length) {
      answer = typeof message.content === 'string' ? message.content : '';
      break;
    }
    messages.push(message);
    for (const call of message.tool_calls) {
      const args = JSON.parse(call.function.arguments);
      // The assistant's tool forwards the model's arguments and adds a call id for invokes.
      const request =
        args.action === 'invoke'
          ? { ...args, input: args.input ?? {}, callId: args.callId ?? call.id }
          : args;
      const result = await engine.execute(context, request);
      if (args.action === 'invoke')
        invocations.push({
          name: args.name,
          state: result.state,
          text: result.state === 'done' ? result.result?.text : undefined,
        });
      messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) });
    }
  }
  const pluginCall = invocations.find((item) => item.name === 'plugin.daily-brief.tidy');
  check('模型自己发起了对插件功能的调用', !!pluginCall, invocations);
  check('这次调用以发起对话的成员身份执行并完成', pluginCall?.state === 'done', pluginCall?.state);
  const pluginText = pluginCall?.text ?? '';
  check('插件交给模型的结果来自真实的整理', mentions(pluginText) >= 2, pluginText);
  check('模型的最终回答使用了插件的结果', mentions(answer) >= 2, answer);
  check(
    '整个验收使用的模型请求不超过 8 次',
    report.modelRequests > 0 && report.modelRequests <= 8,
    report.modelRequests,
  );
} catch (error) {
  check('验收过程中没有出现意外错误', false, {
    status: error.status,
    message: String(error.message).slice(0, 300),
  });
} finally {
  runner?.close();
  db?.close();
  if (app) await new Promise((resolve) => app.server.close(resolve));
  await rm(dir, { recursive: true, force: true });
}
report.failed = report.checks.filter((item) => !item.ok).length;
console.log(JSON.stringify(report));
process.exit(report.failed ? 1 : 0);
